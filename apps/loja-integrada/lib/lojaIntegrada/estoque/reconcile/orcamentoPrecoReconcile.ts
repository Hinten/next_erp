/**
 * The TIME budget of the daily reconcile's PRICE units (master plan step 13, PR 13-f1): the price
 * arm's rows beside the stock ones (`orcamentoReconcile.ts`), held to the same rule — a unit starts
 * only while its WORST case still ends inside the slice's 70 s, the last 30 s left to the
 * end-of-slice checkpoint and the hand-off (`cabeNoOrcamentoMsLi`, the import's one copy). Pure:
 * constants, one table and one function; the slice hands its clock in.
 *
 * | Unit | Worst case |
 * | --- | --- |
 * | `paisPreco` — one unit of the parents phase (`paisPrecoReconcile.ts`): ONE masked `getAll` of at most 300 parents, the targets of their children computed in memory | 20 s, nominal |
 * | `fimPreco` — one conta's price end (`fimPrecoReconcile.ts`): its price aviso (one read, and a write when it moves) and its `ultimoReconcilePreco` | 20 s, nominal |
 * | `fimComPreco` — one conta's WHOLE end when the run carries the price arm: the stock end unit and the price end unit, which never split across slices | the stock `fim` row + `fimPreco` = 40 s |
 *
 * A separate table, so the stock table's `satisfies` (and its pinned rows) never move. The
 * nominal rows are budgets, not measurements, as the stock ones are.
 *
 * ## The store read's units (PR 13-f2)
 *
 * The by-id price read (`faseLiPreco.ts`) has a table of its own, so the one above stays as pinned:
 *
 * | Unit | Worst case |
 * | --- | --- |
 * | `chamadaPreco` — ONE by-id call of the store read (at most `MAX_IDS_SET_PRECO_LI` ids) | the stock `chamada` row, the SAME constant: pacer 2 s + read deadline 20 s = 22 s |
 * | `baldesPreco` — the read-only snapshot buckets one batch needs before its call (at most 32 documents, in `getAll`s of at most 4) | 20 s, nominal |
 *
 * A unit that only calls checks `[chamadaPreco]` (22 s); one that must load buckets first checks
 * both (42 s), summed ({@link cabeLeituraPrecoReconcileLi}).
 *
 * ## The queue phase's units (PR 13-f3)
 *
 * The price queue phase (`filaPrecoReconcile.ts`) has a third table, so the two above stay as
 * pinned:
 *
 * | Unit | Worst case |
 * | --- | --- |
 * | `filaPrecoInicio` — the run start or one conta's start: Firestore only (the 32 buckets, the contas read again, the price slot's masked read) | 20 s, nominal |
 * | `filaPrecoLote` — one batch: ONE reservation on the price slot and at most 100 named enqueues | the stock queue batch's row, the SAME constant: 30 s |
 *
 * ({@link cabeFilaPrecoReconcileLi}).
 */
import { cabeNoOrcamentoMsLi } from '../../importacao/orcamento';
import { PIOR_CASO_UNIDADE_RECONCILE_LI_MS } from './orcamentoReconcile';

/** A price unit a reconcile slice may start (module header). */
export type UnidadePrecoReconcileLi = 'paisPreco' | 'fimPreco' | 'fimComPreco';

/** Named members of {@link UnidadePrecoReconcileLi}. */
export const UNIDADE_PRECO_RECONCILE_LI = {
  paisPreco: 'paisPreco',
  fimPreco: 'fimPreco',
  fimComPreco: 'fimComPreco',
} as const satisfies Record<string, UnidadePrecoReconcileLi>;

/** Each price unit's WORST case, in ms (the module header's table). */
export const PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS = {
  paisPreco: 20_000,
  fimPreco: 20_000,
  fimComPreco: PIOR_CASO_UNIDADE_RECONCILE_LI_MS.fim + 20_000,
} as const satisfies Record<UnidadePrecoReconcileLi, number>;

/** One slice's price budget, bound to its clock and its start. */
export interface OrcamentoPrecoReconcileLi {
  /** Whether `unidade` may start now. */
  cabe(unidade: UnidadePrecoReconcileLi): boolean;
}

