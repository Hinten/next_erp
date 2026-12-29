/**
 * ONE SLICE of the daily stock reconcile (master plan step 12, PR 12-g): what a reads-queue task
 * `{ tipo: 'estoque-reconcile', execucaoId, seq }` does. The functions codebase's reads queue
 * routes the raw `tipo` here and binds the deps once (`functions/src/depsReconcileEstoque.ts`);
 * everything below is Next-free, takes `db` as a parameter and reads no process environment.
 *
 * ## The order of one slice
 *
 *  1. The payload, strict (`tarefaReconcileEstoqueLiSchema`): one that does not parse is DROPPED,
 *     zero reads.
 *  2. The valves (`armasReconcile.ts`, step 13): `LOJA_INTEGRADA_MODO_ESTOQUE` AND
 *     `LOJA_INTEGRADA_MODO_PRECO` both `off` — unset, blank, a typo (one WARNING each) — return with
 *     zero reads. `dry-run` and `on` run alike up to the queue phase.
 *  3. The settings, zero reads. With no price arm able to run, the stock-only path exactly: the
 *     cap `LOJA_INTEGRADA_ESTOQUE_MAX` unreadable ⇒ ONE ERROR and zero reads (the diff applies it,
 *     and every send would refuse it); a price valve set over an unreadable clear forma
 *     (`LOJA_INTEGRADA_PRECO_PROMO_LIMPO`) ⇒ ONE ERROR, and with the stock valve `off` too, zero
 *     reads. With a price arm able to run, an unreadable cap only keeps stock out of the run (its
 *     ERROR once per run, at the take or where a carried stock arm is dropped).
 *     A task CARRYING an "Atualizar preços" request (a first slice, PR 13-g) that finds the price
 *     arm inactive here, another run in step 4, or its conta outside the run or not priced at the
 *     take, drops that request with ONE WARNING (`pedido-de-preco-perdido`): nothing stores it and
 *     nothing retries it. A run in step 4 that serves the SAME request loses nothing: the INFO
 *     line, with `mesmoPedido`.
 *  4. The run document, and the decision (`execucaoReconcile.ts`): `nada`, `ocupado` (one INFO
 *     line), `adiar` (a retryable throw), `continuacao` (the named successor re-enqueued at 60 s,
 *     nothing else), `revisao` (the re-run asked for again from the stored counters — a depósito
 *     change first, else a tabela re-point —, nothing else: the repair of a release that landed
 *     behind an error), `assumir` — the active Loja Integrada contas with a depósito, in the listing's
 *     order (an active one with none: one WARNING), each one's depósito fixed in its root; with
 *     none the run is released at once (`sem-contas`, one INFO line) — then `executar`.
 *  5. The PHASE MACHINE, one unit at a time while its worst case fits the budget
 *     (`orcamentoReconcile.ts`):
 *     - `erp`: the link walk (`caminhadaVinculos.ts`), one page per unit, evaluated for every conta
 *       at once (`faseErp.ts`) into the per-conta state (`snapshotReconcile.ts`); then, per conta
 *       (`idxConta`), the kits map (`mapaKitsReconcile.ts`) — its batches commit as they go, each
 *       with the lease's precondition;
 *     - `li`: per conta (`idxConta`), the store's stock list walk (`faseLi.ts`): the context
 *       FIRST (its read switch), one page — and the page's lookups — or one confirmation of an
 *       unseen linked child per unit; the rows out of step join the run's `candidatos`
 *       (`candidatosReconcile.ts`); a conta skipped or done moves `idxConta` on;
 *     - `fila`: the queue phase (`filaReconcile.ts`): its start once per run (the safety gate,
 *       the valve — a dry-run enqueues NOTHING —, the contas read again, the canary, the sort,
 *       over-advertising first), then one batch per unit: ONE reservation of exactly its size on the
 *       global slot, its `estoque` send tasks named by the run's window; what was enqueued leaves
 *       the list;
 *     - `fim`: per conta (`idxConta`), the end phase (`fimReconcile.ts`): the avisos (only under
 *       `on`), `ultimoReconcile`; then the lease is released.
 *
 *     ## The price arm (step 13, PR 13-f1)
 *
 *     A run CARRIES each arm whose valve was set and whose setting read at the take, recorded in
 *     its counters (`armasReconcile.ts`); a later slice that finds an arm inactive DROPS it (ONE
 *     line) and goes on with the other, and an arm is never added mid-run. The run's contas are the
 *     stock list's; of those, a conta naming a normal tabela at the take is PRICED, its tabelas
 *     fixed, folded, in its price root (`sincPrecoLojaIntegrada/{conta}`, written in the take's
 *     batch). With price carried:
 *     - `erp`: each walk page is read ONCE for both arms (`paginaErpReconcile.ts`: the union mask);
 *       the price arm, pure (`armaPrecoErp.ts`), fills each priced conta's price snapshot
 *       (`estadoPrecoReconcile.ts`), contained per (page, conta). Without stock, no stock state, no
 *       kits map, no `li`, no stock `fila`, no stock `fim`, no depósito revision;
 *     - `pais-preco` (`fase` `fila`, `fasePreco` `pais-preco`), after the stock queue phase: per
 *       priced conta, its parents read once and every child's target (`paisPrecoReconcile.ts`);
 *     - `li-preco` (`fase` `fila`, `fasePreco` `li-preco`, PR 13-f2): per priced conta, its
 *       store prices read by id (`faseLiPreco.ts`) into its candidates — through the context
 *       loader, by the reader the functions codebase binds (`lerPrecosPorIdLi`); with no reader
 *       bound, ONE WARNING and straight to the end, nothing read;
 *     - `fila-preco` (`fase` `fila`, `fasePreco` `fila-preco`, PR 13-f3): per priced conta, its
 *       candidates through the price queue phase (`filaPrecoReconcile.ts`): the mass gate, the
 *       in-transit deferral, the non-converging holds and the memory rewrite in every valve mode;
 *       only under the exact `on` (and a canary entry), ids-only `preco` sends through the price
 *       producer the functions codebase binds (`agendadorPreco`) at instants of the price slot.
 *       Its run start, under `on`, ends the slice once it has stored the drain decision;
 *     - `fim`: per conta, the stock end unit then the price end unit (`fimPrecoReconcile.ts`), which
 *       never split across slices; entering it clears `fasePreco` in the same patch.
 *     A price unit's coding bug or schema refusal is contained per conta (`armaFalhou`, ONE ERROR:
 *     no more price phases and no price aviso for it); a failure a retry may change — the load of
 *     the conta's price state included — is checkpointed and rethrown, and on the queue's last
 *     attempt contained the same way. A price failure never releases the lease. (The ERP phase's
 *     price-state load belongs to the walk's own reads, as the stock state's does: its failure is
 *     the walk's.) A price document is held to a byte bound, and so are a commit's price documents
 *     together (`estadoPrecoReconcile.ts`, "The commit's bytes"): a conta past either at the
 *     checkpoint loses its price arm for the run (ONE ERROR `documento-preco-excedido` or
 *     `lote-preco-excedido`), never the stock writes their commit. The checkpoint can drop only
 *     buckets, so the three phases that write a list-bearing root hold the roots to the share:
 *     `li-preco` before a conta's first store-read unit in the slice, `fila-preco` before each of
 *     its units (which may rewrite the memory), and `fim` before a conta's two ends, hand the
 *     slice off when that root, at the per-document bound, could take the commit past its price
 *     share — as for the time budget, nothing logged; a unit with nothing else pending always
 *     runs. With the price valve unset, everything here is the stock-only reconcile, read for read
 *     and write for write.
 *  6. ONE end-of-slice checkpoint: the run document (`seq + 1`, the lease extended, or released at
 *     `fim`) and every per-conta document the slice changed, in ONE batch (or more: "The
 *     checkpoint's batches"); then the NAMED continuation `(execucaoId, seq + 1)`, 2 s later — 60 s
 *     after a 429 PAUSE of the store phase. The slice that releases first LISTS the contas once
 *     more (`fimReconcile.ts`, "At the release"; the queue phase may have recorded a change too)
 *     and stores what it found in the release patch's counters. A run that still carries price,
 *     and whose depósito counter is still 0, checks its contas' tabelas on that SAME listing
 *     (`revisaoDeTabelaNaLiberacaoLi`, `contasPrecoReconcile.ts`; a price-only run lists for it);
 *     the tabelas the run fixed come from the states this slice loaded and, for the contas it did
 *     not, from their price roots masked to `execucaoPreco` (ONE `getAll`). AFTER the release
 *     lands, ONE new full run is enqueued at once, seq 0 — after, so its first slice never meets
 *     this run's lease: `estoque-reconcile-redeposito-<µs>` when a depósito change asks for it,
 *     else `estoque-reconcile-retabela-<µs>` when a tabela re-point does and the run still carries
 *     price. Never both: the depósito re-run carries the price arm too and fixes the tabelas
 *     current at its take. Its failure is ONE line, never a rethrow (the run is already
 *     released); a release that landed behind an error is repaired by the retry's `revisao`. A run
 *     released on the queue's last attempt asks for what its counters hold too.
 *
 * ## The checkpoint's batches
 *
 * A checkpoint — the end-of-slice one, or the progress checkpoint before a rethrow — whose
 * per-conta writes exceed one batch (`MAX_ESCRITAS_LOTE_RECONCILE_LI`) sends the front of them
 * first, each batch extending only the lease; the run document's patch, with the walk's cursor and
 * the phase, rides the LAST one ({@link lotesDoCheckpointLi}). A retry after that last batch failed
 * resumes from the stored cursor and writes again what rode an earlier batch. The stock writes keep
 * the order they had before the price arm (the stock counters live in the run document). The price
 * arm keeps its counters, samples and `paisConcluido` in each conta's ROOT, so every price root
 * rides the LAST batch, beside the patch — the price progress lands with the cursor or not at all —
 * and only the price BUCKETS may go ahead, which a retry writes again as the same buckets
 * (`estadoPrecoReconcile.ts`, "A bucket written again by a retry is the same bucket"). With the
 * price valve unset there is no price write, and the batches are the stock-only ones. The last
 * batch carries at most `MAX_ESCRITAS_LOTE_RECONCILE_LI` per-conta writes beside the patch (one
 * root per priced conta), and the commit's price documents are held to its price share: the
 * buckets by the checkpoint's bound, the roots — which no bound may drop, and which all ride this
 * batch — by the hand-off above, decided before their units ran.
 *
 * ## Failures (root rule 6) — each narrowed to its class
 *
 *  - The lease lost mid-slice (another run took it, the slice's `seq` moved, released) ⇒ `parado`,
 *    nothing written, no throw.
 *  - The sweep-only valve closed at the hand-off (`LiTarefasDesligadasError`) ⇒ the lease is
 *    released with ONE WARNING: a run is never left holding it with nothing queued.
 *  - The price store read (`li-preco`) answers its own failures the same way (`faseLiPreco.ts`,
 *    "Failures": a 429 pauses, a 401/403 parks, a refused batch halves, a transient failure is
 *    checkpointed and rethrown before the queue's last attempt and halves on it); what it does not
 *    own is the price arm's rule above (contained, or checkpointed and rethrown).
 *  - The store phase answers its own failures (`faseLi.ts`, "Failures"): a 429 pauses, a 401/403
 *    parks and skips the conta, the conta's refusals skip it. A failure a retry may change is
 *    rethrown AFTER a progress checkpoint at the SAME `seq` (the lease extended, everything the
 *    slice completed written), so the retry resumes at the page that failed; on the queue's last
 *    attempt the store phase ends that conta instead and the chain goes on. The queue phase does
 *    the same with a transient Cloud Tasks failure, the slot's contention or Firestore's: what was
 *    enqueued is checkpointed, the original error rethrown — on the last attempt the rest is
 *    counted `naoEnfileirados` and the run goes to its end.
 *  - The release's tabela check (step 6) is the price arm's: a coding bug or a schema refusal is
 *    contained (ONE ERROR `arma-preco-falhou`, no NEW stamp recorded — one the queue phase already
 *    stored still asks its `retabela` — and the release lands); a failure a retry may change is
 *    rethrown with no checkpoint, as the depósito check's is — and on the queue's last attempt
 *    contained the same way (ONE ERROR `tentativas-esgotadas`).
 *  - Everything else is rethrown and the queue retries the SAME task: before its end checkpoint it
 *    resumes from the last one; after it, the continuation check re-enqueues the successor. On the
 *    queue's LAST attempt a failure a retry could have changed — Firestore's, Cloud Tasks', another
 *    dispatch of the same slice — is answered from a FRESH read instead, since no retry follows: a
 *    run still at this `seq` is released with ONE ERROR `tentativas-esgotadas` (the next night
 *    starts over: no store phase ever runs on a half-built snapshot — but no later run takes over
 *    an "Atualizar preços" request, so every last-attempt release of a run that carries one names
 *    its conta, `precoSolicitadoConta`); a run ONE `seq` ahead is
 *    handed off — with this slice's own delay when the stored document holds ITS end-of-slice
 *    patch, else as a courtesy at the conservative 60 s (that hand-off failing transiently releases
 *    it, ONE ERROR `tentativas-esgotadas`); a run this slice already RELEASED asks again for the
 *    re-run its counters name. Coding bugs stay loud on every attempt — rethrown, never swallowed — but
 *    on the LAST attempt the lease is released first with ONE ERROR `falha-nao-retentavel` (the
 *    error's class only), so one deterministic failure never holds the lease for an hour and
 *    refuses every run in it.
 *  - The same last-attempt rule covers the two failures outside the slice: the `continuacao`
 *    repair's hand-off (a transient Cloud Tasks failure releases the stored `seq` with ONE ERROR
 *    `tentativas-esgotadas`, from a fresh read; a coding bug releases it, then is rethrown) and a
 *    take that LANDED behind its error (released with ONE ERROR, then the error rethrown).
 *    Every last-attempt release logs its ERROR, and asks for the re-run its counters name, only
 *    once it LANDED (the closed valve's release at a hand-off logs its WARNING the
 *    same way); another dispatch holding the run ⇒ nothing released, logged or asked: `parado`,
 *    or — on the coding-bug and take paths — the original error rethrown. A Firestore failure of
 *    the release itself leaves the lease to its expiry.
 *
 * Every line carries ids and counts only. ⚠️ Never name the Admin SDK's multi-document
 * read-and-write call here — not even in a comment (`estrutura.test.ts`).
 */
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { ZodError } from 'zod';
import type { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import {
  sincEstoqueLojaIntegradaCollection,
  sincPrecoLojaIntegradaCollection,
} from '@delfrance/data/admin/collections';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  ETAPA_MAPA_ESTOQUE_LI,
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  type FaseReconcileEstoqueLi,
  type FaseReconcilePrecoLi,
  type ReconcileEstoqueLojaIntegrada,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  type TabelasPrecoLi,
  type TarefaReconcileEstoqueLi,
  type WalkReconcileEstoqueLi,
  camposPrecoDaTomadaReconcileLi,
  precoSolicitadoDoRunLi,
  reconcileEstoqueLojaIntegradaSchema,
  tarefaReconcileEstoqueLiSchema,
} from '@delfrance/schemas';

