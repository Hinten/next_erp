import type { ComponentesKit, Kit } from '../collection/embedded/kit';
import { estimarDimensoes, itensDeComponentesKit, type ProdutoMedidas } from './dimensoes';
import { componentesKitEntries } from './kitEstoque';
import {
  KIT_PESO_BRUTO_FALLBACK_KG,
  KIT_PESO_LIQUIDO_FALLBACK_KG,
  pesoDoKit,
} from './precoCalculo';
import {
  CAMPOS_MEDIDAS_PRODUTO,
  medidasDoProdutoArmazenado,
  precisaDoPaiNoPedido,
} from './volumePadrao';

/**
 * A kit's derived weight and box — computed from its `componentesKit`.
 *
 * ⚠️ Computed ON DEMAND, at the moment the value is used: every marketplace send
 * and the pedido freight quote call {@link dimensoesEfetivas} (#2358). Nothing
 * reads a kit's STORED `pesoBrutoKg`/`pesoLiquidoKg`/`alturaCm`/`larguraCm`/
 * `profundidadeCm` any more, and nothing writes them: those fields on a kit are
 * a frozen legacy copy left by the stored rollup #2358 deleted, and nothing may
 * trust them. The one exception is a kit with NO components, which keeps its
 * own stored values (see {@link dimensoesEfetivas}).
 *
 * ⚠️ THE single implementation. Every surface — the Admin loader in
 * `@delfrance/data/admin/produtos`, the browser loader in `apps/web`, the MCP —
 * feeds its own reads into these pure functions; none reimplements them.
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
 * it once, to the kit's COMPUTED box, when the kit becomes an order line.
 */
export const FATOR_OCUPACAO_KIT = 1;

/**
 * A fresh id-keyed record with NO prototype. ⚠️ Every map in this file is keyed
 * by a produto id, and an id is free text a Firestore auto-id merely happens
 * never to collide with: on a plain `{}`, `'constructor' in m` is `true` and
 * `m.toString` is `Object.prototype.toString`, so a component named that way
 * would read as "already loaded" and contribute a FUNCTION as its measures.
 */
function porId<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

/**
 * Does `mapa` hold `id` as its OWN entry? The only membership test this file
 * uses — never `id in mapa`, which also answers `true` for `Object.prototype`'s
 * members when the caller handed in a plain object (see {@link porId}).
 */
function temId(mapa: Readonly<Record<string, unknown>>, id: string): boolean {
  return Object.hasOwn(mapa, id);
}

/** `mapa[id]`, but `undefined` for anything that is not an own entry — see {@link temId}. */
function lerId<T>(mapa: Readonly<Record<string, T>>, id: string): T | undefined {
  return temId(mapa, id) ? mapa[id] : undefined;
}

/** One weight series out of the medidas map, in the shape `pesoDoKit` reads. */
function pesoPorProduto(
  medidasById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
  eixo: 'pesoBrutoKg' | 'pesoLiquidoKg',
): Record<string, number | null | undefined> {
  const out = porId<number | null | undefined>();
  for (const [id, medidas] of Object.entries(medidasById)) out[id] = medidas?.[eixo] ?? null;
  return out;
}

function paiPorProduto(
  medidasById: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): Record<string, string | null | undefined> {
  const out = porId<string | null | undefined>();
  for (const [id, medidas] of Object.entries(medidasById)) out[id] = medidas?.paiId ?? null;
  return out;
}

/**
 * Roll a kit's components up into the five produto fields, computed on demand
 * at send/quote time. Callers go through {@link dimensoesEfetivas}, which adds
 * the coverage, nesting and malformed-entry guards this arithmetic lacks; this
 * stays the arithmetic core, unchanged since the deleted stored rollup used it.
 *
 * `medidasById` is keyed by component produto id and must ALSO carry the parent
 * of any component that supplies neither its own weight nor its own box — both
 * fallbacks read from this one map, so the caller batches both waves (see
 * `CarregadorDimensoes` in `@delfrance/data/admin/produtos` and
 * `fetchMedidasParaDimensoes` in `apps/web/lib/produtos/medidas.ts`).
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
/*          component reads + coverage rules every loader shares              */
/* -------------------------------------------------------------------------- */
//
// ⚠️ These began as the stored rollup's read rules (#1192); #2358 deleted that
// rollup, and what survives is what the on-demand reader and its loaders still
// need: projecting a raw component document, keying a recipe, and refusing to
// compute against a map that does not cover the components or their parents.

