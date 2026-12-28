/**
 * JSON values as the listing validator sees them, and its ONE equality.
 *
 * ## What counts as a value
 *
 * A draft comes from a form, so it can hold things JSON cannot carry. What is read here is what
 * `JSON.stringify` would send:
 * - a key that holds `undefined` is ABSENT;
 * - an `undefined` list item is `null`;
 * - `NaN`, `Infinity`, a `Date`, a `Map`, a function... have no JSON type ({@link tipoJson} gives
 *   `null`), and the interpreter fails them wherever they are.
 *
 * ## Own keys only
 *
 * A schema or a value may have a key named `constructor`, `toString` or `__proto__` (`JSON.parse`
 * creates a real own `__proto__`). Every read by a variable key goes through {@link lerPropria} or
 * `Object.keys`, and no object is ever written with `objeto[chave] = …`.
 *
 * ## The equality
 *
 * `enum`, `const`, `uniqueItems`, the selector combinations and the deprecated values all compare
 * by {@link jsonCanonico}. Equal: the same keys in another order; `1` and `1.0`; `0` and `-0`.
 * Distinct: `1` and `'1'`; `'M'` and `'m'`; `'M'` and `'M '`; `null` and an absent key; `[1, 2]` and
 * `[2, 1]`.
 */

export type ObjetoJson = Readonly<Record<string, unknown>>;
export type TipoJson = 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object';

/** How deep a value or an evaluation may go. Deeper is "not verified", so a cycle always ends. */
export const PROFUNDIDADE_MAXIMA = 100;

/** The JSON type of a value; `null` when JSON cannot carry it. */
export function tipoJson(valor: unknown): TipoJson | null {
  if (valor === null) return 'null';
  if (typeof valor === 'string') return 'string';
  if (typeof valor === 'boolean') return 'boolean';
  if (typeof valor === 'number') return Number.isFinite(valor) ? 'number' : null;
  if (Array.isArray(valor)) return 'array';
  // The tag, not the prototype: an object made in another realm is still a plain object.
  return Object.prototype.toString.call(valor) === '[object Object]' ? 'object' : null;
}

export function ehObjetoJson(valor: unknown): valor is ObjetoJson {
  return tipoJson(valor) === 'object';
}

/** An OWN property of an object or a list; `undefined` when there is none. */
export function lerPropria(dono: unknown, chave: string): unknown {
  if (typeof dono !== 'object' || dono === null || !Object.hasOwn(dono, chave)) return undefined;
  return (dono as ObjetoJson)[chave];
}

/** The list as JSON would send it: `undefined` items and holes become `null`. */
export function itensJson(lista: readonly unknown[]): unknown[] {
  return Array.from(lista, (item) => (item === undefined ? null : item));
}

/**
 * One text per JSON value, with sorted keys. `null` when there is none: a value JSON cannot carry,
 * or one nested deeper than {@link PROFUNDIDADE_MAXIMA} (a cyclic object too).
 */
export function jsonCanonico(valor: unknown, nivel = 0): string | null {
  const tipo = tipoJson(valor);
  if (tipo === null || nivel > PROFUNDIDADE_MAXIMA) return null;
  if (tipo !== 'array' && tipo !== 'object') return JSON.stringify(valor);

  const partes: string[] = [];
  if (tipo === 'array') {
    for (const item of itensJson(valor as readonly unknown[])) {
      const texto = jsonCanonico(item, nivel + 1);
      if (texto === null) return null;
      partes.push(texto);
    }
    return `[${partes.join(',')}]`;
  }
  for (const chave of Object.keys(valor as ObjetoJson).sort()) {
    const campo = (valor as ObjetoJson)[chave];
    if (campo === undefined) continue;
    const texto = jsonCanonico(campo, nivel + 1);
    if (texto === null) return null;
    partes.push(`${JSON.stringify(chave)}:${texto}`);
  }
  return `{${partes.join(',')}}`;
}

/** Is the value one of the list's? `undefined` when the value cannot be compared. */
export function jsonNaLista(valor: unknown, lista: readonly unknown[]): boolean | undefined {
  // A scalar is compared directly: most lists are long lists of strings.
  if (typeof valor !== 'object' || valor === null) return lista.includes(valor);
  const texto = jsonCanonico(valor);
  if (texto === null) return undefined;
  return lista.some((item) => typeof item === 'object' && jsonCanonico(item) === texto);
}
