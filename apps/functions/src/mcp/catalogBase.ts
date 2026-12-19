import type { DocumentSnapshot } from 'firebase-admin/firestore';
import type { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { produtoCollection, produtoExtraDataCollection } from '@delfrance/data/admin/collections';
import {
  ASSISTANT_VARIATION_COMBINATION_LIMIT,
  docIdSchema,
  naoDocId,
  toOuterRefOrNull,
  FORMA_RAIZ_ERP,
  idFromRefOrNull,
  formaDaRaizErp,
  ehMembroUnicoImplicito,
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoSchema,
  produtoExtraDataSchema,
  produtoPageSchema,
  type Produto,
} from '@delfrance/schemas';
import { McpError, type ToolContext, type Tool, type ToolResult } from './types';

// All references, including keys read out of legacy maps, must stay one document deep.
export const catalogId = docIdSchema
  .max(1500)
  .refine(
    (v) =>
      !naoDocId(v) &&
      !/^__.*__$/u.test(v) &&
      v.trim() !== '' &&
      !Object.hasOwn(Object.prototype, v) &&
      v !== 'prototype' &&
      Buffer.byteLength(v) <= 1500,
    'Identificador inválido.',
  );
export const MAX_VARIANTS = ASSISTANT_VARIATION_COMBINATION_LIMIT;
/** A follow-up on a product that is still a pending propor_produto lands here. */
export const PRODUTO_INEXISTENTE =
  'Produto não encontrado. Um produto proposto com propor_produto só existe depois de aprovado: confira com listar_propostas ou consultar_proposta.';

export function catalogTool<S extends z.ZodObject>(
  description: string,
  schema: S,
  kind: 'read' | 'proposal',
  run: (ctx: ToolContext, input: z.output<S>) => Promise<ToolResult>,
  additional = 0n,
): Tool {
  return {
    description,
    schema,
    kind,
    permissions: PERM.produto.read | (kind === 'proposal' ? PERM.produto.write : 0n) | additional,
    run: (ctx, input) => run(ctx, schema.parse(input)),
  };
}

export function version(snap: DocumentSnapshot) {
  return snap.updateTime
    ? String(snap.updateTime.seconds) + '.' + String(snap.updateTime.nanoseconds)
    : null;
}

export function productRef(ctx: ToolContext, id: string) {
  return produtoCollection.docRef(ctx.db, {}, catalogId.parse(id));
}

export function fromSnapshot(snap: DocumentSnapshot) {
  const raw = snap.data();
  if (!raw) throw new McpError(PRODUTO_INEXISTENTE);
  // Normalize for validation only. The apply phase patches just the fields under review.
  const data = produtoSchema.parse({
    ...raw,
    categoriaProdutoOuterRef:
      toOuterRefOrNull(raw.categoriaProdutoOuterRef) ?? raw.categoriaProdutoOuterRef,
    tabelaDeMedidasModaUid:
      toOuterRefOrNull(raw.tabelaDeMedidasModaUid) ?? raw.tabelaDeMedidasModaUid,
  });
  return { id: catalogId.parse(snap.id), data, versao: version(snap) };
}
export type Item = ReturnType<typeof fromSnapshot>;

export async function readProducts(ctx: ToolContext, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, Item>();
  const snaps = await ctx.tx.getAll(...unique.map((id) => productRef(ctx, id)));
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, fromSnapshot(s)]));
}

export async function readChildren(ctx: ToolContext, id: string) {
  const found = await ctx.tx.get(
    produtoCollection
      .ref(ctx.db, {})
      .where('paiId', '==', id)
      .limit(MAX_VARIANTS + 1),
  );
  if (found.size > MAX_VARIANTS)
    throw new McpError('Família com mais de 50 variações. Revise no ERP.');
  return found.docs
    .map(fromSnapshot)
    .sort((a, b) => (a.data.ordem ?? 0) - (b.data.ordem ?? 0) || a.id.localeCompare(b.id));
}

export async function readFamily(ctx: ToolContext, id: string) {
  const parent = fromSnapshot(await ctx.tx.get(productRef(ctx, id)));
  if (parent.data.paiId) throw new McpError('Selecione o produto pai pelo ID.');
  const children = await readChildren(ctx, id);
  const only = children.length === 1 ? children[0] : undefined;
  const raiz = { ...parent.data, id };
  const membro = only ? { ...only.data, id: only.id } : null;
  const forma = formaDaRaizErp({ raiz, membro, contagemDeFilhos: children.length });
  const implicit =
    only && membro && ehMembroUnicoImplicito(raiz, membro, children.length) ? only : null;
  return { parent, children, forma, implicit };
}
export type Family = Awaited<ReturnType<typeof readFamily>>;

