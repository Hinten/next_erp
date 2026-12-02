# `reparo-uptin/` — one-time repair of inherited UPtin links (#2094)

The legacy Flutter app's User-Products takeover
(`.old/packages/canais_de_venda/mercado_livre/lib/src/tasks.dart:867-1036`) left
three shapes in the data this app imports:

1. **Zombie source links.** The old parent link (`id` = the closed source `MLB…`)
   and its numeric variation links survive next to the replacements. Legacy
   deleted them only when EVERY variation link was in that run's delete set, and
   a retry after a partial run never put the already-imported members there.
   They keep `integracoesComProduto`, and the sweep keeps sending stock to a
   closed item.
2. **Replacements never linked.** The takeover threw on the first variation it
   could not find, by `VariacoesML.id` with no conta or parent filter, and the
   rest of `new_items` were never imported.
3. **A family bound to another produto**, through the global `familyId`
   fallback.

The live takeover (`importacao/importMigration.ts`, #441) cannot fix these by
replay: it requires every reported variation to map to exactly one old link. The
repair reuses the takeover's rules (`importacao/uptinVinculos.ts`) instead, so
it writes exactly the links the takeover would have written.

## Decisions (Lucas, 2026-12-02)

- The tool lives in this app, not in `tools/migrations`, because it needs the
  token refresh, the family fold, the UPtin builders and the in-process stock
  push. It honours the `tools/migrations/README.md` contract.
- Zombies are **deleted**, the same as the takeover's completion. Each pre-image
  is saved, and `restaurar` re-creates it with `create()`.
- The legacy produto arrays (`marketplace`, `marketplaceIds`,
  `statusProdutosMarketplace`) are **counted, never written**, because nothing
  here reads them.
- **No SKU or title matching.** A replacement whose old link is gone and that no
  member link covers is `ambiguo`, for a human.

## The phases

Run them in order with the CLI (`scripts/reparo-uptin.ts`). Each phase writes a
timestamped JSONL under `apps/mercado-livre/out/` (gitignored), with `-dryrun`
in the name when nothing was written. A run that throws ends with an `aborted`
line, and every phase can simply be re-run.

```bash
# 1. CENSUS — read-only, always (refuses --apply)
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase censo
#    [--conta <integracaoId> …] [--sem-catalogo]

# 2. REPAIR the census's `reparar` units: dry-run, review, apply, then confirm
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reparar --plano out/<stamp>-reparo-uptin-censo-dryrun.jsonl
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reparar --plano out/<stamp>-reparo-uptin-censo-dryrun.jsonl --apply
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase censo   # must plan ZERO `reparar` units

# 3. RESEND current ERP stock for the repaired anchors, verified on ML
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reenviar --alvos out/<stamp>-reparo-uptin-reparar.jsonl --apply
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase reenviar --alvos out/<stamp>-reparo-uptin-reenviar.jsonl --somente-falhas --apply

# RECOVERY — re-create what a repair deleted (create-only, never overwrites)
pnpm --filter @delfrance/mercado-livre-app reparo:uptin --project <id> --fase restaurar --pre-imagens out/<stamp>-reparo-uptin-reparar-preimagens.jsonl [--unidade '<conta>|<MLB…>'] --apply
```

`--project` is required and must match the service account's own `project_id`
(`getAdminFirestoreDoProjeto`). Application default credentials are refused.
⚠️ **Agents never run this against staging or production** (root `CLAUDE.md`
rule 8). It calls the real Mercado Livre API with each conta's token.

### What each phase does

- **`censo`** — for each active ML conta:
  - Walks the conta's parent links one stored ref form at a time.
  - Multigets every legacy `MLB…` link. The closed UPtin sources become units.
  - Plans each unit on fresh ML and Firestore evidence (`planejar.ts`, pure).
  - Unless `--sem-catalogo`, scans the provider catalogue for live UPtin
    destinations that no local link names (`sem-origem`, manual: with the
    source link gone there is no proof of which ERP produto they belong to).

  It also counts links stored under a ref form no conta walk reads
  (`completude`). Those links are also invisible to the link triggers' survivor
  checks.

- **`reparar`** — one Firestore transaction per unit, units serial (see
  "Concurrency" below). After each commit, `adicionarContaSeViva` heals the
  anchor's `integracoesComProduto` (tier 1). The link triggers also maintain it.
  The deleted documents' pre-images go to `…-preimagens.jsonl`, fsynced BEFORE
  the transaction can commit.
- **`reenviar`** — for each repaired anchor:
  1. Re-verifies the repaired family links (`reverificarAnuncio`). Legacy left
     families at estado `am`, which the stock planner skips and
     `reenviarComErro` does not re-arm.
  2. Pushes the CURRENT ERP stock through the `enviar-estoque` route's own path
     (`estoque/estoqueManualConta.ts`), 50 anchors per push.
  3. Reads ML's number back (`verificarEstoque.ts`): `available_quantity`, or
     the `seller_warehouse` location on a User-Products stock conta. A mismatch
     is re-read once after a pause.

  Nothing is imported from ML into the ERP. This phase is kept apart from
  `reparar`, so a failed send is retried without repeating any destructive
  write.

- **`restaurar`** — creates each pre-imaged document again, and leaves one that
  exists alone (`ja-existe`). ⚠️ It restores only the deletions. The links the
  repair created, and its completed receipt (which makes publish refuse the old
  item), are in the `reparar` evidence op by op, for a human to revert.

### Outcomes (`resultado` / `motivo` in the census)

| `resultado`           | Meaning                                                                    | `motivo` examples                                                                                                                                                                       |
| --------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reparar`             | All evidence agrees. The unit's ops are listed.                            | —                                                                                                                                                                                       |
| `ambiguo`             | Conflicting or missing proof. A human decides. Nothing is written.         | `variacao-sem-vinculo`, `origem-duplicada`, `membro-duplicado`, `membro-em-outro-filho`, `familia-em-outro-produto` (with the proposed move), `variacao-nao-migrada`, `conflito-membro` |
| `nao-resolvido`       | Not ready or uncertain. Re-run later. Nothing is written.                  | `leitura-do-provedor` (403/404/5xx/timeout), `relatorio-ausente`, `ativacao-pendente`, `destino-nao-confirmado`, `migracao-do-app-em-andamento`, `conta-compartilha-vendedor`           |
| `excede-lote`         | More than 500 writes in one unit. It is never split.                       | —                                                                                                                                                                                       |
| `encerrado-sem-uptin` | A closed listing that never migrated, still live by estado. Reported only. | —                                                                                                                                                                                       |

A paused listing is **live**: its links are kept, never pruned.

## Concurrency

Stock sync, the link triggers, the `items` webhook, publish and the operators
all keep writing while this runs. The apply transaction is rule 7 **class B**,
inventoried in `firestore-transaction-inventory.test.js`:

- It re-reads the unit inside the transaction, through the same assembler the
  census used (`evidenciaLocal.ts`), and re-plans.
- It writes only when the re-plan's **identity signature** still matches the
  reviewed plan. The signature covers the paths created and deleted, and the
  fields updated. It ignores `ultimaModificacao`/`estado`/`status`, which the
  live system moves constantly. Otherwise the unit is `divergente`: written
  nowhere, and re-censused.
- Every document it creates is already in its read set (the child's and the
  anchor's link subcollections are read whole, the receipt by path), so a
  concurrent create aborts the attempt. `create` is the hard precondition
  behind that.
- It writes provider data only into documents it creates. An existing family
  link takes only `uptinSomenteMembros` and `contaOuterRef`.
- It writes the takeover's receipt `completed: true` in the same transaction.
  The live `handleUptinMigration` then answers `concluida`, and publish refuses
  the old item.
- ML is read before the transaction, never inside it. A 429 stops that conta
  for the rest of the run, because the stock sweep shares the quota.

`caminhos.ts` refuses any path outside parent links, variation links and
receipts, so no edit to an evidence file can make `--apply` touch a produto,
an estoque row or a pedido.

## Order, timing and prerequisites

- **After go-live**, on the new project's imported data, with the legacy app
  OFF. It is not a go-live gate (#1208, "After-go-live follow-up"). Earlier runs
  on the source project would be superseded by legacy writes.
- **Stock sync stays ON.** Run the census right after go-live, and tell
  operators **not to publish the listed parent produtos** until they are
  repaired. A publish over unlinked children POSTs duplicate items, and the
  orphan sweep can then close the live members.
- The ML functions codebase (link triggers) and the ML App Hosting backend
  deployed from a tree containing this code. The tool itself is a local CLI and
  deploys nothing.
- **Credentials**:
  - a service account of the target project with Firestore read/write (via
    `FIREBASE_SERVICE_ACCOUNT_PATH` in the repo-root `.env.local`);
  - `MERCADO_LIVRE_CLIENT_ID`/`MERCADO_LIVRE_CLIENT_SECRET` for token refresh. A
    refresh persists through the shared "one wins" `tokenDuravel` store. Never
    run this from CI.
  - For `reenviar` on a `warehouse_management` conta, the same
    `MERCADO_LIVRE_STOCK_MULTIORIGEM_ENABLED` the backend runs with.
- **Indexes** (all already declared in `firestore.indexes.json`, no new one).
  Confirm each is READY before the run, because Enterprise full-scans a missing
  one silently:

  | Collection group       | Fields                                                  |
  | ---------------------- | ------------------------------------------------------- |
  | `produtoMercadoLivre`  | `(contaOuterRef, __name__)` — the census walk           |
  | `produtoMercadoLivre`  | `id` — sources, families                                |
  | `variacaoMercadoLivre` | `produtoMercadoLivreOuterRef` — the source's variations |
  | `variacaoMercadoLivre` | `itemId` — destination members                          |

  Per-produto link subcollections are read whole (a handful of documents, no
  index). `integracao where tipo == 1` reads tens of documents, once per run.

## Staging rehearsal and verification

1. **Staging**:
   1. `censo`, and read the counts per `resultado`.
   2. `reparar` dry-run (every unit `reparavel`), then `--apply`.
   3. `censo` again: it must plan **zero** `reparar` units. That is the
      idempotence check.
   4. `reenviar --apply`, then `--somente-falhas` until it reports nothing.

   Staging data never needs to be preserved. Re-seed it if that is simpler.

2. **Production**: the same sequence. Then copy `out/` somewhere durable. The
   pre-image file is the only copy of what was deleted.
3. Accept the run when:
   - the second census plans zero `reparar` units;
   - every `ambiguo`/`nao-resolvido` unit is still reported, with its reason;
   - every resend target is `confirmado`, or carries an actionable reason in
     the `reenviar` evidence.

## Tests

| File                                        | What it covers                                                                                                                                                                                                                                                        |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planejar.test.ts`                          | Every planner outcome: missing old links, duplicate bindings, family/member identity, account isolation, uncertain ML answers, partial migrations, the batch cap, and the signature's near-misses.                                                                    |
| `aplicar.test.ts`                           | census → apply → census on an in-memory Firestore with optimistic concurrency. A webhook first, an operator delete, a concurrent create inside the window, an interrupted commit and a rate-limited conta all end written once or not at all. It also covers restore. |
| `aplicar.firestore.test.ts`                 | The same on the emulator: real queries in the transaction and the real tier-1 heal.                                                                                                                                                                                   |
| `reenviar.test.ts`                          | The resend and the provider check.                                                                                                                                                                                                                                    |
| `importacao/importMigration.golden.test.ts` | Proves the shared-rule extraction did not move the live takeover's writes.                                                                                                                                                                                            |
