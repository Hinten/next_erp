# Migration: filial start-of-activity date (`2026-12-filial-inicio-atividade`)

Gives every filial the start-of-activity date of its **company** —
`filial.inicioAtividade`, a civil `YYYY-MM-DD` — from an operator file keyed by
CNPJ root, and touches no other field.

The Simples Nacional apuração needs this date to apply Resolução CGSN 140 art. 22
§§ 2 and 4, as changed by CGSN 190. A company that has just started has no 12
months to sum, so from competência 2027-01 its RBT12 follows another rule:

| month of activity | rule                                                               | `proporcional` in the record |
| ----------------- | ------------------------------------------------------------------ | ---------------------------- |
| 1 and 2           | the 1st band's rate                                                | `false`                      |
| 3 to 13           | **proportional**: mean of the months before the preceding one × 12 | `true`                       |
| 14 on             | the general rule                                                   | `false`                      |

A competência up to 2026-12 keeps the rule it was declared under: proportional in
months 1 to 12, general from month 13. `regraDaRbt12` decides by the competência,
never by the day it runs.

Without the date the runner applies the general rule (the plain 12-month sum),
which for a new company is a raw partial sum. That understates RBT12 and
can put the company in a lower faixa than the law requires. The code half of
#1562 (the field, the form input, the runner) merges at any time. This script is
the data half.

