# Audit: the `ehKitVirtual === true` contagem (Shopee step 19, L7)

**Status: AUDIT ONLY — a read-only COUNT for Lucas's review; no `--apply` path, never writes.**

## Why

Shopee step 19 (#1527) gives `ehKitVirtual` a meaning on Shopee: the FIRST
publish of a produto with `ehKit && ehKitVirtual` and no live Shopee link goes
to `add_kit_item` — a native kit whose composition is frozen once created —
instead of `add_item`.

The legacy Flutter app set the flag for Mercado Livre "User Products" kits
(`exportarProdutos.dart:157-170`, ML `models.dart:1787-1873`). The imported
corpus can therefore carry `true` on produtos nobody meant as a native Shopee
kit. Lucas's old Shopee kits are ordinary listings with the flag false/null
(2026-10-07).

This script lists every produto whose flag is `true`, split by whether it
carries a Mercado Livre link. **Lucas reviews the list and decides produto by
produto** (switch the flag off on the produto screen, or keep it). Nothing is
flipped by a script; there is no backfill.

It is named a **contagem**, never a census: Lucas rejected a census of native
kits (step 19's L7) — old kits cannot become native without a delete + create he
does by hand.

## When

At the cutover, in the migration window (root `CLAUDE.md` rule 8, ADR 0013):

- on the **NEW** project,
- right after the Firestore import,
- and BEFORE production `apps/shopee` App Hosting serves a `--live` publish.

Earlier is wrong: the legacy app is the only writer of the SOURCE project until
the window switches it off, so a count taken before the import is superseded by
its own later writes. The window issue is **#1854**
(`needs-migration-window` + `task: ops-deploy`), linked from #1208.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:kit-virtual-contagem --project <id-do-projeto-novo>
```

`--project` is required, never inferred, and matched against the service
account (`src/admin.ts` refuses a mismatch). Credentials come from
`FIREBASE_SERVICE_ACCOUNT` / `FIREBASE_SERVICE_ACCOUNT_PATH` (the script loads
`.env.local`) or `--service-account <path>`. `--apply` is REJECTED, not ignored.

A staging run is a rehearsal only, and it is Lucas's to run.

## Reading the output

`tools/migrations/out/<timestamp>-kit-virtual-contagem-dryrun.jsonl` — one line
per produto with `ehKitVirtual === true`. Each line is the runner's shape:

- `path` — `produtos/<id>`;
- `field` — the split: `com-mercado-livre` or `sem-mercado-livre`, so the file
  greps by it;
- `from` — `null` (nothing is ever written);
- `to` — the row.

| `to` field        | What it says                                                                                                                                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `produtoId`       | the produto                                                                                                                                                                                                    |
| `paiId`           | `null` for a root; the parent's id for a child (a família-de-um member mirrors the parent's flag and is never published on its own)                                                                            |
| `ehKit`           | `ehKit === true`, strictly                                                                                                                                                                                     |
| `temComponentes`  | `componentesKit` has at least one component                                                                                                                                                                    |
| `comMercadoLivre` | `mlNoProduto` OR `mlNosFilhos`                                                                                                                                                                                 |
| `mlNoProduto`     | an ML link doc in the produto's OWN subcollections — `produtoMercadoLivre` or `variacaoMercadoLivre`                                                                                                           |
| `mlNosFilhos`     | ANY child holds a `variacaoMercadoLivre` doc — every child is asked; one child alone does not decide                                                                                                           |
| `comShopee`       | a Shopee link doc (`prodshopee` or `variashopee`) in the produto's own subcollections, whatever its estado or conta — a #1911 listing DRAFT (a `prodshopee` doc with no `item_id`) counts too — a fact to read |

On stdout:

- the total, split by `comMercadoLivre`;
- the subset `ehKit !== true` — step 19's publisher refuses those
  (`kit-virtual-sem-kit`), and the produto screen switches the flag off on the
  next save;
- `comShopee` and how many rows are children.

A row `comMercadoLivre: true` is most likely a legacy User Products kit: the flag
was set for ML, not for Shopee. A root row with `ehKit: true`, no Shopee link and
`comMercadoLivre: false` is the one a first Shopee publish would turn into a
native kit — and so is one whose only Shopee link is a draft (`comShopee: true`):
an unnamed publish of a kit-virtual produto ignores its drafts.

## Verify

- Run it twice: the counts and the JSONL are identical (a pure read, idempotent).
- Open three rows on the produto screen and check the flag, the components and
  the ML link.
- Lucas approves the list on #1854 before production `apps/shopee`
  serves publishes.

## Cost

The key index is the only index the walk needs, and no filter index should be
added. The walk is a plain `orderBy(documentId())` key-order scan of `produtos`,
with `ehKitVirtual === true` tested in memory — the shape
`2026-08-ml-pedido-pago-audit` used until 2026-12 — riding the **declared** key index
`produtos(__name__ ASC)` (#1895, listed in `key-walks.json`). Enterprise has no
implicit key index: without it every page re-scans the collection (#1895
measured 1,665 index rows read per page of 300 on `pedidos`).
`where('ehKitVirtual','==',true)` looks cheaper and is not: Firestore
**Enterprise** never throws `FAILED_PRECONDITION` for a missing index; it silently
full-scans and bills data scanned. Indexing it would need a NEW composite for a
one-off report.

Only a counted row pays for more reads:

- four `limit(1)` reads of its own subcollections: `produtoMercadoLivre`,
  `variacaoMercadoLivre`, `prodshopee` and `variashopee`. Both kinds are read
  because a mirrored member holds the variation kinds;
- the children query `where('paiId','==',<id>)`, the shape the app already runs,
  served by the declared `produtos (paiId, …)` composites;
- one `variacaoMercadoLivre` `limit(1)` read per child.

That is 5 + F reads per row, F being the number of children.

**Projected walk (scan audit #41).** The key walk fetches only the four fields
the count reads (`paiId`, `ehKit`, `ehKitVirtual`, `componentesKit`), and the
children query fetches keys only. Before, every page carried 300 whole produtos —
`precos` maps, descriptions, media refs — to test four fields. The output is
identical, because an absent field reads `undefined` either way. The certain
saving is wire bytes and client deserialisation. For an assumed 20k–80k produtos
at 3–8 KiB, that is roughly 60–640 MB down to a few tens of MB, and about
20 s–2.5 min less wall-clock. Whether Enterprise also bills fewer read units is
**unmeasured**: the key index does not cover those fields, so every entity row is
still fetched. In money the difference is under a cent either way.

**The per-row `limit(1)` probes have no measured plan (scan audit #42).** "5 + F
reads" counts documents RETURNED. It is not a proven scan bound. Each probe is an
unfiltered COLLECTION-scope query on `produtos/<id>/<sub>`. No index declares that
shape, and the repo has no measured Enterprise plan for any per-parent
subcollection query. For `produtoMercadoLivre`, the COLLECTION-scope `[id]` /
`[contaOuterRef]` indexes may bound it to the parent, since measured
COLLECTION-scope plans print a `partition:` line. For `variacaoMercadoLivre`,
`prodshopee` and `variashopee` there is no COLLECTION-scope index at all, so the
plan is unknown. It could be a parent-bounded scan, or an id-wide scan with a
residual parent filter.

- **Best case** (bounded): R × (5 + F) cheap reads, about R × (1 + F) × 40 ms of
  sequential latency. For example, R = 200 and F = 3 give about 30 s.
- **Worst case** (each probe scans its whole collection id): for collections of
  10k–30k docs with R = 200 and F = 3, that is about 10–30M docs scanned, about
  $0.05–$0.15, and about 2–6 min of added wall time. It reaches tens of minutes
  only if R reaches the low thousands.

Before the window, Lucas explains one probe per collection id on staging. Use one
parent that has docs and one that has none, so an early hit cannot hide a scan.
The verdict needs rows scanned bounded by the parent's own docs. If a probe scans
id-wide, the least invasive fix leaves this script unchanged: add a
migration-only COLLECTION-scope `__name__ ASC` index for that id, then re-explain.
The same measurement also settles the runtime readers that use this shape
(`apps/shopee` `componentesKit.ts`, `descobertaEstoque.ts`).

## Code

`src/2026-10-kit-virtual-contagem/`: `audit.ts` (the walk, no write path),
`predicate.ts` (row → JSONL line, pure) and their tests. The predicate's truth
table includes a family whose ML link sits on its SECOND child only.
