import { NextResponse } from 'next/server';
import { hasPerm, podeComprarEtiqueta } from '@delfrance/auth';
import {
  pedidoFreteIncidenteSchema,
  resultadoFreteIncidenteSchema,
} from '@delfrance/integrations-freight-br';
import { verifyCaller, PERM } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  isMelhorEnvioError,
  melhorEnvioErrorResponse,
  compraSemPermissaoResponse,
  compraEmAndamentoResponse,
} from '@/lib/freight/respond';
import { operarFreteIncidente } from '@/lib/freight/compraIncidente';
import { FreteIncidenteError, PrecoCarrinhoError } from '@/lib/freight/freteIncidente';

export const runtime = 'nodejs';
export async function POST(req: Request) {
  const inicio = Date.now();
  const auth = await verifyCaller(req, PERM.frete.read);
  if ('error' in auth) return auth.error;
  const { uid, permissions } = auth.caller;
  if (!hasPerm(permissions, PERM.pedido.read)) return compraSemPermissaoResponse();
  let body: unknown;
  try {
    body = await req.json();
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  const input = pedidoFreteIncidenteSchema.safeParse(body);
  if (!input.success)
    return NextResponse.json(
      { error: 'Confira os itens, volumes, contato e direção do frete.' },
      { status: 400 },
    );
  if (
    !['consultar', 'imprimir', 'dace'].includes(input.data.acao) &&
    (!hasPerm(permissions, PERM.pedido.write) || !podeComprarEtiqueta(permissions))
  )
    return compraSemPermissaoResponse();
  try {
    const result = await operarFreteIncidente(getAdminFirestore(), input.data, uid, inicio);
    return NextResponse.json(resultadoFreteIncidenteSchema.parse(result));
  } catch (err) {
    if (err instanceof FreteIncidenteError) {
      if (err.status === 423) return compraEmAndamentoResponse(null);
      return NextResponse.json(
        {
          error: err.message,
          code: 'ME_INCIDENTE',
          // The numbers that let the modal offer to buy at the cart's real price.
          ...(err instanceof PrecoCarrinhoError ? err.detalhes : {}),
        },
        { status: err.status },
      );
    }
    if (isMelhorEnvioError(err)) {
      return melhorEnvioErrorResponse(err, {
        rota: 'incidente',
        pedidoId: input.data.pedidoId,
        etapa: input.data.acao,
      });
    }
    throw err;
  }
}
