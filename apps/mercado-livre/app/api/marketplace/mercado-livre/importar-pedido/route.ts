import { NextResponse } from 'next/server';
import { PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } from '@delfrance/auth';
import { MercadoLivreHttpError } from '@delfrance/integrations-mercado-livre';
import {
  mercadoLivreImportarPedidoInputSchema,
  type MercadoLivreImportarPedidoResult,
} from '@delfrance/schemas';

import { verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMercadoLivreContext } from '@/lib/marketplace/core/mercadoLivre';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';
import { MlEnvioItensDivergentesError } from '@/lib/marketplace/pedidos/orderImport';
import { OrderItemsIncompleteError } from '@/lib/marketplace/pedidos/orderMapping';
import { runOrderImport } from '@/lib/marketplace/pedidos/runOrderImport';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE);
  if ('error' in auth) return auth.error;

  let json: unknown;
  try {
    json = await req.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: 'Body JSON inválido.' }, { status: 400 });
    }
    throw err;
  }

  const input = mercadoLivreImportarPedidoInputSchema.safeParse(json);
  if (!input.success) {
    return NextResponse.json(
      { error: 'Selecione uma conta e informe um número de pedido válido do Mercado Livre.' },
      { status: 400 },
    );
  }

  const { integracaoId } = input.data;
  const orderId = Number(input.data.orderId);
  const db = getAdminFirestore();
  try {
    const ctx = await loadMercadoLivreContext(db, integracaoId);
    if (!ctx.conta.ativo) {
      return NextResponse.json(
        { error: 'Selecione uma conta Mercado Livre ativa.', code: 'ML_CONTA_INATIVA' },
        { status: 409 },
      );
    }

    const result = await runOrderImport(db, ctx, orderId);
    if (result.skipped === 'seller-mismatch') {
      return NextResponse.json(
        { error: 'O pedido não pertence à conta selecionada.', code: 'ML_PEDIDO_CONTA_DIVERGENTE' },
        { status: 422 },
      );
    }
    if (result.skipped === 'no-buyer') {
      return NextResponse.json(
        {
          error: 'O Mercado Livre ainda não informou o comprador. Tente novamente mais tarde.',
          code: 'ML_PEDIDO_INCOMPLETO',
        },
        { status: 422 },
      );
    }
    if (result.pedidoId == null) throw new Error('Order import completed without a pedido ID.');
    return NextResponse.json({
      pedidoId: result.pedidoId,
      created: result.created,
    } satisfies MercadoLivreImportarPedidoResult);
  } catch (err) {
    // A missing related resource can fail the import after the pedido was saved.
    if (
      err instanceof MercadoLivreHttpError &&
      (err.status === 404 || err.status === 403) &&
      err.endpoint?.method === 'GET' &&
      (err.endpoint.path === `/orders/${orderId}` || err.endpoint.path === `/packs/${orderId}`)
    ) {
      return NextResponse.json(
        {
          error: 'Pedido indisponível para a conta selecionada. Confira o número e a conta.',
          code: 'ML_PEDIDO_INDISPONIVEL',
        },
        { status: 404 },
      );
    }
    if (err instanceof OrderItemsIncompleteError) {
      return NextResponse.json(
        {
          error: 'O Mercado Livre retornou itens incompletos. Tente novamente mais tarde.',
          code: 'ML_PEDIDO_INCOMPLETO',
        },
        { status: 422 },
      );
    }
    if (err instanceof MlEnvioItensDivergentesError) {
      return NextResponse.json(
        {
          error: 'Os itens do pedido divergem do envio. Revise o incidente registrado no pedido.',
          code: 'ML_PEDIDO_ENVIO_DIVERGENTE',
        },
        { status: 409 },
      );
    }
    if (isMercadoLivreError(err)) return mercadoLivreErrorResponse(err);
    throw err;
  }
}
