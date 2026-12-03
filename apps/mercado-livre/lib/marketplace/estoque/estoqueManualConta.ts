/**
 * The conta half of the manual stock push — load the conta, refuse a
 * rate-limit-paused one, resolve its token and build the ML client — shared by
 * `POST /api/marketplace/mercado-livre/enviar-estoque` and the one-time
 * `reparo:uptin` CLI (#2094), so the two cannot disagree about when a conta may
 * be sent to.
 *
 * It lives beside `estoqueManual.ts` rather than inside it so that a caller's
 * test can replace `enviarEstoqueManual` with a module mock and still exercise
 * this file — an in-module call would bypass the mock.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { createMercadoLivreApi, type MercadoLivreApi } from '@delfrance/integrations-mercado-livre';
import { estoqueMercadoLivreSyncCollection } from '@delfrance/data/admin/collections';
import { millisToMicros } from '@delfrance/core/datetime';

import { loadMercadoLivreContext } from '../core/mercadoLivre';
import {
  enviarEstoqueManual,
  ManualPushGuardError,
  type PushEstoqueResponse,
} from './estoqueManual';

export type ContextoMercadoLivre = Awaited<ReturnType<typeof loadMercadoLivreContext>>;

/** A conta ready to be pushed to: its loaded context and one authenticated client. */
export interface ContaParaEnvioManual {
  integracaoId: string;
  ctx: ContextoMercadoLivre;
  api: MercadoLivreApi;
}

/**
 * Open a conta for a manual push, or throw `ManualPushGuardError`
 * (`ML_CONTA_PAUSADA`, 409) while it is rate-limit paused.
 *
 * The pause pre-check: the send handler's own gate is the backstop for a 429
 * stamped by a concurrent queue task mid-request; checking here first saves up
 * to 50 pointless calls and gives the operator the real message.
 */
export async function abrirContaParaEnvioManual(
  db: Firestore,
  integracaoId: string,
  nowMs: number,
): Promise<ContaParaEnvioManual> {
  const ctx = await loadMercadoLivreContext(db, integracaoId);

  const stateSnap = await estoqueMercadoLivreSyncCollection.docRef(db, {}, integracaoId).get();
  const pausedUntilUs = (stateSnap.data() ?? {}).pausedUntilUs as unknown;
  if (
    typeof pausedUntilUs === 'number' &&
    Number.isFinite(pausedUntilUs) &&
    pausedUntilUs > millisToMicros(nowMs)
  ) {
    throw new ManualPushGuardError(
      'ML_CONTA_PAUSADA',
      409,
      'O Mercado Livre limitou as requisições desta conta. Tente novamente em alguns minutos.',
      { pausadoAte: new Date(Math.floor(pausedUntilUs / 1000)).toISOString() },
    );
  }

  const channelCtx = await ctx.resolveChannelContext(nowMs);
  const api = createMercadoLivreApi({
    getAccessToken: channelCtx.getAccessToken,
    onAccessTokenRejected: channelCtx.invalidateAccessToken,
  });
  return { integracaoId, ctx, api };
}

/** Push the CURRENT ERP stock of `produtoIds` (1..50) through an opened conta. */
export function enviarEstoqueManualNaConta(
  db: Firestore,
  conta: ContaParaEnvioManual,
  args: { produtoIds: string[]; reenviarComErro: boolean },
  nowMs: number,
): Promise<PushEstoqueResponse> {
  const { ctx, api, integracaoId } = conta;
  return enviarEstoqueManual(
    db,
    { integracaoId, produtoIds: args.produtoIds, reenviarComErro: args.reenviarComErro },
    {
      nowMs,
      conta: ctx.conta,
      contaNome: typeof ctx.conta.nome === 'string' ? ctx.conta.nome : null,
      // Memoized: every send in this request reuses the ONE context already
      // resolved above instead of re-reading the integração + token per task.
      contextLoader: () => Promise.resolve(ctx),
      api,
    },
  );
}
