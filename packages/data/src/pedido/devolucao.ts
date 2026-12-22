import { roundReais } from '@delfrance/core/money';
import {
  ESTADO_PEDIDO,
  FIN_NFE_OPERACAO,
  INTEGRACAO_TIPO,
  MODALIDADE_FRETE,
  ORIGEM_INCIDENTE,
  TIPO_NFE,
  TIPO_INCIDENTE,
  derivePedidoTotals,
  estadoPedidoSchema,
  canalAuditoriaDaIntegracao,
  contaIdFromRef,
  idFromRef,
  idIncidenteAuditoriaDevolucao,
  incidenteAuditoriaDevolucaoInicial,
  itemSubtotal,
  mesmoPrecoEmReais,
  pedidoMeta,
  pedidoSchema,
  pedidoTotal,
  podeTrocar,
  seedFreteInicial,
  toOuterRef,
  toOuterRefOrNull,
  type CanalAuditoriaDevolucao,
  type DfeReferenciadoItem,
  type ItemDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import {
  aplicarPlanoDeCopiaDeEndereco,
  buildEnderecoCopyOps,
  enderecoCopyReadPaths,
  type PedidoEnderecoCopyPlan,
} from './enderecoCopy';
import type { PedidoDataPort, PedidoDevolucaoDataPort, PedidoDocData, PedidoWriteOp } from './port';
import {
  lerNotasDeOrigem,
  referenciarItensDaDevolucao,
  referenciasPendentes as contarReferenciasPendentes,
  type NotaDeOrigem,
} from './referenciaDevolucao';
import { PedidoConflictError, buildIncidenteOp, remotelyChangedFields } from './usecases';
import { PEDIDO_COUNTER_PATH, mintNumeros, operacaoNumeroPrefix } from './numero';

/**
 * Devolução (returns) save-time side effects behind the SDK-agnostic port —
 * ports of the legacy Flutter flows (#488 troca / #551 devolução integral):
 * creating the entrada "devolução" pedido atomically with the origin-pedido
 * link updates, collecting the referenced NF-e chaves, and writing the
 * troca/devolução incidentes.
 */

/** Full doc path of a pedido. */
export const PEDIDO_PATH = (id: string): string => `pedidos/${id}`;

/**
 * Sentinel key for "no origin pedido" (avulso items) in the outer
 * `itensDevolvidos` map, and for "no produto" in the inner map — the legacy
 * `'NONE'` (see `pedidoSchema.itensDevolvidos`).
 */
const NONE_KEY = 'NONE';

type ItensDevolvidos = Record<string, Record<string, ItemDoPedido[]>>;

/** Extract the doc id from an outer-ref value; null for anything unparseable. */
function refIdOf(ref: unknown): string | null {
  if (typeof ref !== 'string' || ref === '') return null;
  const id = idFromRef(ref);
  return id === '' ? null : id;
}

/** Append `add` to a wire `entradasRelacionadas`/`saidasRelacionadas` value, deduped. */
function unionIds(current: unknown, add: string): string[] {
  const list = Array.isArray(current)
    ? current.filter((x): x is string => typeof x === 'string')
    : [];
  return list.includes(add) ? list : [...list, add];
}

// ---------------------------------------------------------------------------
// Operação de devolução
// ---------------------------------------------------------------------------

/** The operação the entrada devolução will be created under. */
export interface DevolucaoOperacaoInfo {
  /** `documents/operacao/<id>` (null when no operação could be resolved). */
  outerRef: string | null;
  id: string | null;
  nome: string | null;
  /** Whether the operação can emit a devolução NF-e (`ehFiscal` + `finNFe === 4`). */
  fiscalCapable: boolean;
  /**
   * The operação's "Auditar devolução no marketplace" switch
   * (`auditarDevolucaoMarketplace`). Only `true` counts: a legacy operação that
   * never stored the field reads `false`.
   */
  auditarMarketplace: boolean;
}

function toOperacaoInfo(id: string, operacao: Record<string, unknown>): DevolucaoOperacaoInfo {
  return {
    outerRef: toOuterRef(`operacao/${id}`),
    id,
    nome: typeof operacao.nome === 'string' ? operacao.nome : null,
    fiscalCapable: operacao.ehFiscal !== false && operacao.finNFe === FIN_NFE_OPERACAO.devolucao,
    auditarMarketplace: operacao.auditarDevolucaoMarketplace === true,
  };
}

function entradaAtiva(
  op: Record<string, unknown> | null | undefined,
): op is Record<string, unknown> {
  return op?.tipo === TIPO_NFE.entrada && op.ativo !== false;
}

/** Read the selected operation once for both numbering and the invoice prompt. */
export async function lerOperacaoDevolucao(port: PedidoDevolucaoDataPort, ref: unknown) {
  const id = refIdOf(ref);
  if (id === null) return null;
  const operacao = await port.getOperacao(id);
  // The stock trigger uses the operation's direction even on an entrada.
  if (!entradaAtiva(operacao)) return null;
  return toOperacaoInfo(id, operacao);
}

/**
 * Resolve the operação for an entrada devolução: the integração's dedicated
 * `operacaoDevolucaoOuterRef` when the pedido has an integração and the chain
 * dereferences to an existing operação; otherwise the default entrada operação
 * (`findOperacaoEntradaPadrao`). When neither resolves, every field is null and
 * `fiscalCapable` is false. The operator must resolve it before receipt.
 */
export async function resolveDevolucaoOperacao(
  port: PedidoDevolucaoDataPort,
  args: { integracaoOuterRef: unknown },
): Promise<DevolucaoOperacaoInfo> {
  return (await prepararOperacao(port, args.integracaoOuterRef)).operacao;
}

// Keep the configured ID even when it no longer resolves. A fallback has a
// different ID by design, and both documents can change during the dialogs.
async function prepararOperacao(port: PedidoDevolucaoDataPort, integracaoOuterRef: unknown) {
  const integracaoId = refIdOf(integracaoOuterRef);
  const integracao = integracaoId ? await port.getIntegracao(integracaoId) : null;
  const configuradaId = refIdOf(integracao?.operacaoDevolucaoOuterRef);
  const operacao = await lerOperacaoDevolucao(port, integracao?.operacaoDevolucaoOuterRef);
  if (operacao) return { configuradaId, operacao };
  const padrao = await port.findOperacaoEntradaPadrao();
  return {
    configuradaId,
    operacao: padrao
      ? toOperacaoInfo(padrao.id, padrao.data)
      : { outerRef: null, id: null, nome: null, fiscalCapable: false, auditarMarketplace: false },
  };
}

// ---------------------------------------------------------------------------
// The origin references — per ITEM since NT 2025.002 VC02-14 (#1683)
// ---------------------------------------------------------------------------

/**
 * A devolução references its origin NF-e per item (`det/DFeReferenciado`),
 * never per nota: the item reference is this ERP's rule (#1683 — SEFAZ's own
 * VC02-14 demanded it until NT 2025.002 v1.53 re-admitted the header one), and
 * VC02-05 (1010) refuses a nota carrying both, so the builders below set each item's
 * `dfeReferenciado` and leave `chNFeReferenciadas` null. The matching itself —
 * which origin line each item returns — is `referenciaDevolucao.ts`.
 *
 * The devolução's items, re-keyed by produtoUid across ALL outer
 * `itensDevolvidos` buckets (the `'NONE'` avulso bucket included — the legacy
 * flow iterated every origin), keeping only `quantidade > 0` and the item
 * order, each carrying the reference to its OWN origin's NF-e. The reference is
 * resolved per bucket BEFORE the re-key, because the bucket key is the only
 * link back to the origin: two origins returning the same produto end up in one
 * list, and each item keeps its own chave. An avulso item (no origin) and an
 * origin without an approved NF-e get `null` — never the reference the item was
 * cloned with, which points at whatever the ORIGIN item referenced.
 */
function itensDaDevolucao(
  itensDevolvidos: ItensDevolvidos,
  notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>,
): Record<string, ItemDoPedido[]> {
  const itens: Record<string, ItemDoPedido[]> = {};
  for (const [originKey, porProduto] of Object.entries(itensDevolvidos)) {
    const doBucket = Object.values(porProduto)
      .flat()
      .filter((item) => item.quantidade > 0);
    const refs = referenciarItensDaDevolucao(doBucket, notasDeOrigem.get(originKey) ?? []);
    doBucket.forEach((item, i) => {
      const key = item.produtoUid && item.produtoUid !== '' ? item.produtoUid : NONE_KEY;
      (itens[key] ??= []).push(itemDaDevolucao(item, refs[i] ?? null));
    });
  }
  return itens;
}

/**
 * One devolução line from the origin line it returns — the ONE place both
 * builders turn a cloned sale line into an entrada line. Fiscal fields describe
 * the ORIGIN's nota and must be reset, including any debit adjustment:
 *
 *  - `dfeReferenciado` becomes `ref`, the origin line this item returns (#1683).
 *  - `imposto` becomes `null`. A stamped imposto WINS at emission over the
 *    devolução operação (`camposProdutoFiscal`: the item's `cfop` first, the
 *    operação's only as a fallback), so a sale line's 5102 would ride into a
 *    finNFe=4 entrada and SEFAZ refuses it — cStat 327 (MOC Anexo I, I08-140:
 *    a devolução accepts only devolução CFOPs), with no screen on which the
 *    operator could change an item's CFOP. `null` sends the line through the
 *    resolver cascade under the DEVOLUÇÃO operação instead: its produto /
 *    categoria imposto for that operação, its regras, its own default.
 *
 * ⚠️ Today this is a no-op on every document: no writer in this repo stamps an
 * item imposto (the pedido form, Mercado Livre and Shopee all write `null`, and
 * the NF-e cascade resolves in memory only), and no legacy Flutter writer ever
 * did — none in its 2,672 commits. It guards the day something persists the
 * resolved imposto onto the pedido. Legacy precedent: the Flutter check-in
 * devolução dropped it too (`.old/lib/despacho/pages/checkin.dart:596-604`),
 * while its troca and integral flows copied it verbatim.
 */
function itemDaDevolucao(item: ItemDoPedido, ref: DfeReferenciadoItem | null): ItemDoPedido {
  return { ...item, dfeReferenciado: ref, imposto: null, ajusteRtc: null };
}

/** Only a physical removal calls for restocking. The current snapshot wins
 * over legacy markers, including when it holds only a reservation. Kits can
 * have component IDs instead of the sale item's ID in the removal map. */
function estadoDeRecebimento(origem: Partial<Pedido>) {
  const aplicado = origem.estoqueAplicado;
  const removeu =
    aplicado == null
      ? typeof origem.dataRemocaoEstoque === 'number' && origem.dataRemocaoEstoque > 0
      : aplicado.ehSaida && Object.values(aplicado.removido ?? {}).some((q) => q > 0);
  return removeu ? ESTADO_PEDIDO.pago : ESTADO_PEDIDO.iniciado;
}

/** A return owns a new shipment. Never inherit the sale's label, tracking,
 * carrier costs, delivery state or marketplace identifiers. The delivery
 * address remains a fiscal fallback even when the freight itself is omitted. */
function dadosDaOrigem(origin: Partial<Pedido>) {
  const frete = origin.freteInicial;
  return {
    integracaoPedidoOuterRef: toOuterRefOrNull(origin.integracaoPedidoOuterRef),
    listaDePrecosOuterRef: toOuterRefOrNull(origin.listaDePrecosOuterRef),
    clientePedidoOuterRef: toOuterRefOrNull(origin.clientePedidoOuterRef),
    enderecoFiscalOuterRef:
      toOuterRefOrNull(origin.enderecoFiscalOuterRef) ??
      toOuterRefOrNull(frete?.enderecoFreteOuterReference),
    freteInicial:
      frete?.modalidade === MODALIDADE_FRETE.fob
        ? {
            ...seedFreteInicial(MODALIDADE_FRETE.fob, false),
            valorCobrado: frete.valorCobrado ?? null,
          }
        : null,
  };
}

// ---------------------------------------------------------------------------
// "Auditar devolução no marketplace" — the pending stub on the origin
// ---------------------------------------------------------------------------

/**
 * What a devolução's creation decided about the marketplace audit of ONE
 * entrada, for the screen that just saved it:
 *
 * - `agendada` — the operação has `auditarDevolucaoMarketplace` on, the entrada
 *   is linked to an origin imported by a Mercado Livre or Shopee conta, and the
 *   `pendente` stub incidente was written in the SAME transaction as the entrada.
 *   The ids are the body of the channel route (`pedidoAuditoriaDevolucaoSchema`);
 *   the stub is due right away, so the daily sweep runs the check even when the
 *   browser never calls the route;
 * - `amazonIndisponivel` — the switch is on and the entrada is linked, but the
 *   origin came through Amazon, whose audit is phase 2. Nothing is written; the
 *   screen says so;
 * - `null` — nothing to audit: the switch is off, the entrada has no origin
 *   (avulso items), or the origin's conta is not an audited marketplace.
 */
export type AuditoriaDaDevolucao =
  | {
      situacao: 'agendada';
      canal: CanalAuditoriaDevolucao;
      integracaoId: string;
      pedidoOrigemId: string;
      entradaId: string;
      /**
       * How many devoluções the origin sale has, this one included and cancelled ones
       * left out ({@link devolucaoVale}). Above one, an
       * audit that answers for the whole sale repeats its amounts on each of them.
       */
      devolucoesDaVenda: number;
    }
  | { situacao: 'amazonIndisponivel' }
  | null;

const INCIDENTE_AUDITORIA_PATH = (pedidoId: string, incidenteId: string): string =>
  `pedidos/${pedidoId}/incidentes/${incidenteId}`;

/** The read the stub decision needs: the ORIGIN's conta, whose `tipo` names the channel. */
function contaDaOrigemPath(origem: Record<string, unknown> | null | undefined): string[] {
  const conta = contaIdFromRef(origem?.integracaoPedidoOuterRef);
  return conta === null ? [] : [`integracao/${conta}`];
}

/**
 * Decide the audit of one entrada inside the creation transaction, from that
 * attempt's own reads (`docs`) — never from a closure, so an OCC retry re-decides.
 *
 * The conta is the ORIGIN's (`integracaoPedidoOuterRef` of the origin pedido),
 * because that is what the channel backend re-validates against; the entrada's own
 * integração is an operator field and may differ.
 *
 * The write is a `set` of {@link incidenteAuditoriaDevolucaoInicial} — the ONE
 * builder the server core uses too. It is a create in effect (rule 7, tier 0): the
 * client SDK's `Transaction` has no `create()`, but the id is derived from an
 * `entradaId` minted by this very call, and the only other writer (the channel
 * backend) creates it only for an entrada that exists — i.e. after this commit.
 */
function planejarAuditoria(
  port: PedidoDataPort,
  args: {
    operacao: DevolucaoOperacaoInfo;
    pedidoOrigemId: string;
    origem: Record<string, unknown>;
    docs: ReadonlyMap<string, PedidoDocData>;
    entradaId: string;
  },
): { auditoria: AuditoriaDaDevolucao; op: PedidoWriteOp | null } {
  const nada = { auditoria: null, op: null };
  if (!args.operacao.auditarMarketplace) return nada;
  const integracaoId = contaIdFromRef(args.origem.integracaoPedidoOuterRef);
  if (integracaoId === null) return nada;
  const conta = args.docs.get(`integracao/${integracaoId}`);
  // Not read or gone: the channel is unknown, and a guessed one would mint an
  // audit the backend refuses (`pedido-nao-importado`).
  if (!conta) return nada;
  const canal = canalAuditoriaDaIntegracao(conta.tipo);
  if (canal === null) {
    return conta.tipo === INTEGRACAO_TIPO.amazon
      ? { auditoria: { situacao: 'amazonIndisponivel' }, op: null }
      : nada;
  }
  const incidenteId = idIncidenteAuditoriaDevolucao(args.entradaId);
  if (incidenteId === null) return nada;
  return {
    auditoria: {
      situacao: 'agendada',
      canal,
      integracaoId,
      pedidoOrigemId: args.pedidoOrigemId,
      entradaId: args.entradaId,
      // The linked entradas are in `docs`: `conferirSaldo` just read their units.
      devolucoesDaVenda: new Set([
        ...entradasVinculadas(args.origem).filter((id) =>
          devolucaoVale(args.docs.get(PEDIDO_PATH(id)), args.pedidoOrigemId, args.origem),
        ),
        args.entradaId,
      ]).size,
    },
    op: {
      type: 'set',
      path: INCIDENTE_AUDITORIA_PATH(args.pedidoOrigemId, incidenteId),
      data: incidenteAuditoriaDevolucaoInicial({
        canal,
        entradaId: args.entradaId,
        integracaoId,
        agoraUs: port.now(),
      }),
    },
  };
}

// ---------------------------------------------------------------------------
// Devolução pedido doc (the entrada created alongside a troca saída — #488)
// ---------------------------------------------------------------------------

/**
 * Build the entrada devolução pedido doc (sans id/numero) from a saída's
 * `itensDevolvidos` — its items are {@link itensDaDevolucao}, each referencing
 * its origin NF-e's line and carrying no `imposto` ({@link itemDaDevolucao}),
 * and `chNFeReferenciadas` stays null (rule 1010).
 * The operator comes from the replacement order. Fiscal and stock routing
 * come from the sale being returned, when present. Money caches come from
 * `derivePedidoTotals` exactly like the form resolver (`valorCobrado` = the
 * derived total). Standalone items have no related sale. Runs `pedidoSchema.parse`, so defaults are filled and
 * every nullable field is `null`, never `undefined` (Firestore SDK v12 rejects
 * `undefined`).
 */
export function buildDevolucaoPedido(
  port: PedidoDataPort,
  args: {
    saida: Pedido;
    origem?: Partial<Pedido>;
    anteriores?: { freteDevolvido: boolean; subtotal: number; desconto: number };
    itensDevolvidos: ItensDevolvidos;
    operacaoOuterRef: string | null;
    notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>;
    saidasRelacionadas: ReadonlyArray<string>;
  },
): Record<string, unknown> {
  const itens = itensDaDevolucao(args.itensDevolvidos, args.notasDeOrigem);

  const dados = dadosDaOrigem(args.origem ?? { ...args.saida, freteInicial: null });
  if (args.anteriores?.freteDevolvido) dados.freteInicial = null;
  // The line discounts already travel on the items. A partial return only
  // takes its share of the order-level discount. Round cumulatively so
  // splitting a one-cent discount across two receipts cannot apply it twice.
  const base = args.origem?.itens ? pedidoTotal({ itens: args.origem.itens }) : 0;
  const subtotal = pedidoTotal({ itens });
  const fracao = base > 0 ? Math.min(1, ((args.anteriores?.subtotal ?? 0) + subtotal) / base) : 0;
  const acumulado = roundReais((args.origem?.descontoTotal ?? 0) * fracao);
  const descontoTotal = roundReais(
    Math.max(0, Math.min(subtotal, acumulado - (args.anteriores?.desconto ?? 0))),
  );
  const totals = derivePedidoTotals({
    itens: Object.values(itens).flat(),
    descontoTotal,
    freteInicial: dados.freteInicial,
    itensDevolvidos: null,
  });

  const now = port.now();
  const doc = pedidoSchema.parse({
    ehSaida: false,
    estado: args.origem ? estadoDeRecebimento(args.origem) : ESTADO_PEDIDO.pago,
    itens,
    itensIds: Object.keys(itens),
    vendedorPedidoOuterRef: args.saida.vendedorPedidoOuterRef ?? null,
    ...dados,
    descontoTotal,
    operacaoPedidoOuterRef: args.operacaoOuterRef,
    chNFeReferenciadas: null,
    saidasRelacionadas: [...args.saidasRelacionadas],
    valorCobrado: totals.valorCobrado,
    timestamp: now,
    ultimaModificacao: now,
  });
  return doc as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Troca com devolução (#488): prepare (pre-dialog reads) + atomic save
// ---------------------------------------------------------------------------

/** One entrada per sale keeps stock, issuer, price list and item references
 * together. Standalone items have no sale and use the replacement's refs. */
interface EntradaPreparada {
  originId: string | null;
  bucket: string;
  movimentaEstoque: boolean;
  integracaoOuterRef: string | null;
  operacao: DevolucaoOperacaoInfo;
  configuradaId: string | null;
  referenciasPendentes: number;
}

export interface DevolucaoSavePrepared {
  originIds: string[];
  originBaselines: ReadonlyMap<string, Record<string, unknown>>;
  temOutraDevolucao: boolean;
  entradas: EntradaPreparada[];
  notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>;
}

export class DevolucaoInvalidaError extends Error {}

/** The usable pedido ids of a stored `entradasRelacionadas` / `saidasRelacionadas`. */
export function idsVinculados(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && !!id && !id.includes('/'))
    : [];
}

function entradasVinculadas(origin: Record<string, unknown>): string[] {
  return idsVinculados(origin.entradasRelacionadas);
}

/**
 * Was this devolução cancelled while its sale stands? Cancelling does not unlink it, so
 * every reader of `entradasRelacionadas` has to ask. A sale that is itself cancelled
 * keeps its cancelled entrada: that one is the fiscal-only return.
 */
export function devolucaoFoiCancelada(
  entrada: Record<string, unknown>,
  origem: Record<string, unknown>,
): boolean {
  return entrada.estado === ESTADO_PEDIDO.cancelado && origem.estado !== ESTADO_PEDIDO.cancelado;
}

/**
 * Does this linked pedido return units of the sale? Not when it was cancelled, and not
 * when only the sale points at it — a replacement sale lists its paired return too.
 */
export function devolucaoVale(
  entrada: Record<string, unknown> | null | undefined,
  origemId: string,
  origem: Record<string, unknown>,
): boolean {
  return (
    !!entrada &&
    entrada.ehSaida === false &&
    !devolucaoFoiCancelada(entrada, origem) &&
    idsVinculados(entrada.saidasRelacionadas).includes(origemId)
  );
}

export async function prepareDevolucaoSave(
  port: PedidoDevolucaoDataPort,
  args: { values: Pedido },
): Promise<DevolucaoSavePrepared | null> {
  const { values } = args;
  const itens = values.itensDevolvidos;
  if (values.ehSaida !== true || !itens) return null;
  const buckets = Object.keys(itens).filter((key) =>
    Object.values(itens[key]!)
      .flat()
      .some((item) => item.quantidade > 0),
  );
  if (!buckets.length) return null;
  const originIds = buckets.filter((k) => k !== NONE_KEY && k !== '');
  const originBaselines = new Map<string, Record<string, unknown>>();
  const operacoes = new Map<string | null, ReturnType<typeof prepararOperacao>>();
  const [entradas, notasDeOrigem] = await Promise.all([
    Promise.all(
      buckets.map(async (bucket) => {
        const originId = bucket && bucket !== NONE_KEY ? bucket : null;
        const origin = originId ? await port.getPedido(originId) : null;
        if (originId && origin) originBaselines.set(originId, origin);
        const integracaoOuterRef = toOuterRefOrNull(
          originId ? origin?.integracaoPedidoOuterRef : values.integracaoPedidoOuterRef,
        );
        const operacao =
          operacoes.get(integracaoOuterRef) ?? prepararOperacao(port, integracaoOuterRef);
        operacoes.set(integracaoOuterRef, operacao);
        const movimentaEstoque =
          !originId || (!!origin && estadoDeRecebimento(origin) === ESTADO_PEDIDO.pago);
        return { originId, bucket, integracaoOuterRef, movimentaEstoque, ...(await operacao) };
      }),
    ),
    lerNotasDeOrigem(port, originIds),
  ]);
  return {
    originIds,
    originBaselines,
    temOutraDevolucao: [...originBaselines.values()].some((o) => entradasVinculadas(o).length > 0),
    entradas: entradas.map((entrada) => ({
      ...entrada,
      referenciasPendentes: contarReferenciasPendentes(
        Object.values(
          itensDaDevolucao({ [entrada.bucket]: itens[entrada.bucket]! }, notasDeOrigem),
        ).flat(),
      ),
    })),
    notasDeOrigem,
  };
}

/** The old exchange writer flattened the buckets into one receipt. Only the
 * replacement kept itensDevolvidos by sale. Discover candidate IDs via the
 * entradasRelacionadas index, then re-read their links and items in the
 * transaction. Ordinary receipts never need the reverse query. */
async function prepararHistorico(
  port: PedidoDevolucaoDataPort,
  origens: ReadonlyMap<string, Record<string, unknown>>,
  notas?: ReadonlyMap<string, readonly NotaDeOrigem[]>,
) {
  const ids = new Set([...origens.values()].flatMap(entradasVinculadas));
  const trocas = new Map<string, string[]>();
  await Promise.all(
    [...ids].map(async (id) => {
      const entrada = await port.getPedido(id);
      const vendas = entrada?.saidasRelacionadas;
      if (!Array.isArray(vendas) || vendas.length < 2) return;
      const saidas = await port.listSaidasDaEntrada(id);
      trocas.set(
        id,
        saidas.filter((saida) => !vendas.includes(saida)),
      );
    }),
  );
  return {
    paths: [...ids, ...[...trocas.values()].flat()].map(PEDIDO_PATH),
    trocas,
    notas: notas ?? (await lerNotasDeOrigem(port, trocas.size ? [...origens.keys()] : [])),
  };
}

type Historico = Awaited<ReturnType<typeof prepararHistorico>>;

/** The old builder left the header discount at zero. If one was recorded,
 * distribute it over all lines, including standalone ones. Round cumulative
 * shares so independent returns cannot both take the same last cent. */
function parcelaCompartilhada(entrada: Pedido, linhas: ItemDoPedido[], proprias: ItemDoPedido[]) {
  const itens = { [NONE_KEY]: proprias };
  const total = pedidoTotal({ itens: { [NONE_KEY]: linhas } });
  if (!entrada.descontoTotal || total <= 0) return { itens, desconto: 0 };

  const selecionadas = new Set(proprias);
  let subtotal = 0;
  let anterior = 0;
  let desconto = 0;
  for (const linha of linhas) {
    subtotal += itemSubtotal(linha);
    const acumulado = roundReais(entrada.descontoTotal * (subtotal / total));
    if (selecionadas.has(linha)) desconto += acumulado - anterior;
    anterior = acumulado;
  }
  return { itens, desconto: roundReais(desconto) };
}

/** Do not infer a split from array position or divide a shared SKU evenly.
 * Invoice keys identify the sale directly. With incomplete references, only
 * accept a single linked exchange whose quantities still match the receipt. */
function parcelaDaOrigem(
  id: string,
  entrada: Pedido,
  originId: string,
  historico: Historico,
  docs: ReadonlyMap<string, Record<string, unknown> | null>,
) {
  const vendas = entrada.saidasRelacionadas!;
  if (vendas.length === 1) return { itens: entrada.itens, desconto: entrada.descontoTotal ?? 0 };
  const linhas = Object.values(entrada.itens).flat();
  const chaves = new Set(historico.notas.get(originId)?.map((n) => n.chave));
  if (linhas.every((item) => item.dfeReferenciado?.chaveAcesso)) {
    const proprias = linhas.filter((item) => chaves.has(item.dfeReferenciado!.chaveAcesso));
    if (proprias.length) return parcelaCompartilhada(entrada, linhas, proprias);
  }

  const candidatas = (historico.trocas.get(id) ?? [])
    .map((saidaId) => docs.get(PEDIDO_PATH(saidaId)) as Pedido | null)
    .filter((saida) => saida?.ehSaida && saida.entradasRelacionadas?.includes(id));
  const buckets = candidatas.length === 1 ? candidatas[0]?.itensDevolvidos : null;
  if (buckets && vendas.every((venda) => Object.hasOwn(buckets, venda))) {
    // Include standalone items in the cross-check, never in a sale's balance.
    const diferenca = new Map<string, number>();
    function contar(item: ItemDoPedido, sinal: number) {
      const produto = item.produtoUid || NONE_KEY;
      diferenca.set(produto, (diferenca.get(produto) ?? 0) + sinal * item.quantidade);
    }
    for (const item of linhas) contar(item, 1);
    const todas: ItemDoPedido[] = [];
    const proprias: ItemDoPedido[] = [];
    for (const chave of Object.keys(buckets).sort()) {
      for (const item of Object.values(buckets[chave]!).flat()) {
        if (item.quantidade <= 0) continue;
        contar(item, -1);
        todas.push(item);
        if (chave === originId) proprias.push(item);
      }
    }
    if (
      [...diferenca.values()].every((q) => Math.abs(q) <= 1e-9) &&
      mesmoPrecoEmReais(pedidoTotal({ itens: { [NONE_KEY]: todas } }), pedidoTotal(entrada))
    ) {
      return parcelaCompartilhada(entrada, todas, proprias);
    }
  }
  throw new DevolucaoInvalidaError(
    `Não foi possível identificar as quantidades por venda na entrada ${entrada.numero ?? id}. Confira a troca anterior.`,
  );
}

/** Read previous entries in the same transaction as the sale. A replacement
 * also links to its paired return, but only the original sale appears on
 * that entry's saidasRelacionadas. Cancellation releases the units unless
 * the sale is itself cancelled and the return is fiscal-only. */
function conferirSaldo(
  originId: string,
  origin: Record<string, unknown>,
  itens: Pedido['itens'],
  historico: Historico,
  docs: ReadonlyMap<string, Record<string, unknown> | null>,
) {
  const saldo = new Map<string, number>();
  const solicitados = new Set<string>();
  function acumular(rows: Pedido['itens'], sinal: number, solicitacao = false) {
    for (const [key, lista] of Object.entries(rows)) {
      for (const item of lista) {
        const produto = item.produtoUid || key || NONE_KEY;
        if (solicitacao && item.quantidade > 0) solicitados.add(produto);
        saldo.set(produto, (saldo.get(produto) ?? 0) + sinal * item.quantidade);
      }
    }
  }
  acumular((origin as Partial<Pedido>).itens ?? {}, 1);
  const anteriores = { freteDevolvido: false, subtotal: 0, desconto: 0 };
  for (const id of new Set(entradasVinculadas(origin))) {
    const entrada = docs.get(PEDIDO_PATH(id)) as Pedido | null;
    if (!entrada || !devolucaoVale(entrada, originId, origin)) continue;
    const parcela = parcelaDaOrigem(id, entrada, originId, historico, docs);
    acumular(parcela.itens, -1);
    if (entrada.freteInicial?.valorCobrado) anteriores.freteDevolvido = true;
    anteriores.subtotal += pedidoTotal(parcela);
    anteriores.desconto += parcela.desconto;
  }
  acumular(itens, -1, true);
  if ([...solicitados].some((produto) => saldo.get(produto)! < -1e-9)) {
    throw new DevolucaoInvalidaError(
      `Quantidade acima do saldo do pedido ${origin.numero ?? originId}. Confira as entradas anteriores e os itens devolvidos.`,
    );
  }
  return anteriores;
}

function configuracaoPaths(integracao: unknown, operacao: unknown) {
  const conta = refIdOf(integracao);
  const op = refIdOf(operacao);
  return [...(conta ? [`integracao/${conta}`] : []), ...(op ? [`operacao/${op}`] : [])];
}

/** The stock trigger trusts the operation's direction and silently skips
 * orders without a warehouse. Recheck both before committing the receipt. */
function conferirConfiguracao(
  docs: ReadonlyMap<string, Record<string, unknown> | null>,
  integracaoRef: unknown,
  operacaoRef: unknown,
  preparada: EntradaPreparada | null,
  receber: boolean,
) {
  const conta = docs.get(`integracao/${refIdOf(integracaoRef)}`);
  const opId = refIdOf(operacaoRef);
  const op = docs.get(`operacao/${opId}`);
  if (!conta) throw new DevolucaoInvalidaError('Confira a integração do pedido de origem.');
  if (!opId || !entradaAtiva(op))
    throw new DevolucaoInvalidaError('Configure uma operação de entrada ativa para a devolução.');
  const configurada = refIdOf(conta.operacaoDevolucaoOuterRef);
  const atual = toOperacaoInfo(opId, op);
  if (
    preparada &&
    (configurada !== preparada.configuradaId ||
      (configurada && configurada !== opId && entradaAtiva(docs.get(`operacao/${configurada}`))) ||
      preparada.operacao.fiscalCapable !== atual.fiscalCapable)
  )
    throw new DevolucaoInvalidaError('Confira a operação de devolução cadastrada na integração.');
  if (receber && op.movimentaEstoque === false)
    throw new DevolucaoInvalidaError(
      'A operação de devolução não movimenta estoque. Confira o cadastro antes de receber os itens.',
    );
  if (receber && !refIdOf(conta.depositoOuterRef))
    throw new DevolucaoInvalidaError(
      'A integração precisa de um depósito para receber os itens. Confira o cadastro antes de salvar.',
    );
  return atual;
}

/** All numbers, entries, stock inputs and reciprocal links commit together.
 * The UI can then request emission against the committed entry IDs. */
export async function criarSaidaComDevolucao(
  port: PedidoDevolucaoDataPort,
  args: {
    values: Pedido;
    prepared: DevolucaoSavePrepared;
    saidaOperacaoNome: string | null;
    enderecoCopyPlan?: PedidoEnderecoCopyPlan | null;
  },
) {
  const { prepared } = args;
  const values = aplicarPlanoDeCopiaDeEndereco(args.values, args.enderecoCopyPlan);
  const historico = await prepararHistorico(port, prepared.originBaselines, prepared.notasDeOrigem);
  const saidaId = port.newId();
  const entradas = prepared.entradas.map((e) => ({ ...e, id: port.newId() }));
  const prefixes = [
    operacaoNumeroPrefix(args.saidaOperacaoNome),
    ...entradas.map((e) => operacaoNumeroPrefix(e.operacao.nome)),
  ];
  let numeros: string[] = [];
  // Set by the FINAL (committed) `apply` attempt, one per entrada.
  let auditorias: AuditoriaDaDevolucao[] = [];
  await port.transact({
    reads: [
      PEDIDO_COUNTER_PATH,
      ...prepared.originIds.map(PEDIDO_PATH),
      // Each origin's conta is already read through `integracaoOuterRef` (the
      // adapter dedupes); this keeps the audit decision independent of that.
      ...prepared.originIds.flatMap((id) => contaDaOrigemPath(prepared.originBaselines.get(id))),
      ...entradas.flatMap((e) => [
        ...configuracaoPaths(e.integracaoOuterRef, e.operacao.outerRef),
        ...(e.configuradaId && e.configuradaId !== e.operacao.id
          ? [`operacao/${e.configuradaId}`]
          : []),
      ]),
      ...historico.paths,
      ...enderecoCopyReadPaths(args.enderecoCopyPlan),
    ],
    apply: (docs) => {
      const mint = mintNumeros(docs.get(PEDIDO_COUNTER_PATH) ?? null, prefixes);
      numeros = mint.numeros;
      const ops = [
        mint.counterOp,
        ...buildEnderecoCopyOps(args.enderecoCopyPlan, docs, port.now()),
      ];
      auditorias = [];
      for (const [index, preparada] of entradas.entries()) {
        const { id, bucket, originId, operacao } = preparada;
        const origem = originId ? docs.get(PEDIDO_PATH(originId)) : null;
        const itens = values.itensDevolvidos![bucket]!;
        let anteriores;
        if (originId) {
          const baseline = prepared.originBaselines.get(originId);
          if (
            !origem ||
            !baseline ||
            remotelyChangedFields(baseline, origem).length ||
            !podeDevolverNaTroca(origem) ||
            estadoDeRecebimento(origem) !== estadoDeRecebimento(baseline)
          ) {
            throw new PedidoConflictError(origem ?? null);
          }
          anteriores = conferirSaldo(originId, origem, itens, historico, docs);
          ops.push({
            type: 'update',
            path: PEDIDO_PATH(originId),
            data: {
              entradasRelacionadas: unionIds(origem.entradasRelacionadas, id),
              ultimaModificacao: port.now(),
            },
          });
        }
        const operacaoAtual = conferirConfiguracao(
          docs,
          origem ? origem.integracaoPedidoOuterRef : values.integracaoPedidoOuterRef,
          operacao.outerRef,
          preparada,
          !origem || estadoDeRecebimento(origem) === ESTADO_PEDIDO.pago,
        );
        // Only a linked entrada is audited; an avulso bucket has no origin sale.
        const plano =
          originId && origem
            ? planejarAuditoria(port, {
                operacao: operacaoAtual,
                pedidoOrigemId: originId,
                origem,
                docs,
                entradaId: id,
              })
            : { auditoria: null, op: null };
        auditorias.push(plano.auditoria);
        if (plano.op) ops.push(plano.op);
        const entrada = buildDevolucaoPedido(port, {
          saida: values,
          origem: origem ?? undefined,
          anteriores,
          itensDevolvidos: { [bucket]: itens },
          operacaoOuterRef: operacao.outerRef,
          notasDeOrigem: prepared.notasDeOrigem,
          saidasRelacionadas: originId ? [originId] : [],
        });
        ops.push({
          type: 'set',
          path: PEDIDO_PATH(id),
          data: { ...entrada, numero: numeros[index + 1] },
        });
      }
      ops.push({
        type: 'set',
        path: PEDIDO_PATH(saidaId),
        data: {
          ...values,
          entradasRelacionadas: entradas.map((e) => e.id),
          numero: numeros[0],
          timestamp: values.timestamp ?? port.now(),
        },
      });
      return ops;
    },
  });
  return {
    saidaId,
    saidaNumero: numeros[0]!,
    devolucoes: entradas.map(({ id }, i) => ({
      id,
      numero: numeros[i + 1]!,
      auditoria: auditorias[i] ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Troca incidentes (#488)
// ---------------------------------------------------------------------------

/**
 * Origin pedido ids that are NEW in the edited `itensDevolvidos` versus the
 * stored one — the origins a re-save must write a troca incidente for (never
 * the `'NONE'`/`''` avulso buckets, never an origin already present).
 */
export function novosOriginsDeTroca(
  oldItens: ItensDevolvidos | null | undefined,
  newItens: ItensDevolvidos | null | undefined,
): string[] {
  const oldKeys = new Set(Object.keys(oldItens ?? {}));
  return Object.keys(newItens ?? {}).filter((k) => k !== NONE_KEY && k !== '' && !oldKeys.has(k));
}

/** The legacy auto-comment stamped on system-created incidentes (local clock). */
function autoComentario(nowMicros: number): string {
  const d = new Date(Math.floor(nowMicros / 1000));
  const pad = (n: number): string => String(n).padStart(2, '0');
  const data = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  const hora = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `Incidente criado automaticamente pelo sistema em ${data} as ${hora}.`;
}

/**
 * Shared writer for the troca/devolução return incidentes: one incidente per
 * origin pedido, pointing back at the created pedido (`externalId`). No-op when
 * `originIds` is empty (a re-save that added no new origin).
 */
async function registrarIncidentesDeRetorno(
  port: PedidoDataPort,
  args: {
    originIds: ReadonlyArray<string>;
    origem: number;
    tipo: string;
    /** The verb leading the motivo text (`'Troca'` / `'Devolução'`). */
    verbo: string;
    /** The created pedido the incidentes point back at. */
    refPedidoId: string;
    refPedidoNumero: string | null;
  },
): Promise<void> {
  if (args.originIds.length === 0) return;
  const ops = args.originIds.map((originId) =>
    buildIncidenteOp(port, originId, null, {
      origem: args.origem,
      tipo: args.tipo,
      motivoDoIncidente: `${args.verbo} criada com o pedido #${args.refPedidoNumero ?? args.refPedidoId}`,
      comentarios: autoComentario(port.now()),
      externalId: args.refPedidoId,
    }),
  );
  await port.commit(ops);
}

/**
 * Write one troca incidente (origem `troca`, tipo `'t'`) on each origin pedido,
 * pointing back at the saída (`externalId`). No-op when `originIds` is empty
 * (a re-save that added no new origin).
 */
export async function registrarIncidentesDeTroca(
  port: PedidoDataPort,
  args: {
    saidaPedidoId: string;
    saidaNumero: string | null;
    originIds: ReadonlyArray<string>;
  },
): Promise<void> {
  await registrarIncidentesDeRetorno(port, {
    originIds: args.originIds,
    origem: ORIGEM_INCIDENTE.troca,
    tipo: TIPO_INCIDENTE.troca,
    verbo: 'Troca',
    refPedidoId: args.saidaPedidoId,
    refPedidoNumero: args.saidaNumero,
  });
}

// ---------------------------------------------------------------------------
// Devolução integral (#551): seed + atomic create + incidente
// ---------------------------------------------------------------------------

function podeDevolverNaTroca(origin: Record<string, unknown>) {
  const estado = estadoPedidoSchema.safeParse(origin.estado);
  return origin.ehSaida === true && estado.success && podeTrocar(estado.data);
}

/** A cancelled sale can still need a fiscal return, but never an exchange. */
export function estadoInicialDevolucaoIntegral(origin: Record<string, unknown>) {
  if (origin.ehSaida !== true) return null;
  if (origin.estado === ESTADO_PEDIDO.cancelado) return ESTADO_PEDIDO.cancelado;
  return podeDevolverNaTroca(origin) ? estadoDeRecebimento(origin) : null;
}

/**
 * Origin fields the integral-devolução clone must NOT inherit: state/print/
 * marketplace/error/notes metadata that belongs to the SAÍDA, not the new
 * entrada. Stripped before the re-parse so schema defaults refill them.
 * `foiImpresso` is a justified addition to the legacy strip list: the new app
 * pairs it with `dtImpressao`, so carrying it over would mark a never-printed
 * entrada as printed.
 */
export const DEVOLUCAO_INTEGRAL_STRIP_KEYS = [
  'estado',
  'dtImpressao',
  'foiImpresso',
  'ultimaModificacao',
  'timestamp',
  'error',
  'observacoesInternas',
  'marketplace',
  'capturaComprador',
  'bloquearEmissaoNFe',
  'dataFinalExpedicao',
  'infCpl',
  // The prepayment notas the ORIGIN settles (#331). The entrada would emit
  // them as its own `ide/gPagAntecipado`, and SEFAZ accepts that (the
  // referenced notas really are débito 06), so the same prepayment would be
  // abated twice. `duplicar` strips it for the same reason.
  'chNFePagamentoAntecipado',
  // Stock, marketplace timestamps and incident flags belong to the sale.
  // Firestore rejects a client create carrying any non-null server-owned field.
  ...(pedidoMeta.serverOwnedFields ?? []),
] as const;

/**
 * Build the pre-seeded form values for a devolução integral (#551): the origin
 * pedido cloned with the {@link DEVOLUCAO_INTEGRAL_STRIP_KEYS} removed and
 * re-parsed so defaults refill (cancelled sales stay cancelled, other eligible
 * sales default to `pago` only after a physical removal), `ehSaida: false`,
 * the devolução operação resolved from the origin's integração and the current
 * user as vendedor. Items are copied as-is, except that each one's
 * `dfeReferenciado` is replaced by the reference to the line it returns in the
 * origin's approved NF-e ({@link referenciarItensDaDevolucao}, #1683) — the
 * clone's own value is whatever the ORIGIN item referenced, never this — and
 * its `imposto` is cleared ({@link itemDaDevolucao}); `chNFeReferenciadas`
 * stays null (rule 1010).
 *
 * Deliberate divergence-safe cleanup beyond the strip keys: the clone also
 * nulls `entradasRelacionadas` / `saidasRelacionadas` / `itensDevolvidos` /
 * `numero` — the seed must not carry the origin's links or numero; the entrada
 * gets its own at save.
 *
 * Throws `PedidoConflictError` for a missing or ineligible origin.
 */
export async function buildDevolucaoIntegralSeed(
  port: PedidoDevolucaoDataPort,
  args: { originId: string; usuarioRef: string | null },
): Promise<{
  values: Record<string, unknown>;
  operacao: DevolucaoOperacaoInfo;
  originNumero: string | null;
  originBaseline: Record<string, unknown>;
}> {
  const origin = await port.getPedido(args.originId);
  if (origin === null) throw new PedidoConflictError(null);
  const estado = estadoInicialDevolucaoIntegral(origin);
  if (estado === null) throw new PedidoConflictError(origin);
  const originNumero = typeof origin.numero === 'string' ? origin.numero : null;

  const clone: Record<string, unknown> = { ...origin };
  for (const key of DEVOLUCAO_INTEGRAL_STRIP_KEYS) delete clone[key];

  // Independent reads — run the operação resolution and the origin NF-es
  // concurrently.
  const [operacao, notasDeOrigem] = await Promise.all([
    resolveDevolucaoOperacao(port, { integracaoOuterRef: origin.integracaoPedidoOuterRef }),
    lerNotasDeOrigem(port, [args.originId]),
  ]);

  const parsed = pedidoSchema.parse({
    ...clone,
    ...dadosDaOrigem(origin),
    ehSaida: false,
    estado,
    operacaoPedidoOuterRef: operacao.outerRef,
    chNFeReferenciadas: null,
    vendedorPedidoOuterRef: args.usuarioRef,
    entradasRelacionadas: null,
    saidasRelacionadas: null,
    itensDevolvidos: null,
    numero: null,
  });
  const values = {
    ...parsed,
    valorCobrado: derivePedidoTotals({
      itens: Object.values(parsed.itens).flat(),
      descontoTotal: parsed.descontoTotal,
      freteInicial: parsed.freteInicial,
    }).valorCobrado,
    itens: comReferencias(parsed.itens, notasDeOrigem.get(args.originId) ?? []),
  } as Record<string, unknown>;

  return { values, operacao, originNumero, originBaseline: origin };
}

/**
 * `itens` with every line made a devolução line ({@link itemDaDevolucao}): its
 * `dfeReferenciado` replaced by its reference in the origin's notas, its
 * `imposto` cleared. The lines of all produtos are matched TOGETHER, in the
 * pedido's line order, because the origin numbered its dets across produtos.
 */
function comReferencias(
  itens: Record<string, ItemDoPedido[]>,
  notas: readonly NotaDeOrigem[],
): Record<string, ItemDoPedido[]> {
  const linhas = Object.entries(itens).flatMap(([key, lista]) =>
    lista.map((item, posicao) => ({ key, posicao, item })),
  );
  const refs = referenciarItensDaDevolucao(
    linhas.map((l) => l.item),
    notas,
  );
  const out: Record<string, ItemDoPedido[]> = {};
  for (const [key, lista] of Object.entries(itens)) out[key] = [...lista];
  linhas.forEach(({ key, posicao, item }, i) => {
    out[key]![posicao] = itemDaDevolucao(item, refs[i] ?? null);
  });
  return out;
}

/**
 * Create the entrada devolução integral (#551) in ONE transaction: mint its
 * numero, write the entrada with `saidasRelacionadas: [originId]`, and
 * link-update the origin (`entradasRelacionadas` union from the tx-read value —
 * race-free). Recheck eligibility and the cancellation status shown to the
 * operator on every attempt. The entrada doc is prepared exactly like
 * `createPedidoWithNumero` (values spread + `numero`; the adapter's converter
 * validates on set).
 */
export async function criarEntradaDevolucaoIntegral(
  port: PedidoDevolucaoDataPort,
  args: {
    values: Pedido;
    originId: string;
    originBaseline: Record<string, unknown>;
    enderecoCopyPlan?: PedidoEnderecoCopyPlan | null;
  },
) {
  const historico = await prepararHistorico(port, new Map([[args.originId, args.originBaseline]]));
  const entradaId = port.newId();
  let operacao!: DevolucaoOperacaoInfo;
  const values = aplicarPlanoDeCopiaDeEndereco(args.values, args.enderecoCopyPlan);

  // Set by the FINAL (committed) `apply` attempt; reset per attempt.
  let numero = '';
  let auditoria: AuditoriaDaDevolucao = null;
  await port.transact({
    reads: [
      PEDIDO_COUNTER_PATH,
      PEDIDO_PATH(args.originId),
      ...configuracaoPaths(values.integracaoPedidoOuterRef, values.operacaoPedidoOuterRef),
      // The ORIGIN's conta names the audited channel. Usually the path above
      // (the seed copies it, and the adapter dedupes); the operator may have
      // picked another integração for the entrada. The origin's ref itself
      // cannot move under us: `remotelyChangedFields` below aborts on it.
      ...contaDaOrigemPath(args.originBaseline),
      ...historico.paths,
      ...enderecoCopyReadPaths(args.enderecoCopyPlan),
    ],
    apply: (docs) => {
      const txOrigin = docs.get(PEDIDO_PATH(args.originId)) ?? null;
      if (txOrigin === null) throw new PedidoConflictError(null);
      const inicial = estadoInicialDevolucaoIntegral(txOrigin);
      // The editor ignores server-owned stock fields. Here a trigger changing
      // the receipt decision invalidates the default the operator saw.
      if (
        inicial === null ||
        inicial !== estadoInicialDevolucaoIntegral(args.originBaseline) ||
        remotelyChangedFields(args.originBaseline, txOrigin).length > 0
      ) {
        throw new PedidoConflictError(txOrigin);
      }
      // The operator may have changed the selection. Numbering and the
      // post-save emission prompt must use the same committed operation.
      operacao = conferirConfiguracao(
        docs,
        values.integracaoPedidoOuterRef,
        values.operacaoPedidoOuterRef,
        null,
        inicial !== ESTADO_PEDIDO.cancelado && values.estado !== ESTADO_PEDIDO.iniciado,
      );
      const prefix = operacaoNumeroPrefix(operacao.nome);
      const { freteDevolvido } = conferirSaldo(
        args.originId,
        txOrigin,
        values.itens,
        historico,
        docs,
      );
      if (freteDevolvido && values.freteInicial?.valorCobrado) {
        throw new DevolucaoInvalidaError('O frete já foi devolvido. Revise o valor na aba Frete.');
      }
      const { numeros, counterOp } = mintNumeros(docs.get(PEDIDO_COUNTER_PATH) ?? null, [prefix]);
      numero = numeros[0] ?? '';
      const plano = planejarAuditoria(port, {
        operacao,
        pedidoOrigemId: args.originId,
        origem: txOrigin,
        docs,
        entradaId,
      });
      auditoria = plano.auditoria;
      return [
        counterOp,
        ...buildEnderecoCopyOps(args.enderecoCopyPlan, docs, port.now()),
        {
          type: 'set',
          path: PEDIDO_PATH(entradaId),
          data: {
            ...(values as unknown as Record<string, unknown>),
            ehSaida: false,
            estado: inicial === ESTADO_PEDIDO.cancelado ? inicial : values.estado,
            saidasRelacionadas: [args.originId],
            numero: numeros[0],
            // See the sibling stamp in `criarSaidaComDevolucao`: `args.values`
            // carries PedidoForm's `timestamp: null`, and an undated pedido
            // sorts last under the `/pedidos` `timestamp desc` default.
            timestamp: values.timestamp ?? port.now(),
          },
        },
        {
          type: 'update',
          path: PEDIDO_PATH(args.originId),
          data: {
            entradasRelacionadas: unionIds(txOrigin.entradasRelacionadas, entradaId),
            ultimaModificacao: port.now(),
          },
        },
        ...(plano.op ? [plano.op] : []),
      ];
    },
  });
  return { entradaId, numero, operacao, auditoria };
}

/**
 * Write the devolução incidente (origem `devolucao`, tipo `'returns'`) on the
 * origin pedido, pointing back at the entrada (`externalId`).
 */
export async function registrarIncidenteDeDevolucaoIntegral(
  port: PedidoDataPort,
  args: { originId: string; entradaId: string; entradaNumero: string | null },
): Promise<void> {
  await registrarIncidentesDeRetorno(port, {
    originIds: [args.originId],
    origem: ORIGEM_INCIDENTE.devolucao,
    tipo: TIPO_INCIDENTE.devolucao,
    verbo: 'Devolução',
    refPedidoId: args.entradaId,
    refPedidoNumero: args.entradaNumero,
  });
}
