/**
 * The daily reconcile's PRICE QUEUE phase (`fila-preco`; master plan step 13, PR 13-f3): each
 * priced conta's candidates — what the by-id store read (`faseLiPreco.ts`) left in its root — become
 * ids-only `preco` send tasks on the price queue, through the real price producer
 * (`preco/agendadorPreco.ts`) at instants reserved on the price slot (`preco/slotPrecoLi.ts`). One
 * unit at a time ({@link FilaPrecoReconcileLi.unidade}), per conta in the run's `contas` order; the
 * slice (`despachoReconcile.ts`) owns the loop, the budget's end and every write. The send run
 * re-derives everything when the task runs: no price ever rides a task. Next-free, `db` a
 * parameter, no process environment.
 *
 * ## Only a request sends
 *
 * ⚠️ A price reaches Loja Integrada ONLY through an operator's click. So this phase sends for ONE
 * conta at most: the one the run's own "Atualizar preços" request names (`precoSolicitado`, below).
 * The nightly, a depósito re-run and a `retabela` re-run carry no request: every conta of theirs is
 * compared and logged exactly as under `dry-run` — the mass gate, its `lojaIntegradaPrecoParado`
 * row and the summary line still tell the operator what differs — and under the exact `on` the
 * rows left are counted `naoSolicitada` (the summary's `bloqueio` says `nao-solicitada`), never
 * enqueued. The automatic `reconcile` sends this phase used to make were REMOVED, with the price
 * trigger and the conta trigger's tabela arm; the schema keeps the `reconcile` origin only so a task
 * queued before the change still parses.
 *
 * ## The run start, once per run (run counter `filaPrecoIniciada`)
 *
 * At the run's first conta the phase works on (one it does not skip, below), before anything of
 * that conta. Under the price valve EXACTLY `on`: ONE masked read of the price slot; a stored
 * instant in the future means a bulk drain is under way (the last night's tail, or an "Atualizar
 * preços" run's sends), so NO nightly price is enqueued this run for any conta but the run's own
 * requested one and one re-pointed since its previous end (step 4) (run counter
 * `drenagemPreco`, ONE INFO). Then the slice HANDS OFF (`passagem`): the end-of-slice checkpoint
 * stores the decision before this run reserves anything, so a retry after a lost later checkpoint
 * never reads this run's own reservation as a drain. A read that fails on the queue's LAST attempt
 * fails CLOSED (`drenagemPreco`, ONE ERROR): read as a drain, so the contas a drain lets through
 * (the requested one, a re-pointed one, step 4) still go on, each batch reserving by its own read.
 * Under any other valve (`dry-run`: an `off` valve drops the arm) nothing is read and the phase goes
 * on.
 *
 * ## The conta start, once per conta (conta counter `filaIniciada`), in EVERY valve mode
 *
 * Skipped with no line and no write: a conta not priced by this run, one whose price arm failed,
 * one whose parents phase did not conclude. Otherwise, in order:
 *
 *  1. the buckets, when the slice loaded the conta without them and it has a candidate — the
 *     `'nenhum'` → `'todos'` upgrade in place (`completarBaldesPrecoLi`, 32 reads; a conta with no
 *     candidate reads none);
 *  2. per candidate, IN TRANSIT ({@link emTransitoPrecoLi}): the entry's ERP target moved since the
 *     previous run (`a` ≠ `ap`), the previous run did not defer it (`tp`), and the previous run
 *     priced with the SAME tabelas (a re-point is no transit) — kept from when an automatic trigger
 *     queued such a send; it is deferred ONE night: `t: true` on its
 *     entry, out of the list. A new link (no `ap`) and the run's requested conta are never deferred.
 *     The set is decided BEFORE anything is marked, and the buckets its flags will mark are weighed
 *     with the conta's root in the roots' hand-off (`sem-orcamento` when they could pass the
 *     commit's price share beside what is already pending). With nothing pending the start runs;
 *     when its buckets could pass the share even then (`folgaDoTransito`), only the buckets that
 *     fit are deferred ({@link transitoQueCabePrecoLi}) and the other ids in transit are not —
 *     counted `emTransitoNaoAdiados`, kept in the list and, like a deferred one, out of the gate's
 *     numerator — so the checkpoint's bound never drops the conta's arm for its own flags (at worst
 *     one more send, whose deciding read finds the price already set);
 *  3. per candidate, HELD as non-converging (`memoriaPrecoReconcile.ts`): its key enqueued on each
 *     of the last two runs — out of the list, its memory row kept, sampled `nao-converge`. The two
 *     are disjoint: a target that moved changes the key. A conta RE-POINTED since its previous end
 *     (step 4, PR 13-f4) reads its memory as EMPTY, as an unreadable one reads, in every mode: its
 *     rows count sends enqueued at the old tabelas, which the send run drops (`tabela-mudou`), so
 *     nothing of it is held and step 6 keeps none of them — `n` counts runs at the SAME tabelas;
 *  4. every conta but the requested one: under the valve EXACTLY `on`, the DRAIN (above) FIRST —
 *     nothing of the conta (`drenagem`, `adiadosDrenagem`) and no gate: no ERROR, no sample, so its
 *     end leaves both `lojaIntegradaPrecoParado` rows untouched (its summary line still shows the
 *     gate's numbers). A conta RE-POINTED since its previous end
 *     ({@link repontadaDesdeOFimAnteriorPrecoLi}: that end exists and fixed other tabelas) is
 *     not drained (PR 13-f4; on a drain night only, its summary line says `drenagemDispensada`):
 *     its sends still queued on the slot name its OLD tabelas, which the send run drops
 *     (`tabela-mudou`), so its new ones double nothing and queue behind them — true whatever the
 *     slot says, so a run start that failed CLOSED exempts it too. A conta with NO previous end
 *     (never priced: the end runs only for a priced conta, so one given its first tabela, none →
 *     N, has none) is drained. Otherwise, in every mode, the MASS GATE
 *     ({@link divergenciaEmMassaPrecoLi}), weighing an exempt conta like any night:
 *     the rows left (the ids in transit not deferred excepted) plus the candidates the store read's
 *     byte cap dropped (`candidatosDescartados`) against the evaluated ids (`avaliados`) — more
 *     than max(50, 10 %) and NOTHING of the conta is enqueued: ONE ERROR, sampled
 *     `divergencia-em-massa`, the `lojaIntegradaPrecoParado` row at the end. Exactly 10 % passes;
 *  5. only under the valve EXACTLY `on`, for the run's REQUESTED conta ("Only a request sends";
 *     any other conta: its rows counted `naoSolicitada`, nothing else), no drain and an open
 *     gate: the conta read again uncached
 *     (`contasPrecoReconcile.ts`, once per slice): gone, inactive or re-pointed at other tabelas ⇒
 *     nothing of it is sent (ONE WARNING per conta per run), and a re-point is recorded in the run
 *     counter `tabelaMudouEmUs` (the release asks one `retabela` run from it,
 *     `despachoReconcile.ts`); then the canary, per target, by the send
 *     run's own decision (`decidirAlvo` on `<conta>:<store id>`); the rest SORTED by the
 *     candidates' one order (the most under-priced store row first);
 *  6. the MEMORY rewritten by the schema's contract (`memoriaNoInicioDaFilaPrecoLi`) from the
 *     memory as read — empty, with no kept row, for a re-pointed conta (step 3) — written only
 *     when it differs from the stored array; the list replaced by the rows to enqueue, `mantidos`
 *     emptied; ONE INFO summary line.
 *
 * So under `dry-run` the start decides and logs everything, flags the deferred rows and rewrites
 * the memory, and enqueues NOTHING: no slot read or write, no enqueue, no contas re-read.
 *
 * ## One batch (exact `on` only)
 *
 * The head of the conta's list, at most {@link LOTE_FILA_PRECO_RECONCILE_LI} rows. The valve no
 * longer exactly `on`, or the conta no longer the run's (the slice's re-read) ⇒ the rest is
 * dropped. The producer is resolved FIRST (absent ⇒ `TypeError` before any slot operation, which
 * the slice contains as a coding bug). Then ONE reservation of exactly the batch's size on the
 * price slot — the nightly's held to {@link HORIZONTE_FILA_PRECO_RECONCILE_LI_MS} ahead (12 h, the
 * stock slot's horizon; the rows past it, and every later row of the conta, deferred to the next
 * night, `adiadosHorizonte`), the requested conta's to the schedule limit only; past that limit ⇒
 * ONE ERROR `slot-preco-esgotado`, nothing enqueued. Then the tasks, 20 at a time, NAMED by the
 * RUN's own window (`janelaPrecoLi(iniciadoEmMs)`) and scheduled at exactly their instants: `origem`
 * `atualizacao` and the request's `permitirBaixar` (only the requested conta reaches a batch; any
 * other is a `TypeError`), with the tabelas the run fixed. An answered already-exists is this run's own
 * earlier enqueue (a retried slice re-meets its sends by name). What was enqueued leaves the list
 * and its memory row counts one more run on the same key; a strict-parse refusal (`ZodError`)
 * leaves it uncounted; the closed sweep-only valve ⇒ ONE WARNING, the rest dropped; the queue
 * REFUSING a send the way only a broken deploy does — the Cloud Tasks client's own class
 * (`FirebaseFunctionsError`) that the producer neither named transient nor read as
 * already-exists: a queue missing in its region, a permission, an argument, the SDK's own config
 * refusal — ⇒ ONE ERROR `fila-preco-recusada` (its class and code, never the SDK's message, which
 * quotes the answer's body), the conta's rest dropped and counted `naoEnfileirados`, the round's
 * enqueued rows kept as enqueued. A transient failure — and an Admin SDK app failure the producer
 * did not name (`FirebaseAppError`: an access token the credential failed to refresh, which the
 * SDK reports as `app/invalid-credential`, or an answer it could not parse), which a retry may
 * clear — lets the batch finish, then the slice checkpoints and rethrows it (class and code only).
 *
 * ## The run's requested conta (`precoSolicitado`)
 *
 * For THAT conta only: no transit deferral, no mass gate, no drain, no horizon. The exact `on`, the
 * canary, the conta's re-read and the non-converging holds (at the same tabelas, step 3) still
 * apply.
 *
 * ## Failures (root rule 6) — each narrowed to its class
 *
 * A failure a retry may change — Firestore's (gRPC), a transient Cloud Tasks one, an Admin SDK app
 * failure ("One batch"), the slot's contention — is the slice's `falha` (checkpoint, then the
 * error rethrown: the ORIGINAL one, or for an app failure its class and code only) before the
 * queue's LAST attempt; on it, the conta's rest is counted `naoEnfileirados` and
 * `tentativasEsgotadas` (ONE ERROR) and its rows leave the memory. A refusal of a broken deploy is
 * the conta's, contained inside its batch ("One batch"), on every attempt: it never reaches the
 * slice, so it never releases the lease nor skips a stock end. Anything else is rethrown: the
 * slice's price failure rule contains a coding bug (`armaFalhou`). A root's missing region
 * (`MissingRegionError`) is rethrown too: the slice's own hand-off resolves the same region and
 * would fail the same way, so containing it here would save nothing.
 *
 * ## Residuals
 *
 * A send already enqueued re-meets its name on a retry, but a lost checkpoint re-reserves instants
 * for what the stored list still holds: latency on the price slot, never load (the stock queue
 * phase's residual). A run abandoned mid-queue leaves the old memory rows of the candidates it had
 * not reached; a drain or `dry-run` night restarts its candidates' counts — and so does a same-day
 * RE-RUN that meets the nightly's own sends still ahead on the price slot (it drains, so it drops
 * the rows of the candidates the nightly just sent: `memoriaPrecoReconcile.ts`, "Residuals"); a
 * re-pointed conta is exempt from that drain (step 4). A re-point restarts the conta's counts
 * (step 3), so a store that keeps refusing a price is held LATER after a re-point (at most two
 * more sends), never earlier. An exempting run that ends without the conta's price end leaves the previous end at the
 * OLD tabelas, so the next same-day re-run is exempt again and can repeat that conta's new-tabela
 * sends still queued (same targets: load only; its memory reads as empty again, so the repeat
 * counts nothing — never a wrong price, never an early hold). A candidate the store read's byte cap
 * dropped keeps no memory row (the schema's contract, literally), so its count restarts.
 *
 * Every line carries ids and counts only. ⚠️ Never name the Admin SDK's multi-document
 * read-and-write call here — not even in a comment (`estrutura.test.ts`).
 */
