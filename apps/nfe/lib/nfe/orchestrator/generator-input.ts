import {
  aggregateTotals,
  buildEnderecoEntrega,
  buildEntrega,
  buildIdentidadeDest,
  buildImpostoXml,
  buildPagXml,
  buildTotalXml,
  buildTranspXml,
  cUFFromUF,
  datePartsInOffset,
  NFePartiesError,
  NFeTributeError,
  offsetForUF,
  sanitizeNFeText,
  TributeFormatError,
  ufDestinoOperacao,
  type AjusteIbsCbsItem,
  type GeneratorInput,
  type GeneratorItem,
  type GeneratorRtc,
  type Payment,
} from '@delfrance/integrations-nfe';
import { microsToMillis } from '@delfrance/core/datetime';
import { roundReais } from '@delfrance/core/money';
import {
  MODALIDADE_FRETE,
  IND_INTERMED_OPERACAO,
  FORMA_PAGAMENTO,
  RECUSA_ITEM_IBS_CBS_SIMPLES_LABELS,
  SEVERIDADE_VIOLACAO,
  bloqueiaEmissao,
  cClassTribDoTipo,
  coberturaDoPedido,
  camposProdutoFiscal,
  grupoDeAjusteDoTipo,
  descreverViolacaoDocumento,
  dPrevEntregaParaEmissao,
  modoGruposImposto,
  violacoesDoDocumento,
  ehMarketplace,
  gtinFiscal,
  ibsCbsSimplesDoItem,
  pagamentoSchema,
  type Endereco,
  type Filial,
  type FreteDoPedido,
  type IbsCbsSimplesItem,
  type IntegracaoTipo,
  type ModalidadeFrete,
  type ModoGruposImposto,
  type Operacao,
  type Pagamento,
} from '@delfrance/schemas';

import type { NFeRuntime } from '../runtime';
import { NFeOrchestratorError } from './errors';
import type { FiscalItem, PedidoBundle } from './bundle';

/**
 * `tPag` for dinheiro. DERIVED from the schema enum rather than written as
 * '01' so it cannot drift from `buildPaymentsFromPagamentos`, which builds
 * every `tPag` the same way (`String(forma).padStart(2, '0')`).
 */
const TPAG_DINHEIRO = String(FORMA_PAGAMENTO.dinheiro).padStart(2, '0');

/** `tPag` for crédito loja ('05'), derived the same way as {@link TPAG_DINHEIRO}. */
const TPAG_CREDITO_LOJA = String(FORMA_PAGAMENTO.credito_loja).padStart(2, '0') as Payment['tPag'];

/**
 * The troca credit still to be stated on the nota: the value of the items this
 * saída takes back (`itensDevolvidos`) less any paying "crédito loja" pagamento
 * that already registers it — `coberturaDoPedido(...).creditoDevolucao`, the
 * SAME figure that settled the pedido (`nextPedidoEstado`) and that the footer
 * shows. Reading the shared rule means the two can never disagree: a troca the
 * ERP calls `pago` on that credit emits on that credit. 0 for an entrada, for a
 * pedido with nothing returned, and once a crédito loja covers the return.
 *
 * `bundle.pagamentos` is already filtered by `isPagamentoPagante`, the filter
 * `coberturaDoPedido` applies itself, so passing it again changes nothing.
 */
export function creditoDaTroca(bundle: Pick<PedidoBundle, 'pedido' | 'pagamentos'>): number {
  return coberturaDoPedido(
    {
      valorCobrado: bundle.pedido.valorCobrado,
      ehSaida: bundle.pedido.ehSaida,
      itensDevolvidos: bundle.pedido.itensDevolvidos,
    },
    bundle.pagamentos,
  ).creditoDevolucao;
}

/**
 * How much of the troca credit pays THIS nota: the credit, but never more than
 * vNF minus the crédito loja already registered as pagamentos. `credito` is
 * `creditoDevolucao`, already net of those pagamentos (OD1); capping it at vNF
 * alone would let the two together exceed the nota — vNF 100, returned 150, a
 * registered crédito loja of 100 → another 50 → Σ 150 → an 866 on a nota that
 * emitted before (Codex, PR #2600). What is left over stays store credit.
 * Never negative. ONE rule for both readers: the FOB freight separation and
 * {@link comCreditoDaTroca}.
 */
export function limiteDoCreditoDaTroca(
  credito: number,
  vNF: number,
  creditoLojaRegistrado: number,
): number {
  const limite = roundReais(Math.min(credito, vNF - creditoLojaRegistrado));
  return limite > 0 ? limite : 0;
}

/**
 * Add the troca credit to `<pag>` as `tPag='05'` (Crédito Loja).
 *
 * A troca is paid by the returned goods plus the difference; only the
 * difference is a pagamento row. Without this line Σ vPag falls short of vNF by
 * the returned value and the pre-send guard refuses the nota as a 865 — the
 * operator had to register a crédito loja by hand first (NUL-000027, 2026-12-18).
 *
 * The line is the WHOLE credit, capped only by {@link limiteDoCreditoDaTroca}:
 * the store credit on this nota — the line PLUS any crédito loja already
 * registered — never exceeds vNF. A return worth more than the new items
 * leaves the rest as store credit, never a tPag 05 above vNF.
 * It is deliberately NOT capped at what the payments leave unpaid. That cap
 * would shrink the credit to fit whatever the payments happen to sum, so any
 * discrepancy — a FOB freight still inside a pagamento, an over-recorded PIX —
 * would vanish into it and pass the guard with a wrong breakdown (Codex, PR
 * #2600). Stated in full, the guard below judges payments + credit exactly as
 * `coberturaDoPedido` does on the pedido: an excess is troco when cash covers
 * it (the footer's "Troco"), otherwise the 866 it always was. The credit is not
 * cash, so it never becomes `<vTroco>` itself.
 *
 * When there is no real pagamento (only `tPag='90'` rows), the credit is used
 * only if it pays the WHOLE nota — an even swap — and then REPLACES the
 * sem-pagamento rows; a partial credit leaves that nota as the sem-pagamento
 * nota it emits today.
 *
 * Writes nothing: the pedido and its pagamentos stay as recorded.
 */
export function comCreditoDaTroca(
  payments: ReadonlyArray<Payment>,
  credito: number,
  vNF: number,
): { payments: Payment[]; creditoAplicado: number } {
  const pagos = payments.filter((pay) => pay.tPag !== '90');
  const creditoAplicado = limiteDoCreditoDaTroca(
    credito,
    vNF,
    pagos.filter((pay) => pay.tPag === TPAG_CREDITO_LOJA).reduce((s, pay) => s + pay.vPag, 0),
  );
  if (!(creditoAplicado > 0)) return { payments: [...payments], creditoAplicado: 0 };
  // Only sem-pagamento rows and a credit that does not pay the whole nota: leave
  // it as the sem-pagamento nota it emits today. Adding a partial tPag 05 would
  // switch the Σ vPag guard on and refuse a nota that emits now.
  if (pagos.length === 0 && creditoAplicado < roundReais(vNF)) {
    return { payments: [...payments], creditoAplicado: 0 };
  }
  const linha: Payment = { tPag: TPAG_CREDITO_LOJA, vPag: creditoAplicado, indPag: '0' };
  const base = pagos.length === 0 ? [] : [...payments];
  return { payments: [...base, linha], creditoAplicado };
}

/**
 * The delivery address the nota carries as `<entrega>` — `null` when the goods
 * go to the fiscal address (#422). An unresolvable delivery ref is refused
 * HERE, where a nota is being built, rather than at bundle load: consultas and
 * the stored-bytes retransmit paths share the loader and must not depend on it.
 *
 * There is deliberately no fallback to the fiscal UF: a delivery address the
 * operator declared but we cannot read may be interstate, and guessing
 * intrastate is exactly the defect #422 fixes.
 *
 * ⚠️ An EXPORT (`operacao.ehExterior`) has no delivery address, whatever the
 * frete ref says: `buildIde` sends `idDest=3` without looking at any UF, so a
 * delivery UF here would decide the CFOP pick alone (a forwarder in the
 * emitente's UF → `cfop` beside `idDest=3`), and `buildEntrega` cannot describe
 * a foreign place (no `cPais`/`xPais`, and a foreign buyer has no CPF/CNPJ
 * recebedor). Returning `null` keeps "`<entrega>` present ⇔ it decided the
 * destination" and the pre-#422 export behaviour: the fiscal `EX` address picks
 * `cfopInterestadual`, and an unreadable delivery ref refuses nothing.
 */
export function entregaDaOperacao(bundle: PedidoBundle): Endereco | null {
  if (bundle.operacao.ehExterior) return null;
  const { entrega } = bundle;
  if (entrega.tipo === 'enderecoFiscal' || entrega.tipo === 'comoDestinatario') return null;
  if (entrega.tipo === 'outroEndereco') return entrega.endereco;
  throw new NFeOrchestratorError(`pedido '${bundle.pedidoId}': ${entrega.motivo}`);
}

/**
 * Interestadual iff the operation's destination UF — the DELIVERY UF when there
 * is a separate delivery address (#422), the fiscal one otherwise — differs
 * from the emitente's sede UF; it picks `cfopInterestadual` over `cfop` per
 * item. The destination comes from the library's `ufDestinoOperacao`, the same
 * function `buildIde` decides `idDest` with, over the same `enderecoEntrega`
 * this module hands the generator — so CFOP and idDest cannot disagree (SEFAZ
 * 732/733). ONE derivation shared by generation (`buildGeneratorInput`) and the
 * batch pre-allocation pre-flight (`assertNotaBuildable`).
 */
export function isInterstateFor(bundle: PedidoBundle): boolean {
  return (
    ufDestinoOperacao(bundle.enderecoDest, entregaDaOperacao(bundle)) !== bundle.filial.sede.estado
  );
}

/**
 * Which `<imposto>` groups every item of this nota carries — `somenteIbsCbs`
 * for a nota de crédito/débito (finNFe 5/6, RV B25-80), `completo` otherwise.
 * Derived ONCE from the operação by the shared `modoGruposImposto` and handed
 * to BOTH the per-item `buildImpostoXml` and `aggregateTotals`, so a det and
 * the total can never disagree on which buckets are on the wire.
 */
export function modoGruposFor(bundle: PedidoBundle): ModoGruposImposto {
  return modoGruposImposto({
    finNFe: bundle.operacao.finNFe ?? 1,
    tpNFDebito: bundle.operacao.tpNFDebito,
    tpNFCredito: bundle.operacao.tpNFCredito,
  });
}

/**
 * The IBS/CBS adjustment one item carries — or `undefined` when the nota's
 * tipo binds no fixed cClassTrib (an ordinary `gIBSCBS` item) or the item has
 * no amounts (the document rules refuse that before generation). The tipo
 * supplies classification and group, the item its amounts. ONE projection for
 * the det (`buildImpostoXml`) and the total (`aggregateTotals`).
 */
