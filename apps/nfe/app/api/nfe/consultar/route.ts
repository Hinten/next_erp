/**
 * `GET /api/nfe/consultar?chave=<44>` — recovery query.
 *
 * Runs `consultarSituacaoNFe` against SEFAZ. Returns the typed
 * `TRetConsSitNFe` plus a flattened `{ cStat, xMotivo, nProt? }`
 * for caller convenience.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { CHAVE_NFE_REGEX } from '@delfrance/schemas';
import { NFeCertError, consultarSituacaoNFe } from '@delfrance/integrations-nfe';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { comPrazoSefazDaRequisicao } from '@/lib/nfe/prazo-sefaz';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { resolveFilialRuntimeByCnpj } from '@/lib/nfe/filial-cert';
import { safeLog } from '@/lib/nfe/log';
import { sefazCallFor, tpEmisFromChave } from '@/lib/nfe/orchestrator/sefaz-call';
import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const querySchema = z.object({
  // ⚠️ The shared constant, not a local `\d{44}`: the chave's positions 6–17 are
  // the emitente CNPJ, which RFB IN 2.229/2024 allows to be alphanumeric.
  // `CHAVE_NFE_REGEX` mirrors the XSD's own `TChNFe` facet and is strictly
  // NARROWER than the old rule outside that window, so this is a drop-in.
  chave: z.string().regex(CHAVE_NFE_REGEX, 'chave deve ter 44 caracteres no formato da NF-e'),
});

async function tratarGet(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.fiscal.read);
  if ('error' in auth) return auth.error;

  const url = new URL(req.url);
  let query: z.infer<typeof querySchema>;
  try {
    query = querySchema.parse({ chave: url.searchParams.get('chave') ?? '' });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return authError(400, { error: e.issues[0]?.message ?? 'bad query' });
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

  // The consulta signs the mTLS handshake with the cert of the filial that owns
  // the NF-e — resolved from the emit CNPJ in the chave (positions 6–20).
  let rt;
  try {
    rt = await resolveFilialRuntimeByCnpj(getAdminFirestore(), base, query.chave.slice(6, 20));
  } catch (e) {
    if (e instanceof NFeCertError) return authError(422, { error: e.message, code: e.name });
    throw e;
  }

  try {
    // The chave's own tpEmis digit (position 35) routes the consulta to the
    // authorizer that owns the NF-e (home SEFAZ, SVC-AN or SVC-RS).
    const ret = await consultarSituacaoNFe(
      sefazCallFor(rt, tpEmisFromChave(query.chave), 'NfeConsultaProtocolo'),
      { chave: query.chave },
    );
    const protInf = ret.protNFe?.infProt;
    return NextResponse.json({
      chave: query.chave,
      cStat: protInf?.cStat ?? ret.cStat,
      xMotivo: protInf?.xMotivo ?? ret.xMotivo,
      nProt: protInf?.nProt ?? null,
      raw: ret,
    });
    // Last-resort 500 on purpose: an `NFeTransportError` carries the raw SEFAZ
    // reply, so the error is logged only through the redacting `safeLog`
    // (rule 9). A rethrow would hand Next the raw error object to log.
    // eslint-disable-next-line delfrance/no-error-as-sole-instanceof -- last-resort 500, logged redacted
  } catch (e) {
    safeLog('error', '[nfe/consultar]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}

export const GET = comPrazoSefazDaRequisicao(tratarGet);
