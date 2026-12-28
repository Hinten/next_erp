import { z } from 'zod';
import { outerRefSchema } from '../../shared/outerRef';
import { ACAO_STATUS_ANUNCIO, type AcaoStatusAnuncio } from './mercadoLivreLink';

/**
 * Typed write-side schemas for the Shopee listing link docs —
 * `produtos/{id}/prodshopee/{docId}` and
 * `produtos/{id}/variashopee/{docId}` — in the EXACT old Flutter wire shape
 * (`ProdutoShopee` / `VariacaoShopee`, shopee `models.dart`): the migrated
 * corpus is stored in exactly this shape, so it has to be read and written
 * that way.
 *
 * These are deliberately NOT DomainSchemas and NOT in `ALL_DOMAINS`: the loose
 * pass-through subcollection domains in `subcollections.ts` (leaf names
 * `prodshopee` / `variashopee` — verified against the compiled
 * `models.odm.g.dart`, #289) already cover the Firestore rules (client reads,
 * parent produto permissions); these typed shapes exist for the Admin-SDK
 * writer (step 11's publish flow), which bypasses rules but must not drift from
 * the Flutter wire format. Everything step 11 (#1519), step 12 (#1520) and
 * step 13 (#1521) add below is a BARE const on these same two shapes — no
 * `*Meta`, no PERM, no validator whitelist ⇒ **no ruleset regeneration**.
 *
 * ## The writer inventory, whole
 *
 * Nine groups of fields have a named writer set, and none of the nine overlap:
 *  - **`item_status` + `estadoAnuncio`** — FIVE writers, enumerated on
 *    {@link shopeeItemStatusSchema} below;
 *  - **the ten `estoque*` scalars** (step 12) — **ONE** writer, the stock
 *    sender. Nothing clears them but the sender's own clean-send path;
 *  - **`kitNativo`** (step 12) — **THREE** writer sites since step 19 (#1527),
 *    ONE rule: each writes `ehKitDe()` of the `get_item_base_info` row it just
 *    READ, with ONE exception. (1) Step 9's product import. Since step 19 that
 *    import writes a NEW native-kit listing link (its cascade found none) at a
 *    DERIVED doc id — `idDoVinculoDeKit(integracaoId, item_id)`, `apps/shopee`'s
 *    `kits/idsKit.ts` — instead of an auto id, the id the kit create writes
 *    too, so the two land on ONE document; a link the cascade finds keeps its
 *    id, and an ordinary listing still gets an auto id. (2) Step 11's
 *    write-back #2 (`anuncios/publicarAnuncio.ts`), from its read-back — so an
 *    ordinary listing step 11 created stops reading `null` for ever. (3) The
 *    native-kit arms (`kits/vinculosKit.ts`): the ONE link write right after a
 *    successful `add_kit_item` writes the LITERAL `true` — the exception, which
 *    that call's own 200 proves, so a crash before the read-back still leaves
 *    steps 12/13 treating the listing as a kit — and their #2 overwrites it
 *    with `ehKitDe` of the read-back;
 *  - **`receitaKitConferida`** (step 19, on a KIT-MODEL `variashopee`) — ONE
 *    rule for every writer site: each writes `chaveReceitaKitErp` of the ERP
 *    recipe a READ-BACK of Shopee's live kit just folded EQUAL to. THREE writer
 *    sites: step 9's kit import (the recipe it writes IS the read-back, so the
 *    stamp is fold-equal by construction); the kit completion after a create
 *    — criar, recriar, converter — (`kits/aplicarKit.ts`'s `completarKit`,
 *    through `kits/vinculosKit.ts`), which stamps a child only when ITS
 *    read-back model folds equal and writes `null` on a new row otherwise; and
 *    a fold-EQUAL republish (`kits/republicarKit.ts`), bound and appended
 *    children alike. Never on a write's 200: Shopee answers 200 to a kit
 *    quantity change it silently ignores. Re-stamps are flat `mergeIfExists`,
 *    never a full `set`. Nothing reads it to decide a Shopee write — only the
 *    L4 aviso decision (`reavaliarAvisoDeReceitaKit`) reads it;
 *  - **the ten `preco*` scalars** (step 13) — **ONE** writer, the price
 *    sender; nothing clears them but its clean send; none is ever read to
 *    decide a send. Six sit on the item doc, four on each model doc;
 *  - **the SUPERSEDED pair** `substituidoPorLinkDocId` + `substituidoEm` (step
 *    19, #1527, L8) — **ONE** writer, `carimbarSubstituicao` (`apps/shopee`'s
 *    `kits/vinculosKit.ts`), reached from exactly two places: the "converter em
 *    kit nativo" step that supersedes the ordinary listing it replaced, and a
 *    recriar whose `delete_item` did not take (the old native kit stays live,
 *    superseded by the new one). A flat `merge` of the two scalars; re-running
 *    it re-writes the same pointer. Nothing clears it. Only PUBLISH reads it
 *    (to skip the link) and the live-link resolver behind re-verify, status and
 *    pause (to rank it last) — steps 12/13 and the order cascade ignore it;
 *  - **`publicacaoEmCurso`** (#1911, D4) — the publish LOCK of a draft's first
 *    create. Written only by `apps/shopee`, and by three kinds of write:
 *    - TAKEN by the reservation of a draft's publish, before the run reads the
 *      content it will send — a tier-1 `update(…, {lastUpdateTime})` against
 *      the snapshot that read the draft free, or past its grace (`incerta`):
 *      that TAKEOVER is the one way a run replaces a lock it does not hold;
 *    - STAMPED with the SKU the create sends (`sku`, the pre-send re-read,
 *      before the first `add_item` leg — batch-A review), RE-ARMED for the
 *      wait of an uncertain create, RELEASED (with or without the failure
 *      stamp) and CLEARED by ENSURE's adoption — each guarded by the run's own
 *      `token`: a foreign token means NO write (K1-14);
 *    - CLEARED token-FREE, on purpose, in exactly two places, both recording a
 *      listing that now EXISTS: write-back #1's claim
 *      (`reivindicarRascunhoShopee`) and the product import's adoption of the
 *      draft (`produtos/links.ts`, `CAMPOS_LIMPOS_NA_ADOCAO_SHOPEE`). Clearing
 *      a foreign lock there is the point — its holder's pre-send re-read then
 *      refuses to send.
 *    A create whose outcome is unknown leaves it in place to EXPIRE (nobody
 *    clears it to make it expire). Nothing in a browser writes it. Every reader decides through
 *    `estadoPublicacaoRascunhoShopee` (`./shopeeRascunho.ts`), never raw;
 *  - **`criacaoIncertaDesde`** (#1911, D5) — the record of a draft's first
 *    create whose outcome is UNKNOWN: the start of the earliest such attempt.
 *    Written only by `apps/shopee`. SET by the publish of a draft — when an
 *    `add_item` ends `incerto` (the classifier in `anuncios/criacaoIncerta.ts`),
 *    in the same token-guarded write that keeps the lock live for the wait;
 *    and when a reservation takes over an EXPIRED, STAMPED lock nobody
 *    classified (a run that crashed at or after the send), which carries that
 *    lock's `desde` here in the same write that replaces the lock, because
 *    the new lock's `desde` is LATER — both keep an earlier value. An expired
 *    lock that was never stamped carries nothing: its run never sent.
 *    CLEARED (`null`) by the publish when its ENSURE
 *    scan ends COMPLETE with no candidate at all, by ENSURE's adoption, by the
 *    write-back #1 claim, and by the product import when it adopts the draft
 *    (`produtos/`). Nothing in a browser writes it. Every reader decides
 *    through `estadoPublicacaoRascunhoShopee` and
 *    `janelaDaCriacaoIncertaShopee` (`./shopeeRascunho.ts`), never raw.
 *    Its twin **`criacaoIncertaSku`** (batch-A review) is the SKU that attempt
 *    SENT, folded — written in the SAME writes that set or carry
 *    `criacaoIncertaDesde` (the `incerto` re-arm, the takeover) and cleared by
 *    the same four; read only through `janelaDaCriacaoIncertaShopee`'s `sku`;
 *  - **`logistic_info` + `logisticaGravadaEm`** (#2015) — the stored logistics
 *    list and the stamp that vouches THIS app wrote it. FIVE writer sites, all
 *    in `apps/shopee`, under ONE rule — the stamp rides the SAME patch, under
 *    the SAME condition, as the list:
 *    - step 11's write-back #1 (`anuncios/publicarAnuncio.ts`), the list the
 *      request SENT, only when the body carried one — and through it the
 *      draft claim `reivindicarRascunhoShopee`, on all three of its branches;
 *    - write-back #2, the list Shopee's read-back ANSWERED;
 *    - the product import's `dadosLinkListagem` (`produtos/mapeamento.ts`):
 *      the item, kit and mass imports and the draft adoption, all from one
 *      Shopee read (`get_item_base_info`, or `get_kit_item_info`'s
 *      `product_info` for a kit);
 *    - the kit create's `escreverVinculoDoKit` (`kits/vinculosKit.ts`), the
 *      list `add_kit_item` was sent;
 *    - the draft route's EDIT `atualizarRascunhoShopee`
 *      (`anuncios/rascunho.ts`, #1911 P15): the list the operator chose, or
 *      `null` («Automática»), stamped in the same `update` and only when the
 *      edit WRITES the list (a stamped `null` included).
 *    The ONE write of the list with no stamp is the draft create's schema
 *    default `null` on a NEW doc — a `null` list vouches for nothing. Every
 *    other write to the link (ENSURE's adoption, the lock, the failure stamp,
 *    the stock and price syncs, the kit read-back, a draft edit that does not
 *    name `logistic_info`) names neither key, and nothing in a browser writes
 *    either. The legacy app wrote the list but never the stamp, so a migrated
 *    list reads as distrusted until its first publish or import (or, on a
 *    draft, the first edit that writes the list). Read only through
 *    `logisticaGravadaPeloErpShopee` (`./shopeeLinkLeitura.ts`), never raw;
 *    each entry only through `lerLogisticaArmazenadaShopee` (#1911 P15).
 * The stock sender READS `item_status` and `estadoAnuncio` into its refusal
 * fingerprint and never writes either, so it can never race the five above.
 * The price sender writes neither.
 *
 * Wire notes (from the parity audit, #289 + #363, corrected by #1519):
 *  - `violations` is what Shopee says is wrong with this listing. The legacy
 *    note called it the outcome of `processarPushShopee` **code 6**; that push
 *    is **RETIRED**. Code 6 is `push_api_id` 4, `banned_item_push`: `guide 18`
 *    names it, `announcement 769` (2023-11-15) and `841` (2024-01-19) ordered
 *    migration away from it, and today's `push-list` Product category is
 *    `5, 11, 13, 18, 25, 30` — no 4. The MODERN push is **`push_api_id` 18 =
 *    push_code 16** (`violation_item_push`), and the same detail also arrives
 *    from the `get_item_violation_info` READ. Neither the create nor the update
 *    flow writes `violations` on a normal publish;
 *  - most nested blobs (`description_info`, `logistic_info`, `wholesale`,
 *    `complaint_policy`, `attributes`) are raw Shopee API pass-through JSON
 *    the audit didn't fully enumerate field-by-field — kept loosely typed
 *    here on purpose (wire tolerance over strictness). Whether a stored
 *    `logistic_info` may be RE-SENT is not in its shape at all: it is the
 *    `logisticaGravadaEm` stamp beside it (#2015, the inventory above);
 *  - `violations` items mirror **push 18**'s `item_status_details[]` and
 *    `deboost_details[]` — the same five fields on both sides, with
 *    `suggested_category[]` only on the deboost side. See
 *    {@link shopeeViolacaoSchema}. The legacy `days_to_fix` (a DURATION, from
 *    the retired code-6 payload) stays nullable for the migrated corpus and is
 *    **never derived** from `fix_deadline_time`: that conversion is lossy AND
 *    non-idempotent — the same push replayed a day later yields a different
 *    number.
 */