import {
  type ContaLojaIntegradaResumo,
  type ContasLojaIntegrada,
  listarContasLojaIntegrada,
} from '../../core/contas';
import { type AmbienteLi, MODO_LI, registrarValvulaLi } from '../../core/valvulas';
import { guardaOPatchLi } from '../../importacao/job';
import {
  ATRASO_CONTINUACAO_IMPORTACAO_LI_S,
  ATRASO_PAUSA_429_IMPORTACAO_LI_S,
} from '../../importacao/agendadorImportacao';
import type { EscritorLogLi } from '../../core/log';
import type { AgendadorPrecoLi } from '../../preco/agendadorPreco';
import {
  type CamposAndamentoPrecoLi,
  LINHA_ANDAMENTO_NAO_SALVO_LI,
  anotarAtualizacaoPrecoLi,
  escritaDoAndamentoPrecoLi,
} from '../../preco/andamentoPrecoLi';
import { FORMA_PROMO_LIMPA_ENV_LI } from '../../preco/configPrecoLi';
import type { AgendadorEstoqueLi } from '../agendadorEstoque';
import { TETO_ESTOQUE_ENV_LI } from '../configEstoqueLi';
import {
  type AgendadorReconcileEstoqueLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from './agendadorReconcile';
import type { avaliarPrecoDaPaginaLi } from './armaPrecoErp';
import {
  type ArmasDoSliceLi,
  CONTADOR_ESTOQUE_FORA_DO_RUN_LI,
  CONTADOR_PRECO_ABANDONADO_LI,
  CONTADOR_PRECO_NO_RUN_LI,
  CONTADOR_TABELA_MUDOU_LI,
  armasDoRunLi,
  lerArmasDoSliceLi,
} from './armasReconcile';
import { TAMANHO_PAGINA_CAMINHADA_LI, lerPaginaCaminhadaLi } from './caminhadaVinculos';
import { MOTIVO_LEITURA_PRECO_LI } from './candidatosPrecoReconcile';
import { ListaCandidatosReconcileLi } from './candidatosReconcile';
import {
  idExecucaoRetabelaLi,
  revisaoDeTabelaNaLiberacaoLi,
  tabelasDobradasLi,
  tabelasFixadasDoRunLi,
} from './contasPrecoReconcile';
import {
  type BaldesDoCarregamentoPrecoLi,
  type EstadoContaPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  MAX_BYTES_PRECO_LOTE_RECONCILE_LI,
  cabeRaizNoLotePrecoLi,
  carregarEstadosPrecoLi,
  conterBytesDoLotePrecoLi,
  conterDocumentosPrecoLi,
  folgaDoTransitoNoLotePrecoLi,
} from './estadoPrecoReconcile';
import {
  type EscritaSincLi,
  type EstadoEscritaReconcileLi,
  LEASE_RECONCILE_ESTOQUE_LI_MS,
  LiReconcileEstoqueAdiadoError,
  LiReconcileEstoqueConcorrenteError,
  MAX_ESCRITAS_LOTE_RECONCILE_LI,
  type PrecoDaTomadaLi,
  type RaizParaAssumirLi,
  type ResultadoAssumirLi,
  type RunLidoLi,
  assumirLeaseReconcileLi,
  decidirSliceReconcileLi,
  gravarLoteReconcileLi,
  lerRunReconcileLi,
} from './execucaoReconcile';
import { FaseLiReconcileLi } from './faseLi';
import { FaseLiPrecoReconcileLi, type PassoFaseLiPrecoLi } from './faseLiPreco';
import { FilaPrecoReconcileLi, type PassoFilaPrecoLi } from './filaPrecoReconcile';
import { FilaReconcileLi } from './filaReconcile';
import { CONTADOR_DEPOSITO_MUDOU_LI, idExecucaoRedepositoLi } from './contasReconcile';
import { FimPrecoReconcileLi } from './fimPrecoReconcile';
import { FimReconcileLi } from './fimReconcile';
import {
  type MapaKitsMontadoLi,
  histogramaDeKitsLi,
  montarMapaKitsLi,
  proximoLoteDeEscritaDoMapaLi,
  proximoLoteDeVarreduraDoMapaLi,
} from './mapaKitsReconcile';
import {
  UNIDADE_PRECO_RECONCILE_LI,
  abrirOrcamentoPrecoReconcileLi,
  cabeFilaPrecoReconcileLi,
} from './orcamentoPrecoReconcile';
import { UNIDADE_RECONCILE_LI, abrirOrcamentoReconcileLi } from './orcamentoReconcile';
import {
  CONTADOR_ARMA_FALHOU_LI,
  MOTIVO_ARMA_PRECO_FALHOU_LI,
  avaliarPaginaReconcileLi,
  classeDaFalhaLi,
  falhaContidaDoPrecoLi,
} from './paginaErpReconcile';
import { PaisPrecoReconcileLi } from './paisPrecoReconcile';
import { progressoDoPedidoPrecoLi } from './progressoPedidoPreco';
import {
  type EstadoContaReconcileLi,
  carregarEstadosReconcileLi,
  nomeDoContadorDaContaLi,
} from './snapshotReconcile';

const TAG = '[loja-integrada/estoque] reconcile';

/** The price arm's lines (step 13): its own prefix, so a review filters the two flows apart. */
const TAG_PRECO = '[loja-integrada/preco] reconcile';

/** The motivo of a priced conta whose writes do not fit a commit's price share (`escritasDoLote`). */
export const MOTIVO_LOTE_PRECO_EXCEDIDO_LI = 'lote-preco-excedido';

/** The conta counter of that drop, beside `armaFalhou`. */
export const CONTADOR_LOTE_PRECO_EXCEDIDO_LI = 'loteExcedido';

/** The motivo of a priced conta with ONE pending document past the per-document bound. */
export const MOTIVO_DOCUMENTO_PRECO_EXCEDIDO_LI = 'documento-preco-excedido';

/** The conta counter of that drop, beside `armaFalhou`. */
export const CONTADOR_DOCUMENTO_PRECO_EXCEDIDO_LI = 'documentoExcedido';

/** The motivo of every line that says an "Atualizar preços" request was lost. */
const MOTIVO_PEDIDO_DE_PRECO_PERDIDO_LI = 'pedido-de-preco-perdido';

/** Why it was lost (`preco/README.md`, "A lost request"). */
const CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI = {
  /** Another run holds the lease, and it does not serve this request. */
  outraExecucao: 'outra-execucao',
  /** The price arm is inactive here: its valve is off, or its setting does not read. */
  precoInativo: 'preco-inativo',
  /** At the take the run does not hold the conta, or the conta names no normal tabela. */
  contaForaDaExecucao: 'conta-fora-da-execucao',
} as const;

/** Takes of the lease lost to a concurrent writer before {@link LiReconcileEstoqueConcorrenteError}. */
const MAX_TENTATIVAS_ASSUMIR_LI = 3;

/** What one slice needs — injected; the functions codebase binds it once. */
export interface DepsReconcileEstoqueLi {
  /**
   * The process environment: the valve, the cap, the read switch (the context's) and the store
   * list's page size are read from it.
   */
  readonly ambiente: AmbienteLi;
  /** The one clock, in ms. */
  readonly agoraMs: () => number;
  /** When THIS slice began (the queue handler's first statement), for the budget. */
  readonly inicioMs: number;
  /** The Cloud Tasks attempt, 0-based. */
  readonly tentativa: number;
  /** The Cloud Tasks task id, for the store calls' lines; `null` when the request carried none. */
  readonly idTarefa: string | null;
  /** The pacer's sleep (2 000 ms before every Loja Integrada call). */
  readonly esperar: (ms: number) => Promise<void>;
  /** A tier-0 `FieldValue.increment`, for the park's reconexão aviso. */
  readonly increment: (by: number) => unknown;
  /** The reads-queue producer ROOT (the chain's own hand-offs), built only when an enqueue is due. */
  readonly agendador: () => AgendadorReconcileEstoqueLi;
  /** The STOCK-queue producer ROOT (the queue phase's sends), built only when a send is due. */
  readonly agendadorEstoque: () => AgendadorEstoqueLi;
  readonly logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
    error(msg: string, meta?: Record<string, unknown>): void;
  };
  /** Links per walk page (default {@link TAMANHO_PAGINA_CAMINHADA_LI}); a test shrinks it. */
  readonly tamanhoPaginaCaminhada?: number;
  /** The candidate list's byte budget (default: the module's); a test shrinks it. */
  readonly orcamentoBytesCandidatos?: number;
  /**
   * Step 13: the price documents' byte share of one commit (default
   * `MAX_BYTES_PRECO_LOTE_RECONCILE_LI`); a test shrinks it.
   */
  readonly orcamentoBytesPrecoLote?: number;
  /**
   * Step 13: the bytes ONE price document may hold (default
   * `MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI`) — and so a root's worst case in the roots' hand-off;
   * a test shrinks it.
   */
  readonly orcamentoBytesDocumentoPreco?: number;
  /** Test seams, forwarded to the store phase's context as-is. */
  readonly fetch?: typeof globalThis.fetch;
  readonly escrever?: EscritorLogLi;
  /**
   * Step 13: the price arm of one walk page (default `avaliarPrecoDaPaginaLi`); a test seam, so a
   * fault can be injected where the containment must answer it.
   */
  readonly armaPrecoDePaginaLi?: typeof avaliarPrecoDaPaginaLi;
  /**
   * Step 13, PR 13-f2: the by-id price read `li-preco` calls (`faseLiPreco.ts`), bound by the
   * functions codebase (`functions/src/depsReconcileEstoque.ts`) to the package's own. Absent ⇒ the
   * slice reads no price from the store: ONE WARNING at `li-preco`'s start, then the end, every
   * priced conta's read unfinished (so no decision that needs a finished read). Optional because
   * the harnesses built before it are never edited; production always binds it (pinned).
   */
  readonly lerPrecosPorIdLi?: typeof lerPrecosPorIdLi;
  /**
   * Step 13, PR 13-f3: the PRICE queue's producer root (`fila-preco`'s sends), built only when a
   * price send is due; absent ⇒ a `TypeError` the moment a batch needs it, contained per conta.
   * Optional because every harness built before it is never edited; production binds it
   * (`functions/src/depsReconcileEstoque.ts`, pinned).
   */
  readonly agendadorPreco?: () => AgendadorPrecoLi;
}

/** Every outcome of one slice. */
export type ResultadoReconcileLi =
  | { readonly kind: 'payload-invalido' }
  /** Both valves are `off`: nothing was read. */
  | { readonly kind: 'desligado' }
  /** The cap cannot be read and no price arm can run: nothing was read. */
  | { readonly kind: 'teto-invalido' }
  /** Step 13: the clear's forma cannot be read and the stock valve is `off`: nothing was read. */
  | { readonly kind: 'forma-invalida' }
  /** A stale slice: nothing was done. */
  | { readonly kind: 'nada' }
  /** Another run holds the lease. */
  | { readonly kind: 'ocupado' }
  /** The named successor was re-enqueued (the repair). */
  | { readonly kind: 'continuacao'; readonly seq: number }
  /**
   * A released run's re-run was asked for again from its stored counters (a depósito one first,
   * else a `retabela`; the release's repair).
   */
  | { readonly kind: 'revisao' }
  /** The slice ran and handed off to `seq` (`fasePreco` only while the run is in a price phase). */
  | {
      readonly kind: 'continua';
      readonly fase: FaseReconcileEstoqueLi;
      readonly seq: number;
      readonly fasePreco?: FaseReconcilePrecoLi;
    }
  /** The run reached its end and released the lease. */
  | { readonly kind: 'encerrado' }
  /** No conta to reconcile: released at once. */
  | { readonly kind: 'sem-contas' }
  /** The lease was lost mid-slice: nothing more written. */
  | { readonly kind: 'parado' }
  /** The sweep-only valve refused a hand-off: the lease was released. */
  | { readonly kind: 'tarefas-desligadas' }
  /** The queue's last attempt failed: the lease was released. */
  | { readonly kind: 'tentativas-esgotadas' };

