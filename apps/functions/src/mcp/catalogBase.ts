import type { z } from 'zod';
import { PERM } from '@delfrance/auth';
import type { Family, Item } from '@delfrance/data/admin/catalogo';
import {
  FORMA_RAIZ_ERP,
  idFromRefOrNull,
  ehMembroUnicoImplicito,
  mensagemVariacoesSemComposicao,
  variacoesComComposicao,
  variacoesSemComposicao,
  produtoExtraDataSchema,
  produtoPageSchema,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type Produto,
} from '@delfrance/schemas';
import { McpError, type ToolContext, type Tool, type ToolResult } from './types';

export {
  catalogId,
  dimensoesNaTransacao,
  filhosProjetados,
  fromSnapshot,
  MAX_VARIANTS,
  novoMapaDimensoes,
  PRODUTO_INEXISTENTE,
  productRef,
  projetar,
  readChildren,
  readExtra,
  readFamily,
  readProducts,
  version,
  type Family,
  type Item,
  type MapaDimensoes,
} from '@delfrance/data/admin/catalogo';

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

// No output from a permissive schema ever becomes a tool input or a complete replacement.
export function summary(item: Item) {
  const { nome, sku, gtin, paiId, ehKit } = item.data;
  return { produtoId: item.id, nome, sku, gtin, paiId, ehKit };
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
