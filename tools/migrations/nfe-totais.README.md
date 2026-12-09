# Migration: NF-e `totais` + `filialId` backfill (`2026-09-nfe-totais`)

Gives every already-authorized NF-e the `totais` block that emission started
writing in #1541 — `<ICMSTot>` lifted out of `xml_nfe_proc` into modeled numbers,
including the derived `totais.receitaBruta` the monthly Simples Nacional apuração
sums. Part of #1491.

The same walk also gives each of those notes its **`filialId`**, which the legacy
Flutter model never stored. On the production copy (2026-12-07) 159,375 approved
notes had none, and one of them inside the 12-month window is enough to withhold
the rate from every filial.

## ⚠️ This is the feature's ON-SWITCH, not a tidy-up

The apuração counts every `aprovada` note in its 12-month window that lacks
`totais.receitaBruta` as `notasIlegiveis`, and **refuses to publish a rate while
that counter is above zero** — because Firestore's `sum()` skips a missing field
in silence, so an unread note would shrink RBT12, drop the company into a lower
faixa, and under-declare tax with every job still reporting success.

Until this script runs, every note emitted before #1541 is in that count. Which
means: **no filial gets a computed rate at all.** Scheduling this is not
optional follow-up work — the monthly runner does nothing useful without it.

## What it does

One pass over `collectionGroup('nfev4')`. The two fields are decided separately and
written together, so a project where an older version already applied `totais`
gets only `filialId` on the re-run. For `totais`:

| stored state                    | verdict                                                                |
| ------------------------------- | ---------------------------------------------------------------------- |
| no `xml_nfe_proc`               | `sem-xml` — never authorized, or an EPEC whose proc has not landed yet |
| XML present, no `totais`        | **`ausente` → write.** The main population                             |
| XML present, `totais` differs   | **`divergente` → write.** See below                                    |
| XML present, `totais` identical | `ja-igual` — the idempotence                                           |
| XML present, unreadable         | `ilegivel` — **no block written**, logged by path, counted             |

