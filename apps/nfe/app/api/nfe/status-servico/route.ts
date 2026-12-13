/**
 * `GET /api/nfe/status-servico` — SEFAZ availability check (NfeStatusServico4).
 *
 * The decision-support half of manual contingency: before flipping the
 * filial's `contingencia_modo`, the operator checks whether the home SEFAZ
 * is down (cStat 108/109) and whether the SVC is answering (107; 113/114 =
 * SVC em desativação / desabilitada).
 *
 * Query: `?target=normal|svc` — `normal` asks the home SEFAZ, `svc` asks the
 * UF's SVC environment. Both query the **issuer's** cUF.
 *
 * Returns:
 *   200  { target, authorizer, cStat, xMotivo, dhRecbto, tMed, category }
 *   400  bad query
 *   401  no/invalid token
 *   403  insufficient perm (needs PERM.fiscal.read)
 *   502  SEFAZ/SVC unreachable (transport error — itself a "down" signal)
 *   503  runtime not ready
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
  NFeCertError,
  NFeTransportError,
  classifyCStat,
  consultarStatusServico,
  cUFFromUF,
  svcAuthorizerForUF,
  type CUFCode,
} from '@delfrance/integrations-nfe';
import type { UF } from '@delfrance/schemas';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { safeLog } from '@/lib/nfe/log';
import { resolveFilialRuntime } from '@/lib/nfe/filial-cert';
import { sefazCallFor } from '@/lib/nfe/orchestrator/sefaz-call';
import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const querySchema = z.object({
  target: z.enum(['normal', 'svc']).default('normal'),
  // The status check signs the mTLS handshake with this filial's cert — the
  // service boots without a shared env cert, so the caller names the filial.
  filialId: z.string().min(1).max(200),
});

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.fiscal.read);
  if ('error' in auth) return auth.error;

  let query: z.infer<typeof querySchema>;
  try {
    const url = new URL(req.url);
    query = querySchema.parse(Object.fromEntries(url.searchParams));
  } catch (e) {
    if (e instanceof z.ZodError) {
      return authError(400, { error: 'Bad query', code: e.issues[0]?.message });
    }
    throw e;
  }

  let base;
  try {
    base = getNFeRuntime();
  } catch (e) {
    // A misconfigured deploy (NFE_AMBIENTE / NFE_UF / TLS chain) → 503.
    // Anything else is a bug and must surface, not hide behind a 503.
    if (!isNFeRuntimeMisconfig(e)) throw e;
    return authError(503, { error: e.message });
  }

  let rt;
  try {
    rt = await resolveFilialRuntime(getAdminFirestore(), base, query.filialId);
  } catch (e) {
    if (e instanceof NFeCertError) return authError(422, { error: e.message, code: e.name });
    throw e;
  }

  try {
    const uf = base.uf as UF;
    // `svc` routes through the same tpEmis-aware helper emission uses: the
    // UF's SVC authorizer (6 = SVC-AN, 7 = SVC-RS). The consStatServ payload
    // still carries the ISSUER's cUF — that's who we ask the SVC about.
    const authorizer = query.target === 'svc' ? svcAuthorizerForUF(uf) : 'sefaz';
    const call = sefazCallFor(
      rt,
      query.target === 'svc' ? (authorizer === 'svc-an' ? 6 : 7) : 1,
      'NfeStatusServico',
    );
    const ret = await consultarStatusServico(
      { ...call, timeoutMs: 12_000 },
      { cUF: cUFFromUF(uf) as CUFCode },
    );
    return NextResponse.json({
      target: query.target,
      authorizer,
      cStat: ret.cStat,
      xMotivo: ret.xMotivo,
      dhRecbto: ret.dhRecbto ?? null,
      tMed: ret.tMed ?? null,
      category: classifyCStat(ret.cStat),
    });
  } catch (e) {
    if (e instanceof NFeTransportError) {
      const cause = e.cause;
      if (
        cause &&
        typeof cause === 'object' &&
        'code' in cause &&
        (cause.code === 'ECONNABORTED' || cause.code === 'ETIMEDOUT')
      ) {
        return authError(504, { error: 'Tempo limite excedido ao consultar o serviço fiscal.' });
      }
      // Unreachable IS an answer for this endpoint — surface it as a typed
      // "down" payload instead of a generic 500.
      return authError(502, {
        error: `${query.target === 'svc' ? 'SVC' : 'SEFAZ'} inacessível: ${e.message}`,
        code: 'NFeTransportError',
      });
    }
    safeLog('error', '[nfe/status-servico]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}