import { FirebaseAppError } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import { FirebaseFunctionsError } from 'firebase-admin/functions';
import { ZodError } from 'zod';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  type CandidatoPrecoLi,
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  MOTIVO_AMOSTRA_PRECO_LI,
  MOTIVO_PRECO_PARADO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  type PrecoSolicitadoTarefaReconcileLi,
  type TabelasPrecoLi,
  type UltimoReconcilePrecoLi,
  mesmoAlvoSnapshotLi,
} from '@delfrance/schemas';

import { agoraUsDe } from '../../avisos/avisos';
import { MODO_LI, type ValvulaLi, decidirAlvo } from '../../core/valvulas';
import {
  type AgendadorPrecoLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
  type TarefaPrecoSemJanelaLi,
  enfileirarTarefaPrecoLi,
  janelaPrecoLi,
} from '../../preco/agendadorPreco';
import { lerSlotPrecoLi, reservarSlotPrecoLi } from '../../preco/slotPrecoLi';
import { CONCORRENCIA_ENFILEIRAMENTO_LOTE_ESTOQUE_LI } from '../agendadorEstoque';
import { LiSlotEstoqueEmConflitoError } from '../slotEstoqueLi';
import {
  CONTADOR_DRENAGEM_PRECO_LI,
  CONTADOR_FILA_PRECO_INICIADA_LI,
  CONTADOR_TABELA_MUDOU_LI,
} from './armasReconcile';
import { CONTADOR_LEITURA_PRECO_LI, ordemCandidatoPrecoLi } from './candidatosPrecoReconcile';
import {
  type ContaPrecoRevistaLi,
  type IndisponibilidadePrecoLi,
  indisponibilidadePrecoLi,
  mesmasTabelasPrecoLi,
  reverContasPrecoLi,
  tabelaQuePedeRevisaoLi,
} from './contasPrecoReconcile';
import {
  type EstadoContaPrecoLi,
  type TransitoDoBaldePrecoLi,
  completarBaldesPrecoLi,
} from './estadoPrecoReconcile';
import { HORIZONTE_SUBANUNCIO_RECONCILE_LI_MS, LOTE_FILA_RECONCILE_LI } from './filaReconcile';
import {
  memoriaAposLotePrecoLi,
  memoriaNoInicioDaFilaPrecoLi,
  naoConvergePrecoLi,
} from './memoriaPrecoReconcile';
import {
  UNIDADE_FILA_PRECO_RECONCILE_LI,
  type UnidadeFilaPrecoReconcileLi,
} from './orcamentoPrecoReconcile';
import { CONTADOR_ARMA_FALHOU_LI } from './paginaErpReconcile';
import { CONTADOR_PAIS_CONCLUIDO_LI } from './paisPrecoReconcile';