/**
 * A raw produto document projected to what a kit component contributes.
 * Anything that is not a finite number reads as `null`; a stored `0` is a real
 * value.
 */
export function projetarMedidas(data: Record<string, unknown> | undefined): ProdutoMedidas {
  const out: ProdutoMedidas = {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: (data?.paiId as string | null | undefined) ?? null,
  };
  for (const campo of CAMPOS_DIMENSOES_KIT) {
    const raw = data?.[campo];
    out[campo] = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  }
  return out;
}

/**
 * A canonical key for a component map: sorted `id:quantidade` pairs.
 *
 * It lets a loader compute each distinct recipe once — ADR 0014's decisive
 * number is that ~2 000 kits share the SAME components — and it answers "did
 * this edit change the kit's COMPOSITION", which a reference comparison cannot
 * (freshly parsed objects always compare unequal).
 */
export function chaveComposicao(componentes: ComponentesKit | null | undefined): string {
  return Object.entries(componentes ?? {})
    .map(([id, kit]) => `${id}:${kit.quantidade}`)
    .sort()
    .join('|');
}

/**
 * Is every component of this kit present in the medidas map?
 *
 * ⚠️ The backstop for the one mistake that produces a WRONG number rather than
 * a missing one. {@link dimensoesDoKit} does not distinguish "this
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
  return Object.keys(componentes).every((id) => temId(medidas, id));
}

/**
 * Does this kit component lean on its PARENT — it lacks its own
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
    const m = lerId(medidas, id);
    if (m?.paiId && precisaDoPaiNoRollup(m)) pais.add(m.paiId);
  }
  return [...pais];
}

/**
 * Are the PARENTS this kit's components fall back to present in the medidas map?
 * The sibling of {@link componentesCobertos}, for the second read wave.
 *
 * ⚠️ Same failure class: a component that {@link precisaDoPaiNoRollup} with an
 * unloaded parent takes the crude 0.3/0.25 kg weight and no box, i.e. a
 * plausible WRONG number. A component that is absent or `null` asks for no
 * parent (`componentesCobertos` answers for it); a parent mapped to `null` IS
 * covered — read, does not exist.
 */
export function paisCobertos(
  componentes: ComponentesKit,
  medidas: Readonly<Record<string, ProdutoMedidas | null | undefined>>,
): boolean {
  return Object.keys(componentes).every((id) => {
    const m = lerId(medidas, id);
    if (!m?.paiId || !precisaDoPaiNoRollup(m)) return true;
    return temId(medidas, m.paiId);
  });
}

/* -------------------------------------------------------------------------- */
/*                  on-demand reader — what every send path calls             */
/* -------------------------------------------------------------------------- */
//
// #2358: a kit's weight and box are computed from its components at the moment
// they are used — every marketplace send and the pedido freight quote — and
// never read from the kit. Everything below is pure; the reads live in the two
// loaders (`CarregadorDimensoes` in `@delfrance/data/admin/produtos`,
// `fetchMedidasParaDimensoes` in `apps/web/lib/produtos/medidas.ts`), which loop
// on {@link idsFaltandoParaDimensoes} so they load exactly what this reader asks
// for and cannot drift from it.

/**
 * Cascade bound for the kit-of-kit case: how many kit levels may sit BELOW the
 * root kit (the root is depth 0, a sub-kit 1, …) — the same count the deleted
 * stored rollup's cascade used (`depth` 0 → 3). A kit at depth 4 is refused
 * (`profundidade`). #239 forbids a kit from being a component and the
 * human UI enforces it, so a healthy catalogue never comes near this; it exists
 * for the migrated corpus and the picker-less agent/MCP save path (#347), where
 * a nested kit — or an outright cycle — can still exist.
 */
export const PROFUNDIDADE_MAX_KIT = 3;

/**
 * What the reader needs of a produto: its own five values + `paiId` (a
 * {@link ProdutoMedidas}), and whether — and from what — it is a kit.
 */
export interface ProdutoParaDimensoes extends ProdutoMedidas {
  ehKit: boolean;
  componentesKit: ComponentesKit | null;
}