Production execution is a coordinated cutover operation in
[#1208](https://github.com/Hinten/next_erp/issues/1208), never part of deploying
this code. Tracked by [#1562](https://github.com/Hinten/next_erp/issues/1562).

## Where the dates come from: an operator file, because the corpus has none

The legacy app never recorded when a company started trading. No filial, empresa
or config document in it carries an opening date, and it never called a CNPJ
lookup API. The legacy filial `timestamp` is only when the **record** was created
in the ERP ("Data de Cadastro"). It is not the company's start and must never be
used as one. So there is nothing in the data to copy. The value is the **data de
abertura on the matriz's cartão CNPJ**, confirmed by the accountant, and it
reaches this script as a file.

⚠️ **One date per company, not per establishment.** RBT12 belongs to the legal
entity (the 8-character CNPJ root), so every filial of one root gets the same
date: the matriz's. A new branch of an existing company does **not** restart the
twelve-month clock. A new company (a new root) does. This is why the file is keyed
by root and refuses a full 14-character CNPJ, which invites the branch's own
opening date.

## ⚠️ Why this runs only inside the migration window

- **The import overwrites every filial document.** A date written into the new
  project before the `filiais` import is wiped by it, and a Firestore import fires
  no triggers that could put it back. The authoritative run is **after the
  `filiais` import**.
- **It must land before the first apuração.** Run it **before
  `NFE_APURACAO_SIMPLES_ENABLED` is flipped** (its Phase 4 step in #1208). A
  filial without the date keeps the general rule, which is today's behaviour and
  so a safe fallback. But for a company still in its first 13 months, every apuração
  run before the date exists is computed by the wrong rule, and the record is
  append-only.
- **Never against the legacy project.** The field does not exist there and the
  legacy app would not read it.

If every company is already in its 14th month of activity or later at the first
apuração, no new-company rule can apply to any of them. (Month 1 is the calendar
month of the opening: a company opened on 2026-01-10 is in month 13 in 2027-01,
so it is still proportional there.) The run then records the date (so
`proporcional: false` is a decision, not a default) and changes no number.

## The file

A JSON **array**, one row per CNPJ root:

```json
[
  {
    "raiz": "12345678",
    "inicioAtividade": "2015-03-10",
    "fonte": "cartão CNPJ da matriz, conferido com o contador em 2027-01-05"
  },
  { "raiz": "87654321", "inicioAtividade": null, "fonte": "" }
]
```

| key               | rule                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `raiz`            | exactly 8 characters `[0-9A-Z]`, the root and never a full CNPJ. Letters are allowed for the alphanumeric CNPJ.            |
| `inicioAtividade` | **required**. Either a real `YYYY-MM-DD` no later than today, or `null` for "not known yet", which leaves that root alone. |
| `fonte`           | required whenever there is a date: where the date came from. This is the audit trail of a fiscal input.                    |
| `filiais`         | optional and ignored. The `--report-only` template carries it for context.                                                 |

The file is an array, not an object keyed by root, because `JSON.parse` silently
keeps the last of two equal keys. As an array, a duplicate root is refused. A
misspelt key is also refused, rather than read as a row with no date. Every
problem in the file is reported at once.

**Keep the file out of git.** Put it under `tools/migrations/out/`, which is
gitignored, and archive it with the run's JSONL log once applied.

## What it decides

| stored filial                                  | verdict              | effect                                                                                            |
| ---------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------- |
| no `inicioAtividade` (missing or `null`)       | `ausente`            | **write** the root's date                                                                         |
| already the file's date                        | `ja-igual`           | skip. This is the idempotence, so these rows are not logged and appear only in the summary count. |
| a **different** date (even the same month)     | `divergente`         | skip and log. **Never overwritten.** Reconcile the file and the register, and fix it in the form. |
| root not in the file, or `null` there          | `sem-data`           | skip and log. That filial keeps the general rule.                                                 |
| CNPJ unreadable                                | `sem-raiz`           | skip and log. Fix the CNPJ in the filial form first.                                              |
| a dated file row that matches no filial        | `raiz-sem-filial`    | logged as `mapa:<raiz>`. Almost always a typo in the root.                                        |
| written by someone else between read and write | `changed-since-read` | skip and log. The other writer wins, and a re-run re-reads it.                                    |
| deleted between read and write                 | `deleted`            | skip and log                                                                                      |

**Race tier 1** (root `CLAUDE.md` rule 7). The decision ("no date stored") is
derived from the document read, so each write carries that snapshot's
`updateTime` as a `lastUpdateTime` precondition. An operator saving the filial
form in between turns the write into a logged `changed-since-read`, never a lost
update. The read is projected to `cnpj`, `razaoSocial` and `inicioAtividade`
(`CAMPOS_LIDOS`), which is exactly what the plan reads. The patch is
`{ inicioAtividade: '<date>' }` and nothing else.

## Running it

`--project` is required, never inferred, and matched against the service
account. Dry-run by default. Every command below is run by a person, in order.
Agents never run it against production.

1. **Census and template.** Writes nothing.

   ```bash
   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade --project <new-project-id> --report-only
   ```

   It prints every root with its filiais (id, CNPJ, razão social, current value),
   lists the filiais whose CNPJ has no readable root, and writes a fill-in
   template to `out/<stamp>-filial-inicio-atividade.modelo.json`.

2. **Fill the template** with the accountant: one `inicioAtividade` + `fonte` per
   root, the matriz's data de abertura. Leave `null` for a root you cannot
   confirm yet.

3. **Dry run.** Writes nothing and logs one row per filial it would change to a
   timestamped `-dryrun` JSONL under `tools/migrations/out/`.

   ```bash
   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade --project <new-project-id> --mapa out/<file>.json
   ```

   Read the summary line (`ausente=… divergente=… sem-data=…`). Resolve every
   `divergente`, `sem-raiz` and `raiz-sem-filial` before applying.

4. **Apply.**

   ```bash
   pnpm --filter @delfrance/migrations migrate:filial-inicio-atividade --project <new-project-id> --mapa out/<file>.json --apply
   ```

## Verification

- **Idempotence: a second pass reports zero.** Re-run step 3 after the apply. It
  must say `0 with changes`, and every filial of a dated root must read
  `ja-igual`.
- **The census agrees.** Re-run step 1. Every filial of a dated root shows the
  date.
- **The form agrees.** Open one filial in Configurações → Filiais. "Início de
  atividade da empresa" shows the date as `DD/MM/YYYY`.
- **The first apuração agrees** (after the Phase 4 flag flip). Each
  `filiais/{id}/simplesnacional/default/apuracoes/{competencia}` record carries
  `inicioAtividade` equal to the file's date and `proporcional` as in the table at
  the top: from 2027, `true` only in months 3 to 13. In months 1 and 2 `false` is
  right, with `rbt12` 0 and `faixa` 1. If the function log shows
  `início de atividade DIVERGENTE`, two filiais of one root disagree: correct the
  register.

## Order of operations

1. Rehearse on **staging**: `--report-only`, fill a file with staging's own
   roots, dry run, `--apply`, then a second dry run reporting 0. Staging data is
   disposable. A rehearsal proves the commands, not the dates.
2. In #1208's window, **after the `filiais` import and before
   `NFE_APURACAO_SIMPLES_ENABLED` is flipped**: steps 1 to 4 on the **new**
   project, then the second pass reporting 0.
3. Never against the legacy project.

The read is one projected root-collection query over a handful of documents,
with no `orderBy(documentId)` and so no key-walk index. Its cost on Firestore
Enterprise (billed by data scanned) is negligible.