const TAG = '[loja-integrada/preco] reconcile';

/** The mass gate's floor (module header, "The conta start", step 4). */
export const MINIMO_PORTAO_PRECO_LI = 50;

/** The mass gate's share of the evaluated ids, in percent (module header). */
export const PERCENTUAL_PORTAO_PRECO_LI = 10;

/** The most sends one batch reserves and enqueues: the stock queue phase's, the SAME constant. */
export const LOTE_FILA_PRECO_RECONCILE_LI = LOTE_FILA_RECONCILE_LI;

/** How far ahead a NIGHTLY price send may be scheduled: the stock queue phase's, the SAME 12 h. */
export const HORIZONTE_FILA_PRECO_RECONCILE_LI_MS = HORIZONTE_SUBANUNCIO_RECONCILE_LI_MS;

/** Every counter the queue phase keeps in the conta's ROOT (`execucaoPreco.contadores`). */
export const CONTADOR_FILA_PRECO_LI = {
  /** The conta's start ran (module header). */
  filaIniciada: 'filaIniciada',
  emTransito: 'emTransito',
  /** The ids in transit a lone start could not defer: its buckets passed the share (step 2). */
  emTransitoNaoAdiados: 'emTransitoNaoAdiados',
  naoConverge: 'naoConverge',
  /** The mass gate tripped (0 or 1). */
  bloqueadoDivergencia: 'bloqueadoDivergencia',
  /** The rows the gate weighed, when it tripped. */
  candidatosNoPortao: 'candidatosNoPortao',
  /** A drain skipped the conta (0 or 1). */
  drenagem: 'drenagem',
  adiadosDrenagem: 'adiadosDrenagem',
  /** The once-per-run guard of the re-read's WARNING. */
  contaIndisponivel: 'contaIndisponivel',
  candidatosBloqueados: 'candidatosBloqueados',
  foraDoCanario: 'foraDoCanario',
  /**
   * The rows left of a conta no "Atualizar preços" request names, under the exact `on`: NOTHING of
   * such a conta is sent (module header, "Only a request sends").
   */
  naoSolicitada: 'naoSolicitada',
  enfileirados: 'enfileirados',
  recusadosFila: 'recusadosFila',
  naoEnfileirados: 'naoEnfileirados',
  slotEsgotado: 'slotEsgotado',
  adiadosHorizonte: 'adiadosHorizonte',
  reservasSlot: 'reservasSlot',
} as const;

/** Every `motivo` the queue phase's own lines carry (the divergence's is the aviso's). */
export const MOTIVO_FILA_PRECO_LI = {
  drenagemEmCurso: 'drenagem-em-curso',
  slotPrecoEsgotado: 'slot-preco-esgotado',
  tentativasEsgotadas: 'tentativas-esgotadas',
  valvula: 'valvula',
  /** The queue refused a send the way only a broken deploy does (module header, "One batch"). */
  filaPrecoRecusada: 'fila-preco-recusada',
  /** A conta no "Atualizar preços" request names: compared, never sent (module header). */
  naoSolicitada: 'nao-solicitada',
} as const;

/**
 * The in-transit ids a queue START defers when the buckets their flags mark could pass the commit's
 * price share even with nothing else pending (module header, step 2): each bucket's ids, in bucket
 * order, when its flags still fit `folga` beside the buckets already taken — a bucket that does not
 * fit is skipped, a later smaller one may still be taken — and a bucket whose flags add nothing,
 * always. Pure. Equal (⇒ taken): a bucket that fills `folga` to the byte. Distinct (⇒ skipped):
 * one byte more.
 */
export function transitoQueCabePrecoLi(
  grupos: readonly TransitoDoBaldePrecoLi[],
  folga: number,
): string[] {
  const ids: string[] = [];
  let soma = 0;
  for (const g of grupos) {
    if (g.bytes > 0 && soma + g.bytes > folga) continue;
    soma += g.bytes;
    ids.push(...g.ids);
  }
  return ids;
}

const C = CONTADOR_FILA_PRECO_LI;
const L = CONTADOR_LEITURA_PRECO_LI;

/**
 * The mass gate (module header, step 4): `restantes > 50` AND `restantes × 100 > 10 × avaliados`.
 * Pure. Equal (⇒ passes): 50 rows at any count; 100 rows of 1 000 evaluated (exactly 10 %).
 * Distinct (⇒ trips): 101 of 1 000; 51 of 400 (the floor rules).
 */
export function divergenciaEmMassaPrecoLi(c: {
  readonly restantes: number;
  readonly avaliados: number;
}): boolean {
  return (
    c.restantes > MINIMO_PORTAO_PRECO_LI &&
    c.restantes * 100 > PERCENTUAL_PORTAO_PRECO_LI * c.avaliados
  );
}