/** The produto fields {@link produtoParaDimensoesArmazenado} reads — a server read's field mask. */
export const CAMPOS_PRODUTO_PARA_DIMENSOES = [
  ...CAMPOS_MEDIDAS_PRODUTO,
  'ehKit',
  'componentesKit',
] as const satisfies readonly (keyof ProdutoParaDimensoes)[];

/**
 * A produto's {@link ProdutoParaDimensoes} as STORED — raw (or field-masked)
 * document data, or an already-converted produto. Tolerant like
 * {@link medidasDoProdutoArmazenado}: a non-finite number reads `null`, `ehKit`
 * is `true` only when it IS `true`, and a `componentesKit` that is not a plain
 * object reads `null` (its junk ENTRIES are filtered later, by
 * {@link componentesValidosDoKit}).
 */
export function produtoParaDimensoesArmazenado(data: unknown): ProdutoParaDimensoes {
  const d =
    data !== null && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  const componentes = d.componentesKit;
  return {
    ...medidasDoProdutoArmazenado(d),
    ehKit: d.ehKit === true,
    componentesKit:
      componentes !== null && typeof componentes === 'object' && !Array.isArray(componentes)
        ? (componentes as ComponentesKit)
        : null,
  };
}

/**
 * The entries of a `componentesKit` the arithmetic may use: well-formed
 * ({@link componentesKitEntries}) AND a finite `quantidade > 0`. A legacy entry
 * with a non-numeric `quantidade` would otherwise turn the whole weight into
 * `NaN` on a publish payload.
 */
export function componentesValidosDoKit(
  componentes: ComponentesKit | null | undefined,
): Array<[string, Kit]> {
  return componentesKitEntries(componentes).filter(
    ([, kit]) =>
      typeof kit.quantidade === 'number' && Number.isFinite(kit.quantidade) && kit.quantidade > 0,
  );
}

/**
 * THE kit predicate for weight and box: the produto carries at least one valid
 * component ({@link componentesValidosDoKit}) AND is either flagged `ehKit` or a
 * variation (`paiId` set).
 *
 * ⚠️ The `paiId` arm is load-bearing: a kit-variation child carries its own
 * recipe but an unreliable `ehKit` (`buildChildrenComponentesKitOps` writes
 * `componentesKit` and never `ehKit`). A non-kit parent always saves
 * `componentesKit: null`, so a stale recipe on a non-kit root cannot trip it.
 *
 * A kit WITHOUT components (`ehKit` set, empty recipe — e.g. a produto imported
 * from ML's IS_KIT) is NOT a kit here: it is a normal produto whose stored
 * values are used (#2358 owner decision 4).
 */
export function temComposicaoDeKit(
  p: Pick<ProdutoParaDimensoes, 'ehKit' | 'componentesKit' | 'paiId'> | null | undefined,
): boolean {
  if (!p) return false;
  if (p.ehKit !== true && p.paiId == null) return false;
  return componentesValidosDoKit(p.componentesKit).length > 0;
}

/** Why {@link dimensoesEfetivas} refused to produce a number. */
export type MotivoRecusaDimensoes =
  /** A component, a parent it falls back to, or a sub-kit is absent from the map (or the root is absent/`null`). `ids` = what to load. */
  | 'naoCarregado'
  /** A kit contains itself, directly or through sub-kits. `ids` = the chain, the repeated id last. */
  | 'ciclo'
  /** Kits nested beyond {@link PROFUNDIDADE_MAX_KIT}. `ids` = the chain, the offending kit last. */
  | 'profundidade'
  /** Only with `exigirCaixa`: no component (nor its parent) has all 3 axes `> 0`. `ids` = the kit's direct components, to measure. */
  | 'semCaixa';

/** A computed kit always has a weight — every unresolved component takes the 0.3/0.25 kg fallback. */
export type DimensoesKitCalculadas = Omit<DimensoesKit, 'pesoBrutoKg' | 'pesoLiquidoKg'> & {
  pesoBrutoKg: number;
  pesoLiquidoKg: number;
};

export interface RecusaDimensoes {
  origem: 'recusado';
  motivo: MotivoRecusaDimensoes;
  ids: string[];
}

