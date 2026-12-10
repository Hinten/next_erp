import { NextResponse } from 'next/server';
import { PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } from '@delfrance/auth';
import {
  importarPedidoShopeeInputSchema,
  SHOPEE_PEDIDO_NAO_ENCONTRADO,
  STATUS_IMPORTACAO_PEDIDO_SHOPEE,
  type RespostaImportarPedidoShopee,
} from '@delfrance/schemas';

import { verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { isShopeeError, shopeeErrorResponse } from '@/lib/shopee/core/respond';
import { loadShopeeContext } from '@/lib/shopee/core/shopee';
import { ShopeeContaSemShopIdError } from '@/lib/shopee/core/tokenStore';
import {
  importarPedidoShopee,
  type ResultadoImportacaoPedidoShopee,
} from '@/lib/shopee/pedidos/importarPedido';
import { lerJsonDoCorpo } from '@/lib/shopee/produtos/corpoImportacao';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function statusDaImportacao(
  resultado: ResultadoImportacaoPedidoShopee,
): RespostaImportarPedidoShopee['status'] {
  if (resultado.acao === 'criado') return STATUS_IMPORTACAO_PEDIDO_SHOPEE.criado;
  if (
    resultado.acao === 'atualizado' ||
    resultado.pagamentosGravados > 0 ||
    resultado.acaoFrete === 'atualizado'
  ) {
    return STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado;
  }
  return STATUS_IMPORTACAO_PEDIDO_SHOPEE.semAlteracoes;
}

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE);
  if ('error' in auth) return auth.error;

  const json = await lerJsonDoCorpo(req);
  if (!json.ok) return NextResponse.json({ error: json.erro }, { status: 400 });
  const input = importarPedidoShopeeInputSchema.safeParse(json.valor);
  if (!input.success) {
    return NextResponse.json(
      { error: 'Selecione uma conta Shopee e informe um único número do pedido.' },
      { status: 400 },
    );
  }
  const { integracaoId, orderSn } = input.data;
  const nowMs = Date.now();

  try {
    const db = getAdminFirestore();
    const ctx = await loadShopeeContext(db, integracaoId);
    const shopId = ctx.conta.shop_id;
    if (shopId == null) {
      throw new ShopeeContaSemShopIdError(
        'A integração selecionada ainda não tem uma loja Shopee.',
      );
    }
    const client = ctx.createShopClient();
    const resultado = await importarPedidoShopee(
      db,
      { integracaoId: ctx.integracaoId, shopId, orderSn, nowMs },
      { clientFor: async () => client },
    );

    if (resultado.acao === 'ignorado-inexistente') {
      return NextResponse.json(
        {
          code: SHOPEE_PEDIDO_NAO_ENCONTRADO,
          error: 'Pedido não encontrado na loja Shopee selecionada.',
        },
        { status: 404 },
      );
    }
    if (resultado.pedidoId === null) throw new Error('A importação não retornou o ID do pedido.');

    return NextResponse.json({
      pedidoId: resultado.pedidoId,
      status: statusDaImportacao(resultado),
    } satisfies RespostaImportarPedidoShopee);
  } catch (err) {
    if (isShopeeError(err)) return shopeeErrorResponse(err);
    throw err;
  }
}
