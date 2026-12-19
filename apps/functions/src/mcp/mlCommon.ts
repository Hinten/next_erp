import { PERM } from '@delfrance/auth';
import {
  INTEGRACAO_TIPO,
  mlSizeChartsForContaSchema,
  refMatchesIntegracao,
} from '@delfrance/schemas';
import { mlPreflightResult, mlDocumentId } from '@delfrance/schemas/mercado-livre';
import {
  integracaoCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import { contaRefForms } from '@delfrance/data/admin/produtos';
import type { Firestore } from 'firebase-admin/firestore';
import { PRODUTO_INEXISTENTE } from './catalogBase';
import { McpError, type ToolContext } from './types';

export const see = PERM.produto.read | PERM.integracao.read;
export const edit = see | PERM.produto.write;
export async function accountAndPreflight(ctx: ToolContext, integracaoId: string) {
  const { tx, db } = ctx;
  const snap = await tx.get(integracaoCollection.docRef(db, {}, integracaoId));
  const account = snap.data();
  if (!account?.ativo || account.tipo !== INTEGRACAO_TIPO.mercadoLivre)
    throw new McpError('Conta do Mercado Livre ausente ou inativa.');
  const remote = ctx.remote == null ? null : mlPreflightResult.parse(ctx.remote);
  if (remote && account.user_id !== remote.sellerId)
    throw new McpError('A conta mudou durante a consulta.');
  return { account, remote };
}
export async function verifiedAccount(ctx: ToolContext, integracaoId: string) {
  return (await accountAndPreflight(ctx, integracaoId)).remote;
}

export async function productFamily(ctx: ToolContext, produtoId: string, integracaoId: string) {
  const { tx, db } = ctx;
  const parent = await tx.get(produtoCollection.docRef(db, {}, produtoId));
  if (!parent.exists) throw new McpError(PRODUTO_INEXISTENTE);
  if (parent.get('paiId')) throw new McpError('Selecione o produto pai.');
  const produto = produtoCollection.parseRead(parent.data(), parent.ref.path);
  const childDocs = await tx.get(
    produtoCollection.ref(db, {}).where('paiId', '==', produtoId).limit(101),
  );
  const refs = produtoMercadoLivreLinkCollection.ref(db, { produtoId });
  const listingDocs = await tx.get(
    refs.where('contaOuterRef', 'in', contaRefForms(integracaoId)).limit(51),
  );
  if (childDocs.size > 100 || listingDocs.size > 50)
    throw new McpError('Família grande demais para uma revisão completa. Use a tela do produto.');
  const links = listingDocs.docs.map((doc) => {
    const link = produtoMercadoLivreLinkCollection.parseRead(doc.data(), doc.ref.path);
    if (!refMatchesIntegracao(link.contaOuterRef, integracaoId))
      throw new McpError('Conta incompatível.');
    return { linkDocId: doc.id, link };
  });
  const children = childDocs.docs.map((doc) => ({
    id: doc.id,
    produto: produtoCollection.parseRead(doc.data(), doc.ref.path),
  }));
  return { parent, produto, links, children };
}

/**
 * Whether the product has any listing in the account, read outside a transaction.
 * Only an input to skip a provider preflight: the tool reads the links again in
 * its own transaction and blocks any listing that has no preflight to back it.
 */
export async function listedInAccount(db: Firestore, produtoId: string, integracaoId: string) {
  const rows = await produtoMercadoLivreLinkCollection
    .ref(db, { produtoId: mlDocumentId.parse(produtoId) })
    .where('contaOuterRef', 'in', contaRefForms(mlDocumentId.parse(integracaoId)))
    .select()
    .limit(1)
    .get();
  return !rows.empty;
}

export async function readTable(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  const ref = tabelaDeMedidasCollection.docRef(ctx.db, {}, mlDocumentId.parse(tabMediId));
  const snap = await ctx.tx.get(ref);
  if (!snap.exists) throw new McpError('Tabela de medidas não encontrada.');
  const tabela = tabelaDeMedidasCollection.parseRead(snap.data(), ref.path);
  const parsed = mlSizeChartsForContaSchema.safeParse(
    tabela.tabelasDeMedidasMercadoLivre?.[integracaoId] ?? {},
  );
  if (!parsed.success)
    throw new McpError('O cadastro de medidas desta conta precisa de revisão manual.');
  return { tabela, ref, charts: parsed.data.tabelas ?? [] };
}
