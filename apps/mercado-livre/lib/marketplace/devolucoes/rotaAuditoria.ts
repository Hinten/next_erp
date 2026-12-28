/**
 * The request half shared by the audit routes (`devolucao/auditoria`, `…/ciente` and
 * `…/consulta`): the body parse and the no-store JSON responder. It lives here
 * because a Next route file may export only its handlers and route config.
 */
import { NextResponse } from 'next/server';
import {
  type PedidoAuditoriaDevolucao,
  type PedidoConsultaDevolucao,
  pedidoAuditoriaDevolucaoSchema,
  pedidoConsultaDevolucaoSchema,
} from '@delfrance/schemas';
import type { z } from 'zod';

/** JSON with `Cache-Control: no-store` — an audit answer is per-request state. */
export function jsonSemCache(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function corpoInvalido(error: string): NextResponse {
  return jsonSemCache({ error, code: 'ML_BODY_INVALIDO' }, 400);
}

/** The 400 of `auditoria` and `ciente` for a body that is not JSON or does not parse. */
export function corpoAuditoriaInvalido(): NextResponse {
  return corpoInvalido('Body inválido: integracaoId, pedidoOrigemId e entradaId são obrigatórios.');
}

/** The 400 of `consulta`. */
export function corpoConsultaInvalido(): NextResponse {
  return corpoInvalido('Body inválido: envie só integracaoId e pedidoOrigemId.');
}

/** The validated body, or `null` (not JSON, or not the contract). */
async function lerCorpo<T>(req: Request, schema: z.ZodType<T>): Promise<T | null> {
  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = schema.safeParse(corpo);
  return parsed.success ? parsed.data : null;
}

export function lerPedidoAuditoria(req: Request): Promise<PedidoAuditoriaDevolucao | null> {
  return lerCorpo(req, pedidoAuditoriaDevolucaoSchema);
}

export function lerPedidoConsulta(req: Request): Promise<PedidoConsultaDevolucao | null> {
  return lerCorpo(req, pedidoConsultaDevolucaoSchema);
}