export function ajusteDoItem(bundle: PedidoBundle, it: FiscalItem): AjusteIbsCbsItem | undefined {
  const tipo = {
    finNFe: bundle.operacao.finNFe ?? 1,
    tpNFDebito: bundle.operacao.tpNFDebito,
    tpNFCredito: bundle.operacao.tpNFCredito,
  };
  const cClassTrib = cClassTribDoTipo(tipo);
  const grupo = grupoDeAjusteDoTipo(tipo);
  if (cClassTrib == null || grupo == null || it.ajusteRtc == null) return undefined;
  return { cClassTrib, grupo, ...it.ajusteRtc };
}

/**
 * The part of a nota that can fail on operator-fixable data, projected ONCE
 * for both generation and the batch pre-flight so they cannot drift: the
 * delivery address (unresolvable → refused), the destinatário's identity
 * (`validarDestinatario`), the document rules (a nota SEFAZ
 * would reject whatever its items say), the per-item projection (CFOP / NCM /
 * unidade / vDesc / imposto, in that order), the `<entrega>` group's own wire
 * checks, and the totals (`somarNota`). Every failure is an
 * `NFeOrchestratorError` naming the pedido.
 *
 * The document rules run BEFORE the items so a nota the ERP does not emit at
 * all (a nota de débito with the Reforma Tributária off, a tipo whose
 * adjustment group is not built yet) says so, instead of surfacing as the
 * first item's tribute error.
 */
function projetarNota(bundle: PedidoBundle, items: ReadonlyArray<FiscalItem>, emitRtc: boolean) {
  const enderecoEntrega = entregaDaOperacao(bundle);
  assertDocumentoEmitivel(bundle, items, emitRtc);
  const simples = ibsCbsSimplesDosItens(bundle, items);
  const genItems = buildGenItems(
    items,
    bundle,
    isInterstateFor(bundle),
    emitRtc,
    modoGruposFor(bundle),
    simples,
  );
  const enderecoDest = validarEnderecos(bundle, enderecoEntrega);
  validarDestinatario(bundle);
  const infIntermed = buildInfIntermed(bundle.integracao, bundle.operacao, bundle.integracaoPath);
  const totals = somarNota(bundle, items, genItems, simples, emitRtc);
  return { genItems, totals, enderecoDest, enderecoEntrega, infIntermed };
}

/**
 * Stamps the freight on the det that carries it and adds the nota up. Part of
 * `projetarNota` because it can refuse (an item value with a fraction of a cent
 * under the Simples' IBS/CBS, a freight no det can carry): the batch must hear
 * that before its transaction commits a número.
 */
function somarNota(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  genItems: ReturnType<typeof buildGenItems>,
  simples: ReadonlyArray<IbsCbsSimplesItem | null> | null,
  emitRtc: boolean,
): ReturnType<typeof aggregateTotals> {
  // Compute frete value upfront so it can ride into both the totals
  // aggregator (NF-e level) and onto a det's prod.vFrete (item level)
  // when the issuer contracts the carrier (modalidade='0').
  const { vFrete, at } = freteDaNota(bundle, items);
  if (vFrete > 0 && genItems.length > 0) {
    // Mirror of Flutter `pedido_nfe_base.dart:932`: stamp the full frete
    // value onto the first <det>'s <prod>. Phase D could split this
    // proportionally across items; Flutter doesn't. The target must be the
    // first COMPOSING item — a det-level vFrete on an indTot='0' item would
    // fall out of the indTot-conditioned ICMSTot.vFrete Σ-rule (#398).
    if (at === -1) {
      // Every item is fora do total: no composing det can carry the frete, so
      // ICMSTot.vFrete could never equal the indTot-gated Σ det vFrete and
      // SEFAZ would reject. Fail loudly instead of stamping an excluded det.
      throw new NFeOrchestratorError(
        `pedido '${bundle.pedidoId}': frete por conta do emitente (R$ ${vFrete.toFixed(2)}) ` +
          `mas nenhum item compõe o total da NF-e (indTot='0' em todos) — ` +
          `não há det para receber o vFrete`,
      );
    }
    const target = genItems[at]!;
    genItems[at] = { ...target, vFrete };
  }

  // Total discount = Σ per-item <vDesc> (unit discount + apportioned
  // descontoTotal), computed once in buildGenItems and carried on each genItem.
  // Only COMPOSING items count — an indTot='0' item keeps its det-level vDesc
  // but its value never entered ICMSTot.vProd, so subtracting its discount
  // from the totals would understate vNF (#398).
  const vDesc = roundReais(
    genItems.reduce((sum, gi) => sum + (gi.indTot !== '0' ? (gi.vDesc ?? 0) : 0), 0),
  );
  try {
    return aggregateTotals(
      // `vProd` = GROSS (rolls into ICMSTot.vProd = Σ wire <vProd>); `vBaseTributavel`
      // = net-of-unit-discount base for the RTC total (matches the per-item base
      // buildGenItems passes to buildImpostoXml) — also the PIS/COFINS percent
      // base, so ICMSTot vPIS/vCOFINS equal Σ item values (602/603). vNF
      // subtracts `vDesc` below. `qTrib` is the det's `<qTrib>`, the per-unit
      // PIS/COFINS `qBCProd` (same `it.quantidade` buildItemImpostoXml passes).
      // `indTot` mirrors the det projection (same `indTotFor`) so the wire flag
      // and the ICMSTot gating can never diverge.
      items.map((it, i) => ({
        item: {
          vProd: it.vProdBruto,
          vBaseTributavel: it.vProd,
          qTrib: it.quantidade,
          indTot: indTotFor(it),
        },
        imposto: it.imposto,
        ajuste: ajusteDoItem(bundle, it),
        ...(simples?.[i] ? { simples: simples[i] } : {}),
        // What the det carries, for its `vItem`.
        componentes: { vDesc: genItems[i]!.vDesc, vFrete: genItems[i]!.vFrete },
      })),
      { vFrete, vDesc },
      { emitRtc, grupos: modoGruposFor(bundle) },
    );
  } catch (err) {
    if (err instanceof NFeTributeError || err instanceof TributeFormatError) {
      throw new NFeOrchestratorError(`pedido '${bundle.pedidoId}': ${err.message}`);
    }
    throw err;
  }
}

/**
 * The Simples Nacional's IBS/CBS of every item (NT 2026.005), aligned with
 * `items`, or `null` when the filial does not send it. A refusal carried from
 * prep (`prepararIbsCbsSimples`) is raised here.
 *
 * A sale's base is the item's share of the nota's revenue, so Σ bases is the
 * nota's `totais.receitaBruta`: an item outside the total (`indTot='0'`) adds
 * nothing to either.
 */
function ibsCbsSimplesDosItens(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
): ReadonlyArray<IbsCbsSimplesItem | null> | null {
  const doPedido = bundle.ibsCbsSimples;
  if (doPedido == null) return null;
  const falha = (motivo: string) =>
    new NFeOrchestratorError(
      `pedido '${bundle.pedidoId}': IBS/CBS do Simples Nacional — ${motivo}`,
    );
  if (doPedido.tipo === 'recusado') throw falha(doPedido.motivo);
  if (doPedido.tipo === 'espelho') return doPedido.itens;

  const vDescByIndex = apportionDescontos(items, bundle);
  const frete = freteDaNota(bundle, items);
  return items.map((it, i) => {
    // Refused by `buildItemImpostoXml`, whose message says why.
    if (it.imposto.configuracaoISSQN != null) return null;
    const compoe = indTotFor(it) !== '0';
    const r = ibsCbsSimplesDoItem({
      nota: doPedido.nota,
      cAtivSNOperacao: bundle.operacao.cAtivSN,
      crt: it.imposto.configuracaoICMS?.crt ?? null,
      classificacao: it.imposto.configuracaoIBSCBS ?? null,
      componentes: {
        vProd: compoe ? it.vProdBruto : 0,
        vDesc: compoe ? vDescByIndex[i]! : 0,
        vFrete: i === frete.at ? frete.vFrete : 0,
        vSeg: 0,
        vOutro: 0,
      },
    });
    if (!r.ok) throw falha(`item ${i + 1}: ${RECUSA_ITEM_IBS_CBS_SIMPLES_LABELS[r.motivo]}`);
    return r.item;
  });
}

/**
 * The freight the nota carries (the issuer contracts the carrier, modalidade
 * '0') and the index of the det that takes all of it — the first item that
 * composes the total; -1 when none does.
 */
function freteDaNota(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
): { readonly vFrete: number; readonly at: number } {
  const valor = bundle.frete?.modalidade === MODALIDADE_FRETE.cif ? bundle.frete.valorCobrado : 0;
  return {
    vFrete: valor != null && valor > 0 ? valor : 0,
    at: items.findIndex((it) => indTotFor(it) !== '0'),
  };
}

/**
 * The note-level references (`ide.NFref`), non-empty entries of
 * `pedido.chNFeReferenciadas`. ONE reader for generation and the document
 * rules, so rule 1010 (NFref and item references together) judges exactly the
 * list that would be emitted.
 */
export function chNFeReferenciadasDe(bundle: PedidoBundle): string[] {
  const raw = (bundle.pedido as { chNFeReferenciadas?: unknown }).chNFeReferenciadas;
  return Array.isArray(raw)
    ? raw.filter((c): c is string => typeof c === 'string' && c.length > 0)
    : [];
}

/**
 * The NT 2025.002 `ide` / `emit` fields beyond the tax groups (#331) of a nota
 * emitted at `dhEmi` — called only with the Reforma Tributária on:
 *  - `dPrevEntrega` from the pedido's `freteInicial.dataPrevisaoEntrega`, read
 *    as a date in the emitente's legal time and OMITTED when B10a would refuse
 *    it (`dPrevEntregaParaEmissao`) — a derived value never blocks a nota;
 *  - `gPagAntecipado` from `pedido.chNFePagamentoAntecipado`, which the
 *    document rules judged before generation;
 *  - `ISUFEmit` from `filial.isuf` (C22-10 judged by the same rules).
 */
export function rtcDaNota(
  bundle: PedidoBundle,
  dhEmi: Date,
  modFrete: ModalidadeFrete,
): GeneratorRtc {
  const offset = offsetForUF(bundle.filial.sede.estado);
  const dia = (d: Date) => {
    const p = datePartsInOffset(d, offset);
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  };
  const previsaoUs = bundle.frete?.dataPrevisaoEntrega ?? null;
  const dPrevEntrega = dPrevEntregaParaEmissao({
    previsao: previsaoUs == null ? null : dia(new Date(microsToMillis(previsaoUs))),
    emissao: dia(dhEmi),
    finNFe: bundle.operacao.finNFe ?? 1,
    modFrete,
  });
  const pagAntecipado = chNFePagamentoAntecipadoDe(bundle);
  const isuf = bundle.filial.isuf ?? null;
  return {
    ...(dPrevEntrega != null ? { dPrevEntrega } : {}),
    ...(pagAntecipado.length > 0 ? { pagAntecipado } : {}),
    ...(isuf != null ? { isufEmit: isuf } : {}),
  };
}

/**
 * `ide/gPagAntecipado/refNFe` (#331): non-empty entries of
 * `pedido.chNFePagamentoAntecipado`. ONE reader for generation and the
 * document rules, like {@link chNFeReferenciadasDe}.
 */