/** Whether a retry could have changed this failure (module header, "Failures"). */
function retentavel(err: unknown): boolean {
  return (
    isGrpcStatusError(err) ||
    err instanceof LiReconcileEstoqueConcorrenteError ||
    err instanceof LiTarefasTransitoriasError
  );
}

/** The next lease value: an hour ahead, and always past the stored one (so every patch moves). */
function proximoLease(estado: EstadoEscritaReconcileLi, agoraMs: number): number {
  const atual = estado.runEsperado.emExecucaoAteMs;
  const minimo = typeof atual === 'number' && Number.isSafeInteger(atual) ? atual + 1 : 0;
  return Math.max(agoraMs + LEASE_RECONCILE_ESTOQUE_LI_MS, minimo);
}

/** The run's contas at the take, with their stock roots and the listing's summaries. */
interface ContasDoRunLi {
  readonly raizes: RaizParaAssumirLi[];
  /** Each conta of `raizes`, as the listing summarised it (its tabelas, step 13). */
  readonly resumos: ReadonlyMap<string, ContaLojaIntegradaResumo>;
}

/**
 * The active Loja Integrada contas with a depósito, in the listing's order, with their roots —
 * read only when the run carries the stock arm (`lerRaizes`; a price-only run writes no stock
 * root, so it needs no stamp).
 */
async function contasDoRunLi(
  db: Firestore,
  deps: DepsReconcileEstoqueLi,
  execucaoId: string,
  lerRaizes = true,
): Promise<ContasDoRunLi> {
  const { contas } = await listarContasLojaIntegrada(db);
  const ativas = contas.filter((c) => c.ativo);
  for (const conta of ativas.filter((c) => c.depositoId === null)) {
    deps.logger.warn(`${TAG} conta sem depósito — fora desta execução`, {
      execucaoId,
      contaId: conta.integracaoId,
    });
  }
  const comDeposito = ativas.flatMap((c) =>
    c.depositoId === null ? [] : [{ contaId: c.integracaoId, depositoId: c.depositoId }],
  );
  const resumos = new Map(
    ativas.filter((c) => c.depositoId !== null).map((c) => [c.integracaoId, c] as const),
  );
  if (comDeposito.length === 0) return { raizes: [], resumos };
  const refs = comDeposito.map((c) => sincEstoqueLojaIntegradaCollection.docRef(db, {}, c.contaId));
  const snaps = lerRaizes ? await db.getAll(...refs) : [];
  return {
    resumos,
    raizes: comDeposito.map((c, i) => {
      const snap = snaps[i];
      return {
        ...c,
        ref: refs[i] ?? sincEstoqueLojaIntegradaCollection.docRef(db, {}, c.contaId),
        versao: snap?.exists ? (snap.updateTime ?? null) : null,
      };
    }),
  };
}

/**
 * The price arm's share of the take (module header of `execucaoReconcile.ts`), or `null` when
 * the take writes exactly the stock-only patch. The price fields are written whenever either could
 * be non-null — the run carries the price arm, the task carries a request, or the STORED document
 * holds either key (so a dead price run's values are always erased); with none of the three the
 * patch is the stock-only one. A carried price arm reads each priced conta's root (ONE `getAll`):
 * a conta of the run is priced when it names a normal tabela.
 */
async function precoDaTomadaLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  lido: RunLidoLi,
  armas: ArmasDoSliceLi,
  doRun: ContasDoRunLi,
): Promise<PrecoDaTomadaLi | null> {
  const carrega = armas.preco.ativa;
  const guardado =
    Object.hasOwn(lido.dados, 'fasePreco') || Object.hasOwn(lido.dados, 'precoSolicitado');
  if (!carrega && tarefa.precoSolicitado == null && !guardado) return null;
  const campos = { ...camposPrecoDaTomadaReconcileLi(tarefa) };
  if (!carrega) return { contadores: {}, campos, raizes: [] };
  const contadores = {
    [CONTADOR_PRECO_NO_RUN_LI]: 1,
    ...(armas.estoque.ativa ? {} : { [CONTADOR_ESTOQUE_FORA_DO_RUN_LI]: 1 }),
  };
  const precificadas = doRun.raizes.flatMap((r) => {
    const resumo = doRun.resumos.get(r.contaId);
    const tabelas =
      resumo === undefined
        ? null
        : tabelasDobradasLi({
            normal: resumo.tabelaNormalId,
            promocional: resumo.tabelaPromocionalId,
          });
    if (resumo === undefined || tabelas === null) return [];
    const igual =
      resumo.tabelaPromocionalId !== null && resumo.tabelaPromocionalId === tabelas.normal;
    const contadoresDaConta: Record<string, number> = igual ? { promoIgualNormal: 1 } : {};
    return [{ contaId: r.contaId, tabelas, contadores: contadoresDaConta }];
  });
  if (precificadas.length === 0) return { contadores, campos, raizes: [] };
  const refs = precificadas.map((p) => sincPrecoLojaIntegradaCollection.docRef(db, {}, p.contaId));
  const snaps = await db.getAll(...refs);
  return {
    contadores,
    campos,
    raizes: precificadas.map((p, i) => {
      const snap = snaps[i];
      const versao: Timestamp | null = snap?.exists === true ? (snap.updateTime ?? null) : null;
      return {
        ...p,
        ref: refs[i] ?? sincPrecoLojaIntegradaCollection.docRef(db, {}, p.contaId),
        versao,
      };
    }),
  };
}

/**
 * The take's price lines (module header of the price arm), once the take LANDED. A requested conta
 * the run does not price is a lost request — said so only with the price arm active: an inactive
 * one already wrote that line. `true` when the run serves the task's request.
 */
function registrarTomadaDePrecoLi(
  deps: DepsReconcileEstoqueLi,
  tarefa: TarefaReconcileEstoqueLi,
  armas: ArmasDoSliceLi,
  doRun: ContasDoRunLi,
  preco: PrecoDaTomadaLi | null,
): boolean {
  const ids = { execucaoId: tarefa.execucaoId, seq: tarefa.seq };
  const pedido = tarefa.precoSolicitado ?? null;
  if (pedido !== null && !doRun.raizes.some((r) => r.contaId === pedido.contaId)) {
    deps.logger.warn(`${TAG_PRECO} pedido de atualização para conta fora da execução — ignorado`, {
      ...ids,
      contaId: pedido.contaId,
      ...(armas.preco.ativa
        ? {
            motivo: MOTIVO_PEDIDO_DE_PRECO_PERDIDO_LI,
            causa: CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.contaForaDaExecucao,
          }
        : {}),
    });
  }
  if (!armas.preco.ativa || preco === null) return false;
  if (armas.estoque.valvula.modo !== MODO_LI.off && armas.estoque.teto === null) {
    deps.logger.error(`${TAG} teto de estoque ilegível — o estoque fica fora desta execução`, {
      ...ids,
      motivo: 'teto-invalido',
      variavel: TETO_ESTOQUE_ENV_LI,
    });
  }
  const precificadas = new Set(preco.raizes.map((r) => r.contaId));
  for (const raiz of doRun.raizes) {
    if (!precificadas.has(raiz.contaId)) {
      deps.logger.info(`${TAG_PRECO} conta sem tabela normal — sem preço nesta execução`, {
        ...ids,
        contaId: raiz.contaId,
      });
      if (pedido?.contaId === raiz.contaId) {
        registrarPedidoDePrecoPerdidoLi(
          deps,
          tarefa,
          CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.contaForaDaExecucao,
          null,
        );
      }
    }
  }
  for (const raiz of preco.raizes) {
    if ((raiz.contadores.promoIgualNormal ?? 0) > 0) {
      deps.logger.warn(`${TAG_PRECO} tabela promocional igual à normal — a promoção será limpa`, {
        ...ids,
        contaId: raiz.contaId,
      });
    }
  }
  return pedido !== null && precificadas.has(pedido.contaId);
}

/**
 * One write of the progress of this task's "Atualizar preços" request, for its screen
 * (`preco/andamentoPrecoLi.ts`): contained, and nothing at all without a request.
 */
async function anotarPedidoDePrecoLi(
  db: Firestore,
  deps: DepsReconcileEstoqueLi,
  pedido: { readonly execucaoId: string; readonly contaId: string | null },
  campos: CamposAndamentoPrecoLi,
): Promise<void> {
  const { execucaoId, contaId } = pedido;
  if (contaId === null) return;
  await anotarAtualizacaoPrecoLi(db, { execucaoId, contaId }, campos, {
    agoraMs: deps.agoraMs(),
    avisar: (msg, meta) => {
      deps.logger.warn(msg, meta);
    },
  });
}

/** The context of the slice the last-attempt rule needs (module header, "Failures"). */
interface RastroDoSliceLi {
  /** The end-of-slice patch, set right BEFORE it is written. */
  patchDoFim: Readonly<Record<string, unknown>> | null;
  /** The hand-off's delay that patch was written for (2 s, or 60 s after a 429 pause). */
  atrasoDoFim: number;
}

/**
 * ONE WARNING: a first slice carrying an "Atualizar preços" request that no run will serve
 * ({@link CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI}). Without a request it writes nothing and answers
 * `false`, so every other slice logs exactly what it did.
 */
function registrarPedidoDePrecoPerdidoLi(
  deps: Pick<DepsReconcileEstoqueLi, 'logger'>,
  tarefa: TarefaReconcileEstoqueLi,
  causa: (typeof CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI)[keyof typeof CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI],
  emCurso: string | null,
): boolean {
  const pedido = tarefa.precoSolicitado ?? null;
  if (pedido === null) return false;
  deps.logger.warn(
    `${TAG_PRECO} pedido de atualização de preços descartado — peça de novo quando a causa passar`,
    {
      execucaoId: tarefa.execucaoId,
      seq: tarefa.seq,
      contaId: pedido.contaId,
      motivo: MOTIVO_PEDIDO_DE_PRECO_PERDIDO_LI,
      causa,
      emCurso,
    },
  );
  return true;
}

/**
 * Whether the run holding the lease SERVES this task's "Atualizar preços" request: it carries the
 * same one (the conta AND the lowering choice), still carries the price arm, and holds the conta.
 * Two clicks in different minutes, the first slice still waiting behind another task of the reads
 * queue: the second click's route read a free lease, so the run that took it since began after that
 * click, and serves it whole.
 */
function runServeOPedidoDePrecoLi(
  run: ReconcileEstoqueLojaIntegrada | null,
  tarefa: TarefaReconcileEstoqueLi,
): boolean {
  const pedido = tarefa.precoSolicitado ?? null;
  if (run === null || pedido === null) return false;
  const doRun = precoSolicitadoDoRunLi(run);
  return (
    doRun !== null &&
    doRun.contaId === pedido.contaId &&
    doRun.permitirBaixar === pedido.permitirBaixar &&
    armasDoRunLi(run.contadores).preco &&
    run.contas.includes(pedido.contaId)
  );
}

/**
 * One slice, start to finish (module header). Deterministic outcomes RETURN; what the queue must
 * retry rethrows the ORIGINAL error. `dados` is the task's RAW data.
 */
