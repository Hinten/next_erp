import type { ComponentesKit } from '../collection/embedded/kit';
import { estimarDimensoes, itensDeComponentesKit, type ProdutoMedidas } from './dimensoes';
import {
  KIT_PESO_BRUTO_FALLBACK_KG,
  KIT_PESO_LIQUIDO_FALLBACK_KG,
  pesoDoKit,
} from './precoCalculo';

/**
 * A kit's derived weight and box — the rollup of its `componentesKit`.
 *
 * ⚠️ THE single implementation. `KitManager` pushes it into the produto form and
 * the `recalcularDimensoesKit` task writes it from the other direction (#1152);
 * if those two ever computed it separately the value would flap every time an
 * operator opened a kit. Both call this function; neither reimplements it.
 *
 * ⚠️ Named "dimensões", never "medidas" — `tabelaDeMedidas` is the moda
 * size-chart collection and the words collide.
 */
export interface DimensoesKit {
  pesoBrutoKg: number | null;
  pesoLiquidoKg: number | null;
  alturaCm: number | null;
  larguraCm: number | null;
  profundidadeCm: number | null;
}

/** Nothing could be derived — every caller leaves the kit's stored values alone. */
export const DIMENSOES_KIT_INDEFINIDAS: DimensoesKit = {
  pesoBrutoKg: null,
  pesoLiquidoKg: null,
  alturaCm: null,
  larguraCm: null,
  profundidadeCm: null,
};

/**
 * A kit's components are packed together deliberately, so the packing allowance
 * is NOT applied here — see {@link FATOR_OCUPACAO}. The pedido estimator applies
 * it once, to the kit's stored box, when the kit becomes an order line.
 */
export const FATOR_OCUPACAO_KIT = 1;

/** One weight series out of the medidas map, in the shape `pesoDoKit` reads. */
function pesoPorProduto(
  medidasById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
  eixo: 'pesoBrutoKg' | 'pesoLiquidoKg',
): Record<string, number | null | undefined> {
  const out: Record<string, number | null | undefined> = {};
  for (const [id, medidas] of Object.entries(medidasById)) out[id] = medidas?.[eixo] ?? null;
  return out;
}

function paiPorProduto(
  medidasById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): Record<string, string | null | undefined> {
  const out: Record<string, string | null | undefined> = {};
  for (const [id, medidas] of Object.entries(medidasById)) out[id] = medidas?.paiId ?? null;
  return out;
}

/**
 * Roll a kit's components up into the five produto fields the kit stores.
 *
 * `medidasById` is keyed by component produto id and must ALSO carry the parent
 * of any component that supplies neither its own weight nor its own box — both
 * fallbacks read from this one map, so the caller batches both waves (see
 * `fetchProdutoPesoMap` in `apps/web`, `carregarDimensoes` in `apps/functions`).
 *
 * ⚠️ The two halves resolve a component DIFFERENTLY and must not be folded
 * together: `resolveComponentPeso` treats a stored `0` as a real own weight and
 * falls back to a crude 0.3/0.25 kg default, while `estimarDimensoes` requires
 * all three axes `> 0` and simply skips a component it cannot resolve.
 *
 * A `null` in the result means "not derivable" — never a value to write. Every
 * caller must skip those fields rather than persist a fabricated default (the
 * estimator's `DIMENSOES_PADRAO` 10x10x11 box would otherwise look like a
 * measurement).
 */
export function dimensoesDoKit(
  componentes: ComponentesKit | null | undefined,
  medidasById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): DimensoesKit {
  if (Object.keys(componentes ?? {}).length === 0) return DIMENSOES_KIT_INDEFINIDAS;

  const paiById = paiPorProduto(medidasById);
  const estimativa = estimarDimensoes(itensDeComponentesKit(componentes), medidasById, {
    fatorOcupacao: FATOR_OCUPACAO_KIT,
  });
  // `semDimensoes` means NO component resolved a full box, so the estimator fell
  // back to `DIMENSOES_PADRAO`. Persisting that would turn a guess into a stored
  // measurement the freight quote then trusts.
  const semCaixa = estimativa.aviso === 'semDimensoes';

  return {
    pesoBrutoKg: pesoDoKit(
      componentes,
      pesoPorProduto(medidasById, 'pesoBrutoKg'),
      paiById,
      KIT_PESO_BRUTO_FALLBACK_KG,
    ),
    pesoLiquidoKg: pesoDoKit(
      componentes,
      pesoPorProduto(medidasById, 'pesoLiquidoKg'),
      paiById,
      KIT_PESO_LIQUIDO_FALLBACK_KG,
    ),
    alturaCm: semCaixa ? null : estimativa.dimensoes.altura,
    larguraCm: semCaixa ? null : estimativa.dimensoes.largura,
    // ⚠️ The wire's `comprimento` is produto's `profundidadeCm`.
    profundidadeCm: semCaixa ? null : estimativa.dimensoes.comprimento,
  };
}

/** The produto fields {@link dimensoesDoKit} derives, in a stable order. */
export const CAMPOS_DIMENSOES_KIT = [
  'pesoBrutoKg',
  'pesoLiquidoKg',
  'alturaCm',
  'larguraCm',
  'profundidadeCm',
] as const satisfies ReadonlyArray<keyof DimensoesKit>;

