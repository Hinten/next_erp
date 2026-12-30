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
  mensagemVariacoesSemComposicao,
  variacoesComComposicao,
  variacoesSemComposicao,
  PRODUTO_EXTRA_DATA_DOC_ID,
  produtoSchema,
  produtoExtraDataSchema,
  produtoPageSchema,
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  dimensoesEfetivas,
  idsFaltandoParaDimensoes,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type ProdutoParaDimensoes,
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

/** A stored produto with the pending fields of the same proposal over it. */
export function projetar<T extends object>(ctx: ToolContext, id: string, raw: T): T {
  const pendente = ctx.projecao?.get(id);
  return pendente ? { ...raw, ...pendente.data } : raw;
}
/** The variations of `id` that the same proposal creates: no query can return them yet. */
export function filhosProjetados(ctx: ToolContext, id: string) {
  return [...(ctx.projecao ?? [])].flatMap(([filho, { data, novo }]) =>
    novo && data.paiId === id ? [{ id: filho, data }] : [],
  );
}

export function fromSnapshot(snap: DocumentSnapshot, ctx?: ToolContext) {
  const raw = snap.data();
  if (!raw) throw new McpError(PRODUTO_INEXISTENTE);
  return itemDe(snap.id, ctx ? projetar(ctx, snap.id, raw) : raw, version(snap));
}
function itemDe(id: string, raw: Record<string, unknown>, versao: string | null) {
  // Normalize for validation only. The apply phase patches just the fields under review.
  const data = produtoSchema.parse({
    ...raw,
    categoriaProdutoOuterRef:
      toOuterRefOrNull(raw.categoriaProdutoOuterRef) ?? raw.categoriaProdutoOuterRef,
    tabelaDeMedidasModaUid:
      toOuterRefOrNull(raw.tabelaDeMedidasModaUid) ?? raw.tabelaDeMedidasModaUid,
  });
  return { id: catalogId.parse(id), data, versao };
}
export type Item = ReturnType<typeof fromSnapshot>;

export async function readProducts(ctx: ToolContext, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, Item>();
  const snaps = await ctx.tx.getAll(...unique.map((id) => productRef(ctx, id)));
  return new Map(snaps.filter((s) => s.exists).map((s) => [s.id, fromSnapshot(s, ctx)]));
}

export async function readChildren(ctx: ToolContext, id: string) {
  const found = await ctx.tx.get(
    produtoCollection
      .ref(ctx.db, {})
      .where('paiId', '==', id)
      .limit(MAX_VARIANTS + 1),
  );
  const novos = filhosProjetados(ctx, id);
  if (found.size + novos.length > MAX_VARIANTS)
    throw new McpError('Família com mais de 50 variações. Revise no ERP.');
  return [
    ...found.docs.map((s) => fromSnapshot(s, ctx)),
    ...novos.map((n) => itemDe(n.id, n.data, null)),
  ].sort((a, b) => (a.data.ordem ?? 0) - (b.data.ordem ?? 0) || a.id.localeCompare(b.id));
}

