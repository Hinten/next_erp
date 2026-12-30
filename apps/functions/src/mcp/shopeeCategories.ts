import { z } from 'zod';
import { correspondeABuscaShopee, termosDaBuscaShopee } from '@delfrance/schemas';
import {
  shopeeCategoryId,
  shopeeDocumentId,
  type ShopeePreflight,
  type ShopeePreflightCategoria,
} from '@delfrance/schemas/shopee-preflight';
import { see } from './mlCommon';
import { attributeView } from './shopeeAttributes';
import { shopeeAccount, shopeeBrands } from './shopeeCommon';
import { McpError, type Tool } from './types';

const research = z
  .strictObject({
    integracaoId: shopeeDocumentId,
    termo: z.string().trim().min(2).max(120).nullish(),
    categoria: shopeeCategoryId.nullish(),
    nomeDoProduto: z.string().trim().min(2).max(255).nullish(),
  })
  .refine((r) => [r.termo, r.categoria, r.nomeDoProduto].filter((v) => v != null).length <= 1, {
    message: 'Informe só um: termo para buscar, categoria para abrir ou nomeDoProduto.',
  });
const brands = z.strictObject({
  integracaoId: shopeeDocumentId,
  termo: z.string().trim().min(2).max(120).nullish(),
});

export function shopeeCategoryRead(
  name: string,
  input: Record<string, unknown>,
): ShopeePreflight['consulta'] | undefined {
  if (name !== 'buscar_categorias_shopee') return undefined;
  const { termo, categoria, nomeDoProduto } = research.parse(input);
  if (termo) return { tipo: 'busca', termo };
  if (categoria) return { tipo: 'categoria', categoryId: categoria };
  if (nomeDoProduto) return { tipo: 'recomendacao', nome: nomeDoProduto };
  return { tipo: 'categorias' };
}

/** One category row; a suggestion says `isLeaf: null` when the shop's tree lacks it. */
type Resumo = Pick<ShopeePreflightCategoria, 'categoryId' | 'name'> & {
  originalName?: string | null;
  isLeaf: boolean | null;
};
const nomeDaCategoria = (c: Resumo) => c.name ?? c.originalName ?? String(c.categoryId);
export const categoryPath = (c: { pathFromRoot: readonly Resumo[] }) =>
  c.pathFromRoot.map(nomeDaCategoria).join(' > ');
const resumo = (c: Resumo) => ({
  category_id: c.categoryId,
  nome: nomeDaCategoria(c),
  final: c.isLeaf,
});

/** What the agent needs of a category to fill in a listing. */
export function shopeeCategoryView(c: ShopeePreflightCategoria) {
  return {
    category_id: c.categoryId,
    caminho: categoryPath(c),
    final: c.isLeaf,
    ...(c.isLeaf
      ? {
          tamanhoDoTitulo: c.limites?.itemNameLengthLimit ?? null,
          tamanhoDaDescricao: c.limites?.itemDescriptionLengthLimit ?? null,
          atributos: c.atributos.map(attributeView),
          ...(c.truncated
            ? { aviso: 'A lista de atributos veio incompleta. Confira na tela do produto.' }
            : {}),
        }
      : { subcategorias: c.children.map(resumo) }),
  };
}

const MAX_BRANDS_SHOWN = 200;

export const shopeeCategoryTools: Record<string, Tool> = {
  buscar_categorias_shopee: {
    kind: 'read',
    permissions: see,
    description:
      'Encontre a categoria da Shopee de um anúncio e leia os atributos e limites que ela pede. Com termo, busca pelo nome da categoria. Com nomeDoProduto, traz as sugestões da Shopee. Com categoria, mostra as subcategorias ou, numa categoria final, os atributos. Sem nenhum, lista as categorias principais. Não precisa de produto. Depois use propor_anuncio_shopee.',
    schema: research,
    async run(ctx, raw) {
      const { integracaoId, categoria } = research.parse(raw);
      const remote = await shopeeAccount(ctx, integracaoId);
      if (!remote) throw new McpError('Confirme os metadados da Shopee.');
      if (categoria) {
        const lida = remote.categorias?.find((c) => c.categoryId === categoria);
        if (!lida) throw new McpError('Esta categoria não existe na Shopee.');
        return {
          preview: {
            categoria: shopeeCategoryView(lida),
            aviso: lida.isLeaf
              ? 'Preencha os atributos obrigatórios e os que as fontes confirmam, sem inventar valores, e use propor_anuncio_shopee.'
              : 'Chame de novo com uma das subcategorias. Só uma categoria final serve.',
          },
        };
      }
      const comCaminho = remote.busca?.resultados ?? remote.recomendacoes;
      const categorias = comCaminho
        ? comCaminho.map((c) => ({ ...resumo(c), caminho: categoryPath(c) }))
        : (remote.raizes ?? []).map(resumo);
      return {
        preview: {
          categorias,
          ...(remote.busca?.truncated ? { incompleta: true } : {}),
          aviso: categorias.length
            ? 'Compare o caminho completo e chame de novo com categoria para descer ou ler os atributos.'
            : 'Nada encontrado. Tente outra palavra, nomeDoProduto, ou navegue a partir das categorias principais.',
        },
      };
    },
  },
  buscar_marcas_shopee: {
    kind: 'read',
    permissions: see,
    description:
      'Liste as marcas cadastradas para uma conta da Shopee, com o brand_id que propor_anuncio_shopee aceita. brand_id 0 é "Sem marca". Não pergunta à Shopee: uma marca que falta é cadastrada pelo operador na tela do canal.',
    schema: brands,
    async run(ctx, raw) {
      const { integracaoId, termo } = brands.parse(raw);
      await shopeeAccount(ctx, integracaoId);
      const termos = termosDaBuscaShopee(termo ?? '');
      const achadas = (await shopeeBrands(ctx, integracaoId)).filter((m) =>
        correspondeABuscaShopee([m.originalBrandName, m.displayBrandName], termos),
      );
      return {
        preview: {
          semMarca: { brand_id: 0, nome: 'Sem marca' },
          marcas: achadas
            .slice(0, MAX_BRANDS_SHOWN)
            .map((m) => ({ brand_id: m.brandId, nome: m.rotulo })),
          total: achadas.length,
          aviso:
            'Use a marca do produto. Se ela não está aqui, peça ao operador para cadastrá-la em Canais > Shopee. Não use "Sem marca" no lugar dela.',
        },
      };
    },
  },
};
