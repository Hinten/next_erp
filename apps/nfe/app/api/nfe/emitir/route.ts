/**
 * `POST /api/nfe/emitir` — generate + sign + persist (estado='enviando')
 * + send to SEFAZ + apply outcome.
 *
 * Persist-before-send is the anti-loss invariant — see
 * `lib/nfe/orchestrator.ts:emitirPedido` and the master plan's
 * "Cert lifecycle (operations)" / A8 sections.
 *
 * Returns:
 *   200 { nfeId, estado, chave, nRec, cStat, xMotivo }   — happy paths (incl. 103, 100, 105)
 *   400  bad body; an operator-fixable cadastro/fiscal error (nothing written or sent)
 *   401  no/invalid token
 *   403  insufficient perm
 *   404  pedido not found
 *   409  bloquearEmissaoNFe set on the pedido
 *   422  SEFAZ rejected (cStat that maps to estado='rejeitada')
 *   500  generator / sign / transport error
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { NFeCertError, NFePartiesError } from '@delfrance/integrations-nfe';
import { ESTADO_NFE } from '@delfrance/schemas';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { comPrazoSefazDaRequisicao } from '@/lib/nfe/prazo-sefaz';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { safeLog } from '@/lib/nfe/log';
import {
  emitirPedido,
  NFeBlockedError,
  NFeEnvioSemRespostaError,
  NFeOrchestratorError,
  NFePedidoNotFoundError,
} from '@/lib/nfe/orchestrator';
import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';
import { createTaskScheduler, NFeTasksConfigError } from '@/lib/nfe/tasks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bodySchema = z.object({
  pedidoId: z.string().min(1).max(200),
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
    const result = await emitirPedido(
      getAdminFirestore(),
      runtimeInstance,
      body.pedidoId,
      createTaskScheduler(),
    );
    const status = result.estado === ESTADO_NFE.rejeitada ? 422 : 200;
    return NextResponse.json(result, { status });
  } catch (e) {
    if (e instanceof NFeTasksConfigError) {
      // Deploy-config gap (fail-fast): Cloud Tasks env missing and not
      // explicitly disabled. Same class of error as runtime-not-ready.
      return authError(503, { error: e.message, code: e.name });
    }
    if (e instanceof NFePedidoNotFoundError) {
      return authError(404, { error: e.message });
    }
    if (e instanceof NFeBlockedError) {
      return authError(409, { error: e.message });
    }
    if (e instanceof NFeOrchestratorError) {
      return authError(400, { error: e.message, ...(e.code && { code: e.code }) });
    }
    if (e instanceof NFeEnvioSemRespostaError) {
      // SEFAZ never answered the send. Already recorded (the anchor marked, an
      // enviNfe audit row) and deliberately NOT retried: the operator re-sends.
      // Still a 5xx — the outcome is unknown, not a rejection — with a `code`
      // apps/web reads to say exactly that. `e.message` is the pt-BR guidance;
      // the transport detail stays in the log and on the doc, never `cause`.
      safeLog('warn', '[nfe/emitir]', e.message);
      return authError(500, { error: e.message, code: e.name });
    }
    if (e instanceof NFePartiesError) {
      // A generator-only class, raised while the NF-e is being BUILT — inside the
      // allocation transaction, before its first write and before any send. The
      // pre-flight (`validarDestinatario`) converts the destinatário's to a 400
      // already; this catches any other (the emitente's, a delivery recebedor's)
      // so the operator reads the cadastro fix instead of a 500 that apps/web
      // must call "may have been sent".
      return authError(400, { error: e.message, code: e.name });
    }
    if (e instanceof NFeCertError) {
      // No SEFAZ contact — a per-filial cert pre-flight failure (no stored cert /
      // wrong key / expired). User-actionable: upload the filial's A1. The `code`
      // lets the client surface the pt-BR message instead of "SEFAZ rejected".
      return authError(422, { error: e.message, code: e.name });
    }
    // Library errors (NFeXsdValidationError, NFeSignatureError, NFeTransportError, …)
    // surface as 500 with their structured message. `safeLog` runs every
    // arg through `redactSensitive` first, so the `responseBody` field
    // that `NFeTransportError` carries (raw SEFAZ SOAP reply — can echo
    // signed XML on cStat=215/225) never reaches stdout. Belt-and-
    // suspenders on top of the transport layer's `sanitizeTransportError`,
    // which already strips the httpsAgent.
    safeLog('error', '[nfe/emitir]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}

export const POST = comPrazoSefazDaRequisicao(tratarPost);
