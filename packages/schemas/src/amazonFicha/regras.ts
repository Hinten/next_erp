import { z } from 'zod';

/**
 * The result of the listing validator: the closed set of rules, and the shape of one error. The
 * interpreter is `validar.ts`; the sentence for each rule is in `mensagens.ts`.
 */

/**
 * The rule an error broke. Each member is the schema keyword itself, with two exceptions:
 * `falseSchema` (the schema there is `false`: no value is accepted) and `enumDeprecated` (the value
 * is listed in `$lifecycle.enumDeprecated`).
 */
export const regraFichaAmazonSchema = z.enum([
  'type',
  'enum',
  'const',
  'required',
  'additionalProperties',
  'falseSchema',
  'minItems',
  'maxItems',
  'uniqueItems',
  'contains',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'anyOf',
  'oneOf',
  'not',
  'minUniqueItems',
  'maxUniqueItems',
  'minUtf8ByteLength',
  'maxUtf8ByteLength',
  'enumDeprecated',
]);
export type RegraFichaAmazon = z.infer<typeof regraFichaAmazonSchema>;

/** Named members of {@link regraFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const REGRA_FICHA_AMAZON = {
  type: 'type',
  enum: 'enum',
  const: 'const',
  required: 'required',
  additionalProperties: 'additionalProperties',
  falseSchema: 'falseSchema',
  minItems: 'minItems',
  maxItems: 'maxItems',
  uniqueItems: 'uniqueItems',
  contains: 'contains',
  minLength: 'minLength',
  maxLength: 'maxLength',
  pattern: 'pattern',
  format: 'format',
  minimum: 'minimum',
  maximum: 'maximum',
  exclusiveMinimum: 'exclusiveMinimum',
  exclusiveMaximum: 'exclusiveMaximum',
  multipleOf: 'multipleOf',
  anyOf: 'anyOf',
  oneOf: 'oneOf',
  not: 'not',
  minUniqueItems: 'minUniqueItems',
  maxUniqueItems: 'maxUniqueItems',
  minUtf8ByteLength: 'minUtf8ByteLength',
  maxUtf8ByteLength: 'maxUtf8ByteLength',
  enumDeprecated: 'enumDeprecated',
} as const satisfies Record<string, RegraFichaAmazon>;

/** `erro` = the schema refuses the value. `aviso` = worth showing, never a refusal. */
export const nivelFichaAmazonSchema = z.enum(['erro', 'aviso']);
export type NivelFichaAmazon = z.infer<typeof nivelFichaAmazonSchema>;

/** Named members of {@link nivelFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const NIVEL_FICHA_AMAZON = {
  erro: 'erro',
  aviso: 'aviso',
} as const satisfies Record<string, NivelFichaAmazon>;

/** Where, inside the values: attribute name, item index, field name... `[]` = the whole draft. */
export type CaminhoFichaAmazon = readonly (string | number)[];

export interface ErroFichaAmazon {
  /** The one top-level attribute the error speaks of; `null` when there are several, or none. */
  readonly atributo: string | null;
  /** Every top-level attribute the error speaks of ("fill in one of these"). Sorted. */
  readonly atributos: readonly string[];
  /**
   * The top-level attributes read by the conditions (`if`) that switched this rule on. Each name
   * once, sorted, outer and nested conditions together. `[]` = the rule applies to every draft.
   */
  readonly porCausaDe: readonly string[];
  /** The value that broke the rule. A missing or unknown key is at the object that (not) holds it. */
  readonly caminho: CaminhoFichaAmazon;
  /** The rule's place in the schema: `#` plus a JSON Pointer. After a `$ref`, the target's place. */
  readonly caminhoEsquema: string;
  readonly regra: RegraFichaAmazon;
  /**
   * By rule:
   * - `required` `{ faltando }`; `additionalProperties` `{ chave }`
   * - `type` `{ tipos }` (`[]`: JSON cannot carry the value); `enum` `{ aceitos }`; `const`
   *   `{ esperado }`; `pattern` `{ padrao }`; `format` `{ formato }`; `multipleOf` `{ multiplo }`
   * - every `min...` / `exclusiveMinimum` `{ min, atual }`; every `max...` / `exclusiveMaximum`
   *   `{ max, atual }`
   * - `uniqueItems` `{ primeiro, repetido }`, two indexes
   * - `anyOf`, `oneOf` `{ alternativas, formatos, maisDeUma }`. `maisDeUma`: two branches of a `oneOf`
   *   pass. `alternativas` (`string[][]` or `null`): the keys to fill in, one list per branch that
   *   misses nothing else; with `maisDeUma`, the keys that exclude each other. `formatos` (a list or
   *   `null`): only the format is wrong, and any of these will do
   * - `not` `{ proibidos }`: the keys that may not be filled in (together); `null` for another `not`
   * - `contains`, `falseSchema`, `enumDeprecated` `{}`
   */
  readonly parametros: Readonly<Record<string, unknown>>;
  readonly nivel: NivelFichaAmazon;
}

/**
 * One rule this validator could not check, so it gave no verdict. `regra` is the schema keyword, or
 * one of this module's own names: `ciclo` (a `$ref` cycle, or more than 100 levels), `limite` (too
 * much work for one draft) and `schema` (something that is not a schema sits where one belongs).
 */
export interface RegraNaoSuportadaAmazon {
  readonly regra: string;
  readonly caminhoEsquema: string;
}

export interface RegraNaoVerificadaAmazon extends RegraNaoSuportadaAmazon {
  readonly caminho: CaminhoFichaAmazon;
  /**
   * It only waits for a value the ERP fills in at the send, and every attribute it could ask for is
   * one of those: the fields of those values already say so.
   */
  readonly esperaEnvio?: true;
}

export interface ResultadoFichaAmazon {
  /**
   * Errors first, then warnings; inside each group, in schema order. No error appears twice. A value
   * JSON cannot carry, where no schema looks, comes last among the errors.
   */
  readonly erros: readonly ErroFichaAmazon[];
  /** Unique per (rule, schema path, value path). Not empty = Amazon's own preview decides. */
  readonly regrasNaoVerificadas: readonly RegraNaoVerificadaAmazon[];
}
