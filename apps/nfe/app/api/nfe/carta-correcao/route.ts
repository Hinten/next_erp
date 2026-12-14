/**
 * `POST /api/nfe/carta-correcao` — register a carta de correção eletrônica
 * (CC-e) for an authorized NF-e (RecepcaoEvento, tpEvento=110110).
 *
 * Reserves the next `nSeqEvento` in a transaction BEFORE the send (#1676), sends
 * the CC-e evento, and writes the outcome onto that `cartacorrecao` record. A
 * CC-e can be issued many times per NF-e (each a new sequence); a resend can
 * never register a second carta, because it lands on the same reservation.
 *
 * Returns:
 *   200 { …, cStat:'135', accepted:true, pending:false } — registrada e vinculada
 *   200 { …, cStat:'136', accepted:false, pending:true } — registrada, aguardando
 *        vínculo: an async re-send was enqueued (the client shows "em processamento"),
 *        the re-check resolves it to 135 or, past the cap, to error (#81)
 *   200 { …, reused:true } — nothing new was registered: the latest carta already
 *        holds this text, or a 573 was proved (consSit) to be this carta
 *   400  bad body / orchestrator precondition (missing chave, etc.)
 *   401  no/invalid token
 *   403  insufficient perm
 *   404  pedido / NF-e not found
 *   409  { code:'CCE_EM_ANDAMENTO', nSeqEvento } — a carta of this NF-e is still
 *        being sent (or its 573 verified); nothing was sent
 *   422  SEFAZ rejected the CC-e (any other cStat), or the NF-e isn't aprovada;
 *        { cStat:'573', code:'CCE_SEQUENCIA_OCUPADA', nSeqEventoSefazMax } — SEFAZ
 *        holds that sequence for a carta the ERP does not know
 *   500  transport error (the reservation stays in flight), or a failure before the
 *        send — XSD of the request, signer, produção guard (the reservation is closed)
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { NFeCertError, sanitizeNFeText } from '@delfrance/integrations-nfe';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { comPrazoSefazDaRequisicao } from '@/lib/nfe/prazo-sefaz';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { safeLog } from '@/lib/nfe/log';
import {
  cartaCorrecaoService,
  NFeCartaCorrecaoError,
  NFeCceEmAndamentoError,
  NFeCceSequenciaOcupadaError,
  NFeOrchestratorError,
  NFePedidoNotFoundError,
} from '@/lib/nfe/orchestrator';
import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';
import { createTaskScheduler } from '@/lib/nfe/tasks';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bodySchema = z
  .object({
    pedidoId: z.string().min(1).max(200),
    // The specific nfev4 doc id — a pedido may hold more than one NF-e.
    nfeId: z.string().min(1).max(200),
    // SEFAZ requires the correction text to be 15–1000 chars.
    xCorrecao: z.string().trim().min(15, 'xCorrecao deve ter ao menos 15 caracteres').max(1000),
  })
  // The builder sanitizes xCorrecao (drops SEFAZ-restricted chars, collapses
  // spaces) before emitting <xCorrecao>; validate the SANITIZED length so a
  // correction that passes .min(15) raw can't reach SEFAZ below the 15-char
  // minimum (which SEFAZ rejects — and rejected events count toward consumo
  // indevido).
  .refine((b) => (sanitizeNFeText(b.xCorrecao) ?? '').length >= 15, {
    message:
      'A correção fica com menos de 15 caracteres após remover caracteres não aceitos pela SEFAZ.',
    path: ['xCorrecao'],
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
    const result = await cartaCorrecaoService(
      getAdminFirestore(),
      runtimeInstance,
      body.pedidoId,
      body.nfeId,
      body.xCorrecao,
      createTaskScheduler(),
    );
    // 200 for both registrada (135) and aguardandoVinculo (136 → pending); only
    // a hard rejection (any other cStat) throws NFeCartaCorrecaoError → 422.
    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    if (e instanceof NFePedidoNotFoundError) {
      return authError(404, { error: e.message });
    }
    // Both before their parent's arm below.
    if (e instanceof NFeCceEmAndamentoError) {
      return authError(409, {
        error: e.message,
        code: 'CCE_EM_ANDAMENTO',
        nSeqEvento: e.nSeqEvento,
      });
    }
    if (e instanceof NFeCceSequenciaOcupadaError) {
      return authError(422, {
        error: e.message,
        cStat: e.cStat,
        xMotivo: e.xMotivo,
        code: 'CCE_SEQUENCIA_OCUPADA',
        nSeqEvento: e.nSeqEvento,
        nSeqEventoSefazMax: e.nSeqEventoSefazMax,
      });
    }
    if (e instanceof NFeCartaCorrecaoError) {
      // Surface the SEFAZ cStat + xMotivo (when present) so the client can show
      // a clean rejection message instead of the raw error string.
      return authError(422, { error: e.message, cStat: e.cStat, xMotivo: e.xMotivo });
    }
    if (e instanceof NFeOrchestratorError) {
      return authError(400, { error: e.message });
    }
    if (e instanceof NFeCertError) {
      // No SEFAZ contact — per-filial cert pre-flight failure. The `code` lets
      // the client show the pt-BR message instead of "SEFAZ rejected".
      return authError(422, { error: e.message, code: e.name });
    }
    safeLog('error', '[nfe/carta-correcao]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}

export const POST = comPrazoSefazDaRequisicao(tratarPost);