export function chNFePagamentoAntecipadoDe(bundle: PedidoBundle): string[] {
  const raw = (bundle.pedido as { chNFePagamentoAntecipado?: unknown }).chNFePagamentoAntecipado;
  return Array.isArray(raw)
    ? raw.filter((c): c is string => typeof c === 'string' && c.length > 0)
    : [];
}

/**
 * The NT 2025.002 document rules (`violacoesDoDocumento`, `@delfrance/schemas`
 * — the SAME verdicts the pedido editor shows) over the nota about to be built.
 * A `bloqueia` violation refuses it as an `NFeOrchestratorError` listing every
 * one, before a número is consumed; an `aviso` (a rule this ERP cannot fully
 * judge, e.g. a Nota Fiscal Avulsa in 1193/1194) is left to SEFAZ.
 */
function assertDocumentoEmitivel(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  emitRtc: boolean,
): void {
  const uf = bundle.filial.sede.estado;
  const hoje = datePartsInOffset(new Date(), offsetForUF(uf));
  // A tipo that binds a fixed cClassTrib supplies it to every item (the item's
  // own config is not read), so the UB14 rules judge what will be emitted.
  const cClassTribFixo = cClassTribDoTipo({
    finNFe: bundle.operacao.finNFe ?? 1,
    tpNFDebito: bundle.operacao.tpNFDebito,
    tpNFCredito: bundle.operacao.tpNFCredito,
  });
  const violacoes = violacoesDoDocumento({
    emitRtc,
    finNFe: bundle.operacao.finNFe ?? 1,
    tpNF: bundle.operacao.tipo === 1 ? '1' : '0',
    tpNFDebito: bundle.operacao.tpNFDebito,
    tpNFCredito: bundle.operacao.tpNFCredito,
    // 1145 and the adjustment's competApur read them. Time moves forward, so a
    // pre-flight pass stays a pass at generation; the reverse can only refuse
    // at the turn of a month.
    anoEmissao: hoje.year,
    mesEmissao: hoje.month,
    chNFeReferenciadas: chNFeReferenciadasDe(bundle),
    destinatarioDocumento: bundle.cliente.cpf_cnpj ?? null,
    emitenteDocumento: bundle.filial.cnpj,
    emitenteCUF: cUFFromUF(uf),
    chNFePagamentoAntecipado: chNFePagamentoAntecipadoDe(bundle),
    emitenteISUF: bundle.filial.isuf ?? null,
    emitenteCMun: bundle.filial.sede.codigoMunicipio ?? null,
    // nItem = the det position `buildGenItems` assigns (i + 1); cClassTrib is
    // the resolved imposto's — null when the item carries no IBS/CBS config.
    itens: items.map((it, i) => ({
      nItem: i + 1,
      dfeReferenciado: it.dfeReferenciado,
      cClassTrib: cClassTribFixo ?? it.imposto.configuracaoIBSCBS?.cClassTrib ?? null,
      ajusteRtc: it.ajusteRtc,
    })),
  });
  if (!bloqueiaEmissao(violacoes)) return;
  const motivos = violacoes
    .filter((v) => v.severidade === SEVERIDADE_VIOLACAO.bloqueia)
    .map(descreverViolacaoDocumento);
  throw new NFeOrchestratorError(`pedido '${bundle.pedidoId}': ${motivos.join('; ')}`);
}

/**
 * Dry-run the library's `buildEntrega` — the exact builder `generateNFe` runs —
 * so a delivery address the group cannot carry (no identifiable recebedor, a
 * cMun from another UF, a one-letter street…) fails as an `NFeOrchestratorError`
 * BEFORE a número is allocated. Left to generation, `NFePartiesError` is a class
 * the batch path does not carry: it would consume the número and leave a
 * placeholder (#506).
 */
function validarEnderecos(bundle: PedidoBundle, enderecoEntrega: Endereco | null): Endereco {
  try {
    if (bundle.entrega.tipo === 'comoDestinatario') {
      // No separate <entrega>. Validate the same location before allocation
      // and pass its digits-only CEP to enderDest, keeping the pedido's cliente.
      const local = buildEnderecoEntrega(bundle.enderecoDest);
      return { ...bundle.enderecoDest, cep: local.CEP };
    }
    if (enderecoEntrega) buildEntrega(bundle.cliente, enderecoEntrega);
    return bundle.enderecoDest;
  } catch (err) {
    if (err instanceof NFePartiesError) {
      throw new NFeOrchestratorError(
        `pedido '${bundle.pedidoId}': delivery address — ${err.message}`,
      );
    }
    throw err;
  }
}

/**
 * Dry-run the library's `buildIdentidadeDest` — the part of `dest` generation
 * builds from the cadastro's kind, document and IE — so a destinatário the nota
 * cannot identify (no kind, no document, a wrong check digit, an IE that is not
 * one) fails as an operator-fixable `NFeOrchestratorError` (400) naming the
 * pedido and the cliente, BEFORE a número is allocated. Left to generation it
 * was neither: on the single path `POST /emitir` answered a bare 500, which
 * apps/web reads as "the NF-e may have been sent" although nothing was written
 * (return DEV-000026, 2026-12-17); on the batch path the class is not carried,
 * so it would burn a número (#506).
 */
function validarDestinatario(bundle: PedidoBundle): void {
  try {
    buildIdentidadeDest(bundle.cliente, bundle.operacao.ehExterior);
  } catch (err) {
    if (err instanceof NFePartiesError) {
      throw new NFeOrchestratorError(
        `pedido '${bundle.pedidoId}': destinatário (cliente '${bundle.clienteId}') — ${err.message}`,
      );
    }
    throw err;
  }
}

/**
 * Project the validated fiscal items + filial + cliente + operação +
 * counters into the typed `GeneratorInput`.
 *
 * **Fiscal-code resolution (CFOP / NCM / unidade / CEST).** Per the
 * Flutter resolver chain: the **item's** stamped imposto wins; when
 * a field is missing on the item we fall back to the operação's
 * matching field. Only when BOTH are missing do we throw. This
 * matches marketplace reality — many orders carry an operação-default
 * CFOP/NCM and only stamp item-level overrides for the products that
 * need them.
 */
