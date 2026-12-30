import { z } from 'zod';
import {
  mlCategory,
  mlDocumentId,
  selectOptions,
  unitOptions,
  widgetKind,
  type MlPreflight,
  type MlPreflightResult,
} from '@delfrance/schemas/mercado-livre';
import { McpError, type Tool } from './types';
import { see, verifiedAccount } from './mlCommon';

export type Category = NonNullable<MlPreflightResult['categorias']>[number];

const research = z
  .strictObject({
    integracaoId: mlDocumentId,
    termo: z.string().trim().min(2).max(120).nullish(),
    categoria: mlCategory.nullish(),
  })
  .refine((r) => !(r.termo && r.categoria), {
    message:
      'Informe termo para buscar ou categoria para abrir uma categoria, nunca os dois juntos.',
  });

export function categoryRead(
  name: string,
  input: Record<string, unknown>,
): MlPreflight['consulta'] | undefined {
  if (name !== 'buscar_categorias_ml') return undefined;
  const { termo, categoria } = research.parse(input);
  return { tipo: 'categorias', termo: termo ?? null, categoria: categoria ?? null };
}

const VARIACOES = 'Vem das variações do produto (propor_variacoes).';
const MEDIDAS =
  'Vem do peso e das medidas do produto (propor_alteracao_produto). Num kit, dos componentes.';
/**
 * Attributes the listing takes from the product, and where each one is edited.
 * Publish fills them, so a value sent in `propor_anuncio` would be a second,
 * competing copy.
 */
const FROM_PRODUCT: Readonly<Record<string, string>> = {
  COLOR: VARIACOES,
  MAIN_COLOR: VARIACOES,
  SIZE: VARIACOES,
  GTIN: 'Vem do GTIN do produto ou de cada variação (propor_alteracao_produto, propor_alteracao_variacoes).',
  SELLER_SKU:
    'Vem do SKU do produto ou de cada variação (propor_alteracao_produto, propor_alteracao_variacoes).',
  WEIGHT: MEDIDAS,
  SELLER_PACKAGE_HEIGHT: MEDIDAS,
  SELLER_PACKAGE_LENGTH: MEDIDAS,
  SELLER_PACKAGE_WIDTH: MEDIDAS,
  SELLER_PACKAGE_WEIGHT: MEDIDAS,
  BRAND: 'Vem da marca do produto (extraData.marca, em propor_alteracao_produto).',
  SIZE_GRID_ID: 'Vem da tabela de medidas do produto (propor_vinculo_tabela).',
};
/** Where an attribute that `propor_anuncio` never takes is edited, if the ERP fills it. */
export const productSource = (id: string): string | undefined =>
  Object.hasOwn(FROM_PRODUCT, id) ? FROM_PRODUCT[id] : undefined;

/** The product-filled attributes of one category, grouped by where they are edited. */
function filledByErp(category: Category) {
  const bySource = new Map<string, string[]>();
  // The projection reports BRAND in neither list, so it is always named here.
  for (const id of [...category.omitidos.map((o) => o.id), 'BRAND']) {
    const source = productSource(id);
    if (source) bySource.set(source, [...(bySource.get(source) ?? []), id]);
  }
  return [...bySource].map(([onde, ids]) => ({ ids, onde }));
}

/**
 * Suggestions shown for a free-text attribute. The save matches typed text with
 * ML's whole list, so the rest can be left out. A closed list is never cut: only
 * one of its options is accepted.
 */
const MAX_SUGGESTIONS = 50;
export const canEdit = (attr: Category['atributos'][number]) =>
  !attr.readOnly && widgetKind(attr) !== 'unsupported';

function attributeView(attr: Category['atributos'][number]) {
  const kind = widgetKind(attr);
  const closed = kind === 'select' || kind === 'multiselect';
  const options = selectOptions(attr);
  const shown = closed ? options : options.slice(0, MAX_SUGGESTIONS);
  return {
    id: attr.id,
    nome: attr.name,
    ...(attr.required ? { obrigatorio: true } : {}),
    tipo: closed
      ? 'lista'
      : kind === 'number_unit'
        ? 'numeroComUnidade'
        : attr.valueType === 'number'
          ? 'numero'
          : 'texto',
    ...(shown.length ? { opcoes: shown.map((o) => ({ id: o.value, nome: o.label })) } : {}),
    ...(shown.length < options.length ? { totalOpcoes: options.length } : {}),
    ...(kind === 'number_unit' ? { unidades: unitOptions(attr).map((u) => u.value) } : {}),
    ...(attr.valueMaxLength != null ? { tamanhoMaximo: attr.valueMaxLength } : {}),
    ...(attr.hint ? { dica: attr.hint } : {}),
  };
}

const pathText = (path: readonly string[] | null | undefined) =>
  path?.length ? path.join(' > ') : null;

/** What the agent needs of a category to fill in a listing, without ML's internal rows. */
export function categoryView(category: Category) {
  const blocked = category.atributos.filter((a) => !canEdit(a));
  return {
    category_id: category.category_id,
    caminho: pathText(category.caminho),
    final: category.leaf,
    dominio: category.dominio,
    usaGuia: category.usaGuia,
    atributos: category.atributos.filter(canEdit).map(attributeView),
    preenchidosPeloErp: category.leaf ? filledByErp(category) : [],
    ...(blocked.length
      ? {
          naoEditaveis: blocked.map((a) => ({
            id: a.id,
            nome: a.name,
            ...(a.required ? { obrigatorio: true } : {}),
          })),
        }
      : {}),
  };
}

export const categoryTools: Record<string, Tool> = {
  buscar_categorias_ml: {
    kind: 'read',
    permissions: see,
    description:
      'Encontre a categoria do Mercado Livre de um anúncio e leia os atributos que ela pede. Com termo, sugere categorias. Com categoria, mostra as subcategorias ou, numa categoria final, os atributos. Sem os dois, lista as categorias principais. Não precisa de produto. Depois use propor_anuncio.',
    schema: research,
    async run(ctx, raw) {
      const { integracaoId, termo } = research.parse(raw);
      const remote = await verifiedAccount(ctx, integracaoId);
      const [found] = remote?.categorias ?? [];
      if (found)
        return {
          preview: {
            categoria: categoryView(found),
            aviso:
              'Preencha os atributos obrigatórios e os que as fontes confirmam, sem inventar valores, e use propor_anuncio.',
          },
        };
      const navigation = remote?.navegacao;
      if (!navigation) throw new McpError('Confirme os metadados do Mercado Livre.');
      return {
        preview: {
          caminho: pathText(navigation.caminho),
          categorias: navigation.itens.map((item) => ({
            category_id: item.category_id,
            nome: item.nome,
            ...(item.caminho ? { caminho: pathText(item.caminho) } : {}),
            ...(item.leaf == null ? {} : { final: item.leaf }),
          })),
          aviso: !navigation.itens.length
            ? 'Nenhuma sugestão. Tente o tipo do produto em poucas palavras, ou navegue sem termo a partir das categorias principais.'
            : termo
              ? 'Compare o caminho completo e chame de novo com categoria para ler os atributos.'
              : 'Chame de novo com categoria para descer um nível. Uma categoria final responde com os atributos.',
        },
      };
    },
  },
};
