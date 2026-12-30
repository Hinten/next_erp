import { z } from 'zod';
import {
  type AtributoDesenhadoAmazon,
  SITUACAO_CAMPO_AMAZON,
  type SecaoDesenhadaAmazon,
  camposDoDesenhoAmazon,
} from './desenho';
import type { AvaliacaoFichaAmazon } from './obrigatorios';
import type { ProblemaFichaAmazon } from './problemas';
import { NIVEL_FICHA_AMAZON } from './regras';

/**
 * The numbers of the page and its filters, all from the drawing and the joined list of problems.
 *
 * A section counts ATTRIBUTES, and each number is the length of the list its filter shows: there is
 * one rule for both, {@link resumirSecoesAmazon}'s `passa`. A listing counts ROWS.
 *
 * What is only empty and what is wrong are two numbers, so a new draft does not read as twenty errors.
 */

export const filtroFichaAmazonSchema = z.enum([
  'todos',
  'obrigatorios',
  'sem-valor',
  'faltando',
  'com-problema',
]);
export type FiltroFichaAmazon = z.infer<typeof filtroFichaAmazonSchema>;

/** Named members of {@link filtroFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const FILTRO_FICHA_AMAZON = {
  todos: 'todos',
  /** Required now, or missing, and a person fills it in. */
  obrigatorios: 'obrigatorios',
  /** Empty, not folded, and with some field a person can fill in. */
  semValor: 'sem-valor',
  /** Required and not filled in. */
  faltando: 'faltando',
  /** Wrong, or worth a look. */
  comProblema: 'com-problema',
} as const satisfies Record<string, FiltroFichaAmazon>;

const F = FILTRO_FICHA_AMAZON;

export interface ResumoSecaoAmazon {
  readonly id: string;
  /** Attributes, as in {@link FILTRO_FICHA_AMAZON}. One can be in both numbers. */
  readonly faltando: number;
  readonly comProblema: number;
  /**
   * What the filter and the search leave, in page order. It can have one the drawing folds
   * (`recolhido`): with a filter or a search on, open it, and the folded fields in it.
   */
  readonly visiveis: readonly string[];
}

/**
 * The rows of the joined list that speak of one listing. A shared row can speak of only some: the
 * component of one kit says nothing about the others.
 */
function doAnuncio(
  problemas: readonly ProblemaFichaAmazon[],
  chave: string | null,
): readonly ProblemaFichaAmazon[] {
  return problemas.filter(
    ({ chaves, superado }) => !superado && (chave === null || chaves.includes(chave)),
  );
}

/**
 * Every section of the open listing, also one with nothing to show. A field must not vanish while a
 * person types in it, so the page keeps the list it got when the filter was chosen.
 */
export function resumirSecoesAmazon(
  secoes: readonly SecaoDesenhadaAmazon[],
  problemas: readonly ProblemaFichaAmazon[],
  {
    chave,
    filtro,
    achados,
  }: {
    /** The open listing: the one drawn. */
    readonly chave: string;
    readonly filtro: FiltroFichaAmazon;
    /** From `buscarNaFichaAmazon`; `null` = no search. */
    readonly achados: ReadonlySet<string> | null;
  },
): readonly ResumoSecaoAmazon[] {
  const contam = doAnuncio(problemas, chave);
  const marcados = (quais: readonly ProblemaFichaAmazon[]) =>
    new Set(quais.flatMap(({ atributos }) => atributos));
  const faltam = marcados(contam.filter(({ falta }) => falta));
  const errados = marcados(contam.filter(({ falta }) => !falta));

  const passa = (desenhado: AtributoDesenhadoAmazon, qual: FiltroFichaAmazon): boolean => {
    const { atributo, calculo, obrigatorio, pecas, recolhido, vazio } = desenhado;
    switch (qual) {
      case F.todos:
        return true;
      case F.obrigatorios:
        return (calculo === null && obrigatorio !== null) || faltam.has(atributo);
      case F.semValor: {
        const { editavel } = SITUACAO_CAMPO_AMAZON;
        const campos = vazio && !recolhido ? camposDoDesenhoAmazon(pecas) : [];
        return campos.some(({ situacao }) => situacao === editavel);
      }
      case F.faltando:
        return faltam.has(atributo);
      case F.comProblema:
        return errados.has(atributo);
    }
  };
  return secoes.map(({ id, atributos }) => {
    const quais = (qual: FiltroFichaAmazon) =>
      atributos.filter((desenhado) => passa(desenhado, qual)).map(({ atributo }) => atributo);
    return {
      id,
      faltando: quais(F.faltando).length,
      comProblema: quais(F.comProblema).length,
      visiveis: quais(filtro).filter((atributo) => achados?.has(atributo) ?? true),
    };
  });
}

/**
 * The three numbers of one listing, or of the whole family (`chave: null`), from the joined list. No
 * row is in two of them. A shared row has the highest level of its listings, also when it counts for
 * one that is live.
 */
export function contarProblemasAmazon(
  problemas: readonly ProblemaFichaAmazon[],
  chave: string | null,
): {
  readonly faltando: number;
  readonly erros: number;
  readonly avisos: number;
} {
  const contam = doAnuncio(problemas, chave);
  const errados = contam.filter(({ falta }) => !falta);
  const erros = errados.filter(({ nivel }) => nivel === NIVEL_FICHA_AMAZON.erro).length;
  return {
    faltando: contam.length - errados.length,
    erros,
    avisos: errados.length - erros,
  };
}

/**
 * One line for the listing, in no number. `null` = every rule was checked, or only waits for what the
 * ERP fills in at the send, which those fields already say.
 */
export function avisoNaoVerificadasAmazon({
  regrasNaoVerificadas,
}: AvaliacaoFichaAmazon): string | null {
  return regrasNaoVerificadas.some(({ esperaEnvio }) => !esperaEnvio)
    ? 'Algumas regras deste anúncio só a Amazon confere. Valide na Amazon antes de publicar.'
    : null;
}
