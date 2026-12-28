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

Nothing here reads a whole document, and no query is issued per record. On Firestore Enterprise
an unindexed query scans, so each walk names the index it rides:

| Walk                                    | Shape                                                                         | Index                                                 | Documents read (2026-12-08 copy) |
| --------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------- |
| `produtos`                              | by key, projected to `fotos, videos, anexos, fotosArquivosIds`                | `produtos` `__name__` (declared)                      | ~39,000                          |
| `tabMedi`                               | same                                                                          | `tabMedi` `__name__` (declared)                       | small                            |
| `fotosReferencia` (group)               | **one** unsorted pipeline read, limit 50,000                                  | none needed                                           | its size (new, small)            |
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
  page. So it is read once, unsorted, with a limit. Above 50,000 documents the script **stops**
  instead of deciding on part of the set.
- The pending copies are read as a string range over the `mensagens` group's `arquivoId` index.
  Pages are cut by value, so a run of copies sharing one id may be cut short. That is fine: only
  the set of ids is collected.

⚠️ **Not measured on a live project.** The key walks are the shapes
`scripts/check-key-walks.mjs` already proves. The `arquivoId` range and the unsorted
`fotosReferencia` read were verified against an in-memory fake only. On the first run, compare
the time and the billed reads with the table above.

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
| lenient-only refs          | product refs only the lenient reader understood                                               | ideally 0                  |
| unknown message refs       | message media refs in neither encoding                                                        | **0**, or read the rows    |
| stamped and product        | `ja-marcado` records a product names (candidates for `--revert`)                              | **0**                      |
| id shape × folder × object | every combination of id shape, first `filepath` segment and object prefix from `url`          | read it for unknown shapes |

**G-a** matters because such a record is classified as message media by id or folder, whatever
the stamp does. If it is not 0, do not ship anything that depends on the classifier until each id
is understood.

**G-b** matters because owner media ids are `<ownerId>_<hash>`: an owner called `chat` or `wa`
produces ids with the shape of message media ids.

The id shapes are `wa_`, `chat_<128hex>`, `64hex`, `128hex`, `<dono>_<hash>` and `outro`. Ids are
not assumed to be hashes. The object prefix is decoded from `url`, never rebuilt from `filepath`
and `filename`, because legacy object names carry a `media/` prefix those fields do not.

## Runbook

1. **Dry-run first, and read the gates.**

   ```bash
   pnpm --filter @delfrance/migrations migrate:arquivo-acesso --project <project-id>
   ```

   Keep the log. G-a and G-b must be 0. Note L1, L2 and L3.

2. **`--apply` only AFTER the rules that own the `acesso` field are live in that project.**
   Those rules make the field server-only. Until they are live, the stamp has no rule of its own
   and nothing reads it, so applying earlier gains nothing.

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

- Re-run the dry-run: **L1 must be 0**, and `ja-marcado` must equal the stamps logged so far.
- `stamped AND named by a product` must be 0.
- Every `change` row of the `--apply` log is one stamped document. Nothing else was written.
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
stamp is still there. To undo one record, pass a log holding only its row. A dry-run log is
refused: nothing was written by that run. A record that has no stamp any more, or that is gone, is
skipped and never recreated. After a revert, the next `--apply` stamps those records again unless
what points at them changed.

## Writes and races

Root `CLAUDE.md` rule 7, **tier 1**. The stamp is decided from the document the walk read, so each
write is `update({ acesso: 'mensagem' }, { lastUpdateTime })` with that snapshot's `updateTime`.

- A lost precondition **re-reads** the document and **re-decides**. If the record still calls for
  the stamp, the write is retried with the new `updateTime` (three attempts). If not, it is
  logged as `reclassificado:<verdict>`.
- A document that vanished is `deleted`: skipped, never recreated (`update` does not create).
- Any other error stops the run, after the stamps that landed are logged. The run is idempotent,
  so the answer is to run it again.

⚠️ The reference sets are a point-in-time reading. A product reference added after the owner
walks is not seen by that run; the precondition guards the arquivo document, not the documents
that name it. The app cannot attach an existing legacy record to a product (uploads create
`<ownerId>_<hash>` ids), and duplicating a product copies refs that were already counted. If it
happens anyway, the next dry-run lists the record under `stamped AND named by a product`, and
`--revert` fixes it.

## The log

`out/<stamp>-arquivo-acesso[-dryrun].jsonl`, and `out/<stamp>-arquivo-acesso-revert[-dryrun].jsonl`
for `--revert`. It never holds a download token: a row carries the folder and the decoded object
name.

| Row                                                                         | Meaning                                                         |
| --------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `change`, `field: "acesso"`, `to: "mensagem"`                               | stamped (or, in a dry-run, to be stamped)                       |
| `skip`, `reason: "G-a:restrito+produto"`                                    | gate G-a, one row per record                                    |
| `skip`, `reason: "G-b:dono-com-id-de-mensagem"`                             | gate G-b, one row per owner                                     |
| `skip`, `reason: "compartilhado"` / `"sem-referencia"`                      | L2 / L3, one row per record                                     |
| `skip`, `reason: "ja-marcado+produto"`                                      | stamped and named by a product                                  |
| `skip`, `reason: "ref-so-tolerante"` / `"ref-ilegivel"`                     | a product ref only the lenient reader, or no reader, understood |
| `skip`, `reason: "ref-fora-do-padrao"`                                      | a message media ref in neither encoding                         |
| `skip`, `reason: "deleted"` / `"reclassificado:…"` / `"changed-since-read"` | a stamp that did not land, and why                              |
| `skip`, `path: "(relatorio)"`, `reason: "resumo"`                           | the whole report                                                |

`produto`, `produto-por-forma`, plain `restrito-por-regra` and `ja-marcado` are counted, not
listed: after the first pass they are almost every document.

## Limits

- A legacy record referenced only from a collection this script does not walk shows up as
  `sem-referencia` and is never stamped. The walks cover `mensagem`, the pending copies,
  `produtos`, `tabMedi` and `fotosReferencia`.
- A `sem-referencia` record in a folder the orphan sweeps do not govern (`media`, none, a
  three-segment `whatsapp/…`) is not removed by them either. L3 is the list to decide on.
- The stamp is a field on the `arquivos` document. It does not move or change the Storage object.
