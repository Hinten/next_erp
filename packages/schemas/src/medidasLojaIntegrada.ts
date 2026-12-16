import { centimetrosDoPacote, gramasDoPacote } from './produto/pureLogic/dimensoes';

/**
 * The weight, the sizes and the URL slug a Loja Integrada product is published with (master plan
 * step 11). Pure and total: no input throws.
 */

/** What goes to the store: kg with at most 3 decimals, and whole centimetres. `null`: no value. */
export interface MedidasLi {
  readonly peso: number | null;
  readonly altura: number | null;
  readonly largura: number | null;
  readonly profundidade: number | null;
}

type DocumentoCru = Readonly<Record<string, unknown>>;

/** The stored field as a measure: an own key with a finite number above 0, else `null`. */
function medida(documento: DocumentoCru | null, campo: string): number | null {
  const v = documento !== null && Object.hasOwn(documento, campo) ? documento[campo] : null;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * The measures of one family member, from the RAW produto documents. Each field stands alone: the
 * member's own value, else the parent's, else `null`. Never a default value.
 *
 * The weight is the GROSS one (`pesoBrutoKg`), with no fallback to the net weight. Rounding is the
 * package's: centimetres up, grams to the nearest, both at least 1.
 */
export function medidasDoMembroLi(proprias: DocumentoCru, doPai: DocumentoCru | null): MedidasLi {
  const ler = (campo: string) => medida(proprias, campo) ?? medida(doPai, campo);
  const centimetros = (campo: string) => {
    const cm = ler(campo);
    return cm === null ? null : centimetrosDoPacote(cm);
  };
  const kg = ler('pesoBrutoKg');
  return {
    peso: kg === null ? null : gramasDoPacote(kg) / 1000,
    altura: centimetros('alturaCm'),
    largura: centimetros('larguraCm'),
    profundidade: centimetros('profundidadeCm'),
  };
}

/** The measures a create needs that `m` lacks, in a fixed order; empty when none is missing. */
export function medidasFaltandoLi(m: MedidasLi): (keyof MedidasLi)[] {
  return (['peso', 'altura', 'largura', 'profundidade'] as const).filter((c) => m[c] === null);
}

function slug(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * The `apelido` (URL slug) of a NEW product: the name in plain letters, else the SKU, else
 * `'produto'`. Never `''`: a create without a slug is refused.
 */
export function apelidoLi(nome: string, sku: string): string {
  return slug(nome) || slug(sku) || 'produto';
}
