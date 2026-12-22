/**
 * `POST /api/nfe/inutilizar` — burn an unused NF-e número range
 * (NfeInutilizacao4). Synchronous; on cStat=102 the range is homologada.
 *
 * Returns:
 *   200 { filialId, serie, nNFIni, nNFFin, cStat:'102', xMotivo, nProt, aprovada, reconciled } — homologado
 *   400  bad body / range (nNFIni > nNFFin) / filial not found
 *   401  no/invalid token
 *   403  insufficient perm
 *   409  aborted: a número in the range belongs to an authorized NF-e (consumo indevido)
 *   422  code INUTILIZACAO_NAO_SE_APLICA — the filial is in AC/BA/SP and the date is
 *        01/11/2026 or later (Ajuste SINIEF nº 40/2026); nothing was sent to SEFAZ
 *   422  SEFAZ rejected the inutilização
 *   500  signer / transport error
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { NFeCertError, NFeInutilizacaoError, sanitizeNFeText } from '@delfrance/integrations-nfe';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { comPrazoSefazDaRequisicao } from '@/lib/nfe/prazo-sefaz';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { safeLog } from '@/lib/nfe/log';
import {
  inutilizarNumeracao,
  NFeInutilizacaoAbortedError,
  NFeInutilizacaoNaoSeAplicaError,
  NFeOrchestratorError,
} from '@/lib/nfe/orchestrator';
import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bodySchema = z
  .object({
    filialId: z.string().min(1).max(200),
    serie: z.number().int().min(0).max(999),
    nNFIni: z.number().int().min(1).max(999_999_999),
    nNFFin: z.number().int().min(1).max(999_999_999),
    xJust: z.string().trim().min(15, 'xJust deve ter ao menos 15 caracteres').max(255),
  })
  .refine((b) => b.nNFIni <= b.nNFFin, {
    message: 'nNFIni deve ser ≤ nNFFin',
    path: ['nNFIni'],
  })
  // The builder sanitizes xJust (drops SEFAZ-restricted chars, collapses spaces)
  // before emitting <xJust>; validate the SANITIZED length so a justification
  // that passes .min(15) raw can't reach SEFAZ below the 15-char minimum (which
  // SEFAZ rejects — and rejected inutilizações count toward consumo indevido).
  .refine((b) => (sanitizeNFeText(b.xJust) ?? '').length >= 15, {
    message:
      'A justificativa fica com menos de 15 caracteres após remover caracteres não aceitos pela SEFAZ.',
    path: ['xJust'],
  });

async function tratarPost(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.fiscal.write);
  if ('error' in auth) return auth.error;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (e) {
    if (e instanceof z.ZodError) {
      return authError(400, { error: 'Bad body', code: e.issues[0]?.message });
    }
    if (e instanceof SyntaxError) {
      return authError(400, { error: 'Bad JSON body' });
    }
    throw e;
  }

  let runtimeInstance;
  try {
    runtimeInstance = getNFeRuntime();
  } catch (e) {
    // A misconfigured deploy (NFE_AMBIENTE / NFE_UF / TLS chain) → 503.
    // Anything else is a bug and must surface, not hide behind a 503.
    if (!isNFeRuntimeMisconfig(e)) throw e;
    return authError(503, { error: 'NF-e runtime not ready', code: e.message });
  }

  try {
    const result = await inutilizarNumeracao(getAdminFirestore(), runtimeInstance, body);
    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    if (e instanceof NFeInutilizacaoAbortedError) {
      return authError(409, { error: e.message, code: 'INUTILIZACAO_ABORTED' });
    }
    if (e instanceof NFeInutilizacaoNaoSeAplicaError) {
      // Pre-send refusal — the `code` keeps the client from reading it as a
      // SEFAZ rejection (the generic 422 mapping).
      return authError(422, { error: e.message, code: 'INUTILIZACAO_NAO_SE_APLICA' });
    }
    if (e instanceof NFeInutilizacaoError) {
      return authError(422, { error: e.message });
    }
    if (e instanceof NFeOrchestratorError) {
      return authError(400, { error: e.message });
    }
    if (e instanceof NFeCertError) {
      // No SEFAZ contact — per-filial cert pre-flight failure. The `code` lets
      // the client show the pt-BR message instead of "SEFAZ rejected".
      return authError(422, { error: e.message, code: e.name });
    }
    safeLog('error', '[nfe/inutilizar]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}

export const POST = comPrazoSefazDaRequisicao(tratarPost);