export async function despacharReconcileEstoqueLi(
  db: Firestore,
  dados: unknown,
  deps: DepsReconcileEstoqueLi,
): Promise<ResultadoReconcileLi> {
  // 1. The payload.
  const lida = tarefaReconcileEstoqueLiSchema.safeParse(dados);
  if (!lida.success) return { kind: 'payload-invalido' };
  const tarefa = lida.data;
  const ids = { execucaoId: tarefa.execucaoId, seq: tarefa.seq };
  const pedido = {
    execucaoId: tarefa.execucaoId,
    contaId: tarefa.precoSolicitado?.contaId ?? null,
  };

  // 2. Both valves (`armasReconcile.ts`): both `off` ⇒ nothing. Zero reads.
  const armas = lerArmasDoSliceLi(deps.ambiente);
  const valvula = armas.estoque.valvula;
  if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: null });
  if (!armas.preco.valvula.modoReconhecido) {
    registrarValvulaLi(armas.preco.valvula, { conta: null });
  }
  // A request this slice's price arm cannot honour is lost, whatever the stock arm does below.
  if (!armas.preco.ativa) {
    registrarPedidoDePrecoPerdidoLi(
      deps,
      tarefa,
      CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.precoInativo,
      null,
    );
    await anotarPedidoDePrecoLi(db, deps, pedido, {
      descarteCausa: CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.precoInativo,
    });
  }
  if (valvula.modo === MODO_LI.off && armas.preco.valvula.modo === MODO_LI.off) {
    return { kind: 'desligado' };
  }

  // 3. The settings. Zero reads. With no price arm the stock-only path, exactly: an unreadable cap
  // stops the slice. With a price arm, an unreadable cap only keeps stock out of the run — logged
  // once per run, by the take or by the slice that drops a carried stock arm.
  if (!armas.preco.ativa) {
    if (armas.preco.valvula.modo !== MODO_LI.off) {
      deps.logger.error(
        `${TAG_PRECO} forma da limpeza ilegível — o preço fica fora desta execução`,
        {
          ...ids,
          motivo: 'forma-promo-invalida',
          variavel: FORMA_PROMO_LIMPA_ENV_LI,
        },
      );
      if (valvula.modo === MODO_LI.off) return { kind: 'forma-invalida' };
    }
    if (armas.estoque.teto === null) {
      deps.logger.error(`${TAG} teto de estoque ilegível — nada lido`, {
        ...ids,
        motivo: 'teto-invalido',
        variavel: TETO_ESTOQUE_ENV_LI,
      });
      return { kind: 'teto-invalido' };
    }
  }

  // 4. The run document, and the decision.
  let lido = await lerRunReconcileLi(db);
  let estado: EstadoEscritaReconcileLi | null = null;
  for (let tomadas = 0; estado === null; ) {
    const decisao = decidirSliceReconcileLi(lido, tarefa, deps.agoraMs());
    switch (decisao.tipo) {
      case 'nada':
        return { kind: 'nada' };
      case 'ocupado': {
        const emCurso = lido.run?.execucaoId ?? null;
        // With the price arm inactive the request was already said lost, above.
        const mesmoPedido = armas.preco.ativa && runServeOPedidoDePrecoLi(lido.run, tarefa);
        const perdido =
          armas.preco.ativa &&
          !mesmoPedido &&
          registrarPedidoDePrecoPerdidoLi(
            deps,
            tarefa,
            CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.outraExecucao,
            emCurso,
          );
        if (!perdido) {
          deps.logger.info(`${TAG} outra execução em curso — esta não começa`, {
            ...ids,
            emCurso,
            ...(mesmoPedido ? { mesmoPedido: true } : {}),
          });
        }
        if (perdido) {
          await anotarPedidoDePrecoLi(db, deps, pedido, {
            descarteCausa: CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.outraExecucao,
            descarteEmCurso: emCurso,
          });
        } else if (mesmoPedido) {
          await anotarPedidoDePrecoLi(db, deps, pedido, { atendidaPorExecucaoId: emCurso });
        }
        return { kind: 'ocupado' };
      }
      case 'adiar':
        throw new LiReconcileEstoqueAdiadoError(tarefa.execucaoId);
      case 'continuacao':
        try {
          return await repararContinuacao(db, tarefa, lido, decisao.seq, deps);
        } catch (err) {
          if (deps.tentativa < TASK_MAX_ATTEMPTS - 1) throw err;
          return repararNaUltimaTentativaLi(db, tarefa, decisao.seq, err, deps);
        }
      case 'revisao':
        await pedirRevisaoLi(lido.run?.contadores ?? {}, tarefa, deps);
        return { kind: 'revisao' };
      case 'executar':
        if (lido.versao === null) return { kind: 'nada' };
        estado = {
          execucaoId: tarefa.execucaoId,
          seq: tarefa.seq,
          versaoRun: lido.versao,
          runEsperado: lido.dados,
        };
        break;
      case 'assumir': {
        if (decisao.abandonada !== null) {
          const linha = `${TAG} execução anterior abandonada — esta assume`;
          const meta = {
            ...ids,
            motivo: decisao.abandonada,
            anterior: lido.run?.execucaoId ?? null,
          };
          if (decisao.abandonada === 'fora-do-formato') deps.logger.error(linha, meta);
          else deps.logger.warn(linha, meta);
        }
        const doRun = await contasDoRunLi(db, deps, tarefa.execucaoId, armas.estoque.ativa);
        const raizes = doRun.raizes;
        const preco = await precoDaTomadaLi(db, tarefa, lido, armas, doRun);
        let tomada: ResultadoAssumirLi;
        try {
          tomada = await assumirLeaseReconcileLi(db, {
            lido,
            tarefa,
            agoraMs: deps.agoraMs(),
            raizes,
            ...(armas.estoque.ativa ? {} : { escreverRaizesEstoque: false }),
            ...(preco === null ? {} : { preco }),
          });
        } catch (err) {
          // A take that LANDED behind its error holds the lease with no slice running.
          if (deps.tentativa >= TASK_MAX_ATTEMPTS - 1) {
            await liberarAntesDeFalharLi(db, tarefa, err, deps);
          }
          throw err;
        }
        if (tomada.tipo === 'perdido') {
          tomadas += 1;
          if (tomadas >= MAX_TENTATIVAS_ASSUMIR_LI) {
            throw new LiReconcileEstoqueConcorrenteError(tarefa.execucaoId, tarefa.seq);
          }
          lido = await lerRunReconcileLi(db);
          break;
        }
        if (raizes.length === 0) {
          deps.logger.info(`${TAG} nenhuma conta com depósito — execução encerrada`, ids);
          if (armas.preco.ativa) {
            registrarPedidoDePrecoPerdidoLi(
              deps,
              tarefa,
              CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.contaForaDaExecucao,
              null,
            );
            await anotarPedidoDePrecoLi(db, deps, pedido, {
              descarteCausa: CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.contaForaDaExecucao,
            });
          }
          return { kind: 'sem-contas' };
        }
        estado = tomada.estado;
        deps.logger.info(`${TAG} execução iniciada`, {
          ...ids,
          contas: raizes.length,
          ...(armas.preco.ativa ? { precificadas: preco?.raizes.length ?? 0 } : {}),
        });
        const servido = registrarTomadaDePrecoLi(deps, tarefa, armas, doRun, preco);
        if (armas.preco.ativa) {
          await anotarPedidoDePrecoLi(
            db,
            deps,
            pedido,
            servido
              ? { iniciadaEmMs: runDoEstado(estado).iniciadoEmMs ?? null }
              : { descarteCausa: CAUSA_PEDIDO_DE_PRECO_PERDIDO_LI.contaForaDaExecucao },
          );
        }
        break;
      }
    }
  }

  const rastro: RastroDoSliceLi = {
    patchDoFim: null,
    atrasoDoFim: ATRASO_CONTINUACAO_IMPORTACAO_LI_S,
  };
  try {
    return await executarSliceLi(db, tarefa, estado, deps, rastro, armas);
  } catch (err) {
    if (deps.tentativa < TASK_MAX_ATTEMPTS - 1) throw err;
    if (!retentavel(err)) {
      // Loud — rethrown — but never left holding the lease (module header, "Failures").
      await liberarAntesDeFalharLi(db, tarefa, err, deps);
      throw err;
    }
    return encerrarNaUltimaTentativaLi(db, tarefa, rastro, deps);
  }
}

/**
 * The queue's LAST attempt is about to rethrow `err` (module header, "Failures"): a run still at
 * `seq` (this task's, unless the repair's) with the lease held is released first, from a FRESH
 * read — ONE ERROR with the error's class only, `falha-nao-retentavel` for a coding bug,
 * `tentativas-esgotadas` for a take a retry could have changed. The caller rethrows the ORIGINAL
 * error whatever happens here; a Firestore failure of this release is left to the lease's expiry.
 */
async function liberarAntesDeFalharLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  err: unknown,
  deps: DepsReconcileEstoqueLi,
  seq = tarefa.seq,
): Promise<void> {
  try {
    await soltarNaUltimaTentativaLi(
      db,
      tarefa,
      await lerRunReconcileLi(db),
      seq,
      deps,
      'falha na última tentativa — a execução soltou a vez',
      {
        motivo: retentavel(err) ? 'tentativas-esgotadas' : 'falha-nao-retentavel',
        classe: classeDoErroLi(err),
      },
    );
  } catch (falha) {
    if (isGrpcStatusError(falha) || falha instanceof LiReconcileEstoqueConcorrenteError) return;
    throw falha;
  }
}

/**
 * A release on the queue's LAST attempt (module header, "Failures"), of `relido`'s run when it is
 * still this task's at `seq` with the lease held. Only once the release LANDED: ONE ERROR (`linha`,
 * `meta`, and the conta of the run's "Atualizar preços" request when it carries one: no later run
 * takes that request over), then the re-run its counters name (`pedirRevisaoLi`: a depósito one
 * first, else a `retabela`) — after, so the re-run's first slice never meets this lease. `false`
 * when the run is not this task's at `seq`, or another dispatch won the release (`parar`): nothing
 * released, logged or asked.
 */
async function soltarNaUltimaTentativaLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  relido: RunLidoLi,
  seq: number,
  deps: DepsReconcileEstoqueLi,
  linha: string,
  meta: Readonly<Record<string, unknown>>,
): Promise<boolean> {
  const run = relido.run;
  if (
    run === null ||
    relido.versao === null ||
    run.execucaoId !== tarefa.execucaoId ||
    run.seq !== seq ||
    run.emExecucaoAteMs === 0
  ) {
    return false;
  }
  const estado: EstadoEscritaReconcileLi = {
    execucaoId: tarefa.execucaoId,
    seq,
    versaoRun: relido.versao,
    runEsperado: relido.dados,
  };
  if (!(await liberar(db, estado, seq))) return false;
  const pedido = precoSolicitadoDoRunLi(run);
  deps.logger.error(`${TAG} ${linha}`, {
    execucaoId: tarefa.execucaoId,
    seq,
    fase: run.fase,
    ...(pedido === null ? {} : { precoSolicitadoConta: pedido.contaId }),
    ...meta,
  });
  await anotarFalhaDoPedidoLi(db, deps, tarefa.execucaoId, pedido?.contaId ?? null);
  await pedirRevisaoLi(run.contadores, tarefa, deps);
  return true;
}

/** The run was released before its end: its "Atualizar preços" request, when it has one, stops here. */
async function anotarFalhaDoPedidoLi(
  db: Firestore,
  deps: DepsReconcileEstoqueLi,
  execucaoId: string,
  contaId: string | null,
): Promise<void> {
  await anotarPedidoDePrecoLi(db, deps, { execucaoId, contaId }, { falhouEmMs: deps.agoraMs() });
}

/** A hand-off of the run at `seq` failed transiently on the queue's LAST attempt: released. */
async function soltarAposPassagemLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  relido: RunLidoLi,
  seq: number,
  deps: DepsReconcileEstoqueLi,
): Promise<ResultadoReconcileLi> {
  const solto = await soltarNaUltimaTentativaLi(
    db,
    tarefa,
    relido,
    seq,
    deps,
    'tentativas esgotadas na passagem — a execução soltou a vez',
    { motivo: 'tentativas-esgotadas' },
  );
  return { kind: solto ? 'tentativas-esgotadas' : 'parado' };
}

/**
 * The repair's hand-off of the stored `seq` (this task's + 1) failed on the queue's LAST attempt
 * (module header, "Failures"): a transient Cloud Tasks failure releases the run, from a FRESH
 * read; a coding bug releases it too and is rethrown; anything else (a Firestore failure of the
 * closed valve's own release) is rethrown, the lease left to its expiry.
 */
async function repararNaUltimaTentativaLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  seq: number,
  err: unknown,
  deps: DepsReconcileEstoqueLi,
): Promise<ResultadoReconcileLi> {
  if (err instanceof LiTarefasTransitoriasError) {
    return soltarAposPassagemLi(db, tarefa, await lerRunReconcileLi(db), seq, deps);
  }
  if (!retentavel(err)) await liberarAntesDeFalharLi(db, tarefa, err, deps, seq);
  throw err;
}

/** The class name of a failure, for its log line (never its message). */
function classeDoErroLi(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const nome: unknown = Reflect.get(err, 'name');
  return typeof nome === 'string' && nome.length <= 100 ? nome : null;
}

/** The run as this slice left it, parsed (a bug if it does not parse: every write was checked). */
function runDoEstado(estado: EstadoEscritaReconcileLi): ReconcileEstoqueLojaIntegrada {
  return reconcileEstoqueLojaIntegradaSchema.parse({
    ...estado.runEsperado,
    proximoSlotMs: null,
  });
}

/** A per-conta state the end-of-slice batch writes: the stock one or the price one. */
interface EstadoQueGravaLi {
  escritas(): EscritaSincLi[];
  gravado(versoes: ReadonlyMap<string, Timestamp | null>): void;
}

/**
 * The per-conta writes of one checkpoint (module header, step 6, "The checkpoint's batches"):
 * `divisiveis` may ride an earlier batch, `finais` ride the LAST one with the run document's patch.
 */
export interface EscritasDoCheckpointLi {
  readonly divisiveis: readonly EscritaSincLi[];
  readonly finais: readonly EscritaSincLi[];
}

/**
 * The batches of one checkpoint (module header, step 6, "The checkpoint's batches"). Pure. While
 * the writes left exceed one batch ({@link MAX_ESCRITAS_LOTE_RECONCILE_LI}), the FRONT of
 * `divisiveis` goes ahead, at most that many at a time; the LAST batch is what `divisiveis` has
 * left, then EVERY one of `finais`, so it never carries more than that bound either — beside the
 * run document's patch, 401 writes at most. With no `finais` these are exactly the stock-only
 * batches. More `finais` than one batch holds — over 400 priced contas, whose take alone would be
 * one batch of over 400 price roots — is a `RangeError`: loud, never a silent split.
 */
