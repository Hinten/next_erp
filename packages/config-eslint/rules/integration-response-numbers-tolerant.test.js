// Repo-state guard: no numeric field in a channel integration's RESPONSE schemas
// may be a bare `z.number()`.
//
// ## What broke in production
//
// On 2026-08-21 `GET /collections/174034247387` answered with `order_id` quoted
// (`"2000018052464608"`) while `id` stayed a JSON number. `types.ts` declared both
// `z.number().int()`, so Zod rejected the WHOLE body, the pagamento never
// imported, the pedido stuck at `emProcessamento`, and Cloud Tasks retried the
// identical request until the notification parked (#1087). `wireNumber()` /
// `wireInt()` in `@delfrance/core/wire` accept both shapes without ever inventing
// a value.
//
// ⚠️ The blast radius was out of all proportion to the field: `order_id` is only a
// FALLBACK for the order key. `parseOk` validates the whole body before any caller
// reads a field, so ONE mistyped field costs the entire resource.
//
// ## Why it is invisible when violated
//
// Adding a field to `types.ts` as `z.number()` is a one-line, obviously-correct
// diff. Nothing fails: not tsc (the inferred OUTPUT type is identical), not
// ESLint, not the unit tests — every fixture in these packages is hand-written with
// JSON numbers, because that is what the providers' docs show. The defect only
// appears the day the provider quotes THAT field, on a real seller's real order, as
// a parked notification. A revert is equally invisible: `z.number()` is what the
// rest of the world's Zod looks like, so removing the helper reads as a cleanup.
//
// ## Why a test rather than an ESLint rule
//
// A rule would have to decide, per member expression, whether a `z.number()` is
// (a) a tolerated union operand, (b) inside the module that DEFINES the tolerance,
// or (c) in a package where strictness is correct — `packages/schemas` write
// validators must reject a quoted number, and `apps/nfe`'s `z.coerce.number()` on
// a `?dpi=` query param is right. All three are FILE-SCOPED facts, which a rule
// (one file at a time, no repo context) cannot express and a pathspec states in
// three lines. Failing this test fails CI exactly like a lint error would — the
// same reasoning as `env-example-location.test.js`.
//
// ## What it cannot catch
//
// 1. It is LINE-BASED, so `z\n  .number()` is invisible. Prettier (printWidth 100)
//    never breaks a chain this short and `pnpm format:check` gates CI, so this is
//    not reachable in practice — but a hand-broken chain would escape.
// 2. It does not look INSIDE `z.union([...])`, so a money field hiding in one stays
//    uncoerced. `mlShipmentPaymentSchema.amount` is exactly that case today.
// 3. It does not reach the channel APPS — `apps/mercado-livre` and
//    `apps/mercado-pago`, whose only provider-inbound numeric schemas are the
//    notification wire payloads, already tolerant via the shared `asInt`/`asMillis`
//    pre-parse in `@delfrance/data/admin/notifications`.
// 4. It does not scan `packages/core`, which is where the tolerance is DEFINED and
//    therefore the one place a bare `z.number()` is correct.
// 5. ⚠️ It CANNOT tell a request schema from a response one, and one scanned file
//    holds both. `mercado-livre/src/mapping/` builds outbound REQUEST payloads (as
//    plain objects, no schema), and `freight-br/src/melhor-envio/types.ts` declares
//    real request SCHEMAS — `dimensionsWeightSchema`, `calculateRequestSchema`,
//    `cartInsertRequestSchema` — beside its response ones (and
//    `mercado-pago/src/requests.ts` is a file of NOTHING BUT request schemas, kept
//    apart from its tolerant `types.ts` for exactly this reason). For a request shape
//    strictness is CORRECT: we must not coerce a stringified number on the way OUT.
//    Those trees are still scanned deliberately — a response schema quietly added
//    there would otherwise escape in silence, which is the worse failure — so the
//    FIX text names the case and `ALLOWED_STRICT` absorbs each one as a reviewed,
//    path-scoped edit with its reason.
// 6. Melhor Envio's MONEY is a third answer the guard cannot police at all:
//    `price` / `custom_price` / `discount` are `z.union([z.string(), z.number()])`
//    because ME types them by ENDPOINT (strings in `calculate`, numbers in the cart
//    201), and the union spelling is skipped below. `parseMePrice` is the one place
//    they are read.
// 7. ⚠️ It deliberately does NOT scan the browser wire schemas added alongside
//    it — `apps/web/lib/*/wire.ts`, `apps/web/lib/{mercado-pago,whatsapp}/client.ts`,
//    `packages/integrations/nfe/src/http-provider/client.ts`. Extending the
//    pathspec there looks like closing a gap and would instead break a
//    deliberate design.
//
//    This guard's premise is that EVERY numeric field in a scanned file came
//    from a provider. That holds for the three packages above, which describe
//    provider responses and nothing else. It is false for the browser clients:
//    those describe OUR OWN backends' answers, which mix a few forwarded
//    provider ids (an ML user id, an MP collector id, a claim id — those DO use
//    `wireInt()`) with counters, timestamps and echoed request fields that
//    apps/mercado-livre and apps/nfe computed themselves. A string in one of
//    those is our own serialisation bug, and tolerating it hides exactly what
//    should be loud. The NF-e client is the sharpest case: SEFAZ sends its own
//    values as STRINGS (`cStat`, `nProt`), so every number in those shapes is
//    ours by construction. See the rule-3 block at the top of
//    `apps/web/lib/mercado-livre/wire.ts`.
import { describe, expect, it } from 'vitest';