/**
 * A produto's effective weight and box.
 *
 * - `proprio` — a non-kit, or a kit with no components: its OWN five stored
 *   values, with **no** parent fallback, so each consumer keeps its existing
 *   parent rule (ML `dimensoesDoPacote`: none; pedido `pesoPedido`/`medidasDo`:
 *   the parent).
 * - `kit` — computed from the components ({@link dimensoesDoKit}), sub-kits
 *   computed recursively first. The box may be `null` (no component resolves
 *   one) unless `exigirCaixa` turned that into a `semCaixa` refusal.
 * - `recusado` — see {@link MotivoRecusaDimensoes}. Never a fabricated number.
 */
export type DimensoesEfetivas =
  | { origem: 'proprio'; dimensoes: DimensoesKit }
  | { origem: 'kit'; dimensoes: DimensoesKitCalculadas }
  | RecusaDimensoes;

export interface DimensoesEfetivasOptions {
  /**
   * The caller cannot use a kit without a box (a marketplace publish): a kit
   * whose box is not derivable is refused `semCaixa`, naming its components.
   * Off by default — the pedido freight quote falls back to the estimator's
   * standard package and warns instead. Never affects a `proprio` result.
   */
  exigirCaixa?: boolean;
}

export type MapaParaDimensoes = Readonly<Record<string, ProdutoParaDimensoes | null | undefined>>;

function proprias(p: ProdutoMedidas): DimensoesKit {
  return {
    pesoBrutoKg: p.pesoBrutoKg,
    pesoLiquidoKg: p.pesoLiquidoKg,
    alturaCm: p.alturaCm,
    larguraCm: p.larguraCm,
    profundidadeCm: p.profundidadeCm,
  };
}

function soMedidas(p: ProdutoMedidas): ProdutoMedidas {
  return { ...proprias(p), paiId: p.paiId };
}

/**
 * A computed kit as an entry of a medidas map. ⚠️ `paiId: null` on purpose: a
 * kit-variation child's parent is a kit whose stored values nobody maintains,
 * and `pesoPedido` (both weights 0 → parent) or `medidasDo` (box `null` →
 * parent) would otherwise fall back to exactly that stale copy.
 */
function comoMedidas(d: DimensoesKit): ProdutoMedidas {
  return { ...d, paiId: null };
}

function calcular(
  id: string,
  mapa: MapaParaDimensoes,
  pilha: readonly string[],
): DimensoesEfetivas {
  const p = lerId(mapa, id);
  if (p == null) return { origem: 'recusado', motivo: 'naoCarregado', ids: [id] };
  if (!temComposicaoDeKit(p)) return { origem: 'proprio', dimensoes: proprias(p) };
  if (pilha.includes(id)) return { origem: 'recusado', motivo: 'ciclo', ids: [...pilha, id] };
  // `pilha` = the kits above this one, so its length IS this kit's depth.
  if (pilha.length > PROFUNDIDADE_MAX_KIT) {
    return { origem: 'recusado', motivo: 'profundidade', ids: [...pilha, id] };
  }

  const abaixo = [...pilha, id];
  const entradas = componentesValidosDoKit(p.componentesKit);
  const faltando = new Set<string>();
  // Only what `dimensoesDoKit` looks up: the components and the parents they
  // fall back to. Any sub-kit in either role enters as its COMPUTED value.
  // Prototype-less: `dimensoesDoKit` looks every component up in it by id.
  const local = porId<ProdutoMedidas | null>();

  /** Put `alvo` into `local`; a refusal other than `naoCarregado` aborts. */
  const incluir = (alvo: string): RecusaDimensoes | null => {
    if (temId(local, alvo)) return null;
    if (!temId(mapa, alvo)) {
      faltando.add(alvo);
      return null;
    }
    const m = mapa[alvo];
    if (m == null) {
      local[alvo] = null; // read, does not exist — the fallback handles it, as legacy did
      return null;
    }
    if (!temComposicaoDeKit(m)) {
      local[alvo] = soMedidas(m);
      return null;
    }
    const sub = calcular(alvo, mapa, abaixo);
    if (sub.origem === 'recusado') {
      if (sub.motivo !== 'naoCarregado') return sub;
      for (const falta of sub.ids) faltando.add(falta);
      return null;
    }
    local[alvo] = comoMedidas(sub.dimensoes);
    return null;
  };

  for (const [componenteId] of entradas) {
    const recusa = incluir(componenteId);
    if (recusa) return recusa;
    const c = lerId(local, componenteId);
    if (c?.paiId && precisaDoPaiNoRollup(c)) {
      const recusaPai = incluir(c.paiId);
      if (recusaPai) return recusaPai;
    }
  }
  if (faltando.size > 0) return { origem: 'recusado', motivo: 'naoCarregado', ids: [...faltando] };

  const componentes = porId<Kit>();
  for (const [componenteId, k] of entradas) componentes[componenteId] = k;
  const d = dimensoesDoKit(componentes, local);
  // Non-empty `entradas` ⇒ `pesoDoKit` returns a number (per-component fallback).
  return {
    origem: 'kit',
    dimensoes: { ...d, pesoBrutoKg: d.pesoBrutoKg ?? 0, pesoLiquidoKg: d.pesoLiquidoKg ?? 0 },
  };
}

