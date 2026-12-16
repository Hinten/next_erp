/**
 * The MANUAL stock push (#819) — "enviar estoque agora" for a hand-picked set of
 * produtos, as opposed to the three scheduled sweeps.
 *
 * Why it exists: until now the only thing that ever sent `available_quantity` to
 * Mercado Livre was the `sendMercadoLivreStock` queue, fed exclusively by
 * `onSchedule` sweeps. An operator seeing a wrong quantity had to wait up to 15
 * minutes, or until 02:00 — or, for a kit whose component moved but which did
 * not itself sell, until the MONTHLY pass (ADR 0014's accepted trade). The
 * legacy Flutter app had this button (`.old/lib/produtos/pages/enviarEstoqueDialog.dart`,
 * bulk multi-select capped at 50) and the port dropped it.
 *
 * Shape, and how it differs from a sweep tick:
 *
 *  - **Synchronous.** The acceptance is a per-LISTING outcome, and enqueueing
 *    would answer the operator's latency complaint with more latency (the queue's
 *    `minBackoffSeconds` alone is 30) and less information. The work is bounded
 *    at {@link MANUAL_PUSH_MAX_PRODUTOS} by construction, so it needs neither a
 *    job document nor a poll route.
 *  - **Force-send.** No ledger pre-pass, no `deveEnviarFamilia`: the operator is
 *    asserting the published number is wrong, so asking "did it change" would be
 *    both expensive and beside the point. See `fetchStockFamiliesByIds`.
 *  - **Sends through `processStockSendTask` verbatim.** That handler already owns
 *    the pause gate, the context load, the depósito guard, body construction, the
 *    single `PUT`, the `mergeIfExists` writeback and #781's terminal branch. A
 *    second sender would be a second place for the sent quantity to drift.
 *
 * ⚠️ **The retry ladder is load-bearing, not ceremony.** #781's rule is that ONE
 * 4xx from ML is evidence, not proof ("não podemos confiar cegamente nos códigos
 * 4xx do mercado livre"), and `processStockSendTask` implements it by only
 * verifying-and-recording on `retryCount === STOCK_SEND_MAX_ATTEMPTS - 1`. So the
 * two tempting inline calls are both wrong: `retryCount: 0` once lets the 4xx
 * escape with nothing recorded and nothing learned, and
 * `retryCount: MAX - 1` once latches a listing on a single transient blip. The
 * ladder below maps its own LAST attempt onto `STOCK_SEND_MAX_ATTEMPTS - 1` and
 * every earlier one onto `0`, which decouples the two caps and still never acts
 * on one sample.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { millisToMicros } from '@delfrance/core/datetime';
import { ESTADO_PUBLICACAO_ML, idFromRef, toOuterRef } from '@delfrance/schemas';
import { MercadoLivreError, MercadoLivreHttpError } from '@delfrance/integrations-mercado-livre';
import { produtoMercadoLivreLinkCollection } from '@delfrance/data/admin/collections';

import {
  type FetchStockFamiliesByIds,
  type RawStockLinkRow,
  type SendSkip,
  type SendSkipReason,
  type StockFamilyRow,
  type StockSendTaskDraft,
  STOCK_SEND_MAX_ATTEMPTS,
  buildSendTasks,
  concurrentDispatches,
  envInt,
  fetchStockFamiliesByIds,
  quantidadesDaFamilia,
  resolverModoEstoque,
} from './bulkEstoquePlan';
import { type StockContextLoader, type StockSendResult, processStockSendTask } from './estoqueSend';
import { resolverAnchors } from '../core/anchors';
import { runPool } from '../core/pool';
import type { LinkStatusTarget } from '../anuncios/itemsStatusSync';
import { MlTasksDisabledError } from '../notificacoes/mlTasks';
import type { MlStockTaskScheduler } from './mlStockTasks';
import {
  ReverificacaoFamiliaSemMembrosError,
  type ReverificacaoMembro,
  type ReverificarApi,
  reverificarAnuncio,
} from '../anuncios/reverificarAnuncio';

/* --------------------------------- tunables -------------------------------- */

/**
 * Legacy parity (`produtoTableView.dart:1153`). An oversize selection is
 * REJECTED, never truncated: silently dropping 150 of 200 produtos under a green
 * summary is the silent-under-send failure this whole area is built to avoid.
 */
export const MANUAL_PUSH_MAX_PRODUTOS = 50;

/**
 * PUT attempts per listing before `processStockSendTask` is allowed to reach its
 * verify-and-record branch. Two, not three: a human is waiting, and two PUTs plus
 * ML's own verification `GET` is already three samples. Must stay
 * `<= STOCK_SEND_MAX_ATTEMPTS` — pinned in `stockSendMaxAttempts.test.ts`.
 */
export const MANUAL_PUSH_MAX_ATTEMPTS = 2;

/** Backoff between manual attempts (ms) — short, because a human is waiting. */
export const MANUAL_PUSH_RETRY_DELAY_MS = 1_500;

/** Wall-clock budget. Past it the remainder is REPORTED, never silently dropped. */
export function manualPushDeadlineMs(): number {
  return envInt('MERCADO_LIVRE_STOCK_MANUAL_DEADLINE_MS', 120_000);
}

