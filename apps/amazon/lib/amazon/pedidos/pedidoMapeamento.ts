/**
 * One Amazon order → the pedido write (master plan step 5, PR 5-c) and, since
 * PR 6, its pagamento write: the wire mapper ({@link mapearPedidoAmazon}) and the
 * decision over a stored snapshot of BOTH documents
 * ({@link montarEscritaPedidoAmazon}), which answers
 * `nao-importado | obsoleto | criar | sem-mudanca | atualizar` for the pedido,
 * each of the last three carrying the pagamento's own write
 * (`pagamentoAmazon.ts`).
 *
 * ## The pagamento terms of D17 (PR 6)
 *
 * - `Z` gains the payment: a SHIPPED order whose executions sum to 0 (or are
 *   absent) while the stored pagamento's `valor` is positive is a reversal
 *   (`vendaAmazon.ts`);
 * - on an approved order still to ship (row 10), the DERIVED `valor` different
 *   from the stored one, in centavos, BLOCKS like a line change — derived
 *   against derived, so a covered short sum never reads as a change, and only
 *   on a pagamento this importer wrote (`lastProviderUpdate` set): the legacy's
 *   `valor` is adopted once, never compared. A stored `valor` equal to the RAW
 *   remainder of a payment whose excess Amazon kept is not a change either: it
 *   is what this importer derived from the same evidence before 2026-12-17, and
 *   the pagamento write corrects it (`pagamentoAmazon.ts`);
 * - a block writes no pagamento (a cancellation's status move excepted, which
 *   stays paired with the estado it moves);
 * - a possible reversal on a read Amazon approved never creates one either;
 *   when it leaves the pedido `pago` with NONE stored it files
 *   `pagamento-divergente` instead (PR 5-f, `pagamentoAmazon.ts`), so a
 *   reversal never leaves an approved pedido without a money record in
 *   silence (a block that keeps `pago` has its crítico aviso instead, and the
 *   pagamento is created once the block ends);
 * - the estado and the pagamento status are decided TOGETHER: `pago` is never
 *   written beside a pagamento that stays `estornado` (the stored estado is
 *   kept, motivo `terminal`), so the Pagamentos tab's reconcile and the import
 *   never take turns relabelling the pedido.
 *
 * PURE: no Firestore, no clock (`nowUs` is a parameter), no environment, no
 * logger. PR 5-d runs it once per attempt, over THAT attempt's snapshot of the
 * pedido and its pagamento, and commits what it answers under the snapshot's
 * precondition — so every value here is re-derived from the snapshot, never
 * captured from an earlier read (root `CLAUDE.md` rule 7).
 *
 * ## The freight group (PR 7)
 *
 * Easy Ship's packages decide `freteInicial.estado`, the `pacotes[]` diary and
 * `codRastreio` (`frete/estadoFreteAmazon.ts`), re-derived from each attempt's
 * snapshot like every other group and applied on an EQUAL order clock (a
 * resurrection needs a strictly newer one). The fold is computed FIRST, so the
 * CANCELLED predicate's "goods out" ORs three readings (plan §3 decision 47):
 * the STORED freight estado (through `estadoFreteParaMercadoriaForaAmazon` —
 * the ladder's legacy-residue projection, widened for this reading only
 * (PR 5-f) to a stored `fulfillment` under a read without `fulfilledBy`
 * unless the pedido holds our own AFN error; the ladder itself never walks
 * that block), ANY package of this read that says the goods are out, and ANY
 * STORED diary row of an `amz` block that says so, unless the first reading
 * reads that block as `fulfillment` (an AFN seed, under an AFN read or under a
 * read without `fulfilledBy` while the pedido holds our AFN error: its diary
 * holds Amazon's own packages). A package Amazon already
 * reports picked up keeps the estado even when the stored freight, or a sibling
 * package, still says it waits — and so does a KEYED one it reported picked up
 * on an EARLIER read, even when this read cancels its pickup or no longer names
 * it. A package without a usable key leaves no diary row, so its pickup counts
 * only on a read that carries it (the residual in `frete/estadoFreteAmazon.ts`).
 * A package whose `detailedStatus` the table does not know (absent included)
 * says the goods are out when its closed `packageStatus.status` does
 * (`IN_TRANSIT`, `SHIPPED`, `DELIVERED`, `UNDELIVERABLE`; PR 5-f), on this read
 * and through the row it leaves — for this predicate (and, through the same
 * flag, whether a D17 block keeps the table's target instead of our error:
 * `remocaoDeEstoque`, below) only, never for the freight target, which stays
 * the blocked fold's (no status-only floor).
 * The freight's CANCELLED arm is that predicate's outcome. Only an `amz` block
 * (or one this attempt seeds) is written; an AFN read never moves its estado
 * but still writes its diary and `codRastreio`. The two freight aviso motivos
 * are derived from the order alone, whoever owns the block, so each is resolved
 * exactly when its condition ends.
 *
 * ## A D17 block never puts goods that left back on sale (PR 5-f)
 *
 * A block moves the estado to our `error` only while the goods are in and the
 * freight removes nothing once the attempt lands: not when the goods are out
 * (the CANCELLED predicate's goods-out reading), and not when the freight
 * estado the pedido then holds is in the shared `ESTADOS_FRETE_REMOVE_ESTOQUE`
 * (packed, pickup scheduled, or later). There the table's target stays
 * (`pago`), because `error` is outside the movement set. The stock sync reads
 * the pedido estado and the FREIGHT estado only: with the freight in the
 * removal set it would revert the removal it applied; with the goods out and
 * the freight still outside it (a fold a sibling's unknown token blocks, a
 * package known only by its closed status, the migrated residue) it applies no
 * removal, so `pago` HOLDS the reservation of units already gone — a
 * deliberate exception to "a divergence error releases the reservation",
 * because releasing it would offer those units to other channels. A pedido
 * already held at our block error leaves it for `pago` as soon as that holds,
 * on a read whose status or logistics is unknown too (`decidirEstado`, arm 3).
 * The block still raises `divergencia-itens`, still logs
 * `cancelamento-parcial` for an executed line cancellation, still keeps the
 * stored lines and still writes no pagamento: the line lock reads the stored
 * approval (`pago` is approved) and rows 5, 6 and 10 re-derive the block on
 * every read. With the goods in and no removal, a block still releases the
 * reservation through our `error`, as before.
 *
 * ## The block's aviso outlives the estado's move (PR 5-f)
 *
 * The estado and the aviso are decided apart. A read that moves the pedido off
 * our block error — a `SHIPPED` read that is a possible reversal (D17 row 4),
 * or one whose lines still differ (row 11) — sends it where the table says
 * (`pago`: the goods are out), but `divergencia-itens` stays open: it resolves
 * only on an import that JUDGED the lines and found them agreeing, or found them
 * `congelado` (`DecisaoPedidoAmazon.itensConferem`, read by the importer's
 * `motivosDoPedidoAmazon`). So the crítico signal is never lost while the
 * stored lines still hold what Amazon cancelled or changed.
 *
 * ## What the order money cannot state (PR 5-f)
 *
 * Two proceeds shapes leave the NF-e's numbers unverifiable and are invisible
 * to the pagamento check (`dinheiroAmazon.ts`, `ressalvasDoDinheiroAmazon`): a
 * DISCOUNT whose shipping part is not itemised on a line that charges SHIPPING
 * (`desconto-nao-detalhado`), and a TAX breakdown that is not exactly 0
 * (`imposto-destacado`). Neither is guessed into a split: a read Amazon
 * APPROVED that carries one files its pedido incidente (once, tier 0) and a
 * count line, whatever the D17 row — a block, a kept money group or a reversal
 * included, because the stored money may come from an earlier read of the same
 * shape. Only an approved read: its money is what the pedido holds when the
 * NF-e is emitted (a create writes it, the approval moment mirrors it), a
 * PENDING read's money is mirrored again at approval, and a cancelled order
 * emits nothing. The money group itself is unchanged, and the incidentes do not
 * block emission (`incidentesPedidoAmazon.ts`).
 *
 * ## The watermark (plan §3 decisions 2 and 45)
 *
 * Incoming: `lastUpdatedTime` through `lerInstanteAmazon` (offset REQUIRED, µs
 * from Amazon's text) — an unreadable one refuses the order
 * (`PedidoAmazonIlegivelError`), never a guessed instant. Stored: through
 * `coerceToMicros`, because the legacy corpus holds ms ints and ISO strings —
 * the STORED side only. On a pedido this importer wrote (`marketplace.tipo ===
 * 'amazon'`) a STRICTLY newer stored stamp ⇒ `obsoleto`, nothing else computed;
 * on one it never wrote (a legacy stamp from a different endpoint) never
 * `obsoleto`: that stamp only feeds `maisNovo`, and the ladders still refuse a
 * regression. An EQUAL stamp re-derives; the patch writes the ACCEPTED incoming
 * value, never a maximum.
 *
 * ## The groups, and their comparators
 *
 * Every group compares the re-derived value with the stored one FIELD BY FIELD
 * and STRICTLY (plan §3 decision 41): scalars with `===`, money in centavos, µs
 * as integers, `programs` element-wise in Amazon's order, and absent ≢ `null` ≢
 * `[]` — a key this importer writes and the stored doc lacks is written once,
 * then compares equal. An equal redelivery is a pure function of the same input,
 * so it yields an EMPTY patch (`sem-mudanca`, no write), and `ultimaModificacao`
 * is appended ONLY to a non-empty patch.
 *
 * The marketplace group is compared and written as an UPDATE stores it, which
 * is the read's block with ONE exception (PR 5-f): a `status` this code does not
 * know never replaces a stored known one (`marketplaceDaAtualizacao`), because
 * D17's approval of our own error and the resurrection discriminator both read
 * the stored status.
 *
 * ## The fiscal endereço
 *
 * `enderecoFiscalOuterRef` is in the fill-once group: written on a create, and
 * on an update only while the stored value is empty (absent, `null`, `''`), so
 * an operator's pick is never replaced. Its value is the importer's
 * ({@link EntradasPedidoAmazon.enderecoFiscalOuterRef}): the endereço built
 * from Amazon's delivery address, paired with the cliente the pedido will
 * carry, or `null` — then nothing is written and the NF-e refuses the pedido
 * for want of it (the importer files `amz-endereco-fiscal-ausente`), never an
 * address guessed from elsewhere.
 *
 * ## Never written
 *
 * `historicoEstadoPedido`, `historicoFtIni`, `historicoDeModificacoes`,
 * `estoqueAplicado`, `dataIndisponivelEstoque`, `dataRemocaoEstoque`,
 * `disputaAbertaEm`, `devolucaoAbertaEm`, `bloqueiosLiberados`,
 * `hasUserInteraction`, `foiImpresso`, `dtImpressao`, `vendedorPedidoOuterRef`,
 * `listaDePrecosOuterRef`, `observacoesInternas`,
 * `infCpl`, `bloquearEmissaoNFe`, `itensDevolvidos`, the NF-e keys, the label
 * ids (step 15), the removed money caches, `capturaComprador`, and on the
 * marketplace block `cancelReason` (free text a buyer may type), `pendingTerms`
 * and `completedScenario`.
 */
