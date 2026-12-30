import {
  type CaminhoFichaAmazon,
  type ErroFichaAmazon,
  REGRA_FICHA_AMAZON as R,
  type RegraFichaAmazon,
} from './regras';

/** These rules want one more item in a list, not another value in it. */
export const PEDEM_MAIS_ITENS: ReadonlySet<RegraFichaAmazon> = new Set([
  R.minItems,
  R.contains,
  R.minUniqueItems,
]);

/**
 * The places of a draft one error speaks of: where a person goes to put it right. `[]` = it names
 * nothing.
 *
 * The one reader, for two users: the drawing opens these places, and the list of problems leads to
 * them. With a reader each, a problem could lead to a folded field.
 */
export function lugaresDoErroAmazon({
  regra,
  caminho,
  parametros,
  atributos,
  porCausaDe,
}: ErroFichaAmazon): readonly CaminhoFichaAmazon[] {
  const dentro = (chaves: unknown): readonly CaminhoFichaAmazon[] =>
    [...new Set(chaves as readonly (string | number)[])].map((chave) => [...caminho, chave]);

  if (regra === R.required) return dentro([parametros.faltando]);
  if (regra === R.additionalProperties) return dentro([parametros.chave]);
  // The second copy: the one to remove.
  if (regra === R.uniqueItems) return dentro([parametros.repetido]);
  if (regra === R.not && parametros.proibidos) return dentro(parametros.proibidos);
  if ((regra === R.anyOf || regra === R.oneOf) && parametros.alternativas) {
    // Not `atributos`: that one can have more names than the sentence asks for.
    return dentro((parametros.alternativas as readonly unknown[][]).flat());
  }
  if (caminho.length > 0) return [caminho];
  // The combination is wrong, and only the names say which.
  return dentro([...atributos, ...porCausaDe]);
}
