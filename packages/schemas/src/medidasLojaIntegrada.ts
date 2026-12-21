import { centimetrosDoPacote, gramasDoPacote } from './produto/pureLogic/dimensoes';
import {
  componentesValidosDoKit,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type DimensoesEfetivas,
} from './produto/pureLogic/dimensoesKit';

/**
 * The weight, the sizes and the URL slug a Loja Integrada product is published with (master plan
 * step 11). Pure and total: no input throws.
 *
 * ⚠️ A KIT's weight and box are its components' (#2358): computed by `dimensoesEfetivas` from the
 * Admin loader's reads (`CarregadorDimensoes`) at the task that sends them, and handed in here.
 * The values STORED on a kit document are a legacy copy nothing may trust, so this reader never
 * reads them, and a kit never takes the family root's either.
 */

/** What goes to the store: kg with at most 3 decimals, and whole centimetres. `null`: no value. */
export interface MedidasLi {
  readonly peso: number | null;
  readonly altura: number | null;
  readonly largura: number | null;
  readonly profundidade: number | null;
}

type DocumentoCru = Readonly<Record<string, unknown>>;

/** The four produto fields a store measure comes from, the store's name first. */
const CAMPOS_LI = [
  ['peso', 'pesoBrutoKg'],
  ['altura', 'alturaCm'],
  ['largura', 'larguraCm'],
  ['profundidade', 'profundidadeCm'],
] as const;

type CampoErp = (typeof CAMPOS_LI)[number][1];

const positivo = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

/** The stored field as a measure: an own key with a finite number above 0, else `null`. */
function medida(documento: DocumentoCru | null, campo: string): number | null {
  return positivo(documento !== null && Object.hasOwn(documento, campo) ? documento[campo] : null);
}

/**
 * Is this RAW produto document a kit whose weight and box come from its components? The one kit
 * predicate (`temComposicaoDeKit`): at least one valid component, and `ehKit` or a parent (a kit
 * variation carries its own recipe but an unreliable `ehKit`). A kit with no component is a
 * normal produto, measured by its own stored values (#2358 decision 4). Own keys only.
 */
export function ehKitLi(dados: DocumentoCru | null): boolean {
  if (dados === null) return false;
  return temComposicaoDeKit(
    produtoParaDimensoesArmazenado(Object.fromEntries(Object.entries(dados))),
  );
}

/**
 * What the Admin loader computed for a family's kits: each one's `dimensoesEfetivas`, WITHOUT
 * `exigirCaixa` (a box it cannot derive reads `null`, and its weight still goes). `null`: not
 * computed, so a kit reads no value at all, never its stored one.
 */
export interface DimensoesCalculadasLi {
  /** The member's own: read only when the member is a kit. */
  readonly proprias: DimensoesEfetivas | null;
  /** The family root's: read only when the member is NOT a kit and the root is one. */
  readonly doPai: DimensoesEfetivas | null;
}

const NAO_CALCULADAS: DimensoesCalculadasLi = { proprias: null, doPai: null };

/** Where one produto's measures come from: a kit's computed values, else its stored fields. */
function fonteDe(
  documento: DocumentoCru | null,
  calculadas: DimensoesEfetivas | null,
): (campo: CampoErp) => number | null {
  if (!ehKitLi(documento)) return (campo) => medida(documento, campo);
  // Only a COMPUTED kit has values: a refusal, or a result that says the produto is no kit
  // (another read saw another document), reads none.
  if (calculadas?.origem !== 'kit') return () => null;
  const { dimensoes } = calculadas;
  return (campo) => positivo(dimensoes[campo]);
}

/**
 * The measures of one family member, from the RAW produto documents. Each field stands alone: the
 * member's own value, else the parent's, else `null`. Never a default value.
 *
 * A KIT member's values are its components' ({@link DimensoesCalculadasLi}), and nothing else: not
 * its stored fields, not the parent's. A member that is no kit falls back to the parent field by
 * field as always, and when the parent is a kit, to the parent's COMPUTED values.
 *
 * The weight is the GROSS one (`pesoBrutoKg`), with no fallback to the net weight. Rounding is the
 * package's: centimetres up, grams to the nearest, both at least 1, for a computed value too, so
 * the edit's diff against the store's copy is the same every run.
 */
export function medidasDoMembroLi(
  proprias: DocumentoCru,
  doPai: DocumentoCru | null,
  calculadas: DimensoesCalculadasLi = NAO_CALCULADAS,
): MedidasLi {
  const kit = ehKitLi(proprias);
  const deSi = fonteDe(proprias, calculadas.proprias);
  const doRaiz = kit ? () => null : fonteDe(doPai, calculadas.doPai);
  const ler = (campo: CampoErp) => deSi(campo) ?? doRaiz(campo);
  const centimetros = (campo: CampoErp) => {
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

/**
 * The produtos to fix when a KIT member lacks a measure, in first-seen order: the ids its refusal
 * names (a component or parent not read, the kits of a cycle or of a chain too deep), else, when
 * its box cannot be derived, its direct components, the ones to measure. Empty for a member that
 * is no kit, for a computed kit with its whole box, and for a kit not computed (`null`: the member
 * itself is the one to name).
 */
export function produtosAMedirLi(
  dados: DocumentoCru,
  calculadas: DimensoesEfetivas | null,
): string[] {
  if (!ehKitLi(dados) || calculadas === null || calculadas.origem === 'proprio') return [];
  if (calculadas.origem === 'recusado') return [...new Set(calculadas.ids)];
  const { alturaCm, larguraCm, profundidadeCm } = calculadas.dimensoes;
  if ([alturaCm, larguraCm, profundidadeCm].every((v) => positivo(v) !== null)) return [];
  const componentes = Object.hasOwn(dados, 'componentesKit') ? dados.componentesKit : null;
  return componentesValidosDoKit(
    produtoParaDimensoesArmazenado({ componentesKit: componentes }).componentesKit,
  ).map(([id]) => id);
}

/** The measures a create needs that `m` lacks, in a fixed order; empty when none is missing. */
export function medidasFaltandoLi(m: MedidasLi): (keyof MedidasLi)[] {
  return CAMPOS_LI.map(([c]) => c).filter((c) => m[c] === null);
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
