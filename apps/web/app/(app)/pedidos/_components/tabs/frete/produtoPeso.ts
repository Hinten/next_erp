'use client';

import type { QueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  idsDosProdutosParaMedidas,
  medidasEfetivasParaMapa,
  temComposicaoDeKit,
  type ProdutoMedidas,
  type RecusaDimensoes,
} from '@delfrance/schemas';
import {
  fetchMedidasParaDimensoes,
  loadMedidasParaDimensoes,
  type MapaMedidasParaDimensoes,
} from '@/lib/produtos/medidas';

export type ProdutoPesoMap = Record<string, ProdutoMedidas | null>;

/**
 * What the pedido freight estimators need, read once per pedido.
 *
 * A kit order line weighs and boxes as its COMPONENTS do (#2358): the kit's
 * stored `pesoBrutoKg`/`pesoLiquidoKg`/`alturaCm`/`larguraCm`/`profundidadeCm`
 * are a legacy copy nothing may read, so `medidas` carries the kit's value
 * COMPUTED by `dimensoesDoKit` (through `medidasEfetivasParaMapa`). The kit line
 * is deliberately NOT expanded into its components: the 0.7 packing allowance
 * stays applied once, at pedido level, to the kit's computed box — exactly the
 * quote the stored rollup produced.
 */
export interface MedidasDoPedido {
  /**
   * The map `pesoPedido` and `estimarDimensoes` take, keyed by normalized id.
   * Non-kits: their stored values, `paiId` kept (the pedido parent rule still
   * applies). Kits: computed, with `paiId: null` — a kit-variation's parent is
   * a kit whose stored copy nobody maintains, and the parent fallback must
   * never reach it. A refused kit reads all `null`; check `recusas` first.
   */
  medidas: ProdutoPesoMap;
  /**
   * Pedido lines whose weight cannot be computed, by the line's produto id: a
   * kit refused by the reader (`ciclo`, `profundidade`, `naoCarregado`), or a
   * variation that would fall back to such a kit parent. A Volume built over
   * these would carry a fabricated number, so callers must not build one
   * silently.
   */
  recusas: Record<string, RecusaDimensoes>;
  /**
   * Kit lines whose box is not derivable — no component (nor its parent) has
   * all three axes `> 0`. Owner decision 1 (#2358): the kit contributes no box,
   * the estimator falls back to its standard package when nothing else has
   * one, and the operator is told WHICH kit to measure. Never the kit's stored
   * box.
   */
  kitsSemCaixa: string[];
}

/**
 * Thrown by {@link fetchProdutoPesoMap} when a pedido line's weight cannot be
 * computed (see {@link MedidasDoPedido.recusas}) — never a 1 kg-per-unit guess.
 */
export class KitDimensoesRecusadasError extends Error {
  constructor(readonly recusas: Readonly<Record<string, RecusaDimensoes>>) {
    super(
      `Peso/dimensões não calculáveis para: ${Object.entries(recusas)
        .map(([id, r]) => `${id} (${r.motivo}: ${r.ids.join(' → ')})`)
        .join(', ')}`,
    );
    this.name = 'KitDimensoesRecusadasError';
  }
}

function caixaCompleta(m: ProdutoMedidas | null | undefined): boolean {
  if (!m) return false;
  const { alturaCm: a, larguraCm: l, profundidadeCm: p } = m;
  return a != null && l != null && p != null && a > 0 && l > 0 && p > 0;
}

/**
 * Would `pesoPedido` or `estimarDimensoes` consult this non-kit line's parent?
 * Mirrors their own rules — the weight half is `pesoPedido`'s (both weights
 * null-or-zero), the box half `medidasDo`'s (own box incomplete). Not the
 * kit-component rule (`precisaDoPaiNoRollup`); the two are kept apart.
 */
function consultaOPai(m: ProdutoMedidas): boolean {
  if (!m.paiId) return false;
  const semPeso = (m.pesoBrutoKg ?? 0) === 0 && (m.pesoLiquidoKg ?? 0) === 0;
  return semPeso || !caixaCompleta(m);
}

/**
 * Pure: the pedido view of a loaded {@link MapaMedidasParaDimensoes} for the
 * lines `raizIds` (normalized ids).
 */