export function guardFamily(family: Family) {
  if (family.forma === FORMA_RAIZ_ERP.formaIlegivel || family.forma === FORMA_RAIZ_ERP.raizSimples)
    throw new McpError(
      'A família está incompleta ou o vínculo da variação única está incorreto. Revise no ERP.',
    );
}

export async function readExtra(ctx: ToolContext, id: string) {
  const ref = produtoExtraDataCollection.docRef(
    ctx.db,
    { produtoId: catalogId.parse(id) },
    PRODUTO_EXTRA_DATA_DOC_ID,
  );
  const snap = await ctx.tx.get(ref);
  return {
    ref,
    versao: version(snap),
    data: snap.exists ? produtoExtraDataSchema.parse(snap.data()) : null,
  };
}

// No output from a permissive schema ever becomes a tool input or a complete replacement.
export function summary(item: Item) {
  const { nome, sku, gtin, paiId, ehKit } = item.data;
  return { produtoId: item.id, nome, sku, gtin, paiId, ehKit };
}
export function productFields(p: Produto) {
  const {
    nome,
    sku,
    gtin,
    codPai,
    codFornecedor,
    categoriaProdutoOuterRef,
    tabelaDeMedidasModaUid,
    custo,
    precos,
    propagatePriceToChildren,
    pesoBrutoKg,
    pesoLiquidoKg,
    larguraCm,
    alturaCm,
    profundidadeCm,
    crossdocking,
    ehUsado,
    ofereceFreteGratis,
    publicado,
    ehKit,
    ehKitVirtual,
    grupoDeVariacoesUid,
    variacoesUid,
    filhoUnicoId,
    ordem,
  } = p;
  return {
    nome,
    sku,
    gtin,
    codPai,
    codFornecedor,
    categoriaProdutoOuterRef,
    tabelaDeMedidasModaUid,
    custo,
    precos,
    propagatePriceToChildren,
    pesoBrutoKg,
    pesoLiquidoKg,
    larguraCm,
    alturaCm,
    profundidadeCm,
    crossdocking,
    ehUsado,
    ofereceFreteGratis,
    publicado,
    ehKit,
    ehKitVirtual,
    grupoDeVariacoesUid,
    variacoesUid,
    filhoUnicoId,
    ordem,
    componentes: recipeView(p.componentesKit),
  };
}
export function recipeView(recipe: Produto['componentesKit']) {
  return Object.entries(recipe ?? {}).map(([produtoId, v]) => ({
    produtoId,
    quantidade: v.quantidade,
  }));
}

export const extraFields = produtoExtraDataSchema
  .pick({
    descricao: true,
    marca: true,
    metaDescricao: true,
    keyWords: true,
    youtube: true,
    condicao: true,
    coteudoAdulto: true,
    itensNoKit: true,
    googleMerchantData: true,
  })
  .strip();

/**
 * The media the operator sees on the product screen, by index. The indices are
 * the ones `organizar_fotos` and `organizar_midia` take, and `ver_foto_produto`
 * reads a photo by the same index.
 */
export function mediaView(p: Produto) {
  return {
    fotos: (p.fotos ?? []).map((f, indice) => ({
      indice,
      arquivoId: idFromRefOrNull(f.arquivoOuterRef),
      variacao: f.variantePath ?? null,
    })),
    videos: (p.videos ?? []).map((v, indice) => ({
      indice,
      arquivoId: idFromRefOrNull(v.arquivoOuterRef),
      nomeArquivo: v.nomeArquivo ?? null,
      usarMercadoLivre: v.usarMercadoLivre,
      usarShopee: v.usarShopee,
    })),
    anexos: (p.anexos ?? []).map((a, indice) => ({
      indice,
      arquivoId: idFromRefOrNull(a.arquivoOuterRef),
    })),
  };
}
export function validateProduct(id: string, product: Produto, parentIsKit = false) {
  produtoPageSchema.parse({ ...product, id, parentIsKit });
}

export function productLink(id: string) {
  return '/produtos/' + encodeURIComponent(id) + '/editar';
}
