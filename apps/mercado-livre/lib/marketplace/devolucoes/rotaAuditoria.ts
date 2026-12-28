/**
 * The request half shared by the two audit routes (`devolucao/auditoria` and
 * `…/ciente`): the body parse and the no-store JSON responder. It lives here
 * because a Next route file may export only its handlers and route config.
 */
import { NextResponse } from 'next/server';
import { type PedidoAuditoriaDevolucao, pedidoAuditoriaDevolucaoSchema } from '@delfrance/schemas';

/** JSON with `Cache-Control: no-store` — an audit answer is per-request state. */
export function jsonSemCache(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** The 400 both routes answer for a body that is not JSON or does not parse. */
export function corpoAuditoriaInvalido(): NextResponse {
  return jsonSemCache(
    {
      error: 'Body inválido: integracaoId, pedidoOrigemId e entradaId são obrigatórios.',
      code: 'ML_BODY_INVALIDO',
    },
    400,
  );
}

/** The validated body, or `null` (not JSON, or not `pedidoAuditoriaDevolucaoSchema`). */
export async function lerPedidoAuditoria(req: Request): Promise<PedidoAuditoriaDevolucao | null> {
  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  const parsed = pedidoAuditoriaDevolucaoSchema.safeParse(corpo);
  return parsed.success ? parsed.data : null;
}
