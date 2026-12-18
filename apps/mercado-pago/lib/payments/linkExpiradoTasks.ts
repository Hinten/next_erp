/**
 * The scheduled "did every payment link of this pedido lapse unpaid?" check
 * (owner decision, 2026-12-17) — a **Firebase Functions task queue**
 * (`onTaskDispatched`), the same transport as `mpTasks.ts`.
 *
 * `criarLinks` enqueues ONE task per link batch, for 5 minutes after the batch's
 * deadline (`verificarEmParaPrazos`). The task handler
 * (`functions/src/verificarLinkExpirado.ts`) runs
 * {@link processarVerificacaoLinkExpirado}, which re-decides everything inside
 * `liberarPedidoComLinksExpirados`'s transaction — the task carries only WHICH
 * pedido and WHEN, never a verdict. A daily sweep (`links/sweepLinksExpirados.ts`)
 * is the backstop for a task that was never enqueued.
 *
 * Config:
 *   - `MERCADO_PAGO_LINK_EXPIRADO_MODO` = `desligado` (default) | `simulacao` |
 *     `ativo` — read by the HANDLER and the sweep, never by the enqueue: a task
 *     scheduled while the valve was off still runs later, and acts only if the
 *     valve is `ativo` by then. Anything unrecognised reads as `desligado`.
 *   - `MERCADO_PAGO_TASKS_DISABLED=1` → nothing is enqueued (the sweep still runs).
 *   - Region: {@link mpTasksRegion} — the codebase deploys both queues together.
 *
 * ⚠️ Cloud Tasks refuses a `scheduleTime` more than 30 days ahead, and a link may
 * expire up to 29 days + the rest of today away — so a 23:59 deadline 29 days out,
 * created just after midnight, lands ~30 days and 5 minutes away. The enqueue is
 * CLAMPED to {@link AGENDAMENTO_MAXIMO_MS}, and a task that fires early re-enqueues
 * itself for the remainder.
 */
import { FirebaseAppError } from 'firebase-admin/app';
import type { Firestore } from 'firebase-admin/firestore';
import { FirebaseFunctionsError, getFunctions } from 'firebase-admin/functions';
import { z } from 'zod';
import { MissingRegionError } from '@delfrance/core/region';

import { getAdminApp } from '../firebase/admin';
import { liberarPedidoComLinksExpirados, type ResultadoLiberacao } from './links/linkStore';
import { mpTasksRegion } from './mpTasks';

/**
 * The queue — and DEPLOYED function — name. ⚠️ It MUST equal the export name in
 * `functions/src/index.ts`; `index.ts` asserts it at load time.
 */
export const MERCADO_PAGO_LINK_EXPIRADO_QUEUE = 'verificarLinkPagamentoExpirado';

/** How far ahead a task is ever scheduled: 29 days and 12 hours, inside Cloud Tasks' 30. */
export const AGENDAMENTO_MAXIMO_MS = (29 * 24 + 12) * 60 * 60_000;

export const linkExpiradoPayloadSchema = z.object({
  pedidoId: z.string().min(1),
  /** Epoch ms — the first instant the decision can stop answering `aguardar`. */
  verificarEmMs: z.number().int().positive(),
});
export type LinkExpiradoPayload = z.infer<typeof linkExpiradoPayloadSchema>;

export const MODO_LINK_EXPIRADO = {
  desligado: 'desligado',
  simulacao: 'simulacao',
  ativo: 'ativo',
} as const;
export type ModoLinkExpirado = (typeof MODO_LINK_EXPIRADO)[keyof typeof MODO_LINK_EXPIRADO];

/** The valve, read on every call (an env edit needs no code change). Default: off. */
export function modoLinkExpirado(): ModoLinkExpirado {
  const bruto = process.env.MERCADO_PAGO_LINK_EXPIRADO_MODO;
  if (bruto === MODO_LINK_EXPIRADO.ativo) return MODO_LINK_EXPIRADO.ativo;
  if (bruto === MODO_LINK_EXPIRADO.simulacao) return MODO_LINK_EXPIRADO.simulacao;
  return MODO_LINK_EXPIRADO.desligado;
}

/** When a task for `verificarEmMs` is actually scheduled, never past Cloud Tasks' limit. */
export function instanteDeAgendamento(verificarEmMs: number, agoraMs: number): number {
  return Math.min(verificarEmMs, agoraMs + AGENDAMENTO_MAXIMO_MS);
}

/**
 * The task id of a link batch: one per pedido and batch (the batch's first link id
 * is its `grupoId`), so a replayed create re-enqueues the SAME task and Cloud Tasks
 * answers already-exists instead of scheduling a second one. Cloud Tasks ids allow
 * `[A-Za-z0-9_-]` only; both ids are already that shape, and anything else is
 * replaced rather than trusted.
 */
export function idTarefaLinkExpirado(pedidoId: string, grupoId: string): string {
  return `linkexp-${pedidoId}-${grupoId}`.replace(/[^A-Za-z0-9_-]/g, '_');
}

