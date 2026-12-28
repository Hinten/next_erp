---
title: 0011 — Write-path concurrency (lost-update discipline)
description: How a Firestore write in this repo decides whether a newer concurrent write already won — the four-tier ladder, the traps that make a guard inert, and when to drop versus surface a conflict.
---

## Context

Firestore imposes **no ordering** on writes. A `merge()` or `update()` is applied
when it arrives, not when it was decided; the last one to commit wins, field by
field. `runTransaction` narrows this — a document read with `tx.get` is
version-checked at commit and the callback **retries** on conflict — but the
retry re-runs the callback, it does **not** re-derive anything captured in the
closure. A value read *before* the transaction (or before an `await` inside it)
is re-applied verbatim on retry, so the loser of a race overwrites the winner
with data it read minutes earlier. That is the lost update.

Three independent concurrency sources make this routine here, not theoretical:

1. **Dual-run coexistence.** The legacy Flutter ERP still writes the same
   Firestore documents (see `guides/coexistence`). Every pedido, pagamento,
   produto and estoque doc has at least two writers today, in two codebases,
   with no shared lock.
   ⚠️ **This source is void — see the Correction at the end of this ADR.** There
   is no dual run and there never was one. Sources 2 and 3 carry the ADR alone.
2. **At-least-once event delivery.** Marketplace and freight webhooks arrive out
   of order by design — a delayed `posted` after `delivered`, two payment
   notifications for the same payment id, a shipment event overtaken by the next
   one. On top of that, the shared notification pipeline's reprocess sweep
   re-drives *stored, hours-old* payloads through the **same** handler as a fresh
   task, and Cloud Tasks retries do the same. A handler that writes without a
   freshness check is an out-of-order writer by construction.
3. **Two humans, or two tabs.** The ERP is a multi-user internal app; the same
   pedido or produto can be open in two editors.

### What this repo does today

There is no generic mechanism. The state of play at the time of this ADR:

- **Five hand-rolled** "update-if-newer" guards, in **three different
  spellings** — `packages/data/src/admin/pedidoReconcile.ts` (`>=` → skip), the
  Mercado Livre order/payment/shipment imports (`<` → proceed), and the WhatsApp
  status handler (timestamp compare **plus** a forward-only transition matrix,
  the most careful one, and non-transactional).
- **One** use of Firestore's monotonic transforms —
  `apps/functions/src/estoques/aplicarEstoque.ts`, which pairs
  `FieldValue.increment` with `FieldValue.maximum` on the watermark.
- **Zero** uses of `DocumentReference.update(data, { lastUpdateTime })`,
  Firestore's own compare-and-swap precondition.

