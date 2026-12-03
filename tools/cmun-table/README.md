# @delfrance/cmun-table

Export the legacy `CMUN` table out of one Firebase project and import it into
another (#785).

## What `CMUN` is

The CEP-faixa → IBGE município (`cMun`) table. NF-e emission resolves `cMun`
from it (`resolveCodigoMunicipio` in `@delfrance/data/admin`), and — this is the
part that shapes everything else — **the table grows by itself**: a CEP no faixa
covers is resolved through ViaCEP _once_ and written back as a new row, so the
next emission is a local lookup.

That is why it is a Firestore collection and not a committed data file. Brazil
gets new CEPs constantly, ViaCEP rate-limits hard (HTTP 429), and a file cannot
learn.

The collection id is literally uppercase **`CMUN`** — the legacy Flutter wire
name, kept rather than modernised.

## ⚠️ The legacy table is NOT in the tenant project — production needs the import

The legacy app talks to **two** Firebase projects. Its tenant data (pedidos,
clientes, …) is the `local` app. `CMUN` is read and written through the
`[DEFAULT]` app instead (`AUTH_DB_NAME` in `.old/lib/clientes/etc.dart`,
`'[DEFAULT]'` in `.old/packages/clientes/lib/src/models.dart:1076`), which
`.old/lib/main.dart` initialises from `.old/lib/firebase_options_auth_prod.dart`:
the legacy **auth** project. So:

- ADR 0013 exports the tenant project, and that export does **not** carry
  `CMUN`. **Production needs this import** in the migration window, exactly
  like staging. Without it the new production starts with an empty table, and
  every emission goes to ViaCEP until the table relearns Brazil one CEP at a
  time.
- Dump from the auth project, never from the tenant project or a copy of it.

## One dump is enough — keep the file

The legacy table never changes by itself: only the manual seeder in
`.old/lib/clientes/etc.dart` writes it, and the legacy `Endereco.cMun` lookup
never writes back. So one dump serves every import — staging any time, the new
production in the window — and nothing needs re-dumping at the window. The table
that grows is the NEW production's, through the resolver's ViaCEP write-back.

Keep the file **outside every repository**. Its provenance is undocumented and
most likely Correios-derived, and this repo is public. `data/`, the default
`--out`, is gitignored for that reason.

## 1. Export (human step — needs credentials for the legacy auth project)

```bash
FIREBASE_DATABASE_ID='(default)' pnpm --filter @delfrance/cmun-table dump \
  --project <legacy-auth-project-id> --service-account <key.json> \
  --out <path outside the repo>
```

In PowerShell, set `$env:FIREBASE_DATABASE_ID = '(default)'` first and remove it
afterwards. The legacy auth project is Firestore **Standard**, whose database is
`(default)`; these tools default to `default`, the Enterprise name, so without
the variable every read fails `5 NOT_FOUND`. dotenv-cli does not override a
variable already set in the shell, so it wins over `.env.local`. The key's
service account needs Firestore read (`roles/datastore.viewer` is enough); one
without it fails `7 PERMISSION_DENIED`.

Read-only. Service account only, `--project` required and never inferred, and
the service account's own project must match it. Writes
`data/cmun-export-<date>.jsonl` sorted by `cepInicial`, so a future re-export
diffs line-wise instead of as one opaque blob. `--out <path>` writes elsewhere;
the closing log then prints the import command with the matching `--in`.

The state column has **two** spellings in the collection, and the dump reads
both: legacy `TabelaoCmun` rows store **`uf`**, every row this repo writes (the
import below, and the NF-e resolver's ViaCEP write-back) stores **`estado`**.
Nothing renames one into the other, so a post-cutover production holds both and
a staging seeded by the import holds only `estado`. The JSONL key stays `uf`, so
a legacy row's line is unchanged. A row's `origem` (`viacep` / `tabelao`) is
carried when it has one. The dump **refuses to write the file** (`CmunDumpError`,
listing the doc ids) when a row has no string state in either column, or has
both and they disagree — a backup that silently dropped a column would only fail
at import time. The mapping lives in `src/dumpLine.ts`.

⚠️ The dump (and the import's pre-flight below) pages `CMUN` by document key. On a Firestore **Enterprise** project
(production after the cutover, staging, any fresh environment), that rides the
declared key index `CMUN(__name__ ASC)` in `firestore.indexes.json`. Enterprise
has no implicit one, and without it every page of 1,000 re-reads the whole
collection (#1874, #1895). Deploy the indexes before dumping from an Enterprise
project. `src/dump.indexes.test.ts` keeps both walks and the index paired. The
legacy Standard project needs nothing: there, key order is native.

## 2. Import into a target project

```bash
pnpm --filter @delfrance/cmun-table run import --project <id>          # dry-run
pnpm --filter @delfrance/cmun-table run import --project <id> --apply  # write
```

Spell it `run import`: bare `pnpm … import` is pnpm's built-in lockfile
importer, which pnpm resolves before this package's `import` script. Pass the
kept file with `--in <path>`.

Two targets, one file: staging any time, and the new production in the
migration window (#1208). The new production's `CMUN` starts empty, because
the tenant export does not carry it, so its pre-flight finds no foreign ids.

Validates the dump first (offline), prints the gap report, runs a read-only
pre-flight over the target, then writes in batches of 400.
**Idempotent**: the doc id is the zero-padded `cepInicial`, so a re-run
overwrites rather than duplicates — unlike the legacy seeder
(`.old/lib/clientes/etc.dart`), which used auto-ids and duplicated every row on
a second run.

That idempotence holds only over a target whose rows are keyed the same way.
Over a target already holding the legacy auto-id corpus (production after the
cutover, a project restored from a raw export) `--apply` would write an exact
second copy of every faixa. So **both modes** walk the target's `CMUN` once
(projected to `cepInicial`, ~11 pages on the key index above) and report every
doc whose id is not `cmunDocId(cepInicial)`; `--apply` then **refuses**
(`IdsEstrangeirosError`) unless you pass `--allow-foreign-ids`. Deletion is
deliberately not offered — on production those rows ARE the legacy corpus.

⚠️ **The dry-run now opens the target project**, so it needs the same service
account as `--apply`. It still writes nothing.

The written `origem` is the dumped row's own (`viacep` survives a round trip);
rows without one — every legacy row — are written as `tabelao`, as before.

## What the validator enforces

Every check is fatal and lists the offending rows, so one run tells you
everything wrong with an export:

| Check                                   | Why                                                                                                                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cepInicial`/`cepFinal` are **numbers** | The legacy import ran `int.parse` and stored Firestore integers, so `01310100` is `1310100`. A string-typed row means the dump mixed types and every comparison downstream is void.                                                 |
| `cMun` matches `/^\d{7}$/`              | The wire format.                                                                                                                                                                                                                    |
| `cMun.slice(0,2) === IBGE_UF_CODES[uf]` | **The check that catches a corrupt dump** — it cross-validates two independently imported columns.                                                                                                                                  |
| Bounds; no inverted faixas              | Basic sanity.                                                                                                                                                                                                                       |
| No overlapping faixas                   | The resolver's query assumes disjoint ascending faixas; overlaps make its result undefined.                                                                                                                                         |
| Distinct códigos in `[5_000, 5_600]`    | **The real truncation guard** — Brazil has 5.570 municípios, a hard known number.                                                                                                                                                   |
| Faixa count in `[5_000, 25_000]`        | Deliberately loose. The floor equals the código floor, since every município present has at least one faixa. The old 5_570 floor assumed all of Brazil and refused the real table (2026-12-03: 5,534 faixas over 5,529 municípios). |
| `origem` absent, null, or a known value | An unknown provenance would be overwritten by the import's `tabelao` default, losing the distinction `origem` exists to keep.                                                                                                       |

Non-fatal warnings: exterior rows dropped (`uf: 'EX'` / `cMun: '9999999'` —
they describe no lookupable faixa), and municípios spelled differently across
their own faixas.

## Read the gap report

It counts CEPs falling between faixas. Those are the CEPs that will each cost
**one** ViaCEP call before the table learns them — so the report is a direct
estimate of post-deploy ViaCEP load, which matters because of the 429 ceiling.

A large number is not fatal, but it is worth knowing before rollout: if whole
regions are missing, seed them rather than discovering it in production.
