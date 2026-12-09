import { colapsarPaiEFilhoUnico, unidadeVendavel, type ProdutoDeFamilia } from './familia';

export interface RaizResolvida {
  readonly ehKit: boolean;
  readonly produtoId: string;
  readonly familia: ProdutoDeFamilia;
}

/** A kit keeps its composition on the root. An ordinary family of one sells its sole member. */
export function unidadeVendavelDaRaiz(raiz: RaizResolvida): string {
  return raiz.ehKit ? raiz.produtoId : unidadeVendavel(raiz.familia);
}

/** A sole exact match that is a kit member may use its parent's composition. */
export function paiParaSkuExato(candidatos: readonly RaizResolvida[]): string | null {
  const [match] = candidatos;
  return candidatos.length === 1 && match?.ehKit ? (match.familia.paiId ?? null) : null;
}

type ResultadoSkuExato =
  | {
      produtoId: string;
      via: 'sku-root' | 'sku-membro-unico' | 'sku-pai-do-membro' | 'sku-any';
    }
  | { produtoId: null; via: 'unresolved' | 'ambiguous-sku' };

/** Identify the product among candidates already fetched by exact seller SKU. */
export function resolverCandidatosSkuExato(
  candidatos: readonly RaizResolvida[],
  pai: Pick<RaizResolvida, 'ehKit' | 'familia'> | undefined,
): ResultadoSkuExato {
  const [match, outro] = candidatos;
  if (match === undefined) return { produtoId: null, via: 'unresolved' };
  if (outro !== undefined) {
    const membro = colapsarPaiEFilhoUnico(
      candidatos.map(({ familia: { id, paiId } }) => ({ id, paiId })),
    );
    if (membro === null) return { produtoId: null, via: 'ambiguous-sku' };
    const raiz = match.produtoId === membro.paiId ? match : outro;
    return raiz.ehKit
      ? { produtoId: raiz.produtoId, via: 'sku-root' }
      : { produtoId: membro.id, via: 'sku-membro-unico' };
  }
  const paiId = match.familia.paiId;
  if (paiId != null) {
    if (match.ehKit && pai?.ehKit === true && pai.familia.filhoUnicoId === match.produtoId) {
      return { produtoId: paiId, via: 'sku-pai-do-membro' };
    }
    return { produtoId: match.produtoId, via: 'sku-any' };
  }
  const produtoId = unidadeVendavelDaRaiz(match);
  return { produtoId, via: produtoId === match.produtoId ? 'sku-root' : 'sku-membro-unico' };
}