export type CampoDimensoesKit = (typeof CAMPOS_DIMENSOES_KIT)[number];

/* -------------------------------------------------------------------------- */
/*            the rollup's read/diff rules (trigger + backfill share)         */
/* -------------------------------------------------------------------------- */
//
// ⚠️ Everything below used to live only in `apps/functions/src/produtos`
// (`kitRollup.ts`, `kitRollupPayload.ts`), where the `recalcularDimensoesKit`
// task uses it. The kit backfill in `tools/migrations` (#1192) must compute
// EXACTLY what that task computes — a backfill that read a raw value, picked
// the parents or diffed the patch even slightly differently would make the
// stored value flap on the next component edit — and it has no dependency edge
// to `apps/functions`. So the rules live here once and both import them.

/** A produto's five rollup-relevant values, as read off a raw Firestore doc. */
export type ValoresRollup = Record<CampoDimensoesKit, number | null>;

/**
 * Read the five rollup values off a raw produto document. Anything that is not
 * a finite number reads as `null`; a stored `0` is a real value.
 */
export function lerValoresRollup(data: Record<string, unknown> | undefined): ValoresRollup {
  const out = {} as ValoresRollup;
  for (const campo of CAMPOS_DIMENSOES_KIT) {
    const raw = data?.[campo];
    out[campo] = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  }
  return out;
}

/** A raw produto document projected to what a kit component contributes. */
export function projetarMedidas(data: Record<string, unknown> | undefined): ProdutoMedidas {
  return { ...lerValoresRollup(data), paiId: (data?.paiId as string | null | undefined) ?? null };
}

/**
 * A canonical key for a component map: sorted `id:quantidade` pairs.
 *
 * It collapses thousands of kits into a handful of {@link dimensoesDoKit} calls
 * — ADR 0014's decisive number is that ~2 000 kits share the SAME components —
 * and it answers "did this write change the kit's COMPOSITION", which a
 * reference comparison cannot (freshly parsed objects always compare unequal).
 */
export function chaveComposicao(componentes: ComponentesKit | null | undefined): string {
  return Object.entries(componentes ?? {})
    .map(([id, kit]) => `${id}:${kit.quantidade}`)
    .sort()
    .join('|');
}

/**
 * Only the fields that actually differ. Two consequences, both required: a
 * redelivery or a re-run writes NOTHING, and a `null` (not derivable) is never
 * written over a stored value — which is also what keeps the estimator's
 * `DIMENSOES_PADRAO` out of storage.
 */
export function patchDimensoes(
  atual: ValoresRollup,
  derivado: DimensoesKit,
): Partial<Record<CampoDimensoesKit, number>> {
  const patch: Partial<Record<CampoDimensoesKit, number>> = {};
  for (const campo of CAMPOS_DIMENSOES_KIT) {
    const valor = derivado[campo];
    if (valor === null) continue;
    if (atual[campo] === valor) continue;
    patch[campo] = valor;
  }
  return patch;
}

/**
 * Is every component of this kit present in the medidas map?
 *
 * ⚠️ The backstop for the one mistake that produces a WRONG stored number rather
 * than a missing one. {@link dimensoesDoKit} does not distinguish "this
 * component has no weight" from "this component was never loaded" — both take
 * the crude 0.3/0.25 kg fallback and contribute nothing to the box — so
 * computing against a map that does not cover the component set fabricates a
 * plausible value. An id mapped to `null` IS covered: "read succeeded, the
 * produto does not exist", which the fallback handles as legacy did. The
 * failure is the id being absent from the map entirely.
 */
export function componentesCobertos(
  componentes: ComponentesKit,
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): boolean {
  return Object.keys(componentes).every((id) => id in medidas);
}

/**
 * Does this produto lean on its PARENT for the rollup — it lacks its own
 * weight (either series) or its own full box? Both {@link dimensoesDoKit}
 * fallbacks then read the parent from the same medidas map.
 *
 * ⚠️ The box half is not symmetry — a variation very commonly has a weight but
 * no dimensions, and gating on the weight alone would leave the estimator with
 * no parent to fall back to, silently costing the kit its real box.
 */
export function precisaDoPaiNoRollup(m: ProdutoMedidas): boolean {
  const semPesoProprio = m.pesoBrutoKg === null || m.pesoLiquidoKg === null;
  const semCaixaPropria = !(
    (m.alturaCm ?? 0) > 0 &&
    (m.larguraCm ?? 0) > 0 &&
    (m.profundidadeCm ?? 0) > 0
  );
  return semPesoProprio || semCaixaPropria;
}

/**
 * The second read wave: the parent of every loaded component that
 * {@link precisaDoPaiNoRollup}. Ids not in `medidas` (not loaded) and produtos
 * that do not exist (`null`) contribute nothing. Distinct, first-seen order.
 */
export function idsPaisParaResolver(
  ids: readonly string[],
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): string[] {
  const pais = new Set<string>();
  for (const id of ids) {
    const m = medidas[id];
    if (m?.paiId && precisaDoPaiNoRollup(m)) pais.add(m.paiId);
  }
  return [...pais];
}