/**
 * Shopee `item_status` — the SIX wire values (`guide 31` §ItemStatus, and the
 * same list on `get_item_list`, `get_item_base_info`, `search_item`,
 * `get_item_violation_info`, `get_kit_item_info`). Widened from
 * `NORMAL`/`UNLIST` by step 9 (#1517).
 *
 * ⚠️ FIVE writers now, and no ordering guard beyond "last read wins":
 *  - the product IMPORT writes whatever `get_item_base_info` just reported —
 *    step 9 (#1517);
 *  - the publish READ-BACK writes what `get_item_base_info` reports once the
 *    listing has been created or updated — step 11 (#1519);
 *  - pause / re-list (`unlist_item`) and `reverificar-anuncio` write the
 *    read-back of the same call, never the REQUESTED flag: `success_list[].unlist`
 *    is an echo of what we asked for, not a status — step 11;
 *  - the push handlers (push_code 16 and 27) RE-READ `get_item_base_info` and
 *    write that, never a status taken from the push body — step 11;
 *  - the native-kit arms' #2 (`apps/shopee`'s `kits/vinculosKit.ts`) write the
 *    read-back `get_item_base_info` of a kit they just created, completed or
 *    republished — step 19 (#1527). The same writer folds a linked kit a
 *    create-arm run reads GONE (a batched status outside the live set, or no
 *    row at all) to `estadoAnuncio: 'removido'` alone, leaving `item_status`
 *    untouched — the reverify's not-found shape. And it writes the recriar's
 *    read-back of the OLD kit after its `delete_item`: Shopee keeps a deleted
 *    kit readable as `SELLER_DELETE`, which folds to `removido`.
 * All five write only what they just READ from the one authoritative call, so a
 * replay in any order converges. An earlier revision of this docblock called the
 * field push-only (true before step 9), then said TWO writers (true before step
 * 11). ⚠️ STILL FOUR after step 12 (#1520): the stock sender READS this field
 * into `estoqueRecusaItemStatus` and never writes it — which is also what lets
 * any of the four LIFT a stock refusal simply by doing its job (see
 * {@link produtoShopeeLinkSchema}'s `estoqueRecusaEstado`).
 *
 * ⚠️ The legacy handler FABRICATED `"UNLIST"` because the retired code-6
 * push carried no status at all; push 18 carries the real one and the handler
 * still re-reads it — `guide 18` / `guide 746`: a push never replaces the API.
 *
 * ⚠️ `SELLER_DELETE` / `SHOPEE_DELETE` are written ONLY as a READ of a listing
 * Shopee deleted but still serves (a deleted item stays readable for 90 days):
 * the re-verify and the two listing pushes store whatever `get_item_base_info`
 * reports, and since step 19 (#1527) the recriar's read-back of the OLD kit
 * after its `delete_item` stores `SELLER_DELETE` the same way — the writer that
 * makes this member reachable on purpose. Either folds to `estadoAnuncio:
 * 'removido'`. No writer ever INVENTS one: a listing Shopee no longer answers
 * for at all writes `estadoAnuncio: 'removido'` and no `item_status` (the
 * legacy defect stamped `SELLER_DELETE` from a 404). The import still REFUSES a
 * deleted listing outright (`ShopeeImportBlockedError`, motivo `item-deletado`)
 * — never a produto from a deleted listing.
 *
 * ⚠️ The pre-2024 `DELETED` spelling (`announcement 769`/`841`, effective
 * 2024-01-18) is deliberately ABSENT. A migrated link doc may still hold it;
 * nothing on the import path parses a stored link (the existing raw is spread,
 * never `parseRead`), and the first re-import replaces it with a live value.
 * What a stored `DELETED` does today is on record in `shopeeLink.test.ts`:
 * it fails `safeParse`, so `parseSoftRead` (`packages/data/src/zodParse.ts`)
 * logs one warning and hands the RAW document back unchanged — it neither
 * drops the key nor throws.
 */
export const shopeeItemStatusSchema = z.enum([
  'NORMAL',
  'BANNED',
  'UNLIST',
  'REVIEWING',
  'SELLER_DELETE',
  'SHOPEE_DELETE',
]);
export type ShopeeItemStatus = z.infer<typeof shopeeItemStatusSchema>;

/** Named members of {@link shopeeItemStatusSchema} — the Shopee wire codes. */
export const SHOPEE_ITEM_STATUS = {
  normal: 'NORMAL',
  banned: 'BANNED',
  unlist: 'UNLIST',
  reviewing: 'REVIEWING',
  sellerDelete: 'SELLER_DELETE',
  shopeeDelete: 'SHOPEE_DELETE',
} as const satisfies Record<string, ShopeeItemStatus>;

/** Shopee variation `model_status` (models.dart). */
export const shopeeModelStatusSchema = z.enum(['MODEL_NORMAL', 'MODEL_UNAVAILABLE']);
export type ShopeeModelStatus = z.infer<typeof shopeeModelStatusSchema>;

/** Named members of {@link shopeeModelStatusSchema} — the Shopee variation wire codes. */
export const SHOPEE_MODEL_STATUS = {
  normal: 'MODEL_NORMAL',
  unavailable: 'MODEL_UNAVAILABLE',
} as const satisfies Record<string, ShopeeModelStatus>;