import { coerceToMicros } from '@delfrance/core/datetime';
import type { PedidoWireAmazon } from '@delfrance/integrations-amazon-sp-api';
import {
  ESTADOS_FRETE_REMOVE_ESTOQUE,
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  INTEGRACAO_FRETE,
  MARKETPLACE_PEDIDO_TIPO,
  MODALIDADE_FRETE,
  MOTIVO_PEDIDO_AMAZON,
  STATUS_PAGAMENTO,
  derivePedidoFreteTotals,
  freteDoPedidoSchema,
  type EstadoFrete,
  type EstadoPedido,
  type FreteDoPedido,
  type ItemDoPedido,
  type ModalidadeFrete,
  type MotivoPedidoAmazon,
  type StatusPagamento,
} from '@delfrance/schemas';

import {
  EVENTO_PEDIDO_AMAZON,
  INCIDENTE_PEDIDO_AMAZON,
  MOTIVO_NAO_IMPORTADO_AMAZON,
  codigosOrdenados,
  type EventoPedidoAmazon,
  type IncidentePedidoAmazon,
  type MotivoNaoImportadoAmazon,
} from './codigosPedidoAmazon';
import {
  dinheiroDoPedidoAmazon,
  mesmosCentavos,
  recebidoPeloVendedorAmazon,
  ressalvasDoDinheiroAmazon,
  type DinheiroDoPedidoAmazon,
  type RessalvasDinheiroAmazon,
} from './dinheiroAmazon';
import { MOTIVO_PEDIDO_AMAZON_ILEGIVEL, PedidoAmazonIlegivelError } from './erros';
import {
  ESTADOS_TERMINAIS_AMAZON,
  FULFILLMENT_STATUS_AMAZON,
  MOTIVO_ESTADO_AMAZON,
  ESTADOS_PRE_APROVACAO_AMAZON,
  PREFIXO_ERRO_AMAZON,
  TEXTO_ERRO_AMAZON,
  TITULO_BLOQUEIO_AMAZON,
  alvoCanceladoAmazon,
  alvoErroAmazon,
  alvoEstadoPedidoAmazon,
  ehErroAfnAmazon,
  ehErroAmazon,
  ehErroBloqueioAmazon,
  ehStatusConhecidoAmazon,
  estadoAmazonAplicavel,
  lerPagamentoArmazenadoAmazon,
  lerResumoArmazenadoAmazon,
  type AlvoEstadoAmazon,
  type ContextoEstadoAmazon,
  type MotivoEstadoAmazon,
  type VereditoEstadoAmazon,
} from './estadoPedidoAmazon';
import {
  LOGISTICA_AMAZON,
  alvoFreteAmazon,
  diarioComMercadoriaForaAmazon,
  estadoFreteParaMercadoriaForaAmazon,
  grupoFreteAmazon,
  lerFreteAmazon,
  logisticaAmazon,
  type GrupoFreteAmazon,
  type LogisticaAmazon,
} from '../frete/estadoFreteAmazon';
import {
  camposFreteAmazon,
  mercadoriaFora,
  seedFreteAmazon,
  type CamposFreteAmazon,
  type SementeFreteAmazon,
} from './freteAmazon';
import {
  ACAO_ITENS_AMAZON,
  CHAVE_SEM_PRODUTO,
  REGRA_D17_AMAZON,
  bloquearPorValorDoPagamento,
  linhasArmazenadasAmazon,
  linhasRecebidasAmazon,
  reconciliarItens,
  type AcaoItensAmazon,
  type BloqueioItensAmazon,
  type ContagensItensAmazon,
  type DinheiroArmazenadoAmazon,
  type LinhaArmazenadaAmazon,
  type LinhaRecebidaAmazon,
  type ReconciliacaoItensAmazon,
} from './itensAmazon';
import { lerInstanteAmazon } from './janelaPoll';
import {
  alvoStatusPagamentoAmazon,
  execucoesPagamentoAmazon,
  montarEscritaPagamentoAmazon,
  somaPagamentoAmazon,
  valorPagamentoAmazon,
  type EntradaPagamentoAmazon,
  type EscritaPagamentoPuraAmazon,
  type ModoValorPagamentoAmazon,
  type TotaisDoPedidoAmazon,
  type ValorPagamentoAmazon,
} from './pagamentoAmazon';
import { classificarVendaAmazon, type VendaAmazon } from './vendaAmazon';

/* -------------------------------------------------------------------------- */
/*                                the mapping                                 */
/* -------------------------------------------------------------------------- */

/** What PR 5-d resolves before the write (reads only), handed in as data. */
export interface EntradasPedidoAmazon {
  /** `documents/integracao/<contaId>`, the canonical ref (fill-once). */
  readonly integracaoPedidoOuterRef: string;
  /** The conta's operação, read uncached (fill-once). */
  readonly operacaoPedidoOuterRef: string | null;
  /** The cliente the pedido will carry (fill-once). */
  readonly clientePedidoOuterRef: string | null;
  /** The delivery endereço under that cliente (fill-once, on the freight block). */
  readonly enderecoFreteOuterReference: string | null;
  /**
   * The FISCAL endereço (`<dest><enderDest>` of the NF-e), fill-once at the
   * pedido's top level: the endereço built from Amazon's delivery address
   * under the cliente the pedido will carry — Amazon sends no other address.
   * Paired per attempt by the importer, like the freight one.
   */
  readonly enderecoFiscalOuterRef: string | null;
  /** The conta's active `amz` freight doc (fill-once, on the freight block). */
  readonly integracaoFreteOuterRef: string | null;
  /** The conta's `modalidadeFreteImportacao` (`null` ⇒ FOB). */
  readonly modalidadeFreteImportacao: ModalidadeFrete | null;
  /** `orderItemId` → produto id, for the lines a link doc bound. */
  readonly vinculos: ReadonlyMap<string, string>;
}

