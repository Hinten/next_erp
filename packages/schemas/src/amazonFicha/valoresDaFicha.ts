import type { EntradaFichaAmazon } from '../produto/collection/amazonLinkDocs';
import { type MotivoTextoJsonAmazon, lerTextoJsonAmazon } from './textoJson';

/** One stored attribute whose value cannot be read. */
export interface AtributoIlegivelAmazon {
  readonly atributo: string;
  /** `null`: the stored ENTRY is bad (`EntradaFichaAmazon` `invalida`), not only its text. */
  readonly motivo: MotivoTextoJsonAmazon | null;
  /** The whole entry as stored, so a writer can carry it back untouched. */
  readonly bruto: unknown;
}

export interface ValoresFichaAmazon {
  /** Attribute name → its value. An attribute stored with no value (`null`) is not here. */
  readonly valores: Readonly<Record<string, unknown>>;
  /** Not empty = this draft is not complete. Nothing may be sent from it. */
  readonly ilegiveis: readonly AtributoIlegivelAmazon[];
}

/**
 * The values of a draft (or of a family's `modelo`), from its stored entries. An unreadable one is
 * listed apart and never as a missing value: "missing" would let the next save erase it.
 *
 * Only `valor` is read. A bad `base.valor` is NOT listed: what the person typed is still good, and
 * nobody has to fill it in again. Whoever compares a `base` with the live value reads it by itself
 * with `lerTextoJsonAmazon`, and takes a bad one as an unknown base, never as "Amazon changed it".
 */
export function valoresDaFichaAmazon(
  entradas: readonly EntradaFichaAmazon<{ readonly valor: string | null }>[],
): ValoresFichaAmazon {
  const valores: [string, unknown][] = [];
  const ilegiveis: AtributoIlegivelAmazon[] = [];
  for (const entrada of entradas) {
    const { atributo, bruto } = entrada;
    if (entrada.tipo === 'invalida') {
      ilegiveis.push({ atributo, motivo: null, bruto });
      continue;
    }
    const leitura = lerTextoJsonAmazon(entrada.valor.valor);
    if (leitura.tipo === 'valor') valores.push([atributo, leitura.valor]);
    else if (leitura.tipo === 'malformado') {
      ilegiveis.push({ atributo, motivo: leitura.motivo, bruto });
    }
  }
  // `fromEntries` defines own keys, so an attribute named `__proto__` is a plain key too.
  return { valores: Object.fromEntries(valores), ilegiveis };
}
