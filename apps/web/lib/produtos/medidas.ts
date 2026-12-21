'use client';

import type { QueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  dimensoesEfetivas,
  idsDosProdutosParaMedidas,
  idsFaltandoParaDimensoes,
  produtoParaDimensoesArmazenado,
  type DimensoesEfetivas,
  type DimensoesEfetivasOptions,
  type ProdutoParaDimensoes,
} from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { produtoCollection } from '@/lib/data/produtoCollection';

/**
 * The browser loader behind a kit's on-demand weight and box (#2358) — the
 * twin of `CarregadorDimensoes` in `@delfrance/data/admin/produtos`. A kit's
 * weight and box are computed from its components when they are used, never
 * read from the kit; this reads the components (and whatever else the pure
 * reader `dimensoesEfetivas` asks for) and returns the map that reader takes.
 *
 * Shared by every web surface that shows or uses a kit's values: the pedido
 * Frete tab (via `medidasEfetivasParaMapa`), the produto form's read-only line,
 * the Mercado Livre editor, the price screens, the assistant and the Shopee
 * draft.
 *
 * Generalises the pedido Frete tab's former `fetchProdutoPesoMap` loader:
 * same batched `getDocsByIds` (30-id `in` chunks, run concurrently), but instead
 * of two fixed waves it loops on `idsFaltandoParaDimensoes` — roots →
 * components → their parents and any sub-kit's components → … — so it reads
 * exactly what the reader looks up. The client SDK cannot project fields, so a
 * wave reads whole produto docs; the projection
 * (`produtoParaDimensoesArmazenado`) keeps only what the reader needs.
 */

/** Keyed by normalized produto id; `null` = the read succeeded and the produto does not exist. */
export type MapaMedidasParaDimensoes = Record<string, ProdutoParaDimensoes | null>;

/**
 * Safety net, not a tuning knob — see `MAX_ONDAS` in the Admin loader. Each
 * wave reads only ids absent from the map and nesting is bounded.
 */
const MAX_ONDAS = 16;

/**
 * Read everything `dimensoesEfetivas` needs for `produtoUids` (bare ids or
 * legacy full paths; `null` and repeats welcome).
 *
 * ⚠️ `{ source: 'server' }` on every wave is load-bearing, exactly as in
 * the pedido loader it replaced: a cache-only miss would read as "produto does not
 * exist", and a missing component silently takes the 0.3/0.25 kg fallback — a
 * plausible wrong number. Forcing the server makes an offline/transient
 * failure REJECT instead.
 */
export async function fetchMedidasParaDimensoes(
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
): Promise<MapaMedidasParaDimensoes> {
  const raizes = idsDosProdutosParaMedidas(produtoUids);
  // Prototype-less while it is built: the reader asks `id in mapa`, and on a
  // plain object an id like `constructor` would read as loaded.
  const mapa = Object.create(null) as MapaMedidasParaDimensoes;
  for (let onda = 0; ; onda++) {
    const faltando = idsFaltandoParaDimensoes(raizes, mapa);
    if (faltando.length === 0) return { ...mapa };
    if (onda >= MAX_ONDAS) {
      throw new Error(
        `fetchMedidasParaDimensoes: ${MAX_ONDAS} ondas sem convergir (faltando: ${faltando.slice(0, 10).join(',')})`,
      );
    }
    const lidos = await getDocsByIds(db, produtoCollection, faltando, {}, { source: 'server' });
    for (const id of faltando) {
      const p = lidos.get(id);
      mapa[id] = p ? produtoParaDimensoesArmazenado(p) : null;
    }
  }
}

/**
 * The query identity of {@link loadMedidasParaDimensoes}: distinct, normalized,
 * sorted ids, so two spellings or orders of the same produtos share one entry.
 */
export function medidasParaDimensoesQueryKey(
  produtoUids: readonly (string | null | undefined)[],
): readonly ['produto-medidas-dimensoes', string[]] {
  return ['produto-medidas-dimensoes', idsDosProdutosParaMedidas(produtoUids)];
}

/**
 * {@link fetchMedidasParaDimensoes} as ONE shared TanStack cache entry, fetched
 * on demand by whichever caller needs it first — the same shape as
 * the pedido Frete tab's former `loadProdutoPesoMap`. Deliberately not a hook and not realtime: the values
 * are needed at the moment a volume is seeded or a payload is built, and a
 * speculative read on mount is billed (Enterprise bills data scanned). Read
 * failures reject — callers decide whether to warn or fall back.
 */
export function loadMedidasParaDimensoes(
  queryClient: QueryClient,
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
): Promise<MapaMedidasParaDimensoes> {
  const queryKey = medidasParaDimensoesQueryKey(produtoUids);
  return queryClient.fetchQuery({
    queryKey,
    queryFn: () => fetchMedidasParaDimensoes(db, queryKey[1]),
  });
}

/**
 * Convenience: load and compute the effective weight and box of every produto,
 * keyed by normalized id. For the pedido estimators, take the map from
 * {@link loadMedidasParaDimensoes} and pass it to `medidasEfetivasParaMapa`.
 */
export async function loadDimensoesEfetivas(
  queryClient: QueryClient,
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
  opts: DimensoesEfetivasOptions = {},
): Promise<Map<string, DimensoesEfetivas>> {
  const mapa = await loadMedidasParaDimensoes(queryClient, db, produtoUids);
  const out = new Map<string, DimensoesEfetivas>();
  for (const id of idsDosProdutosParaMedidas(produtoUids)) {
    out.set(id, dimensoesEfetivas(id, mapa, opts));
  }
  return out;
}