import { gitGrep } from './lib/repo-scan.js';

/**
 * Every channel integration package whose `src/` holds provider RESPONSE schemas.
 *
 * ⚠️ The `:(glob)` prefix and the `**` go together. Git has two pathspec dialects
 * that disagree about `/`: under `:(glob)` a single `*` does NOT cross a slash, so
 * `:(glob)…/src/*.ts` silently returns 9 files and misses `src/ai/` and
 * `src/mapping/` entirely — while `:(glob)…/src/**` returns all 22. (The DEFAULT
 * dialect runs without `WM_PATHNAME`, where a bare `src/*.ts` does cross and also
 * returns 22.) Either spelling works; mixing them is what silently shrinks the
 * scan. The per-file anchors below are what catch it if this drifts.
 *
 * No exclusion is needed for the module that DEFINES the tolerance: it lives in
 * `packages/core/src/wire/`, outside every pathspec here.
 */
const PATHSPECS = [
  ':(glob)packages/integrations/mercado-livre/src/**/*.ts',
  ':(glob)packages/integrations/mercado-pago/src/**/*.ts',
  ':(glob)packages/integrations/freight-br/src/**/*.ts',
  ':(glob)packages/integrations/shopee/src/**/*.ts',
  ':(glob)packages/integrations/loja-integrada/src/**/*.ts',
  ':(glob)packages/integrations/amazon-sp-api/src/**/*.ts',
];

/** Both bans in ONE spawn — `git grep` ORs its `-e` patterns. */
const PATTERNS = ['z\\.number\\(', 'z\\.coerce\\.number'];

/**
 * `//`, `/*`, or a jsdoc continuation `*`.
 *
 * ⚠️ Not optional. `types.ts` writes `` `z.number()` `` in PROSE — the docstring
 * explaining why `mlMissedFeedSchema` keeps its unions. A guard that reports its
 * own rationale as a violation is a guard people learn to ignore.
 */
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

/**
 * The older, per-field tolerance idiom, in either operand order. Left alone on
 * purpose: these are not all numeric — `mlShipmentAddressSchema.street_number`
 * carries `'S/N'` and `'123-A'` on real Brazilian addresses — and the id ones
 * exist because every consumer compares them as STRINGS.
 */