> **Update (2026-08, issue #824).** The last point is no longer true, and that
> is the ADR working: tier 1 is now used **twice**, both in Mercado Livre —
> `publish.ts` (the listing write-back) and `import.ts` (the produto price
> import) — and both are pinned by test fakes that *enforce* the precondition
> rather than merely recording it, so a stale `lastUpdateTime` throws in the
> test the way it would in Firestore. Copy those when reaching for tier 1. The
> repo-wide audit that established this also found the other counts still
> accurate, and reclassified all ~79 transaction sites; see #824.
- An explicit acknowledgement in `apps/web/lib/produtos/revert.ts`: *"there is no
  optimistic locking anywhere in this app (last-write-wins)"*.

### Why the legacy pattern is a floor, not a ceiling

The Flutter app takes this seriously — roughly 25 guards across Mercado Livre,
Mercado Pago, Shopee, Amazon, Magalu, Loja Integrada, WhatsApp and NF-e — but
every one is the *same* shape, hand-written at each call site: compare a stored
`ultimaModificacao` / `lastMarketplaceUpdate` against the incoming provider clock
inside a transaction, and return early when stale. Hand-writing that ~25 times
produced five distinct failure modes, all in shipped legacy code:

- a **wrong-way null default** in the ML shipment handler, so a freight block
  that was never stamped can never be updated — the guard rejects *everything*;
- a Shopee tracking handler whose watermark advance is **commented out**, so the
  guard never rejects *anything*;
- an order-table action that re-reads the pedido in the transaction but tests
  every predicate against the **stale outer variable** — isolation for the write,
  no isolation for the decision;
- a `now() + 3s` **clock-skew hack** in the inventory-count path, deliberately
  written to beat a `maximum` transform (and therefore also beating later
  legitimate writes);
- a sibling channel (Facebook Messenger status) doing the same job as the
  WhatsApp status handler with **no guard at all**.

The pattern is right. Copying it by hand, site by site, is what fails. And it is
also incomplete: it only ever addresses out-of-order *events*, never the
concurrent-editor case and never the cheaper primitives Firestore already offers.

## Decision

Every write picks the **cheapest tier that holds**, and the choice is recorded at
the call site. Tiers are ordered by cost, not by strength — a lower tier is
preferred whenever it applies.

| Tier | Mechanism | Use when | Cost |
| --- | --- | --- | --- |
| **0 — make the race impossible** | `FieldValue.increment`, `FieldValue.maximum` / `minimum`, `arrayUnion` / `arrayRemove`, or a deterministic doc id derived from `event.id` | counters, quantities, watermarks, floors, at-least-once trigger rows | nothing to compare, nothing to drop, no retry |
| **1 — native precondition** | `ref.update(patch, { lastUpdateTime: snap.updateTime })` | the patch is derived from a document you just read, especially across an `await` | Admin SDK only; one argument; caller retries on `FAILED_PRECONDITION` |
| **2 — event-clock watermark** | re-read inside a transaction, compare the stored watermark against the incoming one, drop when not fresher, and advance the watermark on the winning write | out-of-order provider events, where the loser is a *later-delivered older truth* | a watermark field + unit discipline + a transaction |
| **3 — tell the human** | a typed conflict error surfaced in the UI | interactive edits (`ObjectView`, the pedido editor) | a read; the user re-applies their change |

Tier 0 is the goal state: a commutative or monotonic write has no loser, so there
is nothing to detect. Tier 1 is the default for server-side read-then-write —
it detects **any** concurrent change, needs no schema surface, and the version
token (`updateTime`) is server-maintained, so it cannot be forgotten, skewed, or
left un-advanced. Tier 2 remains necessary for provider events because the
competing write is not concurrent at all: a stale event legitimately sees an
unchanged document and simply carries older truth, which no precondition can
detect. Tier 3 exists because a human's unsaved work is not ours to discard.

### Two traps that make a guard inert

- **A predicate re-checked against a binding read outside the transaction is not
  a guard.** OCC gives the *write* isolation; it gives the *decision* nothing.
  Re-derive every input the predicate depends on from a `tx.get` result inside
  the callback. The pre-transaction read stays only as a cheap early-out.
- **The stamps are not interchangeable.** `ultimaModificacao` is **microseconds**
  on pedido / pagamento but **milliseconds** on produto and on the Mercado Livre
  link documents; `historicoEstadoPedido.data` is µs while `historicoFtIni.data`
  is ms. A comparison across units is a guard that silently never fires (µs
  values always dwarf ms ones). Any watermark comparison must name its unit.

### Drop versus surface

- **Server-side event handlers drop and log.** Returning a structured
  `skipped: 'stale'` is correct and expected; the sweep converges. What is *not*
  acceptable is dropping without a record — staleness must stay observable.
- **Interactive edits surface.** A losing user-initiated save raises a typed,
  narrowable error (per Critical rule 6) and the UI tells the operator the record
  changed elsewhere. Silently discarding what someone typed is never the answer.

### Where this is enforced

Root `CLAUDE.md` Critical rule 7 is the short form. The repo-wide sweep and the
shared helper in `packages/data` are tracked as issues, not shipped here.

**There is no lint rule, and there will not be one** (#776). Three candidate
checks were implemented against the repo and measured: "every `tx` write must be
preceded by a `tx.get` of the same ref" fires on 19 of 48 call sites with zero
true positives, "no non-`tx` `await` inside the callback" fires on 8 with zero,
and the one-hop dataflow version cannot separate the four real fixtures the audit
produced — the two broken sites and the two correct ones all build their write
from a binding declared before the transaction, and what separates them is
whether a *guard* exists, which is semantic. The instrument instead is
`packages/config-eslint/rules/firestore-transaction-inventory.test.js`: every
source file running a transaction is inventoried with its class (A self-contained
/ B outside decision + named guard / C network I/O in the window), and a new or
renamed call site fails CI until it says which it is.

## Consequences

- **Easier:** the decision at a write site becomes a four-way choice with a
  default, instead of an open design question re-answered per call site. Tier 1
  in particular turns a whole class of bug into a one-argument change on a write
  the code already performs.
- **New schema surface, and therefore rules drift.** Any tier-2 watermark added
  to a schema on the generator's validator whitelist means regenerating **both**
  rulesets and **both** snapshots (Critical rule 2). Tier 1 adds none — that is
  a large part of why it outranks a hand-rolled version field.
- **Tier availability is asymmetric between SDKs.** `lastUpdateTime`
  preconditions and `FieldValue.maximum` / `minimum` are **Admin-only**; the
  client SDK has `increment` and `arrayUnion` but neither of the other two. Since
  `apps/web` is client-first (ADR 0002), browser writes can reach tiers 0
  (partially), 2 and 3 only. Work that genuinely needs a precondition belongs in
  an API-only sibling app or `apps/functions`.
- **Tier 0's transforms re-cement the dependency floor.** `FieldValue.maximum` /
  `minimum` need `@google-cloud/firestore` ≥ 8.6.0, i.e. firebase-admin v14 —
  already a fixed decision, now with a second reason behind it.
- **Tier 1 is deliberately pessimistic.** It fails on *any* concurrent change to
  the document, including one to an unrelated field, so it needs a bounded retry
  and is the wrong choice for a genuinely disjoint-field merge. Where two writers
  own disjoint fields by design, say so at the call site — that is a tier-0
  argument, not an absence of one.
- **Cost:** tier 1 is cheaper than the transaction it replaces (no extra read, no
  retry storm). Tier 2 costs a transaction and one read; on Firestore Enterprise,
  where billing follows data scanned, that read must be a document get, never a
  scan for the document.

## Alternatives considered

- **Port the legacy compare-and-drop to every write site** → rejected. It is
  tier 2 applied uniformly, including where tier 0 or 1 is cheaper and safer, and
  hand-writing it is precisely what produced the five failure modes above.
- **A per-document `rev` integer** → rejected. Incrementing it requires a
  read-modify-write, it is schema surface on every collection (and therefore
  rules drift on every collection), and it duplicates `updateTime`, which
  Firestore already maintains for free and which no writer can forget to bump —
  including the Flutter app, which would never learn to maintain a `rev`.
- **`FieldValue.serverTimestamp()` as the watermark** → rejected for tier 2. It
  records *our* write time, not the *event* time; two events processed in the
  wrong order both get a forward-moving server stamp, so the guard cannot tell
  them apart. Out-of-order detection needs the provider's clock.
- **Pessimistic locking (a lease document per record)** → rejected. It adds a
  write, a TTL, and a new failure mode (a stale lease blocking a legitimate
  edit), for a contention level this workload does not have. ⚠️ Still rejected
  for ordinary edits — but see the *Addendum (2026-10)* below for the one narrow
  case where a lease is the right tool.
- **Do nothing and rely on review** → rejected: three instances of the same
  stale-closure bug reached production in reviewed code within a single audit
  pass.
- **A lint rule for the stale-closure shape** → rejected, with measurements
  (#776, see *Where this is enforced*). The property is semantic — "a guard
  exists and covers this binding" — so every syntactic proxy either misses the
  known-bad sites or also fires on the known-good ones. The AST-only variant is
  additionally defeated by this repo's own `no-inline-admin-collection` rule,
  which forces every ref through a collection handle built inline at the write
  site, leaving ~72% of writes structurally incomparable to their read. A
  file-level inventory test carries the classification instead.

## Status

Proposed (2026-08). Codified as Critical rule 7 in the root `CLAUDE.md`. The
repo-wide audit (#824) and the shared helper (#839) are tracked separately; no
call sites are migrated by this ADR. The automated check landed as the
transaction inventory test described above — #776 is closed, and its verdict is
recorded in that file's docblock.

## Correction (2026-08-19)

**Concurrency source #1 above — "dual-run coexistence" — is void.** There is no
dual run and there never was one. The legacy Flutter app writes only the legacy
production project; this repo writes only staging; the cutover *turns the legacy
app off* rather than running the two side by side. See the root `CLAUDE.md`
Critical rule 8 and ADR 0013.

**Nothing else in this ADR changes.** Source **2** (at-least-once, out-of-order
delivery — provider webhooks, the reprocess sweep re-driving hours-old payloads,
Cloud Tasks retries) and source **3** (two humans, two tabs) are untouched and
carry the four-tier ladder on their own; a Cloud Function trigger racing the
client write that fired it is a fourth. The tier-1 argument also survives its
Flutter phrasing — the point is that `updateTime` is server-maintained and needs
no schema surface, not who the other writer is.

If anything the correction **sharpens** the ADR. After the cutover this app is
the *sole* writer of the real data: a lost update has no second codebase to
attribute it to and no second source to reconstruct it from.

## Addendum (2026-10): a lease only around a non-idempotent external act

The rejection of lease documents above stands for **ordinary edits**: there a
stale lease blocks a legitimate change, and the four tiers already decide every
race between two Firestore writes. A lease is the right tool in exactly one
shape — a **non-idempotent EXTERNAL act sits between two writes**, and doing it
twice costs money or a credential. No transaction can enclose the external act,
and OCC arbitrates writes, not calls to someone else's API, so the tiers alone
let two runs both perform it.

That shape exists five times today in the list below, and each is a lease:

- **Shopee token refresh** (`apps/shopee/lib/shopee/core/tokenStore.ts`) — the
  refresh token is single-use and rotating, so two instances spending it can
  burn the pair.
- **Mercado Livre token refresh**
  (`apps/mercado-livre/lib/marketplace/core/tokenStore.ts`) — the same shape. ML
  was trusted to reject the second use of a refresh token; on 2026-12-25 it accepted
  two at once and only the later pair worked. 30 s, never renewed, corrupt or
  far-future reads as none. Its request has no timeout, so it relies on the second
  half of condition 5. Comparing the refresh token spent is not enough here, because
  ML may issue a second pair that kills the first: the holder of the latest turn
  always writes, and a holder that was taken over writes only until then, leaving the
  new lease in place. The lease lives on the `current` document; an account that has
  only migrated documents gets one, copied from the newest, with the first lease.
- **Access-claim propagation** (`packages/data/src/admin/cargoClaims/service.ts`)
  — a worker pages Firebase Auth custom-claim writes under a lease longer than
  its own lifetime.
- **The Melhor Envio label purchase** (`apps/melhor-envio/lib/freight/compraEtiqueta.ts`,
  #1677) — paying for a label twice spends wallet balance twice and leaves one
  label the pedido never learns about.
- **The Shopee native-kit create** (`apps/shopee/lib/shopee/kits/criacaoKitEmCurso.ts`,
  #1912) — `add_kit_item` is not idempotent, so two runs of one kit produto (two
  tabs, two operators, the CLI) create two kits with one SKU. Mapped to the five
  conditions below in `packages/schemas/src/produto/collection/kitCriacaoShopee.ts`:
  a fixed `ateMs`; never renewed (the post-send grace is a fixed function of
  what is stored); a corrupt, mis-sized or far-future lease reads as none; a
  token check + `lastUpdateTime` stamp right before the send, and a link written
  at an id derived from the `item_id` Shopee minted, so a holder that outlived
  its lease can only write its own kit's link; a stamped lease held through the
  listing lag. Its residual — a holder stalled at the send past the whole hold —
  ends in two LINKED kits that every publish refuses `vinculos-ambiguos` on:
  visible, never silent.

The draft publish lock (`publicacaoEmCurso`, #1911, `apps/shopee/lib/shopee/anuncios/reservaRascunho.ts`)
and Amazon's `feedsAmazonEmCurso` (`apps/amazon/lib/amazon/feeds/vezFeedFirestore.ts`) are
leases of the same shape that predate this list's last update.

A NEW lease must meet all five of these conditions, and is reviewed against
them:

1. **It expires.** A boolean flag cannot recover from a crashed holder — the
   balanço lock is this repo's example of a lock that never expires.
2. **It is never renewed.** A lock that renews itself cannot expire either.
3. **A corrupt lease reads as NO lease**, and so does one expiring implausibly
   far ahead (allowing a little clock slack between instances) — the wrong-way
   default: the failure mode of a bad lock is "no lock", never "locked for ever".
4. **It is fenced by identity.** The lease alone is a timing argument, and
   timing is not a guarantee: Cloud Run keeps running a request after its own
   504 and can throttle its CPU, so a holder's timers fire late. So the external
   act is started only after a fresh ownership check, and every write around it
   re-derives, inside its own transaction, either ownership or the IDENTITY the
   act was performed against — an anchor (the label id), a token (the refresh
   token spent) — so a run that outlived its lease does no harm when it wakes.
5. **It outlasts the window in which a holder can still be performing the act**
   — for the comprar claim, the whole request (the backend's ceiling plus a
   margin, pinned by `packages/config-eslint/rules/http-client-timeout-ceiling.test.js`)
   — **or** a takeover is made harmless by the identity fence of condition 4.

The two leases that predate this addendum do not meet every condition, and that
is recorded here rather than papered over:

- **Shopee's refresh lease** is 30 s, shorter than its 180 s request — it
  relies on the second half of condition 5: its commit compares the stored
  refresh token against the one it spent, so a takeover cannot overwrite a newer
  pair. It has no far-future guard (condition 3).
- **`cargoClaims`** has no far-future guard either (condition 3). Its fence is
  the ownership/phase/cursor re-check on every checkpoint.

Adding the far-future guard to both is tracked in #1802, not part of #1677.

A lease that cannot meet these is not a lease this repo uses; a race between two
Firestore writes is never a reason for one.