export function buildGeneratorInput(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  numeracao: number,
  serie: number,
  ambiente: NFeRuntime['ambiente'],
  tpEmis: GeneratorInput['tpEmis'] = 1,
  cNF?: string,
  contingencia?: { readonly dhCont: Date | null; readonly xJust: string | null } | null,
  emitRtc?: boolean,
): GeneratorInput {
  const { genItems, totals, enderecoDest, enderecoEntrega, infIntermed } = projetarNota(
    bundle,
    items,
    emitRtc === true,
  );

  // A troca's returned items pay for part of the nota (`coberturaDoPedido`);
  // they are not a pagamento row, so they join <pag> below as crédito loja.
  // Decided BEFORE the payments are built: the FOB freight separation counts
  // the credit, and a troca credit turns off the frete-emitente single-payment
  // override, in <pag> and <cobr> alike.
  const creditoTroca = creditoDaTroca(bundle);
  const ajusteFreteEmitente = creditoTroca === 0;
  // A freight the nota does not carry (FOB) is not paid by this nota either —
  // take it out of the payments BEFORE the guard and the troco decision below,
  // so it is neither a 866 nor turned into change. `<cobr>` reads the same list.
  // On a marketplace the pedido-level discount (Mercado Livre's coupon) is the
  // other amount a gross-recorded payment carries above vNF — see the function.
  const { pagamentos: pagamentosDaNota, freteForaDaNota } = separarPagamentoDeFreteFob(
    bundle.pagamentos,
    {
      vNF: totals.vNF,
      frete: bundle.frete,
      integracaoTipo: bundle.integracaoTipo,
      descontoDoPedido: descontoDoPedidoNaNota(items, bundle),
      creditoTroca,
    },
  );
  const { payments, creditoAplicado } = comCreditoDaTroca(
    buildPaymentsFromPagamentos(pagamentosDaNota, {
      vNF: totals.vNF,
      frete: bundle.frete,
      ajusteFreteEmitente,
    }),
    creditoTroca,
    totals.vNF,
  );

  // Σ vPag ↔ vNF pre-send guard (NT 2025.001 YA03-10/-20 → rejections 865/866).
  // A mismatch (duplicated/partial/over-recorded pagamentos) would only surface
  // as a SEFAZ rejection after numeração was allocated — fail loudly here
  // instead, naming the values so the operator fixes the pagamentos. Skipped
  // when every entry is tPag='90' (sem pagamento — the empty-list default and
  // explicit no-payment records legitimately carry vPag=0 ≠ vNF).
  //
  // ONE mismatch is not an error: an over-payment on a channel WE settle
  // ourselves is change handed back, and emits <vTroco> instead of throwing.
  // See the block below.
  const allSemPagamento = payments.every((pay) => pay.tPag === '90');
  // Change handed back to the customer — `Σ vPag − vNF`. Rounded HERE so the
  // wire, this guard and SEFAZ's own YA03 summation all see the same 2 decimals
  // (`buildPagObject` documents that the caller rounds). 0 ⇒ no <vTroco>.
  let vTroco = 0;
  if (!allSemPagamento) {
    const somaVPag = roundReais(payments.reduce((sum, pay) => sum + pay.vPag, 0));
    if (somaVPag !== totals.vNF) {
      // An over-payment is LEGAL with a troco: 866 is literally "ausência de
      // troco quando o valor dos pagamentos informados for maior que o total da
      // nota" (YA03-20) — the rejection names its own remedy. Emit one wherever
      // emitting one is honest, instead of blocking the nota and leaving the
      // operator to edit the pagamento down (destroying the cash record).
      //
      // TWO axes must agree, and BOTH are load-bearing.
      //
      // (1) WHO SETTLES THE PAYMENT — never buyer presence. A WhatsApp order
      //     paid in cash to the motoboy is `indPres='2'` (não presencial) and
      //     still hands back real change, so `indPres` is the wrong axis and
      //     must not be "fixed" back to it. On a marketplace the platform settles
      //     the payment and no change can exist, so there Σ vPag > vNF is a data
      //     defect (duplicated / over-recorded pagamento) — precisely what this
      //     guard was built to catch (#394) — and must keep throwing.
      //
      // (2) HOW MUCH OF THE EXCESS CAN BE REAL — change comes out of CASH. No
      //     acquirer refunds R$ 10 on a R$ 110 card capture, and a PIX / boleto /
      //     vale over-payment is the SAME over-recorded pagamento as on a
      //     marketplace, just on our own counter. Axis (1) alone would wave all
      //     of those through on balcão/whatsapp/nenhuma, silently emitting a nota
      //     for a row that used to throw and telling the operator nothing.
      //
      //     ⚠️ This is also what keeps <pag> and <cobr> consistent.
      //     `buildCobrFromPagamentos` builds the duplicatas from
      //     `bundle.pagamentos`, knows nothing about a troco, and its doc block
      //     requires them to stay consistent with <pag> and vNF. A duplicata is
      //     never `tPag='01'`, so an over-recorded one can no longer emit a
      //     R$ 110 fatura beside a R$ 10 troco on a R$ 100 nota — a receivable
      //     overstated against its own nota, the change pure fiction on an
      //     `indPag='1'` payment where no money has moved yet.
      //
      //     `cheque` (`tPag='02'`) is deliberately NOT cash-like: handing cash
      //     back against a cheque is not this counter's flow. Widening it is one
      //     entry in the filter, and a business decision, not a mechanical one.
      //
      // ⚠️ `ehMarketplace` is TOLERANT by design (see its doc comment): a tipo
      // outside the enum — the migrated legacy corpus carries wire-format enums
      // `integracaoTipoSchema` does not model — answers "is a marketplace", and
      // an unreadable tipo reaches us as null, which takes the same arm. Unknown
      // channel ⇒ no troco ⇒ throw. Do NOT invert this into a whitelist of
      // marketplace tipos: that would let an unreadable tipo emit a troco.
      const excedente = roundReais(somaVPag - totals.vNF);
      const vDinheiro = roundReais(
        payments
          .filter((pay) => pay.tPag === TPAG_DINHEIRO)
          .reduce((sum, pay) => sum + pay.vPag, 0),
      );
      const canalDevolveTroco =
        bundle.integracaoTipo != null && !ehMarketplace(bundle.integracaoTipo);
      if (excedente > 0 && canalDevolveTroco && excedente <= vDinheiro) {
        vTroco = excedente;
      } else {
        // ⚠️ Name the frete-emitente override when it is the likely cause (#1322).
        // The shortfall is EXACTLY the freight whenever the issuer contracts the
        // carrier and there is more than one pagamento: the adjustment that would
        // have absorbed it is gated on `pagamentos.length === 1` (Flutter parity,
        // `pedido_nfe_base.dart:1790-1821`). Without this sentence an operator
        // reads "fix the pagamentos" while looking at two pagamentos that are
        // both correct, with no route to the real explanation.
        const freteEmitente =
          bundle.frete?.modalidade === MODALIDADE_FRETE.cif && (bundle.frete.valorCobrado ?? 0) > 0;
        let pista = '';
        if (freteEmitente && bundle.pagamentos.length > 1) {
          pista = ` O frete é por conta do emitente (R$ ${(bundle.frete?.valorCobrado ?? 0).toFixed(2)}) e o pedido tem ${bundle.pagamentos.length} pagamentos — o ajuste que soma o frete ao pagamento só se aplica quando há UM único pagamento.`;
        } else if (freteForaDaNota.naoCasou != null) {
          // The FOB freight explains the excess to the cent, but no pagamento
          // could be identified as paying it — say so, or the operator reads
          // "fix the pagamentos" with no route to the freight.
          const motivo =
            freteForaDaNota.naoCasou === 'ambiguo'
              ? 'mais de um pagamento tem o valor do frete e não dá para saber qual deles é o frete'
              : 'nenhum pagamento corresponde a ele';
          pista = ` O frete (R$ ${freteForaDaNota.valor.toFixed(2)}) não é por conta do emitente e fica fora da nota, mas ${motivo} — confira os pagamentos.`;
        }
        // On an over-payment, say WHY troco was not the answer — otherwise "fix
        // the pagamentos" reads as nonsense next to a footer showing a Troco.
        // A troca whose credit did not close the gap: say the credit was
        // already counted, or the operator re-registers it as a crédito loja
        // and the nota is still short by the same amount.
        if (creditoAplicado > 0 && excedente < 0) {
          pista += ` O pedido é uma troca: R$ ${creditoAplicado.toFixed(2)} dos itens devolvidos já foram contados como crédito loja (tPag 05); ainda faltam R$ ${(-excedente).toFixed(2)} em pagamentos.`;
        }
        let pistaTroco = '';
        if (excedente > 0) {
          if (bundle.integracaoTipo == null) {
            pistaTroco = ` A integração do pedido não informa o campo "tipo", então o excedente não pode ser emitido como troco — confira o cadastro da integração.`;
          } else if (!canalDevolveTroco) {
            pistaTroco = ` O pagamento é administrado pelo canal de venda (integracao.tipo=${bundle.integracaoTipo}), que não devolve troco — confira se há pagamento duplicado ou com valor acima do cobrado.`;
          } else {
            pistaTroco = ` O excedente de R$ ${excedente.toFixed(2)} só seria troco se houvesse dinheiro (tPag=01) que o cobrisse, e este pedido tem R$ ${vDinheiro.toFixed(2)} em dinheiro — não se devolve troco de cartão, PIX, boleto ou vale. Confira se há pagamento duplicado ou com valor acima do cobrado.`;
          }
        }
        throw new NFeOrchestratorError(
          `pedido '${bundle.pedidoId}': payments total (R$ ${somaVPag.toFixed(2)}) differs ` +
            `from the NF-e total (R$ ${totals.vNF.toFixed(2)}) — SEFAZ would reject with cStat ` +
            `${somaVPag < totals.vNF ? '865' : '866'}. Fix the pedido's pagamentos before emitting.${pista}${pistaTroco}`,
        );
      }
    }
  }

  // Note-level referenced NF-es (complementar, nota de crédito…) → ide.NFref[].refNFe.
  // The pedido stores chaves in `chNFeReferenciadas` (CHAVE_NFE_REGEX-validated on the
  // FiscalTab); buildIde re-validates each and throws on a malformed one. ⚠️ NOT a
  // devolução's: this ERP references it per item (`det/DFeReferenciado`, #1683), and
  // the document rules above refuse an NFref-only devolução before this runs — as
  // policy, since NT 2025.002 v1.53 lets SEFAZ accept the header reference again.
  const chNFeReferenciadas = chNFeReferenciadasDe(bundle);

  const transpOpts = buildTranspFromFrete(bundle.frete);
  // ONE instant for the nota and for the forecast window judged against it.
  const dhEmi = new Date();
  const rtc = emitRtc === true ? rtcDaNota(bundle, dhEmi, transpOpts.modFrete) : null;
  const cobr = buildCobrFromPagamentos(pagamentosDaNota, {
    vNF: totals.vNF,
    frete: bundle.frete,
    ajusteFreteEmitente,
    // dVenc is a calendar date — read it in the issuer's legal time (#395).
    utcOffsetMinutes: offsetForUF(bundle.filial.sede.estado),
  });
  const infAdic = buildInfAdic(bundle.pedido, bundle.operacao);
  const exporta = buildExporta(bundle.operacao, bundle.filial);

  return {
    ambiente,
    numeracao,
    serie,
    tpEmis,
    dhEmi,
    filial: bundle.filial,
    operacao: bundle.operacao,
    cliente: bundle.cliente,
    enderecoDest,
    // The same value isInterstateFor decided the CFOPs with — the generator
    // decides idDest and emits <entrega> from it (#422).
    ...(enderecoEntrega ? { enderecoEntrega } : {}),
    itens:
      totals.simples != null
        ? genItems.map((g, i) => ({ ...g, vItem: totals.simples!.vItens[i]! }))
        : genItems,
    totalXml: buildTotalXml(totals),
    transpXml: buildTranspXml(transpOpts),
    pagXml: buildPagXml(payments, vTroco),
    ...(cobr ? { cobr } : {}),
    ...(infAdic ? { infAdic } : {}),
    ...(exporta ? { exporta } : {}),
    ...(infIntermed ? { infIntermed } : {}),
    ...(cNF ? { cNF } : {}),
    ...(chNFeReferenciadas.length > 0 ? { chNFeReferenciadas } : {}),
    ...(rtc != null && Object.keys(rtc).length > 0 ? { rtc } : {}),
    // B28/B29 — the generator's validateInput enforces presence (tpEmis≠1)
    // and absence (tpEmis=1); here we only thread the values through.
    ...(contingencia?.dhCont ? { dhCont: contingencia.dhCont } : {}),
    ...(contingencia?.xJust ? { xJust: contingencia.xJust } : {}),
  };
}

/**
 * Project validated `FiscalItem`s into the typed `GeneratorItem[]` the
 * NF-e generator consumes. Resolves CFOP / NCM / unidade / CEST with the
 * item-imposto winning over the operação fallback; throws when both are
 * missing.
 *
 * Stops short of the Flutter resolver chain
 * (item → product → categoria → operação) at
 * `.old/packages/pedido_nfe/lib/src/pedido_nfe_base.dart:746` — that's a
 * Phase D port. Today every pedido item must arrive with `imposto`
 * already stamped (see `flattenAndValidate`).
 */
export function buildGenItems(
  items: ReadonlyArray<FiscalItem>,
  bundle: PedidoBundle,
  isInterstate: boolean,
  emitRtc = false,
  grupos: ModoGruposImposto = modoGruposFor(bundle),
  simples: ReadonlyArray<IbsCbsSimplesItem | null> | null = null,
): GeneratorItem[] {
  const cfopField = isInterstate ? 'cfopInterestadual' : 'cfop';
  const vDescByIndex = apportionDescontos(items, bundle);
  return items.map((it, i) => {
    const where = `pedido '${bundle.pedidoId}' item ${it.itemIndex} (produto '${it.produtoUid}')`;
    // The per-field operação fallback is SHARED (`@delfrance/schemas`, #745): a
    // marketplace registering this produto's fiscal data must say what this nota
    // says. The throws stay here — absence is the nota's decision to make.
    const campos = camposProdutoFiscal(it.imposto, bundle.operacao);
    const cfop = campos[cfopField];
    if (!cfop) {
      throw new NFeOrchestratorError(
        `${where}: no ${cfopField} — neither imposto.${cfopField} nor operacao.${cfopField} is set`,
      );
    }
    const NCM = campos.NCM;
    if (!NCM) {
      throw new NFeOrchestratorError(
        `${where}: no NCM — neither imposto.NCM nor operacao.NCM is set`,
      );
    }
    const unidade = campos.unidade;
    if (!unidade) {
      throw new NFeOrchestratorError(
        `${where}: no unidade — neither imposto.unidade nor operacao.unidade is set`,
      );
    }
    // CEST is optional — required only when the product is in the CEST
    // list. Item wins, operação as fallback, omit when neither set.
    const CEST = campos.CEST;

    const cProd = it.sku ?? it.gtin!; // guarded in flattenAndValidate
    const cEAN = gtinFiscal(it.gtin) ?? 'SEM GTIN';
    const vDesc = vDescByIndex[i]!;
    if (vDesc > it.vProdBruto) {
      throw new NFeOrchestratorError(
        `${where}: desconto (R$ ${vDesc.toFixed(2)}) exceeds the gross item value ` +
          `(R$ ${it.vProdBruto.toFixed(2)}) — check descontoUnitario/descontoTotal`,
      );
    }
    return {
      nItem: i + 1,
      cProd,
      cEAN,
      xProd: it.nomeDeVenda!, // guarded in flattenAndValidate
      NCM,
      ...(CEST ? { CEST } : {}),
      // The remaining `<prod>` children, straight off the resolved tier — the
      // resolver picks ONE tier whole, so there is no per-field fallback to the
      // operação here (unlike CEST above, which the operação can supply).
      // `buildProd` validates the NVE format and enforces the XSD's
      // CEST-required group around `indEscala`/`CNPJFab`.
      ...(it.imposto.NVE && it.imposto.NVE.length > 0 ? { NVE: it.imposto.NVE } : {}),
      ...(it.imposto.indEscala != null ? { indEscala: it.imposto.indEscala } : {}),
      ...(it.imposto.CNPJFab ? { CNPJFab: it.imposto.CNPJFab } : {}),
      ...(it.imposto.cBenef ? { cBenef: it.imposto.cBenef } : {}),
      ...(it.imposto.extipi ? { EXTIPI: it.imposto.extipi } : {}),
      CFOP: cfop,
      uCom: unidade,
      qCom: it.quantidade,
      vUnCom: it.precoDeVenda,
      // `<prod><vProd>` is GROSS (qCom × vUnCom) so SEFAZ rule 629 holds; the
      // discount rides in `<vDesc>` and `vNF = Σ(vProd − vDesc)`.
      vProd: it.vProdBruto,
      ...(vDesc > 0 ? { vDesc } : {}),
      cEANTrib: cEAN,
      uTrib: unidade,
      qTrib: it.quantidade,
      vUnTrib: it.precoDeVenda,
      indTot: indTotFor(it),
      ...(simples?.[i] ? { cAtivSN: simples[i].cAtivSN } : {}),
      // Tribute base stays net-of-unit-discount (`it.vProd`, matches the legacy
      // Flutter `item.subtotal`), unaffected by the gross wire value above.
      impostoXml: buildItemImpostoXml(
        it,
        emitRtc,
        grupos,
        ajusteDoItem(bundle, it),
        simples?.[i] ?? undefined,
        where,
      ),
      // det/DFeReferenciado (#330) — judged by the document rules in projetarNota.
      ...(it.dfeReferenciado
        ? {
            dfeReferenciado: {
              chaveAcesso: it.dfeReferenciado.chaveAcesso,
              ...(it.dfeReferenciado.nItem != null ? { nItem: it.dfeReferenciado.nItem } : {}),
            },
          }
        : {}),
    };
  });
}