/**
 * The effective weight and box of produto `id` — see {@link DimensoesEfetivas}.
 *
 * `mapa` holds every produto the computation reaches: the root, its components,
 * the parents those fall back to ({@link precisaDoPaiNoRollup}), and the same for
 * every sub-kit down to {@link PROFUNDIDADE_MAX_KIT}. An id mapped to `null` is
 * "read, does not exist" (a component then takes the 0.3/0.25 kg fallback, as
 * legacy did); an id ABSENT from the map is refused `naoCarregado` — the reader
 * never guesses for something it was not given.
 */
export function dimensoesEfetivas(
  id: string,
  mapa: MapaParaDimensoes,
  opts: DimensoesEfetivasOptions = {},
): DimensoesEfetivas {
  const r = calcular(id, mapa, []);
  if (
    opts.exigirCaixa === true &&
    r.origem === 'kit' &&
    (r.dimensoes.alturaCm === null ||
      r.dimensoes.larguraCm === null ||
      r.dimensoes.profundidadeCm === null)
  ) {
    const p = lerId(mapa, id);
    return {
      origem: 'recusado',
      motivo: 'semCaixa',
      ids: componentesValidosDoKit(p?.componentesKit).map(([c]) => c),
    };
  }
  return r;
}

/**
 * The ids a loader still has to read so that {@link dimensoesEfetivas} can answer
 * for every one of `raizIds` — empty when the map is complete. Loaders loop on
 * it (read these, ask again) instead of hard-coding waves, so they load exactly
 * what the reader looks up. Each round only names ids absent from `mapa`, so the
 * loop ends; nesting bounds it to a handful of rounds.
 *
 * Besides what the reader itself needs, a NON-kit root's parent is asked for
 * under the PEDIDO rule only ({@link precisaDoPaiNoPedido}: both weights
 * null-or-zero, or the box incomplete) — the two consumers that read a non-kit
 * root's parent are the pedido freight estimate (`pesoPedido`/`estimarDimensoes`
 * over {@link medidasEfetivasParaMapa}) and {@link faltasDoPacote}, which counts
 * on this very rule. The reader itself never does: a
 * non-kit is `proprio`, with no parent fallback. ⚠️ The kit-COMPONENT rule
 * ({@link precisaDoPaiNoRollup}: EITHER weight `null`) still governs a
 * component's parent, inside the reader — the two are deliberately not folded,
 * and applying the component rule to a root too would cost every non-kit
 * variation that lacks only its net weight a parent wave nobody reads. A root's
 * parent that is a kit is computed too, so {@link medidasEfetivasParaMapa} never
 * hands out its stale stored copy.
 */
export function idsFaltandoParaDimensoes(
  raizIds: readonly string[],
  mapa: MapaParaDimensoes,
): string[] {
  const faltando = new Set<string>();
  const avaliar = new Set<string>();
  for (const id of raizIds) {
    if (!temId(mapa, id)) {
      faltando.add(id);
      continue;
    }
    const p = mapa[id];
    if (p == null) continue;
    avaliar.add(id);
    if (temComposicaoDeKit(p) || !p.paiId || !precisaDoPaiNoPedido(p)) continue;
    if (temId(mapa, p.paiId)) avaliar.add(p.paiId);
    else faltando.add(p.paiId);
  }
  for (const id of avaliar) {
    if (!temComposicaoDeKit(lerId(mapa, id))) continue;
    const r = dimensoesEfetivas(id, mapa);
    if (r.origem === 'recusado' && r.motivo === 'naoCarregado') {
      for (const falta of r.ids) faltando.add(falta);
    }
  }
  return [...faltando];
}