`divergente` is a real population, not a hypothetical: slice 1 (#1541) wrote the
block _without_ `receitaBruta`, and slice 2 added the field. Every note emitted
between the two carries a block that is complete by the schema of its day and
incomplete for the monthly sum. Recomputing from the same bytes is safe because
`xml_nfe_proc` has exactly one non-null writer in the repo (`swapAnchorForProc`)
and is never rewritten once set.

An `ilegivel` note is left **without** a block on purpose. Folding a malformed
component to `0` would leave the note looking readable and let the apuração
publish a rate over a revenue it had itself corrupted. Without the block the note
stays in `notasIlegiveis`, the rate is withheld, and a human is told.

## Where `filialId` comes from

The emitter's CNPJ in the authorized XML (`<emit><CNPJ>`), matched exactly against
`filiais.cnpj` (punctuation and case ignored, letters kept, all 14 characters).

Not the parent pedido, which an earlier version of this page suggested. A pedido
holds no filial: it is reached through `pedido → integração →
filialIntegracaoPedidoOuterRef`, which says where that integração points **today**,
and it costs extra reads per note. The XML is what SEFAZ authorized, never changes,
and this pass already reads it.

| verdict             | case                                                          | written?   |
| ------------------- | ------------------------------------------------------------- | ---------- |
| `ausente`           | production note, exactly one filial has the emitter's CNPJ    | **yes**    |
| `ja-preenchida`     | has a `filialId` the XML does not contradict                  | no         |
| `sem-xml`           | no authorized XML                                             | no         |
| `divergente`        | stored `filialId` is another filial, or one that is not there | no, logged |
| `cnpj-ambiguo`      | two or more `filiais` documents share the CNPJ                | no, logged |
| `cnpj-sem-filial`   | no filial has the CNPJ; the summary groups these by CNPJ      | no, logged |
| `chave-divergente`  | the stored `chave` (check digit valid) names another emitter  | no, logged |
| `emitente-ilegivel` | no CNPJ in `<emit>` (a CPF emitter, a broken XML)             | no, logged |
| `homologacao`       | `tpAmb` 2                                                     | no, logged |
| `tpamb-ilegivel`    | no readable `tpAmb`                                           | no, logged |

Every doubt is a skip, because the two mistakes are not equal: a note without a
filial withholds the rate and says so, while a note on the wrong filial moves
revenue between companies with every counter clean.

- **Ambiguous CNPJ:** there is no tie-break. Fix the duplicate filial, then re-run.
- **Homologação:** the apuração does not read `tpAmb`, so a test note given a filial
  would be summed as real revenue. Staging is all homologação, so a staging run
  fills no `filialId`; rehearse this half on a production copy.
- **Notes without XML (118 on the copy):** not filled from the `chave`. An approved
  one blocks through its missing `totais` whatever its filial, the export has no XML
  to export, and `filialId` changes which recovery path the NF-e sweep takes for an
  in-flight or EPEC note.

What the field unlocks besides the apuração: the NF-e export filtered by filial, the
number search in `/nfe/comunicacoes`, and the carta de correção, which refuses a note
without it. Cancelamento and inutilização already had a fallback. No rule, schema or
index changes.

## Scope: the whole group, no `estado` filter

Firestore cannot express "field is missing" as a filter — an absent key is in no
index — so there is no query that returns only the notes needing work; the pass
has to read all of them. Given that, an `estado` filter would buy nothing but a
new composite index, and it would _lose_ the cancelled notes, which keep their
`xml_nfe_proc` and their block. The rule is the emitter's own: **every note
carrying an authorized XML gets the block, whatever its estado.** What counts as
revenue is the apuração's decision (it sums `aprovada` only), not this script's.

## Rule 7: tier 1

`totais` alone was tier 0: emitter and backfill compute the same function of the same
immutable bytes, so no side can lose. `filialId` breaks that. It also depends on the
`filiais` register and on "this note has none", both read before the write, while the
emitter stamps the filial of the pedido's integração.

So each write is a field-scoped `update` carrying its snapshot's `lastUpdateTime`. A
note changed since the read is logged as `changed-since-read` and left alone; re-run
to pick it up. It is never a `set`, which would erase every field the `select()`
projection left out.

## Cost

Each `nfev4` document carries a full NF-e XML, and Enterprise bills **data
scanned**, so this pass is expensive by construction — it is a one-shot manual
run, never anything scheduled. The `select()` projection
does **not** reduce that bill (the document is read either way); it keeps
`xml_assinado`, `xml_epec_proc` and `infNFe` — three more whole XMLs — off the
wire and out of the process.

**Time.** The walk reads the next page while the current one's writes run, so
`--apply` takes about `max(T_report, W × L / escritas)`: the time of a
`--report-only`, or the writes if they are slower. With W ≈ 160,000 notes, L ≈
0.25–0.30 s from a laptop and the default 96 writes in flight, the writes alone are
**7–9 min**. The reads were not timed; 300 notes per page gives ≈534 pages, so at
1–3 s each they are **9–27 min** and decide the total. On the progress line,
`fila` near 0 confirms the reads bind, and `--escritas` then buys nothing.

## Reading the summary

All three modes print the same summary; `--report-only` writes nothing and logs no
rows.

- **`N a gravar`**: the notes this pass writes. After an `--apply` it must be **0**.
- **`por filial`**: each filial's CNPJ, notes to write / already filled, and name. A
  filial at 0 / 0 that you know issues notes means its CNPJ is registered wrong.
- **`emitentes sem filial cadastrada`**: CNPJs that issued notes and have no filial.
  Register the filial, then re-run.
- **`o que AINDA bloqueia a apuração`**: approved notes still without `filialId` or
  without `totais` after the pass, with the newest emission date. Older than the
  12-month window, they block nothing. Inside it, a human has to look: re-running
  does not shrink the number. (A neutral note without a filial, such as an ajuste, is
  counted here but does not block.)
- **`aprovadas sem data_emissao`**: in no competência at all, and the only gap with no
  counter in the apuração. It was 0 on the copy.

⚠️ One blocker this pass cannot see: revenue on a filial that has no Simples Nacional
configuration also withholds the rate for every filial. Every filial with notes in
the window needs its configuration before `NFE_APURACAO_SIMPLES_ENABLED` goes on.

## Running it

Rehearsal, on a production copy:

```bash
# 1. Counts only. Writes nothing, logs no per-doc rows.
pnpm --filter @delfrance/migrations migrate:nfe-totais --project <project-id> --report-only

# 2. Apply
pnpm --filter @delfrance/migrations migrate:nfe-totais --project <project-id> --apply

# 3. ⚠️ The idempotence proof, not a formality: this must say `0 a gravar`.
pnpm --filter @delfrance/migrations migrate:nfe-totais --project <project-id> --report-only
```

A dry run (no flag) logs every intended change and every skip to `out/*.jsonl`; use it
when a count needs explaining. Each command is a full walk of these documents, so
**inside the freeze run only 2 and 3**: `--apply` prints the same summary as 1.

## Timing

**The authoritative run is inside the migration window** (root `CLAUDE.md` rule 8
/ ADR 0013). The legacy Flutter app is the sole live writer of the source project
until the window switches it off, so anything run earlier is partially superseded.
A staging run is a **rehearsal**: the dry-run counts, then a clean second pass.

A Firestore import fires no Cloud Functions triggers and this backfill is not a
trigger either — nothing recomputes `totais` on arrival, so this script has to run
**after** the import (`filiais` included), before the first apuração of the new
project.

⚠️ **And before the functions are deployed.** Mercado Livre's `onNfeAprovada` fires on
every write to an approved sale note, not only on the approval. With the triggers
live, this pass would cost one pedido read per historic sale note and enqueue an
upload task for each one that belongs to a Mercado Livre pedido.
