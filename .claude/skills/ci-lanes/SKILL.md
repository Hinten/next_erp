---
name: ci-lanes
description: >-
  Reference for this monorepo's GitHub Actions lanes and the gate pattern that
  makes "CI green" mean "the suite passed". Use when adding, editing, debugging
  or reviewing anything under `.github/workflows/`, when a check is missing or
  unexpectedly skipped on a PR, when wiring a required status check on the
  `protect-main` ruleset, or when deciding what should trigger a lane. Covers
  the `changes` scope job and `.github/scripts/e2e-affected.mjs` (--roots,
  --self, --only-paths, --kind), the unskippable `gate` job and its
  required/optional guard manifest, the nineteen pinnable check names, the
  `ci-lane-gates.test.js` backstop, and the three GitHub behaviours that make
  naive CI silently green — a non-matching `paths:` publishing no check at all,
  a `skipped` job satisfying a required check, and check-run names carrying no
  workflow prefix. Triggers on: workflow, lane, gate, paths filter, required
  status check, ruleset, branch protection, check run, `changes` job, e2e-affected,
  E2E gate, CI gate, nfe-live, freight-live, NFE_CI_LIVE_ENABLED,
  FREIGHT_CI_LIVE_ENABLED, timeout-minutes, workflow_call, concurrency.
---

# CI lanes and the gate pattern

Every PR-triggered lane in this repo follows one shape. Learn it once here; the
root `CLAUDE.md` carries only the rules you must not break.

```
pull_request  →  changes (≈20s, derives scope)  →  suite job(s)  →  gate (always())
                        │                                              │
                 e2e-affected.mjs                          THE pinnable check
```

## Three GitHub behaviours that make naive CI silently green

Everything here exists because of these. None is obvious, all three bite.

1. **A non-matching top-level `paths:` publishes NO check run.** Not a failure,
   not a skip — *nothing*. The row simply is not on the PR page. So a correct
   skip and a totally broken lane look identical, and a required check pinned to
   that lane would sit at "Expected" forever.
2. **A job skipped by `if:` publishes `skipped`, and GitHub's required-status-check
   evaluation counts `skipped` as SATISFYING the requirement.** A required check
   that can be skipped is a permanent free pass. **Never pin a skippable job.**
3. **A check-run name carries no workflow-name prefix.** A job with no `name:`
   publishes as its bare job id; a reusable-workflow job publishes as
   `<caller job id> / <called job id>`. Names must therefore be unique
   repo-wide — three lanes once published an identical
   `Lint / typecheck / unit / build (offline)`.

## The nineteen pinnable checks

| lane | gate | roots |
| --- | --- | --- |
| e2e-cadastros | `E2E gate (cadastros)` | `web`, `functions` |
| e2e-vendas | `E2E gate (vendas)` | `web`, `functions` |
| e2e-emulator | `E2E gate (emulator)` | `web`, `functions`, `whatsapp-app`, `migrations` |
| ci-nfe | `CI gate (nfe)` | `nfe-app`, `integrations-nfe` |
| ci-freight | `CI gate (freight)` | `melhor-envio-app`, `integrations-freight-br` |
| ci-mercado-livre | `CI gate (mercado-livre)` | `mercado-livre-app` |
| ci-storage | `CI gate (storage)` | `storage`, `functions` |
| ci-rules | `CI gate (rules)` | `rules-gen` |
| ci-shopee | `CI gate (shopee)` | `shopee-app` |
| ci-loja-integrada | `CI gate (loja-integrada)` | `loja-integrada-app` |
| ci-amazon | `CI gate (amazon)` | `amazon-app` |
| ci.yml | `CI typecheck` | — (full graph) |
| ci.yml | `CI lint` | — (full graph) |
| ci.yml | `CI format check` | — (whole repo) |
| ci.yml | `CI test` | — (full graph minus the eight lane-owned workspaces, minus `web`, minus the three channel apps) |
| ci.yml | `CI test channels` | — (`@delfrance/{shopee,loja-integrada,amazon}-app`, their unit `test` scripts) |
| ci.yml | `CI test web 1of2` | — (`@delfrance/web`, `vitest --shard=1/2`) |
| ci.yml | `CI test web 2of2` | — (`@delfrance/web`, `vitest --shard=2/2`) |
| ci.yml | `CI build` | — (full graph) |

`ci.yml` needs no gate: it has no `paths:` and **none of its eight jobs carries an
`if:`**, so each is already unskippable and directly pinnable. That property is
the whole reason it can stay gateless — adding an `if:` to any of the eight would
make it skippable, and behaviour 2 above turns a skippable pinned check into a
permanent free pass.

⚠️ **The two `CI test web` rows are a PARTITION, not two independent jobs.**
`vitest --shard=i/N` splits by FILE, so 1of2 ∪ 2of2 is the whole 222-file suite
(111 each, measured) and `CI test` excludes `@delfrance/web` to avoid a third run.
A missing or duplicated numerator means files run in NO job — green, having never
executed. Nothing at runtime can see that, so `ci-lane-gates.test.js` asserts the
numerators are exactly 1..N for one N, that web is excluded from `CI test`, and
that at least two `--shard=` commands exist at all.

