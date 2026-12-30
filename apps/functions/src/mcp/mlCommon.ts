import { PERM } from '@delfrance/auth';
import {
  idFromRefOrNull,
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
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { filhosProjetados, PRODUTO_INEXISTENTE, projetar } from './catalogBase';
import { McpError, type ToolContext } from './types';

export const see = PERM.produto.read | PERM.integracao.read;
export const edit = see | PERM.produto.write;
/** `hint` is appended to the refusal, where the tool also works without an account. */
export async function accountAndPreflight(ctx: ToolContext, integracaoId: string, hint = '') {
  const { tx, db } = ctx;
  const snap = await tx.get(integracaoCollection.docRef(db, {}, integracaoId));
  const account = snap.data();
  if (!account?.ativo || account.tipo !== INTEGRACAO_TIPO.mercadoLivre)
    throw new McpError('Conta do Mercado Livre ausente ou inativa.' + hint);
  const remote = ctx.remote == null ? null : mlPreflightResult.parse(ctx.remote);
  if (remote && account.user_id !== remote.sellerId)
    throw new McpError('A conta mudou durante a consulta.');
  return { account, remote };
}
export async function verifiedAccount(ctx: ToolContext, integracaoId: string, hint = '') {
  return (await accountAndPreflight(ctx, integracaoId, hint)).remote;
}

const tooLarge = 'Família grande demais para uma revisão completa. Use a tela do produto.';
/** A parent product alone: every channel's listing belongs to it, never to a variation. */
export async function parentProduct(ctx: ToolContext, produtoId: string) {
  const parent = await ctx.tx.get(produtoCollection.docRef(ctx.db, {}, produtoId));
  if (!parent.exists) throw new McpError(PRODUTO_INEXISTENTE);
  if (parent.get('paiId')) throw new McpError('Selecione o produto pai.');
  const produto = produtoCollection.parseRead(
    projetar(ctx, produtoId, parent.data()!),
    parent.ref.path,
  );
  return { parent, produto };
}
/** A parent product and its variations, with nothing about any channel account. */
export async function parentAndChildren(ctx: ToolContext, produtoId: string) {
  const { tx, db } = ctx;
  const { parent, produto } = await parentProduct(ctx, produtoId);
  const childDocs = await tx.get(
    produtoCollection.ref(db, {}).where('paiId', '==', produtoId).limit(101),
  );
  if (childDocs.size > 100) throw new McpError(tooLarge);
  const children = [
    ...childDocs.docs.map((doc) => ({
      id: doc.id,
      produto: produtoCollection.parseRead(projetar(ctx, doc.id, doc.data()), doc.ref.path),
    })),
    ...filhosProjetados(ctx, produtoId).map(({ id, data }) => ({
      id,
      produto: produtoCollection.parse(data),
    })),
  ];
  return { parent, produto, children };
}

export async function productFamily(ctx: ToolContext, produtoId: string, integracaoId: string) {
  const { tx, db } = ctx;
  const family = await parentAndChildren(ctx, produtoId);
  const refs = produtoMercadoLivreLinkCollection.ref(db, { produtoId });
  const listingDocs = await tx.get(
    refs.where('contaOuterRef', 'in', contaRefForms(integracaoId)).limit(51),
  );
  if (listingDocs.size > 50) throw new McpError(tooLarge);
  const links = listingDocs.docs.map((doc) => {
    const link = produtoMercadoLivreLinkCollection.parseRead(doc.data(), doc.ref.path);
    if (!refMatchesIntegracao(link.contaOuterRef, integracaoId))
      throw new McpError('Conta incompatível.');
    return { linkDocId: doc.id, link };
  });
  return { ...family, links };
}

/**
 * The accounts a product is listed in on Mercado Livre, or null when it has no
 * listing. Ordered by key: Enterprise serves that from the subcollection's index.
 */
export async function listingAccounts(ctx: ToolContext, produtoId: string) {
  const rows = await ctx.tx.get(
    produtoMercadoLivreLinkCollection
      .ref(ctx.db, { produtoId })
      .orderBy(FieldPath.documentId())
      .select('contaOuterRef')
      .limit(51),
  );
  if (!rows.docs.length) return null;
  const ids = rows.docs.flatMap((d) => {
    const conta: unknown = d.get('contaOuterRef');
    return (typeof conta === 'string' && idFromRefOrNull(conta)) || [];
  });
  return [...new Set(ids)].sort();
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

/** A size chart as the ERP stores it, for every account and channel. */
export async function readStoredTable(ctx: ToolContext, tabMediId: string) {
  const ref = tabelaDeMedidasCollection.docRef(ctx.db, {}, mlDocumentId.parse(tabMediId));
  const snap = await ctx.tx.get(ref);
  if (!snap.exists) throw new McpError('Tabela de medidas não encontrada.');
  return { tabela: tabelaDeMedidasCollection.parseRead(snap.data(), ref.path), ref };
}

export async function readTable(ctx: ToolContext, tabMediId: string, integracaoId: string) {
  const { tabela, ref } = await readStoredTable(ctx, tabMediId);
  const parsed = mlSizeChartsForContaSchema.safeParse(
    tabela.tabelasDeMedidasMercadoLivre?.[integracaoId] ?? {},
  );
  if (!parsed.success)
    throw new McpError('O cadastro de medidas desta conta precisa de revisão manual.');
  return { tabela, ref, charts: parsed.data.tabelas ?? [] };
}
