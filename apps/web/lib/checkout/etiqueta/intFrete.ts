import { getDoc, type Firestore } from 'firebase/firestore';
import {
  freightCapsFor,
  isFreteMarketplaceOwned,
  type FreteDoPedido,
  type IntFrete,
  type IntegracaoFrete,
} from '@delfrance/schemas';

import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { exigirAusencia } from '@/lib/data/lerDocConferido';

import type { IntFreteResolvido } from './types';

/**
 * WHICH freight integration an etiqueta action dispatches on (#1523, R-q) — the
 * one rule behind all three entry points (the checkout post-save, the "Outros
 * Checkouts" reprint and the `/pedidos` row action), which used to each read
 * `integracaoFreteOuterRef` and give up without it.
 *
 * ## The rule: a marketplace-owned BLOCK tipo wins
 *
 * The frete block's `externalOptionIntegracao` names a marketplace-owned tipo
 * (`isFreteMarketplaceOwned` — Mercado Livre, Shopee, …) ⇒ that tipo is the
 * dispatch, with or without an `int_frete` document:
 *   - the document is used only when it names the SAME tipo (`fonte: 'doc'`);
 *   - otherwise — no ref, a dangling ref, or a document of another tipo — the
 *     block alone answers (`fonte: 'bloco'`).
 *
 * Why the block and not the document: both label routes already key on it.
 * Mercado Livre's refuses a pedido whose block is not ML
 * (`apps/mercado-livre/app/api/marketplace/mercado-livre/etiqueta/route.ts`),
 * and Shopee's refuses one whose block names any other tipo
 * (`apps/shopee/lib/shopee/etiqueta/alvoEtiqueta.ts`) — so dispatching on a
 * document that disagrees would only reach a route that says no. Since
 * 2026-11-18 (Lucas reversed step 20's Q1 (a)) a Shopee pedido the importer
 * CREATES for a conta with an active `int_frete` doc carries that doc's ref —
 * create-only, so one created while its conta had no active doc (or, on
 * staging only, one imported earlier) keeps a `null` ref and dispatches as
 * `'bloco'`; an imported ML pedido whose ref was degraded to null is the same
 * case. A MIGRATED legacy Shopee pedido carries the legacy
 * FreteShopee document's ref. Either ref dispatches as `'doc'` when its
 * document's tipo is `shopee`. ⚠️ The Shopee provider reads neither shape, and
 * both stay live, so nothing here may assume "Shopee ⇒ `'bloco'`" or
 * "Shopee ⇒ `'doc'`".
 *
 * ⚠️ It WIDENS, never narrows. A block naming a NON-marketplace tipo (Melhor
 * Envio, motoboy, …) changes nothing: the document decides exactly as before,
 * and no document ⇒ `null` ("sem integração"), as before. A manual pedido
 * cannot reach the marketplace arm either — the generic tipo Select offers no
 * marketplace tipo, and a duplicated marketplace pedido loses its block tipo
 * (`FRETE_SERVICO_KEYS`).
 */

/**
 * `isFreteMarketplaceOwned` as a type guard. Sound because `freightCapsFor`
 * answers the all-`false` caps for any string outside `IntegracaoFrete` (a
 * legacy value, a typo, `null`), so `true` is only ever answered for a real
 * tipo.
 */
function ehTipoDeMarketplace(tipo: string | null | undefined): tipo is IntegracaoFrete {
  return isFreteMarketplaceOwned(tipo);
}

/**
 * The tipo the action DISPATCHES on, from the two tipos a caller already holds
 * — the row action's cached `int_frete` tipo and the pedido's block. A
 * marketplace-owned block tipo wins; otherwise the document's tipo, or `null`.
 *
 * ⚠️ `docTipo` is the unparsed Firestore string, exactly as every caller holds
 * it today; an unknown legacy value passes through unchanged and the registry
 * tolerates it (`freightCapsFor`).
 */
export function tipoDeDespacho(
  docTipo: string | null | undefined,
  blocoTipo: string | null | undefined,
): IntegracaoFrete | null {
  if (ehTipoDeMarketplace(blocoTipo)) return blocoTipo;
  return (docTipo ?? null) as IntegracaoFrete | null;
}

/**
 * The rule itself, pure: the `int_frete` document (or `null` when there is
 * none) and the block's tipo ⇒ the resolved integration, or `null` when nothing
 * names one.
 */
export function decidirIntFrete(
  doc: { id: string; data: IntFrete } | null,
  blocoTipo: string | null | undefined,
): IntFreteResolvido | null {
  if (ehTipoDeMarketplace(blocoTipo)) {
    return doc !== null && doc.data.tipo === blocoTipo
      ? { fonte: 'doc', id: doc.id, tipo: doc.data.tipo, data: doc.data }
      : { fonte: 'bloco', id: null, tipo: blocoTipo, data: null };
  }
  // Not a marketplace block: today's behaviour, unchanged (ME / generic / manual).
  return doc !== null ? { fonte: 'doc', id: doc.id, tipo: doc.data.tipo, data: doc.data } : null;
}

/**
 * Read the pedido's `int_frete` document (when its ref names one) and apply
 * {@link decidirIntFrete}. ONE `getDoc` at most, and none when the ref is
 * absent — plus one server check when the document is not found and the block alone cannot answer,
 * because `null` makes every caller say that the freight has no integration.
 *
 * @throws RegistroNaoConferidoError the server did not confirm that the document is gone
 */
export async function resolverIntFrete(
  db: Firestore,
  frete: FreteDoPedido | null,
): Promise<IntFreteResolvido | null> {
  if (frete === null) return null;
  // Seller Center dispatch uses only the order's ID and remains available to
  // operators without read access to the account's freight configuration.
  if (freightCapsFor(frete.externalOptionIntegracao).labelMode === 'externo') {
    return decidirIntFrete(null, frete.externalOptionIntegracao);
  }
  const ref = dereferenceOuterRef(db, frete.integracaoFreteOuterRef);
  let doc: { id: string; data: IntFrete } | null = null;
  if (ref !== null) {
    const snap = await getDoc(ref);
    // A generic ref reads untyped data; `IntFrete` is the collection's shape,
    // cast exactly as the per-screen copies this replaces did.
    if (snap.exists()) doc = { id: snap.id, data: snap.data() as IntFrete };
    else if (!ehTipoDeMarketplace(frete.externalOptionIntegracao)) await exigirAusencia(ref);
  }
  return decidirIntFrete(doc, frete.externalOptionIntegracao);
}