/**
 * Why an item whose resolved imposto carries `configuracaoISSQN` is refused
 * (#1656). This is an ERP policy, not an XSD-shape rule: the engine CAN build
 * the det's `<ISSQN>` group, but an NF-e conjugada needs more than that, and
 * none of it is emitted here:
 *   - no `<ISSQNtot>` — `aggregateISSQN` has no caller, so the ISS totals never
 *     reach the wire, nor do the vPIS/vCOFINS it does not sum (608/609);
 *   - the service's `vProd` still counts in `ICMSTot.vProd` (`aggregateTotals`),
 *     where a conjugada reports it as `ISSQNtot.vServ`;
 *   - `buildISSQN` copies the config's `vBC`/`vISSQN` verbatim, and the editor
 *     stores them as fixed R$ per produto/categoria/operação, so every sale
 *     would carry the same ISS base and value whatever its price or quantity.
 * The legacy Flutter app never emitted ISSQN either. The refusal is thrown in
 * `buildItemImpostoXml`, so it rides #506's seat: no número is consumed.
 */
const ISSQN_NAO_SUPORTADO =
  "ISSQN (configuracaoISSQN) is not supported for emission — this ERP emits no <ISSQNtot> (NF-e conjugada, #1656). Remove the ISSQN config from the item's imposto (produto, categoria, regra or operação)";

/**
 * `buildImpostoXml` for one item, with the engine's operator-fixable tribute
 * errors (`NFeTributeError` — a partial ICMSSN500/900 sub-group, a missing
 * CSOSN sub-config, CRT 3/4, a draft `configuracaoIBSCBS` while RTC is on —
 * and `TributeFormatError`, a value the wire format cannot carry) re-thrown as
 * `NFeOrchestratorError` prefixed with the item's `where`. That is the same
 * class `flattenAndValidate` and the CFOP / NCM / unidade checks above report:
 * the route answers 400 (not retried by the client) and the batch path files
 * it under errorCode 'NFeOrchestratorError'. Anything else is not an
 * operator-fixable config defect and is re-thrown untouched (rule 6).
 *
 * An imposto carrying `configuracaoISSQN` is refused the same way, before the
 * engine is called (`ISSQN_NAO_SUPORTADO`, #1656). Being here, inside
 * `buildGenItems`, is what keeps it from failing a member that will not
 * generate. The single path generates before the allocation's first write and
 * never for a stored-bytes, EPEC, skip or in-flight doc. The batch dry-runs it
 * for EVERY prepped member through `assertNotaBuildable` (`tributePreflight`),
 * but `runChunkAllocateTx` applies that verdict only to a member that would
 * allocate or regenerate, and discards it for those docs. Never move it into
 * `prepareEmission`, whose throw fails the member whatever its nfev4 doc holds.
 */
function buildItemImpostoXml(
  it: FiscalItem,
  emitRtc: boolean,
  grupos: ModoGruposImposto,
  ajuste: AjusteIbsCbsItem | undefined,
  simples: IbsCbsSimplesItem | undefined,
  where: string,
): string {
  if (it.imposto.configuracaoISSQN != null) {
    throw new NFeOrchestratorError(`${where}: ${ISSQN_NAO_SUPORTADO}`);
  }
  try {
    // `qTrib` is the per-unit PIS/COFINS `qBCProd` (CST 03, and CST 49–99 with
    // `vAliqProd`); it equals the det's `<qTrib>` by construction — both come
    // from `it.quantidade`. The PIS/COFINS percent base stays `it.vProd` (net
    // of the unit discount), in parity with PISAliq and RTC, and is the same
    // `vBaseTributavel` the aggregateTotals item above sums from.
    return buildImpostoXml(
      it.imposto,
      { vProd: it.vProd, qTrib: it.quantidade },
      {
        emitRtc,
        grupos,
        ...(ajuste != null ? { ajuste } : {}),
        ...(simples != null ? { simples } : {}),
      },
    );
  } catch (err) {
    if (err instanceof NFeTributeError || err instanceof TributeFormatError) {
      throw new NFeOrchestratorError(`${where}: ${err.message}`);
    }
    throw err;
  }
}

/**
 * Dry-run the shared projection before allocating batch invoice numbers.
 * The batch path needs it because its chunk transaction
 * commits the nNF and a chave-less placeholder BEFORE generating, so a throw
 * at generation consumes an nNF and leaves a placeholder needing fix +
 * re-emit or inutilização (none in AC/BA/SP from 01/11/2026 — Ajuste SINIEF
 * 40/2026). `emitir.ts` runs it per member after prep
 * (`tributePreflight`) and `runChunkAllocateTx` applies the verdict only to a
 * member that would allocate or regenerate — never to one whose nfev4 doc is
 * skipped or retransmitted from stored bytes. The single path does not use
 * it: its transaction generates before its first write.
 *
 * Both paths call `projetarNota` with the same captured bundle, `items` and
 * `emitRtc`, so they report the same errors in the same order.
 */
export function assertNotaBuildable(
  bundle: PedidoBundle,
  items: ReadonlyArray<FiscalItem>,
  emitRtc: boolean,
): void {
  projetarNota(bundle, items, emitRtc);
}

/**
 * `det.prod.indTot` for a fiscal item — `'0'` only when the resolved imposto
 * explicitly opts the item out of the NF-e totals (`compoeValorTotalDaNFe ===
 * false`; absent/null = composes, the legacy Flutter default). Computed ONCE
 * and consumed by the det projection, the discount apportionment AND the
 * totals aggregation, so the wire flag and the ICMSTot gating can never
 * diverge (#398 — `compoeValorTotalDaNFe` used to never reach emission).
 */
export function indTotFor(it: FiscalItem): '0' | '1' {
  return it.imposto.compoeValorTotalDaNFe === false ? '0' : '1';
}

/** Σ net subtotal (`it.vProd`) of the items that compose the NF-e total. */
function vTotNetQueCompoe(items: ReadonlyArray<FiscalItem>): number {
  return roundReais(items.reduce((sum, it) => sum + (indTotFor(it) !== '0' ? it.vProd : 0), 0));
}

/**
 * The pedido-level `descontoTotal` that actually lowers vNF — what
 * {@link apportionDescontos} spreads over the composing items. 0 when it is
 * absent, not a finite positive number, or when no item composes the total
 * (there is nothing to apportion it over, so it never reaches vNF). The ONE
 * reader of the field, shared with {@link separarPagamentoDeFreteFob}, so the
 * discount the payments are measured against is the discount the nota applied.
 */
export function descontoDoPedidoNaNota(
  items: ReadonlyArray<FiscalItem>,
  bundle: PedidoBundle,
): number {
  const rawTotal = Number((bundle.pedido as { descontoTotal?: unknown }).descontoTotal ?? 0);
  const descontoTotal = Number.isFinite(rawTotal) && rawTotal > 0 ? roundReais(rawTotal) : 0;
  return descontoTotal > 0 && vTotNetQueCompoe(items) > 0 ? descontoTotal : 0;
}

/**
 * Apportion the pedido-level `descontoTotal` across items, returning each item's
 * total `<vDesc>` (its unit discount `descontoUnitário × qtd` PLUS its share of
 * the order-level discount). The order discount is split proportional to each
 * item's net subtotal (`it.vProd`) so `Σ vDesc` exactly equals
 * `Σ(descUnit×qtd) + descontoTotal`.
 *
 * Items with `indTot='0'` (não compõem o total, #398) take NO share of the
 * order-level discount — their value never enters ICMSTot.vProd, so a share
 * allocated to them would silently vanish from the totals `vDesc`/`vNF`.
 * They keep their own unit discount on the det. The running-cumulative pin
 * lands on the last COMPOSING item for the same reason.
 *
 * Uses the **rounded-running-cumulative** method: each item's order share is
 * `round(cumulativeWeightThroughItem / vTotNet × descontoTotal) − alreadyAllocated`.
 * Because the rounded cumulative target is monotonic non-decreasing and capped at
 * `descontoTotal` on the last item, every share is `≥ 0` and the sum lands exactly
 * on `descontoTotal` — no over-allocation and no negative remainder.
 *
 * The naïve "round each share independently, last item takes the remainder"
 * approach (like the legacy Flutter generator, `.old/…/pedido_nfe_base.dart:907`)
 * overshoots when several proportional shares land on a half-cent: e.g. a R$0,50
 * discount over 20 equal items rounds each 0,025 share up to 0,03, summing to
 * R$0,57 > R$0,50 and forcing a negative last share. Flutter threw on that; we
 * avoid it entirely so no valid order fails to emit.
 */
export function apportionDescontos(
  items: ReadonlyArray<FiscalItem>,
  bundle: PedidoBundle,
): number[] {
  const descontoTotal = descontoDoPedidoNaNota(items, bundle);
  const composes = items.map((it) => indTotFor(it) !== '0');
  const vTotNet = vTotNetQueCompoe(items);
  const apportion = descontoTotal > 0;
  const lastComposing = composes.lastIndexOf(true);
  let weightSoFar = 0;
  let allocated = 0;
  return items.map((it, i) => {
    const unitDesc = roundReais((it.descontoUnitario ?? 0) * it.quantidade);
    let orderShare = 0;
    if (apportion && composes[i]) {
      weightSoFar = roundReais(weightSoFar + it.vProd);
      // Cumulative discount that should be allocated through this item; the last
      // composing item is pinned to the full descontoTotal so rounding never
      // leaks a cent.
      const cumTarget =
        i === lastComposing ? descontoTotal : roundReais((weightSoFar / vTotNet) * descontoTotal);
      orderShare = roundReais(cumTarget - allocated);
      allocated = roundReais(allocated + orderShare); // == cumTarget
    }
    return roundReais(unitDesc + orderShare);
  });
}