const UNION_LINE = /z\.union\(\[/;

/**
 * Source lines allowed to keep a strict `z.number()`, keyed by file and then by
 * the exact source line, each mapped to its reason.
 *
 * ⚠️ Keyed by PATH for the same reason the anchor below is: a line text alone is
 * not an identity across near-identical packages, and a carve-out that leaks to a
 * file nobody reviewed it for is a hole. `width: z.number(),` is correct in a
 * Melhor Envio REQUEST body and would be a defect in a response schema.
 *
 * A flat map would make a carve-out written for ONE package exempt an
 * identically-spelled line in a sibling, and its staleness check would stay
 * green as long as *either* package still had the line. An assertion running
 * over an empty set and an exemption applying to a file nobody reviewed it for
 * are the same bug.
 *
 * Every entry here is a shape this ERP **SENDS**. Tolerance is the wrong
 * direction outbound: accepting a stringified number would mean forwarding one,
 * and the provider answers a bad body with an opaque 4xx. The staleness test
 * below stops the list rotting into decoration once a field is renamed.
 *
 * @type {Record<string, Record<string, string>>}
 */
const ALLOWED_STRICT = {
  'packages/integrations/freight-br/src/melhor-envio/incidente.ts': {
    'const numeroPedido = z.number();':
      'REQUEST — quantities, dimensions, ids and prices entered by the operator must be JSON numbers.',
  },
  'packages/integrations/freight-br/src/melhor-envio/types.ts': {
    // `dimensionsWeightSchema` — the volume we SEND on `shipment/calculate` and
    // on the cart insert, built by `normalizeVolume` from the pedido's own
    // numbers. Nothing outside the package ever feeds it a provider value.
    'width: z.number(),': 'REQUEST — outbound volume (dimensionsWeightSchema)',
    'height: z.number(),': 'REQUEST — outbound volume (dimensionsWeightSchema)',
    'length: z.number(),': 'REQUEST — outbound volume (dimensionsWeightSchema)',
    'weight: z.number(),': 'REQUEST — outbound volume (dimensionsWeightSchema)',
    'insurance_value: z.number().optional(),':
      'REQUEST — declared value we send on shipment/calculate',
    'service: z.number(),': 'REQUEST — the carrier service id we send on the cart insert',
  },
  // Mercado Pago (#367): `requests.ts` holds the STRICT schemas of the preference
  // body we SEND (`z.strictObject`; `api.ts` validates it before `fetch`). It is
  // the only file in the package where strictness is the right direction, and it
  // is a separate file BECAUSE `types.ts` must stay response-only and tolerant.
  // ⚠️ Each carve-out is keyed on the exact trimmed source line, and the field
  // declarations sit on ONE short line each so Prettier never wraps them: a
  // wrapped chain (`z\n  .number()`) would go invisible to this LINE-BASED scan
  // and leave the entry below STALE.
  'packages/integrations/mercado-pago/src/requests.ts': {
    'const reaisPositivos = z.number().positive();':
      'REQUEST — the item unit_price we SEND (refined to at most two decimals)',
    'const inteiroDeParcelas = z.number().int().min(1).max(PARCELAS_MP_MAXIMAS);':
      'REQUEST — payment_methods.installments, the most instalments the payer may choose',
  },
  // No `shopee` entry, deliberately: that package declares RESPONSE shapes only
  // (its outbound bodies are plain objects built in `oauth.ts`, with no schema),
  // so there is nothing there for which strictness would be the right direction.
  // ⚠️ Step 11 kept that true: its `Shopee*Request` bodies are plain TypeScript
  // interfaces in `api.ts`, so a Zod one would need an entry here to stay strict.
  // Loja Integrada (master-plan steps 11, 12 and 13): `rotasEscrita.ts` holds the
  // STRICT schemas of every body its write client may SEND — the status
  // write-back's `{objeto}` and `{codigo}` (strings only), the stock write's
  // `{gerenciado, quantidade, situacao_em_estoque, situacao_sem_estoque}`, the
  // price write's `{cheio, custo?, promocional, sob_consulta}`, and the product
  // and photo bodies. Its REQUEST numbers are the stock `quantidade`, the price
  // (`cheio` and a positive `promocional`, refined to at most two decimals), the
  // store's own custo echoed back, a product's weight, and its whole numbers (the
  // sizes and a photo's position, each derived from one declaration). Strict is
  // the right direction there: a quoted `'3'` must be refused, never forwarded,
  // and the request core serialises the schema's OUTPUT, so each number goes out
  // unquoted. The two situações, the clear's `0` and the main photo's position
  // are `z.literal`s, so they need no entry. ⚠️ Keyed on the exact trimmed line:
  // keep each declaration on ONE short line (a Prettier wrap would leave its
  // entry STALE).
  'packages/integrations/loja-integrada/src/rotasEscrita.ts': {
    'const QUANTIDADE_ESTOQUE_ESCRITA = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);':
      'REQUEST — the stock quantity we SEND on PUT /v1/produto_estoque/{id}',
    'const REAIS_PRECO_ESCRITA = z.number().positive();':
      'REQUEST — the price (cheio, a positive promocional) we SEND on PUT /v1/produto_preco/{id}',
    'const CUSTO_ECO_ESCRITA = z.number().min(0);':
      'REQUEST — the store’s own custo we ECHO on PUT /v1/produto_preco/{id}',
    'const PESO_KG_ESCRITA = z.number().min(0);':
      'REQUEST — a product’s weight we SEND on POST /v1/produto and PUT /v1/produto/{id}',
    'const INTEIRO_PRODUTO_ESCRITA = z.number().int().min(0);':
      'REQUEST — a product’s sizes and a photo’s position we SEND on the product and photo writes',
  },
  // No `amazon-sp-api` entry either. It has a GET client and ONE write client
  // (Delivery, Tokens, Easy Ship, Listings and Feeds), and no outbound body is a
  // Zod schema: the LWA token POST is a form-encoded `URLSearchParams` of
  // strings, `submitInvoice`'s body is a `JSON.stringify` of five NAMED string
  // keys (`entrega.ts`), and the RDT mint's, the Easy Ship bulk's, the listings
  // stock patch's (a quantity checked with `Number.isSafeInteger`, no schema) and
  // the two feed submissions' bodies are a `JSON.stringify` of named keys too
  // (`tokens.ts`, `easyShip.ts`, `listings.ts`, `feeds.ts`), as is the feed
  // document itself. Every RESPONSE number reads through `wireInt()` (or, for an
  // order line's `measurement.value`, `wireNumber()`) — the RDT's `expiresIn`, a
  // listing's `quantity`, a search's `numberOfResults`, a processing report's
  // `messageId` and five summary counts among them — so the ban above holds
  // there with no carve-out. If a later write step brings a Zod request
  // body, that step adds its first entry.
};

/**
 * Lines that must still be found by the scan, keyed by the file they live in.
 *
 * ⚠️ Anti-vacuity anchor, and the KEY is the load-bearing half. Every other
 * assertion here expects `[]`, which passes just as happily when the scan is
 * BROKEN — a mistyped pathspec, an exclusion that swallows the tree, a `git grep`
 * that matched nothing — as when the tree is clean.
 *
 * ⚠️ A FLAT list of lines does not survive a second package. The channels are
 * near-identical, so `expires_in: wireNumber(),` and
 * `transaction_amount: wireNumber().nullable().optional(),` occur in more than one
 * `types.ts` — a flat anchor would be satisfied by whichever package still matches,
 * and a pathspec that silently stopped reaching the OTHER one would look green
 * while its "has no bare z.number()" assertion ran over an empty set. Keying by
 * path means every listed file must be reached in its own right.
 */
const KNOWN_TOLERANT_LINES = {
  'packages/integrations/mercado-livre/src/types.ts': [
    'expires_in: wireNumber(),',
    'transaction_amount: wireNumber().nullable().optional(),',
    'total_paid_amount: wireNumber().nullable().optional(),',
    'resource_id: wireInt(),',
  ],
  // ⚠️ Two of these four lines are IDENTICAL to Mercado Livre's above. That is
  // the point: the packages are near-copies, so only the KEY distinguishes
  // "Mercado Pago is still being scanned" from "some file somewhere still has
  // this line". Spread from the token block to the payment block.
  'packages/integrations/mercado-pago/src/types.ts': [
    'expires_in: wireNumber(),',
    'user_id: wireInt().nullable().optional(),',
    'transaction_amount: wireNumber().nullable().optional(),',
    'marketplace_fee: wireNumber().nullable().optional(),',
  ],
  // ⚠️ Melhor Envio is the file that mixes DIRECTIONS, and this anchor carries
  // the one claim nothing else here can: that its RESPONSE half stayed
  // converted. The staleness test cannot see that — it only ever looks at lines
  // still spelled `z.number()`.
  //
  // Its request half needs no anchor and never did: `present` is keyed by path,
  // so a pathspec that stops matching this file makes `present.get(path)`
  // undefined and reports all six carve-outs STALE. Loud, not quiet. (An earlier
  // revision of this comment claimed the opposite; it was measured and is wrong.
  // Left corrected rather than deleted, because "it would go quiet otherwise" is
  // exactly the argument someone would later use to delete this anchor.)
  'packages/integrations/freight-br/src/melhor-envio/types.ts': [
    'expires_in: wireNumber(),',
    'balance: wireNumber().nullable().optional(),',
    'delivery_time: wireNumber().nullable().optional(),',
  ],
  // Shopee. ⚠️ The anchor exists BECAUSE the package has no `ALLOWED_STRICT`
  // entry: it declares response shapes only, so the staleness test below (which
  // reports a carve-out whose file stopped matching) has nothing to say about
  // it. Without these three lines a mistyped `shopee` pathspec would leave the
  // "no bare z.number()" assertion running over an empty set, green forever.
  'packages/integrations/shopee/src/types.ts': [
    'expire_in: wireInt(),',
    'shop_id: wireInt(),',
    'auth_time: wireInt(),',
  ],
  // Loja Integrada. Its `ALLOWED_STRICT` entries (the request numbers of
  // `rotasEscrita.ts`) already report STALE if the pathspec stops
  // reaching that file, but they say nothing about `types.ts`: these three lines
  // are what keep a pathspec that stopped reaching the RESPONSE schemas from
  // leaving the "no bare z.number()" assertion running over an empty set. ⚠️ The
  // pathspec reaches EVERY file under `src/`, not only `types.ts` — the package
  // keeps Zod numbers out of the rest (`maxPaginas` and the `meta.next` offset
  // are checked with `Number.isSafeInteger`, the stock page size and the path
  // ids likewise), so any hit elsewhere is a real offender.
  'packages/integrations/loja-integrada/src/types.ts': [
    'limit: wireInt(),',
    'offset: wireInt(),',
    'id: wireInt(),',
  ],
  // Amazon SP-API. ⚠️ Same reason as Shopee and Loja Integrada: no
  // `ALLOWED_STRICT` entry (response shapes only), so this line is what keeps a
  // mistyped `amazon-sp-api` pathspec from leaving the "no bare z.number()"
  // assertion running over an empty set. It is one of the package's Zod numbers
  // (each a tolerant `wireInt()` or `wireNumber()`, see the `ALLOWED_STRICT`
  // paragraph above) — the rate-limit header is read with `parseWireDecimal`,
  // never Zod — and the pathspec reaches EVERY file under `src/`, so any hit
  // elsewhere is a real offender. ⚠️ The text differs from ML/MP/ME's
  // `expires_in: wireNumber(),` (LWA's lifetime is whole seconds, so
  // `wireInt`); the per-path KEY is what makes it this package's anchor either
  // way.
  'packages/integrations/amazon-sp-api/src/types.ts': ['expires_in: wireInt(),'],
};

/** Well below the 75 + 13 + 10 the three sweeps converted — a rot detector, not a spec. */
const TOLERANT_FLOOR = 85;

const FIX = [
  'Fix: use `wireNumber()` — or `wireInt()` where the field carried `.int()` — from',
  '`@delfrance/core/wire`, keeping every modifier in the same order:',
  '',
  '    price: z.number().nullable().optional()          ->  wireNumber().nullable().optional()',
  '    id:    z.number().int()                          ->  wireInt()',
  '    total: z.number().int().nullable().default(null) ->  wireInt().nullable().default(null)',
  '',
  "`z.coerce.number()` is NOT the fix: it reads '' and null as 0 and true as 1, and",
  'these are money fields.',
  '',
  'Do NOT add a per-channel copy of the coercer. The rule lives in',
  '`packages/core/src/wire/` precisely because the same payment resource drifted',
  'through two different providers (#1087, #1251) and a second copy drifts (#810).',
  '',
  'Is your schema validating something we SEND rather than something the provider',
  'sends us? Then tolerance is the WRONG direction and none of the above applies — a',
  'request shape should reject a stringified number, not coerce it. Add its exact',
  'source line to ALLOWED_STRICT in this file, UNDER ITS FILE PATH, with that as',
  'the reason — the map is Record<path, Record<sourceLine, reason>>, so a carve-out',
  'excuses that line in that file only and never the same text in a sibling package.',
].join('\n');

/** `path:line:text` triples, left in git's own order because they feed a message. */
function scan(patterns) {
  return gitGrep({ patterns, pathspecs: PATHSPECS, mode: 'extended', list: false });
}

/** `'a/b.ts:12:  x: z.number(),'` -> `'  x: z.number(),'` */
function textOf(hit) {
  return hit.replace(/^[^:]+:\d+:/, '');
}

/** `'a/b.ts:12:  x: z.number(),'` -> `'a/b.ts'` (git always emits forward slashes) */
function pathOf(hit) {
  return hit.slice(0, hit.indexOf(':'));
}

/**
 * Is this exact source line carved out for THIS file?
 *
 * ⚠️ Looked up under the path, never as a flat membership test — a carve-out
 * excuses one line in one file, not that text everywhere.
 *
 * ⚠️ Split out, rather than made a defaulted parameter of `isOffender`, so the
 * self-test can drive it with a synthetic NON-empty map (the real one ships
 * empty, which would make a path-keying assertion vacuous) WITHOUT putting an
 * optional second parameter on a function that is passed to `.filter()`.
 * `Array.prototype.filter` calls its callback with `(element, index, array)`, so
 * `\`.filter(isOffender)\`` would have bound the INDEX to that parameter and
 * silently excused nothing — invisible while the map is empty, and a hole the
 * day it is not.
 */
function isExcused(path, text, allowed) {
  return text.trim() in (allowed[path] ?? {});
}

function isOffender(hit) {
  const text = textOf(hit);
  if (COMMENT_LINE.test(text)) return false;
  if (UNION_LINE.test(text)) return false;
  return !isExcused(pathOf(hit), text, ALLOWED_STRICT);
}

describe('channel response schemas tolerate a quoted number', () => {
  it('the scan actually reaches every schema file', () => {
    const hits = scan(['wireNumber\\(', 'wireInt\\(']);
    const byPath = new Map();
    for (const hit of hits) {
      const path = pathOf(hit);
      if (!byPath.has(path)) byPath.set(path, new Set());
      byPath.get(path).add(textOf(hit).trim());
    }

    const missing = Object.entries(KNOWN_TOLERANT_LINES).flatMap(([path, lines]) =>
      lines.filter((l) => !byPath.get(path)?.has(l)).map((l) => `${path}: ${l}`),
    );
    expect(
      missing,
      [
        'These lines were not found by the git pathspec, in the file that must contain',
        'them. Either the sweep was reverted, or the pathspec stopped matching that',
        'package — in which case every other assertion in this file is passing over an',
        'empty set for it:',
        ...missing.map((l) => `  - ${l}`),
      ].join('\n'),
    ).toEqual([]);
    expect(
      hits.length,
      `Only ${String(hits.length)} wireNumber()/wireInt() call sites found; the sweeps converted 75 (ML) + 13 (MP).`,
    ).toBeGreaterThanOrEqual(TOLERANT_FLOOR);
  });

  it('has no bare `z.number()` and no `z.coerce.number()`', () => {
    const offenders = scan(PATTERNS).filter(isOffender);
    expect(
      offenders,
      [
        'A quoted number from a provider must not fail the parse of a whole resource.',
        'When `GET /collections/{id}` sent one, the payment never imported, the pedido',
        'stuck at `emProcessamento`, and Cloud Tasks retried identically until the',
        'notification parked (#1087). Offending lines:',
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('has no STALE ALLOWED_STRICT entry', () => {
    const present = new Map();
    for (const hit of scan(PATTERNS)) {
      const path = pathOf(hit);
      if (!present.has(path)) present.set(path, new Set());
      present.get(path).add(textOf(hit).trim());
    }
    // ⚠️ Matched per FILE, not against the union: a carve-out must not be kept
    // alive by an identically-spelled line in a package it was never written for.
    const stale = Object.entries(ALLOWED_STRICT).flatMap(([path, lines]) =>
      Object.keys(lines)
        .filter((l) => !present.get(path)?.has(l))
        .map((l) => `${path}: ${l}`),
    );
    expect(
      stale,
      [
        'These ALLOWED_STRICT entries match no line any more, in the file they were',
        'written for — the field was renamed, deleted, or already converted. Remove',
        'them, so the carve-out list keeps being read as current rather than as',
        'decoration:',
        ...stale.map((l) => `  - ${l}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ classifies prose, unions and real declarations correctly', () => {
    // Self-test with synthetic strings — a positive AND a negative control — so the
    // scanner cannot rot into matching nothing while still reporting green. The
    // first case is REAL: it is the `mlMissedFeedSchema` docstring in `types.ts`.
    const prose = ' *    to `z.number()` here would fail the parse for the whole page; the single';
    const union = '    street_number: z.union([z.number(), z.string()]).nullable().optional(),';
    const unionReversed = '    id: z.union([z.string(), z.number()]).nullable().default(null),';
    const bare = '    transaction_amount: z.number().nullable().optional(),';
    const coerced = '    dpi: z.coerce.number().int().min(150),';
    const fixed = '    transaction_amount: wireNumber().nullable().optional(),';

    expect(isOffender(`p.ts:1:${prose}`)).toBe(false);
    expect(isOffender(`p.ts:2:${union}`)).toBe(false);
    expect(isOffender(`p.ts:3:${unionReversed}`)).toBe(false);
    expect(isOffender(`p.ts:4:${bare}`)).toBe(true);
    expect(isOffender(`p.ts:5:${coerced}`)).toBe(true);

    // ⚠️ ALLOWED_STRICT is keyed by path, and this is the control for that. The
    // SAME line is excused in the Melhor Envio request bodies and an offence
    // anywhere else — a flat carve-out list would have answered `false` twice.
    const me = 'packages/integrations/freight-br/src/melhor-envio/types.ts';
    expect(isOffender(`${me}:59:  width: z.number(),`)).toBe(false);
    expect(
      isOffender(`packages/integrations/mercado-pago/src/types.ts:59:  width: z.number(),`),
    ).toBe(true);

    // Prove the PATTERNS themselves, not just the filter: a converted line must
    // never even reach `isOffender`.
    expect(PATTERNS.some((p) => new RegExp(p).test(fixed))).toBe(false);
    expect(PATTERNS.some((p) => new RegExp(p).test(bare))).toBe(true);
    expect(PATTERNS.some((p) => new RegExp(p).test(coerced))).toBe(true);
  });

  it('⚠️ an ALLOWED_STRICT carve-out excuses ONE file, not that line everywhere', () => {
    // The control for the path-keying, driven with a synthetic map because the
    // real one ships empty — which would make this assertion vacuous.
    //
    // The two lookups below are the SAME source line in two different files.
    // That is the realistic case, not a contrived one: the channel packages are
    // near-copies, so a request-shaped carve-out in one would silently exempt a
    // response field of the same name in another. A flat map answers `true`
    // twice here; keyed by path it answers true, then false.
    const carved = {
      'packages/integrations/freight-br/src/melhor-envio/types.ts': {
        'width: z.number(),': 'REQUEST — outbound volume, tolerance is the wrong direction',
      },
    };
    const line = '  width: z.number(),';

    expect(
      isExcused('packages/integrations/freight-br/src/melhor-envio/types.ts', line, carved),
    ).toBe(true);
    expect(isExcused('packages/integrations/mercado-pago/src/types.ts', line, carved)).toBe(false);
  });

  it('⚠️ every ALLOWED_STRICT entry survives the REAL `.filter(isOffender)` call', () => {
    // ⛔ The control the lookup test above cannot give, and the reason it is
    // written through `.filter` rather than by calling `isOffender(hit)`.
    //
    // `Array.prototype.filter` invokes its callback as `(element, index, array)`.
    // Give `isOffender` an optional second parameter — say, to make the carve-out
    // map injectable for a test — and `.filter(isOffender)` silently binds the
    // INDEX to it, so nothing is ever excused. That version passes every
    // assertion that calls the helper directly, and it is invisible for exactly
    // as long as `ALLOWED_STRICT` is empty. It cost this stack a red suite the
    // first time the map gained entries.
    //
    // So: build the offender list the way production does, then assert no
    // carved-out line is in it. Vacuous while the map is empty, load-bearing the
    // moment it is not.
    const offenders = new Set(scan(PATTERNS).filter(isOffender));
    const notHonoured = Object.entries(ALLOWED_STRICT).flatMap(([path, lines]) =>
      Object.keys(lines).flatMap((l) =>
        [...offenders].filter((h) => pathOf(h) === path && textOf(h).trim() === l),
      ),
    );
    expect(
      notHonoured,
      [
        'These lines are listed in ALLOWED_STRICT but the real scan still reports them',
        'as offenders, so the carve-out is not reaching `isOffender` at all:',
        ...notHonoured.map((h) => `  - ${h}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ pathOf splits a hit the same way git spells it', () => {
    // The anchor map is keyed by path, so a wrong split would silently make every
    // `byPath.get(path)` lookup miss and turn the positive control into noise.
    expect(pathOf('packages/integrations/mercado-livre/src/types.ts:42:  x: wireInt(),')).toBe(
      'packages/integrations/mercado-livre/src/types.ts',
    );
    expect(textOf('packages/integrations/mercado-livre/src/types.ts:42:  x: wireInt(),')).toBe(
      '  x: wireInt(),',
    );
  });
});