export function lotesDoCheckpointLi(escritas: EscritasDoCheckpointLi): {
  readonly antes: readonly (readonly EscritaSincLi[])[];
  readonly ultimo: readonly EscritaSincLi[];
} {
  if (escritas.finais.length > MAX_ESCRITAS_LOTE_RECONCILE_LI) {
    throw new RangeError('reconcile: raízes de preço demais para o último lote');
  }
  const resto = [...escritas.divisiveis];
  const antes: EscritaSincLi[][] = [];
  while (
    resto.length > 0 &&
    resto.length + escritas.finais.length > MAX_ESCRITAS_LOTE_RECONCILE_LI
  ) {
    antes.push(resto.splice(0, MAX_ESCRITAS_LOTE_RECONCILE_LI));
  }
  return { antes, ultimo: [...resto, ...escritas.finais] };
}

/** Steps 5 and 6 of the module header. */
async function executarSliceLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  estado: EstadoEscritaReconcileLi,
  deps: DepsReconcileEstoqueLi,
  rastro: RastroDoSliceLi,
  armas: ArmasDoSliceLi,
): Promise<ResultadoReconcileLi> {
  const ids = { execucaoId: tarefa.execucaoId, seq: tarefa.seq };
  const run = runDoEstado(estado);
  const valvula = armas.estoque.valvula;
  const orcamento = abrirOrcamentoReconcileLi(deps.agoraMs, deps.inicioMs);
  const orcamentoPreco = abrirOrcamentoPrecoReconcileLi(deps.agoraMs, deps.inicioMs);
  let fase: FaseReconcileEstoqueLi = run.fase ?? FASE_RECONCILE_ESTOQUE_LI.erp;
  let fasePreco: FaseReconcilePrecoLi | null = run.fasePreco ?? null;
  let walk: WalkReconcileEstoqueLi | null = run.walk;
  let idxConta = run.idxConta;
  const contadores: Record<string, number> = { ...run.contadores };
  const contar = (nome: string, n = 1): void => {
    if (n !== 0) contadores[nome] = (contadores[nome] ?? 0) + n;
  };
  const registrarMaximo = (nome: string, n: number): void => {
    if (n > (contadores[nome] ?? 0)) contadores[nome] = n;
  };
  const candidatos = new ListaCandidatosReconcileLi(run.candidatos, deps.orcamentoBytesCandidatos);

  // The arms the run carries (`armasReconcile.ts`), less what this slice finds inactive: an arm is
  // only ever DROPPED mid-run, with ONE line, and the run goes on with the other.
  const doTomado = armasDoRunLi(contadores);
  if (doTomado.estoque && !armas.estoque.ativa) {
    contadores[CONTADOR_ESTOQUE_FORA_DO_RUN_LI] = 1;
    if (valvula.modo !== MODO_LI.off) {
      deps.logger.error(`${TAG} teto de estoque ilegível — o estoque fica fora desta execução`, {
        ...ids,
        motivo: 'teto-invalido',
        variavel: TETO_ESTOQUE_ENV_LI,
      });
    } else {
      deps.logger.warn(
        `${TAG} braço parado — a válvula ou a configuração mudou durante a execução`,
        { ...ids, motivo: 'arma-parada' },
      );
    }
  }
  if (doTomado.preco && !armas.preco.ativa) {
    contadores[CONTADOR_PRECO_ABANDONADO_LI] = 1;
    deps.logger.warn(
      `${TAG_PRECO} braço parado — a válvula ou a configuração mudou durante a execução`,
      { ...ids, motivo: 'arma-parada' },
    );
  }
  const { estoque: comEstoque, preco: comPreco } = armasDoRunLi(contadores);
  // A run that ever carried the price arm writes `fasePreco` in every patch (so leaving a price
  // phase always clears it); one that never did writes exactly the stock-only patch.
  const escreveFasePreco =
    (run.contadores[CONTADOR_PRECO_NO_RUN_LI] ?? 0) > 0 || run.fasePreco != null;

  // Every per-conta state the slice loads, ONE copy per conta whichever phase loaded it: the
  // ERP phase loads them all at once, the store phase one conta at a time.
  const estados = new Map<string, EstadoContaReconcileLi>();
  if (fase === FASE_RECONCILE_ESTOQUE_LI.erp && comEstoque) {
    const todos = await carregarEstadosReconcileLi(db, tarefa.execucaoId, run.contas);
    if (todos === null) {
      deps.logger.warn(`${TAG} estado de conta de outra execução — o slice para`, ids);
      return { kind: 'parado' };
    }
    for (const [contaId, e] of todos) estados.set(contaId, e);
  }
  const contas = [...estados.values()].map((e) => e.conta);
  const mapas = new Map<string, MapaKitsMontadoLi>();
  const mapaDe = (e: EstadoContaReconcileLi): MapaKitsMontadoLi => {
    const memo = mapas.get(e.conta.contaId);
    if (memo !== undefined) return memo;
    const montado = montarMapaKitsLi(tarefa.execucaoId, e.entradas());
    mapas.set(e.conta.contaId, montado);
    return montado;
  };
  /** One conta's state, loaded once per slice whichever phase asks first. */
  const estadoDe = async (conta: {
    readonly idx: number;
    readonly contaId: string;
  }): Promise<EstadoContaReconcileLi | null> => {
    const carregado = estados.get(conta.contaId);
    if (carregado !== undefined) return carregado;
    const lidos = await carregarEstadosReconcileLi(
      db,
      tarefa.execucaoId,
      [conta.contaId],
      conta.idx,
    );
    const lido = lidos?.get(conta.contaId) ?? null;
    if (lido !== null) estados.set(conta.contaId, lido);
    return lido;
  };

  // The PRICE states (`estadoPrecoReconcile.ts`), loaded lazily and once per slice per conta: the
  // ERP phase loads every priced conta's root and buckets at once, the parents phase one conta at
  // a time, the end phase every remaining root at once. A conta absent from the map is not priced
  // by this run (another run's root, or none).
  const estadosPreco = new Map<string, EstadoContaPrecoLi>();
  const pedidasPreco = new Set<string>();
  const contasDoRun = run.contas.map((contaId, idx) => ({ idx, contaId }));
  const carregarPreco = async (
    pedidas: readonly { readonly idx: number; readonly contaId: string }[],
    baldes: BaldesDoCarregamentoPrecoLi,
  ): Promise<void> => {
    const faltam = pedidas.filter((c) => !pedidasPreco.has(c.contaId));
    if (faltam.length === 0) return;
    const lidos = await carregarEstadosPrecoLi(db, tarefa.execucaoId, faltam, { baldes });
    for (const c of faltam) pedidasPreco.add(c.contaId);
    for (const [contaId, e] of lidos) estadosPreco.set(contaId, e);
  };
  if (fase === FASE_RECONCILE_ESTOQUE_LI.erp && comPreco && (walk === null || !walk.concluida)) {
    await carregarPreco(contasDoRun, 'todos');
  }
  const contasPreco = () =>
    [...estadosPreco.values()].map((e) => e.conta).sort((a, b) => a.idx - b.idx);
  // The commit's price share and one price document's bound (`estadoPrecoReconcile.ts`, "The
  // commit's bytes"): the checkpoint's two bounds and the roots' hand-off weigh by the same two.
  const orcamentoLote = deps.orcamentoBytesPrecoLote ?? MAX_BYTES_PRECO_LOTE_RECONCILE_LI;
  const maximoDocumento =
    deps.orcamentoBytesDocumentoPreco ?? MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI;
  /**
   * The roots' hand-off (`estadoPrecoReconcile.ts`, "The commit's bytes"): whether one more unit
   * writing `contaId`'s root — a store-read unit (`leitura`), a queue unit that may rewrite the
   * memory (`memoria`), or the conta's end — fits this slice's commit beside what the slice holds
   * pending. A conta the slice asked for and found not priced by this run writes no price document.
   * Nothing is logged or counted, as for the time budget.
   */
  const raizCabeNoLote = (
    contaId: string,
    leitura: boolean,
    memoria = false,
    baldesDaUnidade = 0,
  ): boolean =>
    (pedidasPreco.has(contaId) && !estadosPreco.has(contaId)) ||
    cabeRaizNoLotePrecoLi(estadosPreco.values(), contaId, {
      orcamento: orcamentoLote,
      maximoDocumento,
      leitura,
      memoria,
      baldesDaUnidade,
    }).cabe;

  // The store phase, built when the slice reaches it.
  let faseLi: FaseLiReconcileLi | null = null;
  const faseLiDoSlice = (): FaseLiReconcileLi => {
    faseLi ??= new FaseLiReconcileLi({
      db,
      deps,
      execucaoId: tarefa.execucaoId,
      runIniciadoEmMs: run.iniciadoEmMs ?? 0,
      // Read and checked at the gate: never null while the stock arm is carried.
      teto: armas.estoque.teto ?? 0,
      orcamento,
      candidatos,
      contar,
      contador: (nome) => contadores[nome] ?? 0,
      estadoDe,
    });
    return faseLi;
  };
  // The queue phase, built when the slice reaches it.
  let fila: FilaReconcileLi | null = null;
  const filaDoSlice = (): FilaReconcileLi => {
    fila ??= new FilaReconcileLi({
      db,
      deps,
      execucaoId: tarefa.execucaoId,
      runIniciadoEmMs: run.iniciadoEmMs ?? 0,
      contas: run.contas,
      valvula,
      candidatos,
      orcamento,
      contar,
      contador: (nome) => contadores[nome] ?? 0,
      registrarMaximo,
      estadoDe,
    });
    return fila;
  };
  // The end phase, built when the slice reaches it; its conta roots ride the end-of-slice batch.
  const escritasDoFim: EscritaSincLi[] = [];
  let fim: FimReconcileLi | null = null;
  const fimDoSlice = (): FimReconcileLi => {
    fim ??= new FimReconcileLi({
      db,
      deps,
      execucaoId: tarefa.execucaoId,
      runIniciadoEmMs: run.iniciadoEmMs ?? 0,
      contas: run.contas,
      valvula,
      orcamento,
      contadores: () => contadores,
      escritas: escritasDoFim,
      estadoCarregado: (contaId) => estados.get(contaId),
    });
    return fim;
  };
  // The price arm's parents phase and end, built when the slice reaches them.
  let pais: PaisPrecoReconcileLi | null = null;
  const paisDoSlice = (): PaisPrecoReconcileLi => {
    pais ??= new PaisPrecoReconcileLi({ db, execucaoId: tarefa.execucaoId, logger: deps.logger });
    return pais;
  };
  /**
   * The price state of the conta at `idx`, the store read's, the queue phase's and the end's ONE
   * shared load: every remaining root in ONE `getAll` per slice. ⚠️ `carregarPreco` keeps the FIRST
   * mode a slice loaded a conta with: a conta loaded `'nenhum'` here has no buckets in memory for
   * the rest of the slice — the queue phase, which needs them, upgrades that same state to
   * `'todos'` in place (`completarBaldesPrecoLi`, inside `filaPrecoReconcile.ts`).
   */
  const estadoPrecoDe = async (idx: number): Promise<EstadoContaPrecoLi | null> => {
    await carregarPreco(contasDoRun.slice(idx), 'nenhum');
    return estadosPreco.get(run.contas[idx] ?? '') ?? null;
  };
  let fimPreco: FimPrecoReconcileLi | null = null;
  const fimPrecoDoSlice = (): FimPrecoReconcileLi => {
    fimPreco ??= new FimPrecoReconcileLi({
      db,
      deps,
      execucaoId: tarefa.execucaoId,
      runIniciadoEmMs: run.iniciadoEmMs ?? 0,
      contas: run.contas,
      valvula: armas.preco.valvula,
      pedido: precoSolicitadoDoRunLi(run),
      estadoDe: estadoPrecoDe,
    });
    return fimPreco;
  };
  // The price store read (PR 13-f2), built when the slice reaches it with a reader bound.
  let faseLiPreco: FaseLiPrecoReconcileLi | null = null;
  const faseLiPrecoDoSlice = (
    lerPrecos: NonNullable<DepsReconcileEstoqueLi['lerPrecosPorIdLi']>,
  ): FaseLiPrecoReconcileLi => {
    const forma = armas.preco.forma;
    // Read and checked at the gate: never null while the price arm is carried.
    if (forma === null) throw new TypeError('reconcile: braço de preço sem forma da limpeza');
    faseLiPreco ??= new FaseLiPrecoReconcileLi({
      db,
      deps: { ...deps, lerPrecosPorIdLi: lerPrecos },
      execucaoId: tarefa.execucaoId,
      inicioMs: deps.inicioMs,
      forma,
      // The run's own request may lower, and only for the conta it names.
      permitirBaixarDe: (contaId) => {
        const pedido = precoSolicitadoDoRunLi(run);
        return pedido !== null && pedido.contaId === contaId && pedido.permitirBaixar;
      },
      estadoDe: estadoPrecoDe,
      raizCabeNoLote: (contaId) => raizCabeNoLote(contaId, true),
    });
    return faseLiPreco;
  };
  // The price queue phase (PR 13-f3), built when the slice reaches it.
  let filaPreco: FilaPrecoReconcileLi | null = null;
  const filaPrecoDoSlice = (): FilaPrecoReconcileLi => {
    filaPreco ??= new FilaPrecoReconcileLi({
      db,
      deps,
      execucaoId: tarefa.execucaoId,
      runIniciadoEmMs: run.iniciadoEmMs ?? 0,
      contas: run.contas,
      valvula: armas.preco.valvula,
      pedido: precoSolicitadoDoRunLi(run),
      estadoDe: estadoPrecoDe,
      // A queue unit may rewrite the conta's memory: weighed as list-bearing when it holds one;
      // a start adds the buckets its in-transit flags will mark.
      raizCabeNoLote: (contaId, baldesDaUnidade) =>
        raizCabeNoLote(contaId, false, true, baldesDaUnidade),
      // A lone start whose flags could pass the share defers only the buckets that fit.
      folgaDoTransito: (contaId) =>
        folgaDoTransitoNoLotePrecoLi(estadosPreco.values(), contaId, {
          orcamento: orcamentoLote,
          maximoDocumento,
          leitura: false,
          memoria: true,
        }),
      cabe: (unidade) => cabeFilaPrecoReconcileLi(deps.agoraMs, deps.inicioMs, unidade),
      contarRun: contar,
      contadorRun: (nome) => contadores[nome] ?? 0,
      registrarMaximoRun: registrarMaximo,
    });
    return filaPreco;
  };

  /** The run document's fields as the slice leaves them, but `seq` and the lease. */
  const progresso = (): Record<string, unknown> => ({
    fase,
    walk,
    idxConta,
    contadores,
    ...(candidatos.sujo ? { candidatos: candidatos.lista() } : {}),
    ...(escreveFasePreco ? { fasePreco } : {}),
  });
  /**
   * The progress of the run's "Atualizar preços" request (`progressoPedidoPreco.ts`), one more write
   * of the checkpoint's LAST batch: so it says what the run document says, and a slice that lost the
   * lease says nothing. `null` for every run with no request: it writes exactly what it did.
   */
  const pedidoDoRun = escreveFasePreco ? precoSolicitadoDoRunLi(run) : null;
  const escritaDoPedido = (): EscritaSincLi | null => {
    if (pedidoDoRun === null) return null;
    const agoraMs = deps.agoraMs();
    const doPedido = { execucaoId: tarefa.execucaoId, contaId: pedidoDoRun.contaId };
    const progresso = progressoDoPedidoPrecoLi({
      fase,
      fasePreco,
      final,
      comPreco,
      modo: armas.preco.valvula.modo,
      iniciadaEmMs: run.iniciadoEmMs,
      vinculosLidos: contadores['vinculosLidos'] ?? 0,
      estado: estadosPreco.get(pedidoDoRun.contaId),
      ultimoEnvioPrevistoMs: filaPreco?.ultimoEnvioPrevistoMs ?? null,
      agoraMs,
    });
    try {
      const escrita = escritaDoAndamentoPrecoLi(db, doPedido, progresso, agoraMs);
      return escrita === null ? null : { tipo: 'mesclar', ...escrita };
    } catch (err) {
      // A progress this schema refuses costs the screen one update, never the checkpoint.
      if (!(err instanceof ZodError)) throw err;
      deps.logger.warn(LINHA_ANDAMENTO_NAO_SALVO_LI, { ...doPedido, erro: 'ZodError' });
      return null;
    }
  };
  /** Every per-conta state the slice holds: what its batches write. */
  const fontes = (): EstadoQueGravaLi[] => [...estados.values(), ...estadosPreco.values()];
  /**
   * What a checkpoint is about to write (module header, step 6), the price documents held to their
   * two byte bounds first (`estadoPrecoReconcile.ts`, "The commit's bytes"): a conta with ONE
   * document past the per-document bound, then a conta whose price writes do not fit the commit's
   * price share, loses its bucket writes and its price arm for the run — ONE ERROR each, counted
   * `armaFalhou` — and the stock writes ride the commit as they would without the price arm. The
   * second bound drops buckets only; the roots were held to the share before their units ran
   * (`raizCabeNoLote`). Split for the batches: the stock writes, the price BUCKETS, then `doFim`
   * may go ahead; every price ROOT rides the last batch.
   */
  const escritasDoLote = (doFim: readonly EscritaSincLi[] = []): EscritasDoCheckpointLi => {
    conterDocumentosPrecoLi(estadosPreco.values(), maximoDocumento, (e, maior) => {
      if (e.contador(CONTADOR_ARMA_FALHOU_LI) > 0) return;
      e.contar(CONTADOR_ARMA_FALHOU_LI);
      e.contar(CONTADOR_DOCUMENTO_PRECO_EXCEDIDO_LI);
      deps.logger.error(
        `${TAG_PRECO} documento de preço grande demais — a conta fica sem preço nesta execução`,
        {
          ...ids,
          contaId: e.conta.contaId,
          motivo: MOTIVO_DOCUMENTO_PRECO_EXCEDIDO_LI,
          documento: maior.documento,
          bytes: maior.bytes,
          limite: maximoDocumento,
        },
      );
    });
    conterBytesDoLotePrecoLi(estadosPreco.values(), orcamentoLote, (e, bytes) => {
      e.descartarBaldesPendentes();
      if (e.contador(CONTADOR_ARMA_FALHOU_LI) > 0) return;
      e.contar(CONTADOR_ARMA_FALHOU_LI);
      e.contar(CONTADOR_LOTE_PRECO_EXCEDIDO_LI);
      deps.logger.error(
        `${TAG_PRECO} estado de preço grande demais para o lote — a conta fica sem preço nesta execução`,
        { ...ids, contaId: e.conta.contaId, motivo: MOTIVO_LOTE_PRECO_EXCEDIDO_LI, bytes },
      );
    });
    const precos = [...estadosPreco.values()];
    const progressoDoPedido = escritaDoPedido();
    return {
      divisiveis: [
        ...[...estados.values()].flatMap((e) => e.escritas()),
        ...precos.flatMap((e) => e.escritasDosBaldes()),
        ...doFim,
      ],
      finais: [
        ...precos.flatMap((e) => e.escritasDaRaiz()),
        ...(progressoDoPedido === null ? [] : [progressoDoPedido]),
      ],
    };
  };
  /** After the stock arm's phases (or in their place): the price arm, or the end. */
  const depoisDoEstoque = (): void => {
    idxConta = 0;
    if (comPreco) {
      fase = FASE_RECONCILE_ESTOQUE_LI.fila;
      fasePreco = FASE_RECONCILE_PRECO_LI.paisPreco;
    } else {
      fase = FASE_RECONCILE_ESTOQUE_LI.fim;
      fasePreco = null;
    }
  };
  /** Into the end: `fasePreco` cleared in the SAME patch (a price phase only beside `fila`). */
  const paraOFim = (): void => {
    fase = FASE_RECONCILE_ESTOQUE_LI.fim;
    fasePreco = null;
    idxConta = 0;
  };
  /**
   * A price unit's failure (module header, "Failures"): a coding bug or a value off its schema is
   * CONTAINED — the conta's price arm ends for the run (`armaFalhou`), ONE ERROR — and so is a
   * failure a retry could change on the queue's LAST attempt; before it, the slice's progress is
   * checkpointed at the SAME `seq` and the caller rethrows the ORIGINAL error (`checkpoint: false`
   * — the end phase — rethrows with none, as the stock end does). Anything else the caller
   * rethrows as is (`relancar`). A price failure never releases the lease. `e` is the conta's
   * state when the unit had loaded it; `undefined` when the load of that state is what failed —
   * the same rule then, logged with nothing to count it on (the conta's root keeps no
   * `paisConcluido`, so its end decides no aviso).
   */
  const falhaDoPreco = async (
    err: unknown,
    faseDaFalha: string,
    contaId: string,
    e: EstadoContaPrecoLi | undefined,
    checkpoint: boolean,
  ): Promise<'contida' | 'parado' | 'relancar'> => {
    const meta = { ...ids, fase: faseDaFalha, contaId, classe: classeDaFalhaLi(err) };
    if (falhaContidaDoPrecoLi(err)) {
      e?.contar(CONTADOR_ARMA_FALHOU_LI);
      deps.logger.error(
        `${TAG_PRECO} falha no braço de preço — a conta fica sem preço nesta execução`,
        { ...meta, motivo: MOTIVO_ARMA_PRECO_FALHOU_LI },
      );
      return 'contida';
    }
    if (!retentavel(err)) return 'relancar';
    if (deps.tentativa >= TASK_MAX_ATTEMPTS - 1) {
      e?.contar('tentativasEsgotadas');
      deps.logger.error(
        `${TAG_PRECO} tentativas esgotadas no braço de preço — a conta fica sem preço nesta execução`,
        { ...meta, motivo: 'tentativas-esgotadas' },
      );
      return 'contida';
    }
    if (checkpoint) {
      const parado = await gravarProgressoAntesDaFalhaLi(
        db,
        estado,
        progresso(),
        escritasDoLote(),
        fontes(),
        deps.agoraMs,
      );
      if (parado) return 'parado';
    }
    return 'relancar';
  };

  /**
   * The release's tabela check (module header, step 6): the tabelas this run fixed — from the
   * states this slice loaded, and for the contas it did not ask for, from their price roots (ONE
   * masked `getAll`) — against the release's listing. A conta this slice asked for and found not
   * priced by the run is absent: the run did not price it. A coding bug or a schema refusal is
   * contained (ONE ERROR, no NEW stamp recorded: one the queue phase stored still asks), as is a
   * failure a retry may change on the queue's last attempt; before it, that failure is rethrown
   * with no checkpoint (module header, "Failures").
   */
  const revisaoDeTabelaNaLiberacao = async (
    listar: () => Promise<ContasLojaIntegrada>,
  ): Promise<number> => {
    try {
      const fixadas = new Map<string, TabelasPrecoLi>();
      const resto: string[] = [];
      for (const contaId of run.contas) {
        const e = estadosPreco.get(contaId);
        if (e !== undefined) fixadas.set(contaId, e.conta.tabelas);
        else if (!pedidasPreco.has(contaId)) resto.push(contaId);
      }
      for (const [contaId, t] of await tabelasFixadasDoRunLi(db, tarefa.execucaoId, resto)) {
        fixadas.set(contaId, t);
      }
      return await revisaoDeTabelaNaLiberacaoLi(db, {
        fixadas,
        runIniciadoEmMs: run.iniciadoEmMs ?? 0,
        listar,
      });
    } catch (err) {
      const meta = { ...ids, fase: FASE_RECONCILE_ESTOQUE_LI.fim, classe: classeDaFalhaLi(err) };
      if (falhaContidaDoPrecoLi(err)) {
        deps.logger.error(
          `${TAG_PRECO} revisão das tabelas falhou — nenhuma revisão nova registrada`,
          { ...meta, motivo: MOTIVO_ARMA_PRECO_FALHOU_LI },
        );
        return 0;
      }
      if (retentavel(err) && deps.tentativa >= TASK_MAX_ATTEMPTS - 1) {
        deps.logger.error(
          `${TAG_PRECO} tentativas esgotadas na revisão das tabelas — nenhuma revisão nova registrada`,
          { ...meta, motivo: 'tentativas-esgotadas' },
        );
        return 0;
      }
      throw err;
    }
  };

  let final = false;
  let atraso = ATRASO_CONTINUACAO_IMPORTACAO_LI_S;
  maquina: for (;;) {
    if (fase === FASE_RECONCILE_ESTOQUE_LI.erp) {
      if (walk === null || !walk.concluida) {
        // Neither arm left (both dropped): nothing to walk for.
        if (!comEstoque && !comPreco) {
          paraOFim();
          continue;
        }
        if (!orcamento.cabe(UNIDADE_RECONCILE_LI.erp)) break;
        const pagina = await lerPaginaCaminhadaLi(
          db,
          walk?.ultimoDocPath ?? null,
          deps.tamanhoPaginaCaminhada ?? TAMANHO_PAGINA_CAMINHADA_LI,
        );
        const global = new Map<string, number>();
        const { porContaEstoque: porConta } = await avaliarPaginaReconcileLi(db, pagina.grupos, {
          estoque: comEstoque ? { contas, estados } : null,
          preco: comPreco
            ? {
                contas: contasPreco(),
                estados: estadosPreco,
                ...(deps.armaPrecoDePaginaLi === undefined
                  ? {}
                  : { arma: deps.armaPrecoDePaginaLi }),
              }
            : null,
          global,
          logger: deps.logger,
          execucaoId: tarefa.execucaoId,
        });
        for (const [nome, n] of global) contar(nome, n);
        for (const conta of contas) {
          for (const [nome, n] of porConta.get(conta.contaId) ?? []) {
            contar(nomeDoContadorDaContaLi(conta.idx, nome), n);
          }
        }
        contar('paginasErp');
        contar('vinculosLidos', pagina.lidos);
        contar('vinculosIgnorados', pagina.ignorados);
        walk = { ultimoDocPath: pagina.ultimoDocPath, concluida: pagina.concluida };
        if (pagina.concluida) {
          for (const e of estados.values()) {
            e.atualizarExecucao({
              mapa: { etapa: ETAPA_MAPA_ESTOQUE_LI.escrita, ultimoComponenteId: null },
            });
          }
          idxConta = 0;
        }
        continue;
      }
      const conta = contas[idxConta];
      if (conta !== undefined) {
        if (!orcamento.cabe(UNIDADE_RECONCILE_LI.mapa)) break;
        const e = estados.get(conta.contaId);
        if (e === undefined) throw new TypeError('reconcile: conta sem estado carregado');
        const unidade = await unidadeDoMapaLi(db, tarefa, estado, e, mapaDe, deps);
        if (unidade.parado) return { kind: 'parado' };
        for (const [nome, n] of unidade.contadores) {
          contar(nomeDoContadorDaContaLi(conta.idx, nome), n);
        }
        if (unidade.feito) idxConta += 1;
        continue;
      }
      if (!comEstoque) {
        depoisDoEstoque();
        continue;
      }
      fase = FASE_RECONCILE_ESTOQUE_LI.li;
      idxConta = 0;
      continue;
    }
    if (fase === FASE_RECONCILE_ESTOQUE_LI.li) {
      if (!comEstoque) {
        depoisDoEstoque();
        continue;
      }
      const contaId = run.contas[idxConta];
      if (contaId === undefined) {
        fase = FASE_RECONCILE_ESTOQUE_LI.fila;
        continue;
      }
      const passo = await faseLiDoSlice().unidade({ idx: idxConta, contaId });
      switch (passo.tipo) {
        case 'unidade':
          continue maquina;
        case 'conta-encerrada':
          idxConta += 1;
          continue maquina;
        case 'sem-orcamento':
          break maquina;
        case 'pausa':
          atraso = ATRASO_PAUSA_429_IMPORTACAO_LI_S;
          break maquina;
        case 'parado':
          deps.logger.warn(`${TAG} estado de conta de outra execução — o slice para`, ids);
          return { kind: 'parado' };
        case 'falha': {
          // What the slice completed is kept, at the SAME seq; then the ORIGINAL error.
          const parado = await gravarProgressoAntesDaFalhaLi(
            db,
            estado,
            progresso(),
            escritasDoLote(),
            fontes(),
            deps.agoraMs,
          );
          if (parado) return { kind: 'parado' };
          throw passo.erro;
        }
      }
    }
    if (fase === FASE_RECONCILE_ESTOQUE_LI.fila && fasePreco === null) {
      if (!comEstoque) {
        depoisDoEstoque();
        continue;
      }
      const passo = await filaDoSlice().unidade();
      switch (passo.tipo) {
        case 'unidade':
          continue maquina;
        case 'concluida':
          if (comPreco) {
            // Its candidates are gone: `fase` stays `fila` beside the price phase.
            fasePreco = FASE_RECONCILE_PRECO_LI.paisPreco;
            idxConta = 0;
          } else {
            fase = FASE_RECONCILE_ESTOQUE_LI.fim;
            idxConta = 0;
          }
          continue maquina;
        case 'sem-orcamento':
          break maquina;
        case 'parado':
          deps.logger.warn(`${TAG} estado de conta de outra execução — o slice para`, ids);
          return { kind: 'parado' };
        case 'falha': {
          // What was enqueued leaves the stored list, at the SAME seq; then the ORIGINAL error.
          const parado = await gravarProgressoAntesDaFalhaLi(
            db,
            estado,
            progresso(),
            escritasDoLote(),
            fontes(),
            deps.agoraMs,
          );
          if (parado) return { kind: 'parado' };
          throw passo.erro;
        }
      }
    }
    if (
      fase === FASE_RECONCILE_ESTOQUE_LI.fila &&
      comPreco &&
      fasePreco === FASE_RECONCILE_PRECO_LI.liPreco
    ) {
      // The price store read (PR 13-f2). FIRST, before any read or budget check: no reader bound
      // ⇒ nothing read from the store, and the end as before it existed.
      const lerPrecos = deps.lerPrecosPorIdLi;
      if (lerPrecos === undefined) {
        deps.logger.warn(
          `${TAG_PRECO} leitor de preços ausente — a loja não é lida nesta execução`,
          {
            ...ids,
            motivo: MOTIVO_LEITURA_PRECO_LI.leitorAusente,
          },
        );
        paraOFim();
        continue;
      }
      const contaId = run.contas[idxConta];
      if (contaId === undefined) {
        // Every conta's store read is over: the price queue phase (PR 13-f3).
        fasePreco = FASE_RECONCILE_PRECO_LI.filaPreco;
        idxConta = 0;
        continue;
      }
      let passo: PassoFaseLiPrecoLi;
      try {
        passo = await faseLiPrecoDoSlice(lerPrecos).unidade({ idx: idxConta, contaId });
      } catch (err) {
        const desfecho = await falhaDoPreco(
          err,
          FASE_RECONCILE_PRECO_LI.liPreco,
          contaId,
          estadosPreco.get(contaId),
          true,
        );
        if (desfecho === 'relancar') throw err;
        if (desfecho === 'parado') return { kind: 'parado' };
        passo = { tipo: 'conta-encerrada' };
      }
      switch (passo.tipo) {
        case 'unidade':
          continue maquina;
        case 'conta-encerrada':
          idxConta += 1;
          continue maquina;
        case 'sem-orcamento':
          break maquina;
        case 'pausa':
          atraso = ATRASO_PAUSA_429_IMPORTACAO_LI_S;
          break maquina;
        case 'falha': {
          // What the slice completed is kept, at the SAME seq; then the ORIGINAL error.
          const parado = await gravarProgressoAntesDaFalhaLi(
            db,
            estado,
            progresso(),
            escritasDoLote(),
            fontes(),
            deps.agoraMs,
          );
          if (parado) return { kind: 'parado' };
          throw passo.erro;
        }
      }
    }
    if (
      fase === FASE_RECONCILE_ESTOQUE_LI.fila &&
      comPreco &&
      fasePreco === FASE_RECONCILE_PRECO_LI.filaPreco
    ) {
      // The price queue phase (PR 13-f3): per priced conta, one unit at a time.
      const contaId = run.contas[idxConta];
      if (contaId === undefined) {
        paraOFim();
        continue;
      }
      let passo: PassoFilaPrecoLi;
      try {
        passo = await filaPrecoDoSlice().unidade({ idx: idxConta, contaId });
      } catch (err) {
        const desfecho = await falhaDoPreco(
          err,
          FASE_RECONCILE_PRECO_LI.filaPreco,
          contaId,
          estadosPreco.get(contaId),
          true,
        );
        if (desfecho === 'relancar') throw err;
        if (desfecho === 'parado') return { kind: 'parado' };
        passo = { tipo: 'conta-encerrada' };
      }
      switch (passo.tipo) {
        case 'unidade':
          continue maquina;
        case 'conta-encerrada':
          idxConta += 1;
          continue maquina;
        case 'sem-orcamento':
        case 'passagem':
          break maquina;
        case 'falha': {
          // What the slice completed is kept, at the SAME seq; then the ORIGINAL error.
          const parado = await gravarProgressoAntesDaFalhaLi(
            db,
            estado,
            progresso(),
            escritasDoLote(),
            fontes(),
            deps.agoraMs,
          );
          if (parado) return { kind: 'parado' };
          throw passo.erro;
        }
      }
    }
    if (fase === FASE_RECONCILE_ESTOQUE_LI.fila) {
      // The price arm's parents phase (step 13); after it the store read, the queue, then the end.
      // Any other price phase met here — one the arm dropped, or an older build's — is the end.
      if (!comPreco || fasePreco !== FASE_RECONCILE_PRECO_LI.paisPreco) {
        paraOFim();
        continue;
      }
      const contaId = run.contas[idxConta];
      if (contaId === undefined) {
        fasePreco = FASE_RECONCILE_PRECO_LI.liPreco;
        idxConta = 0;
        continue;
      }
      if (!orcamentoPreco.cabe(UNIDADE_PRECO_RECONCILE_LI.paisPreco)) break;
      let passo: 'unidade' | 'conta-encerrada';
      try {
        // The load is the unit's too: its failure is the conta's, never the run's.
        await carregarPreco([{ idx: idxConta, contaId }], 'todos');
        const e = estadosPreco.get(contaId);
        // Not priced by this run, or its price arm already ended: nothing to do for it.
        passo =
          e === undefined || e.contador(CONTADOR_ARMA_FALHOU_LI) > 0
            ? 'conta-encerrada'
            : await paisDoSlice().unidade(e);
      } catch (err) {
        const desfecho = await falhaDoPreco(
          err,
          FASE_RECONCILE_PRECO_LI.paisPreco,
          contaId,
          estadosPreco.get(contaId),
          true,
        );
        if (desfecho === 'relancar') throw err;
        if (desfecho === 'parado') return { kind: 'parado' };
        passo = 'conta-encerrada';
      }
      if (passo === 'conta-encerrada') idxConta += 1;
      continue;
    }
    if (idxConta < run.contas.length) {
      // A conta's two ends never split across slices: both fit — in time, and the price end's root
      // in the commit's price share — or the slice hands off first, before the stock end.
      if (comPreco && !orcamentoPreco.cabe(UNIDADE_PRECO_RECONCILE_LI.fimComPreco)) break;
      if (comPreco && !raizCabeNoLote(run.contas[idxConta] ?? '', false)) break;
      if (comEstoque) {
        const passo = await fimDoSlice().unidade(idxConta);
        if (passo.tipo === 'sem-orcamento') break;
        if (passo.tipo === 'parado') {
          deps.logger.warn(`${TAG} estado de conta de outra execução — o slice para`, ids);
          return { kind: 'parado' };
        }
      }
      if (comPreco) {
        try {
          await fimPrecoDoSlice().unidade(idxConta);
        } catch (err) {
          const contaId = run.contas[idxConta] ?? '';
          const desfecho = await falhaDoPreco(
            err,
            FASE_RECONCILE_ESTOQUE_LI.fim,
            contaId,
            estadosPreco.get(contaId),
            false,
          );
          if (desfecho !== 'contida') throw err;
        }
      }
      idxConta += 1;
      continue;
    }
    final = true;
    break;
  }

  // The release's checks (module header, step 6): ONE listing, shared; stored in the release
  // patch's counters. The tabela check only while the run still carries price and no depósito
  // re-run is due (that one wins, and fixes the tabelas current at its take).
  let listagem: Promise<ContasLojaIntegrada> | undefined;
  const listarNaLiberacao = (): Promise<ContasLojaIntegrada> =>
    (listagem ??= listarContasLojaIntegrada(db));
  if (final && comEstoque) {
    registrarMaximo(
      CONTADOR_DEPOSITO_MUDOU_LI,
      await fimDoSlice().revisaoDeDeposito(listarNaLiberacao),
    );
  }
  if (
    final &&
    armasDoRunLi(contadores).preco &&
    (contadores[CONTADOR_DEPOSITO_MUDOU_LI] ?? 0) === 0
  ) {
    registrarMaximo(CONTADOR_TABELA_MUDOU_LI, await revisaoDeTabelaNaLiberacao(listarNaLiberacao));
  }

  // 6. The end-of-slice checkpoint (module header, "The checkpoint's batches"): per-conta
  // documents first when they exceed one batch — never a price root, which rides the last one.
  const { antes, ultimo } = lotesDoCheckpointLi(escritasDoLote(escritasDoFim));
  for (const parte of antes) {
    const r = await gravarLoteReconcileLi(
      db,
      estado,
      { emExecucaoAteMs: proximoLease(estado, deps.agoraMs()) },
      parte,
    );
    if (r.tipo === 'parar') return { kind: 'parado' };
    for (const e of fontes()) e.gravado(r.versoes);
  }
  const patchDoFim: Record<string, unknown> = {
    ...progresso(),
    seq: tarefa.seq + 1,
    ...(final
      ? { emExecucaoAteMs: 0, candidatos: [] }
      : { emExecucaoAteMs: proximoLease(estado, deps.agoraMs()) }),
  };
  rastro.patchDoFim = patchDoFim;
  rastro.atrasoDoFim = atraso;
  const r = await gravarLoteReconcileLi(db, estado, patchDoFim, ultimo);
  if (r.tipo === 'parar') return { kind: 'parado' };

  if (final) {
    deps.logger.info(`${TAG} execução encerrada`, { ...ids, ...contadores });
    await pedirRevisaoLi(contadores, tarefa, deps);
    return { kind: 'encerrado' };
  }
  return passarAdiante(db, tarefa, estado, tarefa.seq + 1, atraso, deps, fase, fasePreco);
}