/**
 * `<xPag>` of the single tPag=99 payment {@link separarPagamentoDeFreteFob}
 * sends for a marketplace pedido whose payments include a FOB freight or the
 * pedido-level discount.
 */
export const DESCRICAO_PAGAMENTO_MARKETPLACE = 'Pagamento via marketplace';

/** What {@link separarPagamentoDeFreteFob} decided about the freight. */
export interface FreteForaDaNota {
  /** The freight outside the nota (`frete.valorCobrado`, rounded); 0 when not applicable. */
  readonly valor: number;
  /**
   * The payments were adjusted: on a marketplace, replaced by one tPag=99
   * payment of vNF (also when only the pedido's discount, not a freight,
   * explained the surplus — {@link valor} is then 0); elsewhere, a pagamento
   * dropped or the lone one reduced by exactly {@link valor}.
   */
  readonly excluido: boolean;
  /**
   * The freight explains Σ vPag − vNF to the cent, yet no pagamento could be
   * identified as paying it — `'nenhum'`: several pagamentos, none equal to
   * it; `'ambiguo'`: several equal to it that the nota would tell apart.
   * Nothing was changed; the caller's guard still throws and names the freight.
   * `null` otherwise.
   */
  readonly naoCasou: 'nenhum' | 'ambiguo' | null;
}

/**
 * Leave a freight the nota does not carry OUT of `<pag>` (and `<cobr>`).
 *
 * Under any modalidade but CIF (`'0'`) the freight is not in vNF — only CIF
 * stamps `vFrete` (see `somarNota`). But a channel can still have
 * collected it from the buyer: Mercado Livre imports as FOB (`'1'`) and
 * registers the shipment's own payment (`GET /shipments/{id}/payments`) as a
 * second pagamento beside the order's, or folds `shipping_cost` into the
 * order payment's `valor`. Both stay on the pedido on purpose — `valorCobrado`
 * carries the freight under every modalidade and drives `pago` — so the fix
 * lives HERE, in the nota's projection: a payment for a freight outside the
 * nota is not a payment of the nota. Without it Σ vPag > vNF, and on a
 * marketplace (no troco) that is cStat 866 on every order whose buyer paid
 * shipping. Legacy Flutter hid it as a `<vTroco>` on every channel
 * (`pedido_nfe_base.dart:1858`); a troco on a card payment is fiction.
 *
 * ⚠️ SCOPE — each bound is pinned by a test.
 *
 * **Marketplace** (`integracaoTipo` known and `ehMarketplace`, Lucas
 * 2026-12-14): the recorded payments may carry, above vNF, the freight outside
 * the nota (non-CIF, charged) PLUS the pedido-level discount the nota applied
 * (`descontoDoPedido`, Lucas 2026-12-16). Mercado Livre is why the second term
 * exists: its importer records a payment GROSS (`transaction_amount +
 * shipping_cost`, legacy parity) while its coupon (`Σ coupon_amount`) lands in
 * `descontoTotal` and lowers vNF, so a coupon order's surplus is freight +
 * coupon — pedido 2000020217028288: 34.44 + 12.99 recorded, a 1.72 coupon,
 * vNF 32.72 — and a coupon order with no freight carries the coupon alone.
 * When `0 < Σ vPag − vNF ≤ freight + discount`, the recorded payments are
 * replaced by ONE payment — tPag=99, vPag = vNF, xPag
 * {@link DESCRICAO_PAGAMENTO_MARKETPLACE}, à vista, no `<card>`, no duplicata.
 * The marketplace settles the money, so which recorded leg paid what does not
 * need to be guessed. A surplus ABOVE that sum is explained by neither (a
 * duplicated payment) and keeps the 866. A CIF freight is IN vNF and is never
 * part of the allowance; Σ vPag is taken as the wire sends it, so the CIF
 * single-payment override (already vNF) is never replaced. A null tipo is not
 * a marketplace here: the description would claim one. Decided knowing the
 * real card/PIX type stops reaching SEFAZ for these notas. Whether ML funds
 * its coupon — so that it would be no discount on the nota at all — is an
 * open accountant question; this keeps the nota's value as it was.
 *
 * **Every other channel** — only when the freight is outside the nota
 * (`modalidade !== cif`) AND was charged (`valorCobrado > 0`); the discount
 * plays no part. The exact rule below:
 *  - Only when Σ vPag − vNF equals that freight **to the cent** — Σ vPag
 *    including a troca's returned-goods credit (`ctx.creditoTroca`, capped by
 *    `limiteDoCreditoDaTroca`), which pays the nota as surely as a pagamento
 *    does. An excess of
 *    10.01 against a 10.00 freight, or of TWICE the freight (the order payment
 *    already folded `shipping_cost` in AND the shipment payment was registered
 *    too — a real duplicate), changes nothing: the guard keeps throwing.
 *  - A pagamento whose rounded `valor` equals the freight is dropped. When
 *    SEVERAL match, one is dropped only if they are indistinguishable on the
 *    nota — the same `<detPag>` and the same duplicata fields `<cobr>` reads
 *    (`duplicata`, `vencimento`, `nFat`). Equal amounts alone do not make
 *    them interchangeable: with `[dinheiro 10, duplicata 90, duplicata 10]`
 *    dropping the wrong 10 keeps the freight's cash and cuts the merchandise
 *    fatura to 90 (Codex, PR #2449). Otherwise nothing changes (`'ambiguo'`).
 *  - Otherwise a LONE pagamento is reduced by the freight (it folded
 *    `shipping_cost`), mirroring the CIF single-payment override.
 *  - Otherwise (several pagamentos, none equal to the freight) nothing is
 *    invented: `naoCasou: 'nenhum'` lets the guard name the freight.
 * Channel-agnostic, and run BEFORE the troco decision, so a FOB freight is
 * never turned into change on a cash sale either.
 *
 * Amounts are compared through `roundReais`, the same rounding
 * `buildPaymentsFromPagamentos` and the Σ guard apply. Pure.
 */
export function separarPagamentoDeFreteFob(
  pagamentos: ReadonlyArray<Pagamento>,
  ctx: {
    vNF: number;
    frete: FreteDoPedido | null;
    integracaoTipo?: IntegracaoTipo | null;
    /** {@link descontoDoPedidoNaNota} — read on a marketplace only. */
    descontoDoPedido?: number;
    /**
     * {@link creditoDaTroca} — read OFF a marketplace only. No marketplace
     * importer writes `itensDevolvidos`, so the marketplace arm never sees one.
     */
    creditoTroca?: number;
  },
): { pagamentos: ReadonlyArray<Pagamento>; freteForaDaNota: FreteForaDaNota } {
  const nada = (valor: number, naoCasou: FreteForaDaNota['naoCasou'] = null) => ({
    pagamentos,
    freteForaDaNota: { valor, excluido: false, naoCasou },
  });
  const frete = ctx.frete;
  const valorFreteFob =
    frete == null || frete.modalidade === MODALIDADE_FRETE.cif
      ? 0
      : roundReais(frete.valorCobrado ?? 0);
  // `!(x > 0)` also folds a NaN to 0.
  const valorFrete = valorFreteFob > 0 ? valorFreteFob : 0;

  const marketplace = ctx.integracaoTipo != null && ehMarketplace(ctx.integracaoTipo);
  if (marketplace) {
    const descontoBruto = roundReais(ctx.descontoDoPedido ?? 0);
    const desconto = descontoBruto > 0 ? descontoBruto : 0;
    const permitido = roundReais(valorFrete + desconto);
    // Σ as the WIRE would send it: the CIF single-payment override has already
    // made a lone payment equal vNF, and that payment keeps its real tPag.
    const somaNaNota = roundReais(
      buildPaymentsFromPagamentos(pagamentos, { vNF: ctx.vNF, frete }).reduce(
        (sum, pay) => sum + pay.vPag,
        0,
      ),
    );
    const excessoNaNota = roundReais(somaNaNota - ctx.vNF);
    if (excessoNaNota > 0 && excessoNaNota <= permitido) {
      const unico = pagamentoSchema.parse({
        valor: roundReais(ctx.vNF),
        forma_de_pagamento: FORMA_PAGAMENTO.outros,
        descricaoPagamento: DESCRICAO_PAGAMENTO_MARKETPLACE,
        aVista: true,
        duplicata: false,
      });
      return {
        pagamentos: [unico],
        freteForaDaNota: { valor: valorFrete, excluido: true, naoCasou: null },
      };
    }
    return nada(valorFrete);
  }

  if (!(valorFrete > 0)) return nada(0);
  const pagantes = pagamentos.filter((p) => p.forma_de_pagamento !== FORMA_PAGAMENTO.sem_pagamento);
  const soma = roundReais(pagantes.reduce((sum, p) => sum + roundReais(p.valor), 0));
  // A troca's returned goods pay part of the nota too (`comCreditoDaTroca`
  // states them after this). Count them here, or the freight hides inside the
  // shortfall the credit then fills: vNF 100, returned 40, FOB freight 20, PIX
  // 80 would emit PIX 80 + crédito loja 20 instead of PIX 60 + crédito loja 40
  // (Codex, PR #2600). Capped like the line itself: credit above the nota —
  // counting a crédito loja already registered — is store credit.
  const creditoNaNota = limiteDoCreditoDaTroca(
    ctx.creditoTroca ?? 0,
    ctx.vNF,
    pagantes
      .filter((p) => p.forma_de_pagamento === FORMA_PAGAMENTO.credito_loja)
      .reduce((sum, p) => sum + roundReais(p.valor), 0),
  );
  const excesso = roundReais(soma + creditoNaNota - ctx.vNF);
  if (excesso !== valorFrete) return nada(valorFrete);

  const candidatos: number[] = [];
  pagamentos.forEach((p, i) => {
    if (
      p.forma_de_pagamento !== FORMA_PAGAMENTO.sem_pagamento &&
      roundReais(p.valor) === valorFrete
    ) {
      candidatos.push(i);
    }
  });
  if (candidatos.length > 1) {
    const naNota = (p: Pagamento) =>
      JSON.stringify({
        pag: buildPaymentsFromPagamentos([p])[0],
        duplicata: p.duplicata,
        vencimento: p.vencimento ?? null,
        nFat: p.nFat ?? null,
      });
    const primeiro = naNota(pagamentos[candidatos[0]!]!);
    if (candidatos.some((i) => naNota(pagamentos[i]!) !== primeiro)) {
      return nada(valorFrete, 'ambiguo');
    }
  }
  const doFrete = candidatos.length > 0 ? candidatos[candidatos.length - 1]! : -1;
  if (doFrete !== -1) {
    return {
      pagamentos: pagamentos.filter((_, i) => i !== doFrete),
      freteForaDaNota: { valor: valorFrete, excluido: true, naoCasou: null },
    };
  }
  if (pagantes.length === 1) {
    const unico = pagantes[0]!;
    return {
      pagamentos: pagamentos.map((p) =>
        p === unico ? { ...p, valor: roundReais(roundReais(p.valor) - valorFrete) } : p,
      ),
      freteForaDaNota: { valor: valorFrete, excluido: true, naoCasou: null },
    };
  }
  return nada(valorFrete, 'nenhum');
}