/** The Amazon `pedido.marketplace` block, as this importer writes it (plan §3 decision 24). */
export interface MarketplaceAmazon {
  readonly tipo: typeof MARKETPLACE_PEDIDO_TIPO.amazon;
  /**
   * `fulfillmentStatus`, verbatim (blank ⇒ `null`) — as the READ states it. What
   * an update STORES may differ: a status this code does not know never
   * replaces a stored known one ({@link marketplaceDaAtualizacao}, PR 5-f).
   */
  readonly status: string | null;
  /** The accepted order clock, µs. */
  readonly statusEm: number;
  /** The first line's `cancellationExecution.cancelledBy`, verbatim, or `null`. */
  readonly cancelBy: string | null;
  /** `tax.taxInvoicing.invoiceStatus`, verbatim, or `null`. */
  readonly invoiceStatus: string | null;
  /** `fulfillment.fulfilledBy`, verbatim, or `null`. */
  readonly fulfilledBy: string | null;
  /** `programs`, verbatim and in Amazon's order, or `null` when absent. */
  readonly programs: readonly string[] | null;
}

/** One order, mapped from the wire alone. */
export interface PedidoMapeadoAmazon {
  readonly order: PedidoWireAmazon;
  readonly numero: string;
  /** `lastUpdatedTime`, µs. */
  readonly watermarkUs: number;
  /** `createdTime`, µs, or `null` (absent or no offset). */
  readonly criadoUs: number | null;
  readonly marketplace: MarketplaceAmazon;
  readonly linhas: readonly LinhaRecebidaAmazon[];
  readonly dinheiro: DinheiroDoPedidoAmazon;
  /** (PR 5-f) What {@link PedidoMapeadoAmazon.dinheiro} cannot state, as counts (`dinheiroAmazon.ts`). */
  readonly ressalvasDinheiro: RessalvasDinheiroAmazon;
  readonly frete: CamposFreteAmazon;
  /** `fulfilledBy === 'AMAZON'` (the seed's `fulfillment`). */
  readonly afn: boolean;
  /** `fulfilledBy`, exactly: `mfn` / `afn` / `desconhecida` (the freight verdict and the goods-out residue). */
  readonly logistica: LogisticaAmazon;
  readonly entradas: EntradasPedidoAmazon;
}

function textoDoWire(valor: string | null | undefined): string | null {
  return typeof valor === 'string' && valor.trim() !== '' ? valor : null;
}

/**
 * The wire → the mapped order. Throws `PedidoAmazonIlegivelError` when a key
 * cannot be built: `lastUpdatedTime` unreadable (no offset — never read through
 * the tolerant coercion), or a duplicate `orderItemId`.
 */
export function mapearPedidoAmazon(
  order: PedidoWireAmazon,
  entradas: EntradasPedidoAmazon,
): PedidoMapeadoAmazon {
  const instante = lerInstanteAmazon(order.lastUpdatedTime);
  if (instante === null) {
    throw new PedidoAmazonIlegivelError(
      order.orderId,
      MOTIVO_PEDIDO_AMAZON_ILEGIVEL.instanteIlegivel,
    );
  }
  const linhas = linhasRecebidasAmazon(order);
  const criado =
    typeof order.createdTime === 'string' ? lerInstanteAmazon(order.createdTime) : null;
  const fulfilledBy = textoDoWire(order.fulfillment?.fulfilledBy);
  const logistica = logisticaAmazon(fulfilledBy);
  return {
    order,
    numero: order.orderId,
    watermarkUs: instante.us,
    criadoUs: criado?.us ?? null,
    marketplace: {
      tipo: MARKETPLACE_PEDIDO_TIPO.amazon,
      status: textoDoWire(order.fulfillment?.fulfillmentStatus),
      statusEm: instante.us,
      cancelBy: linhas.find((l) => l.canceladoPor !== null)?.canceladoPor ?? null,
      invoiceStatus: textoDoWire(order.tax?.taxInvoicing?.invoiceStatus),
      fulfilledBy,
      programs: Array.isArray(order.programs) ? [...order.programs] : null,
    },
    linhas,
    dinheiro: dinheiroDoPedidoAmazon(order),
    ressalvasDinheiro: ressalvasDoDinheiroAmazon(order),
    frete: camposFreteAmazon(order, instante.us),
    afn: logistica === LOGISTICA_AMAZON.afn,
    logistica,
    entradas,
  };
}

/* -------------------------------------------------------------------------- */
/*                                the output                                  */
/* -------------------------------------------------------------------------- */

/** The named field groups a patch may carry. */
export type GrupoPedidoAmazon =
  | 'watermark'
  | 'estado'
  | 'erro'
  | 'marketplace'
  | 'preencher-uma-vez'
  | 'itens'
  | 'dinheiro'
  | 'frete';

/** Everything the importer needs to report, raise and file after the write. */
export interface DecisaoPedidoAmazon {
  readonly itens: AcaoItensAmazon;
  /** The D17 table row that matched (1–13). */
  readonly linhaD17: number;
  /** The estado this write stores, or `null` when none is written. */
  readonly estadoEscrito: EstadoPedido | null;
  /** Why no estado was written, or `null` when one was. */
  readonly motivoEstado: MotivoEstadoAmazon | null;
  /** The per-pedido aviso motivos this snapshot derives (the importer resolves the rest). */
  readonly avisos: readonly MotivoPedidoAmazon[];
  /** The pedido incidentes to create (once each). */
  readonly incidentes: readonly IncidentePedidoAmazon[];
  /** The log events (closed codes; ids and counts only in the line). */
  readonly eventos: readonly EventoPedidoAmazon[];
  readonly bloqueio: BloqueioItensAmazon | null;
  /**
   * (PR 5-f) This import judged the stored lines and found them agreeing with
   * Amazon's, or an operator owns them (`ReconciliacaoItensAmazon.conferem`):
   * the condition under which the importer may resolve `divergencia-itens`.
   * Never true beside a block.
   */
  readonly itensConferem: boolean;
  readonly contagens: ContagensItensAmazon;
  /** The status the pagamento holds once this attempt lands (`null`: none, or unreadable). */
  readonly statusPagamento: StatusPagamento | null;
  /** (PR 7) This read's packages, for the freight events' log lines: counts and closed codes only. */
  readonly pacotes: ResumoPacotesAmazon;
  /**
   * (PR 5-f) What this read's order money cannot state, as FILED: the read's
   * counts on a read Amazon approved, zero on any other (module header) — for
   * the money events' log lines. Counts only, never an amount.
   */
  readonly ressalvasDinheiro: RessalvasDinheiroAmazon;
}

/** (PR 7) What the log may say about one read's packages — never a token, never a tracking number. */
export interface ResumoPacotesAmazon {
  readonly pacotes: number;
  readonly naoMapeados: number;
  readonly semChave: number;
  /** The distinct `packageStatus.status` values (Amazon's closed enum, else `<outro>`/`<ausente>`). */
  readonly statusPacotes: string;
}

export type EscritaPedidoAmazon =
  /** A first-seen order that is NOT imported: zero writes of any kind. */
  | { readonly tipo: 'nao-importado'; readonly motivo: MotivoNaoImportadoAmazon }
  /** A newer write already landed on a pedido this importer wrote: zero writes. */
  | { readonly tipo: 'obsoleto'; readonly watermarkArmazenadoUs: number }
  | {
      readonly tipo: 'criar';
      readonly corpo: Readonly<Record<string, unknown>>;
      readonly decisao: DecisaoPedidoAmazon;
      /** The pagamento's own write, decided from the same snapshot (PR 6). */
      readonly pagamento: EscritaPagamentoPuraAmazon;
    }
  | {
      readonly tipo: 'sem-mudanca';
      readonly decisao: DecisaoPedidoAmazon;
      readonly pagamento: EscritaPagamentoPuraAmazon;
    }
  | {
      readonly tipo: 'atualizar';
      readonly patch: Readonly<Record<string, unknown>>;
      readonly grupos: readonly GrupoPedidoAmazon[];
      readonly decisao: DecisaoPedidoAmazon;
      readonly pagamento: EscritaPagamentoPuraAmazon;
    };

/* -------------------------------------------------------------------------- */
/*                         readers and comparators                            */
/* -------------------------------------------------------------------------- */

