# `arquivo-acesso` — census of file records, and the `acesso` stamp

Reads the `arquivos` collection against the file-record classifier
(`arquivoDeMensagem`, `packages/schemas/src/storage/arquivoAcesso.ts`) and reports what it finds.
With `--apply`, and only then, it stamps `acesso: 'mensagem'` on the legacy records that a
message points at and no product does.

**It is read-only by default.** A plain run writes nothing to Firestore.

```bash
# census (dry-run, the default): reads, reports, writes a log under out/
pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id>

# stamp the list that same run computes
pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id> --apply

# undo the stamps of one --apply run (dry-run unless --apply is added)
pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id> \
  --revert out/<stamp>-arquivo-acesso.jsonl [--apply]
```

`--project` is required, never inferred, and matched against the service account. Every command
here is run by a person. Agents never run it against production.

## Why a census

A file record is either catalogue content (a product photo, video or attachment, a size-chart
photo) or the media of a message. The classifier tells them apart from three signals: the
document id (`wa_…`, `chat_<128 hex>`), the stored folder (`whatsapp/…`, `mercado-livre/…`), or the
server-only field `acesso: 'mensagem'`.

Records this app wrote are recognised by id or folder, with no backfill. A **legacy** record is
keyed by content hash and its folder may say nothing (`media`, `chat`, none). The legacy uploader
overwrote `filepath` on every upload of the same bytes, so the folder `chat` on a bare-hash record
does not prove it is not also a product photo. The only evidence left is **who points at it**.
That is what this script collects.

It answers two questions before anything depends on the classifier:

1. Does the classifier recognise any record a product screen shows? (Gates **G-a** and **G-b**.)
2. Which legacy records does only a message point at? (List **L1**, the stamp list.)

## What it decides

One verdict per `arquivos` document, in this order. The order is the policy.

| #   | Condition                                                                                                                                  | Verdict              | Written?       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | -------------- |
| 1   | already `acesso: 'mensagem'`                                                                                                               | `ja-marcado`         | no             |
| 2   | the classifier recognises it by id or folder                                                                                               | `restrito-por-regra` | no             |
| 3   | a product names it                                                                                                                         | `produto`            | no             |
| 3   | a product **and** a message name it                                                                                                        | `compartilhado`      | no             |
| 4   | stored in a product folder this app writes (`produtos/<id>/originals\|videos\|anexos\|derivatives`, `tabMedi/<id>/originals\|derivatives`) | `produto-por-forma`  | no             |
| 5   | a message names it                                                                                                                         | `marcar`             | with `--apply` |
| 6   | nobody names it                                                                                                                            | `sem-referencia`     | no             |

- A product reference **wins** over a message reference (row 3 before row 5). The stamp never
  touches a record a product names.
- Row 2 comes before row 3 on purpose. A record the classifier already recognises is classified
  whatever this census finds, so a product reference to one is reported as gate **G-a** instead
  of being hidden under `produto`.

"A product names it" means any of:

- `produtos/*` and `tabMedi/*`: **all four** refs of each `fotos[]` element
  (`arquivoOuterRef`, `arquivo200pxOuterRef`, `arquivo400pxOuterRef`, `arquivoJpegOuterRef`), the
  ref of each `videos[]` and `anexos[]` element, and the bare ids in `fotosArquivosIds`;