/**
 * Never exceed what the send queue was deployed with: overshooting earns a 429,
 * which stamps `pausedUntilUs` and breaks the SWEEP for the whole conta.
 */
export function manualPushConcurrency(): number {
  // CLAMPED, not merely defaulted. The invariant above is a real one — a burst
  // wider than the deployed queue earns a 429, which stamps `pausedUntilUs` and
  // breaks the unattended SWEEP for the whole conta — so a misconfigured env var
  // must not be able to violate it. The floor of 1 keeps a `0`/negative value
  // from deadlocking the pool.
  const teto = concurrentDispatches();
  return Math.max(1, Math.min(envInt('MERCADO_LIVRE_STOCK_MANUAL_CONCURRENCY', teto), teto));
}

/**
 * Cap on re-arm ML calls per request.
 *
 * ⚠️ Counted in CALLS, not in listings, and the distinction became real with
 * #1142. A simple listing still costs 1 (`GET /items`, plus 1 more only when its
 * status says a moderation is due). A User-Products FAMILY costs
 * ⌈members / 20⌉ multigets plus one `/moderations` read per moderated member, so
 * charging it a flat unit would let a cap named for `GET /items` calls buy an
 * order of magnitude more traffic than it promises — sequential, inside a
 * synchronous route handler. `reverificarAnuncio` reports what it issued and the
 * loop decrements by that.
 */
export function manualRearmMaxGets(): number {
  return envInt('MERCADO_LIVRE_STOCK_MANUAL_REARM_MAX_GETS', 100);
}

/* ------------------------------ result envelope ----------------------------- */

export type PushEstoqueOutcome =
  | 'enviado' // the channel accepted the quantity
  | 'pulado' // deterministically not sent — see `motivo`
  | 'falha' // the channel refused, or was unreachable
  | 'nao-tentado'; // aborted before its turn (rate-limit pause, deadline)

/**
 * One listing's outcome. Deliberately channel-NEUTRAL: `anuncioId` rather than
 * `itemId`, `variacoes` rather than `variations`. A second marketplace's
 * `POST /api/marketplace/<canal>/enviar-estoque` returns this same envelope, and
 * the web registry dispatches on it without knowing which channel answered.
 */
export interface PushEstoqueListing {
  /** The produto whose quantity this listing publishes — the family ANCHOR. */
  produtoId: string;
  produtoNome: string | null;
  /** The variation child behind a per-variation listing; null otherwise. */
  variacaoProdutoId: string | null;
  /** Channel-side listing id (ML: the MLB item id). Null when never published. */
  anuncioId: string | null;
  /** The ERP link doc id — the UI's key back into the produto's anúncios tab. */
  linkDocId: string | null;
  outcome: PushEstoqueOutcome;
  /** Machine-readable code; null only on `'enviado'`. */
  motivo: string | null;
  /** Operator-facing pt-BR text — always present, always safe to render. */
  mensagem: string;
  /** The quantity actually sent; null when nothing was sent. */
  quantidade: number | null;
  /** Entry count when the channel took a bulk variations payload; else null. */
  variacoes: number | null;
  /** Present only when a re-arm was requested for this listing. */
  rearme: { executado: boolean; estado: string | null; enviavel: boolean } | null;
}

export interface PushEstoqueSemEnvio {
  produtoId: string;
  produtoNome: string | null;
  motivo: string;
  mensagem: string;
}

export interface PushEstoqueResponse {
  canal: 'mercado-livre';
  integracaoId: string;
  contaNome: string | null;
  /** Deduped request size. */
  solicitados: number;
  /** Anchors actually discovered. */
  familias: number;
  resumo: { enviados: number; pulados: number; falhas: number; naoTentados: number };
  listings: PushEstoqueListing[];
  /** Requested produtos that produced no listing at all, and why. */
  produtosSemEnvio: PushEstoqueSemEnvio[];
  /** ISO-8601 — set when the conta is rate-limit paused; the rest was not attempted. */
  pausadoAte: string | null;
}

/* ---------------------------------- guards --------------------------------- */

/**
 * A conta-level refusal the ROUTE turns into a 4xx. These are fail-fast: none of
 * them can be reported per listing, because they stop the whole request.
 */
export class ManualPushGuardError extends Error {
  constructor(
    readonly code: 'ML_CONTA_SEM_DEPOSITO' | 'ML_CONTA_PAUSADA' | 'ML_CONTA_MULTIORIGEM',
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ManualPushGuardError';
  }
}

/* ------------------------------ skip vocabulary ----------------------------- */

/**
 * pt-BR for every reason a listing can come back unsent. The manual push is the
 * ONLY surface where these reach a human, so each one names the cause AND the
 * remedy — a bare `'anuncio-em-erro'` is not actionable.
 *
 * Exported for the backstop in `estoqueManual.test.ts` only — nothing outside
 * this module reads it, and {@link MOTIVO_POR_SKIP}'s docblock says why the
 * compiler cannot cover this half.
 */