/** {@link medidasEfetivasParaMapa}'s result. */
export interface MedidasEfetivas {
  /**
   * The same keys as the input. Non-kits: their stored values, `paiId` kept.
   * Kits: their COMPUTED values with `paiId: null`; a refused kit reads all
   * `null` (weight AND box), never its stored copy.
   */
  medidas: Record<string, ProdutoMedidas | null>;
  /** Every kit that could not be computed, by id. */
  recusas: Record<string, RecusaDimensoes>;
}

/**
 * A medidas map with every kit replaced by its computed values — what the pedido
 * freight estimators (`pesoPedido`, `estimarDimensoes`) take, so a kit order line
 * weighs and boxes as its components do while the 0.7 packing allowance is still
 * applied once, at pedido level, to the kit's box as one item.
 *
 * ⚠️ `paiId: null` on every computed entry — see {@link comoMedidas}. A kit with
 * no derivable box keeps a `null` box (the estimator's standard package and its
 * `semDimensoes` warning take over); it is never a `semCaixa` refusal here.
 */
export function medidasEfetivasParaMapa(mapa: MapaParaDimensoes): MedidasEfetivas {
  const medidas = porId<ProdutoMedidas | null>();
  const recusas = porId<RecusaDimensoes>();
  for (const [id, p] of Object.entries(mapa)) {
    if (p == null) {
      medidas[id] = null;
      continue;
    }
    if (!temComposicaoDeKit(p)) {
      medidas[id] = soMedidas(p);
      continue;
    }
    const r = dimensoesEfetivas(id, mapa);
    if (r.origem === 'recusado') {
      recusas[id] = r;
      medidas[id] = comoMedidas(DIMENSOES_KIT_INDEFINIDAS);
    } else {
      medidas[id] = comoMedidas(r.dimensoes);
    }
  }
  return { medidas, recusas };
}

/** What {@link faltasDoPacote} found. */
export interface FaltasDoPacote {
  /** The produtos with no weight: the listing's own, or the components of a kit. */
  readonly semPeso: readonly string[];
  /** The produtos to measure. For a kit, every component: one box among them is enough. */
  readonly semMedidas: readonly string[];
  /** A kit that cannot be computed at all, and why. Then the other two are empty. */
  readonly semCalculo: {
    /** The produto itself, or the kit it is a variation of. */
    readonly kitId: string;
    readonly motivo:
      | Extract<MotivoRecusaDimensoes, 'ciclo' | 'profundidade'>
      /** A component was read, and is not there. */
      | 'inexistente';
  } | null;
}

/**
 * Which produtos to fix before `id` has a REAL weight and box, for a channel that takes no default:
 * {@link dimensoesEfetivas} gives a component with no weight 0.3 kg and says nothing. A stored `0` is
 * no weight here, though a kit sums it as one.
 *
 * - A kit: the components at the bottom, through its sub-kits. Each has its own GROSS weight or its
 *   parent's, as the sum reads them. It lacks a box only when no component has one.
 * - Any other produto: a weight above zero, gross or net, its own or else its parent's, and a whole
 *   box, its own or else its parent's. It loads what {@link idsFaltandoParaDimensoes} asks for.
 *
 * Whoever sends the package must read the weight by these same rules. A parent that is a kit gives its
 * sum, and nobody can type a weight into it: what it lacks is what its components lack.
 *
 * `null`: not known yet. Something is not in `mapa`, or the produto does not exist.
 */