/**
 * The progress checkpoint of a store-phase failure a retry may change (module header,
 * "Failures"): the run document at the SAME `seq` and every per-conta document the slice changed
 * (the price states too, step 13), in the end-of-slice checkpoint's batches — every price root in
 * the LAST one, with the run document's patch (module header, "The checkpoint's batches"). `true`
 * when the lease is no longer this slice's (it stops). A failure of this write itself —
 * Firestore's, or another dispatch of the slice — is left to the retry: the caller rethrows the
 * ORIGINAL error, and the retry resumes from the last checkpoint that landed.
 */
async function gravarProgressoAntesDaFalhaLi(
  db: Firestore,
  estado: EstadoEscritaReconcileLi,
  patch: Readonly<Record<string, unknown>>,
  escritas: EscritasDoCheckpointLi,
  estados: readonly EstadoQueGravaLi[],
  agoraMs: () => number,
): Promise<boolean> {
  try {
    const { antes, ultimo } = lotesDoCheckpointLi(escritas);
    for (const parte of antes) {
      const r = await gravarLoteReconcileLi(
        db,
        estado,
        { emExecucaoAteMs: proximoLease(estado, agoraMs()) },
        parte,
      );
      if (r.tipo === 'parar') return true;
      for (const e of estados) e.gravado(r.versoes);
    }
    const r = await gravarLoteReconcileLi(
      db,
      estado,
      { ...patch, emExecucaoAteMs: proximoLease(estado, agoraMs()) },
      ultimo,
    );
    return r.tipo === 'parar';
  } catch (err) {
    if (isGrpcStatusError(err) || err instanceof LiReconcileEstoqueConcorrenteError) return false;
    throw err;
  }
}