/**
 * The price budget of a slice that started at `inicioMs`, on the stock budget's clock. Reads
 * `agoraMs` on every question. Throws `TypeError` for a unit with no row.
 */
export function abrirOrcamentoPrecoReconcileLi(
  agoraMs: () => number,
  inicioMs: number,
): OrcamentoPrecoReconcileLi {
  return {
    cabe: (unidade) => {
      if (!Object.hasOwn(PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS, unidade)) {
        throw new TypeError(`orcamentoPrecoReconcile: unidade sem pior caso (${String(unidade)})`);
      }
      return cabeNoOrcamentoMsLi(
        agoraMs() - inicioMs,
        PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS[unidade],
      );
    },
  };
}

/** A unit of the store read (module header, "The store read's units"). */
export type UnidadeLeituraPrecoReconcileLi = 'chamadaPreco' | 'baldesPreco';

/** Named members of {@link UnidadeLeituraPrecoReconcileLi}. */
export const UNIDADE_LEITURA_PRECO_RECONCILE_LI = {
  chamadaPreco: 'chamadaPreco',
  baldesPreco: 'baldesPreco',
} as const satisfies Record<string, UnidadeLeituraPrecoReconcileLi>;

/** Each store-read unit's WORST case, in ms (module header, "The store read's units"). */
export const PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS = {
  // The SAME row as the stock store phase's call: one paced read of the store.
  chamadaPreco: PIOR_CASO_UNIDADE_RECONCILE_LI_MS.chamada,
  baldesPreco: 20_000,
} as const satisfies Record<UnidadeLeituraPrecoReconcileLi, number>;

/**
 * Whether ALL of `unidades` — their worst cases summed — still fit the slice that started at
 * `inicioMs` (the shared rule, `cabeNoOrcamentoMsLi`). Reads `agoraMs` once. Throws `TypeError`
 * for a unit with no row.
 */
export function cabeLeituraPrecoReconcileLi(
  agoraMs: () => number,
  inicioMs: number,
  unidades: readonly UnidadeLeituraPrecoReconcileLi[],
): boolean {
  let pior = 0;
  for (const unidade of unidades) {
    if (!Object.hasOwn(PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS, unidade)) {
      throw new TypeError(`orcamentoPrecoReconcile: unidade sem pior caso (${String(unidade)})`);
    }
    pior += PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS[unidade];
  }
  return cabeNoOrcamentoMsLi(agoraMs() - inicioMs, pior);
}

/** A unit of the price queue phase (module header, "The queue phase's units"). */
export type UnidadeFilaPrecoReconcileLi = 'filaPrecoInicio' | 'filaPrecoLote';

/** Named members of {@link UnidadeFilaPrecoReconcileLi}. */
export const UNIDADE_FILA_PRECO_RECONCILE_LI = {
  filaPrecoInicio: 'filaPrecoInicio',
  filaPrecoLote: 'filaPrecoLote',
} as const satisfies Record<string, UnidadeFilaPrecoReconcileLi>;

/** Each queue unit's WORST case, in ms (module header, "The queue phase's units"). */
export const PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS = {
  filaPrecoInicio: 20_000,
  // The SAME row as the stock queue phase's batch: one reservation and at most 100 enqueues.
  filaPrecoLote: PIOR_CASO_UNIDADE_RECONCILE_LI_MS.lote,
} as const satisfies Record<UnidadeFilaPrecoReconcileLi, number>;

/**
 * Whether queue unit `unidade` still fits the slice that started at `inicioMs` (the shared rule,
 * `cabeNoOrcamentoMsLi`). Reads `agoraMs` once. Throws `TypeError` for a unit with no row.
 */
export function cabeFilaPrecoReconcileLi(
  agoraMs: () => number,
  inicioMs: number,
  unidade: UnidadeFilaPrecoReconcileLi,
): boolean {
  if (!Object.hasOwn(PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS, unidade)) {
    throw new TypeError(`orcamentoPrecoReconcile: unidade sem pior caso (${String(unidade)})`);
  }
  return cabeNoOrcamentoMsLi(agoraMs() - inicioMs, PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS[unidade]);
}
