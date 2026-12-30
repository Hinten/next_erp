import { getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { buildQuery, whereEqual } from '@delfrance/data';
import {
  flattenPedidoItens,
  type EngineProduto,
  type Incidente,
  type ItemDoPedido,
  type Pedido,
  type Produto,
} from '@delfrance/schemas';
import { pedidoCollection } from '../data/pedidoCollection';
import { produtoCollection } from '../data/produtoCollection';
import { latestCheckoutQuery } from './queries';
import { incidenteCollection } from '../data/incidenteCollection';
import { getDocsByIds } from '../data/getDocsByIds';
import { exigirAusencia, lerDocConferido } from '../data/lerDocConferido';

/** A pedido the finder resolved from typed/scanned text. */
export interface PedidoCandidate {
  id: string;
  numero: string | null;
}

export type FindPedidoResult =
  | { kind: 'none' }
  | { kind: 'one'; candidate: PedidoCandidate }
  | { kind: 'many'; candidates: PedidoCandidate[] };

/**
 * Resolve typed/scanned text to a **saída** pedido — by doc id AND by `numero`,
 * deduped by id. Port of `_findPedido` (`checkout.dart:423`): 0 hits → `none`,
 * exactly 1 → `one`, >1 → `many` (the UI shows a picker). Only `ehSaida` pedidos
 * qualify (checkout is dispatch, never an entrada).
 *
 * A miss by id is the normal case (the operator types a `numero`), so the server is asked about
 * that id only when NOTHING was found. The `numero` query itself cannot be checked that way: in a
 * browser with a damaged cache it may still miss a live pedido.
 *
 * @throws RegistroNaoConferidoError nothing was found, and the server did not confirm it
 */
export async function findPedidoCandidates(db: Firestore, text: string): Promise<FindPedidoResult> {
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'none' };

  const found = new Map<string, PedidoCandidate>();

  // By doc id — but a doc id can't contain '/', which would make an invalid ref.
  const refById = trimmed.includes('/') ? null : pedidoCollection.docRef(db, {}, trimmed);
  const byId = refById && (await getDoc(refById));
  if (byId?.exists()) {
    if (byId.data().ehSaida) {
      found.set(byId.id, { id: byId.id, numero: byId.data().numero });
    }
  }

  // By numero (saída only).
  const byNumero = await getDocs(
    buildQuery(pedidoCollection.ref(db, {}), [
      whereEqual('numero', trimmed),
      whereEqual('ehSaida', true),
    ]),
  );
  for (const d of byNumero.docs) found.set(d.id, { id: d.id, numero: d.data().numero });

  const candidates = [...found.values()];
  if (candidates.length === 0) {
    if (refById && !byId?.exists()) await exigirAusencia(refById);
    return { kind: 'none' };
  }
  if (candidates.length === 1) return { kind: 'one', candidate: candidates[0]! };
  return { kind: 'many', candidates };
}

/** The server confirmed that the pedido id passed to `loadCheckoutData` has no document. */
export class CheckoutPedidoNotFoundError extends Error {
  constructor(readonly pedidoId: string) {
    super(`Pedido ${pedidoId} não encontrado`);
    this.name = 'CheckoutPedidoNotFoundError';
  }
}

/** Everything the checkout screen needs to build its engine state and banners. */
export interface CheckoutData {
  pedido: Pedido;
  pedidoId: string;
  /** flattened + ordem-sorted line items. */
  itens: ItemDoPedido[];
  /** produtoId → engine projection (line produtos + kit components). */
  produtos: Map<string, EngineProduto>;
  /** the first pre-existing checkout doc, if any (warns the operator). */
  existingCheckout: { id: string; timestampMs: number | null } | null;
  incidentes: Incidente[];
}

/** Project a Firestore Produto onto the engine's minimal view (id from the doc key). */
function toEngineProduto(id: string, p: Produto): EngineProduto {
  return {
    id,
    nome: p.nome ?? null,
    sku: p.sku ?? null,
    ehKit: p.ehKit,
    componentesKit: p.componentesKit,
    fotos: p.fotos,
    variacoesUid: p.variacoesUid,
    // Only a MEMBER may contribute a parent-form sku to the scan index.
    paiId: p.paiId ?? null,
  };
}

/**
 * The kit-component produto ids referenced by the wave-1 produtos but not
 * already fetched — the wave-2 fetch set. Pure/testable.
 */
export function collectComponentIds(wave1: ReadonlyMap<string, EngineProduto>): string[] {
  const out = new Set<string>();
  for (const p of wave1.values()) {
    if (p.ehKit && p.componentesKit) {
      for (const cid of Object.keys(p.componentesKit)) {
        if (!wave1.has(cid)) out.add(cid);
      }
    }
  }
  return [...out];
}

/**
 * Load a pedido and everything the checkout engine + banners need. Produtos are
 * bulk-fetched in two waves (line items, then unseen kit components) via
 * `getDocsByIds` — ~34+34 chunked concurrent queries for a 1000-item pedido, not
 * ~2000 serial reads. Photos are NOT loaded here (lazy per visible row, PR 5).
 *
 * @throws CheckoutPedidoNotFoundError the server confirmed that the pedido does not exist
 * @throws RegistroNaoConferidoError the pedido, or a line's produto, was not found but the server
 *   did not confirm that it is gone — the engine would call that line "Produto não encontrado"
 */
export async function loadCheckoutData(db: Firestore, pedidoId: string): Promise<CheckoutData> {
  const pedido = await lerDocConferido(pedidoCollection.docRef(db, {}, pedidoId));
  if (pedido === null) throw new CheckoutPedidoNotFoundError(pedidoId);
  const itens = flattenPedidoItens(pedido.itens);

  // Wave 1: line-item produtos.
  const itemIds = [...new Set(itens.map((i) => i.produtoUid).filter((x): x is string => !!x))];
  const wave1Docs = await getDocsByIds(db, produtoCollection, itemIds);
  const produtos = new Map<string, EngineProduto>();
  for (const [id, p] of wave1Docs) produtos.set(id, toEngineProduto(id, p));

  // One read per line produto that looks missing, normally none. The first goes alone: when the
  // server does not answer, or the cache is damaged, that already settles it.
  const [primeiro, ...demais] = itemIds
    .filter((id) => !produtos.has(id))
    .map((id) => produtoCollection.docRef(db, {}, id));
  if (primeiro) {
    await exigirAusencia(primeiro);
    await Promise.all(demais.map(exigirAusencia));
  }

  // Wave 2: kit-component produtos not already fetched.
  const wave2Docs = await getDocsByIds(db, produtoCollection, collectComponentIds(produtos));
  for (const [id, p] of wave2Docs) produtos.set(id, toEngineProduto(id, p));

  // Existing-checkout warning + incidentes (parallel).
  const [existingSnap, incidentesSnap] = await Promise.all([
    getDocs(latestCheckoutQuery(db, pedidoId)),
    getDocs(incidenteCollection.ref(db, { pedidoId })),
  ]);
  const firstCheckout = existingSnap.docs[0];
  const existingCheckout = firstCheckout
    ? { id: firstCheckout.id, timestampMs: firstCheckout.data().timestamp }
    : null;
  const incidentes = incidentesSnap.docs.map((d) => d.data());

  return { pedido, pedidoId, itens, produtos, existingCheckout, incidentes };
}