/** The gate's bound as its lines show it: max(50, ⌊avaliados × 10 / 100⌋). Pure. */
export function limitePortaoPrecoLi(avaliados: number): number {
  return Math.max(
    MINIMO_PORTAO_PRECO_LI,
    Math.floor((avaliados * PERCENTUAL_PORTAO_PRECO_LI) / 100),
  );
}

/**
 * Whether candidate `candidato` is deferred IN TRANSIT (module header, step 2). Pure. Its entry
 * must be the candidate's own `v` entry, with a target `a` and a carried previous target `ap` that
 * differ, not deferred by the previous run (`tp`), and the previous run must have priced with the
 * run's tabelas. Never for the run's requested conta (`solicitado`).
 */
export function emTransitoPrecoLi(a: {
  readonly entrada: EntradaSnapshotPrecoLi | undefined;
  readonly candidato: CandidatoPrecoLi;
  readonly tabelasDoRun: TabelasPrecoLi;
  readonly tabelasAnteriores: TabelasPrecoLi | null;
  readonly solicitado: boolean;
}): boolean {
  const { entrada } = a;
  if (a.solicitado || a.tabelasAnteriores === null) return false;
  if (!mesmasTabelasPrecoLi(a.tabelasAnteriores, a.tabelasDoRun)) return false;
  if (entrada?.f !== FLAG_ENTRADA_PRECO_LI.valido || entrada.p !== a.candidato.p) return false;
  if (entrada.a == null || entrada.ap == null || entrada.tp === true) return false;
  return !mesmoAlvoSnapshotLi(entrada.a, entrada.ap);
}

/**
 * Whether the conta was re-pointed since its previous end (module header, step 4, the drain
 * exemption). Pure. `fimAnterior` as `fimAnteriorPreco()` gives it (`null`: none, off its schema,
 * or this run's). Both pairs are stored FOLDED (the take folds once; the end stores the run's
 * pair), so the comparison is folded-to-folded — the transit rule's own ({@link emTransitoPrecoLi}).
 * Equal (⇒ false): the same pair; no previous end (a conta never priced: the end runs only for a
 * priced conta). Distinct (⇒ true): another normal tabela; a promo removed (`{ N, P }` then
 * `{ N, null }`) or added; another promo; a stored `tabelas: null`, which the schema tolerates and
 * no writer stores today (kept as tolerance, never a live case).
 */
export function repontadaDesdeOFimAnteriorPrecoLi(
  fimAnterior: UltimoReconcilePrecoLi | null,
  tabelasDoRun: TabelasPrecoLi,
): boolean {
  if (fimAnterior === null) return false;
  return fimAnterior.tabelas === null || !mesmasTabelasPrecoLi(fimAnterior.tabelas, tabelasDoRun);
}

/** What the queue phase needs of the slice's deps. */
export interface DepsFilaPrecoReconcileLi {
  readonly agoraMs: () => number;
  /** The Cloud Tasks attempt, 0-based (the last-attempt rule). */
  readonly tentativa: number;
  readonly logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
    error(msg: string, meta?: Record<string, unknown>): void;
  };
  /** The PRICE queue's producer root, built only when a send is due; absent ⇒ `TypeError` then. */
  readonly agendadorPreco?: () => AgendadorPrecoLi;
}

/** What one slice hands its price queue phase. */
export interface ArgsFilaPrecoReconcileLi {
  readonly db: Firestore;
  readonly deps: DepsFilaPrecoReconcileLi;
  readonly execucaoId: string;
  /** MS. When the run began: its window names every send. */
  readonly runIniciadoEmMs: number;
  /** The run's contas, in order. */
  readonly contas: readonly string[];
  /** The PRICE valve, as the slice read it. */
  readonly valvula: ValvulaLi;
  /** The run's own "Atualizar preços" request (`precoSolicitadoDoRunLi`), or `null`. */
  readonly pedido: PrecoSolicitadoTarefaReconcileLi | null;
  /** The conta's price state, the slice's shared load; `null` = not priced by this run. */
  readonly estadoDe: (idx: number) => Promise<EstadoContaPrecoLi | null>;
  /**
   * Whether a queue unit writing `contaId`'s root — and, for a start, `baldesDaUnidade` bytes of
   * the buckets its in-transit flags will mark — still fits the commit's price share.
   */
  readonly raizCabeNoLote: (contaId: string, baldesDaUnidade?: number) => boolean;
  /**
   * The bucket bytes a queue START's in-transit flags may add to the commit with no progress rule:
   * the share less what is pending and `contaId`'s root at its worst case (module header, step 2;
   * `folgaDoTransitoNoLotePrecoLi`). Absent ⇒ unbounded: every id in transit is deferred.
   */
  readonly folgaDoTransito?: (contaId: string) => number;
  /** Whether a queue unit still fits the slice's time budget (from the SLICE's start). */
  readonly cabe: (unidade: UnidadeFilaPrecoReconcileLi) => boolean;
  /** Adds to a RUN counter (the run document). */
  readonly contarRun: (nome: string, n?: number) => void;
  /** A RUN counter's current value. */
  readonly contadorRun: (nome: string) => number;
  /** Sets a RUN counter to `max(stored, n)`. */
  readonly registrarMaximoRun: (nome: string, n: number) => void;
}

/** What one {@link FilaPrecoReconcileLi.unidade} call decided. */
export type PassoFilaPrecoLi =
  /** One unit ran on the conta: ask again. */
  | { readonly tipo: 'unidade' }
  /** Nothing more of this conta in the run: the next. */
  | { readonly tipo: 'conta-encerrada' }
  /** The next unit does not fit the slice — its time, or the commit's price share: the slice ends. */
  | { readonly tipo: 'sem-orcamento' }
  /** The run start stored its drain decision: the slice ends (module header). */
  | { readonly tipo: 'passagem' }
  /** A failure a retry may change: the slice writes what it completed, then rethrows `erro`. */
  | { readonly tipo: 'falha'; readonly erro: unknown };

/** One conta of the run, as the queue phase reaches it. */
export interface ContaDaFilaPrecoLi {
  readonly idx: number;
  readonly contaId: string;
}

/** Whether a retry can change this failure (module header, "Failures"). */
function retentavelNaFilaPrecoLi(err: unknown): boolean {
  return (
    isGrpcStatusError(err) ||
    err instanceof LiTarefasTransitoriasError ||
    err instanceof LiSlotEstoqueEmConflitoError
  );
}

/** A send the queue refused the way only a broken deploy does: its SDK class and code. */
interface RecusaDaFilaPrecoLi {
  readonly classe: 'FirebaseFunctionsError';
  readonly codigo: string;
}

