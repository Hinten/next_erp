import { z } from 'zod';
import { percorrerFichaAmazon } from './validar';

/**
 * What a listing draft must fill in NOW, and why. In an Amazon schema most required attributes sit
 * under a condition, so the answer changes while the person types.
 *
 * It reads the root: `required`, `allOf`, a local `$ref`, and the branch of each `if` that applies to
 * these values. Not inside `anyOf`, `oneOf` or `not`: none of them requires one single attribute. An
 * attribute is in the answer whether it is filled in or not. The names come from the same walk as the
 * errors (run again here), so for the same inputs the two never disagree.
 */

export const motivoObrigatorioAmazonSchema = z.enum(['sempre', 'condicao']);
export type MotivoObrigatorioAmazon = z.infer<typeof motivoObrigatorioAmazonSchema>;

/** Named members of {@link motivoObrigatorioAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_OBRIGATORIO_AMAZON = {
  sempre: 'sempre',
  condicao: 'condicao',
} as const satisfies Record<string, MotivoObrigatorioAmazon>;

export interface ObrigatorioAmazon {
  readonly motivo: MotivoObrigatorioAmazon;
  /** As in `ErroFichaAmazon`; `[]` when `motivo` is `sempre`. */
  readonly porCausaDe: readonly string[];
}

export function atributosObrigatoriosAmazon(
  esquema: Readonly<Record<string, unknown>>,
  valores: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, ObrigatorioAmazon> {
  const obrigatorios = new Map<string, ObrigatorioAmazon>();
  for (const [nome, porCausaDe] of percorrerFichaAmazon(esquema, valores).obrigatorios) {
    const sempre = porCausaDe.length === 0;
    const motivo = sempre ? MOTIVO_OBRIGATORIO_AMAZON.sempre : MOTIVO_OBRIGATORIO_AMAZON.condicao;
    obrigatorios.set(nome, { motivo, porCausaDe });
  }
  return obrigatorios;
}
