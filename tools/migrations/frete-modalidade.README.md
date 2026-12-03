# Audit: `FreteDoPedido` blocks with no usable `modalidade` (#1165)

**Status: AUDIT ONLY — read-only; no `--apply` path, never writes.** The count is the
deliverable. It is a Phase 4 step of the cutover runbook, #1208.

## Why

PR #1164 flipped `freteDoPedidoSchema.modalidade`'s default from `'0'` (CIF — the only
modalidade that charges freight INTO the NF-e) to `'1'` (FOB). A Zod `.default()` fires on
`undefined` only, so the stored corpus splits into two populations with different symptoms:

| Bucket                    | Stored `modalidade`                    | What the readers do                                                                                                                                                                                                                                                    |
| ------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — `modalidade-ausente`  | key absent                             | reads `'1'` (FOB) since #1164 — before it, silently CIF                                                                                                                                                                                                                |
| 2 — `modalidade-invalida` | `null`, `''`, the number `0`, non-enum | the WHOLE block fails `freteDoPedidoSchema`. On a pedido, `bundle.ts:parseFreteFromPedido` then treats the freight as absent: the NF-e loses `<transp>` (transportadora, veículo, volumes, `codRastreio`) and falls back to `modFrete='9'`, with only a `console.warn` |
| `bloco-nao-mapa` (rare)   | the block itself is not a map          | same as bucket 2                                                                                                                                                                                                                                                       |

A stored JSON `null` is bucket **2**, not bucket 1. The audit tells them apart with
`Object.hasOwn`, and each JSONL row carries `tipoDoValor` (`ausente` / `null` / `number` …).

**Expected: zero in both buckets.** The Dart field is non-nullable and
`_modalidadeFreteToJson` never returns null, so an absent key can only come from a document
that predates the field, a console edit, or a partial merge. A non-zero count is the finding.

## The three places the block lives — corrected from the issue

| Source                     | Path                                           | Feeds the NF-e? |
| -------------------------- | ---------------------------------------------- | --------------- |
| `freteInicial`             | `pedidos/{id}.freteInicial`                    | **yes**         |
| `freteNoMomentoDoCheckout` | `pedidos/{id}/checkout/{id}` — **singular**    | no              |
| `resolucao.frete`          | `pedidos/{id}/incidentes/{id}.resolucao.frete` | no              |

⚠️ #1165 (and its copy in #1208) names two of these wrongly: `checkouts` (plural) and
`incidentes/{id}.frete` (top level). Both would read nothing and report a clean zero. The
schemas are the authority: `checkoutFretePedidoMeta.collectionPath` and
`resolucaoSchema.frete`. `predicate.test.ts` pins both against the real schemas.

## When

In the migration window, on the **NEW** project, after the Firestore import (#1208, Phase 4).
Earlier is wrong: the legacy app is the only live writer of the source project until the
window switches it off, so a count taken before is superseded by its own later writes.

**Before the run**, the two new key indexes must be deployed with the window's index deploy:
`checkout (__name__ ASC)` and `incidentes (__name__ ASC)`, both COLLECTION_GROUP (see
"Cost"). `pedidos (__name__ ASC)` already exists.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:frete-modalidade --project <new-project-id>
# one source at a time (pedidos is the big one):
pnpm --filter @delfrance/migrations audit:frete-modalidade --project <id> --target pedidos
pnpm --filter @delfrance/migrations audit:frete-modalidade --project <id> --target checkout,incidentes
```

`--project` is required, never inferred, and matched against the service account
(`src/admin.ts`). `--apply` is REJECTED, not ignored. `--target` accepts `pedidos`,
`checkout`, `incidentes`, and refuses anything else (`checkouts` included).

## Reading the output

On stdout, per source: documents read, blocks present, bucket 1, bucket 2, non-map blocks,
and the valid blocks by value (`'0'` there is a real, honoured CIF — shown, not flagged).

`tools/migrations/out/<timestamp>-frete-modalidade-dryrun.jsonl` — one line per finding:

- `path` — the document;
- `field` — the bucket: `modalidade-ausente`, `modalidade-invalida` or `bloco-nao-mapa`;
- `from` — `null` (nothing is ever written);
- `to` — `{ fonte, classe, pedidoId, valorArmazenado, tipoDoValor, estado, transporteNoBloco }`.
  `transporteNoBloco` lists the transport sub-blocks holding a value — for a bucket-2 pedido,
  exactly what its NF-e drops.

A `skip` line with reason `fora-do-escopo` is a same-named collection group outside
`pedidos/`; it is not counted.

## If the count is non-zero

- **Bucket 1** — a separate one-time `tools/migrations` script stamps `modalidade: '1'` on the
  affected blocks. Not a compat branch in the readers. It was deliberately not written up
  front: #1164 already makes these read as FOB, so stamping only buys durability.
- **Bucket 2** — a human decision per document (or a blanket `'1'`), because today the nota
  silently drops the shipping data. Use `transporteNoBloco` to weigh each one.

## Verify

- The numbers go on #1208 (its checklist asks for them).
- Run it twice: identical counts and JSONL (a pure read).
- After any stamping run: a re-run reports **zero** in the stamped bucket; spot-check one
  pedido in the web UI (Frete tab shows "Contratação por conta do Destinatário (FOB)") and
  an emitted NF-e (`<modFrete>1</modFrete>`, `<vFrete>0.00</vFrete>`).

## Cost

Firestore cannot filter on a missing map key, so each source is a scan: a plain
`orderBy(documentId())` key walk with the test in memory, **projected** to the one field that
holds the block (`freteInicial`, `freteNoMomentoDoCheckout`, `resolucao`). One read per
document; no per-document follow-up reads.

Each walk rides a declared key index (#1895, `key-walks.json`): `pedidos` (COLLECTION, existing),
and **`checkout` + `incidentes` (COLLECTION_GROUP, added for this audit)**. Enterprise has no
implicit key index — without one, every page re-scans the collection. Like every key index
in `key-walks.json`, the two new ones are migration-only and #1896 deletes them after the
cutover. After the index deploy, prove the planner uses them:

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id> --only checkout
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id> --only incidentes
```