/**
 * The queue's refusal of a broken deploy (module header, "One batch"), or `null`: the Cloud Tasks
 * client's own class, which reaches this phase only untouched by the producer — every transient
 * code it names `LiTarefasTransitoriasError`, an answered already-exists it reads as success. Its
 * class and code only: the SDK's message quotes the answer's body. Never a `FirebaseAppError`: the
 * SDK reports a failed token refresh as one, which a retry may clear (`lote`).
 */
function recusaDaFilaPrecoLi(err: unknown): RecusaDaFilaPrecoLi | null {
  if (err instanceof FirebaseFunctionsError) {
    return { classe: 'FirebaseFunctionsError', codigo: err.code };
  }
  return null;
}

/** The price queue phase of ONE slice (module header). */
export class FilaPrecoReconcileLi {
  private readonly args: ArgsFilaPrecoReconcileLi;
  /** The contas as read again in THIS slice, once (exact `on` only). */
  private revistas: Map<string, ContaPrecoRevistaLi> | null = null;
  private agendador: AgendadorPrecoLi | null = null;
  /** MS. The last instant reserved for a send in this slice: for the request's progress only. */
  private ultimoInicioMs: number | null = null;

  constructor(args: ArgsFilaPrecoReconcileLi) {
    this.args = args;
  }

  /** MS. When the last send this slice queued is due; `null` when it queued none. */
  get ultimoEnvioPrevistoMs(): number | null {
    return this.ultimoInicioMs;
  }

  private ids(conta: ContaDaFilaPrecoLi): Record<string, unknown> {
    return { execucaoId: this.args.execucaoId, contaId: conta.contaId };
  }

  private get ligada(): boolean {
    return this.args.valvula.modo === MODO_LI.on;
  }

  private solicitado(conta: ContaDaFilaPrecoLi): boolean {
    return this.args.pedido?.contaId === conta.contaId;
  }

  /**
   * Whether ANY price of `conta` may be sent by this run: the valve exactly `on` AND the run's own
   * "Atualizar preços" request names the conta (module header, "Only a request sends"). The
   * nightly, a depósito re-run and a `retabela` re-run send nothing for any other conta.
   */
  private enviaPara(conta: ContaDaFilaPrecoLi): boolean {
    return this.ligada && this.solicitado(conta);
  }

  /** ONE unit of the queue phase (module header). */
  async unidade(conta: ContaDaFilaPrecoLi): Promise<PassoFilaPrecoLi> {
    let estado: EstadoContaPrecoLi | null = null;
    try {
      estado = await this.args.estadoDe(conta.idx);
      if (
        estado === null ||
        estado.contador(CONTADOR_ARMA_FALHOU_LI) > 0 ||
        estado.contador(CONTADOR_PAIS_CONCLUIDO_LI) === 0
      ) {
        return { tipo: 'conta-encerrada' };
      }
      const iniciada = estado.contador(C.filaIniciada) > 0;
      if (iniciada && estado.candidatosPreco().length === 0) return { tipo: 'conta-encerrada' };
      // The run start, at the run's first conta the phase works on (module header).
      if (this.args.contadorRun(CONTADOR_FILA_PRECO_INICIADA_LI) === 0) {
        if (!this.args.cabe(UNIDADE_FILA_PRECO_RECONCILE_LI.filaPrecoInicio)) {
          return { tipo: 'sem-orcamento' };
        }
        const passo = await this.iniciarRun();
        if (passo !== null) return passo;
      }
      // The commit's price share: a start or a batch may rewrite the memory (module header).
      if (!this.args.raizCabeNoLote(conta.contaId)) return { tipo: 'sem-orcamento' };
      if (!iniciada) {
        if (!this.args.cabe(UNIDADE_FILA_PRECO_RECONCILE_LI.filaPrecoInicio)) {
          return { tipo: 'sem-orcamento' };
        }
        // 1-2. The buckets, then the transit set decided with nothing marked: the buckets its
        // flags will mark are weighed with the root before the start runs (module header).
        const lista = estado.candidatosPreco();
        if (lista.length > 0) {
          await completarBaldesPrecoLi(this.args.db, estado, this.args.execucaoId);
        }
        const emTransito = this.emTransito(conta, estado, lista);
        const grupos = estado.transitoPorBaldePreco(emTransito);
        const baldes = grupos.reduce((soma, g) => soma + g.bytes, 0);
        if (baldes > 0 && !this.args.raizCabeNoLote(conta.contaId, baldes)) {
          return { tipo: 'sem-orcamento' };
        }
        // Nothing else pending, and still past the share: only the buckets that fit (step 2).
        const folga =
          baldes > 0
            ? (this.args.folgaDoTransito?.(conta.contaId) ?? Number.POSITIVE_INFINITY)
            : Number.POSITIVE_INFINITY;
        const adiados = baldes > folga ? transitoQueCabePrecoLi(grupos, folga) : emTransito;
        return await this.iniciarConta(conta, estado, {
          adiados: new Set(adiados),
          emTransito: new Set(emTransito),
        });
      }
      if (!this.args.cabe(UNIDADE_FILA_PRECO_RECONCILE_LI.filaPrecoLote)) {
        return { tipo: 'sem-orcamento' };
      }
      return await this.lote(conta, estado);
    } catch (err) {
      if (!retentavelNaFilaPrecoLi(err)) throw err;
      if (this.args.deps.tentativa < TASK_MAX_ATTEMPTS - 1) return { tipo: 'falha', erro: err };
      return this.esgotadas(conta, estado);
    }
  }

  /* ------------------------------ the run start ----------------------------- */

  /**
   * The run start (module header): `null` to go on with the conta (a valve not `on`), else the
   * hand-off — or the failure of the slot's read.
   */
  private async iniciarRun(): Promise<PassoFilaPrecoLi | null> {
    const { deps, execucaoId } = this.args;
    if (!this.ligada) {
      this.args.contarRun(CONTADOR_FILA_PRECO_INICIADA_LI);
      return null;
    }
    let armazenado: number | null;
    try {
      armazenado = await lerSlotPrecoLi(this.args.db);
    } catch (err) {
      if (!retentavelNaFilaPrecoLi(err)) throw err;
      if (deps.tentativa < TASK_MAX_ATTEMPTS - 1) return { tipo: 'falha', erro: err };
      // The last attempt: fail CLOSED — read as a drain: only the requested conta and a re-pointed
      // one (step 4) still enqueue, each batch by its own slot read.
      this.args.contarRun(CONTADOR_DRENAGEM_PRECO_LI);
      this.args.contarRun(CONTADOR_FILA_PRECO_INICIADA_LI);
      deps.logger.error(
        `${TAG} tentativas esgotadas ao ler o slot de preço — só a conta pedida e as repontadas enfileiram preço`,
        { execucaoId, motivo: MOTIVO_FILA_PRECO_LI.tentativasEsgotadas },
      );
      return { tipo: 'passagem' };
    }
    const agora = deps.agoraMs();
    if (armazenado !== null && armazenado > agora) {
      this.args.contarRun(CONTADOR_DRENAGEM_PRECO_LI);
      deps.logger.info(
        `${TAG} drenagem em curso — só a conta pedida e as repontadas enfileiram preço`,
        {
          execucaoId,
          motivo: MOTIVO_FILA_PRECO_LI.drenagemEmCurso,
          horizonteMs: armazenado - agora,
        },
      );
    }
    this.args.contarRun(CONTADOR_FILA_PRECO_INICIADA_LI);
    return { tipo: 'passagem' };
  }

