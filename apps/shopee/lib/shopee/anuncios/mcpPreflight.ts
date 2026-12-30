/**
 * What the ERP's MCP asks Shopee, answered for one conta: categories, a category's
 * attributes and text limits, suggestions, and the live content of a product's listings.
 *
 * READ-ONLY: every Shopee call is a taxonomy reader or `getItemBaseInfo`, and nothing is
 * written to Firestore.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { itemIdEnderecavelShopee, termosDaBuscaShopee } from '@delfrance/schemas';
import {
  SHOPEE_PREFLIGHT_MAX_ANUNCIOS,
  type ShopeePreflight,
  type ShopeePreflightAnuncio,
  type ShopeePreflightCategoria,
  type ShopeePreflightResult,
} from '@delfrance/schemas/shopee-preflight';
import type { ShopeeClient, ShopeeItemBaseInfo } from '@delfrance/integrations-shopee';

import { ehLoteDesconhecido } from '../precos/leitorDeBase';
import { descricaoDe, montarItemLido } from '../produtos/itemLido';
import { lerAtributos } from '../taxonomia/atributos';
import { lerIndiceDeCategorias, type ShopeeTaxonomiaCtx } from '../taxonomia/cache';
import { buscarCategorias, ehFolha, raizes } from '../taxonomia/categorias';
import {
  projetarAtributos,
  projetarCategoria,
  projetarCategoriaEncontrada,
  projetarNoDeCategoria,
} from '../taxonomia/dto';
import { lerLimitesDeItem } from '../taxonomia/limites';
import { lerRecomendacaoDeCategoria } from '../taxonomia/recomendacao';
import { lerVinculosDaConta } from './linkAnuncio';

/** A question that cannot be answered as asked. */
export class ConsultaInvalida extends Error {}

/** `null` when the id is not in the shop's tree. */
async function lerCategoria(
  ctx: ShopeeTaxonomiaCtx,
  categoryId: number,
): Promise<ShopeePreflightCategoria | null> {
  const indice = await lerIndiceDeCategorias(ctx);
  const row = indice.porId.get(categoryId);
  if (row === undefined) return null;
  const no = projetarNoDeCategoria(indice, row);
  if (ehFolha(indice, categoryId) !== 'folha')
    return { ...no, atributos: [], truncated: false, limites: null };
  const [lido, { limites }] = await Promise.all([
    lerAtributos(ctx, categoryId),
    lerLimitesDeItem(ctx, categoryId),
  ]);
  return {
    ...no,
    ...projetarAtributos(lido.atributos),
    limites: {
      itemNameLengthLimit: limites.itemNameLengthLimit,
      itemDescriptionLengthLimit: limites.itemDescriptionLengthLimit,
    },
  };
}

async function lerCategorias(ctx: ShopeeTaxonomiaCtx, ids: readonly number[]) {
  const lidas = await Promise.all([...new Set(ids)].map((id) => lerCategoria(ctx, id)));
  return lidas.filter((c) => c !== null);
}

/** The live rows of `itemIds`; an id Shopee did not return, or returned unreadable, is absent. */
async function lerAoVivo(client: Pick<ShopeeClient, 'getItemBaseInfo'>, itemIds: number[]) {
  const vivos = new Map<number, ShopeePreflightAnuncio['aoVivo']>();
  if (itemIds.length === 0) return vivos;
  let payload: ShopeeItemBaseInfo;
  try {
    payload = await client.getItemBaseInfo({ itemIds });
  } catch (err) {
    if (ehLoteDesconhecido(err)) return vivos;
    throw err;
  }
  for (const itemId of itemIds) {
    if (!payload.item_list.some((row) => row?.item_id === itemId)) continue;
    const item = montarItemLido({ itemId, payload });
    vivos.set(itemId, {
      item_name: item.base.item_name,
      description: descricaoDe(item),
      category_id: item.base.category_id,
      brand_id: item.base.brand?.brand_id ?? null,
      original_brand_name: item.base.brand?.original_brand_name ?? null,
      status: item.base.item_status,
    });
  }
  return vivos;
}

/** A stored `category_id` that can address a category. */
function categoriaGravada(bruto: unknown): number[] {
  return typeof bruto === 'number' && Number.isSafeInteger(bruto) && bruto > 0 ? [bruto] : [];
}

export async function lerPreflightDoMcp(
  db: Firestore,
  ctx: ShopeeTaxonomiaCtx,
  shopId: number,
  { integracaoId, consulta }: ShopeePreflight,
): Promise<ShopeePreflightResult> {
  const vazio: ShopeePreflightResult = {
    shopId,
    raizes: null,
    busca: null,
    recomendacoes: null,
    categorias: null,
    anuncios: null,
  };
  switch (consulta.tipo) {
    case 'categorias': {
      const indice = await lerIndiceDeCategorias(ctx);
      return { ...vazio, raizes: raizes(indice).map((row) => projetarCategoria(indice, row)) };
    }
    case 'busca': {
      const indice = await lerIndiceDeCategorias(ctx);
      const { encontradas, truncada } = buscarCategorias(
        indice,
        termosDaBuscaShopee(consulta.termo),
      );
      return {
        ...vazio,
        busca: {
          resultados: encontradas.map((row) => projetarCategoriaEncontrada(indice, row)),
          truncated: truncada,
        },
      };
    }
    case 'categoria':
      return { ...vazio, categorias: await lerCategorias(ctx, [consulta.categoryId]) };
    case 'recomendacao': {
      const { recomendacoes } = await lerRecomendacaoDeCategoria(ctx, consulta.nome, null);
      return { ...vazio, recomendacoes };
    }
    case 'anuncio': {
      const vinculos = (await lerVinculosDaConta(db, integracaoId, consulta.produtoId)).filter(
        (v) => consulta.linkDocId === null || v.id === consulta.linkDocId,
      );
      if (vinculos.length > SHOPEE_PREFLIGHT_MAX_ANUNCIOS)
        throw new ConsultaInvalida('Anúncios demais: escolha um linkDocId.');
      const linhas = vinculos.map((v) => ({
        linkDocId: v.id,
        itemId: itemIdEnderecavelShopee(v.raw.item_id),
        // A native kit has its own editor, limits and attributes: none is read here.
        categorias: v.raw.kitNativo === true ? [] : categoriaGravada(v.raw.category_id),
      }));
      const ids = linhas.flatMap((l) => (l.itemId === null ? [] : [l.itemId]));
      const [vivos, categorias] = await Promise.all([
        lerAoVivo(ctx.client, [...new Set(ids)]),
        lerCategorias(ctx, [
          ...linhas.flatMap((l) => l.categorias),
          ...categoriaGravada(consulta.categoria),
        ]),
      ]);
      return {
        ...vazio,
        categorias,
        anuncios: linhas.map(({ linkDocId, itemId }) => ({
          linkDocId,
          itemId,
          aoVivo: itemId === null ? null : (vivos.get(itemId) ?? null),
        })),
      };
    }
  }
}