/**
 * Project filtered Pagamentos into typed `Payment` entries — mirrors
 * Flutter's `pedido_nfe_base.dart:1766` (`get pag`) field-for-field:
 *
 *   - empty list → single `tPag='90'` (sem pagamento), `vPag=0` (Flutter's
 *     `1768–1776` default — SEFAZ-safe, no `<xPag>` needed).
 *   - per Pagamento: `tPag` = `forma_de_pagamento` padded to 2 digits;
 *     `vPag` = `valor` ONLY (or 0 when `forma=90`). **`juros` is deliberately
 *     excluded** (diverging from Flutter, which pre-dated NT 2025.001):
 *     interest is gateway/marketplace financing cost, not part of the
 *     operation value — it is absent from `vNF` and from the app's own
 *     paid-reconcile (`pageModel` compares `valor` vs `valorCobrado`), so
 *     including it makes Σ vPag > vNF with no `<vTroco>` → SEFAZ rejection
 *     866 (YA03-20). If the company ever charges its own financing, the
 *     correct path is folding it into `vNF` via `extras.vOutro` (+ det[0]
 *     stamping, mirroring `vFrete`) — NOT re-adding it here.
 *   - `indPag`: `'1'` (a prazo) whenever `duplicata === true` — a duplicata
 *     is by definition a prazo, and `aVista` defaults to true on the schema,
 *     so trusting it would emit `indPag='0'` alongside a `<cobr>` block →
 *     SEFAZ rejection 853 (Y09-40). Otherwise from `aVista` (0=à vista,
 *     1=a prazo).
 *   - `xPag` is stamped ONLY when `forma=99` (outros) — the absence of it
 *     on `tPag='99'` is exactly what triggers SEFAZ cStat=441. Falls back
 *     to `'Outro'` when `descricaoPagamento` is blank (Flutter line 1801).
 *   - `card` is stamped ONLY when `cartao != null` AND `forma != 99` —
 *     mirror of `pedido_nfe_base.dart:1812`. NB: SEFAZ NT 2022.001
 *     REQUIRES the `<card>` block on every card-like tPag (03 crédito,
 *     04 débito, **17 PIX**), so card-like Pagamentos must arrive with
 *     `cartao` already populated by the payment-gateway integration —
 *     otherwise SEFAZ rejects with cStat=391. We do not auto-stamp a
 *     placeholder here on purpose: silent defaults make fiscal bugs
 *     invisible.
 *   - **frete-emitente single-payment override**: when the issuer
 *     contracts the carrier (`frete.modalidade='0'`), frete has a
 *     non-zero `valorCobrado`, AND there's exactly one pagamento
 *     (whose forma isn't 90 — sem pagamento), Flutter overrides the
 *     payment's `vPag` to `vNF` so the wire reflects "the customer
 *     pays this amount, which includes the freight cost". Mirror of
 *     `pedido_nfe_base.dart:1790-1821`. `ajusteFreteEmitente: false` turns it
 *     off — a troca, where the lone pagamento is only the difference and the
 *     returned items pay the rest (`comCreditoDaTroca`); raising it to vNF would
 *     hide that credit behind the right total with the wrong tPag.
 */
export function buildPaymentsFromPagamentos(
  pagamentos: ReadonlyArray<Pagamento>,
  ctx: { vNF: number; frete: FreteDoPedido | null; ajusteFreteEmitente?: boolean } = {
    vNF: 0,
    frete: null,
  },
): Payment[] {
  if (pagamentos.length === 0) {
    return [{ tPag: '90', vPag: 0 }];
  }
  const freteEmitenteOverride =
    ctx.ajusteFreteEmitente !== false &&
    pagamentos.length === 1 &&
    ctx.frete?.modalidade === MODALIDADE_FRETE.cif &&
    (ctx.frete.valorCobrado ?? 0) > 0;

  return pagamentos.map((p): Payment => {
    const isOutros = p.forma_de_pagamento === FORMA_PAGAMENTO.outros;
    const isSemPag = p.forma_de_pagamento === FORMA_PAGAMENTO.sem_pagamento;
    const tPag = String(p.forma_de_pagamento).padStart(2, '0') as Payment['tPag'];
    let vPag: number;
    if (isSemPag) {
      vPag = 0;
    } else if (freteEmitenteOverride) {
      vPag = ctx.vNF;
    } else {
      // Round at the source so the wire (<vPag> via toFixed), the Σ vPag ↔ vNF
      // guard and SEFAZ's own YA03 summation all see the SAME 2-decimal value —
      // pagamentoSchema.valor has no decimal constraint, and a sub-cent valor
      // rounded differently in each place would let the guard pass a note the
      // wire mis-sums (or block one SEFAZ would accept).
      vPag = roundReais(p.valor);
    }
    // A duplicata is by definition a prazo — see the doc block above.
    const indPag: NonNullable<Payment['indPag']> = p.duplicata || !p.aVista ? '1' : '0';

    let xPag: string | undefined;
    if (isOutros) {
      const desc = (p.descricaoPagamento ?? '').trim();
      const cleaned = sanitizeNFeText(desc.length > 0 ? desc : 'Outro', 60);
      xPag = cleaned ?? 'Outro';
    }

    const card = p.cartao != null && !isOutros ? buildCardFromCartao(p.cartao) : undefined;

    return {
      tPag,
      vPag,
      indPag,
      ...(xPag ? { xPag } : {}),
      ...(card ? { card } : {}),
    };
  });
}

/**
 * Project the pass-through `Pagamento.cartao` blob into the typed
 * `Payment.card`. The schema declares `cartao` as `z.unknown()` (Flutter's
 * Cartao model is wider than SEFAZ needs), so we narrow defensively and
 * skip the whole block when `tpIntegra` is missing — emitting a `<card>`
 * without `tpIntegra` would be invalid against the XSD and trigger
 * cStat=391.
 *
 * Flutter source: `.old/packages/pedido/lib/src/models.dart` Cartao
 * (used at `pedido_nfe_base.dart:1812–1820`).
 */
export function buildCardFromCartao(cartao: unknown): NonNullable<Payment['card']> | undefined {
  if (cartao == null || typeof cartao !== 'object') return undefined;
  const c = cartao as Record<string, unknown>;
  const tpIntegraRaw = c.tpIntegra;
  const tpIntegraStr = typeof tpIntegraRaw === 'number' ? String(tpIntegraRaw) : tpIntegraRaw;
  if (tpIntegraStr !== '1' && tpIntegraStr !== '2') return undefined;
  const card: NonNullable<Payment['card']> = { tpIntegra: tpIntegraStr };
  if (typeof c.cnpj_instituicao === 'string') card.CNPJ = c.cnpj_instituicao;
  if (typeof c.bandeira === 'string') card.tBand = c.bandeira;
  else if (typeof c.bandeira === 'number') card.tBand = String(c.bandeira);
  if (typeof c.cAut === 'string') card.cAut = c.cAut;
  return card;
}

/**
 * Project `pedido.freteInicial` into the typed `<transp>` input.
 * Mirrors Flutter `pedido_nfe_base.dart:1504-1702`:
 *   - null frete OR modalidade='9' → just modFrete='9'.
 *   - Otherwise route on modalidade and forward transporta / veicTransp /
 *     reboque / vol / vagao / balsa as available.
 *
 * Free-text fields go through `sanitizeNFeText` (maxLen per XSD): xNome /
 * xEnder / xMun ≤60, vol[i].esp / marca / nVol ≤60, vol[i].lacres[j] ≤60.
 * We don't gate on a specific modalidade beyond '9' — every other code
 * carries the same optional sub-blocks at the XSD level; emit what we have.
 */
export function buildTranspFromFrete(frete: FreteDoPedido | null): {
  modFrete: '0' | '1' | '2' | '3' | '4' | '9';
  transporta?: NonNullable<Parameters<typeof buildTranspXml>[0]>['transporta'];
  veicTransp?: NonNullable<Parameters<typeof buildTranspXml>[0]>['veicTransp'];
  reboque?: NonNullable<Parameters<typeof buildTranspXml>[0]>['reboque'];
  vol?: NonNullable<Parameters<typeof buildTranspXml>[0]>['vol'];
  vagao?: string;
  balsa?: string;
} {
  if (frete == null || frete.modalidade === MODALIDADE_FRETE.semTransporte) {
    return { modFrete: '9' };
  }
  const out: ReturnType<typeof buildTranspFromFrete> = { modFrete: frete.modalidade };

  if (frete.transportadora) {
    // `freteInicial.transportadora` carries the Flutter wire names
    // (cnpj/ie/nome/endereco/municipio/uf — see `transportadoraSchema`);
    // the XSD names (CNPJ/IE/xNome/xEnder/xMun/UF) exist only from this
    // projection onward. Flutter parity: pedido_nfe_base.dart:1521-1527 —
    // the legacy wire has no CPF carrier, only a 14-digit `cnpj`, and the
    // IE is stripped to alphanumerics before emission.
    const t = frete.transportadora;
    const transporta: NonNullable<typeof out.transporta> = {};
    if (typeof t.cnpj === 'string' && t.cnpj) transporta.CNPJ = t.cnpj;
    const xNome = sanitizeNFeText(t.nome, 60);
    if (xNome) transporta.xNome = xNome;
    if (typeof t.ie === 'string') {
      const ie = t.ie.replace(/[^0-9A-Za-z]/g, '');
      if (ie) transporta.IE = ie;
    }
    const xEnder = sanitizeNFeText(t.endereco, 60);
    if (xEnder) transporta.xEnder = xEnder;
    const xMun = sanitizeNFeText(t.municipio, 60);
    if (xMun) transporta.xMun = xMun;
    if (typeof t.uf === 'string' && t.uf) {
      transporta.UF = t.uf as NonNullable<typeof transporta.UF>;
    }
    if (Object.keys(transporta).length > 0) out.transporta = transporta;
  }

  if (frete.veiculo?.placa) {
    // Flutter wire: placa/uf/rntc (veiculoSchema) → XSD placa/UF/RNTC.
    out.veicTransp = {
      placa: frete.veiculo.placa,
      ...(frete.veiculo.uf
        ? { UF: frete.veiculo.uf as NonNullable<typeof out.veicTransp>['UF'] }
        : {}),
      ...(frete.veiculo.rntc ? { RNTC: frete.veiculo.rntc } : {}),
    };
  }

  if (frete.reboques && frete.reboques.length > 0) {
    const reboques = frete.reboques
      .filter((r) => typeof r.placa === 'string' && r.placa)
      .map((r) => ({
        placa: r.placa as string,
        ...(r.uf ? { UF: r.uf as NonNullable<typeof out.veicTransp>['UF'] } : {}),
        ...(r.rntc ? { RNTC: r.rntc } : {}),
      }));
    if (reboques.length > 0) out.reboque = reboques;
  }

  if (frete.vagao) out.vagao = frete.vagao;
  if (frete.balsa) out.balsa = frete.balsa;

  if (frete.volumes && frete.volumes.length > 0) {
    // `pedido.freteInicial.volumes` carries the Flutter wire names
    // (quantidade/especie/numero/pesoBruto/pesoLiquido — see `volumeSchema`
    // in @delfrance/schemas); the NFe XSD names (qVol/esp/nVol/pesoB/pesoL)
    // exist only from this projection onward.
    const vols = frete.volumes.map((v) => {
      const vol: NonNullable<typeof out.vol>[number] = {};
      if (typeof v.quantidade === 'number' && Number.isInteger(v.quantidade) && v.quantidade >= 0) {
        vol.qVol = v.quantidade;
      }
      const esp = sanitizeNFeText(v.especie, 60);
      if (esp) vol.esp = esp;
      const marca = sanitizeNFeText(v.marca, 60);
      if (marca) vol.marca = marca;
      const nVol = sanitizeNFeText(v.numero, 60);
      if (nVol) vol.nVol = nVol;
      if (typeof v.pesoLiquido === 'number' && v.pesoLiquido >= 0) vol.pesoL = v.pesoLiquido;
      if (typeof v.pesoBruto === 'number' && v.pesoBruto >= 0) vol.pesoB = v.pesoBruto;
      if (Array.isArray(v.lacres) && v.lacres.length > 0) {
        // Seal numbers → <lacres><nLacre> (Flutter parity:
        // pedido_nfe_base.dart:1548). toVol wraps each string.
        const lacres = v.lacres
          .map((l) => sanitizeNFeText(typeof l === 'string' ? l : null, 60))
          .filter((l): l is string => l !== null);
        if (lacres.length > 0) vol.lacres = lacres;
      }
      return vol;
    });
    out.vol = vols;
  }

  return out;
}