export function medidasDoPedido(
  raizIds: readonly string[],
  mapa: Readonly<MapaMedidasParaDimensoes>,
): MedidasDoPedido {
  const { medidas, recusas: recusasDoMapa } = medidasEfetivasParaMapa(mapa);
  const recusas: Record<string, RecusaDimensoes> = {};
  const kitsSemCaixa: string[] = [];
  for (const id of raizIds) {
    const recusa = recusasDoMapa[id];
    if (recusa) {
      recusas[id] = recusa;
      continue;
    }
    const p = mapa[id];
    if (p == null) continue;
    if (temComposicaoDeKit(p)) {
      if (!caixaCompleta(medidas[id])) kitsSemCaixa.push(id);
      continue;
    }
    // A non-kit variation leaning on a REFUSED kit parent would read that
    // parent's all-null entry and take `pesoPedido`'s 1 kg guess.
    const proprio = medidas[id];
    const recusaDoPai = p.paiId ? recusasDoMapa[p.paiId] : undefined;
    if (proprio && recusaDoPai && consultaOPai(proprio)) recusas[id] = recusaDoPai;
  }
  return { medidas, recusas, kitsSemCaixa };
}

/**
 * The distinct, **normalized**, sorted produto ids behind a pedido's items —
 * the weight query's identity. Legacy `produtoUid` values can be a full path
 * (see `normalizeProdutoId`), so normalizing here keeps two spellings of
 * the same produto on one cache entry instead of two.
 */
export function produtoPesoIds(produtoUids: readonly (string | null | undefined)[]): string[] {
  return idsDosProdutosParaMedidas(produtoUids);
}

/**
 * Read everything the pedido estimators need for `ids` and return the pedido
 * view ({@link MedidasDoPedido}). The reads are the shared browser loader's
 * (`fetchMedidasParaDimensoes`, `@/lib/produtos/medidas`): roots → kit
 * components → the parents either rule may consult → sub-kits, each wave one
 * batched `getDocsByIds`.
 *
 * ⚠️ `source: 'server'` on every wave (inside the loader) is load-bearing: a
 * cache-only miss would read as "produto does not exist" — a non-kit line then
 * takes `pesoPedido`'s 1 kg-per-unit fallback and a kit component the 0.3 kg
 * one, and either would be PERSISTED in a seeded Volume and the NF-e
 * `<vol><pesoB>`. Forcing the server makes an offline/transient failure reject
 * (`FirebaseError`) instead (flagged in review on #1093).
 */
export async function fetchMedidasDoPedido(
  db: Firestore,
  ids: readonly string[],
): Promise<MedidasDoPedido> {
  const raizes = produtoPesoIds(ids);
  return medidasDoPedido(raizes, await fetchMedidasParaDimensoes(db, raizes));
}

/**
 * The bare estimator map, for a caller with no way to surface a refusal
 * (`volumesDoCarrinho`): kits computed, and a line whose weight cannot be
 * computed REJECTS with {@link KitDimensoesRecusadasError} rather than pricing a
 * fabricated 1 kg. A kit with no derivable box contributes none (the estimator's
 * standard package covers a pedido where nothing has one).
 */
export async function fetchProdutoPesoMap(
  db: Firestore,
  ids: readonly string[],
): Promise<ProdutoPesoMap> {
  const { medidas, recusas } = await fetchMedidasDoPedido(db, ids);
  if (Object.keys(recusas).length > 0) throw new KitDimensoesRecusadasError(recusas);
  return medidas;
}

/**
 * The pedido's {@link MedidasDoPedido}, fetched on demand by whichever caller
 * needs it first — the activation seed (`seedVolumePadrao`) or
 * `VolumesEditor`'s "+ Novo volume" button. The READS are one shared TanStack
 * entry (`loadMedidasParaDimensoes`, the same one the other kit surfaces use),
 * reused within the client's `staleTime`; the pedido view is pure and recomputed
 * per call.
 *
 * Deliberately **not** a hook: nothing is fetched speculatively on mount. The
 * previous shape ran a read per produto every time the Frete tab opened, even
 * when volumes already existed and the weight was never used — wasted reads on
 * an Enterprise database that bills data scanned.
 *
 * Not realtime: the weight is only needed once, at the moment a volume is
 * built. Read failures reject — callers decide whether to warn or fall back.
 */
export async function loadMedidasDoPedido(
  queryClient: QueryClient,
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
): Promise<MedidasDoPedido> {
  const raizes = produtoPesoIds(produtoUids);
  return medidasDoPedido(raizes, await loadMedidasParaDimensoes(queryClient, db, raizes));
}