  /* ----------------------------- the conta start ---------------------------- */

  /**
   * The conta re-read in THIS slice (module header, step 5), once per slice: `null` when it is
   * still the conta the run priced; else why not — ONE WARNING per conta per run, and a re-point
   * recorded in the run counter.
   */
  private async indisponivel(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi,
  ): Promise<IndisponibilidadePrecoLi | null> {
    this.revistas ??= await reverContasPrecoLi(this.args.db, this.args.contas);
    const revista = this.revistas.get(conta.contaId);
    const motivo = indisponibilidadePrecoLi(revista, estado.conta.tabelas);
    if (motivo === null) return null;
    this.args.registrarMaximoRun(
      CONTADOR_TABELA_MUDOU_LI,
      tabelaQuePedeRevisaoLi(
        revista,
        estado.conta.tabelas,
        agoraUsDe({ nowMs: this.args.runIniciadoEmMs }),
      ),
    );
    if (estado.contador(C.contaIndisponivel) === 0) {
      estado.contar(C.contaIndisponivel);
      this.args.deps.logger.warn(`${TAG} conta mudou durante a execução — nada dela é enviado`, {
        ...this.ids(conta),
        motivo,
      });
    }
    return motivo;
  }

  /**
   * The ids of `lista` the conta's start defers IN TRANSIT (module header, step 2), nothing marked:
   * the buckets must be loaded for any candidate.
   */
  private emTransito(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi,
    lista: readonly CandidatoPrecoLi[],
  ): string[] {
    const solicitado = this.solicitado(conta);
    const tabelasAnteriores = estado.fimAnteriorPreco()?.tabelas ?? null;
    return lista
      .filter((c) =>
        emTransitoPrecoLi({
          entrada: estado.entrada(c.i),
          candidato: c,
          tabelasDoRun: estado.conta.tabelas,
          tabelasAnteriores,
          solicitado,
        }),
      )
      .map((c) => c.i);
  }

  /**
   * The conta's start (module header, "The conta start"), its buckets loaded and its in-transit
   * ids decided by {@link unidade}: `emTransito` every one, `adiados` the ones it defers.
   */
  private async iniciarConta(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi,
    transito: { readonly adiados: ReadonlySet<string>; readonly emTransito: ReadonlySet<string> },
  ): Promise<PassoFilaPrecoLi> {
    const { deps, execucaoId, valvula } = this.args;
    const lista = estado.candidatosPreco();
    const lida = estado.memoriaPreco();
    const memoria: ReadonlyMap<string, EnviadoPrecoLi> = lida === 'ilegivel' ? new Map() : lida;
    const solicitado = this.solicitado(conta);
    // Re-pointed since its previous end (step 4): the memory reads as EMPTY (step 3) — its rows
    // count sends enqueued at the old tabelas, which the send run drops (`tabela-mudou`).
    const repontada = repontadaDesdeOFimAnteriorPrecoLi(
      estado.fimAnteriorPreco(),
      estado.conta.tabelas,
    );
    const contada: ReadonlyMap<string, EnviadoPrecoLi> = repontada ? new Map() : memoria;

    // 2-3. In transit (flagged now), then held as non-converging.
    const ficam: CandidatoPrecoLi[] = [];
    const retidos: CandidatoPrecoLi[] = [];
    let emTransito = 0;
    let naoAdiados = 0;
    for (const c of lista) {
      if (transito.adiados.has(c.i)) {
        estado.marcarEmTransitoPreco(c.i);
        emTransito += 1;
        continue;
      }
      if (naoConvergePrecoLi(contada.get(c.i), c.h)) {
        retidos.push(c);
        continue;
      }
      if (transito.emTransito.has(c.i)) naoAdiados += 1;
      ficam.push(c);
    }

    // 4. Every conta but the requested one: under exact `on` the drain FIRST (no gate, so no
    // ERROR and no Parado row moves), else the mass gate, in every mode. The drain exemption
    // (PR 13-f4): a conta re-pointed since its previous end has no send of its own queued under
    // the run's tabelas that this run could repeat when that end is the last run that enqueued
    // for it: the send run drops the old tabelas' tail (`tabela-mudou`). Not drained; the gate
    // still applies.
    const emDrenagem = this.args.contadorRun(CONTADOR_DRENAGEM_PRECO_LI) > 0;
    const drenada = this.ligada && !solicitado && !repontada && emDrenagem;
    const dispensada = this.ligada && !solicitado && repontada && emDrenagem;
    const avaliados = estado.contador(L.avaliados);
    const descartados = estado.contador(L.candidatosDescartados);
    // The ids in transit it could not defer stay out of the numerator, as the deferred ones do.
    const pesados = ficam.filter((c) => !transito.emTransito.has(c.i));
    const noPortao = pesados.length + descartados;
    const limite = limitePortaoPrecoLi(avaliados);
    const bloqueado =
      !drenada && !solicitado && divergenciaEmMassaPrecoLi({ restantes: noPortao, avaliados });
    let bloqueio: string | null = null;
    if (drenada) {
      bloqueio = MOTIVO_FILA_PRECO_LI.drenagemEmCurso;
      estado.contar(C.drenagem);
      estado.contar(C.adiadosDrenagem, ficam.length);
    } else if (bloqueado) {
      bloqueio = MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa;
      estado.contar(C.bloqueadoDivergencia);
      estado.contar(C.candidatosNoPortao, noPortao);
      estado.amostrar(
        MOTIVO_AMOSTRA_PRECO_LI.divergenciaEmMassa,
        pesados.map((c) => c.p),
      );
      deps.logger.error(`${TAG} divergência em massa — nada desta conta é enfileirado`, {
        ...this.ids(conta),
        motivo: MOTIVO_PRECO_PARADO_LI.divergenciaEmMassa,
        candidatos: noPortao,
        avaliados,
        limite,
      });
    }

    // 5. Exact `on`, the run's requested conta, no drain and an open gate: the conta re-read, the
    // canary, the order. Every other conta is compared and never sent ("Only a request sends").
    let enfileiraveis: CandidatoPrecoLi[] = [];
    let foraDoCanario = 0;
    if (this.ligada && !solicitado && !drenada && !bloqueado) {
      bloqueio = MOTIVO_FILA_PRECO_LI.naoSolicitada;
      estado.contar(C.naoSolicitada, ficam.length);
    }
    if (this.enviaPara(conta) && !drenada && !bloqueado) {
      const motivo = await this.indisponivel(conta, estado);
      if (motivo !== null) {
        bloqueio = motivo;
        estado.contar(C.candidatosBloqueados, ficam.length);
      } else {
        for (const c of ficam) {
          const alvo = decidirAlvo(valvula, { contaId: conta.contaId, recurso: Number(c.i) });
          if (alvo.modo === MODO_LI.on) enfileiraveis.push(c);
          else foraDoCanario += 1;
        }
        estado.contar(C.foraDoCanario, foraDoCanario);
        enfileiraveis = enfileiraveis.sort(ordemCandidatoPrecoLi);
      }
    }

    // 6. The memory (the schema's contract), the list, the counters, the summary line.
    const cursor = estado.cursorPreco();
    const memoriaDepois = memoriaNoInicioDaFilaPrecoLi({
      memoria: contada,
      mantidos: repontada ? [] : estado.mantidosPreco(),
      retidos: retidos.map((c) => c.i),
      pendentes: enfileiraveis.map((c) => c.i),
      cursor: cursor !== null && cursor.execucaoId === execucaoId ? cursor : null,
      leituraCompleta: estado.contador(L.leituraCompleta) > 0,
    });
    estado.definirMemoriaPreco(memoriaDepois);
    estado.definirListasPreco({ candidatos: enfileiraveis, mantidos: [] });
    estado.contar(C.filaIniciada);
    estado.contar(C.emTransito, emTransito);
    estado.contar(C.emTransitoNaoAdiados, naoAdiados);
    estado.contar(C.naoConverge, retidos.length);
    estado.amostrar(
      MOTIVO_AMOSTRA_PRECO_LI.naoConverge,
      retidos.map((c) => c.p),
    );
    deps.logger.info(`${TAG} fila de preço da conta`, {
      ...this.ids(conta),
      modo: valvula.modo,
      candidatos: lista.length,
      emTransito,
      emTransitoNaoAdiados: naoAdiados,
      naoConverge: retidos.length,
      restantes: ficam.length,
      descartados,
      avaliados,
      limite,
      bloqueio,
      foraDoCanario,
      enfileiraveis: enfileiraveis.length,
      memoriaAntes: memoria.size,
      memoriaDepois: memoriaDepois.length,
      ...(dispensada ? { drenagemDispensada: true } : {}),
    });
    return enfileiraveis.length === 0 ? { tipo: 'conta-encerrada' } : { tipo: 'unidade' };
  }