export type ResultadoAgendamento = 'agendado' | 'ja-agendado' | 'desligado';

/** The enqueue seam: callers depend on this, tests pass a recorder. */
export interface AgendadorLinkExpirado {
  /**
   * Schedule the check for `payload.verificarEmMs` (clamped, see
   * {@link instanteDeAgendamento}). `id: null` schedules an UNNAMED task — the
   * handler's re-enqueue, which must not collide with its own id.
   *
   * Throws whatever the transport throws, except a named task that already exists
   * (`'ja-agendado'`).
   */
  agendar(
    payload: LinkExpiradoPayload,
    opcoes: { agoraMs: number; id: string | null },
  ): Promise<ResultadoAgendamento>;
}

/** The SDK's code for EVERY 409 of an enqueue (see `apps/amazon/lib/amazon/core/filaTarefas.ts`). */
const TAREFA_JA_EXISTE = 'functions/task-already-exists';

class AgendadorFirebase implements AgendadorLinkExpirado {
  async agendar(
    payload: LinkExpiradoPayload,
    opcoes: { agoraMs: number; id: string | null },
  ): Promise<ResultadoAgendamento> {
    const fila = getFunctions(getAdminApp()).taskQueue<LinkExpiradoPayload>(
      `locations/${mpTasksRegion()}/functions/${MERCADO_PAGO_LINK_EXPIRADO_QUEUE}`,
    );
    try {
      await fila.enqueue(payload, {
        scheduleTime: new Date(instanteDeAgendamento(payload.verificarEmMs, opcoes.agoraMs)),
        ...(opcoes.id === null ? {} : { id: opcoes.id }),
      });
      return 'agendado';
    } catch (err) {
      // ⚠️ The pinned SDK reports EVERY 409 with this code, ABORTED included, so a
      // rare concurrency abort reads as "already scheduled" here. Acceptable for a
      // check with a daily backstop sweep; never acceptable for an unnamed enqueue,
      // which cannot collide and so never takes this branch legitimately.
      if (
        opcoes.id !== null &&
        err instanceof FirebaseFunctionsError &&
        err.code === TAREFA_JA_EXISTE
      ) {
        return 'ja-agendado';
      }
      throw err;
    }
  }
}

/** The real scheduler, or one that schedules nothing under `MERCADO_PAGO_TASKS_DISABLED=1`. */
export function createAgendadorLinkExpirado(): AgendadorLinkExpirado {
  if (process.env.MERCADO_PAGO_TASKS_DISABLED === '1') {
    return {
      async agendar() {
        return 'desligado';
      },
    };
  }
  return new AgendadorFirebase();
}

/**
 * Whether `err` is a failure of the enqueue TRANSPORT — the classes
 * {@link AgendadorFirebase} can throw for a deploy or quota problem (no region
 * configured, an SDK / Cloud Tasks refusal, an app that cannot resolve its
 * project). `criarLinks` swallows exactly these: the links are already persisted
 * and the daily sweep is the backstop. Anything else is a bug and propagates.
 */
export function ehFalhaDeAgendamento(
  err: unknown,
): err is FirebaseFunctionsError | FirebaseAppError | MissingRegionError {
  return (
    err instanceof FirebaseFunctionsError ||
    err instanceof FirebaseAppError ||
    err instanceof MissingRegionError
  );
}

export type ResultadoVerificacao =
  | { kind: 'payloadInvalido' }
  | { kind: 'desligado' }
  | { kind: 'reagendado'; verificarEmMs: number }
  | ResultadoLiberacao;

/**
 * The task handler's body. In order:
 *  1. an unreadable payload is dropped (`payloadInvalido` — a retry cannot fix it);
 *  2. the valve off → `desligado`, nothing read;
 *  3. fired before `verificarEmMs` (the 30-day clamp) → re-enqueue, unnamed, for
 *     the remainder;
 *  4. otherwise → {@link liberarPedidoComLinksExpirados} in the valve's mode.
 * A Firestore or enqueue failure THROWS, so Cloud Tasks retries the task.
 */
export async function processarVerificacaoLinkExpirado(
  db: Firestore,
  dados: unknown,
  deps: { agoraMs: number; agendador: AgendadorLinkExpirado },
): Promise<ResultadoVerificacao> {
  const payload = linkExpiradoPayloadSchema.safeParse(dados);
  if (!payload.success) return { kind: 'payloadInvalido' };
  const modo = modoLinkExpirado();
  if (modo === MODO_LINK_EXPIRADO.desligado) return { kind: 'desligado' };
  if (deps.agoraMs < payload.data.verificarEmMs) {
    await deps.agendador.agendar(payload.data, { agoraMs: deps.agoraMs, id: null });
    return { kind: 'reagendado', verificarEmMs: payload.data.verificarEmMs };
  }
  return liberarPedidoComLinksExpirados(db, {
    pedidoId: payload.data.pedidoId,
    agoraMs: deps.agoraMs,
    modo,
  });
}