export const MENSAGEM_POR_MOTIVO: Record<string, string> = {
  'sem-anuncio': 'Este produto não tem anúncio nesta conta.',
  'sem-id-externo': 'O anúncio ainda não foi publicado no Mercado Livre.',
  'aguardando-migracao': 'Anúncio em migração para User Products — envio suspenso.',
  'membro-com-falha-estoque':
    'O envio de estoque desta variação está bloqueado. Corrija a causa e use Reverificar anúncio ou reenviar com erro.',
  'anuncio-em-erro':
    'Pulado: o anúncio está marcado com erro. O Mercado Livre confirmou que o anúncio está ' +
    'saudável, então foi o envio anterior que ele recusou. Marque "Reenviar anúncios com erro" ' +
    'para reverificar e tentar de novo.',
  'status-nao-enviavel': 'O Mercado Livre não aceita envio de estoque para este anúncio agora.',
  // ⚠️ Distinct from `status-nao-enviavel` above, and the split is the whole
  // point (#1226): that one is a listing that may become sendable again, so its
  // wording invites waiting. This one never will — ML removed the anúncio — so
  // it names the operator action instead. Wording kept in step with
  // `precoMotivos.ts`'s ANUNCIO_REMOVIDO and `publishModeIssues`.
  'anuncio-removido':
    'O Mercado Livre removeu este anúncio e ele não pode ser reativado. Abra a aba Mercado ' +
    'Livre do produto para descartá-lo e publicar um novo.',
  // ⚠️ This message used to say "o Mercado Livre monta a quantidade a partir dos
  // componentes" — the premise #1087 refuted. It does not: ML derives stock only
  // for its own Virtual Kits, which this port never creates. Virtual kits are
  // sent by default now, so the only way to see this row is with the escape
  // hatch on, and the wording has to say so or the operator reads a deliberate
  // revert as a property of virtual kits.
  'kit-virtual':
    'Kit virtual: envio de estoque desativado por configuração ' +
    '(MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED). Por padrão este produto é enviado.',
  // ⚠️ No `'nao-publicado'` (#1087): an oculto produto whose anúncio is live is
  // SENT now, and says so through `AVISO_OCULTO_NO_ERP` on the `enviado` row.
  // Push-only (#1200), three states: trigger lag, every link closed, denorm drift.
  'conta-fora-do-produto':
    'O produto não está registrado nesta conta. Se acabou de publicar, tente novamente em ' +
    'alguns segundos; se persistir, o anúncio está encerrado ou o cadastro está ' +
    'desatualizado — este caso é corrigido pela auditoria mensal (dia 1º).',
  'task-excede-limite': 'A sincronização gera dados demais para um único envio.',
  'produto-nao-encontrado': 'Produto não encontrado.',
  'familia-nao-encontrada': 'Produto não encontrado ou não é um produto pai.',
  'sem-deposito': 'A conta não tem depósito configurado.',
  // #706: the send handler's reason. The planner no longer skips with it — a
  // legacy variation's User Product is resolved from the live listing — so it
  // now names a listing or variation ML ITSELF answered without one.
  'sem-user-product':
    'O Mercado Livre não informou um User Product para este anúncio ou variação, e numa ' +
    'conta multiorigem o estoque só pode ser enviado por ele. Use "Reverificar anúncio" e ' +
    'tente de novo; se persistir, o anúncio precisa migrar para User Products.',
  'variacao-ausente-no-anuncio':
    'A variação não existe mais neste anúncio do Mercado Livre — nada foi enviado para ela.',
  'estoque-full-gerenciado-pelo-ml':
    'Anúncio Fulfillment: a disponibilidade vem do depósito do Mercado Livre, não do seu.',
  // ⚠️ Every #706 entry below names a HUMAN action rather than inviting a retry,
  // because each is written by a branch that latches `estado 'E'` — and the
  // sweep's `anuncio-em-erro` rung then REFUSES that retry until an `items`
  // webhook or "Reverificar anúncio" clears the latch. `sem-x-version` is the
  // one that can heal by itself, so it only reaches here after the retry ladder
  // has already failed; earlier attempts throw and surface the error's own text.
  'sem-x-version':
    'O Mercado Livre não informou a versão do estoque em nenhuma tentativa. Use ' +
    '"Reverificar anúncio" antes de tentar de novo.',
  'sem-deposito-no-ml':
    'O produto não tem depósito (seller_warehouse) no Mercado Livre — configure-o no painel do ML.',
  'multi-deposito-nao-suportado':
    'O produto tem estoque em mais de um depósito do Mercado Livre; o mapeamento ainda não é suportado.',
  'deposito-sem-identificadores':
    'O depósito do Mercado Livre veio sem identificadores (store_id / network_node_id).',
  // Not a latch, unlike the entries above: ML's own race undid the write, and a
  // later push is the remedy (see `escreverEConfirmar` in `estoqueSend.ts`).
  'escrita-revertida':
    'O Mercado Livre desfez a gravação do estoque (outra variação do anúncio estava sendo ' +
    'gravada ao mesmo tempo). Envie de novo em alguns minutos.',
  // Not a latch either: an INCREASE ML did not keep may have been a sale during
  // the confirmation wait, so it is never re-sent blind (`escreverEConfirmar`).
  'aumento-nao-confirmado':
    'O Mercado Livre voltou ao estoque anterior logo depois do aumento — pode ter sido uma venda ' +
    'nesse intervalo, então o aumento não foi reenviado. Envie de novo em alguns minutos.',
  'conta-pausada': 'Não tentado: o Mercado Livre limitou as requisições desta conta.',
  'tempo-esgotado': 'Não tentado: o tempo do envio se esgotou. Tente com menos produtos.',
  'anuncio-inexistente': 'O anúncio não existe mais no Mercado Livre.',
  reauth: 'A conta precisa ser reconectada ao Mercado Livre.',
  'erro-canal': 'O Mercado Livre não respondeu. Tente novamente.',
};

