import type { IdentidadeProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import {
  CANAL_PROBLEMA_ANUNCIO,
  anuncioDoLinkMl,
  anuncioDoLinkShopee,
  contaDoLinkShopee,
  contaIdFromRef,
  donoDoLinkMl,
  donoDoLinkShopee,
  idProblemaAnuncio,
  parseProdutoMercadoLivreOuterRef,
  problemaDoLinkMl,
  problemaDoLinkShopee,
  type AlvoProblemaAnuncio,
  type LeituraProblemaAnuncio,
  type OrigemLinkMl,
} from '@delfrance/schemas';

/** Which walk a link came from. */
export type OrigemDoVinculo = OrigemLinkMl | 'shopee';

export interface VinculoLido {
  readonly origem: OrigemDoVinculo;
  /** `produtos/<produtoId>/<leaf>/<linkDocId>`. */
  readonly caminho: string;
  readonly dados: Readonly<Record<string, unknown>>;
}

/** One listing a link speaks for, and what it says. */
export interface AnuncioLido {
  readonly alvo: AlvoProblemaAnuncio;
  readonly identidade: IdentidadeProblemaAnuncio;
  readonly leitura: LeituraProblemaAnuncio;
}

/**
 * What one link says, with the readers the triggers use. `null` when it names no
 * listing or no account. `contaDoPai` serves the member rows older than their own
 * `contaOuterRef` (#920).
 */
export function lerVinculo(
  { origem, caminho, dados }: VinculoLido,
  contaDoPai: (paiCaminho: string) => unknown,
): AnuncioLido | null {
  const [, produtoId, , linkDocId] = caminho.split('/');
  if (produtoId === undefined || linkDocId === undefined) return null;

  if (origem === 'shopee') {
    const anuncioId = anuncioDoLinkShopee(dados);
    const contaId = contaDoLinkShopee(dados);
    if (anuncioId === null || contaId === null) return null;
    return {
      alvo: { canal: CANAL_PROBLEMA_ANUNCIO.shopee, contaId, anuncioId },
      identidade: donoDoLinkShopee({ produtoId, linkDocId }, dados),
      leitura: problemaDoLinkShopee(dados),
    };
  }

  const anuncioId = anuncioDoLinkMl(origem, dados);
  const pai = origem === 'membro' ? caminhoDoPai(dados) : null;
  const contaId = contaIdFromRef(dados.contaOuterRef ?? (pai === null ? null : contaDoPai(pai)));
  if (anuncioId === null || contaId === null) return null;
  return {
    alvo: { canal: CANAL_PROBLEMA_ANUNCIO.mercadoLivre, contaId, anuncioId },
    identidade: donoDoLinkMl({ origem, produtoId, linkDocId }, dados),
    leitura: problemaDoLinkMl(dados),
  };
}

function caminhoDoPai(membro: VinculoLido['dados']): string | null {
  const pai = parseProdutoMercadoLivreOuterRef(membro.produtoMercadoLivreOuterRef);
  return pai === null ? null : `produtos/${pai.produtoId}/produtoMercadoLivre/${pai.linkId}`;
}

export interface Candidato extends AnuncioLido {
  readonly vinculo: VinculoLido;
}

export interface Plano {
  /** Listings with a problem, one per row. */
  readonly candidatos: readonly Candidato[];
  /** A second link with a problem on the SAME listing: logged, never written. */
  readonly duplicados: readonly Candidato[];
}

/**
 * The first fill: every listing a saved link reports as a problem. Only opens, so
 * a healthy listing is not a candidate; closing is the triggers' work.
 *
 * ⚠️ Members before parents, and a parent only for an item no member holds: the
 * same rule `apps/mercado-livre`'s `problemaDoAnuncio.ts` applies, because a
 * parent's status is a fold that can hide or repeat a member's.
 */
export function planejar(vinculos: readonly VinculoLido[]): Plano {
  const contas = new Map<string, unknown>();
  const deMembro = new Set<string>();
  for (const { origem, caminho, dados } of vinculos) {
    if (origem === 'pai') contas.set(caminho, dados.contaOuterRef);
    if (origem !== 'membro') continue;
    const pai = caminhoDoPai(dados);
    const item = anuncioDoLinkMl(origem, dados);
    if (pai !== null && item !== null) deMembro.add(`${pai} ${item}`);
  }

  const candidatos = new Map<string, Candidato>();
  const duplicados: Candidato[] = [];
  for (const vinculo of vinculos) {
    const lido = lerVinculo(vinculo, (pai) => contas.get(pai));
    if (lido?.leitura.tipo !== 'problema') continue;
    if (vinculo.origem === 'pai' && deMembro.has(`${vinculo.caminho} ${lido.alvo.anuncioId}`)) {
      continue;
    }
    const id = idProblemaAnuncio(lido.alvo);
    const candidato = { ...lido, vinculo };
    if (candidatos.has(id)) duplicados.push(candidato);
    else candidatos.set(id, candidato);
  }
  return { candidatos: [...candidatos.values()], duplicados };
}