function objeto(valor: unknown): Record<string, unknown> | null {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

function numero(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

/** A fill-once field holds nothing yet (`0` and `false` are values, never empty). */
function vazio(valor: unknown): boolean {
  return valor === null || valor === undefined || valor === '';
}

/** A key the stored block holds, compared strictly — absent ≢ `null`. */
function mesmoCampo(guardado: Record<string, unknown>, chave: string, novo: unknown): boolean {
  return Object.hasOwn(guardado, chave) && guardado[chave] === novo;
}

/** `programs` element-wise in Amazon's order; absent ≢ `null` ≢ `[]`. */
function mesmosProgramas(
  guardado: Record<string, unknown>,
  novo: readonly string[] | null,
): boolean {
  if (!Object.hasOwn(guardado, 'programs')) return false;
  const antigo = guardado.programs;
  if (novo === null || antigo === null) return antigo === novo;
  return (
    Array.isArray(antigo) && antigo.length === novo.length && antigo.every((v, i) => v === novo[i])
  );
}

/** The marketplace group, field by field (plan §3 decision 41). */
function mesmoMarketplace(guardado: unknown, novo: MarketplaceAmazon): boolean {
  const m = objeto(guardado);
  if (m === null) return false;
  return (
    mesmoCampo(m, 'tipo', novo.tipo) &&
    mesmoCampo(m, 'status', novo.status) &&
    mesmoCampo(m, 'statusEm', novo.statusEm) &&
    mesmoCampo(m, 'cancelBy', novo.cancelBy) &&
    mesmoCampo(m, 'invoiceStatus', novo.invoiceStatus) &&
    mesmoCampo(m, 'fulfilledBy', novo.fulfilledBy) &&
    mesmosProgramas(m, novo.programs)
  );
}

/**
 * The marketplace block an UPDATE stores (PR 5-f): the read's, except that a
 * `status` this code does not know (`ehStatusConhecidoAmazon` false: a token
 * outside `FULFILLMENT_STATUS_AMAZON` such as `INVOICE_UNCONFIRMED`, a blank or
 * `null` one, no `fulfillment` object) never replaces a stored KNOWN one — the
 * last known status stays. Two decisions read the STORED status, and a read
 * that names none must change neither: D17's lock on our own `[amazon]` error
 * (`aprovadoAmazon` — our error re-read as never approved is mirrored over by
 * the next approved read, row 9 instead of 10 or 11; a BLOCK text is approved
 * on its own too, which also covers a known `PENDING` read) and the resurrection
 * discriminator (an Amazon `CANCELLED` re-read as an ERP-side cancel). The read
 * still raises `status-desconhecido`, and every other field is the read's —
 * `statusEm` included, which stays the accepted order clock. Over a stored
 * unknown or absent status, the read's is stored, as on a create.
 */
function marketplaceDaAtualizacao(
  statusGuardado: string | null,
  novo: MarketplaceAmazon,
): MarketplaceAmazon {
  return ehStatusConhecidoAmazon(statusGuardado) && !ehStatusConhecidoAmazon(novo.status)
    ? { ...novo, status: statusGuardado }
    : novo;
}

/** The marketplace block to write — named field by field, never a spread. */
function marketplaceParaEscrita(novo: MarketplaceAmazon): Record<string, unknown> {
  return {
    tipo: novo.tipo,
    status: novo.status,
    statusEm: novo.statusEm,
    cancelBy: novo.cancelBy,
    invoiceStatus: novo.invoiceStatus,
    fulfilledBy: novo.fulfilledBy,
    programs: novo.programs === null ? null : [...novo.programs],
  };
}

/** `Record<produtoUid | 'NONE', ItemDoPedido[]>` + its `itensIds`. */
function agruparItens(itens: readonly ItemDoPedido[]): {
  itens: Record<string, ItemDoPedido[]>;
  itensIds: string[];
} {
  const registro: Record<string, ItemDoPedido[]> = {};
  for (const item of itens) (registro[item.produtoUid ?? CHAVE_SEM_PRODUTO] ??= []).push(item);
  return { itens: registro, itensIds: Object.keys(registro) };
}

function valorCobradoDerivado(
  itens: readonly ItemDoPedido[],
  descontoTotal: number,
  valorFrete: number | null,
): number {
  return derivePedidoFreteTotals({
    itens,
    descontoTotal,
    freteInicial: { valorCobrado: valorFrete },
  }).valorCobrado;
}

/**
 * Our `error` text for a block (ids only, sorted, at most five named). Its
 * shape is what `ehErroBloqueioAmazon` recognises (`estadoPedidoAmazon.ts`).
 */
export function textoBloqueioAmazon(bloqueio: BloqueioItensAmazon): string {
  const titulo =
    bloqueio.causa === 'cancelamento-parcial'
      ? TITULO_BLOQUEIO_AMAZON.cancelamentoParcial
      : bloqueio.causa === 'pagamento'
        ? TITULO_BLOQUEIO_AMAZON.pagamento
        : TITULO_BLOQUEIO_AMAZON.itens;
  const nomeadas = bloqueio.linhas.slice(0, 5).join(', ');
  const resto = bloqueio.linhas.length > 5 ? ` (+${String(bloqueio.linhas.length - 5)})` : '';
  return `${PREFIXO_ERRO_AMAZON}${titulo}${nomeadas === '' ? '' : `: ${nomeadas}${resto}`}`;
}

/* -------------------------------------------------------------------------- */
/*                  what the order money cannot state (PR 5-f)                */
/* -------------------------------------------------------------------------- */

const SEM_RESSALVAS: RessalvasDinheiroAmazon = {
  linhasDescontoNaoDetalhado: 0,
  quebrasImposto: 0,
};

/**
 * The ressalvas this read FILES (module header): the read's own counts on an
 * order Amazon approved (`UNSHIPPED`, `PARTIALLY_SHIPPED`, `SHIPPED`), none on
 * any other — and the incidente and the log event of each nonzero count.
 */
function ressalvasArquivadas(
  aprovadoNaAmazon: boolean,
  lidas: RessalvasDinheiroAmazon,
): {
  readonly ressalvas: RessalvasDinheiroAmazon;
  readonly incidentes: IncidentePedidoAmazon[];
  readonly eventos: EventoPedidoAmazon[];
} {
  const ressalvas = aprovadoNaAmazon ? lidas : SEM_RESSALVAS;
  const incidentes: IncidentePedidoAmazon[] = [];
  const eventos: EventoPedidoAmazon[] = [];
  if (ressalvas.linhasDescontoNaoDetalhado > 0) {
    incidentes.push(INCIDENTE_PEDIDO_AMAZON.descontoNaoDetalhado);
    eventos.push(EVENTO_PEDIDO_AMAZON.descontoNaoDetalhado);
  }
  if (ressalvas.quebrasImposto > 0) {
    incidentes.push(INCIDENTE_PEDIDO_AMAZON.impostoDestacado);
    eventos.push(EVENTO_PEDIDO_AMAZON.impostoDestacado);
  }
  return { ressalvas, incidentes, eventos };
}

/* -------------------------------------------------------------------------- */
/*                                 the estado                                 */
/* -------------------------------------------------------------------------- */

const ALVO_PAGO: AlvoEstadoAmazon = { tipo: 'estado', estado: ESTADO_PEDIDO.pago, erro: null };

interface DecisaoEstadoFinal {
  readonly alvo: AlvoEstadoAmazon;
  readonly incidentes: readonly IncidentePedidoAmazon[];
  readonly avisos: readonly MotivoPedidoAmazon[];
  /** A buyer's request on a printed pedido took the CANCELLED predicate's target. */
  readonly cancelamentoPorSolicitacao: boolean;
}

/**
 * The estado target, in precedence order:
 *
 * 1. a cancellation REQUEST on a PRINTED pedido while Amazon still has the
 *    order to ship (`pre` or `apr`; plan §3 decision 7) ⇒ the CANCELLED
 *    predicate's TARGET — `cancelado` vs `estornadoIntegralmente`, and its
 *    goods-out and `fora-da-escada` guards, exactly as for an Amazon
 *    CANCELLED — + `aceitar-cancelamento`. Its target ONLY: the predicate's
 *    incidentes record what an Amazon CANCELLED found, and a request is not
 *    one (when Amazon does cancel, that CANCELLED files them).
 *    Any other request — on a pedido not printed, or on an order Amazon has
 *    shipped or whose status is unknown — only raises `cancelamento-solicitado`
 *    and the estado follows the table: after shipment the request can no
 *    longer be accepted, and Amazon's SHIPPED is goods out that the freight
 *    may not show (an order outside Easy Ship has no package to fold);
 * 2. a D17 block ⇒ `divergencia-itens`, and our `error` (through the same
 *    ladder: a `fora-da-escada` estado is kept) — UNLESS the goods are out or
 *    the freight removes stock once this attempt lands (`remocaoDeEstoque`,
 *    PR 5-f): then the table's target stays. `error` is outside the shared
 *    `ESTADOS_PEDIDO_MOVIMENTACAO`: over a removal the stock sync applied (the
 *    freight in `ESTADOS_FRETE_REMOVE_ESTOQUE`) it would REVERT it and put on
 *    sale units already gone, or packed for a scheduled pickup; with the goods
 *    out and the freight still outside that set it applies no removal and
 *    would RELEASE the reservation of units that left. So in that second case
 *    the block HOLDS the reservation — a deliberate exception to the rule that
 *    a divergence error releases it (so other channels may sell while a person
 *    fixes the order), which still holds whenever the goods are in and the
 *    freight removes nothing. The block itself does not need our error: `pago`
 *    is approved (`aprovadoAmazon`), rows 5 and 6 re-derive the block from the
 *    order on every read, and row 10 from the stored lines; a block writes no
 *    pagamento either way;
 * 3. a pedido ALREADY held at our block error (`ehErroBloqueioAmazon`) while
 *    `remocaoDeEstoque` holds ⇒ `pago`, when the table would keep it (an
 *    unknown status or logistics: row 13, or row 10 without `fulfilledBy`) or
 *    move it before approval (a `PENDING` read). Otherwise the error would
 *    stay over goods the carrier holds, and the sync, which reverted the
 *    reservation when the block wrote it, would never start the removal
 *    (PR 5-f, the sibling of 2). Never on a `CANCELLED` read (the predicate
 *    decides), and never where the table answers another target (`pago`
 *    already, an AFN or `UNFULFILLABLE` error);
 * 4. the table.
 */
function decidirEstado(
  order: PedidoWireAmazon,
  contexto: ContextoEstadoAmazon,
  venda: VendaAmazon,
  bloqueio: BloqueioItensAmazon | null,
  remocaoDeEstoque: boolean,
): DecisaoEstadoFinal {
  const tabela = alvoEstadoPedidoAmazon(order, contexto);
  const avisos = [...tabela.avisos];
  let alvo = tabela.alvo;
  let cancelamentoPorSolicitacao = false;
  if (bloqueio !== null) {
    avisos.push(MOTIVO_PEDIDO_AMAZON.divergenciaItens);
    if (!remocaoDeEstoque) alvo = alvoErroAmazon(textoBloqueioAmazon(bloqueio));
  }
  if (
    remocaoDeEstoque &&
    venda.fase !== 'cancelado' &&
    contexto.armazenado !== null &&
    ehErroBloqueioAmazon(contexto.armazenado) &&
    (alvo.tipo === 'manter' || ESTADOS_PRE_APROVACAO_AMAZON.has(alvo.estado))
  ) {
    alvo = ALVO_PAGO;
  }
  if (venda.solicitacao) {
    const aEnviar = venda.fase === 'pre' || venda.fase === 'apr';
    if (venda.impresso && aEnviar) {
      alvo = alvoCanceladoAmazon(contexto).alvo;
      cancelamentoPorSolicitacao = true;
      avisos.push(MOTIVO_PEDIDO_AMAZON.aceitarCancelamento);
    } else {
      avisos.push(MOTIVO_PEDIDO_AMAZON.cancelamentoSolicitado);
    }
  }
  return { alvo, incidentes: tabela.incidentes, avisos, cancelamentoPorSolicitacao };
}

/* -------------------------------------------------------------------------- */
/*                                 the write                                  */
/* -------------------------------------------------------------------------- */

const MOTIVO_DA_REGRA: Readonly<Record<string, MotivoNaoImportadoAmazon>> = {
  [REGRA_D17_AMAZON.canceladoNaoImportado]: MOTIVO_NAO_IMPORTADO_AMAZON.canceladoNaoImportado,
  [REGRA_D17_AMAZON.reversaoNaoImportada]: MOTIVO_NAO_IMPORTADO_AMAZON.reversaoNaoImportada,
};

/** The pedido's money as an UPDATE leaves it (the patch and the pagamento read the same). */
interface TotaisDaAtualizacao {
  /** The stored lines read, or are rewritten: a total can be derived. */
  readonly legiveis: boolean;
  readonly linhasFinais: readonly ItemDoPedido[];
  /** The order-money group this attempt writes, or `null`. */
  readonly grupo: { readonly descontoTotal: number; readonly valorFrete: number | null } | null;
  readonly descontoFinal: number;
  readonly freteFinal: number | null;
  /** The freight block's modalidade once the patch lands (the seed's on a block it seeds). */
  readonly modalidade: unknown;
}

/**
 * A stored line the schema refuses has no trustworthy money, so while the lines
 * are not rewritten the order total is never recomputed from it, and the
 * order-money group derived with that total (discount, freight money) is
 * withheld as a unit: the stored values stay until the lines read again. An
 * `amz` freight block the schema refuses is never rewritten, so the total keeps
 * the STORED freight money that block still holds.
 */
function totaisDaAtualizacao(e: {
  readonly reconciliacao: ReconciliacaoItensAmazon;
  readonly linhasGuardadas: readonly LinhaArmazenadaAmazon[];
  readonly dinheiroArmazenado: DinheiroArmazenadoAmazon;
  readonly freteRaw: Readonly<Record<string, unknown>> | null;
  readonly modalidadeSemente: ModalidadeFrete;
}): TotaisDaAtualizacao {
  const { reconciliacao, linhasGuardadas, dinheiroArmazenado, freteRaw } = e;
  const itensGuardados = linhasGuardadas.flatMap((l) => (l.item === null ? [] : [l.item]));
  const legiveis = reconciliacao.itens !== null || itensGuardados.length === linhasGuardadas.length;
  const grupo = legiveis ? reconciliacao.dinheiro : null;
  const freteNosso = dinheiroArmazenado.freteNosso;
  const freteGravavel =
    freteRaw === null || !freteNosso || freteDoPedidoSchema.safeParse(freteRaw).success;
  return {
    legiveis,
    linhasFinais: reconciliacao.itens ?? itensGuardados,
    grupo,
    descontoFinal: grupo?.descontoTotal ?? dinheiroArmazenado.descontoTotal ?? 0,
    freteFinal:
      grupo !== null && freteNosso && freteGravavel
        ? grupo.valorFrete
        : dinheiroArmazenado.valorFrete,
    modalidade: freteRaw === null ? e.modalidadeSemente : freteRaw.modalidade,
  };
}

/**
 * Whether the pedido's stored `freteInicial` block is THIS channel's own — the
 * importer's ownership rule: no block at all (`null`: the import seeds one), or
 * a block whose `externalOptionIntegracao` is EXACTLY `amz`. A present block of
 * another integradora, or one WITHOUT `externalOptionIntegracao` (an incomplete
 * ref), is another modality's: the import never touches it (its freight group,
 * its refreshed fields and its freight money). `freteRaw` is the stored field
 * read as an object; anything that is not one reads as no block.
 *
 * EXPORTED for the Easy Ship scheduling's stored gate (step 15), which refuses a
 * foreign block by this very rule: one rule, never a second copy of it.
 */
export function freteInicialDaAmazon(freteRaw: Readonly<Record<string, unknown>> | null): boolean {
  return freteRaw === null || freteRaw.externalOptionIntegracao === INTEGRACAO_FRETE.amazon;
}

/**
 * The write for one attempt (module header), from THAT attempt's raw snapshots
 * of the pedido and its pagamento (`null` = absent).
 */
export function montarEscritaPedidoAmazon(
  armazenadoRaw: Readonly<Record<string, unknown>> | null,
  pagamentoArmazenadoRaw: Readonly<Record<string, unknown>> | null,
  mapeado: PedidoMapeadoAmazon,
  opcoes: { readonly nowUs: number },
): EscritaPedidoAmazon {
  const { order, entradas, watermarkUs } = mapeado;
  const resumo = armazenadoRaw === null ? null : lerResumoArmazenadoAmazon(armazenadoRaw);
  const armazenadoUs =
    armazenadoRaw === null ? null : coerceToMicros(armazenadoRaw.lastMarketplaceUpdate);

  // The watermark gate: only on a pedido THIS importer wrote (plan §3 decision 45).
  if (
    resumo !== null &&
    resumo.marketplaceTipo === MARKETPLACE_PEDIDO_TIPO.amazon &&
    armazenadoUs !== null &&
    armazenadoUs > watermarkUs
  ) {
    return { tipo: 'obsoleto', watermarkArmazenadoUs: armazenadoUs };
  }
  const maisNovo = armazenadoUs === null || watermarkUs > armazenadoUs;

  // The stored pagamento: its status (the predicate, the ladder), its `valor`
  // (Z, row 10) and whether THIS importer wrote it — its provider clock is
  // stamped by every write of ours and by none of the legacy's.
  const pagamentoGuardado = lerPagamentoArmazenadoAmazon(pagamentoArmazenadoRaw);
  const valorPagamentoGuardado =
    pagamentoArmazenadoRaw === null ? null : numero(pagamentoArmazenadoRaw.valor);
  const pagamentoNosso =
    pagamentoArmazenadoRaw !== null && !vazio(pagamentoArmazenadoRaw.lastProviderUpdate);

  const linhasGuardadas: LinhaArmazenadaAmazon[] =
    armazenadoRaw === null ? [] : linhasArmazenadasAmazon(armazenadoRaw.itens);
  const venda = classificarVendaAmazon(
    order,
    resumo === null
      ? null
      : { resumo, linhas: linhasGuardadas, pagamentoValor: valorPagamentoGuardado },
  );
  const aprovadoNaAmazon = venda.fase === 'apr' || venda.fase === 'env';

  const freteRaw = armazenadoRaw === null ? null : objeto(armazenadoRaw.freteInicial);
  const freteNosso = freteInicialDaAmazon(freteRaw);
  const dinheiroArmazenado: DinheiroArmazenadoAmazon = {
    descontoTotal: armazenadoRaw === null ? null : numero(armazenadoRaw.descontoTotal),
    valorFrete: freteRaw === null ? null : numero(freteRaw.valorCobrado),
    freteNosso,
  };
  const reconciliado = reconciliarItens(
    resumo === null ? null : { linhas: linhasGuardadas, dinheiro: dinheiroArmazenado },
    {
      linhas: mapeado.linhas,
      dinheiro: mapeado.dinheiro,
      criadoUs: mapeado.criadoUs,
      vinculos: entradas.vinculos,
    },
    venda,
  );
  if (reconciliado.acao === null) {
    const motivo = MOTIVO_DA_REGRA[reconciliado.regra];
    if (motivo === undefined) throw new TypeError('montarEscritaPedidoAmazon: regra sem ação');
    return { tipo: 'nao-importado', motivo };
  }

  /* ------------------------- the money the pagamento states -------------------- */
  const modalidadeSemente = entradas.modalidadeFreteImportacao ?? MODALIDADE_FRETE.fob;
  const execucoes = execucoesPagamentoAmazon(order);
  const soma = somaPagamentoAmazon(execucoes);
  const recebidoPeloVendedor = recebidoPeloVendedorAmazon(order);
  const totaisDe = (r: ReconciliacaoItensAmazon): TotaisDoPedidoAmazon | null => {
    if (armazenadoRaw === null) {
      const dinheiro = r.dinheiro ?? { descontoTotal: 0, valorFrete: null };
      return {
        itens: r.itens ?? [],
        descontoTotal: dinheiro.descontoTotal,
        valorFrete: dinheiro.valorFrete,
        modalidade: modalidadeSemente,
      };
    }
    const t = totaisDaAtualizacao({
      reconciliacao: r,
      linhasGuardadas,
      dinheiroArmazenado,
      freteRaw,
      modalidadeSemente,
    });
    return t.legiveis
      ? {
          itens: t.linhasFinais,
          descontoTotal: t.descontoFinal,
          valorFrete: t.freteFinal,
          modalidade: t.modalidade,
        }
      : null;
  };
  const valorDe = (totais: TotaisDoPedidoAmazon | null): ValorPagamentoAmazon | null =>
    totais === null
      ? null
      : valorPagamentoAmazon({
          soma,
          freteDoComprador: mapeado.dinheiro.valorFrete,
          recebidoPeloVendedor,
          totais,
        });

  // Row 10's pagamento term (module header): derived against derived, on a
  // positive `valor` this importer wrote. A stored `valor` equal to the raw
  // remainder of an excess Amazon keeps is what this importer derived from the
  // SAME evidence before the excess was told apart (`pagamentoAmazon.ts`): no
  // change on Amazon's side, so no block — the pagamento write corrects it.
  const derivadoAntes =
    pagamentoNosso && valorPagamentoGuardado !== null && valorPagamentoGuardado > 0
      ? valorDe(totaisDe(reconciliado))
      : null;
  const valorDerivadoAntes = (d: ValorPagamentoAmazon, guardado: number): boolean =>
    mesmosCentavos(d.valor, guardado) ||
    (d.acrescimoRetidoPelaAmazon && mesmosCentavos(d.restante, guardado));
  const reconciliacao =
    derivadoAntes !== null &&
    valorPagamentoGuardado !== null &&
    !valorDerivadoAntes(derivadoAntes, valorPagamentoGuardado)
      ? bloquearPorValorDoPagamento(reconciliado, linhasGuardadas)
      : reconciliado;
  const acaoItens: AcaoItensAmazon = reconciliacao.acao ?? reconciliado.acao;

  /* ------------------------- the freight read (PR 7) ----------------------- */
  // FIRST, so the CANCELLED predicate's goods-out reads it (plan §3 decision 47).
  const leituraFrete = lerFreteAmazon(order, {
    relogioUs: watermarkUs,
    armazenados: freteRaw?.pacotes,
  });

  /* ------------------------- the estado's context -------------------------- */
  // The stored freight estado through the goods-out reading's residue
  // projection: the ladder's (a migrated `fulfillment` under a MERCHANT read is
  // at the carrier), and since PR 5-f the same under a read without
  // `fulfilledBy` unless the pedido is our own AFN error — the one state an AFN
  // seed is created in (`frete/estadoFreteAmazon.ts`).
  const freteGuardado = resumo?.freteEstado ?? null;
  const freteGuardadoEfetivo =
    freteGuardado === null
      ? null
      : estadoFreteParaMercadoriaForaAmazon(freteGuardado, {
          logistica: mapeado.logistica,
          afnNosso: resumo !== null && ehErroAfnAmazon(resumo),
        });
  const contexto: ContextoEstadoAmazon = {
    armazenado: resumo,
    pagamentoArmazenado: pagamentoGuardado,
    // THREE readings, ORed: the STORED freight estado; any package of THIS read
    // that says the goods are out (the stored estado lags the same read's
    // packages whenever Amazon's clock does not move on them, and the fold's
    // least-advanced target would hide a package already with the carrier
    // behind a sibling still waiting); and any STORED diary row of OUR block
    // that says so — the only record of a KEYED such package once a later read
    // cancels its pickup or no longer names it (an unkeyed one has no row: it
    // counts only on a read that carries it). A package (or row) says so by its
    // token, or — the token unknown, absent included — by its closed
    // `packageStatus.status` (PR 5-f; `frete/estadoFreteAmazon.ts`, never the
    // fold's target). Another modality's diary is its
    // own importer's, never read here; and the rows of a block the first
    // reading reads as `fulfillment` (an AFN seed: under an AFN read, or under
    // a read without fulfilledBy while the pedido holds our AFN error) are
    // Amazon's own packages — an AFN read still writes the diary — never this
    // ERP's stock, exactly as that reading reads the block.
    mercadoriaFora:
      mercadoriaFora(freteGuardadoEfetivo) ||
      leituraFrete.mercadoriaFora ||
      (freteRaw !== null &&
        freteNosso &&
        freteGuardadoEfetivo !== ESTADO_FRETE.fulfillment &&
        diarioComMercadoriaForaAmazon(freteRaw.pacotes)),
  };

  /* ------------------------------- the freight ----------------------------- */
  // Decided BEFORE the estado (PR 5-f), which reads the freight estado this
  // attempt leaves behind; the freight group reads the context, never the
  // estado. The block the group decides against: the stored `amz` one, or the
  // seed this attempt writes (a create, or a stored pedido without a block).
  // Another modality's block is never touched.
  const sementeFrete = (valorCobrado: number | null): SementeFreteAmazon => ({
    modalidade: entradas.modalidadeFreteImportacao,
    afn: mapeado.afn,
    integracaoFreteOuterRef: entradas.integracaoFreteOuterRef,
    enderecoFreteOuterReference: entradas.enderecoFreteOuterReference,
    campos: mapeado.frete,
    valorCobrado,
  });
  const blocoDoFrete: Readonly<Record<string, unknown>> | null =
    freteRaw === null ? seedFreteAmazon(sementeFrete(null)) : freteNosso ? freteRaw : null;
  const grupoFrete: GrupoFreteAmazon | null =
    blocoDoFrete === null
      ? null
      : grupoFreteAmazon({
          bloco: blocoDoFrete,
          // The pedido estado's ONE CANCELLED predicate decides, over the SAME context.
          alvo: alvoFreteAmazon({
            cancelado: venda.fase === 'cancelado',
            contexto,
            alvoDaLeitura: leituraFrete.alvo,
          }),
          dobra: leituraFrete.dobra,
          maisNovo,
          logistica: mapeado.logistica,
        });
  /** The events of a freight group that LANDS (an unreadable stored block lands nothing). */
  const eventosDoGrupoFrete = (g: GrupoFreteAmazon): EventoPedidoAmazon[] => [
    ...(g.veredito?.escrever === true && g.veredito.ressuscitado
      ? [EVENTO_PEDIDO_AMAZON.freteRessuscitado]
      : []),
    ...(g.codRastreioDivergente ? [EVENTO_PEDIDO_AMAZON.codRastreioDivergente] : []),
  ];

  /* ------------------------------- the estado ------------------------------ */
  // (PR 5-f) Our error would put goods that left back on sale once this
  // attempt lands: the goods are out (the CANCELLED predicate's own three
  // readings — the sync then holds the reservation, or keeps a removal it
  // applied), or the freight estado the pedido then holds — the one the stock
  // sync reads beside the pedido estado — is in the shared
  // `ESTADOS_FRETE_REMOVE_ESTOQUE` (packed, pickup scheduled, or later: a
  // removal the sync applies). That estado is the one this attempt's freight group
  // writes when the block takes it — the seed always does; a stored `amz`
  // block the schema refuses is never rewritten — else the stored one. Read
  // AFTER this attempt, never the stored one alone, so the next read of the
  // same order answers the same: a removal this batch starts is protected,
  // and a pickup cancelled before it happened (`LABEL_CANCELLED` ⇒
  // `despachoNegado`, the goods still on the shelf) protects nothing.
  const estadoFreteFinal: EstadoFrete | null =
    grupoFrete?.veredito?.escrever === true &&
    (freteRaw === null || freteDoPedidoSchema.safeParse(freteRaw).success)
      ? grupoFrete.veredito.estado
      : (resumo?.freteEstado ?? null);
  const remocaoDeEstoque =
    contexto.mercadoriaFora ||
    (estadoFreteFinal !== null && ESTADOS_FRETE_REMOVE_ESTOQUE.has(estadoFreteFinal));
  const estado = decidirEstado(order, contexto, venda, reconciliacao.bloqueio, remocaoDeEstoque);

  /* ------------------------------ the pagamento ---------------------------- */
  const cancelamento = venda.fase === 'cancelado' || estado.cancelamentoPorSolicitacao;
  // A block writes no pagamento — but a cancellation that moves the estado
  // still moves the status paired with it.
  const bloqueado = reconciliacao.bloqueio !== null && !cancelamento;
  const modoValor: ModoValorPagamentoAmazon =
    acaoItens === ACAO_ITENS_AMAZON.preservadosReversao
      ? 'manter'
      : acaoItens === ACAO_ITENS_AMAZON.escritas ||
          acaoItens === ACAO_ITENS_AMAZON.espelhadas ||
          !pagamentoNosso
        ? 'espelhar'
        : 'preencher';
  // The pagamento for the estado the pedido holds once this attempt lands: its
  // status is paired with that estado (`pagamentoAmazon.ts`).
  const decidirPagamento = (v: VereditoEstadoAmazon) => {
    const estadoFinal: EstadoPedido | null = v.escrever
      ? v.estado
      : armazenadoRaw === null
        ? ESTADO_PEDIDO.error
        : (resumo?.estado ?? null);
    const entradaPagamento: EntradaPagamentoAmazon | null = bloqueado
      ? null
      : {
          orderId: mapeado.numero,
          watermarkUs,
          maisNovo,
          alvo: alvoStatusPagamentoAmazon({
            cancelamento,
            aprovadoNaAmazon,
            revertido: venda.revertido,
            estadoFinal,
          }),
          cancelamento,
          modoValor,
          execucoes,
          valor: valorDe(totaisDe(reconciliacao)),
        };
    return montarEscritaPagamentoAmazon(
      pagamentoArmazenadoRaw,
      pagamentoGuardado,
      entradaPagamento,
      { nowUs: opcoes.nowUs },
    );
  };
  let veredito = estadoAmazonAplicavel(resumo, estado.alvo, { maisNovo });
  let pagamento = decidirPagamento(veredito);
  // The pair, decided TOGETHER: `pago` is never written beside a pagamento that
  // stays `estornado` (an operator's refund the Pagamentos tab's reconcile turned
  // into `aguardandoConfirmacaoDePagamento`, met by a read the pagamento ladder
  // may not resurrect from — an equal clock, or a reversal). The stored estado is
  // kept instead (motivo `terminal`: the pagamento's), so the reconcile and the
  // import never take turns relabelling it.
  if (
    veredito.escrever &&
    veredito.estado === ESTADO_PEDIDO.pago &&
    pagamento.statusFinal === STATUS_PAGAMENTO.estornado
  ) {
    veredito = { escrever: false, motivo: MOTIVO_ESTADO_AMAZON.terminal };
    pagamento = decidirPagamento(veredito);
  }

  const avisos: MotivoPedidoAmazon[] = [...estado.avisos, ...leituraFrete.motivos];
  const eventos: EventoPedidoAmazon[] = [...reconciliacao.eventos];
  if (veredito.escrever && veredito.ressuscitado) eventos.push(EVENTO_PEDIDO_AMAZON.ressuscitado);
  // The read's own freight events (PR 7), whoever owns the block.
  if (leituraFrete.dobra?.bloqueado === true) eventos.push(EVENTO_PEDIDO_AMAZON.pacoteNaoMapeado);
  if (leituraFrete.semNota) eventos.push(EVENTO_PEDIDO_AMAZON.notaFiscalNaoInformada);
  if (leituraFrete.notaNaoExigida) eventos.push(EVENTO_PEDIDO_AMAZON.notaFiscalNaoExigida);

  // `cancelado-so-no-erp` (2026-10-22): the STORED estado is terminal and the
  // cancel was the ERP's (the stored `marketplace.status` is not Amazon's
  // CANCELLED — the same discriminator the resurrection reads), Amazon's order
  // is still to ship, no LINE carries an open request (`solicitacaoAberta`, not
  // R: an execution on another line does not close a request), and this import
  // keeps it terminal.
  const continuaTerminal = !(veredito.escrever && !ESTADOS_TERMINAIS_AMAZON.has(veredito.estado));
  if (
    resumo?.estado != null &&
    ESTADOS_TERMINAIS_AMAZON.has(resumo.estado) &&
    resumo.marketplaceStatus !== FULFILLMENT_STATUS_AMAZON.cancelled &&
    venda.fase === 'apr' &&
    !venda.solicitacaoAberta &&
    continuaTerminal
  ) {
    avisos.push(MOTIVO_PEDIDO_AMAZON.canceladoSoNoErp);
  }

  eventos.push(...pagamento.eventos);
  // (PR 5-f) What the order money cannot state: an incidente for a person to
  // check the NF-e's values, whatever the D17 row (module header).
  const ressalvas = ressalvasArquivadas(aprovadoNaAmazon, mapeado.ressalvasDinheiro);
  eventos.push(...ressalvas.eventos);

  const decisao: DecisaoPedidoAmazon = {
    itens: acaoItens,
    linhaD17: reconciliacao.linhaD17,
    estadoEscrito: veredito.escrever ? veredito.estado : null,
    motivoEstado: veredito.escrever ? null : veredito.motivo,
    avisos: codigosOrdenados(avisos),
    incidentes: codigosOrdenados([
      ...estado.incidentes,
      ...reconciliacao.incidentes,
      ...pagamento.incidentes,
      ...ressalvas.incidentes,
    ]),
    eventos: codigosOrdenados(eventos),
    bloqueio: reconciliacao.bloqueio,
    itensConferem: reconciliacao.conferem,
    contagens: reconciliacao.contagens,
    statusPagamento: pagamento.statusFinal,
    pacotes: {
      pacotes: leituraFrete.dobra?.contagens.pacotes ?? 0,
      naoMapeados: leituraFrete.dobra?.contagens.naoMapeados ?? 0,
      semChave: leituraFrete.dobra?.contagens.semChave ?? 0,
      statusPacotes: leituraFrete.dobra?.statusPacotes ?? '',
    },
    ressalvasDinheiro: ressalvas.ressalvas,
  };

  /* --------------------------------- CREATE -------------------------------- */
  if (armazenadoRaw === null) {
    const alvo = estado.alvo;
    const linhas = reconciliacao.itens ?? [];
    const dinheiro = reconciliacao.dinheiro ?? { descontoTotal: 0, valorFrete: null };
    const { itens, itensIds } = agruparItens(linhas);
    // The seed, with the freight group on top (the seed is the block it decided against).
    const freteInicial: FreteDoPedido = freteDoPedidoSchema.parse({
      ...seedFreteAmazon(sementeFrete(dinheiro.valorFrete)),
      ...grupoFrete?.mudancas,
    });
    if (grupoFrete !== null) eventos.push(...eventosDoGrupoFrete(grupoFrete));
    const corpo = {
      ehSaida: true,
      estado: alvo.tipo === 'estado' ? alvo.estado : ESTADO_PEDIDO.error,
      error: alvo.tipo === 'estado' ? alvo.erro : TEXTO_ERRO_AMAZON.statusDesconhecido,
      numero: mapeado.numero,
      integracaoPedidoOuterRef: entradas.integracaoPedidoOuterRef,
      operacaoPedidoOuterRef: entradas.operacaoPedidoOuterRef,
      clientePedidoOuterRef: entradas.clientePedidoOuterRef,
      enderecoFiscalOuterRef: entradas.enderecoFiscalOuterRef,
      // "When we first saw it" is the honest fallback: a pedido without a
      // timestamp sorts to the bottom of the list for ever.
      timestamp: mapeado.criadoUs ?? opcoes.nowUs,
      itens,
      itensIds,
      freteInicial,
      descontoTotal: dinheiro.descontoTotal,
      valorCobrado: valorCobradoDerivado(linhas, dinheiro.descontoTotal, dinheiro.valorFrete),
      marketplace: marketplaceParaEscrita(mapeado.marketplace),
      lastMarketplaceUpdate: watermarkUs,
      ultimaModificacao: opcoes.nowUs,
    };
    return {
      tipo: 'criar',
      corpo,
      decisao: { ...decisao, eventos: codigosOrdenados(eventos) },
      pagamento: pagamento.escrita,
    };
  }

  /* --------------------------------- UPDATE -------------------------------- */
  const raw = armazenadoRaw;
  const patch: Record<string, unknown> = {};
  const grupos = new Set<GrupoPedidoAmazon>();

  // The ACCEPTED incoming value, never a maximum (plan §3 decision 2).
  if (armazenadoUs !== watermarkUs) {
    patch.lastMarketplaceUpdate = watermarkUs;
    grupos.add('watermark');
  }

  if (veredito.escrever) {
    patch.estado = veredito.estado;
    grupos.add('estado');
  }
  // Our `error` text: written beside our error estado, cleared only when it is
  // OURS. A foreign text is never touched.
  const alvo = estado.alvo;
  const erroGuardado = resumo?.error ?? null;
  const erroNosso = ehErroAmazon(erroGuardado);
  if (alvo.tipo === 'estado' && (veredito.escrever || veredito.motivo === 'sem-mudanca')) {
    const ehErro = alvo.estado === ESTADO_PEDIDO.error;
    const proximo = ehErro ? alvo.erro : null;
    const pode = ehErro ? veredito.escrever || erroNosso : erroNosso;
    if (pode && proximo !== erroGuardado) {
      patch.error = proximo;
      grupos.add('erro');
    }
  }

  // Compared AND written as it will be stored, so an equal redelivery of a read
  // whose status is kept stays an empty patch.
  const marketplace = marketplaceDaAtualizacao(
    resumo?.marketplaceStatus ?? null,
    mapeado.marketplace,
  );
  if (!mesmoMarketplace(raw.marketplace, marketplace)) {
    patch.marketplace = marketplaceParaEscrita(marketplace);
    grupos.add('marketplace');
  }

  const preencher: readonly (readonly [string, unknown])[] = [
    ['numero', mapeado.numero],
    ['integracaoPedidoOuterRef', entradas.integracaoPedidoOuterRef],
    ['operacaoPedidoOuterRef', entradas.operacaoPedidoOuterRef],
    ['clientePedidoOuterRef', entradas.clientePedidoOuterRef],
    // Fill-once like the rest: a stored value (an operator's pick included) is
    // never replaced, and a pedido imported before this field was written gets
    // it on its next import (`importarPedido.ts`, step 6).
    ['enderecoFiscalOuterRef', entradas.enderecoFiscalOuterRef],
    ['timestamp', mapeado.criadoUs],
  ];
  for (const [campo, valor] of preencher) {
    if (valor !== null && vazio(raw[campo])) {
      patch[campo] = valor;
      grupos.add('preencher-uma-vez');
    }
  }

  // The lines and the order money (D17), read as `totaisDaAtualizacao` explains.
  const totais = totaisDaAtualizacao({
    reconciliacao,
    linhasGuardadas,
    dinheiroArmazenado,
    freteRaw,
    modalidadeSemente,
  });
  if (
    !totais.legiveis &&
    (reconciliacao.dinheiro !== null || reconciliacao.dinheiroDasLinhasMudou)
  ) {
    eventos.push(EVENTO_PEDIDO_AMAZON.itensArmazenadosIlegiveis);
  }
  if (reconciliacao.itens !== null) {
    const agrupado = agruparItens(reconciliacao.itens);
    patch.itens = agrupado.itens;
    patch.itensIds = agrupado.itensIds;
    grupos.add('itens');
  }
  const grupo = totais.grupo;
  if (grupo !== null && !mesmosCentavos(dinheiroArmazenado.descontoTotal, grupo.descontoTotal)) {
    patch.descontoTotal = grupo.descontoTotal;
    grupos.add('dinheiro');
  }
  const freteFinal = totais.freteFinal;
  if (totais.legiveis && (reconciliacao.dinheiroDasLinhasMudou || grupo !== null)) {
    const derivado = valorCobradoDerivado(totais.linhasFinais, totais.descontoFinal, freteFinal);
    if (!mesmosCentavos(numero(raw.valorCobrado), derivado)) {
      patch.valorCobrado = derivado;
      grupos.add('dinheiro');
    }
  }

  // The freight block: seeded when absent (with the freight group on top); on
  // an `amz` block, the non-money fields, the fill-once refs, the freight money
  // of the order-money group and the freight group (PR 7).
  if (freteRaw === null) {
    patch.freteInicial = freteDoPedidoSchema.parse({
      ...seedFreteAmazon(sementeFrete(freteFinal)),
      ...grupoFrete?.mudancas,
    });
    grupos.add('frete');
    if (grupoFrete !== null) eventos.push(...eventosDoGrupoFrete(grupoFrete));
  } else if (freteNosso) {
    const mudancas: Record<string, unknown> = { ...grupoFrete?.mudancas };
    const { prazoDespacho, dataPrevisaoEntrega, ultimaModificacao } = mapeado.frete;
    // An absent deadline never erases a stored one.
    if (prazoDespacho !== null && freteRaw.prazoDespacho !== prazoDespacho) {
      mudancas.prazoDespacho = prazoDespacho;
    }
    if (dataPrevisaoEntrega !== null && freteRaw.dataPrevisaoEntrega !== dataPrevisaoEntrega) {
      mudancas.dataPrevisaoEntrega = dataPrevisaoEntrega;
    }
    if (freteRaw.ultimaModificacao !== ultimaModificacao)
      mudancas.ultimaModificacao = ultimaModificacao;
    if (
      entradas.enderecoFreteOuterReference !== null &&
      vazio(freteRaw.enderecoFreteOuterReference)
    ) {
      mudancas.enderecoFreteOuterReference = entradas.enderecoFreteOuterReference;
    }
    if (entradas.integracaoFreteOuterRef !== null && vazio(freteRaw.integracaoFreteOuterRef)) {
      mudancas.integracaoFreteOuterRef = entradas.integracaoFreteOuterRef;
    }
    if (grupo !== null && !mesmosCentavos(dinheiroArmazenado.valorFrete, grupo.valorFrete)) {
      mudancas.valorCobrado = grupo.valorFrete;
    }
    if (Object.keys(mudancas).length > 0) {
      const guardado = freteDoPedidoSchema.safeParse(freteRaw);
      if (guardado.success) {
        patch.freteInicial = { ...guardado.data, ...mudancas };
        grupos.add('frete');
        if (grupoFrete !== null) eventos.push(...eventosDoGrupoFrete(grupoFrete));
      } else {
        eventos.push(EVENTO_PEDIDO_AMAZON.freteArmazenadoIlegivel);
      }
    }
  }

  const decisaoFinal: DecisaoPedidoAmazon = { ...decisao, eventos: codigosOrdenados(eventos) };
  if (Object.keys(patch).length === 0) {
    return { tipo: 'sem-mudanca', decisao: decisaoFinal, pagamento: pagamento.escrita };
  }

  // Monotonic and never null: another writer may already have set it ahead.
  const ultimaGuardada = coerceToMicros(raw.ultimaModificacao);
  patch.ultimaModificacao =
    ultimaGuardada === null || opcoes.nowUs > ultimaGuardada ? opcoes.nowUs : ultimaGuardada;
  return {
    tipo: 'atualizar',
    patch,
    grupos: [...grupos],
    decisao: decisaoFinal,
    pagamento: pagamento.escrita,
  };
}