/**
 * Channel-neutral rename of `SendSkipReason` (ML wording must not leak).
 *
 * ⚠️ **`Record<SendSkipReason, string>`, so it is TOTAL over the union** — a new
 * skip reason is a compile error here rather than a silent downgrade. It was
 * `Record<string, string>` with a `?? skip.reason` pass-through at the call
 * site, and #1226 walked straight into that: a new reason compiled, no test
 * failed, and the manual push answered `'Não enviado.'` — four words with no
 * cause and no remedy — on precisely the state that PR exists to make
 * actionable. Same "adding a member produces zero errors" shape as the
 * duplicate `ESTADO_PUBLICACAO` that PR deleted.
 *
 * ⚠️ {@link MENSAGEM_POR_MOTIVO} deliberately stays `Record<string, string>`:
 * it is keyed by MOTIVO, not by skip reason, and legitimately carries entries no
 * skip produces (`produto-nao-encontrado`, `conta-pausada`, `reauth`, …). What
 * covers its half is `estoqueManual.test.ts`'s backstop, which asserts every
 * motivo this map can produce has a message.
 */
export const MOTIVO_POR_SKIP: Record<SendSkipReason, string> = {
  'sem-link': 'sem-anuncio',
  'sem-item-id': 'sem-id-externo',
  'aguardando-migracao': 'aguardando-migracao',
  'anuncio-em-erro': 'anuncio-em-erro',
  'membro-com-falha-estoque': 'membro-com-falha-estoque',
  'status-nao-enviavel': 'status-nao-enviavel',
  'kit-virtual': 'kit-virtual',
  'conta-fora-do-produto': 'conta-fora-do-produto',
  'task-excede-limite': 'task-excede-limite',
  'anuncio-removido': 'anuncio-removido',
};

function mensagemDe(motivo: string, fallback = 'Não enviado.'): string {
  return MENSAGEM_POR_MOTIVO[motivo] ?? fallback;
}

/**
 * Appended to a SENT row when the family anchor is `publicado: false` (#1087).
 *
 * Until then this state was a `'nao-publicado'` SKIP — the ERP catalogue flag
 * refusing a push to an anúncio that was live and selling, which left ML
 * advertising a stale quantity and oversold. The refusal is gone; the
 * INFORMATION it carried is not, because the operator hand-picked this produto
 * and "oculto no ERP, mas com anúncio ativo" is usually a data defect worth
 * seeing. So the row reports `enviado` and says why it went anyway.
 *
 * ⚠️ Non-blocking by construction — it only widens `mensagem`. Do not promote it
 * back into a `motivo`: the whole point is that `publicado` no longer decides.
 */
const AVISO_OCULTO_NO_ERP =
  ' Atenção: o produto está oculto (não publicado) no ERP — o estoque foi enviado mesmo assim, ' +
  'porque o anúncio está ativo no Mercado Livre.';

/**
 * Map one `StockSendResult` onto the channel-neutral envelope. Exported and pure
 * so a second channel can reuse it and so the table is unit-testable.
 *
 * `'erro-registrado'` maps to `falha`, not success: it is a SUCCESS to the queue
 * (the state was recorded, stop retrying) but a FAILURE to the operator, who
 * asked for the quantity to reach ML and it did not.
 */
export function toPushOutcome(r: StockSendResult): {
  outcome: PushEstoqueOutcome;
  motivo: string | null;
} {
  switch (r.outcome) {
    case 'sent':
      return { outcome: 'enviado', motivo: null };
    case 'skipped':
      return { outcome: 'pulado', motivo: r.reason ?? 'nao-enviado' };
    case 'paused-requeued':
      return { outcome: 'nao-tentado', motivo: 'conta-pausada' };
    case 'dropped':
      return r.reason === 'tasks-desabilitadas'
        ? { outcome: 'nao-tentado', motivo: 'conta-pausada' }
        : { outcome: 'falha', motivo: r.reason ?? 'erro-canal' };
    case 'erro-registrado':
      return { outcome: 'falha', motivo: r.reason ?? 'erro-canal' };
  }
}

/* ---------------------------------- the run --------------------------------- */

/**
 * The ML surface the manual push needs beyond what the send handler builds:
 * `getItem` for the re-arm pass (hence extending `ReverificarApi`, so the two
 * cannot disagree) and `getMe` for the multiorigin guard.
 */
export interface ManualPushApi extends ReverificarApi {
  getMe(): Promise<{ id?: number; tags?: readonly string[] | null }>;
}

export interface EnviarEstoqueManualArgs {
  integracaoId: string;
  produtoIds: readonly string[];
  /**
   * Re-verify a latched listing (`estado 'E'`) against ML and clear its errors
   * before sending. Default FALSE, deliberately: `'E'` is written only when ML
   * confirmed the anúncio is healthy and it was therefore OUR payload it
   * refused, so re-sending the identical payload just re-earns the rejection.
   * Auto-re-arming on every click would turn the button into a 4xx generator.
   */
  reenviarComErro?: boolean;
}

