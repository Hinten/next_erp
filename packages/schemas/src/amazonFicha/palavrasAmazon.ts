import {
  type ObjetoJson,
  ehObjetoJson,
  itensJson,
  jsonCanonico,
  jsonNaLista,
  lerPropria,
} from './jsonCanonico';
import {
  type Conferencia,
  conferencia,
  ehContagem,
  ehListaDeTextos,
  noMaximo,
  noMinimo,
} from './palavrasPadrao';
import { REGRA_FICHA_AMAZON as R } from './regras';

/**
 * The checks Amazon adds to JSON Schema, from its public meta-schema page
 * (https://developer-docs.amazon.com/sp-api/docs/product-type-definition-meta-schema).
 *
 * - `maxUniqueItems`: the page says "the maximum number of unique items", but Amazon's Java, C# and
 *   JavaScript examples do something else: EACH COMBINATION of selector values may occur at most N
 *   times. With `selectors: [marketplace_id, language_tag]` and 1, two items in two languages pass.
 *   This module follows the Java example: with no selectors the whole item is compared, an item
 *   that is not an object is skipped, and a selector missing in two items is the same combination.
 *   One difference, on purpose: values are compared by the canonical equality. Java's `asText()`
 *   reads `1` and `'1'` as equal, and every nested object as the empty text.
 * - `minUniqueItems`: how many different combinations there are. No Amazon example defines it, so a
 *   miss is only a warning, and inside a condition it gives no verdict.
 * - `minUtf8ByteLength` / `maxUtf8ByteLength`: the size of a text in UTF-8 bytes. A letter with an
 *   accent is 2 bytes. Not a limit on a number, although the Java example reads one as text.
 * - `enumDeprecated`, in `$lifecycle` or directly on the schema: values that still pass and will
 *   leave the list. A warning.
 */

/** A text's size in UTF-8 bytes. */
export function bytesUtf8(texto: string): number {
  return new TextEncoder().encode(texto).length;
}

/** The `selectors` beside the keyword: `[]` when there are none, `null` when they are malformed. */
export function seletoresDe(esquema: ObjetoJson): readonly string[] | null {
  const { selectors: seletores = [] } = esquema;
  return ehListaDeTextos(seletores) ? seletores.filter((nome) => nome.trim() !== '') : null;
}

/** The text two items share when they are the same combination; `null` = it cannot be told. */
function combinacao(item: unknown, seletores: readonly string[]): string | null {
  if (seletores.length === 0 || !ehObjetoJson(item)) return jsonCanonico(item);
  const partes: string[] = [];
  for (const seletor of seletores) {
    const valor = lerPropria(item, seletor);
    // '' is no JSON text, so "absent" never equals a value, not even `null`.
    const texto = valor === undefined ? '' : jsonCanonico(valor);
    if (texto === null) return null;
    partes.push(texto);
  }
  return partes.join(',');
}

/** How many times each combination occurs; `null` when it cannot be told. */
function contarCombinacoes(
  itens: readonly unknown[],
  esquema: ObjetoJson,
): ReadonlyMap<string, number> | null {
  const seletores = seletoresDe(esquema);
  if (seletores === null) return null;
  const vezes = new Map<string, number>();
  for (const item of itens) {
    const chave = combinacao(item, seletores);
    if (chave === null) return null;
    vezes.set(chave, (vezes.get(chave) ?? 0) + 1);
  }
  return vezes;
}

function ehLista(argumento: unknown): argumento is readonly unknown[] {
  return Array.isArray(argumento);
}

function ehCicloDeVida(argumento: unknown): argumento is { enumDeprecated?: readonly unknown[] } {
  if (!ehObjetoJson(argumento)) return false;
  const { enumDeprecated = [] } = argumento;
  return ehLista(enumDeprecated);
}

export const CONFERENCIAS_AMAZON: readonly Conferencia[] = [
  conferencia({
    regra: R.maxUniqueItems,
    tipo: 'array',
    aceita: ehContagem,
    conferir: (max, itens, esquema) => {
      const vezes = contarCombinacoes(itens.filter(ehObjetoJson), esquema);
      if (vezes === null) return undefined;
      let maisRepetida = 0;
      for (const vez of vezes.values()) maisRepetida = Math.max(maisRepetida, vez);
      return noMaximo(max, maisRepetida);
    },
  }),
  conferencia({
    regra: R.minUniqueItems,
    tipo: 'array',
    aceita: ehContagem,
    conferir: (min, itens, esquema) => {
      const vezes = contarCombinacoes(itensJson(itens), esquema);
      return vezes === null ? undefined : noMinimo(min, vezes.size);
    },
  }),
  conferencia({
    regra: R.minUtf8ByteLength,
    tipo: 'string',
    aceita: ehContagem,
    conferir: (min, texto) => noMinimo(min, bytesUtf8(texto)),
  }),
  conferencia({
    regra: R.maxUtf8ByteLength,
    tipo: 'string',
    aceita: ehContagem,
    conferir: (max, texto) => noMaximo(max, bytesUtf8(texto)),
  }),
  conferencia({
    regra: R.enumDeprecated,
    tipo: null,
    aceita: ehLista,
    conferir: (antigos, valor) => (jsonNaLista(valor, antigos) ? {} : null),
  }),
];

/** Every value a schema marks as old, from both places the checks here read. */
export function valoresAntigos(esquema: ObjetoJson): readonly unknown[] {
  const direto = lerPropria(esquema, 'enumDeprecated');
  const cicloDeVida = lerPropria(esquema, '$lifecycle');
  const { enumDeprecated = [] } = ehCicloDeVida(cicloDeVida) ? cicloDeVida : {};
  return ehLista(direto) ? [...direto, ...enumDeprecated] : enumDeprecated;
}

/** The check behind the keyword `$lifecycle`. */
export const CONFERENCIA_LIFECYCLE: Conferencia = conferencia({
  regra: R.enumDeprecated,
  tipo: null,
  aceita: ehCicloDeVida,
  conferir: ({ enumDeprecated = [] }, valor) => (jsonNaLista(valor, enumDeprecated) ? {} : null),
});
