import { logger } from 'firebase-functions';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { nowMillis } from '@delfrance/core/datetime';

import {
  MERCADO_PAGO_LINK_EXPIRADO_QUEUE,
  createAgendadorLinkExpirado,
  modoLinkExpirado,
  processarVerificacaoLinkExpirado,
} from '../../lib/payments/linkExpiradoTasks';
import { getDb } from './lib/admin';
import { tasksInvokerOptions } from './tasksInvoker';

/**
 * The scheduled expired-link check (2026-12-17): `criarLinks` enqueues one task
 * per link batch for 5 minutes after its deadline; this handler releases the
 * pedido to `pagamentoNaoRealizado` when every link lapsed unpaid, under the
 * `MERCADO_PAGO_LINK_EXPIRADO_MODO` valve. The whole decision is
 * `processarVerificacaoLinkExpirado` → `liberarPedidoComLinksExpirados`, inside
 * one transaction; this file only binds the queue and writes the log line.
 *
 * No secrets: it makes no Mercado Pago call (Firestore only). A Firestore failure
 * throws, and the queue retries with backoff; after the last attempt the daily
 * sweep (`sweepLinksExpirados`) still catches the pedido.
 *
 * ⚠️ The export name below IS the deployed function + queue name — it MUST equal
 * `MERCADO_PAGO_LINK_EXPIRADO_QUEUE` (`index.ts` asserts it at load).
 */
export const verificarLinkPagamentoExpirado = onTaskDispatched(
  {
    // `criarLinks` enqueues from `links/criar` — the App Hosting backend, and
    // `mercadoPagoApi` after the switch — so TASKS_INVOKER_SA must list both
    // runtime service accounts (functions/DEPLOY.md).
    ...tasksInvokerOptions(),
    retryConfig: {
      maxAttempts: 5,
      minBackoffSeconds: 60,
      maxBackoffSeconds: 600,
      maxDoublings: 3,
    },
    rateLimits: { maxConcurrentDispatches: 5, maxDispatchesPerSecond: 5 },
  },
  async (req) => {
    const payload = req.data as { pedidoId?: unknown } | null;
    const resultado = await processarVerificacaoLinkExpirado(getDb(), req.data, {
      agoraMs: nowMillis(),
      agendador: createAgendadorLinkExpirado(),
    });
    // ONE filterable line per dispatch: `veredicto` is what happened,
    // `motivo` why a pedido was kept (`pago`, `emTransito`, `estado`, …).
    logger.info('[mercado-pago] expired-link check', {
      queue: MERCADO_PAGO_LINK_EXPIRADO_QUEUE,
      veredicto: resultado.kind,
      motivo: 'motivo' in resultado ? resultado.motivo : null,
      simulacao: 'simulacao' in resultado ? resultado.simulacao : null,
      modo: modoLinkExpirado(),
      pedidoId: typeof payload?.pedidoId === 'string' ? payload.pedidoId : null,
      retryCount: req.retryCount ?? 0,
    });
  },
);
