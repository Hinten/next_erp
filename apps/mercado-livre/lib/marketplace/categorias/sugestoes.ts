/**
 * ML's category suggestions for a free text, each with its ancestor trail.
 *
 * One implementation for the two surfaces that offer them: the listing editor's
 * picker (`categorias/sugestoes/route.ts`) and the MCP's read-only preflight
 * (`anuncios/mcpPreflight.ts`). It OFFERS a ranked list and picks nothing (#799).
 */
import type { MercadoLivreApi } from '@delfrance/integrations-mercado-livre';

import { isMercadoLivreRequestError } from '../core/respond';
import { isLeafCategory } from './categoriaAtributos';
import { getCategoriaCached, getSugestaoCategoriasCached } from './mlMetadataCache';

/** ML's own picker shows a handful; more is noise and a bigger cache key space. */
export const MAX_SUGESTOES = 8;
/** Below this a query is all noise — the legacy required a non-empty title. */
export const MIN_QUERY_LENGTH = 2;

interface SugestaoWire {
  category_id: string;
  category_name?: string | null;
  domain_id?: string | null;
  domain_name?: string | null;
}

export interface CategoriaRef {
  id: string;
  name: string | null;
}

export interface SugestaoCategoria {
  categoryId: string;
  categoryName: string | null;
  domainId: string | null;
  domainName: string | null;
  /** Root-first, the category itself last. Null ⇒ ML sent none, or the read failed. */
  pathFromRoot: CategoriaRef[] | null;
  /** Null ⇒ the category could not be read, so nobody knows. */
  isLeaf: boolean | null;
}

/**
 * The ancestor trail for one suggestion, root-first.
 *
 * ⚠️ **`domain_discovery/search` does not return a path** — only
 * `category_name`, which is the LEAF name. That is a real usability bug and not
 * a cosmetic one: ML files "Camisetas e Regatas" under several different
 * parents (men's, women's, kids', and more), so a five-row suggestion list
 * renders as the same label five times over, distinguishable only by an opaque
 * `MLB…` id. The path is the only thing that tells them apart.
 *
 * One `GET /categories/{id}` per suggestion, all through `getCategoriaCached`:
 * ML category metadata is **global**, not per-seller, so every account shares one
 * cache entry, sibling suggestions share ancestors, and the cascade the operator
 * then walks hits the same entries — and the cache dedups in-flight duplicates
 * for free. The caller bounds how many of these run; see `sugerirCategorias`.
 *
 * Returns nulls rather than throwing, but only for a failure scoped to THIS
 * read. A suggestion whose path could not be resolved is still selectable and
 * still better than nothing — degrading one row to its leaf name beats failing
 * the whole list over a metadata read.
 */
async function resolverCategoria(
  api: Pick<MercadoLivreApi, 'getCategory'>,
  categoryId: string,
): Promise<Pick<SugestaoCategoria, 'pathFromRoot' | 'isLeaf'>> {
  try {
    const node = await getCategoriaCached(api, categoryId);
    const path = node.path_from_root ?? [];
    return {
      pathFromRoot: path.length ? path.map((c) => ({ id: c.id, name: c.name ?? null })) : null,
      isLeaf: isLeafCategory(node.children_categories),
    };
  } catch (err) {
    // ⚠️ Narrowed to a REQUEST-scoped failure, not to `isMercadoLivreError`. A
    // 4xx/5xx/transport blip on one category is exactly what this degrades for;
    // an account-level error is not, because it hits every row identically. The
    // one that bites is a dead grant: `api.ts` maps a 401 onto
    // `MercadoLivreReauthRequiredError`, and the suggestion call can be served
    // from `sugestaoCache` without touching ML, so a revoked token surfaces HERE
    // first. Swallowing it would turn the `409 ML_REAUTH_REQUIRED` that tells the
    // operator to reconnect into eight trail-less rows.
    if (!isMercadoLivreRequestError(err)) throw err;
    // Degrading is deliberate; doing it silently is not. A lost trail is
    // indistinguishable from ML genuinely having no path for the category, so
    // without this line the only symptom is a picker that quietly got worse and
    // nothing to grep in Cloud Logging. Same prefix as `logErrorResponse`.
    console.warn(`[mercado-livre/api] path_from_root indisponível para ${categoryId}:`, err);
    return { pathFromRoot: null, isLeaf: null };
  }
}

/** Ranked by ML, best first. `limit` must already be within `MAX_SUGESTOES`. */
export async function sugerirCategorias(
  api: Pick<MercadoLivreApi, 'getCategory' | 'suggestCategories'>,
  query: string,
  limit: number = MAX_SUGESTOES,
): Promise<SugestaoCategoria[]> {
  const hits = (await getSugestaoCategoriasCached(api, query, limit)) as SugestaoWire[];
  return Promise.all(
    // ⚠️ `limit` shapes the REQUEST; nothing clamps the response.
    // `domainDiscoverySchema` is an uncapped `z.array`, and neither the API
    // wrapper nor the cache re-clamps, so the length here is ML's to honour.
    // That was free while an over-long answer only meant a longer JSON array —
    // it now costs one `GET /categories/{id}` each, against a per-token rate
    // limit, on a path the operator hits once per product. The fan-out is
    // ours, so bound it here rather than trusting `limit` to have been obeyed.
    hits.slice(0, limit).map(async (h) => ({
      categoryId: h.category_id,
      categoryName: h.category_name ?? null,
      domainId: h.domain_id ?? null,
      domainName: h.domain_name ?? null,
      ...(await resolverCategoria(api, h.category_id)),
    })),
  );
}
