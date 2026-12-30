import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO_LABELS,
  efeitoProblemaAnuncioSchema,
  type CanalProblemaAnuncio,
  type EfeitoProblemaAnuncio,
  type QueryPredicate,
} from '@delfrance/schemas';
import { mlbProductUrl } from '@/lib/mercado-livre/listingLinks';
import { urlDoAnuncioShopee } from '@/lib/shopee/anuncioProduto';

/** What the page shows first: everything that is losing sales and can be fixed. */
export const FILTRO_EFEITO_PRINCIPAL = 'principais';
export const FILTRO_EFEITO_TODOS = 'todos';
export type FiltroEfeito =
  | typeof FILTRO_EFEITO_PRINCIPAL
  | typeof FILTRO_EFEITO_TODOS
  | EfeitoProblemaAnuncio;

export const OPCOES_FILTRO_EFEITO: ReadonlyArray<{ value: FiltroEfeito; label: string }> = [
  { value: FILTRO_EFEITO_PRINCIPAL, label: 'Parados e com menos exposição' },
  ...efeitoProblemaAnuncioSchema.options.map((value) => ({
    value,
    label: EFEITO_PROBLEMA_ANUNCIO_LABELS[value],
  })),
  { value: FILTRO_EFEITO_TODOS, label: 'Todos os efeitos' },
];

/** A stored choice, or the default when it is not one of ours. */
export function lerFiltroEfeito(valor: string | null): FiltroEfeito {
  return OPCOES_FILTRO_EFEITO.find((o) => o.value === valor)?.value ?? FILTRO_EFEITO_PRINCIPAL;
}

/**
 * The server-side condition of one choice. `fanOut` splits the pair into two
 * equality scans, so both ride the (situacao, efeito, detectadoEm) index.
 */
export function predicadoDoEfeito(filtro: FiltroEfeito): QueryPredicate | undefined {
  if (filtro === FILTRO_EFEITO_TODOS) return undefined;
  if (filtro === FILTRO_EFEITO_PRINCIPAL) {
    return {
      field: 'efeito',
      op: 'in',
      value: [EFEITO_PROBLEMA_ANUNCIO.parado, EFEITO_PROBLEMA_ANUNCIO.penalizado],
      fanOut: true,
    };
  }
  return { field: 'efeito', op: 'eq', value: filtro };
}

/**
 * The listing's public page. `null` for Amazon (the row holds the seller SKU,
 * not the ASIN) and for a Shopee conta whose shop id is not known.
 */
export function urlDoProblema(
  alvo: { canal: CanalProblemaAnuncio; anuncioId: string },
  shopId: unknown,
): string | null {
  switch (alvo.canal) {
    case CANAL_PROBLEMA_ANUNCIO.mercadoLivre:
      return mlbProductUrl(alvo.anuncioId);
    case CANAL_PROBLEMA_ANUNCIO.shopee:
      return urlDoAnuncioShopee(
        shopId,
        /^\d+$/.test(alvo.anuncioId) ? Number(alvo.anuncioId) : null,
      );
    case CANAL_PROBLEMA_ANUNCIO.amazon:
      return null;
  }
}