- `produtos/*/fotosReferencia/*`: the document id (it **is** an arquivo id) and its four refs.
  This collection is read twice, before and after the `produtos` and `tabMedi` walks, and the
  union counts (see [Writes and races](#writes-and-races)).

A media field that is present in a shape no reader takes names nothing and is **reported**: a
`fotos`, `videos`, `anexos` or `fotosArquivosIds` that is not a list, a list element that is not
a map, a bare id that is not a string, a ref that is a map or a number.

Each ref is read with two readers and the union counts: the strict `arquivoIdDaRefDeMidia` and
the lenient `idFromRefOrNull`, which is what the web photo ladder resolves a ref with. A ref only
the lenient reader understands still protects its record; the report says how many there are.

"A message names it" means:

- any `mensagem` document, through the six fields of `MENSAGEM_ARQUIVO_REF_FIELDS`, in exactly
  the two encodings the orphan sweep matches (`arquivos/<id>` and `documents/arquivos/<id>`);
- any pending-contact copy (`whatsappVinculos/*/mensagens`, and the alias copies that share the
  `mensagens` group) whose `arquivoId` is set.

A message media ref in **neither** encoding is reported with the lenient reader's reading of it
and is **not** counted as a reference. If that count is not 0, stop and read those rows first.

## Reads, indexes and cost

No query is issued per record, and every walk is projected to the fields it uses, with one
exception: the `fotosReferencia` read returns its documents whole (four refs and a few small
fields each). On Firestore Enterprise an unindexed query scans, so each walk names the index it
rides:

| Walk                                    | Shape                                                                         | Index                                                 | Documents read (2026-12-08 copy) |
| --------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------- |
| `produtos`                              | by key, projected to `fotos, videos, anexos, fotosArquivosIds`                | `produtos` `__name__` (declared)                      | ~39,000                          |
| `tabMedi`                               | same                                                                          | `tabMedi` `__name__` (declared)                       | small                            |
| `fotosReferencia` (group)               | an unsorted pipeline read, limit 50,000, whole documents, **run twice**       | none needed                                           | twice its size (new, small)      |
| `mensagem` (group)                      | by key, projected to the six ref fields                                       | `mensagem` group `__name__` (declared)                | ~355,000                         |
| `mensagens` (group), copies with a file | range `arquivoId > ''`, ordered by `arquivoId`                                | `mensagens` group `arquivoId` (declared, the sweep's) | only copies with a file          |
| `arquivos`                              | by key, projected to `filepath, filename, url, filetype, uploadState, acesso` | `arquivos` `__name__` (declared)                      | ~62,800                          |

**Expected cost of one run: about 460,000 document reads**, dry-run or `--apply` alike, plus one
write per stamped record. The sizes are from the production copy of 2026-12-08
(`src/2026-12-outer-ref-auditoria/auditar.ts`); they grow with the store. The projection reduces
what is transferred, not the number of documents read.

No new index is needed. The four key walks are in [`key-walks.json`](key-walks.json), and each
of their indexes is already declared for an earlier script.

Two reads have no key index and were chosen for that reason:

- `fotosReferencia` has none, and a key-ordered page without one scans the whole group on every
  page. So each of its two reads is one unsorted read with a limit. Above 50,000 documents the
  script **stops** instead of deciding on part of the set.
- The pending copies are read as a string range over the `mensagens` group's `arquivoId` index.
  Pages are cut by value, so a run of copies sharing one id may be cut short. That is fine: only
  the set of ids is collected.

⚠️ **Not measured on a live project.** The key walks are the shapes
`scripts/check-key-walks.mjs` already proves. The `arquivoId` range and the unsorted
`fotosReferencia` read were verified against an in-memory fake only. Their first execution is
the **staging rehearsal** (runbook step 0), never production. Record what the rehearsal measured
here, in the change that reports the rehearsal:

| Read                                  | Measured on | Time             | Documents read / billed |
| ------------------------------------- | ----------- | ---------------- | ----------------------- |
| `fotosReferencia` pipeline (one read) | not yet     | not measured yet | not measured yet        |
| `mensagens` range over `arquivoId`    | not yet     | not measured yet | not measured yet        |
| whole dry-run                         | not yet     | not measured yet | not measured yet        |

If either read takes far longer or bills far more than its row of the first table, stop and
report it before running anything on production.

## The report

Printed at the end and saved as the last row of the log (`reason: "resumo"`).

| Item                       | Meaning                                                                                       | Expected                   |
| -------------------------- | --------------------------------------------------------------------------------------------- | -------------------------- |
| **G-a**                    | records the classifier recognises **and** a product names, with their ids                     | **0**                      |
| **G-b**                    | `produtos` / `tabMedi` whose own id is `chat`, `wa` or starts with `wa_`                      | **0**                      |
| **L1** `marcar`            | the stamp list                                                                                | a number to note           |
| **L2** `compartilhado`     | named by a product and by a message; stays as it is                                           | a number to note           |
| **L3** `sem-referencia`    | named by nobody, by first folder                                                              | a number to note           |
| media/ direct              | records that are (or will be) classified as message media whose object sits at `media/<name>` | a number to note           |
| unrecognised message ids   | records whose id is `wa_…` or `chat_<128 hex>` and that the classifier does **not** recognise | **0**, or read the rows    |
| lenient-only refs          | product refs only the lenient reader understood                                               | ideally 0                  |
| unknown message refs       | message media refs in neither encoding                                                        | **0**, or read the rows    |
| stamped and product        | `ja-marcado` records a product names (candidates for `--revert`)                              | **0**                      |
| id shape × folder × object | every combination of id shape, first `filepath` segment and object prefix from `url`          | read it for unknown shapes |

**G-a** matters because such a record is classified as message media by id or folder, whatever
the stamp does. If it is not 0, do not ship anything that depends on the classifier until each id
is understood.

**G-b** matters because owner media ids are `<ownerId>_<hash>`: an owner called `chat` or `wa`
produces ids with the shape of message media ids.

**Unrecognised message ids** matters because, for a stored record, the id shape alone decides
nothing: the classifier takes a `wa_…` or `chat_<128 hex>` id only when the folder confirms it
(exactly `chat`, or `whatsapp` and below). A record with such an id in any other folder (`media`,
`chat/x`, none) and without the stamp is judged like any legacy record. The line gives the total
and splits it in two: **to be stamped** (a message names it and no product does, so it is in L1)
and **left without a stamp** (every other verdict, listed by verdict). This app writes these ids
only into the confirming folders, so the expected total is 0. Each record has its own row in the
log (`id-de-mensagem-nao-reconhecido:<verdict>`); read them before deciding anything.

The id shapes are `wa_`, `chat_<128hex>`, `64hex`, `128hex`, `<dono>_<hash>` and `outro`. Ids are
not assumed to be hashes. The object prefix is decoded from `url`, never rebuilt from `filepath`
and `filename`, because legacy object names carry a `media/` prefix those fields do not.

## Runbook

0. **Rehearse on staging first.** The script has never run against a real Firestore, and two of
   its reads are unmeasured. Before any run on production, on the staging project:

   ```bash
   # a. dry-run: read the report, note the time and the reads
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <staging-project-id>
   # b. apply
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <staging-project-id> --apply
   # c. apply again: it must write NOTHING (0 stamped, L1 = 0)
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <staging-project-id> --apply
   # d. revert the log of step b: first as a dry-run, then for real
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <staging-project-id> \
     --revert out/<stamp-of-step-b>-arquivo-acesso.jsonl
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <staging-project-id> \
     --revert out/<stamp-of-step-b>-arquivo-acesso.jsonl --apply
   ```

   Check each step: (a) ends with a report and no error; (b) logs one `change` row per stamped
   record; (c) logs no `change` row; (d) removes exactly the stamps of step b, and a dry-run
   after it shows the same L1 as step a. Write the measured time and reads of the two unmeasured
   reads into the second table under [Reads, indexes and cost](#reads-indexes-and-cost).

   Step a can run as soon as this script is merged. Steps b to d wait for the same condition as
   step 2 below, on staging: the rules that own the `acesso` field must be live there first.
   Those rules are the `arquivos` block of the generated `firestore.rules`: the field is in
   `arquivoMeta.serverOwnedFields`, and the read guard in `packages/rules-gen/src/readGuards.ts`
   reads it.

1. **Dry-run on the target project, and read the gates.**

   ```bash
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id>
   ```

   Keep the log. G-a and G-b must be 0. Note L1, L2 and L3, and the unrecognised message ids
   line (expected 0).

2. **`--apply` only AFTER the rules that own the `acesso` field are live in that project.**
   Those rules make the field server-only and read it: a stamped record needs the Mensagens
   read permission on top of the Arquivos one (`packages/rules-gen/README.md`, Read guards).
   Until they are live, the stamp has no rule of its own and nothing reads it, so applying
   earlier gains nothing.

3. **Dry-run again right before applying**, and compare with step 1. The stamp list is computed
   by the run that writes it, never taken from an older log.

4. **Apply.**

   ```bash
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id> --apply
   ```

5. **Run it again after that deploy, and again later.** The inbox composer reuses an existing
   record when the same bytes are uploaded again, so a new message can point at an old, unmarked
   record. Each run stamps only what appeared since; a run with nothing new writes nothing.

### Verification

- Re-run the dry-run: **L1 must be 0**, and `ja-marcado` must equal the `change` rows logged so
  far. A higher `ja-marcado` means a stamp landed with no `change` row: see
  [Rollback](#rollback).
- `stamped AND named by a product` must be 0.
- Every `change` row of the `--apply` log is one stamped document. The run wrote nothing else,
  except a stamp whose acknowledgement was lost (see [Rollback](#rollback)).
- With a user who has the product permissions only, the product screens show the same photos as
  before.

### Rollback

```bash
# what it would undo
pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id> \
  --revert out/<stamp>-arquivo-acesso.jsonl

# undo it
pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id> \
  --revert out/<stamp>-arquivo-acesso.jsonl --apply
```

`--revert` removes the field from the documents that log lists as stamped, and only where the
stamp is still there. A dry-run log is refused: nothing was written by that run. A record that
has no stamp any more, or that is gone, is skipped and never recreated. After a revert, the next
`--apply` stamps those records again unless what points at them changed.

`--revert` undoes only the rows logged as `change`. A stamp can be in the database without one,
when the commit lands and its acknowledgement is lost:

- The Admin SDK retries the commit by itself. The retry carries the old `lastUpdateTime`, so it
  fails the guard, and the re-read finds the record stamped. The row is a `skip` with
  `reason: "reclassificado:ja-marcado"`, the same row as for a stamp another run wrote. The log
  cannot tell the two apart. On the last attempt (the third) there is no re-read, so the row is
  a `skip` with `reason: "changed-since-read"`.
- The write is rejected (the retries ran out, or the error is one the SDK does not retry). The
  run stops with an error and the record gets no row at all. The next run counts it as
  `ja-marcado`.

Both are rare. Before a rollback, read the `reclassificado:ja-marcado` and `changed-since-read`
rows of the `--apply` log: each may be a stamp that same run wrote. To undo one, use the
one-record log described below. Its row must be a `change` row (`kind: "change"`,
`path: "arquivos/<id>"`, `field: "acesso"`, `to: "mensagem"`), because `--revert` does not read
`skip` rows. After a run that ended with an error, run the dry-run and compare its `ja-marcado`
count with the `change` rows logged so far, as under [Verification](#verification). The
difference is the number of stamps that have no row, as long as no stamped record was deleted
and no stamp was reverted in between.

**Pass only a log written for the same project.** Ids are content hashes and staging is a copy
of production, so the same id exists in both. The first row of every log names the project the
run read, and `--revert` refuses a log whose row names another project. To undo one record, pass
a log holding that first row and the record's `change` row. A log with no project row is
accepted with a warning; check by hand that it belongs to the project.

## Writes and races

Root `CLAUDE.md` rule 7, **tier 1**. The stamp is decided from the document the walk read, so each
write is `update({ acesso: 'mensagem' }, { lastUpdateTime })` with that snapshot's `updateTime`.

- A lost precondition **re-reads** the document and **re-decides**. If the record still calls for
  the stamp, the write is retried with the new `updateTime` (three attempts). If not, it is
  logged as `reclassificado:<verdict>`.
- A document that vanished is `deleted`: skipped, never recreated (`update` does not create).
- Any other error stops the run, after the stamps the run saw land are logged. A stamp whose
  acknowledgement was lost can be in the database with no `change` row (see
  [Rollback](#rollback)). The run is idempotent, so the answer is to run it again.

⚠️ The reference sets are a point-in-time reading. A product reference added after the owner
walks is not seen by that run; the precondition guards the arquivo document, not the documents
that name it. What the app can do to a legacy record:

- An upload never attaches one: uploads create `<ownerId>_<hash>` ids. Duplicating a product
  copies refs that were already counted.
- **Archiving** a gallery photo moves its refs from `fotos` to a `fotosReferencia` document, and
  **restoring** it moves them back. That is why `fotosReferencia` is read both before and after
  the owner walks: a photo that moves once during those walks is in one of the two readings.
- A photo that moves **twice** during those walks (archived and restored again within about a
  minute) can still be missed.

So run `--apply` at a time when nobody is editing products, if you can. If a record is missed
anyway and a message also names it, the next dry-run lists it under
`stamped AND named by a product`, and `--revert` fixes it.

## The log

`out/<stamp>-arquivo-acesso[-dryrun].jsonl`, and `out/<stamp>-arquivo-acesso-revert[-dryrun].jsonl`
for `--revert`. It never holds a download token: a row carries the folder and the decoded object
name.

| Row                                                                         | Meaning                                                          |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `skip`, `path: "(execucao)"`, `reason: "projeto"` (the first row)           | the project the run read; `--revert` checks it                   |
| `change`, `field: "acesso"`, `to: "mensagem"`                               | stamped (or, in a dry-run, to be stamped)                        |
| `skip`, `reason: "G-a:restrito+produto"`                                    | gate G-a, one row per record                                     |
| `skip`, `reason: "G-b:dono-com-id-de-mensagem"`                             | gate G-b, one row per owner                                      |
| `skip`, `reason: "compartilhado"` / `"sem-referencia"`                      | L2 / L3, one row per record                                      |
| `skip`, `reason: "ja-marcado+produto"`                                      | stamped and named by a product                                   |
| `skip`, `reason: "ref-so-tolerante"` / `"ref-ilegivel"`                     | a product ref only the lenient reader, or no reader, understood  |
| `skip`, `reason: "ref-fora-do-padrao"`                                      | a message media ref in neither encoding                          |
| `skip`, `reason: "id-de-mensagem-nao-reconhecido:<verdict>"`                | a `wa_…` / `chat_<128 hex>` id the classifier does not recognise |
| `skip`, `reason: "deleted"` / `"reclassificado:…"` / `"changed-since-read"` | a stamp the run did not see land, and why                        |
| `skip`, `path: "(relatorio)"`, `reason: "resumo"`                           | the whole report                                                 |

`produto`, `produto-por-forma`, plain `restrito-por-regra` and `ja-marcado` are counted, not
listed: after the first pass they are almost every document. A record with an unrecognised
message id gets its row above **besides** the row of its verdict, so it can appear twice. A
`reclassificado:ja-marcado` row may be a stamp this same run wrote: see [Rollback](#rollback).

## Limits

- A legacy record referenced only from a collection this script does not walk shows up as
  `sem-referencia` and is never stamped. The walks cover `mensagem`, the pending copies,
  `produtos`, `tabMedi` and `fotosReferencia`.
- A `sem-referencia` record in a folder the orphan sweeps do not govern (`media`, none, a
  three-segment `whatsapp/…`) is not removed by them either. L3 is the list to decide on.
- The stamp is a field on the `arquivos` document. It does not move or change the Storage object.
- The log holds the stamps a run saw land, not every stamp that landed. A stamp whose
  acknowledgement was lost has no `change` row, so `--revert` does not undo it. When its write
  was rejected no row names the record, and the dry-run counts `ja-marcado` without listing it:
  the comparison under [Verification](#verification) says how many, not which.