export interface EnviarEstoqueManualDeps {
  /** ONE clock read for the whole request. */
  nowMs: number;
  /** The conta context, already loaded by the route (depósito + nome + token). */
  conta: Readonly<Record<string, unknown>>;
  contaNome: string | null;
  /** Memoized per request — every send reuses this one context. */
  contextLoader: StockContextLoader;
  api: ManualPushApi;
  fetchFamilies?: FetchStockFamiliesByIds;
  sleep?: (ms: number) => Promise<void>;
  /** Injectable purely so tests do not go near the real handler. */
  sendTask?: typeof processStockSendTask;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The pause gate inside `processStockSendTask` enqueues a Cloud Task to defer
 * past the pause. Doing that behind an operator's back is wrong — the manual
 * push must SAY "conta pausada", not silently defer — so it gets a scheduler
 * that refuses.
 *
 * ⚠️ It must throw `MlTasksDisabledError` specifically: that is the ONLY error
 * the handler's pause branch narrows on, and anything else would rethrow
 * unclassified. The handler then returns `dropped/'tasks-desabilitadas'`, which
 * {@link toPushOutcome} renames `conta-pausada`.
 */
const schedulerQueRecusa: MlStockTaskScheduler = {
  enqueue() {
    return Promise.reject(new MlTasksDisabledError());
  },
};

/** True when the family's link row is latched by #781's `estado 'E'`. */
function estaLatched(link: RawStockLinkRow): boolean {
  return link.estado === ESTADO_PUBLICACAO_ML.erro;
}

/**
 * Carry a família re-check's fresh member readings onto the in-memory rows, so
 * `buildSendTasks` plans against what ML just said (#1142).
 *
 * Patching the parent link alone is only half the refresh. Under User Products
 * the send gate is NOT on the parent: `buildSendTasks` decides per member via
 * `membroPodeEnviar(varLink, …)`, reading `child.varLinks[].status` /
 * `.sub_status`. So a member ML had just reported `active` was still skipped as
 * `status-nao-enviavel` from its stale stored `paused` — in the very run the
 * operator asked for, and bounded only by the next sweep re-reading it.
 *
 * ⚠️ Matched on `itemId`, not on the doc id. An ML item id is globally unique,
 * while a `variacaoMercadoLivre` doc id is unique only within its child produto —
 * two members of one family can legitimately share one.
 *
 * ⚠️ Only `lido` members are applied. An unread one kept its STORED status, and
 * writing this report's `null` over it would be actively harmful: `membroPodeEnviar`
 * reads a null status as "never observed, send optimistically" (#780), so it
 * would turn a member ML declined to answer for into one this run sends to.
 */
function aplicarMembros(
  row: StockFamilyRow,
  linkDocId: string,
  membros: ReverificacaoMembro[] | undefined,
): void {
  if (!membros || membros.length === 0) return;
  const porItemId = new Map(membros.filter((m) => m.lido).map((m) => [m.itemId, m]));
  if (porItemId.size === 0) return;
  const parentRef = toOuterRef(
    produtoMercadoLivreLinkCollection.docPath({ produtoId: row.anchorId }, linkDocId),
  );
  for (const child of row.children) {
    for (const varLink of child.varLinks) {
      // Scoped to THIS listing: a produto can hold several on one conta, and a
      // sibling listing's members must not take this one's readings.
      if (varLink.produtoMercadoLivreOuterRef !== parentRef) continue;
      const lido = typeof varLink.itemId === 'string' ? porItemId.get(varLink.itemId) : undefined;
      if (!lido) continue;
      if (lido.estado !== undefined) varLink.estado = lido.estado;
      varLink.status = lido.status;
      varLink.sub_status = lido.subStatus ?? [];
    }
  }
}

export async function enviarEstoqueManual(
  db: Firestore,
  args: EnviarEstoqueManualArgs,
  deps: EnviarEstoqueManualDeps,
): Promise<PushEstoqueResponse> {
  const { nowMs, conta, api } = deps;
  const fetchFamilies = deps.fetchFamilies ?? fetchStockFamiliesByIds;
  const sleep = deps.sleep ?? defaultSleep;
  const sendTask = deps.sendTask ?? processStockSendTask;

  // (1) Depósito guard — the same conta-misconfig check the sweep makes, and the
  // reason the send handler would otherwise skip every task with 'sem-deposito'.
  const depositoRef = conta.depositoOuterRef;
  const depositoId =
    typeof depositoRef === 'string' && depositoRef !== '' ? idFromRef(depositoRef) : '';
  if (depositoId === '') {
    throw new ManualPushGuardError(
      'ML_CONTA_SEM_DEPOSITO',
      400,
      'A conta não tem depósito configurado — configure-o em Canais de venda.',
    );
  }

  // (2) Multiorigin ROUTING (#706). Still not optional, and still one
  // `GET /users/me` per request rather than per listing: ML SILENTLY IGNORES
  // `PUT /items` stock on a `warehouse_management` conta, so sending one there
  // would report a confident "enviado" for a call ML dropped on the floor — the
  // worst possible outcome for a feature whose entire purpose is trust.
  //
  // What changed is that the probe now also says WHICH path to take. A conta
  // with `warehouse_management` and no `multiwarehouse` manages exactly one
  // depósito — which is what this ERP models — so its stock goes out through
  // the User-Products endpoint instead. The refusal survives for the two cases
  // that are genuinely unsupported, each naming its own remedy.
  const user = await api.getMe();
  const { modo, recusa } = resolverModoEstoque(user.tags);
  if (recusa != null) {
    throw new ManualPushGuardError(
      'ML_CONTA_MULTIORIGEM',
      409,
      recusa === 'multi-deposito'
        ? 'Conta multiorigem com múltiplos depósitos: o mapeamento depósito → loja do Mercado Livre ainda não é suportado.'
        : 'Conta multiorigem (warehouse_management): o envio por seller_warehouse está desabilitado nesta instalação.',
    );
  }

  // (3) Resolve anchors — see resolverAnchors for why this is not in the pipeline.
  const solicitados = [...new Set(args.produtoIds)];
  const resolved = await resolverAnchors(db, solicitados);

  const listings: PushEstoqueListing[] = [];
  const produtosSemEnvio: PushEstoqueSemEnvio[] = [];
  const nomeDe = (produtoId: string): string | null =>
    resolved.nomePorProdutoId.get(produtoId) ?? null;

  for (const produtoId of resolved.naoEncontrados) {
    produtosSemEnvio.push({
      produtoId,
      produtoNome: null,
      motivo: 'produto-nao-encontrado',
      mensagem: mensagemDe('produto-nao-encontrado'),
    });
  }

  if (resolved.anchorIds.length === 0) {
    return montarResposta(
      args.integracaoId,
      deps.contaNome,
      solicitados.length,
      0,
      listings,
      produtosSemEnvio,
      null,
    );
  }

  // (4) ONE pipeline execution — force-all over exactly these anchors.
  const rows = await fetchFamilies(db, {
    integracaoId: args.integracaoId,
    depositoId,
    anchorIds: resolved.anchorIds,
  });
  const rowPorAnchor = new Map(rows.map((r) => [r.anchorId, r]));

  // An anchor the query did not return: the produto is gone, or it is itself a
  // variation child (2-deep chain). Either way it is REPORTED, never dropped.
  for (const anchorId of resolved.anchorIds) {
    if (rowPorAnchor.has(anchorId)) continue;
    produtosSemEnvio.push({
      produtoId: anchorId,
      produtoNome: nomeDe(anchorId),
      motivo: 'familia-nao-encontrada',
      mensagem: mensagemDe('familia-nao-encontrada'),
    });
  }

  // (5) Optional re-arm pass, BEFORE buildSendTasks so the refreshed state is
  // what the ladder sees. The in-memory link row is patched from the same ML
  // response rather than re-executing the pipeline (which would double the cost
  // and open a race).
  const rearmePorLink = new Map<
    string,
    { executado: boolean; estado: string | null; enviavel: boolean }
  >();
  if (args.reenviarComErro === true) {
    let orcamento = manualRearmMaxGets();
    for (const row of rows) {
      for (const link of row.links) {
        const linkDocId = typeof link.linkDocId === 'string' ? link.linkDocId : null;
        const itemId = typeof link.id === 'string' && link.id !== '' ? link.id : null;
        if (linkDocId == null || itemId == null) continue;
        const parentRef = toOuterRef(
          produtoMercadoLivreLinkCollection.docPath({ produtoId: row.anchorId }, linkDocId),
        );
        if (
          !estaLatched(link) &&
          !row.children.some((child) =>
            child.varLinks.some(
              (v) =>
                v.estado === ESTADO_PUBLICACAO_ML.erro &&
                v.produtoMercadoLivreOuterRef === parentRef,
            ),
          )
        )
          continue;
        if (orcamento <= 0) {
          rearmePorLink.set(linkDocId, { executado: false, estado: null, enviavel: false });
          continue;
        }
        const target: LinkStatusTarget = { produtoId: row.anchorId, linkDocId, itemId };
        let res;
        try {
          res = await reverificarAnuncio(db, args.integracaoId, target, api, nowMs);
        } catch (err) {
          // A família with no member links here cannot be re-read (#1142). It is
          // reported as "not re-armed" rather than aborting the whole manual
          // push: every OTHER listing in this run is unaffected, and the latch
          // it keeps is the pre-existing state, not a new failure.
          if (!(err instanceof ReverificacaoFamiliaSemMembrosError)) throw err;
          rearmePorLink.set(linkDocId, { executado: false, estado: null, enviavel: false });
          continue;
        }
        // ⚠️ Charged by ML CALLS ISSUED, not by listings re-armed. A família is
        // ⌈members/20⌉ multigets plus a `/moderations` read per moderated member,
        // so a flat `-= 1` would let a cap documented as "GET /items calls per
        // request" buy an order of magnitude more traffic than its name promises
        // — sequential, inside a synchronous route handler. The check above is
        // still "is there budget left", so the LAST family can overshoot by its
        // own cost: you cannot price a família before looking at it.
        orcamento -= Math.max(1, res.chamadasMl);
        rearmePorLink.set(linkDocId, {
          executado: true,
          estado: res.estado,
          enviavel: res.enviavel,
        });
        // Patch the row so buildSendTasks reads the REFRESHED state. When ML now
        // reports the listing as not sendable, the listing skips with the more
        // informative 'status-nao-enviavel' instead of 'anuncio-em-erro'.
        link.estado = res.estado;
        link.status = res.status;
        link.sub_status = res.subStatus ?? [];
        // ⚠️ …and the MEMBER rows too, or the refresh is only half applied. Under
        // User Products `buildSendTasks` does not read the parent for the send
        // gate: it decides per member through `membroPodeEnviar(varLink, …)` on
        // `child.varLinks[].status`/`.sub_status`. Patching only the parent
        // cleared the latch and then skipped the very member ML had just declared
        // healthy, as `status-nao-enviavel`, in the run the operator asked for.
        aplicarMembros(row, linkDocId, res.membros);
      }
    }
  }

  // (6) Plan. No deveEnviarFamilia and no ledger pass — manual means always send.
  const tarefas: Array<{ task: StockSendTaskDraft; row: StockFamilyRow }> = [];
  const skips: SendSkip[] = [];
  for (const row of rows) {
    const quantidades = quantidadesDaFamilia(row);
    const built = buildSendTasks(row, quantidades, {
      integracaoId: args.integracaoId,
      depositoId,
      // Deterministic and self-describing in the send handler's logs.
      sweepId: `manual-${args.integracaoId}-${nowMs}`,
      // Manual quantities are computed NOW, so the handler's `ageMs` reads ~0.
      sweepComputedAtMs: nowMs,
      modo,
    });
    skips.push(...built.skips);
    for (const task of built.tasks) tarefas.push({ task, row });
  }

  for (const skip of skips) {
    const motivo = MOTIVO_POR_SKIP[skip.reason] ?? skip.reason;
    listings.push({
      produtoId: skip.produtoId,
      produtoNome: nomeDe(skip.produtoId),
      variacaoProdutoId: null,
      anuncioId: skip.itemId ?? null,
      linkDocId: skip.linkDocId ?? null,
      outcome: 'pulado',
      motivo,
      mensagem: mensagemDe(motivo),
      quantidade: null,
      variacoes: null,
      rearme: skip.linkDocId != null ? (rearmePorLink.get(skip.linkDocId) ?? null) : null,
    });
  }

  // (7) Send, bounded. A 429 aborts the run: retrying inline would only re-enter
  // the pause gate, and hammering a rate-limited conta is the one thing this
  // must never do.
  // ⚠️ ELAPSED wall-clock, measured from here — never `deps.nowMs + budget`.
  // `nowMs` is the request's ONE logical clock read and is INJECTED (tests pin
  // it, and the send handler stamps `sweepComputedAtMs` from it), so comparing
  // it against a live `Date.now()` mixes two different clocks: any injected
  // value in the past makes the deadline trip on the very first listing and the
  // whole run reports `nao-tentado`.
  const iniciadoEmMs = Date.now();
  const orcamentoMs = manualPushDeadlineMs();
  let pausadoAte: string | null = null;
  let abortado = false;

  const executar = async (item: { task: StockSendTaskDraft; row: StockFamilyRow }) => {
    const { task, row } = item;
    // #1087: carried for the note only — `publicado` gates nothing any more.
    const ocultoNoErp = !row.anchor.publicado;
    const base = {
      produtoId: task.produtoId,
      produtoNome: nomeDe(task.produtoId),
      variacaoProdutoId: task.variacaoProdutoId,
      anuncioId: task.itemId,
      linkDocId: task.linkDocId,
      quantidade: task.quantidade,
      variacoes: task.variations?.length ?? null,
      rearme: rearmePorLink.get(task.linkDocId) ?? null,
    };

    if (abortado || Date.now() - iniciadoEmMs > orcamentoMs) {
      const motivo = abortado ? 'conta-pausada' : 'tempo-esgotado';
      listings.push({ ...base, outcome: 'nao-tentado', motivo, mensagem: mensagemDe(motivo) });
      return;
    }

    try {
      const result = await enviarComLadder(db, task, deps, sleep, sendTask);
      const { outcome, motivo } = toPushOutcome(result);
      listings.push({
        ...base,
        outcome,
        motivo,
        mensagem:
          outcome === 'enviado'
            ? `Estoque ${String(task.quantidade ?? task.variations?.length ?? '')} enviado.` +
              (ocultoNoErp ? AVISO_OCULTO_NO_ERP : '')
            : mensagemDe(motivo ?? 'erro-canal'),
        quantidade: outcome === 'enviado' ? task.quantidade : null,
      });
      if (outcome === 'nao-tentado' && motivo === 'conta-pausada') abortado = true;
    } catch (err) {
      if (err instanceof MercadoLivreHttpError && err.status === 429) {
        abortado = true;
        // Wall clock AT THE 429, not the request's `nowMs`. `nowMs` is the one
        // logical clock read taken before any ML call; a 429 arriving 90s into a
        // run would report a pause window that already started 90s ago and tell
        // the operator to retry too early. The send handler stamps
        // `pausedUntilUs` off its own now for the same reason, so this keeps the
        // reported window aligned with the one actually enforced.
        pausadoAte = new Date(Date.now() + (err.retryAfterSec ?? 300) * 1000).toISOString();
        listings.push({
          ...base,
          outcome: 'nao-tentado',
          motivo: 'conta-pausada',
          mensagem: mensagemDe('conta-pausada'),
        });
        return;
      }
      if (err instanceof MercadoLivreError) {
        listings.push({
          ...base,
          outcome: 'falha',
          motivo: 'erro-canal',
          mensagem: err.message,
        });
        return;
      }
      throw err; // Firestore / coding bug — never swallowed
    }
  };

  // ⚠️ One LANE per listing, never one slot per task. On a multiorigin conta
  // `buildSendTasks` emits one task per variation, and Mercado Livre silently
  // reverts a write that lands while it is still processing a sibling's — so
  // two siblings in parallel lose one of them behind a 200 (measured live; see
  // `escreverEConfirmar` in `estoqueSend.ts`). Inside a lane the tasks run one
  // after another, and each real write holds the lane for the handler's
  // confirmation wait, which is what spaces them out. Different listings still
  // share the pool, so the concurrency knob keeps its meaning.
  await runPool(porAnuncio(tarefas), manualPushConcurrency(), async (lane) => {
    for (const item of lane) await executar(item);
  });

  return montarResposta(
    args.integracaoId,
    deps.contaNome,
    solicitados.length,
    rows.length,
    listings,
    produtosSemEnvio,
    pausadoAte,
  );
}

/* --------------------------------- internals -------------------------------- */

/**
 * Group the planned tasks into one lane per LISTING — the family's parent link,
 * which every task of a legacy `variations[]` listing and every member of a
 * User-Products family shares — keeping the planner's order inside each lane and
 * the lanes in order of first appearance.
 */
export function porAnuncio<T extends { task: StockSendTaskDraft }>(tarefas: readonly T[]): T[][] {
  const lanes = new Map<string, T[]>();
  for (const t of tarefas) {
    const chave = `${t.task.produtoId}/${t.task.linkDocId}`;
    const lane = lanes.get(chave);
    if (lane) lane.push(t);
    else lanes.set(chave, [t]);
  }
  return [...lanes.values()];
}

/**
 * The bounded ladder (module doc). Maps its own last attempt onto
 * `STOCK_SEND_MAX_ATTEMPTS - 1` so `processStockSendTask` only verifies and
 * records THERE, and every earlier attempt onto `0` so a transient 4xx just
 * retries. A 429 breaks out immediately — no retry, no enqueue.
 */
async function enviarComLadder(
  db: Firestore,
  task: StockSendTaskDraft,
  deps: EnviarEstoqueManualDeps,
  sleep: (ms: number) => Promise<void>,
  sendTask: typeof processStockSendTask,
): Promise<StockSendResult> {
  let ultimoErro: unknown = null;
  for (let attempt = 0; attempt < MANUAL_PUSH_MAX_ATTEMPTS; attempt++) {
    const ultima = attempt === MANUAL_PUSH_MAX_ATTEMPTS - 1;
    try {
      return await sendTask(db, task, {
        scheduler: schedulerQueRecusa,
        nowMs: deps.nowMs,
        contextLoader: deps.contextLoader,
        retryCount: ultima ? STOCK_SEND_MAX_ATTEMPTS - 1 : 0,
        // The manual flow computed this task's quantity immediately above. Its
        // retryCount drives only the terminal-4xx policy, never the delayed-task
        // refresh reserved for Cloud Tasks (#693).
        refreshStockOnRetry: false,
        // The pause path never enqueues here, so jitter is meaningless — pin it
        // to 0 so the delay math is deterministic in tests.
        jitterSec: () => 0,
        // #819: the manual push works before the sweep flag flips. See the field
        // docblock on StockSendDeps for why that is not a hole in the kill switch.
        ignoreSyncFlag: true,
        // The multiorigin confirmation wait runs on the same clock as this
        // ladder's backoff, so a test drives both.
        sleep,
      });
    } catch (err) {
      if (err instanceof MercadoLivreHttpError && err.status === 429) throw err;
      ultimoErro = err;
      if (ultima) throw err;
      await sleep(MANUAL_PUSH_RETRY_DELAY_MS);
    }
  }
  // Unreachable: the loop either returns or throws on its last iteration.
  throw ultimoErro instanceof Error ? ultimoErro : new Error('envio manual falhou');
}

function montarResposta(
  integracaoId: string,
  contaNome: string | null,
  solicitados: number,
  familias: number,
  listings: PushEstoqueListing[],
  produtosSemEnvio: PushEstoqueSemEnvio[],
  pausadoAte: string | null,
): PushEstoqueResponse {
  return {
    canal: 'mercado-livre',
    integracaoId,
    contaNome,
    solicitados,
    familias,
    resumo: {
      enviados: listings.filter((l) => l.outcome === 'enviado').length,
      pulados: listings.filter((l) => l.outcome === 'pulado').length,
      falhas: listings.filter((l) => l.outcome === 'falha').length,
      naoTentados: listings.filter((l) => l.outcome === 'nao-tentado').length,
    },
    listings,
    produtosSemEnvio,
    pausadoAte,
  };
}

/** Exported for the route's `millisToMicros`-based pause pre-check. */
export { millisToMicros };
