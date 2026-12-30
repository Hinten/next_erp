import { INTEGRACAO_TIPO, marcasDaContaShopee, vinculoShopeeEhDaConta } from '@delfrance/schemas';
import { shopeePreflightResult } from '@delfrance/schemas/shopee-preflight';
import {
  integracaoCollection,
  marcaShopeeCollection,
  produtoExtraDataCollection,
  produtoShopeeLinkCollection,
} from '@delfrance/data/admin/collections';
import { parentProduct } from './mlCommon';
import { McpError, type ToolContext } from './types';

const MAX_VINCULOS = 50;
const MAX_MARCAS = 1000;

/** The account, active and of Shopee, and what the preflight answered about it. */
export async function shopeeAccount(ctx: ToolContext, integracaoId: string) {
  const snap = await ctx.tx.get(integracaoCollection.docRef(ctx.db, {}, integracaoId));
  const account = snap.data();
  if (!account?.ativo || account.tipo !== INTEGRACAO_TIPO.shopee)
    throw new McpError('Conta da Shopee ausente ou inativa.');
  const remote = ctx.remote == null ? null : shopeePreflightResult.parse(ctx.remote);
  if (remote && account.shop_id !== remote.shopId)
    throw new McpError('A conta mudou durante a consulta.');
  return remote;
}

/** A parent product, its own description, and its Shopee links in every account. */
export async function shopeeProduct(ctx: ToolContext, produtoId: string, integracaoId: string) {
  const { tx, db } = ctx;
  const { parent, produto } = await parentProduct(ctx, produtoId);
  const extra = await tx.get(produtoExtraDataCollection.docRef(db, { produtoId }, 'singleton'));
  const descricao: unknown = extra.get('descricao');
  const rows = await tx.get(
    produtoShopeeLinkCollection.ref(db, { produtoId }).limit(MAX_VINCULOS + 1),
  );
  if (rows.size > MAX_VINCULOS)
    throw new McpError('Anúncios demais neste produto. Use a tela do produto.');
  // Raw on purpose: the shared Shopee rules read the stored document, legacy shapes included.
  const vinculos = rows.docs.map((d): { id: string; data: Record<string, unknown> } => ({
    id: d.id,
    data: d.data(),
  }));
  return {
    bruto: parent.data()!,
    produto,
    descricao: typeof descricao === 'string' ? descricao : null,
    vinculos,
    daConta: vinculos.filter((v) => vinculoShopeeEhDaConta(v.data, integracaoId)),
  };
}

/** The brands an operator registered for the account. */
export async function shopeeBrands(ctx: ToolContext, integracaoId: string) {
  const rows = await ctx.tx.get(
    marcaShopeeCollection.ref(ctx.db, { integracaoId }).limit(MAX_MARCAS + 1),
  );
  if (rows.size > MAX_MARCAS)
    throw new McpError('Marcas demais nesta conta. Use a tela do canal Shopee.');
  return marcasDaContaShopee(rows.docs.map((d) => ({ id: d.id, data: d.data() }))).marcas;
}