export async function readFamily(ctx: ToolContext, id: string) {
  const parent = fromSnapshot(await ctx.tx.get(productRef(ctx, id)), ctx);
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

/**
 * The products screen's rule, on the stored family: every real variation of a kit
 * has its own components. A name or price edit must not pass over a kit that sells
 * without moving stock, on either surface. `null` when nothing is missing.
 */
export function composicaoFaltandoNaFamilia({
  parent,
  children,
}: Pick<Family, 'parent' | 'children'>): string | null {
  const raiz = { ...parent.data, id: parent.id };
  if (!raiz.ehKit) return null;
  const faltando = variacoesSemComposicao(
    variacoesComComposicao(
      children.map(({ id, data }) => ({
        ...data,
        membroImplicito: ehMembroUnicoImplicito(raiz, { ...data, id }, children.length),
      })),
    ),
  );
  return faltando.length
    ? mensagemVariacoesSemComposicao(faltando) +
        ' Use propor_kit com uma composição por variação antes de outras alterações.'
    : null;
}
/** {@link composicaoFaltandoNaFamilia} as a refusal, for a call about ONE family. */
export function exigirComposicaoDaFamilia(family: Pick<Family, 'parent' | 'children'>) {
  const faltando = composicaoFaltandoNaFamilia(family);
  if (faltando) throw new McpError(faltando);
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
/**
 * What the kit reader needs of each produto, by id. `null` = read, does not
 * exist. Prototype-less (see {@link novoMapaDimensoes}): the reader asks
 * `id in mapa`, and on a plain object an id like `constructor` reads as loaded.
 */
export type MapaDimensoes = Record<string, ProdutoParaDimensoes | null>;

export function novoMapaDimensoes(conhecidos: Readonly<MapaDimensoes> = {}): MapaDimensoes {
  return Object.assign(Object.create(null) as MapaDimensoes, conhecidos);
}

/** Bounds the in-transaction reads like `loadComponents` does. */
const MAX_LEITURAS_DIMENSOES = 400;
/** Safety net: nesting is bounded by `PROFUNDIDADE_MAX_KIT`, so a real catalogue converges in a few waves. */
const MAX_ONDAS_DIMENSOES = 12;

/**
 * A kit's weight and box, computed from its components INSIDE the tool's
 * transaction (#2358) — never the kit's stored copy. `raizes` are the produtos
 * to answer for, with the data the caller holds for them (a proposal's
 * `depois` passes the patched produto, so the preview shows the NEW recipe's
 * values). `cache` carries what is already read — `loadComponents`'
 * `measurements` — and gains every produto this reads, so a second call (e.g.
 * `antes` then `depois`) reads nothing twice; the roots never enter it, since
 * the same id can be answered for two versions of its data.
 *
 * Loops on `idsFaltandoParaDimensoes` with one masked `tx.getAll` per wave,
 * like the Admin `CarregadorDimensoes`, which cannot be used here: these reads
 * must sit in `ctx.tx`. An id that is not a valid document id is never read; it
 * stays absent and the reader refuses it `naoCarregado` instead of inventing a
 * weight.
 */
export async function dimensoesNaTransacao(
  ctx: ToolContext,
  raizes: readonly { id: string; data: unknown }[],
  cache: MapaDimensoes = novoMapaDimensoes(),
): Promise<Map<string, DimensoesEfetivas>> {
  const mapa = novoMapaDimensoes(cache);
  for (const { id, data } of raizes) mapa[id] = produtoParaDimensoesArmazenado(data);
  const ids = raizes.map((r) => r.id);
  const ilegiveis = new Set<string>();
  let leituras = 0;
  for (let onda = 0; ; onda++) {
    const faltando = idsFaltandoParaDimensoes(ids, mapa).filter((id) => {
      if (ilegiveis.has(id)) return false;
      if (catalogId.safeParse(id).success) return true;
      ilegiveis.add(id);
      return false;
    });
    if (faltando.length === 0) break;
    leituras += faltando.length;
    if (onda >= MAX_ONDAS_DIMENSOES || leituras > MAX_LEITURAS_DIMENSOES)
      throw new McpError('Composição grande demais para calcular peso e dimensões. Revise no ERP.');
    const snaps = await ctx.tx.getAll(...faltando.map((id) => productRef(ctx, id)), {
      fieldMask: [...CAMPOS_PRODUTO_PARA_DIMENSOES],
    });
    faltando.forEach((id, i) => {
      const snap = snaps[i];
      const lido = snap?.exists
        ? produtoParaDimensoesArmazenado(projetar(ctx, id, snap.data()!))
        : null;
      mapa[id] = lido;
      cache[id] = lido;
    });
  }
  return new Map(ids.map((id) => [id, dimensoesEfetivas(id, mapa)]));
}

/**
 * The five weight/box fields as the agent should read them. A non-kit (and a kit
 * with no components, #2358 owner decision 4) shows its own stored values. A kit
 * with components NEVER shows its stored copy — nothing maintains it once the
 * values are computed on demand: it shows `efetivas` (from
 * {@link dimensoesNaTransacao}) when computed, otherwise `null`, and
 * `dimensoesDoKit` says which.
 */
function dimensoesVisiveis(p: Produto, efetivas: DimensoesEfetivas | undefined) {
  const { pesoBrutoKg, pesoLiquidoKg, larguraCm, alturaCm, profundidadeCm } = p;
  if (!temComposicaoDeKit(p))
    return { pesoBrutoKg, pesoLiquidoKg, larguraCm, alturaCm, profundidadeCm };
  if (efetivas?.origem === 'kit') {
    const d = efetivas.dimensoes;
    return {
      pesoBrutoKg: d.pesoBrutoKg,
      pesoLiquidoKg: d.pesoLiquidoKg,
      larguraCm: d.larguraCm,
      alturaCm: d.alturaCm,
      profundidadeCm: d.profundidadeCm,
      dimensoesDoKit: { situacao: 'calculadas' as const },
    };
  }
  return {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    larguraCm: null,
    alturaCm: null,
    profundidadeCm: null,
    dimensoesDoKit:
      efetivas?.origem === 'recusado'
        ? { situacao: 'recusadas' as const, motivo: efetivas.motivo, produtoIds: efetivas.ids }
        : { situacao: 'naoCalculadas' as const },
  };
}

export function productFields(p: Produto, dimensoes?: DimensoesEfetivas) {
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
    ...dimensoesVisiveis(p, dimensoes),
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
