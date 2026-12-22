'use client';

import type { QueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  idsDosProdutosParaMedidas,
  medidasEfetivasDoPedido,
  type MedidasEfetivasDoPedido,
  type RecusaDimensoes,
} from '@delfrance/schemas';
import { fetchMedidasParaDimensoes, loadMedidasParaDimensoes } from '@/lib/produtos/medidas';

/**
 * What the pedido freight estimators need, read once per pedido: `medidas` (the
 * map `pesoPedido` and `estimarDimensoes` take), `recusas` (lines whose weight
 * cannot be computed) and `kitsSemCaixa` (kit lines with no derivable box).
 *
 * A kit order line weighs and boxes as its COMPONENTS do (#2358). The rule is
 * `medidasEfetivasDoPedido` in `@delfrance/schemas` — the SAME function the Loja
 * Integrada order importer runs over the Admin loader's map — so the Frete tab
 * and the server cannot drift. This module only supplies the browser reads.
 */
export type MedidasDoPedido = MedidasEfetivasDoPedido;

/**
 * Thrown by `volumesDoCarrinho` (`etiquetaActions.ts`) when a pedido line's
 * weight cannot be computed (see {@link MedidasDoPedido.recusas}) — never a
 * 1 kg-per-unit guess.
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
  return medidasEfetivasDoPedido(raizes, await fetchMedidasParaDimensoes(db, raizes));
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
  return medidasEfetivasDoPedido(raizes, await loadMedidasParaDimensoes(queryClient, db, raizes));
}