  /* -------------------------------- one batch ------------------------------- */

  /** The producer, resolved once per slice; absent ⇒ `TypeError` (module header, "One batch"). */
  private produtor(): AgendadorPrecoLi {
    if (this.agendador !== null) return this.agendador;
    const raiz = this.args.deps.agendadorPreco;
    if (raiz === undefined) throw new TypeError('reconcile: produtor de preço ausente');
    this.agendador = raiz();
    return this.agendador;
  }

  /** The conta's rest leaves the list and the memory, counted `nome` (nothing enqueued). */
  private largar(
    estado: EstadoContaPrecoLi,
    resto: readonly CandidatoPrecoLi[],
    nome: string,
  ): void {
    estado.contar(nome, resto.length);
    if (estado.contador(C.filaIniciada) > 0) {
      const memoria = estado.memoriaPreco();
      if (memoria !== 'ilegivel') {
        estado.definirMemoriaPreco(
          memoriaAposLotePrecoLi(memoria, { enfileirados: [], sairam: resto.map((c) => c.i) }),
        );
      }
    }
    estado.definirListasPreco({ candidatos: [], mantidos: [] });
  }

  /** The task of one candidate: ids only (module header, "One batch"). */
  private tarefaDe(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi,
    c: CandidatoPrecoLi,
  ): TarefaPrecoSemJanelaLi {
    const pedido = this.solicitado(conta) ? this.args.pedido : null;
    // Only the requested conta ever reaches a batch ({@link enviaPara}): a send without its request
    // is a coding bug, contained by the slice like any (`armaFalhou`).
    if (pedido === null) throw new TypeError('reconcile: envio de preço sem pedido de atualização');
    return {
      contaId: conta.contaId,
      produtoId: c.p,
      origem: ORIGEM_TAREFA_PRECO_LI.atualizacao,
      geracao: 0,
      baixar: pedido.permitirBaixar,
      tabelaNormalId: estado.conta.tabelas.normal,
      tabelaPromocionalId: estado.conta.tabelas.promocional,
    };
  }

