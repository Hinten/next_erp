# @delfrance/rules-gen

Generates the Firestore rulesets from the Zod collection metadata in
`@delfrance/schemas`. **`firestore.rules` and `firestore.e2e.rules` at the repo
root are generated output — never hand-edit them.**

Why a custom generator instead of an npm package: **ADR 0003**
(`apps/docs/src/content/docs/adr/0003-firestore-rules-generator.md`).

## The two rulesets

| File                  | Consumed by                                                                               | Contents                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `firestore.rules`     | **production** — root `firebase.json`                                                     | the real rules                                              |
| `firestore.e2e.rules` | **staging** (`firebase.staging.json`) and the offline emulator lane (`firebase.e2e.json`) | the same rules **plus** one `e2e_<runId>_*` namespace block |

The `--e2e` variant exists because each e2e workflow run seeds its fixtures into
a per-run `e2e_<runId>` namespace. Under the production ruleset those
collections are default-denied, so **deploying the plain `firestore.rules` to
staging breaks e2e on every branch** (issue #160).

> ⚠️ **Never deploy `firestore.e2e.rules` to production** — it opens every
> `e2e_`-prefixed collection.

## Commands

```bash
pnpm --filter @delfrance/rules-gen gen:rules          # → firestore.rules
pnpm --filter @delfrance/rules-gen gen:rules:e2e      # → firestore.e2e.rules
pnpm --filter @delfrance/rules-gen gen:rules:check    # drift check (no write)
pnpm --filter @delfrance/rules-gen gen:rules:e2e:check
pnpm --filter @delfrance/rules-gen test               # unit + snapshot tests
pnpm --filter @delfrance/rules-gen test:rules         # emulator behavior suite
pnpm --filter @delfrance/rules-gen validate:api       # server-side compile
pnpm --filter @delfrance/rules-gen report:legacy-coverage        # see below
```

## What the Flutter app loses on cutover

A database has exactly one ruleset, so the day the generated `firestore.rules`
replaces the legacy Flutter one, every collection the legacy ruleset granted and
this one does not becomes **default-denied for the Flutter client** — silently,
with no error an operator can act on. Issue #783 found that the hard way for
Mercado Livre.

`report:legacy-coverage` turns that into a mechanical diff and writes
`apps/docs/src/content/docs/architecture/legacy-rules-coverage.md` (committed, so
it is readable without the legacy checkout). It also flags, heuristically, which
legacy collections the Flutter **client** actually touches versus the ones only
its Admin-SDK backend does — the latter lose nothing.

⚠️ It reads `.old/`, which is **gitignored**: run it from the main checkout, not
a worktree and not CI. The staleness check in `src/legacyCoverage.test.ts` skips
itself when `.old/` is absent; the parser tests always run.

Five collections the legacy ruleset granted are deliberately **not** registered
here, so the generated ruleset has no match block for them — document or
collection group — and every client is default-denied: `integracao/*/token6h`,
`integracao/*/tokenDuravel`, `int_frete/*/tokenMelEnv`,
`notificacoesMercadoLivre` and `questionsML`. They are server-only: the token
stores and the two Mercado Livre queues are reached through the Admin SDK, which
bypasses rules, and no browser code reads or writes them. The report lists them
as legacy grants this ruleset does not reproduce — that is the intended state,
not a gap to close. The same holds for `credenciais`, `credenciaisWhatsapp`,
`credenciaisLojaIntegrada` and `certificadoSecreto`.

Each `gen:` invocation writes **one** file, so a schema change needs **both**.

## After any `*Meta` / PERM / validator-whitelist change

1. Run `gen:rules` **and** `gen:rules:e2e`.
2. Refresh the two vitest file snapshots in `src/__snapshots__/` (`vitest run -u`
   in this package). These are `toMatchFileSnapshot` snapshots asserted by
   `src/generate.test.ts` — a stale snapshot fails the unit-test step, which is a
   _different_ failure from the drift check.
3. Commit the regenerated files. The snapshot diff is what shows reviewers the
   exact rules impact of a schema change.

Skipping step 1 or 2 reds `ci-rules.yml`.

## Write guards

A schema-derived validator can only say what each field LOOKS like. An invariant
that ties a doc's fields to its own id, or to another doc, goes in
`WRITE_GUARDS` (`src/registry.ts`) instead: hand-written rules functions plus a
`create` and an `update` condition, ANDed outside the su bypass exactly like a
validator. Today there is one — `arquivos`, whose `filepath`/`filename` must be
what the doc id implies (`src/writeGuards.ts` says why). Its behaviour suite is
`test/arquivos.rules.test.ts`.

## Read guards

A collection's read permission is one claim bit. When WHICH documents a user may
read depends on the document, the condition goes in `READ_GUARDS`
(`src/registry.ts`): hand-written rules functions plus a `get` and a `list`
condition. The generator then emits `allow get` and `allow list` in place of
`allow read`, each as `isSuperUser() || (p(<read>) && <condition>)` — a read
guard narrows the permission, so it sits INSIDE the super-user branch, unlike a
validator or a write guard.

- `get` may read `resource`. A get of a missing document is evaluated with
  `resource == null`, so the condition must decide that case too.
- `list` must be decidable from the request alone. Rules are not filters: a
  list condition is judged for the query, not applied to each document it
  returns, so one that depends on `resource` does not restrict which documents
  come back. On Enterprise a pipeline read is judged by the `list` rule too,
  even when it names its documents. `emitRules` throws on a `list` condition, or
  a guard function, that mentions `resource`.
- Firestore ORs every `allow` that matches a path, so a guarded collection must
  have no second match block. `emitRules` throws on the two cases it can see: a
  guarded subcollection that also emits a collection-group read, and a
  hand-written extra block whose path names the guarded documents (the same
  segments, or a recursive wildcard on the way to them). It cannot judge a block
  that puts a single-segment wildcard where the collection has a name — the e2e
  namespace block — because that depends on the block's own condition; for
  `arquivos` that case is pinned by `src/generate.test.ts` (one match block on
  the collection) and by the behaviour suite, which runs both rulesets.
- A collection with no read guard emits the same bytes as before.

Today there is one — `arquivos` (`src/readGuards.ts`): the file of a conversation
needs the Mensagens read permission on top of the Arquivos one. Which records
those are is `arquivoDeMensagem` in
`packages/schemas/src/storage/arquivoAcesso.ts`. The rule takes every pattern
and literal from that module's exported constants, so those cannot drift; the
way they are COMBINED is written a second time in `src/readGuards.ts`, and is
held to the TypeScript function by `src/generate.test.ts` (the exact text) and
by the row-by-row table of the behaviour suite, which checks the classifier and
the rule against one hand-written column. A change to the logic of
`arquivoDeMensagem` therefore needs the same change in `src/readGuards.ts` and
a table row that tells the two apart. A regex source passes through
`rulesPatternFromJs` (`src/rulesRegex.ts`) on its way into a `matches()` call:
it accepts only the subset RE2 and JavaScript read alike and throws on anything
else. The classifier's server-only marker (`acesso`) is in
`arquivoMeta.serverOwnedFields`, which is what keeps a client from writing the
field the read rule depends on. Hand-written `storage.rules` applies the same
pair of permissions to the objects those records anchor.

Behaviour suite: `test/arquivos.rules.test.ts`, against both rulesets. It runs
on the Standard-edition emulator of `firebase.rules.json`, where no pipeline
executes. Pipeline reads are covered on the Enterprise-edition emulator of
`firebase.e2e.json` instead, by
`apps/web/e2e/arquivos-leitura.emulator.e2e.spec.ts` (the `E2E gate (emulator)`
lane), through the real client SDK and Auth claims.

## Datetime fields

Datetimes are epoch integers (#484), declared through `millisSinceEpoch()` /
`microsSinceEpoch()` from `@delfrance/schemas`, so a whitelisted validator emits
`is int` for them. An ISO datetime (`z.string().datetime()`, JSON-schema
`format: 'date-time'`) as a **top-level field** of a whitelisted schema — bare or
wrapped in `.nullable()` / `.optional()` / `.default()` / `.catch()` — **fails
generation**; it is neither skipped nor loosened to `is string`. Fix the schema,
not the generator.

⚠️ The check stops at the first nesting level, like every other clause: a nested
object is only `is map`, an array only `is list`, and a non-nullable union is
skipped. So a nested ISO datetime — `cheque.bomPara` inside `pagamentoSchema`, for
one — does **not** fail generation.

## Size gate

`src/size-gate.ts` hard-fails generation above **120 KiB** and warns above
**90 KiB**, well under the platform's 256 KiB source / 250 KiB compiled limit.
Both rulesets are ~32 KB today. A validator-whitelist explosion therefore fails
locally at generation time rather than at deploy time.

## Super user (break-glass)

The generated rules carry a dedicated boolean `su` custom claim that
short-circuits every permission **and** tenancy check via `isSuperUser()`.
Field validators still apply. The claim is minted server-side for accounts with
`usuario.isSuperUser` and is **never** self-grantable.

```bash
pnpm --filter @delfrance/test-fixtures create-super-user <email>
```

That is durable — it also sets `usuarios/<uid>.isSuperUser`. Note that
`grant-all-perms` is **not** the same thing: it grants every _defined_
permission bit but does not bypass tenancy.

## Deploying (humans only)

**Agents never run `firebase deploy`.**

**Production** deploys from CI: `.github/workflows/deploy-rules-production.yml`
runs on every push to `production`, regenerates `firestore.rules` with
`gen:rules`, and deploys it with the indexes and `storage.rules` through the root
`firebase.json`. Operator guide: `tools/deploy-env/CI-DEPLOY.md`, section "Rules,
indexes and Storage rules". Never hand-deploy production while a run is in
progress.

**Staging** stays a hand deploy, and MUST use the staging config, which points at
`firestore.e2e.rules`:

```bash
firebase deploy --only firestore:rules --config firebase.staging.json --project <staging>
```

Never pass a staging config to a production project.

## CI (`ci-rules.yml`)

- `rules-offline` — lint/typecheck/unit tests + **both** drift checks.
- `rules-emulator` — the `test:rules` behavior suite against the Firestore
  emulator (`firebase.rules.json`, port 8081). Its helper hard-fails in CI when
  `FIRESTORE_EMULATOR_HOST` is unset, so the suite can never silently skip.
- `rules-api-validate` — compiles both rulesets server-side via the Firebase
  Rules API. Persists nothing; skipped on fork PRs.
