import { dobrarTextoBuscaShopee, termosDaBuscaShopee } from '../buscaTextoShopee';
import type { SecaoDesenhadaAmazon } from './desenho';
import { opcoesDaFichaAmazon } from './opcoes';
import { type ProjecaoFichaAmazon, nosSobAmazon } from './projecao';
import { tituloDoCampoAmazon } from './trilha';

/**
 * The search box of the form: an attribute by its key, by any title in it, or by the label of any
 * option, also one Amazon will retire. It only decides what is shown, with the text fold of the Shopee
 * pickers (`../buscaTextoShopee`): case and accents do not count, and a word matches a part of a word.
 */

/** The folded texts of each attribute, one per line: no word can match across two of them. */
export type IndiceBuscaAmazon = ReadonlyMap<string, string>;

/** Once for each product type. */
export function indexarBuscaAmazon({ atributos }: ProjecaoFichaAmazon): IndiceBuscaAmazon {
  return new Map(
    [...atributos].map(([atributo, raiz]) => {
      const textos = new Set([atributo]);
      for (const no of nosSobAmazon(raiz)) {
        textos.add(no.titulo);
        // As the page writes it: with its key, when another field beside it has the same title.
        const campos = no.tipo === 'grupo' ? no.campos : [];
        for (const { chave } of campos) textos.add(tituloDoCampoAmazon(no, chave ?? '') ?? '');
        if (no.tipo === 'folha' && 'opcoes' in no.controle) {
          const todas = { ...no.controle.opcoes, antigos: [] };
          for (const { rotulo } of opcoesDaFichaAmazon(todas, undefined)) textos.add(rotulo);
        }
      }
      return [atributo, [...textos].map(dobrarTextoBuscaShopee).join('\n')];
    }),
  );
}

/** What the page adds to a title: a person can paste the one of a field the type describes. */
const SINAIS_DOS_TITULOS = /› (?:item|outra linha) \d+|[›«»(),]/g;

/** The attributes on the page that have every word. `null` = a blank query: nothing is filtered. */
export function buscarNaFichaAmazon(
  indice: IndiceBuscaAmazon,
  secoes: readonly SecaoDesenhadaAmazon[],
  consulta: string,
): ReadonlySet<string> | null {
  const termos = termosDaBuscaShopee(consulta.replace(SINAIS_DOS_TITULOS, ' '));
  if (termos.length === 0) return null;
  const naPagina = secoes.flatMap(({ atributos }) => atributos.map(({ atributo }) => atributo));
  return new Set(
    naPagina.filter((atributo) => {
      // Not in this product type: only its key is known.
      const texto = indice.get(atributo) ?? dobrarTextoBuscaShopee(atributo);
      return termos.every((termo) => texto.includes(termo));
    }),
  );
}