export function faltasDoPacote(id: string, mapa: MapaParaDimensoes): FaltasDoPacote | null {
  const p = lerId(mapa, id);
  if (p == null || idsFaltandoParaDimensoes([id], mapa).length > 0) return null;
  const temPeso = (kg: number | null | undefined): boolean => (kg ?? 0) > 0;
  const temCaixa = (d: DimensoesKit | null): boolean => d !== null && volumeDa(d) !== null;
  /** The parent whose stored values count: not a kit's, which nobody maintains. */
  const paiComum = (paiId: string | null | undefined): ProdutoParaDimensoes | null => {
    const pai = paiId ? lerId(mapa, paiId) : null;
    return pai && !temComposicaoDeKit(pai) ? pai : null;
  };
  /** What the kit it is a variation of lacks. */
  const faltasDoKit = (paiId: string | null | undefined): FaltasDoPacote | null =>
    paiId && temComposicaoDeKit(lerId(mapa, paiId)) ? faltasDoPacote(paiId, mapa) : null;
  /** With no value of its own, nor of an ordinary parent: itself, or what the kit it varies lacks. */
  const culpados = (
    falta: 'semPeso' | 'semMedidas',
    filhoId: string,
    paiId: string | null | undefined,
  ): readonly string[] => {
    const doPai = faltasDoKit(paiId);
    return doPai && doPai.semCalculo === null ? doPai[falta] : [filhoId];
  };

  if (!temComposicaoDeKit(p)) {
    const fontes = [p, paiComum(p.paiId)];
    const pesado = fontes.some((d) => temPeso(d?.pesoBrutoKg) || temPeso(d?.pesoLiquidoKg));
    const medido = fontes.some(temCaixa);
    const doKit = pesado && medido ? null : faltasDoKit(p.paiId);
    if (doKit?.semCalculo) return doKit;
    return {
      semPeso: pesado ? [] : (doKit?.semPeso ?? [id]),
      semMedidas: medido ? [] : (doKit?.semMedidas ?? [id]),
      semCalculo: null,
    };
  }

  type Motivo = NonNullable<FaltasDoPacote['semCalculo']>['motivo'];
  const semCalculo = (motivo: Motivo): FaltasDoPacote => ({
    ...{ semPeso: [], semMedidas: [], semCalculo: { kitId: id, motivo } },
  });
  const r = dimensoesEfetivas(id, mapa);
  if (r.origem === 'recusado') {
    return r.motivo === 'ciclo' || r.motivo === 'profundidade' ? semCalculo(r.motivo) : null;
  }
  const componentes = new Map<string, ProdutoParaDimensoes>();
  /** Takes the components at the bottom. `false` = one of them does not exist. */
  const descer = (kit: ProdutoParaDimensoes): boolean =>
    componentesValidosDoKit(kit.componentesKit).every(([componenteId]) => {
      const c = lerId(mapa, componenteId);
      if (!c) return false;
      if (temComposicaoDeKit(c)) return descer(c);
      componentes.set(componenteId, c);
      return true;
    });
  if (!descer(p)) return semCalculo('inexistente');
  // The parent is asked only where the sum asks it, so what stops a loop there stops one here.
  const semPeso = [...componentes].flatMap(([componenteId, { paiId, pesoBrutoKg }]) => {
    if (pesoBrutoKg !== null) return temPeso(pesoBrutoKg) ? [] : [componenteId];
    return temPeso(paiComum(paiId)?.pesoBrutoKg) ? [] : culpados('semPeso', componenteId, paiId);
  });
  const semMedidas = [...componentes].flatMap(([componenteId, c]) =>
    culpados('semMedidas', componenteId, temCaixa(c) ? null : c.paiId),
  );
  // Each can have a weight, and the sum still rounds to nothing.
  const pesado = semPeso.length > 0 || temPeso(r.dimensoes.pesoBrutoKg);
  return {
    semPeso: pesado ? [...new Set(semPeso)] : [...componentes.keys()],
    semMedidas: temCaixa(r.dimensoes) ? [] : [...new Set(semMedidas)],
    semCalculo: null,
  };
}

function volumeDa(d: DimensoesKit): number | null {
  const { alturaCm: a, larguraCm: l, profundidadeCm: p } = d;
  if (a == null || l == null || p == null || a <= 0 || l <= 0 || p <= 0) return null;
  return a * l * p;
}

type CampoCaixa = 'alturaCm' | 'larguraCm' | 'profundidadeCm';
const CAMPOS_CAIXA: readonly CampoCaixa[] = ['alturaCm', 'larguraCm', 'profundidadeCm'];