/** One unit of a conta's kits map (`mapaKitsReconcile.ts`). */
async function unidadeDoMapaLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  estado: EstadoEscritaReconcileLi,
  e: EstadoContaReconcileLi,
  mapaDe: (e: EstadoContaReconcileLi) => MapaKitsMontadoLi,
  deps: DepsReconcileEstoqueLi,
): Promise<{
  readonly parado: boolean;
  readonly feito: boolean;
  readonly contadores: ReadonlyMap<string, number>;
}> {
  const contadores = new Map<string, number>();
  const cursor = e.raiz.execucao.mapa ?? {
    etapa: ETAPA_MAPA_ESTOQUE_LI.escrita,
    ultimoComponenteId: null,
  };
  const contaId = e.conta.contaId;
  switch (cursor.etapa) {
    case ETAPA_MAPA_ESTOQUE_LI.escrita: {
      const mapa = mapaDe(e);
      const lote = proximoLoteDeEscritaDoMapaLi(db, contaId, mapa, cursor.ultimoComponenteId);
      if (lote.componentes === 0) {
        e.atualizarExecucao({
          mapa: {
            etapa: ETAPA_MAPA_ESTOQUE_LI.varredura,
            ultimoComponenteId: cursor.ultimoComponenteId,
          },
        });
        contadores.set('componentesNoMapa', mapa.componentes.size);
        contadores.set('kitsNoMapa', mapa.kits);
        contadores.set('kitsForaDoMapa', mapa.kitsSemComposicao);
        return { parado: false, feito: false, contadores };
      }
      const r = await gravarLoteReconcileLi(
        db,
        estado,
        { emExecucaoAteMs: proximoLease(estado, deps.agoraMs()) },
        lote.escritas,
      );
      if (r.tipo === 'parar') return { parado: true, feito: false, contadores };
      e.atualizarExecucao({
        mapa: { etapa: ETAPA_MAPA_ESTOQUE_LI.escrita, ultimoComponenteId: lote.ultimoComponenteId },
      });
      return { parado: false, feito: false, contadores };
    }
    case ETAPA_MAPA_ESTOQUE_LI.varredura: {
      const apagar = await proximoLoteDeVarreduraDoMapaLi(db, contaId, tarefa.execucaoId);
      if (apagar.length === 0) {
        e.atualizarExecucao({
          mapa: {
            etapa: ETAPA_MAPA_ESTOQUE_LI.feito,
            ultimoComponenteId: cursor.ultimoComponenteId,
          },
        });
        deps.logger.info(`${TAG} mapa de kits da conta concluído`, {
          execucaoId: tarefa.execucaoId,
          contaId,
          ...histogramaDeKitsLi(mapaDe(e)),
        });
        return { parado: false, feito: true, contadores };
      }
      const r = await gravarLoteReconcileLi(
        db,
        estado,
        { emExecucaoAteMs: proximoLease(estado, deps.agoraMs()) },
        apagar,
      );
      if (r.tipo === 'parar') return { parado: true, feito: false, contadores };
      contadores.set('mapaVarridos', apagar.length);
      return { parado: false, feito: false, contadores };
    }
    case ETAPA_MAPA_ESTOQUE_LI.feito:
      return { parado: false, feito: true, contadores };
  }
}

