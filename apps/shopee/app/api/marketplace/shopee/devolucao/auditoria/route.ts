/**
 * `POST /api/marketplace/shopee/devolucao/auditoria` — "Auditar devolução no
 * marketplace": run ONE check of a devolução's Shopee origin order now and
 * answer the stored block (`ROTAS_AUDITORIA_DEVOLUCAO.shopee.auditoria`). The ML
 * twin is `apps/mercado-livre/app/api/marketplace/mercado-livre/devolucao/auditoria`.
 *
 * Body: `{ integracaoId, pedidoOrigemId, entradaId }`
 * (`pedidoAuditoriaDevolucaoSchema`, strict). Nothing in it is trusted: the
 * shared core (`conferirAuditoriaDevolucao`) re-reads the entrada, its link to
 * the origin, the operação switch and the origin's conta before any Shopee call,
 * and writes the result under its watermark. The Shopee reads are
 * `devolucoes/leitorAuditoria.ts`; the verdict is `devolucoes/auditoria.ts`.
 *
 * Answers (all `Cache-Control: no-store` — a cached verdict would outlive the
 * marketplace state it describes):
 * - 400 `SHOPEE_AUDITORIA_CORPO_INVALIDO` — not JSON, or not the contract;
 * - 200 `{ auditoria }` — the block as stored after the check (also when the
 *   check found the audit no longer applicable and closed it `indisponivel`);
 * - 422 `{ error }` — no audit exists and the target is not one this backend
 *   may audit: `error` is the core's `motivoAlvoInvalido`
 *   (`auditoria-nao-aplicavel` / `pedido-nao-importado`);
 * - the shared Shopee error mapper for OUR misconfiguration (a missing env var
 *   is a `ShopeeConfigError` the reader rethrows). Provider failures never get
 *   here: the reader turns them into `desconhecido` verdicts.
 *
 * ⚠️ Gated on `PERM.pedido.write`: the check WRITES the audit incidente on the
 * origin pedido, and the devolução it audits was created by the same role.
 */
import { NextResponse } from 'next/server';
import { conferirAuditoriaDevolucao } from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { isShopeeError, shopeeErrorResponse } from '@/lib/shopee/core/respond';
import {
  criarCacheMetricasShopee,
  criarLeitorAuditoriaShopee,
} from '@/lib/shopee/devolucoes/leitorAuditoria';
import {
  ERRO_AUDITORIA_ILEGIVEL,
  depsDeAuditoria,
  lerPedidoAuditoria,
} from '@/lib/shopee/devolucoes/rotaAuditoria';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function responder(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.pedido.write);
  if ('error' in auth) return auth.error;

  const lido = await lerPedidoAuditoria(req);
  if (!lido.ok) return NextResponse.json(lido.corpo, { status: 400 });

  const db = getAdminFirestore();
  // The route's ONE clock read: the watermark and the aviso clock.
  const deps = depsDeAuditoria(Date.now());
  try {
    const conferencia = await conferirAuditoriaDevolucao(
      db,
      lido.pedido,
      CANAL_AUDITORIA_DEVOLUCAO.shopee,
      // A fresh metric cache per request: it never outlives the call.
      criarLeitorAuditoriaShopee({
        db,
        agoraUs: deps.agoraUs,
        cacheMetricas: criarCacheMetricasShopee(),
      }),
      deps,
    );
    if (conferencia.auditoria === null) {
      return NextResponse.json(
        { error: conferencia.motivoAlvoInvalido ?? ERRO_AUDITORIA_ILEGIVEL },
        { status: 422 },
      );
    }
    return NextResponse.json({ auditoria: conferencia.auditoria });
  } catch (err) {
    if (isShopeeError(err)) return shopeeErrorResponse(err);
    throw err;
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const res = await responder(req);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