/** The three sides, longest first. */
function ladosOrdenados(d: DimensoesKit): number[] {
  return CAMPOS_CAIXA.map((c) => d[c] ?? 0).sort((x, y) => y - x);
}

/**
 * The per-rank envelope of every COMPLETE box (see {@link maisPesadoDaFamilia}),
 * oriented as the largest-volume box; `null` when no box is complete.
 */
function envelopeDasCaixas(caixas: readonly DimensoesKit[]): Pick<DimensoesKit, CampoCaixa> | null {
  let base: DimensoesKit | null = null;
  let maiorVolume = 0;
  const maximos = [0, 0, 0];
  for (const d of caixas) {
    const v = volumeDa(d);
    if (v === null) continue;
    if (v > maiorVolume) {
      maiorVolume = v;
      base = d;
    }
    ladosOrdenados(d).forEach((lado, i) => {
      if (lado > maximos[i]!) maximos[i] = lado;
    });
  }
  if (base === null) return null;
  const b = base;
  // The base's fields, longest first; a stable sort keeps a tie in field order.
  const porRank = [...CAMPOS_CAIXA].sort((x, y) => (b[y] ?? 0) - (b[x] ?? 0));
  const out: Pick<DimensoesKit, CampoCaixa> = {
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
  };
  porRank.forEach((campo, i) => {
    out[campo] = maximos[i]!;
  });
  return out;
}

function maior(valores: readonly (number | null)[]): number | null {
  let out: number | null = null;
  for (const v of valores) if (v !== null && (out === null || v > out)) out = v;
  return out;
}

/**
 * ONE weight and box for a whole family, where a channel takes only one value
 * per item (Shopee item level, ML legacy `variations[]`) — #2358 owner decision
 * 5: the heaviest/largest member. Each weight series is its maximum over the
 * members. The box is the per-SIDE envelope of every complete member box: each
 * box's sides are ranked (longest, middle, shortest) and the family box takes
 * the maximum of each rank, so no member's side exceeds the declared one — a
 * 60×10×10 member against a 30×30×15 one declares 60×30×15, never the
 * larger-volume 30×30×15 that would under-declare the 60 cm side. The
 * orientation (which rank lands on `alturaCm`/`larguraCm`/`profundidadeCm`) is
 * the largest-volume member's, so a family of one is returned unchanged.
 *
 * Any refused member refuses the family (the first refusal, with the ids of
 * every refusal of the same motivo merged) — a family number that silently
 * skipped a member could be too small for it. `origem` is `kit` when any
 * member was computed from components. `null` for no members.
 */
export function maisPesadoDaFamilia(
  membros: readonly DimensoesEfetivas[],
): DimensoesEfetivas | null {
  if (membros.length === 0) return null;
  const recusas = membros.filter((m): m is RecusaDimensoes => m.origem === 'recusado');
  if (recusas.length > 0) {
    const primeira = recusas[0]!;
    const ids = new Set<string>();
    for (const r of recusas) if (r.motivo === primeira.motivo) for (const id of r.ids) ids.add(id);
    return { origem: 'recusado', motivo: primeira.motivo, ids: [...ids] };
  }
  const calculados = membros as readonly Exclude<DimensoesEfetivas, RecusaDimensoes>[];
  const caixa = envelopeDasCaixas(calculados.map((m) => m.dimensoes));
  const dimensoes: DimensoesKit = {
    pesoBrutoKg: maior(calculados.map((m) => m.dimensoes.pesoBrutoKg)),
    pesoLiquidoKg: maior(calculados.map((m) => m.dimensoes.pesoLiquidoKg)),
    alturaCm: caixa?.alturaCm ?? null,
    larguraCm: caixa?.larguraCm ?? null,
    profundidadeCm: caixa?.profundidadeCm ?? null,
  };
  if (calculados.some((m) => m.origem === 'kit')) {
    if (dimensoes.pesoBrutoKg !== null && dimensoes.pesoLiquidoKg !== null) {
      return {
        origem: 'kit',
        dimensoes: {
          ...dimensoes,
          pesoBrutoKg: dimensoes.pesoBrutoKg,
          pesoLiquidoKg: dimensoes.pesoLiquidoKg,
        },
      };
    }
  }
  return { origem: 'proprio', dimensoes };
}
