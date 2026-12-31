import { docIdSchema } from '../../shared/outerRef';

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
   * The bare number as a NUMBER — the listing id of a channel whose ids are
   * plain integers (Shopee's `prodshopee.item_id`). Only a bare-number term can
   * be one, and `null` past 2^53 for the same silent-rounding reason as
   * {@link variationId}.
   *
   * ⚠️ Numerically the same value as `variationId` today, deliberately a field
   * of its own: the two name different documents in different channels, and a
   * future change to what counts as an ML variation id must not quietly change
   * which Shopee listings a search finds.
   */
  numeroItem: number | null;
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
      numeroItem: null,
      bareNumber: false,
    };
  }

  const digitos = RE_SO_DIGITOS.exec(trimmed)?.[1];
  if (digitos && digitos.length >= MIN_DIGITOS_ID) {
    const asNumber = Number(digitos);
    // ⚠️ Guard the precision boundary rather than trusting `Number`: past
    // 2^53 the parse rounds SILENTLY, and the rounded value would query an
    // id that exists but is not the one the operator typed.
    const numero = Number.isSafeInteger(asNumber) ? asNumber : null;
    return {
      bareNumber: true,
      candidates: SITES_PARA_NUMERO.map((site) => `${site}${digitos}`),
      variationId: numero,
      numeroItem: numero,
    };
  }

  return null;
}

/**
 * An Amazon ASIN: `B0` plus eight letters or digits, the shape of every
 * non-book ASIN. A leading `#` is tolerated like everywhere in this module.
 *
 * ⚠️ ISBN-style ASINs (ten digits) are deliberately NOT matched: a bare number
 * is already a SKU, a GTIN and a Shopee/ML id candidate, and a book catalogue
 * is not what this seller lists.
 */
const RE_ASIN = /^#?(B0[A-Z0-9]{8})$/i;

/**
 * Read a search term as an Amazon ASIN, upper-cased the way SP-API stores it
 * (`prodAmazon.asin`), or `null`.
 *
 * Anchored to the WHOLE term, so a nome that contains an ASIN stays a nome.
 * ⚠️ Claiming a term here never makes its miss final: an ASIN-shaped string is
 * also a plausible SKU, so {@link etapasBuscaProduto} keeps it in the ordinary
 * (`links`) stage rather than the final `anuncio` one.
 */
export function parseAsinTerm(term: string): string | null {
  const asin = RE_ASIN.exec(limparTermoBusca(term))?.[1];
  return asin ? asin.toUpperCase() : null;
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

/**
 * Characters the search DSL treats as OPERATORS, replaced with spaces so a term
 * an operator typed is read as words rather than as syntax.
 *
 * ⚠️ The term is PARSED, which is the trap: `-` negates, so `Porta-lápis` asks
 * the engine for "Porta, but NOT lápis", and the empty result that can follow is
 * indistinguishable from "nothing matched".
 *
 * ⚠️ And the obvious fix is wrong. Quoting the whole term neutralises the
 * operators, but measured on staging it ALSO suppresses the analyzer: `cerâmicas`
 * returns 3 rows unquoted and 0 quoted, and `Leao` reaches `Leão` unquoted and
 * nothing quoted. So quoting trades a parse failure for a matching failure, and
 * this strips instead.
 */
const DSL_OPERATOR_CHARS = /["()+:~^*?-]/g;

/**
 * Turn raw operator input into a search-DSL string, or `undefined` when nothing
 * searchable survives.
 *
 * Deliberately blunt: every operator character goes, including an INFIX hyphen
 * that measurement suggests is harmless (`Porta-lápis` reached its document raw
 * and sanitised alike, 1 row each). One word is not a grammar, and the
 * conservative strip costs nothing on the evidence available — where a leading
 * `-` on a token is documented negation and silently empties the result.
 *
 * ⚠️ It folds, so it decides which two terms are the SAME query. What it must
 * NOT fold is the analyzer's job: `Camiseta` and `Camisetas` come out distinct
 * here, and stemming is what relates them at query time.
 */
export function sanitizeSearchDsl(term: string): string | undefined {
  const limpo = term.replace(DSL_OPERATOR_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return limpo === '' ? undefined : limpo;
}