/**
 * The FOLDED lifecycle state of one Shopee listing, as the ERP records it
 * (#1519, step 11).
 *
 * ⚠️ This is **not** a wire value and must never be confused with
 * {@link shopeeItemStatusSchema}. `item_status` is Shopee's own six-member
 * response enum; `estadoAnuncio` is what this app decides that reading MEANS,
 * folded from `item_status` + `scheduled_publish_time` + a clock. The fold
 * itself lives in `apps/shopee/lib/shopee/anuncios/statusAnuncio.ts` (pure, the
 * clock as a parameter) — the vocabulary lives here so `apps/web` and the
 * backend cannot disagree about what a stored reading means.
 *
 * Two members carry facts the wire cannot state on its own:
 *  - `agendado` — `UNLIST` with a `scheduled_publish_time` STRICTLY in the
 *    future. The same `UNLIST` with a past-or-absent schedule is `pausado`;
 *  - `desconhecido` — an `item_status` this app does not recognise (including
 *    an absent or empty one). It is a real member, not a hole: refusing to
 *    invent a state is what keeps a Shopee response-enum widening costing one
 *    reading instead of a page.
 *
 * ⚠️ `deboost` is ORTHOGONAL and is a separate field: a deboosted listing is
 * still `ativo` (push 18's own sample carries `NORMAL` + `deboost: true`).
 */
export const estadoAnuncioShopeeSchema = z.enum([
  'ativo',
  'pausado',
  'agendado',
  'banido',
  'em_revisao',
  'removido',
  'desconhecido',
]);
export type EstadoAnuncioShopee = z.infer<typeof estadoAnuncioShopeeSchema>;