⚠️ **`CI test` and `CI test channels` are a PARTITION too, by workspace.**
`CI test channels` (job `test-channels`) runs the unit `test` script of the three
channel apps and `CI test` excludes exactly those three. It has no `if:`, so the
suites run on every PR and every push to `main`, as they did inside `CI test`;
the channel lanes still run only `test:tasks` and still own no exclusion. A name
dropped from the job while `CI test` still excludes it runs NOWHERE, and an
exclusion dropped while the job still names it runs twice — green either way.
Assertion 5f reads `CI test`'s exclusions, the job's names (and its `--dry=json`
guard's), the shard package and every lane's `turbo run test --filter`, and
fails unless each workspace with a `test` script has exactly one owner
(`@delfrance/rules-gen` is the one declared duplicate, `TEST_RUN_TWICE`).
See "`CI test channels`" below for why the job exists.

⚠️ **Sixteen of the nineteen are REQUIRED.** `protect-main` (id `16348427`) has
carried a `required_status_checks` rule since #1052 (closed 2026-08-24):
`strict_required_status_checks_policy: false`, every context on
`integration_id: 15368`, `bypass_actors: []`. `CI gate (shopee)` joined it on
2026-10-19. Three are pinnable but not required (ruleset read on 2026-12-31):
`CI gate (loja-integrada)`, `CI gate (amazon)` and `CI test channels` — the last
is new, and the owner adds it once it has published on `main`. Until then a red
`CI test channels` shows on the PR and does not block the merge. So
**renaming a required check needs the RULESET changed BEFORE the renaming PR
merges, never after**: that PR's own run publishes only the new name, the
ruleset waits for the old one, and with no bypass the PR can never merge. The
repository owner swaps (or drops) the context just before the merge — every
other open PR is blocked from that moment — then each of them needs a NEW event
(a push, or **Update branch**): a plain re-run reuses the original event's
merge SHA, whose workflow still publishes the old name. Read the live list
rather than this paragraph:
`gh api repos/Hinten/next_erp/rulesets/16348427 --jq '.rules[].parameters.required_status_checks[]?.context'`.

Names are **pure ASCII** on purpose — they get pasted into a JSON payload from
PowerShell on Windows, and a mangled em dash yields a required check that never
matches and an unmergeable `main`. No `:` (YAML quoting), no `/` (reads like
reusable-workflow nesting).

## Scope: `.github/scripts/e2e-affected.mjs`

The old `paths:` lists rotted because they were a human's guess at a dependency
closure that nothing re-checked. Both were wrong: the e2e list omitted
`packages/integrations/{nfe,freight-br}` and `packages/storage` (all imported by
`apps/web`), and no domain list contained `packages/data`, though all six
lane-owned workspaces depend on it.

So scope is **derived**, every run, by walking the `workspace:*` graph.

| flag | meaning |
| --- | --- |
| `--roots <pkg>…` | the lane's entry packages; the transitive closure is what makes it run |
| `--self <workflow>…` | this lane's own workflow files (plus the reusable engine) |
| `--only-paths <prefix>…` | literal-prefix mode; **`nfe-live` only** — see below |
| `--kind CI\|E2E` | labels the job-summary heading |
| `--files <path>` | the changed-file list, from `gh api …/pulls/{n}/files` |

**Direction of failure: every uncertainty runs the suite.** An unattributable
path (root config, `firestore.rules`), an API error, a truncated file list, a
non-`pull_request` event — all run it. Only two things skip: a path attributed to
a workspace outside the closure, and a short inert list (`*.md`, `.claude/`,
`.changeset/`, `.vscode/`, `LICENSE`, …).

⚠️ **Two inert entries are code, not documentation**, and each holds only while
no lane executes what it skips: `.codex/`, and every `*.test.js` under
`packages/config-eslint/rules/` (the backstops — collected by that workspace's
own vitest config, which only `ci.yml`'s always-on `CI test` runs). The rule
SOURCES and the helpers in `rules/lib/` stay attributable: every workspace lints
with the former and index tests across the repo import the latter. ⚠️ That is
the conservative direction, not a lane input. No lane runs ESLint (the domain
lanes dropped their lint steps; `ci.yml`'s `CI lint` is the only one), and the
seven tests that import `rules/lib/required-index.js` are unit suites `ci.yml`
runs, so a rule-source edit runs eleven lanes it cannot affect. Nothing pins
either fact, which is why the pattern stops at the test files. Inert is
decided per path and can only fail to trigger, so a workflow or a rule source
edited together with a backstop still runs its lane. `e2e-affected.test.js` pins
the pattern, the near-misses and the premise: no workflow names either
workspace, and every `--filter` in `ci.yml` is one whole package name (`CI test`
runs these suites only by not filtering them out, so a filter that dropped them
would leave a backstop-only PR running them nowhere).

⚠️ **The walk sees `workspace:*` specs and nothing else**, so a relative import
into another workspace is an edge it cannot see: the importer's lanes skip when
the imported file changes. Seven app manifests imported `tools/deploy-env` that
way, and a change to it skipped nine of the eleven lanes — six of those nine
build a functions bundle with it.
`cross-workspace-relative-imports.test.js` fails on an undeclared one; the fix is
a `devDependencies` line (never `dependencies` — `apps/functions`' block ships in
a deploy artifact), or a reasoned row in that test's allow-list when declaring
the edge would drag an app into another lane's closure. The same test fails when
a workspace file imports an inert path. ⚠️ It reads import syntax only: a path
handed to `readFileSync`, `new URL(…, import.meta.url)` or `vi.mock` is an edge
neither it nor the walk can see.

⚠️ **`--self` exists because `.github/**` as "unattributable therefore run" was
far too broad** — any workflow edit ran every lane (17 of 30 PRs in a sample).
A lane's own workflow still triggers it; another lane's does not. **An empty
`--self` falls back to running**, so forgetting the flag can only cost an extra
run, never a silent skip.

### ⚠️ The caller and this script are permanently version-skewed

Same root cause as the assertion-1 note at the bottom of this file, different
victim. GitHub runs a `pull_request`'s workflow **YAML from the merge ref**, while
every lane checks out `github.event.pull_request.head.sha`. So the YAML is always
**at least as new** as the script it invokes and never older. Two consequences:

1. On a branch predating the script, `node` exits 1 with `Cannot find module`
   **before** the script's own `catch` can emit anything. That kills `changes`, and
   the gate turns it into a red required check nothing but a rebase clears. It
   happened on runs `31719660542` and `31704153529`.
2. A flag added to the YAML reaches an **older** copy of the script. `parseArgs`
   therefore throws on an unrecognised `--flag` instead of absorbing it as a value
   for whichever flag preceded it.

So **every invocation is wrapped, and the wrapper is not optional**:

```bash
if ! node .github/scripts/e2e-affected.mjs --roots … --files "…"
then
  { echo "run_e2e=true"; echo "reason=…(fail safe)…"; } >> "$GITHUB_OUTPUT"
fi
```

⚠️ **The fallback direction is the MODE's, not the lane's** — `--roots` emits
`true`, `--only-paths` emits `false`. Copying an e2e lane's fallback into
`ci-nfe.yml`'s live step would spend SEFAZ quota on a bug. Assertion 13 in
`ci-lane-gates.test.js` rejects a bare invocation and checks the direction against
the mode; the script's `catch` applies the same rule.

### `--only-paths`: one job, inverted economics

`nfe-live` emits test documents at SEFAZ **homologação**, which rate-limits
(`cStat=656` — the `Detect Consumo Indevido Shield` job exists for it). There,
running unnecessarily is the expensive mistake and skipping is cheap, because
the offline NF-e suite already ran and the gate states out loud that live did not.

⚠️ **This is a real emission path, not a hypothetical one: `NFE_CI_LIVE_ENABLED`
is `true` on this repo.** Which is why every fail-safe on this branch of the code
inverts — `decided()` in `ci-nfe.yml` takes the lane verdict and the live verdict
as two separate arguments, the `decide-live` step's `if !` fallback emits
`run_e2e=false`, and the script's `catch` keys off `--only-paths`. A crash must
never be the thing that decides to call SEFAZ.

**Produção is unreachable from CI, and now enforced rather than merely
conventional.** `assertSafeTpAmbForTransport` guards both SOAP POST sites and
honours `NFE_ALLOW_PRODUCAO=true` and nothing else. The older `assertSafeTpAmb`
still lets `NODE_ENV='test'` through — fine at the generator boundary, where XML is
built but no socket opens, and **exactly wrong at transport**, because `nfe-live` is
itself Vitest, so that passthrough disabled the guard for the whole live suite.
`NFE_ALLOW_PRODUCAO` and `NFE_AMBIENTE` are set in no workflow and are not repo
variables. `assertSafeEndpointForTransport` sits beside it at both sites and judges
the URL, not the label — a produção-only SEFAZ host needs the same opt-in, and a
`tpAmb='2'` call aimed at one is always refused. Both NF-e `vitest.config.ts` files
pin `NFE_AMBIENTE=homologacao` / `NFE_ALLOW_PRODUCAO=''` after their env spreads,
so a local `.env.local` cannot aim a Vitest run at produção either.

Use it for nothing else. Measured over 30 merged PRs: the dependency closure of
`@delfrance/integrations-nfe` fires on 14 (it depends on `schemas` and `core`),
versus 3 for the literal list — the closure is useless as a narrowing device here.

⚠️ The list must stay a superset of the NF-e-relevant entries the old filter
carried. `packages/schemas/src/pedido/**` is load-bearing: the XML builder reads
those schemas, and this lane has **already once** silently stopped running on
exactly them. See #1036 for the open question of whether this scope is right at
all, given that some NF-e defects only surface against the real SEFAZ server.

## The gate

`if: always()` and **nothing else**. Any other condition and it goes green in
exactly the cases it exists to report on (behaviour 2 above).

Every gate carries a manifest, one row per certified job — a one-job lane
included (assertion 9 refuses a gate without one; `e2e-cadastros` was the last
on the older single-job shape, until it was sharded):

```
<result env var>|required|<published check-run name>
<result env var>|optional:<guard>[+<guard>]|<published check-run name>
```

The gate **re-derives** each guard predicate from recorded inputs rather than
trusting the declared class. A skip no guard explains goes RED — so adding an
`if:` the gate does not know about fails loudly instead of quietly widening what
"green" covers.

| guard | skip forgiven when |
| --- | --- |
| `live_enabled` | the threaded repo variable is not `true` |
| `live_scope` | `--only-paths` found nothing relevant |
| `not_fork` | the PR is from a fork (cannot read secrets) |

**Anti-vacuity lock:** the gate does not trust `needs.<job>.result` — that reports
what the runner thinks, not that a job of that name ever existed. It queries
`repos/{repo}/actions/runs/{run_id}/jobs` and requires every certified job to be
present with conclusion `success`.

⚠️ **That endpoint is eventually consistent with the run's own dependency graph,
so the lock RE-READS it.** Actions releases the gate the moment every `needs:` job
has concluded, and for a few seconds afterwards the jobs list can still serve the
pre-conclusion snapshot. On run `34232714671` both `vendas-1 / e2e` and
`vendas-2 / e2e` concluded `success` and `E2E gate (vendas)` went red in **4
seconds** because `vendas-1 / e2e` read back `pending`; `gh run rerun --failed`
cleared it with no code change. So an **unsettled** read is retried — `pending`
(listed, not concluded), `missing` (not listed yet), or `unreachable` (the
endpoint did not answer) — `POLL_ATTEMPTS=6` times, `POLL_SLEEP=10` seconds apart,
**re-fetching on every pass**. A snapshot taken once outside the loop would replay
the same stale answer, which is a retry that cannot change its own verdict.

⚠️ **Nothing is forgiven, only re-read, and that line is the guard.** A real
conclusion is terminal in this API and is never polled away: `failure`,
`cancelled`, `skipped`, `timed_out` go red on the **first** pass with zero sleeps.
A job still unsettled after the last attempt goes red with the verdict it always
had. Retrying a real conclusion costs 50 silent seconds; retrying `success`, or
raising the bound until the job times out, converts the lock into a
wait-for-green loop — the exact vacuous certification it exists to prevent.
Assertion 17 in `ci-lane-gates.test.js` pins the fetch-inside-the-loop, the sleep,
the attempt cap, a 120 s ceiling, the retryable vocabulary, the surviving refusal
and byte-identity within each variant.

Verdict table:

| condition | gate |
| --- | --- |
| scope job did not conclude, or produced no verdict | **red** |
| scope said skip and every job is `skipped` | green, summary lists the attribution |
| any job `failure` or `cancelled` | **red** (a killed suite proved nothing) |
| a **required** job `skipped` while in scope | **red** — someone added an `if:` |
| an **optional** job `skipped`, guard holds | green + `::warning::` naming the job and reason |

The gate writes to `$GITHUB_STEP_SUMMARY` and emits `::notice`/`::error`. It must
**not** comment on the PR — the `report-*` jobs own that, and doubling up spams.

### ⚠️ `nfe-live` goes RED on a SEFAZ outage, and `CI gate (nfe)` excuses it — by design

Since SEFAZ-SP's 2026-12-13 outage blocked every NF-e PR, `nfe-live`'s first step
is a **status probe** (`id: sefaz-probe`) with three verdicts, classified in
`packages/integrations/nfe/test/helpers/sefaz-status-probe.ts`:

| probe | job | `CI gate (nfe)` |
| --- | --- | --- |
| `available` (cStat 107) | live suites run; any later failure fails as always | certified as before |
| `unavailable` (108/109, timeout, refused/reset/unroutable, DNS, HTTP 502–504) | later live steps skipped; the **last step** (`SEFAZ-SP unavailable — live NOT verified (fails by design)`) fails the job **on purpose** | **green + `::warning::`**, heading "passed with a WARNING — live NOT verified" |
| `failed` (TLS/cert, 4xx, SOAP Fault, other cStat, non-transport throw) | fails | **red** |

Until #2415 the outage run ended `NFe live` **green**, which read as a false
positive in the PR's check list. Now the live job is honestly red, one sticky PR
comment (`report-sefaz-status`, marker `<!-- ci-nfe:sefaz-status -->`) says SEFAZ
is down and is edited to "✅ back" once a later run passes, and the pinned gate
excuses **that one failure only**: it needs `needs.nfe-live.outputs.sefaz ==
'unavailable'` **and** the jobs API showing the marker step (named byte for byte in
the gate's `LIVE_SEFAZ_STEP`) as the job's **sole** failed step. Anything else
stays red, including a `success` that carries `unavailable` and any successful
live job with no verdict. `workflow_dispatch` fails on `unavailable` (a human asked
for a live answer). `report-failure`/`report-consumo-indevido` stand down for the
outage case. On `main`, `main-red-alert` reads the red `NFe live` as third-party
(`THIRD_PARTY_JOBS`), so no `main-red` issue opens. Every live step after the probe
carries exactly `if: ${{ success() && steps.sefaz-probe.outputs.sefaz == 'available' }}`.
`ci-nfe-sefaz-probe.test.js` pins the wiring and **executes** the gate body under
bash with synthetic job results and failed-step lists; touch either and run it.

⚠️ The detection lives in the PR **head**'s status suite, so a branch older than the
probe gets the YAML but not the verdict: its old suite still fails on a timeout.
Such a branch needs `main` merged in to benefit. The workflow degrades a missing
verdict file toward **running** the live suites, never toward skipping them.

## Traps

⚠️ **A job-level `if:` REPLACES the implicit `success()`.** Adding
`if: needs.changes.outputs.run_e2e == 'true'` to a *downstream* job makes it run
even after its upstream FAILED. Downstream jobs inherit the skip transitively
through `needs:` — that is both sufficient and safer. The backstop encodes this.

⚠️ **That is a rule for a job that really is downstream — do not make a job
downstream to get the skip.** `ci-storage`'s emulator job used to
`needs: [changes, storage-build-test]` with no `if:`, although it consumed
nothing the offline job produced (it installs and builds on its own runner). On
run `52774792154` the edge cost it 87 s of offline work plus a second 78 s runner
queue in front of a 188 s suite. It is now a SIBLING, the shape
`ci-mercado-livre.yml`'s three jobs use: `needs: [changes]` plus its own
`if: ${{ needs.changes.outputs.run_e2e == 'true' }}`. The `if:` is what replaces
the inherited skip, so it is not optional (assertion 10 fails a suite job that
neither reads `run_e2e` nor needs a sibling that does), and the gate needs no
change: it reds on any `changes` result but `success` before it reads a suite
job, and judges each `required` row on its own. The price is fail-fast — a red
unit suite no longer stops the emulator run from starting. The same job now sets
`REQUIRE_EMULATOR: '1'` in its own env (assertion 18b): with neither it nor `CI`
set and no emulator host, 24 of the suite's 29 files skip themselves.

⚠️ **Never locate a job by substring.** `ci-nfe` once used
`select(.name | test("Live SEFAZ"))`; renaming the job would have made the grep
match nothing, take its `exit 0` branch, and the 🛡️ Consumo Indevido comment
would have silently stopped appearing. Use `select(.name == env.LIVE_JOB_NAME)`.

⚠️ **`vars.*` is live repo state; `github.*` is a frozen event snapshot.** Read a
variable **once**, in `changes`, and thread it as an output — otherwise the suite
job's `if:` and the gate's explanation can disagree minutes apart.

⚠️ **`on:` is a YAML 1.1 boolean.** js-yaml@3 parses a workflow's `on:` block
under the key `true`, so a parser-based test reading `doc.on` sees `undefined` for
every file and passes vacuously. The backstop line-scans instead.

⚠️ **`.prettierignore` contains `.github/`** — workflow YAML is not
Prettier-formatted and its indentation is not machine-guaranteed.

## Triggers

- `pull_request: branches: [master, main, production, 'claude/**', 'codex/**', 'feat/**', 'fix/**']`
  on every lane. `branches:` matches the PR's **base**, so a stacked PR must sit
  on one of those prefixes. `production` is the release base — omit it and the PR
  that actually ships reports no check, which for a required check means
  permanently unmergeable.
- **Never** a `paths:` on `pull_request:`.
- The domain lanes **keep** `paths:` on `push:`. Nothing on the push path is a
  required check, and `changes` short-circuits the offline lane to run=true on
  non-PR events. Removing it would run domain suites on unrelated pushes for no
  gating benefit. Their push branches are `[master, main, 'codex/**']`.
- `ci-nfe.yml` deliberately does **not** force `nfe-live` on a `codex/**` push.
  That event has no PR file list to feed `--only-paths`, so forcing it would emit
  at rate-limited SEFAZ homologação for every matching agent commit, including
  lockfile and workflow-only changes the PR path correctly excludes. Only
  `workflow_dispatch` and pushes to main/master force live; the Codex push runs
  offline, and its PR applies the narrow live scope.
- The three E2E lanes have an unfiltered `push:` only for `codex/**`. This is
  intentionally expensive: every published Codex branch runs the full suites
  before a PR exists. Only the `vendas-staging` job of `e2e-vendas.yml`
  (`*.staging.e2e.spec.ts`) uses the billed staging project; the rest are emulators.
- Every lane groups concurrency by workflow + event + source repository + source
  branch, using the PR head repository/ref on `pull_request` and the current
  repository/`ref_name` otherwise. Including the event is load-bearing: push and
  PR checks share the same SHA, and a cancelled required check leaves the PR
  blocked even when the other event's check passes. The two event batches therefore
  run independently while newer runs still cancel older runs of the same event and
  branch; the repository component keeps equally named fork branches distinct.
- `timeout-minutes` on every job. 14 jobs once had none, leaving GitHub's 6-hour
  default as the only bound on a hung SEFAZ call. Derive values from observed
  maxima, not guesses: a too-tight timeout turns "slow" into a red required check.

## After the merge: who watches `main`

Everything above is about a PR. `main` is a separate question, and the answer is
**not** "nothing" — it is `ci.yml`'s `push: branches: [master, main]` (full graph,
unfiltered) plus the seven domain lanes' path-filtered `push:` nets. They work: on
2026-08-20 `ci.yml` caught the #1109/#1114 merge-skew break four minutes after the
merge — run `32373838109`, `Lint`, 13:21 UTC.

⚠️ **The defect was never detection. It was that the red had no audience.** Every
`report-failure` job in this repo is gated on
`github.event_name == 'pull_request'`, so on the one event that mattered it
reported `skipped`. The break was rediscovered 51 minutes later by #1158, a PR
that had touched nothing related — and #1158's author had no way to know the
failing check was not theirs.

`main-red-alert.yml` is that audience. `workflow_run` on the eight trunk-verifying
workflows → one standing issue per workflow, labelled `main-red`, commented on for
each new failure and closed on the next green run of the same workflow. Three
things about it are load-bearing:

- ⚠️ **`workflow_run` matches by workflow `name:`**, silently and with no error
  when a name matches nothing. Renaming a lane un-alerts it. Assertion 14 in
  `ci-lane-gates.test.js` derives the real set (every workflow with
  `push: branches:` containing `main`, minus the self-referential Copilot review
  bootstrap) and pins the list against it.
- ⚠️ **`cancelled` is never an alert.** Every lane runs `cancel-in-progress: true`,
  so merges landing minutes apart cancel each other's runs constantly — 10 of the
  last 25 `ci.yml` runs on `main`. It costs nothing to ignore them: a cancelled run
  exists only because a newer one superseded it, and the chain always terminates in
  a run that concludes.
- ⚠️ **`workflow_run` cannot fire from a PR branch** — the trigger exists only once
  the file is on the default branch. So no PR can ever exercise this end to end.
  The decision logic therefore lives in `.github/scripts/main-red-alert.mjs` with
  unit tests in `packages/config-eslint/rules/main-red-alert.test.js` (the only
  pre-merge proof), and the workflow carries a `workflow_dispatch` with a `run_id`
  input so it can be rehearsed against a real past run afterwards.

What it does **not** cover: `ci.yml` excludes eight workspaces from `turbo run test`
and the seven domain lanes' `push:` triggers are path-filtered, so a merge-skew break
inside a lane-owned suite still runs nowhere on `main`. Same mechanism as #1167, one
surface further in.

## Workflows a comment can start (not lanes)

`claude.yml` (`@claude`) and `claude-code-review.yml` (`!reviewbot`) trigger on
`issue_comment` and its siblings. Those events fire for **anyone** who can write
a comment or open an issue. `issue_comment` and `issues` run the workflow from
the default branch with the repository's own token and secrets;
`pull_request_review` and `pull_request_review_comment` run the pull request's
copy, without secrets when it comes from a fork. Both files are `UNGATED` — they
gate no pull request — so `ci-lane-gates.test.js` looks no further, and
`comment-triggered-lanes.test.js` is what holds them:

- ⚠️ **Every job sits behind an author gate**:
  `contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), <association>)` as a
  top-level `&&` operand of its `if:`, or a `needs:` chain to a job that has one.
  The association is that of the author of the triggering text, read in the order
  comment → review → issue: an `issue_comment` payload also carries the author of
  the thread, and reading that one first lets anyone through on a thread a
  maintainer opened. ⚠️ A downstream job inherits the gate only while a SKIPPED
  upstream skips it too: `always()`, `!cancelled()` and `!failure()` all start a
  job after a skip, which is what a refused author looks like.
- ⚠️ **A pull request is checked out only at the commit the gate resolved**, on a
  branch of this repository (`same_repo` + `head_sha`), with
  `persist-credentials: false`. Never `refs/pull/N/head` or `gh pr checkout`: the
  ref is resolved again at checkout time and may belong to a fork.
- ⚠️ **They restore caches and never save one** (`actions/cache/restore`). GitHub
  refuses a save from these runs into the default branch's cache scope — a save
  step only logs a warning — unless `cache-mode: write` is set, so no workflow
  may set it. That refusal is also why a cache only such a job writes is dead:
  the two `.turbo` steps these lanes carried never saved once.
- A workflow may name only events that test knows. A new anyone-can-fire trigger
  (`pull_request_target`, `discussion_comment`, …) fails until it gets a rule.

## The production functions deploy (not a lane)

`deploy-functions-production.yml` deploys the Cloud Functions codebases on a push
to `production` (and on `workflow_dispatch` there). It is in `UNGATED`: it never
runs on a PR and gates nothing. The operator guide is
`tools/deploy-env/CI-DEPLOY.md`; three things about it are load-bearing:

- ⚠️ **`concurrency: { group: deploy-functions-production, cancel-in-progress: false }`**
  is the whole queue design: one run going, at most one waiting, a newer push
  REPLACES the waiting one. `true` would kill a deploy midway; a per-ref or
  per-event group would let two deploys run at once.
- ⚠️ **It never passes `--force`.** Non-interactive firebase-tools then ABORTS
  instead of deleting functions, which is what stops a wrong-region build from
  deleting production. It also means `--only functions` (not
  `functions:<codebase>`) with the isolated config, because the codebase form
  disables firebase-tools' unchanged-function skip.
- ⚠️ **It reports itself.** Its `report` job (`if: always()`, no environment)
  opens the `functions-deploy-red` issues; `main-red-alert.yml` does not watch it,
  because it has no `push:` on `main`.

Like `main-red-alert`, no PR can exercise it, so its decisions live in
`.github/scripts/functions-deploy-{plan,run,alert}.mjs` and
`deploy-functions-production.test.js` is the only proof before merge, including
a line scan of the workflow's permissions, triggers, pins and order of steps.

`deploy-rules-production.yml` is its sibling for `firestore.rules`,
`firestore.indexes.json` and `storage.rules` (also `UNGATED`, same environment and
deployer, its own concurrency group and `rules-deploy-red` issues). It regenerates
`firestore.rules` before deploying and deploys the regenerated file even when it
differs from the commit. Its preflight refuses a missing or non-Enterprise
`default` database (a real deploy would CREATE one) and a text-search index that
matches no live one under firebase-tools' own `indexMatchesSpec` (it would create
it without its language). A manual subset run never closes its issue. Without `--force` it never
deletes a live index or TTL policy. Its proof is `deploy-rules-production.test.js`.

## Adding a lane

1. Copy the `changes` + `gate` pair from `ci-shopee.yml` (the simplest — one
   required job, no guards) or `ci-storage.yml` (two required jobs, no guards).
   `ci-mercado-livre.yml` is no longer the simple case: three required jobs plus
   an `optional:not_fork` staging job. The `run:` body of every gate is
   **byte-identical**; only the `env:` block and the `JOBS:` manifest differ.
   Copy it from a real file rather than retyping 200-odd lines of shell, then
   `diff` the two bodies to prove you did.
   Assertion 17 already enforces that for the re-read loop specifically.
2. Give it `--roots`, `--self`, and a unique ASCII gate name.
3. Add it to `LANES` in `packages/config-eslint/rules/ci-lane-gates.test.js`.
   Every workflow must be in `LANES` **or** `UNGATED` with a written reason — the
   partition is what makes a gateless new lane fail loudly.
4. If it carries a `push:` trigger on `main` (every domain lane does), add its
   `name:` **verbatim, em dash included** to `main-red-alert.yml`'s `workflows:`
   list. Assertion 14 fails until you do; skipping it would leave that lane's red
   `main` reported to nobody.
5. Once it has published on one run, ask the repository owner to pin the gate
   on the ruleset (below). Changing a ruleset is the owner's step, never an
   agent's.

## Pinning on the `protect-main` ruleset (id 16348427)

**The ruleset change is the repository owner's step.** An agent reads the
ruleset and the check names (the two `gh api` reads in this file), prepares the
new `required_status_checks` rule and hands it over with the notes below. It
never sends the write: the VCS guard hook refuses a `gh api` call with a method
other than GET, on purpose.

Order matters. Merge first, let the gates publish, **then** pin. That is the
order for a NEW gate; RENAMING a required one is the reverse — the ruleset
changes first (see "The nineteen pinnable checks" above).

Read the names back from the merged PR's **head SHA**, not from `main` — the e2e
lanes have no `push:` trigger and the domain lanes' `push:` keeps a narrow
`paths:`, so a merge commit may carry only some of the eleven.

```bash
gh api "repos/Hinten/next_erp/commits/<head-sha>/check-runs?per_page=100" \
  --jq '.check_runs[] | [.name, (.app.id|tostring), .conclusion] | @tsv'
```

⚠️ **`PUT` replaces `rules` wholesale** — snapshot and `jq` the new rule onto the
existing array, or you silently drop `deletion` and `non_fast_forward`.

⚠️ **`integration_id: 15368` is load-bearing, not hygiene.** It is the GitHub
Actions app id. The field is nullable, and omitting it lets the context match
*any* provider — anyone with write access could `POST …/statuses/<sha>` and turn
the gate green with no workflow run.

⚠️ **`bypass_actors` is empty and `current_user_can_bypass` is `never`.** Rulesets
do not exempt admins implicitly. A red gate then blocks `main` for everyone, with
no break-glass. Consider adding a repository-admin bypass actor first, through
the web UI (the `RepositoryRole` id mapping is easy to get subtly wrong).

Recommend `strict_required_status_checks_policy: false` — `true` forces a
rebase-and-rerun storm at this repo's PR volume, and `stale-base-hint` already
mitigates the staleness it leaves.

## Known state

- **`freight-live` has never executed.** `FREIGHT_CI_LIVE_ENABLED` was never set,
  so `calculate.sandbox.test.ts` runs nowhere. The gate says so on every PR.
  Enabling it needs the secret `MELHOR_ENVIO_SANDBOX_TOKEN` and the variable
  `MELHOR_ENVIO_USER_AGENT`, neither of which exists.
- **All NF-e CI is homologação only.** Every invoked suite is `*.homologacao`
  (plus `numeracao.staging` — Firestore, not a SEFAZ ambiente); each hardcodes
  `tpAmb: '2'` and `getEndpoints('SP','homologacao')`;
  `operations.homologacao.test.ts` reads `tpAmb` back off SEFAZ's reply and
  asserts `'2'`; `NFE_AMBIENTE` (accepts `'producao'`, defaults `'homologacao'`)
  is set in no workflow and is neither a repo variable nor a secret; the offline
  job excludes the live suites so it never opens a socket.
- **The NF-e live suites have their own vitest config.** Both NF-e
  `vitest.config.ts` files exclude `*.homologacao.test.ts` / `*.staging.test.ts`;
  only `test:live` (`vitest.live.config.ts`) collects them, so a local
  `turbo run test` with credentials in `.env.local` no longer transmits at SEFAZ.
  ⚠️ Version skew again: a PR head older than that config has no `test:live`
  (pnpm exits 1 on a missing script), so every live command in `ci-nfe.yml` is
  an `if [ -f <workspace>/vitest.live.config.ts ]` pair — `test:live X`, else
  the head's own `test X` — and the offline step keeps its `-- --exclude` args
  for the same heads. `nfe-epec-scheduled.yml` runs from one ref and calls
  `test:live` directly. `ci-nfe-sefaz-probe.test.js` pins the pairs.
- **`ci.yml` excludes eight workspaces** from `turbo run test` —
  `@delfrance/{nfe-app,integrations-nfe,melhor-envio-app,integrations-freight-br,storage,functions,mercado-livre-app,integrations-mercado-livre}`
  — each owned by exactly one domain lane. If that lane skips, those tests run
  nowhere. That is why the domain lanes matter and why their scope must be derived.
  An exclusion is a **promise** that the owning lane runs them; never add a filter
  without an owner on the other side. (`CI test`'s own filter list is twelve
  names long: the other four — `@delfrance/web` and the three channel apps —
  are owned by ci.yml's always-on shard and `test-channels` jobs, so they leave
  that job without leaving the workflow.) Assertion 5f checks every owner.
- **A lane's `test` script is not always `test`.** `ci-mercado-livre` needs four
  jobs because `apps/mercado-livre` splits its suite across four vitest configs,
  disjoint by filename suffix: `vitest.config.ts` (`ML offline (unit)`, required)
  excludes `**/*.firestore.test.ts`, `**/*.tasks.test.ts` and `**/*.staging.test.ts`;
  `vitest.firestore.config.ts` (`ML backend on the Firestore emulator`, required),
  `vitest.tasks.config.ts` (`ML Cloud Tasks round trip`, required) and
  `vitest.staging.config.ts` (`ML staging Enterprise queries`, `optional:not_fork` —
  it reads the `FIREBASE_*_STAGING` secrets a fork PR cannot see) each include only
  their own suffix. A file matching none of those globs runs in NO job —
  `packages/config-eslint/rules/vitest-config-partition.test.js` reds one (or one
  two configs collect), in every workspace, since Shopee's step 22. When adding
  a lane, read the workspace's scripts — do not assume `turbo run test` covers it.

### The domain lanes do not lint, typecheck or run `next build`

`ci-nfe`, `ci-freight`, `ci-storage` and `ci-rules` used to open their offline
job with `turbo run lint` and `turbo run typecheck` filtered to their own
workspaces, and NF-e and freight ended it with the app's `next build`. Every one
was a filtered copy of a task `ci.yml`'s `CI lint`, `CI typecheck` and `CI build`
run over the full graph, with no `if:`, on the same commit and the same events
(`@delfrance/schemas` in three of the four lanes, on top of `ci.yml`). Sampled on one
green run each: NF-e 23 + 15 + 15 s, freight 12 + 10 + 16 s, rules 23 + 14 s,
storage 24 + 17 s. They are gone; the lanes keep their unit suites, the
`gen:nfe-types` and ruleset drift checks, and the functions bundle build.

- ⚠️ **`ci.yml` is now the only place those workspaces are linted and
  typechecked, and the two Next.js apps built.** A `--filter` on one of its
  three commands would be an exclusion with no owner; assertion 5b2 pins each as
  exactly `pnpm turbo run <task>`, in a step with no `if:` and no
  `continue-on-error` (either leaves the job green without the task).
- ⚠️ **The four job names still say `lint + typecheck`** (`NFe offline (lint +
  typecheck + unit + build)` and its siblings). They were kept so no published
  check-run name changed; each job carries a note saying what it really runs.
- A lint, type or build error no longer holds back the jobs that `needs:` an
  offline job — `nfe-live` included. A red unit suite or drift check still does.
- A manual `workflow_dispatch` of a lane starts no `ci.yml` run, so it lints,
  typechecks and builds nothing.

### Caches: restore everywhere, save where everyone can read it

`actions/cache` skips its save only on an EXACT key hit. A key ending in the
commit SHA never hits, so the step saves a new entry on every run — and Actions
scopes an entry to the branch that wrote it plus the default branch, so one
written by a pull request is readable by that pull request alone. `CI build`'s
Next.js cache was keyed that way: 746,520,204 bytes saved on run `53023781285`,
and of 14 consecutive green runs sampled on 2026-12-31, 13 found nothing to
restore while all 14 saved. The one that did restore built in 66 s against
143–222 s. `e2e-reusable.yml` had documented the same pathology on its own cache.

- `CI build` now uses `actions/cache/restore` on every run and
  `actions/cache/save` only on a push to the default branch, keyed on the
  lockfile hash with an OS-only restore key behind it. The save is a
  step-level `if:` — never a job-level one, the job must stay unskippable.
- The NF-e and freight Next.js cache steps went with their build steps.
- Assertion 20 fails any cache step whose key is new on every run — a commit
  SHA, or `github.run_id` / `run_number` / `run_attempt` — and any whose `key:`
  is not on one line. Three files are listed with exact counts:
  `copilot-code-review.yml`'s `.turbo` cache (not a lane; a ratchet row), and
  the SEFAZ chain caches in `ci-nfe.yml` and `nfe-epec-scheduled.yml`, which key
  on the run id ON PURPOSE: a last-known-good fallback every run must refresh,
  about 15 KB of public server chains. ⚠️ It reads the `key:` text, so a SHA
  reached another way (`github.event.after`, an env var) is not seen.
- ⚠️ **Not everything the CLI suggests caching is worth an entry.**
  firebase-tools prints "You can avoid downloading the Firestore Emulator
  repeatedly by caching" `~/.cache/firebase/emulators` on every run. Measured in
  the log of run `52774792154`: the Firestore emulator was starting 1.4 s after
  its 137 MB jar began downloading, the next one 2.0 s after the 53 MB Storage
  rules runtime. A cache step would move the same 190 MB through the cache
  service and hold it against the 10 GB quota. No lane caches the jars.
- A cache step cannot fail a job on a cache miss or a cache-service error:
  `restore` fails only on a key or path it rejects as malformed, `save` logs
  every error (actions/cache v5.1.0, `src/restoreImpl.ts`, `src/saveImpl.ts`).

### Moving tests into a lane is not a latency win — measured

Before assuming an exclusion speeds `ci.yml` up, note what was measured on
2026-08-13 when the ML tests moved:

| | |
| --- | --- |
| `ci.yml` Test step, wall | 166 s |
| `@delfrance/web` alone | **138 s** ← critical path |
| `@delfrance/mercado-livre-app` | 74.8 s |
| `@delfrance/integrations-mercado-livre` | 9.2 s |
| ML share of total CPU | 84 s / 487 s = 17 % |

turbo runs these in parallel and `web` is 83 % of the step's wall time, so
removing 17 % of the CPU saved ~0 s. The reason to move tests into a lane is
**ownership and failure attribution** — the failure lands on `CI gate (<lane>)`
instead of a catch-all. Anything that shortens `ci.yml`'s **test** work has to
shorten `@delfrance/web`.

### What DID shorten `ci.yml`: removing serialisation, not work — measured

That conclusion is about the Test step alone. The lane as a whole was slow for a
different reason: five independent steps ran **in sequence** on one runner.
Measured over four PR runs on 2026-08-24 (`32752392629` and three siblings):

| step | observed | turbo |
| --- | --- | --- |
| checkout → pnpm-store cache → `Install` | ~34 s | — |
| Typecheck | 111–118 s | 33 tasks, **0 cached** |
| Lint | 159–174 s | 35 tasks, **0 cached** |
| Format check | 29–33 s | root prettier, not a turbo task |
| Test | 265–292 s | 18 tasks — `@delfrance/web` alone ≈ 256 s / 223 files |
| Build | 136–151 s | 10 tasks, 0 cached |
| **job wall** | **13 m 26 s** | |

Splitting them into five sibling jobs takes the critical path to `test` alone,
≈ 5 m 30 s. Three facts made that free, and all three must be **re-checked**
before anyone assumes it still is:

1. **turbo's `^build` edge on `lint`/`typecheck`/`test` resolves to ZERO tasks.**
   `turbo.json` declares it, but no `packages/*`, `packages/integrations/*` or
   `tools/*` workspace defines a `build` script — the libraries export raw
   TypeScript and nothing depends on an app. Proof: the `Build` step reported
   `0 cached, 10 total` *after* typecheck, lint and test had run in the same job,
   so no build task ran earlier. Give one package a `build` script and every one
   of the five jobs starts paying for it separately.
2. **No cache locality to lose.** No turbo remote cache exists (`grep -rn "TURBO_"`
   → zero hits) and no gating lane persists `.turbo`, so every task already ran
   cold. ⚠️ Do **not** "fix" that by caching `.turbo`:
   `packages/config-eslint/turbo.json` sets `cache: false` and explains why — its
   tests `git grep` files belonging to no workspace, so turbo's input hashing
   misses them and a replayed green is a **false** green.
3. **Fan-out is free.** The repo is public, so `ubuntu-latest` is 4 vCPU / 16 GB
   on unmetered minutes.

The eight jobs share the pnpm-store cache key; on a lockfile change seven of them
log `Unable to reserve cache with key …, another job may be creating this cache`.
Not an error, and not new — the other lanes already share that namespace.

### Sharding `@delfrance/web`, and where the floor actually is — measured

The split left `CI test` at **314 s**, of which `@delfrance/web` alone was
**241.8 s** of the 275 s turbo wall: the other 17 packages all finish inside its
shadow. So web now runs as two `vitest --shard` jobs and `CI test` excludes it.

⚠️ **Two shards is not a tuning choice — it is the point where the wall stops
being `test`.** After the split the remaining jobs are:

| job | observed |
| --- | --- |
| `CI lint` | **205 s** ← the wall now |
| `CI build` | 185 s |
| `CI typecheck` | 169 s |
| `CI format check` | 60 s |

Each shard lands ≈ 170 s, already under lint, so a third shard buys **nothing**.
And web dominates lint too — `turbo run lint --filter @delfrance/web` is 96.8 s of
a 162.3 s full-graph lint — but splitting lint the same way only reaches ~3 m 05 s
before `CI build` takes over. That is ~20 s for another job and another pair of
pinnable names, so it was measured and **declined**. Anything better than ~3 m 25 s
has to make lint and build genuinely cheaper, not run them in more places.

⚠️ **Never express a shard as `turbo run test -- --shard=i/N`.** Turbo forwards
passthrough args to EVERY matched package, so that shards `@delfrance/schemas`,
`@delfrance/data` and ~20 others as well — each losing half its files with no
signal. Use `pnpm --fail-if-no-match --filter <pkg> exec vitest run --shard=i/N`,
which targets one workspace. The flag is not optional: without it pnpm exits 0
on a filter that matches no package (measured, in the pnpm tables below), and
assertion 19 fails the command.

### `CI test channels`: the three channel apps on a runner of their own

The floor above was measured before `apps/shopee`, `apps/loja-integrada` and
`apps/amazon` had unit suites. Counted on 2026-12-31 they hold 850 test files
(313 + 305 + 232; 32,828 tests), and inside `CI test` they ran beside 22 other
`test` tasks on one 4-vCPU runner. Like the e2e-emulator lane, that job is
CPU-bound: only another runner shortens it. So `ci.yml` gained an eighth job,
`test-channels`, and `CI test` excludes the three workspaces.

Measured the same day on a 4-vCPU machine running nothing else (0 cached):

| command | wall |
| --- | --- |
| `pnpm turbo run test --filter` ×3, the job's command | 5 m 19 s, 5 m 36 s, 5 m 38 s, 6 m 37 s (four runs) |
| the same suites one after another, `pnpm --fail-if-no-match --filter <app> run test` | 6 m 45 s, 7 m 11 s, 7 m 32 s (three runs) |

That is why the job is ONE `turbo run`. The spread between identical runs is
over a minute and the slowest `turbo run` is within seconds of the fastest
sequential one, so read these as an order of size. The runner figures for the
two jobs are not in this table: they are taken from real runs once the job has
published.

- ⚠️ **It stays in `ci.yml` on purpose.** Moving each suite into its channel
  lane (the Mercado Livre shape) adds no check name, but those lanes skip out of
  scope, do not run on an unrelated push to `main`, and two of their gates are
  not required. In `ci.yml` the suites keep running on every PR and every push.
- ⚠️ **One more name to pin.** `CI test channels` is published on every PR and
  is not required until the owner adds it to `protect-main`; `CI test` (required)
  no longer runs those 850 files. The pin is the owner's step, after the job has
  published on `main`.
- ⚠️ **The job carries the `--dry=json` guard, and here it is the missing
  SCRIPT it is for** (re-measured on turbo 2.11.14, next section): turbo fails on
  an unknown name by itself, but runs the remaining tasks and exits 0 when one
  package has no `test` script. Assertion 5f pins the guard's names and count to
  the run's.
- ⚠️ **An exclusion needs the workspace to exist on the PR head.**
  `turbo run test --filter '!@delfrance/nope'` exits 1 on turbo 2.11.14, so a
  `CI test` exclusion naming a workspace that a branch older than it lacks reds
  that branch until it merges `main`. The three apps have been on `main` since
  2026-10-15 and every open PR head has them (checked 2026-12-31). Exclude a
  workspace only once it is older than the oldest branch still open.

### Sharding an e2e lane: `e2e-cadastros` and `e2e-vendas` in two, `e2e-emulator` in four plus a carve-out — measured

All three lanes call `e2e-reusable.yml` once per shard (`shard: i/N`, `run_slot`,
`slug`, `emulator: true`), each job with its own Emulator Suite, build and
`next start`. Assertion 5d in `ci-lane-gates.test.js` covers any lane that
declares a `shard:`: the count `LANES` pins for it (`shards`), numerators
exactly 1..N, identical `projects:`, distinct `run_slot` and `slug`, and a gate
that requires every shard — the job in its `needs:`, one env var bound to
`needs.<id>.result`, and a `required` manifest row carrying that var and the
name `<id> / e2e`. It also pins the engine's side by exact line: `inputs.shard`
reaches Playwright as the one `--shard` argument and `inputs.run_slot` as
`E2E_RUN_SLOT`. `e2e-shard-gates.test.js` then RUNS each of the three gates
under bash with synthetic results: red when any ONE shard failed, was
cancelled, was skipped in scope, has no result or is missing from the run's job
list; green when all passed, or when the scope job said skip.

`e2e-emulator` was ONE job until 2026-12-29 and the slowest check on every PR.
Over 8 runs that day:

| | one job |
| --- | --- |
| suite job wall | 13.4–22.4 min |
| Playwright step (264 tests, 4 workers) | 10.7–18.8 min |
| everything else (container, install, two builds, WhatsApp vitest) | ~3 min |
| other lanes on the same PR | `CI test` 9.5 min, cadastros 9 min, vendas 7 min |

⚠️ **The runner was already saturated**: total test time (2248–3634 s) divided
by 4 workers equals the step's wall clock, so a worker bump buys nothing and
only more runners help. Four was SIMULATED at ~6–9 min; the first real run
(`52583602002`, one sample) took 10 min 44 s from first job start to gate end,
with the shard jobs at 4.3 / 4.2 / 6.3 / 9.9 min. That is level with the other
lanes, not under them, because shard 4 is the long pole (next paragraph). A
fifth was simulated at ~30 s more. The WhatsApp Firestore suite moved to its
own job (`WhatsApp Firestore suite (emulator)`, 1.3 min) at the same time.

⚠️ **`--shard` balances by test COUNT, not duration**, and the tail of the
alphabet is heavy here: `theme-readability.emulator` is 4 tests and 20–25 % of
all test time. On that first run it was 612 s of shard 4's 1367 s, and three
serial specs beside it retried (`produto-preco`, `produto-revert`,
`pedidos-pagamento-reconcile`). So the last shard is the slowest by design, and
it sets the lane's wall clock: shortening the lane further means moving that
spec out of the tail, not adding one more shard.

**So that spec has a job of its own: a `grep` carve-out.** `emulator-theme`
passes `grep: theme-readability.emulator.e2e.spec.ts` and the four shards pass
the IDENTICAL value as `grep_invert` (both are engine inputs, handed to
Playwright's flags of the same name; `--grep-invert` applies BEFORE `--shard`).
Measured on the next run (`52588372256`, one sample):

| job | tests | job wall |
| --- | --- | --- |
| `emulator-1..4 / e2e` | 73 / 72 / 61 / 54 | 3.4 / 4.3 / 4.0 / 4.3 min |
| `emulator-theme / e2e` | 4 | 4.1 min |
| `WhatsApp Firestore suite (emulator)` | 54 | 1.5 min |
| **lane, first job start to gate end** | **264** | **4 min 40 s** |

⚠️ **The same pattern on both sides is what makes it a partition**, whatever
the regex matches: every test either matches it or does not. Two patterns, or a
sibling job that excludes something no job runs, is a spec that runs NOWHERE
with every job green. Assertion 5e pins it: one pattern, exactly one `grep` job
(with no `shard:`), every other job of the same `projects:` carrying that
`grep_invert`, the pattern naming a spec that exists, and the engine wiring each
input to its own flag (crossed, the carve-out job runs everything BUT its spec).

⚠️ **The pattern matches the file PATH** (Playwright greps
"<project> <file> <describe…> <title>"), so renaming the spec means changing
the pattern in the same PR. Until an older branch merges that, its carve-out job
fails with "No tests found" — red, never a silent pass. ⚠️ `--list` exits 0 on
no match; only a real run fails, so do not use `--list` as the proof.

⚠️ The three specs that retried did so again in the carved shard 4, so the theme
spec was not what made them flaky. Their retries are still the lane's variance.

⚠️ **`--shard` splits the TOP-LEVEL projects only, and `e2e-cadastros` is
shaped by that.** The lane selects `smoke crud-cadastros
crud-cadastros-recalculo`, and `crud-cadastros` is a `dependencies` target of
the recalculo project (`playwright.config.ts`, #544). Playwright sets a
dependency project aside before it computes the shard and puts it back WHOLE
in each shard that still holds a test of the project depending on it (read in
`createRootSuite`, 1.65.2). The recalculo spec is one `describe.serial` group
and the last project of the selection, so that is the last shard alone. Listed
with `playwright test --list` on 2026-12-31 — 255 tests unsharded, the union of
the two shards equal to it and their intersection empty:

| job | tests |
| --- | --- |
| `cadastros-1 / e2e` | 93 — `smoke` only, all 80 of `all-pages.smoke` among them |
| `cadastros-2 / e2e` | 162 — `smoke` 89, `crud-cadastros` 70, `crud-cadastros-recalculo` 3 |

- The count balance is over `smoke` plus the recalculo spec (185 tests), not
  over the lane. Every CRUD spec runs in `cadastros-2`, one added later
  included; `cadastros-1` grows with the route list of `all-pages.smoke`.
- The quiescence the recalculo spec needs holds as it did in one job: in
  `cadastros-2` every `crud-cadastros` test still finishes first.
- ⚠️ Do not give the recalculo spec a job of its own: selecting its project
  drags all of `crud-cadastros` into that job too (`--no-deps` is not an engine
  input). And keep the three projects in BOTH shards — 5d fails two shards with
  different `projects:`.
- No job time is recorded here: the lane ran as one job until this split, and
  the per-job figures come from real runs once both jobs have published.

⚠️ **Never split an e2e lane by adding a Playwright project.** The workflow YAML
comes from the merge ref and `playwright.config.ts` from the PR head, so a
`--project=` name newer than a branch fails with "Project(s) not found" on every
older PR until `main` is merged in. `--project=<existing>` with `--shard=i/N`
and `--grep` are CLI flags any head understands. Same skew as the scope script above.

⚠️ **A caller that only delegates builds nothing itself**, so it is not a row in
`functions-region-supplied.test.js`'s `KNOWN_BUILDERS` and has no `container:`
for the image-pin assertion; the engine carries both.

### ⚠️ `turbo run <task>` has TWO ways to exit 0 having run nothing — and so does `pnpm`

Both verified in this repo:

| | command | output | exit |
| --- | --- | --- | --- |
| bad package **name** | `turbo run test --filter '@delfrance/nope'` | `x No package found with name …` | **0** |
| missing **script** | `turbo run test --filter <pkg with no "test">` | `Tasks: 0 successful, 0 total` | **0** |

⚠️ **Re-measured on turbo 2.11.14 (the lockfile's) on 2026-12-31: the first row
now exits 1**, with the same message, for an inclusion, for a `'!name'`
exclusion and beside a name that does match. The second row is unchanged — and
with several filters turbo simply runs the tasks that exist. The `--dry=json`
guards stay as they are: they are what catches the second row, and a PR head
may still carry a turbo that exits 0 on the first.

⚠️ **`pnpm` is NOT the safe alternative — this page said it was, and that was
wrong.** Re-measured on **pnpm 11.2.2**, the version `packageManager` pins:

| command | output | exit |
| --- | --- | --- |
| `pnpm --filter '@delfrance/nope' exec vitest run` | `No projects matched the filters …` | **0** |
| `pnpm --filter '@delfrance/nope' run test` | `No projects matched the filters …` | **0** |
| `pnpm --filter <pkg with no "test"> run test` | *(nothing)* | **0** |
| `pnpm --fail-if-no-match --filter '@delfrance/nope' exec …` | `No projects matched the filters …` | **1** |

So a `pnpm ls` name-check is **not** a sufficient guard in front of a
`pnpm --filter` step, and the earlier claim that only a bad *name* was unsafe there
is false in both directions. The fix is **`--fail-if-no-match`**, which is what
`ci.yml`'s two `CI test web` shard jobs carry — and what `ci-lane-gates.test.js`
asserts they keep, together with the package they target. A `--shard=i/N` substring
says nothing about *what* is being sharded.

⚠️ **Every command pnpm filters carries the flag, not only the suites.** A
filter that matches nothing is as silent for a drift check, a generator or a
build as for a suite: `gen:rules:check` compares nothing, `gen:nfe-types`
generates nothing and its `git diff` is clean by construction, the production
rules deploy regenerates nothing and ships the committed file. Assertion 19
covers all of them, in every workflow, and found 18 unflagged beside the 27 test
commands. What decides whether a `--filter` is pnpm's, and whether the flag
counts — re-measured on **pnpm 11.29.0**, `X` matching no package:

| command | exit |
| --- | --- |
| `pnpm --filter X script`, `pnpm run --filter X script` | **0** — pnpm's filter |
| `pnpm script --filter X` | the script receives `--filter X` |
| `pnpm exec --filter X tool` | 1, `Command "--filter" not found` |
| `pnpm --fail-if-no-match --filter X script` | **1** |
| `pnpm --filter X script --fail-if-no-match` | **0** — after the script name the flag is the script's |
| `pnpm --filter X exec --fail-if-no-match tool` | **0** |
| `pnpm --fail-if-no-match --filter <real> --filter X script` | **0** — one match satisfies the flag |
| `pnpm ls --filter X --depth -1 --parseable`, `pnpm rebuild --filter X` | **0** — after one of pnpm's OWN commands the filter is still pnpm's |
| `pnpm --reporter append-only --filter X run test`, `pnpm -C . --filter X run test` | **0** — pnpm's filter, behind another option's value |
| `pnpm --filter <real> run <missing script>` | 1 (`ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT`), flag or not |
| `pnpm --filter <pkg with no "test"> run test` | **0**, no output — the bare `test` script alone, flag or not |

So the flag goes BEFORE the script name, and one command names ONE package —
the assertion fails a second `--filter` under one flag. The flag is about the
package NAME only: the last row is the 11.2.2 table's missing-script case, still
true on 11.29.0, and it needs its own guard (the `Assert … test task exists`
steps).

⚠️ **A `--filter` the scan cannot attribute fails too.** The position rule
holds for scripts and `exec`, and two shapes slip past it: a pnpm option that
takes its value as a separate word (`pnpm --reporter append-only --filter <pkg>
build` — the value reads as the script name) and one of pnpm's own commands
(`pnpm rebuild --filter <pkg>`). Both are pnpm filters (two rows of the table
above), and neither is in the list the flag is checked on. So assertion 19 also reports every `--filter`
found AFTER the word it took for the script, and allows exactly two owners
(`FILTER_OWNERS`): `turbo` (`pnpm turbo run … --filter`, turbo's own option)
and `ls` (the `pnpm ls --filter …` name checks, whose callers count the output
and need exit 0).

⚠️ **Pin the package by regex with a boundary, never `includes()`.** `@delfrance/webb`
contains `@delfrance/web`, so a substring check passes for exactly the typo the guard
exists to catch. Mutation testing caught that in the guard itself before it shipped —
the same lesson as "never locate a job by substring" above.

⚠️ **This still leaves one open question, deliberately not changed here:**
`ci-mercado-livre.yml`'s emulator job guards its `pnpm --filter … test:firestore`
step with a `pnpm ls` name-check, justified in-file by the now-disproved
"`pnpm --filter` exits 1" property. The name-check does still catch a bad *name*, so
that job is not currently broken — but the stated reasoning no longer holds, and a
renamed *script* there would exit 0 silently. Worth revisiting on its own.

⚠️ **Counting `task == "test"` in `--dry=json` is also not enough** — turbo still
emits an entry for a package with no script, tagged `"command": "<NONEXISTENT>"`.
The guard must exclude those:

```bash
n=$(pnpm turbo run test --dry=json --filter A --filter B \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s).tasks;console.log(t.filter(x=>x.task==="test"&&x.command&&x.command!=="<NONEXISTENT>").length)})')
[ "$n" = "2" ] || { echo "::error::resolved $n runnable test tasks, expected 2"; exit 1; }
```

A bad name makes turbo emit no JSON at all, so `JSON.parse` throws and `pipefail`
fails the step — one check, both modes. `ci-mercado-livre.yml`'s `ml-offline` job
is the reference implementation. This matters most in a lane whose tests `ci.yml`
no longer runs: there, either mode is **total** silent loss of coverage.

## ⚠️ Assertion 1 can go red on `main` after passing on every PR

Every lane checks out `github.event.pull_request.head.sha` — the PR **head**, not
GitHub's merge ref. A repo-state assertion (the `LANES`/`UNGATED` partition, the
`.env.example` locator, the pinned-deps scanners) therefore only ever sees its own
branch, and two PRs that are individually honest can produce a red merge result.

⚠️ **Head-vs-merge-ref skew has a second victim**, in the opposite direction: the
workflow YAML is read from the merge ref while the *script it invokes* comes from
the head, so the caller can be newer than the callee. See "The caller and this
script are permanently version-skewed" above — that one is a red lane on the PR
itself, not on `main`.

It has happened once: **#999** added `ci-mercado-livre.yml` to `main` at 15:11;
**#1031** added the total-partition assertion at 16:34 from a branch that never
contained that file. Both green, `main` red — 15 workflows against 14 classified.

When you hit it, the fix is to classify the lane someone added concurrently, never
to weaken the partition. Closing the skew itself means turning on **"Require
branches to be up to date before merging"** on `protect-main` — a ruleset setting
with real cost (a rebase on every PR, including stacked ones), not a code change.

⚠️ **It is one flag away, and deliberately off.** "Require branches to be up to
date" is `strict_required_status_checks_policy`, which lives *inside* the
`required_status_checks` rule #1052 added to `protect-main` (id `16348427`) —
`false` there today. Status as of
2026-08-20: **deferred until after the Firebase migration**, because the current
merge cadence makes serialising every merge behind a rebase-and-rerun too
expensive. `main-red-alert.yml` is what covers the gap meanwhile — it does not
prevent the skew, it bounds how long the result goes unnoticed. Tracked in #1167.
