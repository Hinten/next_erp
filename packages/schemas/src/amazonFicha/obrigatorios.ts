import { z } from 'zod';
import type { ResultadoFichaAmazon } from './regras';
import { percorrerFichaAmazon } from './validar';

/**
 * What a listing draft must fill in NOW, and why. In an Amazon schema most required attributes sit
 * under a condition, so the answer changes while the person types.
 *
 * It reads the root: `required`, `allOf`, a local `$ref`, and the branch of each `if` that applies to
 * these values. Not inside `anyOf`, `oneOf` or `not`: none of them requires one single attribute. An
 * attribute is in the answer whether it is filled in or not.
 *
 * The names and the errors come from the same walk. {@link avaliarFichaAmazon} gives both from one
 * run of it, and it is the only one of the three calls in the barrel: a screen that asks for the two
 * apart pays the walk twice on every change.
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

/** A draft's errors and warnings, the rules nobody checked, and what is required now. */
export interface AvaliacaoFichaAmazon extends ResultadoFichaAmazon {
  readonly obrigatorios: ReadonlyMap<string, ObrigatorioAmazon>;
}

/**
 * The whole answer about a draft, from ONE walk. Never throws. `desconhecidos`: the attributes whose
 * value is not known yet. Nothing is said about them, nor by a condition that depends on them. In the
 * browser, `pendentesDoEnvioAmazon`; on the server, none.
 */
export function avaliarFichaAmazon(
  esquema: Readonly<Record<string, unknown>>,
  valores: Readonly<Record<string, unknown>>,
  desconhecidos?: ReadonlySet<string>,
): AvaliacaoFichaAmazon {
  const { obrigatorios: causas, ...resultado } = percorrerFichaAmazon(
    esquema,
    valores,
    true,
    desconhecidos,
  );
  const obrigatorios = new Map<string, ObrigatorioAmazon>();
  for (const [nome, porCausaDe] of causas) {
    const sempre = porCausaDe.length === 0;
    const motivo = sempre ? MOTIVO_OBRIGATORIO_AMAZON.sempre : MOTIVO_OBRIGATORIO_AMAZON.condicao;
    obrigatorios.set(nome, { motivo, porCausaDe });
  }
  return { ...resultado, obrigatorios };
}

export function atributosObrigatoriosAmazon(
  esquema: Readonly<Record<string, unknown>>,
  valores: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, ObrigatorioAmazon> {
  return avaliarFichaAmazon(esquema, valores).obrigatorios;
}