/**
 * The ONE re-run a released run asks for (module header, step 6): a depósito change first — its
 * full run carries the price arm too and fixes the tabelas current at its take — else a tabela
 * re-point while the run still carries price. Never both: the second would only meet the first's
 * lease.
 */
async function pedirRevisaoLi(
  contadores: Readonly<Record<string, number>>,
  tarefa: TarefaReconcileEstoqueLi,
  deps: DepsReconcileEstoqueLi,
): Promise<void> {
  const deposito = contadores[CONTADOR_DEPOSITO_MUDOU_LI] ?? 0;
  if (deposito > 0) {
    await pedirRevisaoDeDepositoLi(deposito, tarefa, deps);
    return;
  }
  const tabela = contadores[CONTADOR_TABELA_MUDOU_LI] ?? 0;
  if (tabela > 0 && armasDoRunLi(contadores).preco) {
    await pedirRevisaoDeTabelaLi(tabela, tarefa, deps);
  }
}

/**
 * After the release: ONE new full run when a conta's depósito moved while this one ran (module
 * header, step 6) — named after the conta document's update time, so a retried enqueue collides.
 * Never rethrown: the run is already released, so a retry would only find it done; the next
 * nightly run covers a lost one.
 */
async function pedirRevisaoDeDepositoLi(
  versaoUs: number,
  tarefa: TarefaReconcileEstoqueLi,
  deps: DepsReconcileEstoqueLi,
): Promise<void> {
  if (versaoUs <= 0) return;
  const execucaoId = idExecucaoRedepositoLi(versaoUs);
  const meta = { execucaoId: tarefa.execucaoId, novaExecucaoId: execucaoId };
  try {
    await deps
      .agendador()
      .enfileirar({ tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId, seq: 0 }, { atrasoS: 0 });
  } catch (err) {
    if (err instanceof LiTarefasDesligadasError) {
      deps.logger.warn(
        `${TAG} depósito mudou — tarefas desligadas, nova execução não enfileirada`,
        meta,
      );
      return;
    }
    if (err instanceof LiTarefasTransitoriasError) {
      deps.logger.error(`${TAG} depósito mudou — nova execução não enfileirada`, {
        ...meta,
        motivo: 'revisao-nao-enfileirada',
      });
      return;
    }
    throw err;
  }
  deps.logger.info(`${TAG} depósito mudou durante a execução — nova execução enfileirada`, meta);
}

/**
 * After the release: ONE new full run when a conta's tabelas were re-pointed while this one ran
 * and no depósito re-run was due (module header, step 6) — named after the newest conta update
 * time the run recorded, so a retried enqueue collides. {@link pedirRevisaoDeDepositoLi}'s twin,
 * failure for failure: never rethrown for a queue failure, since the run is already released.
 */
async function pedirRevisaoDeTabelaLi(
  versaoUs: number,
  tarefa: TarefaReconcileEstoqueLi,
  deps: DepsReconcileEstoqueLi,
): Promise<void> {
  const execucaoId = idExecucaoRetabelaLi(versaoUs);
  const meta = { execucaoId: tarefa.execucaoId, novaExecucaoId: execucaoId };
  try {
    await deps
      .agendador()
      .enfileirar({ tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId, seq: 0 }, { atrasoS: 0 });
  } catch (err) {
    if (err instanceof LiTarefasDesligadasError) {
      deps.logger.warn(
        `${TAG_PRECO} tabela mudou — tarefas desligadas, nova execução não enfileirada`,
        meta,
      );
      return;
    }
    if (err instanceof LiTarefasTransitoriasError) {
      deps.logger.error(`${TAG_PRECO} tabela mudou — nova execução não enfileirada`, {
        ...meta,
        motivo: 'revisao-nao-enfileirada',
      });
      return;
    }
    throw err;
  }
  deps.logger.info(
    `${TAG_PRECO} tabela mudou durante a execução — nova execução enfileirada`,
    meta,
  );
}

/**
 * The named successor `(execucaoId, seq)` after `atrasoS`. The closed valve releases the lease
 * (module header, "Failures"); a transient failure is rethrown, and the retry's continuation check
 * repairs it.
 */
async function passarAdiante(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  estado: EstadoEscritaReconcileLi,
  seq: number,
  atrasoS: number,
  deps: DepsReconcileEstoqueLi,
  fase: FaseReconcileEstoqueLi,
  fasePreco: FaseReconcilePrecoLi | null = null,
): Promise<ResultadoReconcileLi> {
  try {
    await deps
      .agendador()
      .enfileirar(
        { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: tarefa.execucaoId, seq },
        { atrasoS },
      );
  } catch (err) {
    if (!(err instanceof LiTarefasDesligadasError)) throw err;
    // Like every release: logged only once it LANDED; another dispatch holding the run ⇒ `parado`.
    if (!(await liberar(db, { ...estado, seq }, seq))) return { kind: 'parado' };
    deps.logger.warn(`${TAG} tarefas desligadas — a execução solta a vez`, {
      execucaoId: tarefa.execucaoId,
      seq,
    });
    const pedido = precoSolicitadoDoRunLi(runDoEstado(estado));
    await anotarFalhaDoPedidoLi(db, deps, tarefa.execucaoId, pedido?.contaId ?? null);
    return { kind: 'tarefas-desligadas' };
  }
  return { kind: 'continua', fase, seq, ...(fasePreco === null ? {} : { fasePreco }) };
}

/**
 * Releases the lease of a run at `seq`: lease 0, `seq + 1`, no candidate. `true` when the release
 * LANDED; `false` when the lease is no longer this slice's (`parar`): nothing was released.
 */
async function liberar(
  db: Firestore,
  estado: EstadoEscritaReconcileLi,
  seq: number,
): Promise<boolean> {
  const r = await gravarLoteReconcileLi(db, estado, {
    emExecucaoAteMs: 0,
    seq: seq + 1,
    candidatos: [],
  });
  return r.tipo === 'gravado';
}

/** The repair (`continuacao`): the stored `seq`'s named task at the conservative 60 s, nothing else. */
async function repararContinuacao(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  lido: RunLidoLi,
  seq: number,
  deps: DepsReconcileEstoqueLi,
): Promise<ResultadoReconcileLi> {
  if (lido.versao === null) return { kind: 'nada' };
  const estado: EstadoEscritaReconcileLi = {
    execucaoId: tarefa.execucaoId,
    seq,
    versaoRun: lido.versao,
    runEsperado: lido.dados,
  };
  const r = await passarAdiante(
    db,
    tarefa,
    estado,
    seq,
    ATRASO_PAUSA_429_IMPORTACAO_LI_S,
    deps,
    lido.run?.fase ?? FASE_RECONCILE_ESTOQUE_LI.erp,
  );
  return r.kind === 'continua' ? { kind: 'continuacao', seq } : r;
}

/** The queue's last attempt (module header, "Failures"): answered from a fresh read. */
async function encerrarNaUltimaTentativaLi(
  db: Firestore,
  tarefa: TarefaReconcileEstoqueLi,
  rastro: RastroDoSliceLi,
  deps: DepsReconcileEstoqueLi,
): Promise<ResultadoReconcileLi> {
  const relido = await lerRunReconcileLi(db);
  const run = relido.run;
  if (run === null || relido.versao === null || run.execucaoId !== tarefa.execucaoId) {
    return { kind: 'parado' };
  }
  if (run.emExecucaoAteMs === 0) {
    // OUR release landed behind the error: what it asked for is asked again (the `revisao` repair).
    if (run.seq !== tarefa.seq + 1) return { kind: 'parado' };
    await pedirRevisaoLi(run.contadores, tarefa, deps);
    return { kind: 'revisao' };
  }
  if (run.seq === tarefa.seq) {
    const solto = await soltarNaUltimaTentativaLi(
      db,
      tarefa,
      relido,
      run.seq,
      deps,
      'tentativas esgotadas — a execução soltou a vez',
      { motivo: 'tentativas-esgotadas' },
    );
    return { kind: solto ? 'tentativas-esgotadas' : 'parado' };
  }
  if (run.seq !== tarefa.seq + 1) return { kind: 'parado' };
  // ONE seq ahead: ours (our end patch landed behind the error) with our delay, else a courtesy.
  const nosso = rastro.patchDoFim !== null && guardaOPatchLi(relido.dados, rastro.patchDoFim);
  const atraso = nosso ? rastro.atrasoDoFim : ATRASO_PAUSA_429_IMPORTACAO_LI_S;
  const estado: EstadoEscritaReconcileLi = {
    execucaoId: tarefa.execucaoId,
    seq: run.seq,
    versaoRun: relido.versao,
    runEsperado: relido.dados,
  };
  try {
    return await passarAdiante(
      db,
      tarefa,
      estado,
      run.seq,
      atraso,
      deps,
      run.fase ?? FASE_RECONCILE_ESTOQUE_LI.erp,
      run.fasePreco ?? null,
    );
  } catch (err) {
    if (!(err instanceof LiTarefasTransitoriasError)) throw err;
    // Released from the same read: the failed enqueue wrote nothing.
    return soltarAposPassagemLi(db, tarefa, relido, run.seq, deps);
  }
}

/** The queue line's fields of one slice: raw ids and the outcome, never a payload spread. */
export function camposDoRegistroDoReconcileLi(
  r: ResultadoReconcileLi,
  dados: unknown,
): Readonly<Record<string, string | number | null>> {
  const campo = (chave: string): string | number | null => {
    if (typeof dados !== 'object' || dados === null || !Object.hasOwn(dados, chave)) return null;
    const v: unknown = Reflect.get(dados, chave);
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    return typeof v === 'string' && v.length <= 100 ? v : null;
  };
  return {
    tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
    execucaoId: campo('execucaoId'),
    seq: campo('seq'),
    kind: r.kind,
    fase: r.kind === 'continua' ? r.fase : null,
    ...(r.kind === 'continua' && r.fasePreco !== undefined ? { fasePreco: r.fasePreco } : {}),
  };
}