  /** ONE batch (module header, "One batch"). */
  private async lote(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi,
  ): Promise<PassoFilaPrecoLi> {
    const { db, deps } = this.args;
    const lista = estado.candidatosPreco();
    // 1. The valve changed since the start: the rest is not enqueued.
    if (!this.ligada) {
      this.largar(estado, lista, C.naoEnfileirados);
      deps.logger.info(
        `${TAG} válvula de preço mudou — o resto da fila da conta não é enfileirado`,
        {
          ...this.ids(conta),
          motivo: MOTIVO_FILA_PRECO_LI.valvula,
          naoEnfileirados: lista.length,
        },
      );
      return { tipo: 'conta-encerrada' };
    }
    // 2. The conta, read again in this slice.
    if ((await this.indisponivel(conta, estado)) !== null) {
      this.largar(estado, lista, C.candidatosBloqueados);
      return { tipo: 'conta-encerrada' };
    }
    // 3. The producer FIRST: an absent one never reserves a slot.
    const agendador = this.produtor();
    const lote = lista.slice(0, LOTE_FILA_PRECO_RECONCILE_LI);
    const solicitado = this.solicitado(conta);
    const tarefas = lote.map((c) => this.tarefaDe(conta, estado, c));

    // 4. ONE reservation of exactly the batch's size on the price slot.
    const reserva = await reservarSlotPrecoLi(db, {
      quantidade: lote.length,
      agoraMs: deps.agoraMs,
      ...(solicitado ? {} : { ateHorizonteMs: HORIZONTE_FILA_PRECO_RECONCILE_LI_MS }),
    });
    if (reserva.excedeLimite) {
      this.largar(estado, lista, C.slotEsgotado);
      deps.logger.error(`${TAG} slot de preço além do limite de agendamento — nada enfileirado`, {
        ...this.ids(conta),
        motivo: MOTIVO_FILA_PRECO_LI.slotPrecoEsgotado,
        restantes: lista.length,
        horizonteArmazenadoMs:
          reserva.armazenadoMs === null ? null : reserva.armazenadoMs - reserva.agoraMs,
      });
      return { tipo: 'conta-encerrada' };
    }
    if (reserva.escrito) estado.contar(C.reservasSlot);
    const enviar = lote.slice(0, reserva.inicios.length);
    this.ultimoInicioMs = reserva.inicios.at(-1) ?? this.ultimoInicioMs;
    // The horizon cut: every row of the conta after the last instant is deferred.
    const adiados = enviar.length < lote.length ? lista.slice(enviar.length) : [];

    // 5. The enqueues, 20 at a time, named by the RUN's window.
    const janela = janelaPrecoLi(this.args.runIniciadoEmMs);
    const enfileirados: CandidatoPrecoLi[] = [];
    const recusados: CandidatoPrecoLi[] = [];
    let transitoria: LiTarefasTransitoriasError | null = null;
    let desligadas = false;
    let recusa: RecusaDaFilaPrecoLi | null = null;
    let outra: { readonly erro: unknown } | null = null;
    for (let i = 0; i < enviar.length; i += CONCORRENCIA_ENFILEIRAMENTO_LOTE_ESTOQUE_LI) {
      const rodada = enviar.slice(i, i + CONCORRENCIA_ENFILEIRAMENTO_LOTE_ESTOQUE_LI);
      const desfechos = await Promise.allSettled(
        rodada.map((_, j) => {
          const tarefa = tarefas[i + j];
          const inicio = reserva.inicios[i + j];
          if (tarefa === undefined || inicio === undefined) {
            throw new TypeError('fila de preço do reconcile: envio sem tarefa ou sem instante');
          }
          return enfileirarTarefaPrecoLi(agendador, deps.agoraMs, tarefa, {
            janela,
            naoAntesDeMs: inicio,
          });
        }),
      );
      for (const [j, d] of desfechos.entries()) {
        const c = rodada[j];
        if (c === undefined) continue;
        if (d.status === 'fulfilled') {
          enfileirados.push(c);
          continue;
        }
        const erro: unknown = d.reason;
        const daFila = recusaDaFilaPrecoLi(erro);
        if (erro instanceof LiTarefasDesligadasError) desligadas = true;
        else if (erro instanceof ZodError) recusados.push(c);
        else if (erro instanceof LiTarefasTransitoriasError) transitoria ??= erro;
        // An app failure a retry may clear (a token refresh): transient, class and code only.
        else if (erro instanceof FirebaseAppError) {
          transitoria ??= new LiTarefasTransitoriasError('FirebaseAppError', erro.code, null);
        } else if (daFila !== null) recusa ??= daFila;
        else outra ??= { erro };
      }
      if (desligadas || recusa !== null || outra !== null) break;
    }

    // 6. What left the list: its memory and the counts.
    const sairam = new Set<string>([...enfileirados, ...recusados, ...adiados].map((c) => c.i));
    const resto = lista.filter((c) => !sairam.has(c.i));
    // The closed valve and a broken deploy end the conta: its rest is dropped, never retried.
    const parar = desligadas || recusa !== null;
    const largados = parar ? resto : [];
    estado.contar(C.enfileirados, enfileirados.length);
    estado.contar(C.recusadosFila, recusados.length);
    estado.contar(C.adiadosHorizonte, adiados.length);
    estado.contar(C.naoEnfileirados, largados.length);
    const memoria = estado.memoriaPreco();
    if (memoria !== 'ilegivel') {
      estado.definirMemoriaPreco(
        memoriaAposLotePrecoLi(memoria, {
          enfileirados: enfileirados.map((c) => ({ i: c.i, h: c.h })),
          sairam: [...recusados, ...adiados, ...largados].map((c) => c.i),
        }),
      );
    }
    estado.definirListasPreco({ candidatos: parar ? [] : resto, mantidos: [] });
    if (adiados.length > 0) {
      deps.logger.info(`${TAG} fila de preço no horizonte — o resto fica para a próxima execução`, {
        ...this.ids(conta),
        adiados: adiados.length,
        horizonteMs: HORIZONTE_FILA_PRECO_RECONCILE_LI_MS,
      });
    }
    if (desligadas) {
      deps.logger.warn(`${TAG} tarefas desligadas — o resto da fila de preço não foi enfileirado`, {
        ...this.ids(conta),
        naoEnfileirados: largados.length,
      });
      return { tipo: 'conta-encerrada' };
    }
    if (recusa !== null) {
      deps.logger.error(
        `${TAG} fila de preço recusou o envio — o resto da conta não é enfileirado`,
        {
          ...this.ids(conta),
          motivo: MOTIVO_FILA_PRECO_LI.filaPrecoRecusada,
          classe: recusa.classe,
          codigo: recusa.codigo,
          naoEnfileirados: largados.length,
        },
      );
      return { tipo: 'conta-encerrada' };
    }
    if (outra !== null) throw outra.erro;
    // A transient failure: the rest of the batch went out first; the retry re-meets it by name.
    if (transitoria !== null) throw transitoria;
    if (estado.candidatosPreco().length > 0) return { tipo: 'unidade' };
    deps.logger.info(`${TAG} fila de preço da conta concluída`, {
      ...this.ids(conta),
      enfileirados: estado.contador(C.enfileirados),
      recusadosFila: estado.contador(C.recusadosFila),
      adiadosHorizonte: estado.contador(C.adiadosHorizonte),
      slotEsgotado: estado.contador(C.slotEsgotado),
      naoEnfileirados: estado.contador(C.naoEnfileirados),
      reservasSlot: estado.contador(C.reservasSlot),
    });
    return { tipo: 'conta-encerrada' };
  }

  /* ------------------------------ the last attempt -------------------------- */

  /** The queue's LAST attempt failed on this conta (module header, "Failures"). */
  private esgotadas(
    conta: ContaDaFilaPrecoLi,
    estado: EstadoContaPrecoLi | null,
  ): PassoFilaPrecoLi {
    const resto = estado?.candidatosPreco() ?? [];
    if (estado !== null) {
      this.largar(estado, resto, C.naoEnfileirados);
      estado.contar(L.tentativasEsgotadas);
    }
    this.args.deps.logger.error(
      `${TAG} tentativas esgotadas na fila de preço — o resto não foi enfileirado`,
      {
        ...this.ids(conta),
        motivo: MOTIVO_FILA_PRECO_LI.tentativasEsgotadas,
        naoEnfileirados: resto.length,
      },
    );
    return { tipo: 'conta-encerrada' };
  }
}