/** Named members of {@link estadoAnuncioShopeeSchema}. */
export const ESTADO_ANUNCIO_SHOPEE = {
  ativo: 'ativo',
  pausado: 'pausado',
  agendado: 'agendado',
  banido: 'banido',
  emRevisao: 'em_revisao',
  removido: 'removido',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, EstadoAnuncioShopee>;

/**
 * One violation record — the MODERN shape, shared by `push_api_id` 18
 * (push_code 16, `violation_item_push`) and the `get_item_violation_info` read
 * (#1519).
 *
 * The push carries TWO detail arrays with identical members —
 * `item_status_details[]` (the listing was taken down or held) and
 * `deboost_details[]` (the listing is live but demoted) — and
 * `suggested_category[]` appears only on the deboost side. {@link ShopeeViolacao.kind}
 * is what tells the two apart once they are flattened into one `violations[]`.
 *
 * ⚠️ UNITS. `fix_deadline_time` and `update_time` are **MILLISECONDS here**; the
 * Shopee wire sends SECONDS and the conversion happens once, at the provider
 * boundary. Every stamp on these link docs is ms (root `CLAUDE.md` rule 7's
 * cross-unit trap).
 *
 * ⚠️ `days_to_fix` is LEGACY — a DURATION in days from the retired code-6
 * payload, kept nullable because the migrated corpus holds it. It is **never
 * derived** from `fix_deadline_time`, and `fix_deadline_time` is never derived
 * from it: the conversion needs a clock, loses the original value and is not
 * idempotent. A modern row leaves it `null`; a legacy row leaves the four
 * modern keys `null`. Both parse.
 *
 * `.passthrough()` for the same reason as everything else in this file: an
 * unenumerated key Shopee adds survives the round trip instead of being dropped.
 */
export const shopeeViolacaoSchema = z
  .object({
    violation_type: z.string().nullable().default(null),
    violation_reason: z.string().nullable().default(null),
    suggestion: z.string().nullable().default(null),
    /** MILLISECONDS (the wire sends seconds). When the seller must have fixed it. */
    fix_deadline_time: z.number().int().nullable().default(null),
    /** MILLISECONDS (the wire sends seconds). PER DETAIL on push 18, not on the envelope. */
    update_time: z.number().int().nullable().default(null),
    /** Deboost side only — the one actionable field the legacy shape had no home for. */
    suggested_category: z
      .array(
        z
          .object({
            category_id: z.number().int().nullable().default(null),
            category_name: z.string().nullable().default(null),
          })
          .passthrough(),
      )
      .nullable()
      .default(null),
    /** Which of push 18's two detail arrays this row came from. `null` on a legacy row. */
    kind: z.enum(['status', 'deboost']).nullable().default(null),
    /** LEGACY (retired code 6), a DURATION in days. Never derived — see the docblock. */
    days_to_fix: z.number().int().nullable().default(null),
  })
  .passthrough();
export type ShopeeViolacao = z.infer<typeof shopeeViolacaoSchema>;

/**
 * One banned-item violation reason (`ReasonListBannedItemPush`, #363).
 *
 * @deprecated the pre-#1519 element of `violations`, superseded by
 * {@link shopeeViolacaoSchema} (which parses every document this one parsed —
 * the four keys are a subset). Kept exported for one release so nothing outside
 * this file breaks on the rename; delete it after that.
 */
export const shopeeViolationReasonWireSchema = z
  .object({
    days_to_fix: z.number().int().nullable().default(null),
    suggestion: z.string().nullable().default(null),
    violation_reason: z.string().nullable().default(null),
    violation_type: z.string().nullable().default(null),
  })
  .passthrough();
/** @deprecated see {@link shopeeViolationReasonWireSchema}. */
export type ShopeeViolationReasonWire = z.infer<typeof shopeeViolationReasonWireSchema>;

/**
 * The publish LOCK of a draft's first create (#1911, D4) — the shape of
 * {@link produtoShopeeLinkSchema}'s `publicacaoEmCurso`, exported so a reader
 * parses the stored lock with THIS object rather than a second spelling of it.
 *
 * ⚠️ Every instant is MILLISECONDS, and the two instants come from the route's
 * clock (the publishing run's `agora`), never from Firestore's server time.
 *
 * ⚠️ `expiraEm` is the authority, never `desde + TTL`: the lock is live while
 * the reader's instant is BEFORE it, and what an expired lock means (a
 * post-expiry grace, then an uncertain outcome — never "free") is decided in
 * ONE place, `estadoPublicacaoRascunhoShopee` (`./shopeeRascunho.ts`).
 * `.passthrough()` so a key a later writer adds survives a read-modify-write.
 */
export const publicacaoEmCursoShopeeSchema = z
  .object({
    /** MILLISECONDS — when the lock was taken. */
    desde: z.number().int(),
    /** MILLISECONDS — the read-time expiry. */
    expiraEm: z.number().int(),
    /**
     * The run's nonce — an opaque id the publishing run minted for itself. A
     * run writes over its lock (to re-arm, release, stamp or adopt under
     * ENSURE) only while the stored token is ITS OWN. The write-back #1 claim
     * and the product import's adoption deliberately ignore it: both record a
     * listing that exists (the header's writer inventory).
     */
    token: z.string().min(1),
    /**
     * The SKU the create SENDS, folded (`skuDaBuscaShopee` of the body's
     * `item_sku` — `''` when the body carries none). Stamped by the run's
     * token-guarded PRE-SEND re-read, before the first `add_item` leg, so a
     * crash after the send still leaves it on the lock (batch-A review: the
     * look-up for an uncertain create compares against what the attempt
     * SENT, never against the produto's SKU at re-publish time).
     *
     * ⚠️ **STAMPED ⇔ a string** — `''` is the stamp of a SKU-less body, a
     * VALUE. `null` or absent = NEVER STAMPED = the run never reached the
     * send, because this stamp is the ONLY writer of the key and it runs
     * before every `add_item` leg (the takeover writes a fresh lock without
     * it; the `incerto` re-arm carries the one already there). So an expired
     * lock that was never stamped, on a draft with no `criacaoIncertaDesde`,
     * is NOT an uncertain create: `estadoPublicacaoRascunhoShopee` reads it
     * `livre` at once and `janelaDaCriacaoIncertaShopee` gives no window
     * (Lucas, 2026-10-28 — else the next run's look-up, narrowed to "since
     * the attempt", skips an OLD unlinked same-SKU listing and creates a
     * duplicate).
     *
     * ⚠️ Deploy: that reading holds only because #1911's batch A deploys as
     * ONE — the lock (P3) never ships without this stamp (P6). A P3-only
     * deploy would write unstamped locks for runs that DID send, and the
     * rule above would free them with no grace; the P3, P4, P5 and P6 PRs
     * each say "never without P6".
     */
    sku: z.string().nullable().optional(),
  })
  .passthrough();
export type PublicacaoEmCursoShopee = z.infer<typeof publicacaoEmCursoShopeeSchema>;

/** `produtos/{id}/prodshopee/{docId}` — the Shopee listing link doc. */
export const produtoShopeeLinkSchema = z
  .object({
    // Required account link — the `(contaProdutoShopeeOuterRef, sku)` lookup
    // key of the #363 notification processors (legacy required ctor param).
    // ⚠️ Neither schema in this file DECLARES `sku`, so that sentence names
    // half a key this repo cannot write typed; step 9's import writes no `sku`
    // on either link doc rather than persist an untyped one through
    // `.passthrough()`. Recorded as a follow-up, not fixed here.
    contaProdutoShopeeOuterRef: outerRefSchema,
    item_name: z.string().min(1),
    item_id: z.number().int().nullable().default(null),
    category_id: z.number().int().nullable().default(null),
    description: z.string().nullable().default(null),
    description_type: z.string().nullable().default(null),
    // Rich-description blob (paragraphs/images) — not fully enumerated by the audit.
    description_info: z.record(z.string(), z.unknown()).nullable().default(null),
    attributes: z.array(z.unknown()).nullable().default(null),
    complaint_policy: z.record(z.string(), z.unknown()).nullable().default(null),
    pre_order: z.record(z.string(), z.unknown()).nullable().default(null),
    item_status: shopeeItemStatusSchema.nullable().default(null),
    logistic_info: z.array(z.unknown()).nullable().default(null),
    wholesale: z.array(z.unknown()).nullable().default(null),
    brand_id: z.number().int().nullable().default(null),
    item_dangerous: z.number().int().nullable().default(null),
    /**
     * What Shopee says is wrong with this listing — Flutter writes this even
     * when null (`errors`-style).
     *
     * ⚠️ The ELEMENT was widened by #1519 from the retired code-6
     * `ReasonListBannedItemPush` shape to {@link shopeeViolacaoSchema}. It is
     * not a breaking change: every legacy key survives as a nullable member, so
     * a migrated row still parses and reads exactly as before.
     */
    violations: z.array(shopeeViolacaoSchema).nullable().default(null),

    // === step 11 (#1519) — the listing LIFECYCLE, none of it a Shopee wire field
    // except `condition`. Every one is `.nullable().default(null)` (or
    // `.default([])`) so a link doc step 9 imported keeps parsing and a `merge`
    // that does not name a field leaves it alone.

    /**
     * The folded state of this listing — {@link estadoAnuncioShopeeSchema}.
     * `null` means NEVER FOLDED (a step-9 link), which is not evidence of
     * anything and is deliberately treated as movable/live, never as dead.
     * Written by all five `item_status` writers, from the same read.
     */
    estadoAnuncio: estadoAnuncioShopeeSchema.nullable().default(null),
    /**
     * Shopee has demoted this listing in search. ORTHOGONAL to `estadoAnuncio`:
     * a deboosted listing is still `ativo`. `null` = never read.
     */
    deboost: z.boolean().nullable().default(null),
    /**
     * The ERP's OWN intent, written by the pause/re-list path and by nothing
     * else. ⚠️ It is the only thing that separates a seller pause from a Shopee
     * pre-launch hold: both are `UNLIST` on the wire and are otherwise
     * indistinguishable. It moves only on a SUCCESS — a skipped or failed
     * entry leaves the stored intent alone.
     */
    pausadoPeloErp: z.boolean().nullable().default(null),
    /**
     * `NEW` / `USED` — the last value the publisher SENT (`announcement 1528`
     * makes it mandatory on create and update alike, so the publisher has to
     * know what it last sent).
     *
     * ⚠️ A loose string, not an enum, for {@link shopeeItemStatusSchema}'s
     * reason: a response vocabulary Shopee widens must cost one field, never a
     * page.
     */
    condition: z.string().nullable().default(null),
    /**
     * The brand name that goes with `brand_id`. THREE writers, and only one of
     * them writes the pair from one Shopee read:
     *
     *  1. **the draft route** (#1911 P4, `apps/shopee/lib/shopee/anuncios/rascunho.ts`,
     *     create and edit) — the OPERATOR's pick, both keys always together
     *     (D10), cleaned by the write schema (`brand_id: 0` or a blank name ⇒
     *     `null`) but never checked against `get_brand_list`; P5's no-link mint
     *     goes through the same create with `{brand_id: 0, original_brand_name:
     *     null}`. A later publish's read-back overwrites the name.
     *  2. **the import** (`dadosLinkListagem`, #1911 C9) — both keys from the
     *     SAME `get_item_base_info` read, so there the pair never mixes two
     *     answers.
     *  3. **the publish read-back** (write-back #2) — the NAME only, from the
     *     read-back. The `brand_id` beside it is write-back #1's, the value the
     *     REQUEST sent, and an update that left `brand` out writes no id at all:
     *     the stored pair can then hold an old id beside Shopee's current name.
     */
    original_brand_name: z.string().nullable().default(null),
    /** MILLISECONDS. The FIRST successful publish only — never rewritten by a republish. */
    publicadoEm: z.number().int().nullable().default(null),
    /**
     * The last publish that SUCCEEDED, for the operator's audit trail.
     *
     * ⚠️ NESTED ⇒ never written through `mergeIfExists` (which rejects a
     * nested object). That is why the publish write-backs and the lifecycle
     * write-backs use two different mechanisms. The publish writes it through
     * `merge`/`add` — and, on a DRAFT (#1911), through the claim's raw
     * `update(…, {lastUpdateTime})`, which replaces the whole map: correct,
     * because it is always written whole.
     */
    ultimaPublicacao: z
      .object({
        /** MILLISECONDS. */
        em: z.number().int(),
        etapa: z.string(),
        itemId: z.number().int().nullable().default(null),
      })
      .passthrough()
      .nullable()
      .default(null),
    /**
     * The last publish that FAILED, with the classified problemas the operator
     * can act on. Same nesting rule as {@link ultimaPublicacao}: never
     * `mergeIfExists`. A draft's token-guarded release-and-stamp, ENSURE's
     * adoption and the import's adoption (#1911) write it through a raw
     * `update(…, {lastUpdateTime})` — the stamp whole, or `null`.
     *
     * `motivo` and `etapa` are loose strings here on purpose — the closed
     * vocabularies live beside the publisher (`anuncios/errosPublicacao.ts`),
     * and a slug added there must not need a schema change to be persisted.
     */
    falhaPublicacao: z
      .object({
        /** MILLISECONDS. */
        em: z.number().int(),
        etapa: z.string(),
        erro: z.string(),
        mensagem: z.string(),
        problemas: z
          .array(
            z
              .object({
                campo: z.string(),
                motivo: z.string(),
                mensagem: z.string(),
              })
              .passthrough(),
          )
          .default([]),
      })
      .passthrough()
      .nullable()
      .default(null),
    /**
     * Why the `tax_info` block was omitted from the last publish, or `null` when
     * it was sent whole. A `MotivoTaxInfoOmitido` slug — a loose string for the
     * same reason `falhaPublicacao.motivo` is. ⚠️ Shopee's BR tax block is
     * all-or-nothing, so a partial one is never sent.
     */
    taxInfoOmitido: z.string().nullable().default(null),
    /**
     * MILLISECONDS. When the stored `violations` list last CHANGED — written by
     * the re-verify and by push 16, and by both under the same rule.
     *
     * ⚠️ **An identical reading does NOT move it.** The two writers compare the
     * list they are about to store against the stored one (`mesmasViolacoes`, one
     * comparison shared by both) and stamp only on a difference, so the field
     * answers "since when has this been the picture", never "when did we last
     * look". That is what keeps the re-verify's `ignorado-sem-mudanca` reachable
     * and what stops a healthy button press writing a document per press.
     */
    violacoesLidasEm: z.number().int().nullable().default(null),
    /**
     * MILLISECONDS. When a SCHEDULED publish was **reported** as failed — the
     * instant push 27 was processed, never the `scheduled_publish_time` the
     * publish was due at.
     * ⚠️ The push carries no reason and there is no success push, so this stamp
     * says only *that* it failed — never why, and never when it was meant to run.
     */
    agendamentoFalhouEm: z.number().int().nullable().default(null),

    // === step 12 (#1520) — the STOCK SYNC's write-backs: ten `estoque*`
    // scalars plus one schema flag. Same rule as the step-11 block above — bare
    // consts on this `.passthrough()` shape ⇒ no ruleset regeneration — and the
    // same nullable/default discipline, so a link step 9 imported keeps parsing
    // and a merge that does not name a field leaves it alone.
    //
    // ⚠️ FLAT is not a style choice. The sender writes through the handle's
    // `mergeIfExists`, which rejects a nested object or a dotted key outright,
    // so a tidier `ultimoEnvioDeEstoque { … }` block is INEXPRESSIBLE on that
    // path — the identical constraint that keeps {@link ultimaPublicacao} off
    // it. Ten flat scalars is the cost of writing through a handle that refuses
    // to resurrect a link doc someone deleted while the task sat in the queue.
    //
    // ⚠️ Every stamp below is MILLISECONDS.

    /**
     * Whether SHOPEE reports this listing as a kit item (`tag.kit` on
     * `get_item_base_info` / `get_item_list`).
     *
     * ⚠️ **This is NOT `produto.ehKit`.** The ERP has thousands of `ehKit`
     * produtos that are ORDINARY Shopee listings and whose stock is sent at the
     * component-derived quantity; conflating the two is a total, silent stock
     * outage for the whole legacy kit catalogue.
     *
     * Stamped on BOTH branches by step 9's import (`true` for a kit, `false`
     * for an ordinary listing) from `ehKitDe()` (`produtos/itemLido.ts`), in
     * `dadosLinkListagem` (`produtos/mapeamento.ts`) — so the field converges
     * to DATA on every import rather than staying three-valued for ever.
     * ⚠️ Wired only on 2026-09-28; until then this paragraph described a stamp
     * nothing wrote. Since step 19 (#1527) step 11's publish read-back stamps
     * it the same way, and a native kit CREATED by the ERP is `true` from the
     * link write that follows its `add_kit_item` on (the literal the create's
     * own 200 proves; the read-back then rewrites it from `ehKitDe()`), so a
     * crash between the two can never leave a native kit reading as an
     * ordinary listing.
     *
     * `null` = a link nothing has read back yet — the legacy corpus, a link
     * imported before 2026-09-28, or one a step-11 first publish created before
     * its read-back landed. Step 12 **SENDS** stock for it, the safe direction
     * for an ordinary listing; only `kitNativo === true` refuses, and that
     * refusal is real now that the publish route creates native kits (and
     * step 9 imports any made in Seller Centre): Shopee derives a kit's stock
     * from its components, so step 12 answers `kit-derivado`.
     * Step 13 is the opposite since step 19 (L5): a `kitNativo === true`
     * listing's PRICE is planned and sent like any other, through
     * `update_kit_item` instead of `update_price`.
     */
    kitNativo: z.boolean().nullable().default(null),
    /**
     * MILLISECONDS. The last time this listing was **FULLY** in sync — written
     * by a CLEAN send and by nothing else.
     *
     * ⚠️ A PARTIAL send deliberately leaves it alone: "fully in sync" is the
     * operator's real question, and it is also the anchor a child row's
     * visibility is compared against (a per-model refusal is legible exactly
     * while the child's `estoqueRecusaEm` is at least this value, which makes
     * the child rows self-expiring and costs no second writer).
     */
    estoqueEnviadoEm: z.number().int().nullable().default(null),
    /**
     * The quantity SENT for the no-model listing, or the **SUM** sent across
     * the accepted models — never a maximum, and never the echo Shopee sends
     * back. A twenty-model family at 5 each stores 100.
     */
    estoqueEnviado: z.number().int().nullable().default(null),
    /** How many models the last `update_stock` call carried. */
    estoqueModelosEnviados: z.number().int().nullable().default(null),
    /** MILLISECONDS. When the last refusal landed — including a partial one. */
    estoqueRecusaEm: z.number().int().nullable().default(null),
    /**
     * Shopee's error code **VERBATIM, prefix and all**, or `erp:<motivo>` when
     * the refusal is ours rather than Shopee's.
     *
     * ⚠️ Stored unstripped on purpose. The prefix is part of what Shopee
     * answered, and a code rewritten at the write side can never be matched back
     * against the provider's own documentation; the stripped form is a second
     * LOOKUP beside the verbatim one, never a replacement for it.
     */
    estoqueRecusaCodigo: z.string().nullable().default(null),
    /**
     * Why the send was refused, in this app's own vocabulary — a
     * `MotivoEstoqueShopee` slug.
     *
     * ⚠️ A loose string, not an enum, for the reason
     * {@link produtoShopeeLinkSchema}'s `falhaPublicacao.motivo` is one: the
     * closed vocabulary lives beside the sender that writes it, and a slug added
     * there must not need a schema change to be persisted.
     */
    estoqueRecusaMotivo: z.string().nullable().default(null),
    /** The rendered pt-BR sentence for the operator, capped at the publisher's problem-message length. */
    estoqueRecusaMensagem: z.string().nullable().default(null),
    /**
     * The folded `estadoAnuncio` **at refusal time** — half of the refusal
     * fingerprint, and the field that documents the whole skip set.
     *
     * The stock gate skips this listing when EITHER mechanism says so:
     *
     * ```
     * ouNulo(v) = v === undefined ? null : v   // the ONE normalisation, BOTH sides
     *
     * // TIME half
     * pular = (typeof estoqueRecusaAte === 'number' && nowMs < estoqueRecusaAte)
     * // STATE half
     *      || (typeof estoqueRecusaEm === 'number'
     *          && (ouNulo(estoqueRecusaEstado) !== null
     *              || ouNulo(estoqueRecusaItemStatus) !== null)   // ≥ 1 RECORDED reading
     *          && ouNulo(estoqueRecusaEstado)     === ouNulo(link.estadoAnuncio)
     *          && ouNulo(estoqueRecusaItemStatus) === ouNulo(link.item_status))
     * ```
     *
     * ⚠️ The at-least-one-recorded-reading guard exists because
     * `estoqueRecusaEm` is also stamped by a PARTIAL send, which records no
     * reading at all: without it a null/null stamp on a link whose two readings
     * are null or absent compares `null === null` twice (after the fold) and
     * latches the listing FOR EVER, since neither half can ever move to lift it.
     *
     * ⚠️ `pularPorRecusaAnterior` (`./shopeeLinkLeitura.ts`, re-exported by
     * `apps/shopee/lib/shopee/estoque/podeEnviarEstoque.ts`) is the implementation
     * this block DESCRIBES — never the other way round. When the two disagree, the
     * code is the rule and this text is the defect.
     *
     * ⚠️ `||` between the two mechanisms, **`&&` between the two fingerprint
     * halves — either one moving LIFTS the skip.** That is the whole design:
     * **nobody writes a clear to lift it.** The five `item_status` writers
     * enumerated on {@link shopeeItemStatusSchema} lift it by doing their job, so
     * the refusal expires against the reading that caused it instead of against a
     * clock or a second writer that could disagree. The stock sender's clean-send
     * write-back (`registrarEnvioLimpo`, `apps/shopee/lib/shopee/estoque/linkEstoque.ts`)
     * does null every `estoqueRecusa*` field, but only after a send has already
     * happened. When the skip had lifted and let that send through, the clear
     * follows the lift. When the manual push's `reenviarComErro` bypassed a skip
     * that was still armed, the clear is what disarms it — and only after that
     * operator-forced send succeeded. Either way it is the one clear, and nothing
     * ever writes it IN ORDER to lift a skip.
     *
     * ⚠️ The rule is READ by the app (`podeEnviarEstoqueShopee`) and is **never
     * computed in this schema** — it needs a clock, and every schema in this file
     * is pure.
     *
     * A loose string rather than {@link estadoAnuncioShopeeSchema} on purpose:
     * it is a recorded READING to compare against, not a state to act on, and a
     * stored value this app later stops recognising must still compare equal to
     * itself.
     */
    estoqueRecusaEstado: z.string().nullable().default(null),
    /** The raw `item_status` at refusal time — the other fingerprint half. Loose for the same reason. */
    estoqueRecusaItemStatus: z.string().nullable().default(null),
    /**
     * MILLISECONDS. The TIME half of the skip set: skip until this instant.
     *
     * ⚠️ Written for the two refusals no reading ever lifts, and INSTEAD of the
     * fingerprint: a promotion lock (**a promotion ending moves no
     * `item_status`**) and an unknown code. A fingerprint-based skip would latch
     * for ever on either. Strictly `<` against the clock, so the instant itself
     * already releases.
     */
    estoqueRecusaAte: z.number().int().nullable().default(null),

    // === step 13 (#1521) — the PRICE SYNC's write-backs: six `preco*` scalars
    // here and four on each `variashopee`. Same rule as the step-12 block above —
    // bare consts on this `.passthrough()` shape ⇒ no ruleset regeneration — the
    // same nullable/default discipline, and FLAT for the same `mergeIfExists`
    // reason.
    //
    // ⚠️ DIAGNOSTICS and the push-22 correlation record — NEVER a gate. No reader
    // decides whether to send from any of them: the price sender reads the live
    // price from Shopee on every send, and that fresh read is the authority.
    // That is also their rule-7 tier: no field decides a send, so no transaction
    // guards them. A lost race between two senders on one item (the manual push
    // against the job) can still leave a stale DIAGNOSTIC, and it stays stale
    // until the next send that CHANGES the price — a `preco-igual` send writes
    // nothing. A future reader that DECIDES from them has to re-decide that
    // tier (register 142).
    //
    // ⚠️ ONE writer, ONE clearer: the price sender writes all ten, and nothing
    // nulls the refusal fields but its own CLEAN send, whose patch names every
    // one of the six below. These outcomes write NOTHING here, deliberately:
    //  - `preco-igual` (Shopee already shows the target price, so nothing was
    //    sent) never stamps success — an equal reading may be a Seller Centre
    //    edit that happens to match, and stamping it would attribute the
    //    seller's price to this ERP;
    //  - a PROMOTION lock never stamps a refusal — the listing is not wrong, the
    //    price is simply frozen while the promotion runs;
    //  - an echo / read-back MISMATCH never stamps either side — Shopee said yes
    //    to a price it does not then show, which is neither a success nor a
    //    refusal this doc could explain;
    //  - a skip, a pause and a rethrown error leave every field alone.
    //
    // ⚠️ `ultimaModificacao` is NOT declared, on purpose (register 141). The doc
    // already carries it as an undeclared pass-through that publish and pause
    // write in MILLISECONDS, and the price sender is its third writer, in the
    // same unit; the legacy app wrote a Dart `DateTime` there, so declaring it
    // would force a Timestamp-or-number union onto every reader.
    //
    // ⚠️ Every stamp below is MILLISECONDS.

    /**
     * The price THIS ERP sent and Shopee accepted — ML's `precoPublicado` twin —
     * for a **NO-MODEL** listing only, `roundReais`'d in the listing currency.
     *
     * ⚠️ Never the echo Shopee sends back, and never an observed price: a send
     * that found the price already equal writes nothing. A HAS-MODEL listing
     * leaves it `null` — its prices live one per model, on each `variashopee`
     * ({@link variacaoShopeeLinkSchema}'s `precoEnviado`).
     */
    precoEnviado: z.number().nullable().default(null),
    /**
     * MILLISECONDS. The last time the price sender left the WHOLE item in sync:
     * every model it sent was accepted and verified, and every other targeted
     * model already carried its price.
     *
     * ⚠️ A PARTIAL send never stamps it, and neither does a run that sent
     * nothing because every price was already equal (`preco-igual`).
     */
    precoEnviadoEm: z.number().int().nullable().default(null),
    /**
     * MILLISECONDS. When the last item-level refusal landed — including a
     * partial send whose refused model was a stamping class. A partial leaves
     * {@link precoEnviadoEm} alone.
     *
     * ⚠️ A reader shows the item's refusal only while
     * `recusaPrecoDoAnuncioShopeeLegivel` says so (`./shopeeLinkLeitura.ts`:
     * `precoRecusaEm >= precoEnviadoEm`, a tie shows it). The clean send's
     * `null` clear is not enough on its own: a refusal whose write-back lands
     * AFTER a newer clean clear stands beside the newer {@link precoEnviadoEm},
     * and the stamp comparison is what hides it.
     */
    precoRecusaEm: z.number().int().nullable().default(null),
    /**
     * Shopee's error code **VERBATIM, prefix and all**, or `erp:<motivo>` when
     * the refusal is ours rather than Shopee's (the ratio check, a currency
     * mismatch, a structural refusal). Stored unstripped for the reason
     * `estoqueRecusaCodigo` is.
     */
    precoRecusaCodigo: z.string().nullable().default(null),
    /**
     * Why the send was refused, in this app's own vocabulary — a
     * `MotivoPrecoShopee` slug, rendered to pt-BR at READ time. A loose string,
     * not an enum, for the reason `falhaPublicacao.motivo` is one.
     */
    precoRecusaMotivo: z.string().nullable().default(null),
    /**
     * The refusal's message — Shopee's own when Shopee refused — capped at the
     * same length as `estoqueRecusaMensagem`.
     */
    precoRecusaMensagem: z.string().nullable().default(null),

    // === step 19 (#1527) — native kits: the SUPERSEDED pair (L8). Same rule as
    // the blocks above — bare consts on this `.passthrough()` shape ⇒ no ruleset
    // regeneration — the same nullable/default discipline, and FLAT for the same
    // `mergeIfExists` reason.
    //
    // ⚠️ "Superseded" is NOT "removed". The listing it marks is still LIVE on
    // Shopee and may still be selling, so it changes only which link a PUBLISH
    // addresses: the stock and price syncs (steps 12/13) and the order cascade
    // keep serving it until the listing is deleted in Seller Centre and a
    // reverify folds it to `removido`. A stale stock on a selling listing
    // oversells.
    //
    // ⚠️ Every stamp below is MILLISECONDS.

    /**
     * Set on the OLD link only: the doc id of the link that replaced it — the
     * ordinary listing a "converter em kit nativo" replaced, or the old native
     * kit of a recriar whose delete did not take. `null` (or absent) = not
     * superseded. Read through {@link ehVinculoSubstituido}, never compared raw:
     * an empty string is "not superseded" too.
     */
    substituidoPorLinkDocId: z.string().nullable().default(null),
    /** MILLISECONDS. When {@link substituidoPorLinkDocId} was written. */
    substituidoEm: z.number().int().nullable().default(null),

    // === #1911 (D4) — the publish LOCK of a draft's first create. A bare const
    // on this `.passthrough()` shape like every block above ⇒ no ruleset
    // regeneration. ⚠️ SERVER-STAMPED, so `.nullable().optional()` and NOT
    // `.nullable().default(null)`: a parse of a link that never carried the key
    // leaves it ABSENT instead of inventing a `null` no writer chose.

    /**
     * The in-flight lock of the FIRST `add_item` of a DRAFT
     * (`ehRascunhoShopee`) — {@link publicacaoEmCursoShopeeSchema}, every
     * instant in MILLISECONDS. `null` or absent = no lock was ever taken, the
     * run that took it released it, or a create was RECORDED (the write-back
     * #1 claim, ENSURE's adoption, or the import's adoption — the header's
     * writer inventory).
     *
     * ⚠️ Never read raw. "Has a lock" is not "is busy": an EXPIRED lock is not
     * free (the run that held it may have sent the create), and a malformed one
     * is not absent. `estadoPublicacaoRascunhoShopee` (`./shopeeRascunho.ts`) is
     * the ONE reading, server and browser alike (#1369).
     */
    publicacaoEmCurso: publicacaoEmCursoShopeeSchema.nullable().optional(),

    // === #1911 (D5) — the record of an UNCERTAIN first create. Same rules as
    // the lock above: a bare const ⇒ no ruleset regeneration; SERVER-STAMPED ⇒
    // `.nullable().optional()`, so a link that never carried it stays ABSENT.

    /**
     * MILLISECONDS — the START of the earliest FIRST `add_item` of this DRAFT
     * whose outcome is still unknown (Shopee may or may not have created the
     * listing). `null` or absent = no such attempt on record, which is every
     * legacy draft: no backfill, absent IS "none".
     *
     * ⚠️ It is the START of the attempt window the uncertain create is looked
     * for in (`janelaDaCriacaoIncertaShopee`, `./shopeeRascunho.ts`): a value
     * that moved LATER would narrow that window past the listing the attempt
     * created. So a writer that sets it keeps an earlier one (`stored ??
     * lock.desde`), never a newer instant.
     *
     * ⚠️ Never read raw: `estadoPublicacaoRascunhoShopee` (`incerta`,
     * `aposIncerteza`) and `janelaDaCriacaoIncertaShopee` are the readings,
     * server and browser alike (#1369).
     */
    criacaoIncertaDesde: z.number().int().nullable().optional(),

    /**
     * The SKU the uncertain attempt of {@link criacaoIncertaDesde} SENT, folded
     * (`''` = the body carried none) — carried from the lock's `sku` by the
     * same writes that carry the attempt's start (the `incerto` re-arm, the
     * takeover of an expired lock), and cleared with it. `null` or absent =
     * UNKNOWN (a lock that never stamped it, or two attempts that sent
     * different SKUs): the look-up then fails closed.
     *
     * ⚠️ Never read raw: `janelaDaCriacaoIncertaShopee` (`./shopeeRascunho.ts`)
     * pairs it with the record it belongs to — a SKU with no readable
     * `criacaoIncertaDesde` beside it is ignored.
     */
    criacaoIncertaSku: z.string().nullable().optional(),

    // === #2015 — the PROVENANCE of `logistic_info`. A bare const on this
    // `.passthrough()` shape like every block above ⇒ no ruleset
    // regeneration. ⚠️ SERVER-STAMPED ⇒ `.nullable().optional()`, NOT
    // `.nullable().default(null)`: a link that never carried the key — every
    // migrated row — parses with it ABSENT, never with a `null` no writer chose.

    /**
     * MILLISECONDS — when THIS app last wrote {@link logistic_info}: a list a
     * publish SENT (write-back #1, the draft claim, the kit create) or one
     * Shopee ANSWERED (write-back #2, the product import),
     * or the one the operator chose on a draft (the draft edit, #1911 P15).
     * `null` or absent =
     * this app cannot vouch for the stored list, and the publish planners
     * rebuild the logistics instead of re-sending it.
     *
     * ⚠️ The whole signal is PRESENCE, as a number. Nothing compares it as a
     * clock — not against `ultimaPublicacao.em`, not against another stamp,
     * not against another link — so its value claims no ordering, only
     * "written here".
     *
     * ⚠️ The legacy app never wrote it: its exporter built a list of its own
     * from the shop's channels on every send and wrote back only `item_id` and
     * `item_status`, so a migrated list is an older import's read or a legacy
     * screen's edit — no record of what was last sent or of what Shopee holds.
     * Absent ⇒ distrusted, and there is NO backfill: a link heals at its first
     * successful publish or import (a draft also at the first edit that
     * writes its list), because a stamp a script wrote would vouch for a list
     * nobody re-read.
     *
     * ⚠️ Written only in the SAME patch, under the SAME condition, as the list
     * it vouches for: a write that leaves the list alone leaves the stamp
     * alone. The draft create writes none — its list is the schema's `null`,
     * which takes the full pass anyway. The header's writer inventory names
     * the five sites.
     *
     * ⚠️ Never read raw: `logisticaGravadaPeloErpShopee`
     * (`./shopeeLinkLeitura.ts`) is the ONE reading (#1369). In memory only —
     * a Firestore `where` on it would full-scan and bill on Enterprise.
     */
    logisticaGravadaEm: z.number().int().nullable().optional(),
    /**
     * Counter bumped by EACH ERP edit of a PUBLISHED link (the edit route). Absent
     * or `null` = never edited. Server-stamped: the client never writes it.
     *
     * ⚠️ A publish records the revision its body was built from and only clears
     * the pending flag when the stored revision still equals it (rule 7) — an
     * edit saved while that publish was in flight survives. Read only through
     * `revisaoDeEdicaoErpShopee` (`./shopeeLinkLeitura.ts`).
     */
    edicaoErpRevisao: z.number().int().nullable().optional(),
    /**
     * MILLISECONDS — an ERP edit was saved and no successful «Republicar» has sent
     * it yet. `null`/absent = nothing pending. While set, the product import and
     * the publish write-backs must NOT overwrite the edited content keys
     * (`CAMPOS_DE_EDICAO_ERP_SHOPEE`). Read only through
     * `edicaoErpPendenteShopee`. Server-stamped.
     */
    edicaoErpPendenteEm: z.number().int().nullable().optional(),
  })
  .passthrough();
export type ProdutoShopeeLink = z.infer<typeof produtoShopeeLinkSchema>;

/** `produtos/{childId}/variashopee/{docId}` — a variation link doc. */
export const variacaoShopeeLinkSchema = z
  .object({
    // Required links back to the owning account and the parent listing doc
    // (legacy required ctor params).
    contaVariacaoShopeeOuterRef: outerRefSchema,
    produtoShopeeOuterRef: outerRefSchema,
    model_id: z.number().int(),
    tier_index: z.array(z.number().int()).default([]),
    promotion_id: z.number().int().nullable().default(null),
    model_status: shopeeModelStatusSchema.nullable().default(null),
    /**
     * MILLISECONDS — step 11 (#1519). When a `get_model_list` read stopped
     * reporting this `model_id`.
     *
     * ⚠️ MARK, never delete. It is written beside
     * `model_status: 'MODEL_UNAVAILABLE'` and the child link doc STAYS: the ML
     * precedent (`variacoesFantasma.ts`) is that a stale id is marked so an
     * operator can see it, because a delete throws away the only record that the
     * ERP ever bound this variação to that model. A model that comes back simply
     * clears the stamp.
     *
     * ⚠️ Stamped only by a read of THIS row's own listing (the one its
     * `produtoShopeeOuterRef` names): since step 19 (#1527) the model-list sync
     * is per listing, because one child can carry the rows of two live listings
     * (a native kit beside the ordinary listing it superseded) and the steps
     * 12/13 planners drop a stamped row — a reading of one listing marking the
     * other's rows would silently stop serving a listing that still sells.
     */
    modeloAusenteEm: z.number().int().nullable().default(null),

    // === step 12 (#1520) — two DIAGNOSTIC fields, never a gate.
    //
    // A refusal is per MODEL, and without a per-model row an operator sees "the
    // item was refused" with no way to know which of up to fifty models caused
    // it. Nothing reads them to decide whether to send.
    //
    // ⚠️ **ZERO clearing writes.** Clearing on success would cost one update per
    // model per send, on every listing, several times an hour. Instead the row
    // SELF-EXPIRES by comparison: a reader shows it only while
    // `recusaEstoqueDoModeloShopeeLegivel` says so (`estoqueRecusaEm >=
    // parent.estoqueEnviadoEm`, `./shopeeLinkLeitura.ts`). Because a PARTIAL
    // send never stamps the parent's `estoqueEnviadoEm`, a current diagnosis
    // stays visible and a stale one vanishes the moment the item next syncs
    // cleanly — at the cost of no second writer at all.

    /** MILLISECONDS. When this MODEL was refused. Written only on a per-model refusal. */
    estoqueRecusaEm: z.number().int().nullable().default(null),
    /**
     * The model's own `failed_reason`, **VERBATIM** — Shopee's string exactly as
     * it arrived, prefix and all, for the same reason the parent's
     * `estoqueRecusaCodigo` is stored unstripped.
     */
    estoqueRecusaCodigo: z.string().nullable().default(null),

    // === step 13 (#1521) — four PRICE fields per MODEL, never a gate: the same
    // ONE writer (the price sender) and the same rule-7 tier as the six on
    // {@link produtoShopeeLinkSchema}, whose block states both.
    //
    // ⚠️ A model's refusal is compared against its OWN success stamp AND the
    // LISTING's: a reader shows it only while `recusaPrecoDoModeloShopeeLegivel`
    // says so (`./shopeeLinkLeitura.ts` — `precoRecusaEm` at or after both this doc's
    // and the parent's `precoEnviadoEm`; a tie shows it). It self-expires the moment
    // the model is next accepted OR the item next syncs cleanly, with **ZERO
    // clearing writes** on the child — the only clearer in the price sync is the item
    // doc's clean-send patch.

    /**
     * The price THIS ERP sent and Shopee accepted for this MODEL (`roundReais`'d,
     * listing currency) — never the echo, and never an observed price: a model
     * already at its target price is not written.
     */
    precoEnviado: z.number().nullable().default(null),
    /** MILLISECONDS. When {@link precoEnviado} was written. */
    precoEnviadoEm: z.number().int().nullable().default(null),
    /**
     * MILLISECONDS. When this MODEL was refused. Written only on a per-model
     * refusal of a stamping class — a promotion lock and an echo / read-back
     * mismatch never stamp it.
     */
    precoRecusaEm: z.number().int().nullable().default(null),
    /**
     * Shopee's `failed_reason` or refusal code **VERBATIM**, prefix and all, or
     * the sender's `erp:<motivo>` when the refusal is ours — a model is also
     * stamped with the call's top-level code or a refused read's, not only with
     * its own row's reason.
     */
    precoRecusaCodigo: z.string().nullable().default(null),

    // === step 19 (#1527) — one field on a KIT-MODEL row, never a gate on a send.

    /**
     * The ERP recipe fingerprint of this row's CHILD at the last VERIFIED
     * equality: written only when a read-back of Shopee's live kit model came out
     * equal to the ERP recipe, never on a write's 200 (Shopee answers 200 to a
     * kit quantity change it silently ignores). `null` = never verified equal —
     * an ordinary (non-kit) model row, a row whose read-back differed, or one
     * written before step 19.
     *
     * ⚠️ A FINGERPRINT of the ERP side, not a recipe: it is never read to build
     * or compare a Shopee request, and never sent to Shopee. It exists for the
     * L4 aviso decision, which compares it with the child's CURRENT fingerprint
     * OFFLINE (the produto trigger holds no Shopee token) to tell whether the
     * kit on Shopee still carries the recipe the ERP now has.
     */
    receitaKitConferida: z.string().nullable().default(null),
  })
  .passthrough();
export type VariacaoShopeeLink = z.infer<typeof variacaoShopeeLinkSchema>;

/** Why a stored Shopee link cannot be moved to the requested status right now. */
export type MotivoAnuncioNaoMovivel =
  | 'sem-item-id'
  | 'anuncio-removido'
  | 'anuncio-banido'
  | 'anuncio-em-revisao'
  | 'anuncio-agendado'
  | 'ja-pausado'
  | 'ja-ativo';

/**
 * Can this stored Shopee link be moved to `acao` right now? (#1519, step 11.)
 *
 * ⚠️ **Pure and total — no clock, no network, no Firestore**, which is the whole
 * reason it lives here rather than in whichever surface needed it first. Two
 * surfaces ask the identical question and must never disagree:
 *
 *  - **Client** (`apps/web`, the produto's Shopee tab since step 21) — whether it renders
 *    "Pausar anúncio", "Reativar anúncio", or no control at all;
 *  - **Server** (`apps/shopee`) — whether `pausarAnuncio.ts` puts the id into
 *    the `unlist_item` batch or skips it before any Shopee call.
 *
 * A second copy would be the failure `precisaConsultarModeracao` (#1239) and
 * `clienteIdentity` (#786) were extracted to avoid: an operator offered a button
 * the backend refuses, or a backend refusing what the UI presents as available.
 * {@link AcaoStatusAnuncio} is REUSED from the ML link module for the same
 * reason — the file name is ML-ish, the VALUE must not fork.
 *
 * ⚠️ **Not to be reused for stock.** Step 12's `podeEnviarEstoqueShopee`
 * (`apps/shopee/lib/shopee/estoque/`) answers a DIFFERENT question — "may we
 * write a QUANTITY" rather than "may we change this listing's STATUS" — and
 * deliberately diverges: `banido` refuses in both, but `pausado` refuses here
 * (`ja-pausado`) and **SENDS** there, because an unlisted listing carries no
 * stock refusal and a stale number oversells the moment it is re-listed. The two
 * folds live apart on purpose; neither is the other's shortcut.
 *
 * ⚠️ **This is a cheap pre-filter on a possibly-stale reading, never the guard.**
 * Shopee's own `failure_list` is the authority and it refuses things this
 * function cannot see: roughly half the promotion types lock an unlist, and an
 * UPCOMING promotion locks as hard as a running one while
 * `get_item_base_info.has_promotion` reports only ongoing ones. So the answer
 * `{pode: true}` means "worth asking Shopee", never "Shopee will accept it".
 *
 * The rungs, in order:
 *
 *  - **Never published** (`item_id` absent, or not a positive integer) →
 *    `sem-item-id`. There is no listing to address.
 *  - **`removido`** → `anuncio-removido`. `guide 221 §6`: after the deletion the
 *    product can no longer be updated. Terminal.
 *  - **`banido`** / **`em_revisao`** → `anuncio-banido` / `anuncio-em-revisao`,
 *    both from `error_busi_cannot_delist_reviewing_or_banned_item` ("Banned and
 *    Reviewing Products cannot be delisted"). Two motivos rather than one so the
 *    operator message can name the actual cause.
 *  - **`reativar` on `agendado`** → `anuncio-agendado`. Re-listing now would
 *    cancel a schedule the operator deliberately set. ⚠️ `pausar` on `agendado`
 *    is deliberately ALLOWED — it is the operator cancelling that schedule, and
 *    no documented error refuses it. Over-allowing costs one refused call;
 *    over-refusing costs a control that cannot be pressed.
 *  - **The no-ops** → `ja-pausado` (`pausar` on `pausado`) and `ja-ativo`
 *    (`reativar` on `ativo`).
 *  - ⚠️ **`estadoAnuncio === null`** → `{pode: true}`. A link step 9 imported was
 *    never folded, and a missing reading is not evidence of anything; refusing it
 *    would make the control dead for the entire imported corpus. `desconhecido`
 *    passes for the same reason.
 */
export function podeMoverAnuncioShopee(
  link: { item_id: number | null; estadoAnuncio: EstadoAnuncioShopee | null },
  acao: AcaoStatusAnuncio,
): { pode: true } | { pode: false; motivo: MotivoAnuncioNaoMovivel } {
  const itemId = link.item_id;
  if (typeof itemId !== 'number' || !Number.isFinite(itemId) || itemId <= 0) {
    return { pode: false, motivo: 'sem-item-id' };
  }
  const estado = link.estadoAnuncio;
  if (estado === ESTADO_ANUNCIO_SHOPEE.removido) {
    return { pode: false, motivo: 'anuncio-removido' };
  }
  if (estado === ESTADO_ANUNCIO_SHOPEE.banido) {
    return { pode: false, motivo: 'anuncio-banido' };
  }
  if (estado === ESTADO_ANUNCIO_SHOPEE.emRevisao) {
    return { pode: false, motivo: 'anuncio-em-revisao' };
  }
  if (acao === ACAO_STATUS_ANUNCIO.reativar) {
    if (estado === ESTADO_ANUNCIO_SHOPEE.agendado) {
      return { pode: false, motivo: 'anuncio-agendado' };
    }
    if (estado === ESTADO_ANUNCIO_SHOPEE.ativo) {
      return { pode: false, motivo: 'ja-ativo' };
    }
    return { pode: true };
  }
  if (estado === ESTADO_ANUNCIO_SHOPEE.pausado) {
    return { pode: false, motivo: 'ja-pausado' };
  }
  return { pode: true };
}

/* -------------------------------------------------------------------------- */
/*         Step 19 (#1527) — which native-kit link is live, which sells        */
/* -------------------------------------------------------------------------- */

/**
 * A stored Shopee `item_id` that can ADDRESS a listing — a positive safe
 * integer — or `null`.
 *
 * ⚠️ Not "is the listing alive": `anuncioShopeeVivo`
 * (`./shopeeLinkLeitura.ts`) accepts any finite positive number on purpose.
 * This is the id a publish may act on and a 409's `vinculos[]` carries, so it
 * is as strict as `vinculoConflitanteShopeeSchema`'s `int()`
 * (`./shopeeRascunho.ts`) — the ONE reader for that (#1911), shared by the
 * schema's own `vinculosQueExigemConfirmacaoShopee` and `apps/shopee`'s draft
 * lock and ENSURE.
 */
export function itemIdEnderecavelShopee(itemId: unknown): number | null {
  return typeof itemId === 'number' && Number.isSafeInteger(itemId) && itemId > 0 ? itemId : null;
}

/** A Shopee `item_id` that can address a listing: a positive safe integer. */
function ehItemIdEnderecavel(itemId: unknown): boolean {
  return itemIdEnderecavelShopee(itemId) !== null;
}

/**
 * Whether this link was SUPERSEDED (L8): `substituidoPorLinkDocId` is a
 * non-empty string. `null`, an absent key, `''` or a non-string are "not
 * superseded" — a stray empty string must not silently hide a live link from
 * publish.
 */
export function ehVinculoSubstituido(l: { readonly substituidoPorLinkDocId?: unknown }): boolean {
  const v = l.substituidoPorLinkDocId;
  return typeof v === 'string' && v !== '';
}

/**
 * THE "live native-kit link" predicate (step 19, L9): Shopee reports the
 * listing as a kit (`kitNativo === true`), it is not `removido`, it is not
 * superseded, and its `item_id` is a positive safe integer.
 *
 * ONE predicate on purpose — a surface asking "does this produto have a native
 * Shopee kit to publish to / warn about?" asks this rather than re-deriving it,
 * so a publish arm, an operator notice and an import cannot disagree about
 * which links count.
 * Under L9 no item-less native link exists, so a link without an addressable
 * `item_id` is never "active", whatever it stores.
 *
 * ⚠️ Strict `kitNativo === true`: `null` (a link no import or publish has
 * stamped) is NOT a native kit — the same direction as the stock gate, where
 * only `true` changes behaviour.
 *
 * ⚠️ Not the question "does this kit still SELL?" — a superseded native kit can
 * still be selling. That is {@link ehKitNativoQueAindaVende}.
 */
export function ehKitNativoAtivo(l: {
  readonly kitNativo?: unknown;
  readonly estadoAnuncio?: unknown;
  readonly substituidoPorLinkDocId?: unknown;
  readonly item_id?: unknown;
}): boolean {
  return (
    l.kitNativo === true &&
    l.estadoAnuncio !== ESTADO_ANUNCIO_SHOPEE.removido &&
    !ehVinculoSubstituido(l) &&
    ehItemIdEnderecavel(l.item_id)
  );
}

/**
 * Whether this native-kit link's listing may still be SELLING on Shopee: an
 * active one ({@link ehKitNativoAtivo}), OR a superseded native kit that is
 * neither `removido` nor `banido` and has an addressable `item_id`.
 *
 * ⚠️ The row filter of the L4 aviso decision ONLY. A recriar whose
 * `delete_item` did not take leaves the old kit superseded but still listed,
 * selling the OLD composition — so its rows must keep the "kit on Shopee with
 * the old recipe" aviso open until the listing is really gone. Publish never
 * asks this: it addresses only {@link ehKitNativoAtivo}.
 *
 * A superseded `banido` kit is excluded (Shopee is not selling it); a
 * superseded `em_revisao`/`pausado`/`desconhecido`/`null` reading still counts —
 * not proof the listing stopped selling.
 */
export function ehKitNativoQueAindaVende(l: Parameters<typeof ehKitNativoAtivo>[0]): boolean {
  if (ehKitNativoAtivo(l)) return true;
  return (
    l.kitNativo === true &&
    ehVinculoSubstituido(l) &&
    l.estadoAnuncio !== ESTADO_ANUNCIO_SHOPEE.removido &&
    l.estadoAnuncio !== ESTADO_ANUNCIO_SHOPEE.banido &&
    ehItemIdEnderecavel(l.item_id)
  );
}