/**
 * Project the duplicata-style pagamentos into a `<cobr>` block.
 * Mirror of Flutter `pedido_nfe_base.dart:487-521`:
 *   - Filter pagamentos where `duplicata === true`.
 *   - Empty → return undefined (orchestrator omits `<cobr>`).
 *   - Otherwise: fat = { vOrig, vLiq } summing all duplicata vPag;
 *     dup[] one per duplicata with vDup + optional nDup + dVenc.
 *
 * `vDup`/`vOrig` use `valor` ONLY — `juros` is excluded for the same reason
 * as `vPag` (see `buildPaymentsFromPagamentos`): the duplicatas must stay
 * consistent with `<pag>` and `vNF`, or the NT 2025.001 payment-total rules
 * reject the note. Phase A doesn't apply `vDesc` at the fatura level.
 *
 * `ctx` mirrors `buildPaymentsFromPagamentos`: when the frete-emitente
 * single-payment override rewrites that payment's `vPag` to `vNF`, the same
 * value must flow into its `vDup`/`vOrig` — otherwise `<pag>` and `<cobr>`
 * disagree by the freight amount on the wire. `utcOffsetMinutes` is the
 * issuer's legal-time offset (`offsetForUF(filial.sede.estado)`) — `dVenc`
 * is a calendar DATE and must be read in the issuer's offset, not UTC
 * (#395: an evening-BRT vencimento instant is the NEXT day in UTC).
 */
export function buildCobrFromPagamentos(
  pagamentos: ReadonlyArray<Pagamento>,
  ctx: {
    vNF: number;
    frete: FreteDoPedido | null;
    utcOffsetMinutes?: number;
    /** Same switch as {@link buildPaymentsFromPagamentos}'s — the two must agree. */
    ajusteFreteEmitente?: boolean;
  } = {
    vNF: 0,
    frete: null,
  },
):
  | {
      fat?: { nFat?: string; vOrig?: string; vDesc?: string; vLiq?: string };
      dup?: ReadonlyArray<{ nDup?: string; dVenc?: string; vDup: string }>;
    }
  | undefined {
  // A forma=90 (sem pagamento) entry emits vPag=0 and represents no cobrança —
  // a stray duplicata flag on it must not produce a <cobr> block that the
  // <pag> totals contradict.
  const dups = pagamentos.filter(
    (p) => p.duplicata === true && p.forma_de_pagamento !== FORMA_PAGAMENTO.sem_pagamento,
  );
  if (dups.length === 0) return undefined;

  const freteEmitenteOverride =
    ctx.ajusteFreteEmitente !== false &&
    pagamentos.length === 1 &&
    ctx.frete?.modalidade === MODALIDADE_FRETE.cif &&
    (ctx.frete.valorCobrado ?? 0) > 0;

  // Issuer-offset calendar date (default: Brasília, for direct/test callers).
  const utcOffset = ctx.utcOffsetMinutes ?? -180;
  const dateInIssuerOffset = (instant: Date): string => {
    const { year, month, day } = datePartsInOffset(instant, utcOffset);
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };

  // SEFAZ rejects dVenc more than 10 years out (rejection 797, Y09-50,
  // NT 2025.001). Compare DATES (the wire carries YYYY-MM-DD) on the same
  // issuer-offset basis — an end-of-day vencimento exactly on the +10y date
  // must not false-throw.
  const nowParts = datePartsInOffset(new Date(), utcOffset);
  const dVencLimit = `${nowParts.year + 10}-${String(nowParts.month).padStart(2, '0')}-${String(
    nowParts.day,
  ).padStart(2, '0')}`;

  const dup = dups.map((p, i) => {
    // Same rounding + override rules as the payment's vPag (see above).
    const valor = freteEmitenteOverride ? ctx.vNF : roundReais(p.valor);
    const out: { nDup?: string; dVenc?: string; vDup: string } = {
      vDup: valor.toFixed(2),
    };
    out.nDup = String(i + 1).padStart(3, '0');
    if (p.vencimento != null) {
      // pagamento.vencimento is `microsSinceEpoch()` (µs since epoch); nullish
      // check, not truthy — 0 (Unix epoch) is a valid timestamp.
      const parsed = new Date(microsToMillis(p.vencimento));
      if (!Number.isNaN(parsed.getTime())) {
        const dVenc = dateInIssuerOffset(parsed); // YYYY-MM-DD, issuer offset
        if (dVenc > dVencLimit) {
          throw new NFeOrchestratorError(
            `duplicata ${i + 1}: vencimento '${dVenc}' is more than 10 years out ` +
              `(SEFAZ rejection 797) — check pagamento.vencimento`,
          );
        }
        out.dVenc = dVenc;
      }
    }
    return out;
  });

  // Sum the already-rounded per-dup values so fat.vOrig/vLiq equals Σ vDup
  // exactly — summing raw floats then rounding once can drift a cent from the
  // individually-rounded duplicatas.
  const vOrig = dup.reduce((acc, d) => acc + Number(d.vDup), 0);
  const nFat = (dups[0]?.nFat ?? '').trim() || dup[0]?.nDup || undefined;
  const fat: { nFat?: string; vOrig?: string; vDesc?: string; vLiq?: string } = {
    vOrig: vOrig.toFixed(2),
    vDesc: (0).toFixed(2),
    vLiq: vOrig.toFixed(2),
  };
  if (nFat) fat.nFat = nFat;
  return { fat, dup };
}

/**
 * Build the `<infAdic>` block by concatenating `pedido.infCpl` with
 * `operacao.infCpl` (in that order, separated by a space). Returns
 * undefined when both are empty so the orchestrator omits the block.
 * Mirror of Flutter `pedido_nfe_base.dart:538-546`.
 */
export function buildInfAdic(
  pedido: PedidoBundle['pedido'],
  operacao: Operacao,
): { infCpl?: string } | undefined {
  const pedidoCpl =
    typeof (pedido as { infCpl?: unknown }).infCpl === 'string'
      ? (pedido as { infCpl: string }).infCpl.trim()
      : '';
  const operacaoCpl = (operacao.infCpl ?? '').trim();
  const parts = [pedidoCpl, operacaoCpl].filter((s) => s.length > 0);
  if (parts.length === 0) return undefined;
  return { infCpl: parts.join(' ') };
}

/**
 * Build the `<exporta>` block when the operação is an export (idDest=3
 * on the wire — driven here by `operacao.ehExterior === true`).
 * `UFSaidaPais` is the UF the goods leave Brazil through (defaults to
 * the filial's UF); `xLocExporta` is the customs city (default: filial
 * city). Returns undefined for domestic operations.
 */
export function buildExporta(
  operacao: Operacao,
  filial: Filial,
):
  | {
      UFSaidaPais:
        | 'AC'
        | 'AL'
        | 'AM'
        | 'AP'
        | 'BA'
        | 'CE'
        | 'DF'
        | 'ES'
        | 'GO'
        | 'MA'
        | 'MG'
        | 'MS'
        | 'MT'
        | 'PA'
        | 'PB'
        | 'PE'
        | 'PI'
        | 'PR'
        | 'RJ'
        | 'RN'
        | 'RO'
        | 'RR'
        | 'RS'
        | 'SC'
        | 'SE'
        | 'SP'
        | 'TO';
      xLocExporta: string;
      xLocDespacho?: string;
    }
  | undefined {
  if (!operacao.ehExterior) return undefined;
  const ufRaw = filial.sede.estado;
  if (ufRaw === 'EX') {
    // 'EX' is the foreign-carrier placeholder used inside <transporta>,
    // not a valid emitter UF — SEFAZ rejects `<emit><enderEmit><UF>EX`.
    throw new NFeOrchestratorError(
      `filial.sede.estado='EX' is not a valid emitter UF for an export operation`,
    );
  }
  const cityRaw = sanitizeNFeText(filial.sede.cidade, 60);
  if (!cityRaw) {
    throw new NFeOrchestratorError(`pedido marked ehExterior=true but filial.sede.cidade is empty`);
  }
  return {
    UFSaidaPais: ufRaw,
    xLocExporta: cityRaw,
  };
}

/**
 * Build the `<infIntermed>` block from the loaded Integracao doc.
 * Mirror of Flutter `pedido_nfe_base.dart:523-536`. SEFAZ requires
 * both `CNPJ` and `idCadIntTran` when the operação flags
 * `indIntermed='1'`; missing either is a hard error here so the
 * operator fixes the Integracao record before SEFAZ rejects.
 */
export function buildInfIntermed(
  integracao: PedidoBundle['integracao'],
  operacao: Pick<Operacao, 'indIntermed'>,
  integracaoPath: string,
): GeneratorInput['infIntermed'] {
  if (operacao.indIntermed !== IND_INTERMED_OPERACAO.plataformaTerceiros) return undefined;
  if (!integracao?.cpf_cnpj || !integracao.idCadIntTran?.trim()) {
    throw new NFeOrchestratorError(
      `Confira o CNPJ do intermediador e o identificador no intermediador no cadastro da integração '${integracaoPath}'.`,
    );
  }
  return {
    CNPJ: integracao.cpf_cnpj,
    idCadIntTran: integracao.idCadIntTran,
  };
}
