import { FirebaseError } from 'firebase/app';
import { getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { buildQuery, groupQuery, limit as limitConstraint, whereEqual } from '@delfrance/data';
import {
  type Produto,
  gtinFiscal,
  docIdSchema,
  parseProdutoMercadoLivreOuterRef,
} from '@delfrance/schemas';
import type { SearchIdResolution } from '@delfrance/ui';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { produtoMercadoLivreLinkCollection } from '@/lib/data/produtoMercadoLivreLinkCollection';
import { variacaoMercadoLivreLinkCollection } from '@/lib/data/variacaoMercadoLivreLinkCollection';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { lookupByValue } from '@/lib/data/lookupByValue';

/**
 * Ceiling on how many produtos one search term may resolve to.
 *
 * 30 is not a taste call: the resolved ids reach Firestore as a `documentId()`
 * `in` restriction, and the JS SDK caps that filter at 30 values. Past it the
 * list would have to be chunked into several queries and merged, which buys
 * nothing here — a search that matches 30 produtos has already failed at being
 * a search. Hitting the cap is reported (`truncated`) rather than silently
 * trimmed.
 */
export const MAX_PRODUTOS_BUSCA = 30;

/**
 * Fewest digits any term needs before it is read as a marketplace item id.
 *
 * Short numbers are usually SKUs. Require the same minimum on prefixed ids.
 */
const MIN_DIGITOS_ID = 5;

/**
 * Every Mercado Livre site code. The regex below is BUILT from this list rather
 * than approximating it as `M` + two letters.
 *
 * ⚠️ The approximation is what let `MOD-12`, `MAX-3`, `MIN-4` and `MED-10`
 * through — ordinary catalog terms, claimed as listings. Deriving the pattern
 * from the list is also what stops the two drifting: the old rule enumerated
 * these codes in its own prose while matching something wider.
 */
const ML_SITE_IDS = [
  'MLB',
  'MLA',
  'MLM',
  'MLU',
  'MLC',
  'MCO',
  'MPE',
  'MEC',
  'MRD',
  'MPT',
  'MLV',
] as const;

/**
 * Unicode FORMAT characters (`\p{Cf}`): zero-width space, zero-width
 * (non-)joiner, word joiner, LRM/RLM and the other bidi marks, soft hyphen, BOM.
 *
 * ⚠️ Invisible on screen AND invisible to `String.prototype.trim()` — `trim`
 * removes whitespace, and U+200B is not whitespace. A pasted term carrying one
 * LOOKS exactly like the id the operator meant, fails every pattern below, and
 * falls through the whole stage cascade to "Nenhum resultado." ~10 s later
 * (measured on production, 2026-12-16, with `MLB1940716232`).
 */
const RE_CARACTERE_DE_FORMATO = /\p{Cf}/gu;

/**
 * The search term every produto lookup actually reads: format characters
 * dropped, then trimmed.
 *
 * ⚠️ It decides which two typed terms are the SAME search, so its scope is
 * deliberately narrow (the near-misses are pinned in `buscaProduto.test.ts`):
 *
 * - inner whitespace is NOT collapsed: a legacy nome stored with a double space
 *   must still prefix-match the term pasted from it;
 * - control characters (`\p{Cc}`) are NOT dropped: a tab between two words is a
 *   word break that `trim` and the id pattern already handle, and deleting it
 *   would glue the words together;
 * - case and leading zeros are untouched, as everywhere in this module.
 *
 * Idempotent, so every entry point can call it without coordinating.
 */
export function limparTermoBusca(term: string): string {
  return term.replace(RE_CARACTERE_DE_FORMATO, '').trim();
}

/**
 * A marketplace item id, in every form an operator can paste.
 *
 * ⚠️ `MLB-123`, `MLB123`, `MLB 123` and `#MLB123` are the same listing. ML's
 * own surfaces are not consistent about the hyphen, so the stored value (always
 * unhyphenated) is not what a copy-paste necessarily produces — legacy
 * normalised the first two forms (`.old/lib/produtos/pages/produtoTableView.dart:98-102`).
 * A space instead of the hyphen and a leading `#` are what a copy out of a
 * spreadsheet, a chat or an order note carries.
 *
 * The prefix must be a REAL {@link ML_SITE_IDS} code, and the digits must
 * clear {@link MIN_DIGITOS_ID}. Both bounds exist because a wrong claim is not
 * free: it used to make the term's miss final, hiding a produto whose NAME the
 * operator was typing. The pattern is anchored to the WHOLE term, so a nome
 * that merely contains an id (`Camiseta MLB 12345`) stays a nome.
 *
 * ⚠️ Case-insensitive across the whole prefix. An id gets pasted as often as it
 * gets typed, and a term that differs from a working one only in case is the
 * kind of miss nobody reports as a bug.
 */
// ⚠️ Assembled as a STRING, which has two escaping layers. `String.raw` is what
// keeps `\s` a whitespace class — in a plain template literal it is swallowed
// into a bare `s`, and `MLB 123` would silently stop matching. `[0-9]` rather
// than `\d` for the same reason the old template-literal version needed it:
// the character class has no escape to lose if someone drops the `raw`.
// MLBU denotes a Brazilian User Product, distinct from an MLB item.
const RE_ID_COM_SITE = new RegExp(
  String.raw`^#?(MLBU|${ML_SITE_IDS.join('|')})\s*-?\s*([0-9]+)$`,
  'i',
);
/** A bare number, optionally `#`-prefixed the way order notes write ids. */
const RE_SO_DIGITOS = /^#?([0-9]+)$/;

/**
 * Site prefixes tried for a BARE number. Legacy only ever prepended `MLB`
 * (`produtoTableView.dart:100`); `MLU` is here because this seller also lists
 * on Uruguay. Both are cheap — they ride ONE `in` filter, not a query each.
 */
const SITES_PARA_NUMERO = ['MLB', 'MLU'] as const;

export interface MarketplaceIdTerm {
  /** Normalised, site-prefixed candidates for the string id fields. */
  candidates: string[];
  /**
   * The legacy `variacaoMercadoLivre.id` — a plain integer, unique only WITHIN
   * its parent item. Only a bare-number term can be one.
   */
  variationId: number | null;
  /**
   * Did the term arrive as a NAKED number, with no site prefix?
   *
   * ⚠️ Load-bearing, not descriptive. Typing `MLB1234567890` says "listing", so
   * its miss is an answer. Typing `12345` says nothing of the kind — this file
   * itself calls that "far more likely an SKU" — so its miss must not be
   * allowed to suppress the nome search. See {@link etapasBuscaProduto}.
   */
  bareNumber: boolean;
}

/**
 * Read a search term as a marketplace item id, or decide it is not one.
 *
 * Returning `null` is what makes the single search box work: the caller falls
 * back to the nome search only for terms this rejects.
 */
export function parseMarketplaceIdTerm(term: string): MarketplaceIdTerm | null {
  const trimmed = limparTermoBusca(term);
  if (trimmed === '') return null;

  const comSite = RE_ID_COM_SITE.exec(trimmed);
  if (comSite && comSite[2]!.length >= MIN_DIGITOS_ID) {
    return {
      candidates: [`${comSite[1]!.toUpperCase()}${comSite[2]!}`],
      variationId: null,
      bareNumber: false,
    };
  }

  const digitos = RE_SO_DIGITOS.exec(trimmed)?.[1];
  if (digitos && digitos.length >= MIN_DIGITOS_ID) {
    const asNumber = Number(digitos);
    return {
      bareNumber: true,
      candidates: SITES_PARA_NUMERO.map((site) => `${site}${digitos}`),
      // ⚠️ Guard the precision boundary rather than trusting `Number`: past
      // 2^53 the parse rounds SILENTLY, and the rounded value would query a
      // variation id that exists but is not the one the operator typed.
      variationId: Number.isSafeInteger(asNumber) ? asNumber : null,
    };
  }

  return null;
}

/** A produto addressed by its own Firestore document id. */
export interface DocumentIdTerm {
  /** The candidate document id, already checked as addressable. */
  id: string;
  /**
   * Did the term arrive as a PATH, rather than as a bare id?
   *
   * ⚠️ Load-bearing, exactly like {@link MarketplaceIdTerm.bareNumber}, and for
   * the same reason. Pasting `/produtos/<id>/editar` is an operator naming ONE
   * produto, so a miss is an answer. Typing a bare `dev-camiseta-pai` is not —
   * that string is a legal document id AND a perfectly plausible SKU, so its
   * miss has to fall through to the other lookups.
   */
  fromPath: boolean;
}

/** The collection segment a produto path is addressed through. */
const SEGMENTO_PRODUTOS = 'produtos';

/**
 * Firestore's document-id ceiling. Same constant, same spelling as `asDocId`
 * in `apps/mercado-livre/lib/marketplace/notificacoes/notificacao.ts` — the
 * limit is 1500 BYTES and this counts CHARS, which is conservative for the
 * only direction that matters here.
 */
const MAX_DOC_ID_CHARS = 1500;

/**
 * Is this string addressable as a `produtos` document id?
 *
 * ⚠️ Deliberately NOT a shape check. Measured on staging, produto ids come in
 * at least four shapes: 20-char Firestore auto-ids (34 of 49), 64-char hex,
 * 70-char Mercado Livre-derived (`XMLB0000…vMLBMLB5125183715`) and kebab-case
 * fixtures (`dev-camiseta-pai`). A tidy "20 alphanumerics" rule would silently
 * refuse the IMPORTED produtos — the ones most likely to be chased by id in the
 * first place.
 *
 * So this refuses only what cannot BE a produto id: a `/`, `.`/`..`, the
 * `__…__` range Firestore reserves for itself, and anything past the backend's
 * 1500-byte ceiling.
 *
 * ⚠️ The separator is refused outright rather than by asking whether `doc()`
 * throws, because it throws for only HALF the bad cases. Measured against a
 * real Firestore and written up at `naoDocId`
 * (`apps/mercado-livre/lib/marketplace/core/linkRefs.ts`): `'a/b'` throws
 * (odd segment count), but `'a/b/c'` does NOT — it silently resolves to
 * `produtos/a/b/c`, a document two levels below the collection we meant, which
 * comes back as a puzzling miss instead of an error.
 *
 * ⚠️ The other three never throw at all: verified against the installed client
 * SDK, `.`, `..`, `__x__` and a 1600-character string all build a reference
 * without complaint, and only the BACKEND rejects them. They are refused here
 * because no produto can carry such an id — not because they would blow up.
 */
function idEnderecavel(id: string | undefined): id is string {
  if (!id) return false;
  if (id === '.' || id === '..') return false;
  if (/^__.*__$/.test(id)) return false;
  if (id.length > MAX_DOC_ID_CHARS) return false;
  return docIdSchema.safeParse(id).success;
}

/**
 * Read a search term as a produto document id, or decide it is not one.
 *
 * Accepts the bare id plus every path form an operator can plausibly copy: the
 * `/produtos/<id>` view URL, the `/produtos/<id>/editar` URL every row links
 * to, a fully qualified one carrying `?query` and `#hash`, and this repo's own
 * `documents/produtos/<id>` outer-ref string.
 *
 * ⚠️ The id is the segment AFTER `produtos`, never the LAST segment. Rows link
 * to `/produtos/<id>/editar`, so `idFromRef`/`parseRef` (`@delfrance/schemas`)
 * hand back `editar` — a term that parses cleanly, matches nothing, and reads
 * exactly like "that produto does not exist".
 *
 * ⚠️ A term containing WHITESPACE is refused outright. None of the 49 produto
 * ids on staging carries any, so the rule costs nothing — and it keeps
 * multi-word name searches, the common case, from paying for a document read
 * they could never satisfy.
 */
export function parseDocumentIdTerm(term: string): DocumentIdTerm | null {
  const trimmed = limparTermoBusca(term);
  if (trimmed === '' || /\s/.test(trimmed)) return null;

  // No slash: the term IS the candidate. Left unstripped on purpose — `?` and
  // `#` are legal inside a document id, and only a PATH can carry a query or a
  // fragment, so trimming them off a bare term would corrupt a real id.
  if (!trimmed.includes('/')) {
    return idEnderecavel(trimmed) ? { id: trimmed, fromPath: false } : null;
  }

  const caminho = trimmed.split('#')[0]!.split('?')[0]!;
  const segmentos = caminho.split('/').filter(Boolean);
  const posicao = segmentos.indexOf(SEGMENTO_PRODUTOS);
  if (posicao < 0) return null;

  const id = segmentos[posicao + 1];
  return idEnderecavel(id) ? { id, fromPath: true } : null;
}

/** Dedupe, cap, and report whether the cap threw anything away. */
function limitarIds(
  bruto: ReadonlyArray<string | null | undefined>,
  cap: number,
): { ids: string[]; truncated: boolean } {
  const unicos = new Set<string>();
  for (const id of bruto) if (id) unicos.add(id);
  const todos = [...unicos];
  // ⚠️ Dedupe BEFORE the cap. The same produto legitimately matches several of
  // the queries below (its SKU and its listing id), so capping the raw list
  // would both drop real matches and report a truncation that never happened.
  return { ids: todos.slice(0, cap), truncated: todos.length > cap };
}

export type EtapaIdentificador = 'codigo' | 'documento' | 'anuncio' | 'links';
export type EtapaProduto = EtapaIdentificador | 'prefixo' | 'texto' | 'trecho';

// A bare term can be a legacy SKU or document id regardless of its shape.
// These heuristics only change priority. Never normalize case or strip zeros.
export function etapasBuscaProduto(
  input: string,
  destino: 'catalogo' | 'seletor' = 'catalogo',
): EtapaProduto[] {
  const term = limparTermoBusca(input);
  if (!term) return [];
  const doc = parseDocumentIdTerm(term);
  if (doc?.fromPath) return ['documento'];
  const ml = parseMarketplaceIdTerm(term);
  if (ml && !ml.bareNumber) return ['anuncio'];
  const longId = /^[A-Za-z0-9]{20,}$/.test(term) && !/^\d+$/.test(term);
  const code = !/\s/.test(term) && /[0-9_./-]/.test(term);
  const steps: EtapaProduto[] = [];
  if (!code && !longId) steps.push('prefixo');
  if (longId) steps.push('documento');
  steps.push('codigo');
  // A hyphenated name can also be the parent's legacy document id. The
  // catalog targets one family, but pickers must offer its children too.
  const preferPrefix = destino === 'seletor' && code && !longId && !ml;
  if (preferPrefix) steps.push('prefixo');
  if (doc && !longId) steps.push('documento');
  if (code && !longId && !ml && !preferPrefix) steps.push('prefixo');
  steps.push('links');
  if (longId || ml) steps.push('prefixo');
  steps.push('texto', 'trecho');
  return steps;
}

export function filtroSkuProduto(input: string) {
  const value = limparTermoBusca(input);
  return etapasBuscaProduto(value)[0] === 'prefixo'
    ? { op: 'between' as const, value, valueTo: value + '\uf8ff' }
    : { op: 'eq' as const, value };
}

export interface ProdutoEncontrado {
  id: string;
  data: Produto;
}

export async function consultarProduto(
  db: Firestore,
  term: string,
  etapa: 'codigo' | 'documento',
  limit: number,
): Promise<ProdutoEncontrado[]> {
  if (etapa === 'documento') {
    const doc = parseDocumentIdTerm(term);
    if (!doc) return [];
    const snap = await getDoc(produtoCollection.docRef(db, {}, doc.id)).catch((err: unknown) => {
      // Only a speculative offline point miss may fall through to cached queries.
      if (!doc.fromPath && err instanceof FirebaseError && err.code === 'unavailable') return null;
      throw err;
    });
    return snap?.exists() ? [{ id: snap.id, data: snap.data() }] : [];
  }
  // The equality must read the CLEANED term: an invisible character left in
  // would make `sku == term` miss a code that looks identical on screen.
  const codigo = limparTermoBusca(term);
  const fields = gtinFiscal(codigo) ? ['gtin', 'sku'] : ['sku'];
  const matches = await Promise.all(
    fields.map(async (field) => {
      const snap = await getDocs(
        buildQuery(produtoCollection.ref(db, {}), [
          whereEqual(field, codigo),
          limitConstraint(limit),
        ]),
      );
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    }),
  );
  return matches.flat();
}

/** Resolve one marketplace stage. Pickers can select a child directly. */
export async function consultarVinculos(
  db: Firestore,
  term: string,
  etapa: 'anuncio' | 'links',
  limit: number,
  parents: boolean,
) {
  const codigo = limparTermoBusca(term);
  const item = parseMarketplaceIdTerm(codigo);
  const pml = groupQuery(db, 'produtoMercadoLivre', produtoMercadoLivreLinkCollection.converter);
  const variacao = groupQuery(
    db,
    'variacaoMercadoLivre',
    variacaoMercadoLivreLinkCollection.converter,
  );
  const semOuterRef: string[] = [];
  const consultas: Promise<(string | undefined)[]>[] = [];
  function buscar(field: string, variationField: string, value: string | string[]) {
    if (typeof value !== 'string') {
      buscarCandidatos(field, variationField, value);
      return;
    }
    consultas.push(
      getDocs(buildQuery(pml, [whereEqual(field, value), limitConstraint(limit)])).then((snap) =>
        snap.docs.map((d) => d.ref.parent.parent?.id),
      ),
    );
    buscarVariacao(whereEqual(variationField, value));
  }
  function buscarVariacao(filter: ReturnType<typeof whereEqual>) {
    consultas.push(
      getDocs(buildQuery(variacao, [filter, limitConstraint(limit)])).then((snap) =>
        snap.docs.map((d) => idDaVariacao(d.ref, () => d.data().produtoMercadoLivreOuterRef)),
      ),
    );
  }
  /**
   * An item id is looked up under EVERY site prefix it could carry — an `in`,
   * and on Firestore Enterprise a Listen `in` walks the whole collection group
   * whatever index exists (see `lookupByValue`). So these two run as one-shot
   * pipelines; the `==` lookups above stay Listens, rescued by their
   * `(field, __name__)` indexes.
   */
  function buscarCandidatos(field: string, variationField: string, candidates: string[]) {
    consultas.push(
      lookupByValue(db, {
        source: { group: 'produtoMercadoLivre', handle: produtoMercadoLivreLinkCollection },
        where: { field, op: 'in', value: candidates },
        limit,
      }).then((rows) => rows.map((r) => r.ref.parent.parent?.id)),
      lookupByValue(db, {
        source: { group: 'variacaoMercadoLivre', handle: variacaoMercadoLivreLinkCollection },
        where: { field: variationField, op: 'in', value: candidates },
        limit,
      }).then((rows) =>
        rows.map((r) => idDaVariacao(r.ref, () => r.data.produtoMercadoLivreOuterRef)),
      ),
    );
  }
  /**
   * A variation link lives under the CHILD; with `parents` its outer ref names
   * the anchor. The ref is read only then — a picker never needs the data.
   */
  function idDaVariacao(
    ref: { parent: { parent: { id: string } | null } },
    lerOuterRef: () => unknown,
  ) {
    const child = ref.parent.parent?.id;
    if (!parents) return child;
    const anchor = parseProdutoMercadoLivreOuterRef(lerOuterRef());
    if (!anchor && child) semOuterRef.push(child);
    return anchor?.produtoId;
  }
  if (etapa === 'links') buscar('sku', 'sku', codigo);
  if (item) {
    const id = item.candidates[0]!;
    if (id.startsWith('MLBU')) buscar('userProductId', 'userProductId', id);
    else buscar('id', 'itemId', item.candidates);
    if (item.variationId !== null) buscarVariacao(whereEqual('id', item.variationId));
  }
  const ids = (await Promise.all(consultas)).flat();
  if (semOuterRef.length) {
    const filhos = await getDocsByIds(db, produtoCollection, semOuterRef.slice(0, limit));
    for (const [id, filho] of filhos) ids.push(filho.paiId ?? id);
  }
  return ids.filter((id): id is string => !!id);
}

export async function resolverEtapaProduto(
  db: Firestore,
  term: string,
  etapa: EtapaIdentificador,
  cap = MAX_PRODUTOS_BUSCA,
): Promise<SearchIdResolution> {
  const ids =
    etapa === 'codigo' || etapa === 'documento'
      ? (await consultarProduto(db, term, etapa, cap + 1)).map((row) => row.data.paiId ?? row.id)
      : await consultarVinculos(db, term, etapa, cap + 1, true);
  return limitarIds(ids, cap);
}
