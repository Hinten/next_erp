# Migration: legacy CC-es `nfev4/{n}/cce` → `nfev4/{n}/cartacorrecao`

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-cce-cartacorrecao/` (`transform.ts` holds the decision and its
reasoning, `migrate.ts` the I/O). The window step is issue #1681, linked from
the cutover runbook #1208.

## Why

The legacy Flutter app stores every Carta de Correção at
`pedidos/{p}/nfev4/{n}/cce/{id}`
(`.old/packages/pedido_nfe/lib/src/models.dart`, `CartaDeCorrecao`). The text
is in `justificativa`, and the document has **no** `nSeqEvento`, `nProt` or
`dhRegEvento` field: Flutter computed the sequence at send time and never stored
it, so all three live only inside `xml_enviado` / `xml_retorno`.

The port reads a different collection, `…/nfev4/{n}/cartacorrecao`, with the
text in `xCorrecao` (`packages/schemas/src/cartaCorrecao.ts`). Nothing reads
`cce`. Without this pass, after the cutover:

- the CC-e history of every legacy NF-e is invisible (audit, reprint);
- the next CC-e on such an NF-e lands on a sequence SEFAZ already holds. The
  app sends the highest sequence any of its records may hold, plus one
  (`proximaSequenciaCce` in `@delfrance/schemas`, #1676). With no records that
  is 1, which SEFAZ holds, so the answer is cStat 573. Since #1676 the app
  recovers from it with a consSit and answers 422 `CCE_SEQUENCIA_OCUPADA`
  naming SEFAZ's max — but every legacy NF-e would cost a rejected event, a
  consSit and an operator round-trip, and its history would still be empty.

## What it changes

For each `pedidos/{p}/nfev4/{n}/cce/{id}`, it writes
`pedidos/{p}/nfev4/{n}/cartacorrecao/{id}`, with the **same doc id**, as one
whole-document `set`.

| Written field                                        | From                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `nSeqEvento`                                         | `<nSeqEvento>` of the signed event in `xml_enviado`                                  |
| `xCorrecao`                                          | `<xCorrecao>` of that event — the **registered** text (see below)                    |
| `cStat`, `xMotivo`, `nProt`                          | the single `<retEvento>` in `xml_retorno`; else the lote's; else the stored fields   |
| `estado`                                             | from the reply, **never** from the legacy `estado` (table below)                     |
| `xml_enviado`, `xml_retorno`                         | verbatim (`''` → `null`)                                                             |
| `error`                                              | the legacy `error`, or `null`                                                        |
| `timestamp`, `ultima_modificacao`                    | the legacy `timestamp` (an int in ms); if missing, the source document's create time |
| every other field (`tpEmis`, `retries`, `envios`, …) | `null` — "written before that field existed"                                         |

| `xml_retorno` says                    | `estado` written | `cStat` written     | SEFAZ may hold its number?                  |
| ------------------------------------- | ---------------- | ------------------- | ------------------------------------------- |
| one `retEvento`, cStat **135**        | `concluido`      | `135`               | yes (`registrada`)                          |
| one `retEvento`, cStat **136**        | `concluido`      | `136`               | yes (`registrada`)                          |
| one `retEvento`, cStat **573**        | `error`          | `573`               | yes (`ocupada`)                             |
| one `retEvento`, any other cStat      | `error`          | the event's         | no (`livre`) — unless it carries an `nProt` |
| no `retEvento` (lote-level rejection) | `error`          | the lote's          | no (`livre`)                                |
| more than one `retEvento`             | `error`          | `null` (no verdict) | yes (`ocupada`)                             |
| nothing (the send threw)              | `error`          | as stored (`null`)  | yes (`ocupada`)                             |

The last column is **not decided by this script**: it is the app's own
`ocupaSequencia` (`@delfrance/schemas`) applied to the written record, so the
script's summary and the app agree by construction. A multi-event reply gets
no `cStat` on purpose: the lote's 128 is not a verdict on our event, and stored
as one it would read as a rejection that frees the number.

Two of these are **decisions (Lucas, 2026-12-02)**, not parity with Flutter:

- **A 136 is written `concluido`.** Flutter stored it as `error`, but SEFAZ did
  register the event. The port's own state for a 136, `aguardandoVinculo`, is
  **never** written: the NF-e sweep takes every such record and **re-sends it
  to SEFAZ**. `cStat` stays `'136'`.
- **`xCorrecao` is the registered text**, not `justificativa`. Flutter sent a
  sanitized copy (accents stripped, restricted characters removed), and that
  copy is what SEFAZ holds and what the new app also stores on a fresh send.
  In the 2022–23 builds Flutter escaped the text twice, so SEFAZ registered a
  literal `&quot;`; the record keeps that literal. `justificativa` is used only
  when the registered text breaks the 15–1000 bound.

It never writes these. Each is a `skip` line naming the source path:

| `reason`             | What it is                                                              |
| -------------------- | ----------------------------------------------------------------------- |
| `sem-xml`            | never sent: stuck at `iniciado`, or the setup threw before the send     |
| `ilegivel`           | an XML the shared NF-e parser cannot read                               |
| `nao-cce`            | the signed event is not a CC-e (`tpEvento` ≠ 110110)                    |
| `retorno-divergente` | the reply names another sequence or NF-e than the event — never guessed |
| `xcorrecao-invalido` | neither text fits 15–1000 characters                                    |
| `fora-do-schema`     | the built record fails `cartaCorrecaoSchema` (should not happen)        |
| `fora-do-escopo`     | a `cce` collection anywhere other than `pedidos/{p}/nfev4/{n}`          |

Records that **are** written can carry a warning, as a `skip` line with
`field: "aviso"` on the target path. Nothing is changed by it:
`homologacao` (registered with `tpAmb=2`), `sem-nprot`,
`estado-legado-divergente` (Flutter's `estado` disagrees with the reply),
`xcorrecao-do-justificativa` and `timestamp-ausente`.

### The sequence audit

After the walk, it computes each NF-e's next sequence exactly as the app will
— `proximaSequenciaCce` over the imported records, a max, so a gap or a
duplicate in the legacy corpus is harmless. Every NF-e whose next CC-e may not
go through cleanly is a `skip` line with `field: "nSeqEvento"` on the NF-e
path. Its `value` is `{ proxima, invisiveis }` and its `reason` is one or both
of:

- `invisivel`: a CC-e this pass **refused** may still hold a sequence at or
  above `proxima` (or one it could not read, listed as `null`). The app never
  sees it, so its first CC-e on that NF-e may answer 573 — which the app then
  resolves with one consSit (#1676). A refused document "may hold" unless it
  was never sent (`sem-xml`, not recorded as registered) or Flutter stored a
  rejection for it.
- `esgotada`: `proxima` is past 20, SEFAZ's limit (GA03). The app refuses any
  new CC-e on that NF-e.

The audit **reports only**. Who really holds a sequence is a question for SEFAZ
(a consSit), not for this data.

The legacy `cce` documents are **left in place**. Nothing reads them after this
pass, and an NF-e delete removes them with the rest of its subtree.

## When — the timing is load-bearing

**ADR 0013 Phase 2, after the Firestore import, and BEFORE operators can issue a
CC-e from the new app.**

- **Not earlier.** The legacy app keeps writing `cce` until the window switches
  it off, so a run before the freeze misses every CC-e issued afterwards. The
  authoritative run is the one inside the window; the script is idempotent, so
  rehearsals are safe.
- **Not after operators are in.** A CC-e sent on a legacy NF-e before this pass
  sees no records, sends sequence 1, and gets 573.
- **The functions deploy does not constrain it.** No trigger listens to writes on
  `cartacorrecao`, and the sweep only reads `aguardandoVinculo` records, which
  this pass never writes.
- **Prerequisite: the `cce` key index.** The walk pages `collectionGroup('cce')`
  by document key. Its `cce (COLLECTION_GROUP) __name__ ASC` index is in
  `firestore.indexes.json` (`key-walks.json`), so the window's index deploy
  carries it. It must be READY on the target before the run; run
  `scripts/check-key-walks.mjs --project <id>` to confirm. It is migration-only
  and is removed after the cutover with the rest (#1896).

## How to run

**Rehearse on `migracacao-teste`, not staging.** Staging is seeded from
`tools/test-fixtures`, which seeds no CC-e, so a staging run only ever reports 0
documents. `migracacao-teste` holds the 2026-11-26 copy of the production corpus.

```bash
# 1. Census: counts per verdict and the sequence audit. Never reads a target, never writes.
pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id> --report-only

# 2. Dry-run: every intended write, refusal, warning and audit line in out/<stamp>-cce-cartacorrecao-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id>

# 3. Write.
pnpm --filter @delfrance/migrations migrate:cce-cartacorrecao --project <id> --apply
```

**Cost.** One key-ordered walk of the `cce` group, 100 documents per page (each
carries two XMLs), plus one `getAll` of the targets per page. Writes are batched
`set`s, 400 per commit.

## Verify

1. Re-run step 2. It must plan **0 changes**; that is the idempotence check. The
   `skip` lines repeat — they are the review list, not changes.
2. Per NF-e, the number of `cartacorrecao` records with a legacy doc id equals
   its `cce` count minus its refusals.
3. Open an NF-e with a known CC-e at `/pedidos/<id>/nfe/<nfeId>/carta-correcao`.
   The history lists it with "nº seq", the protocol, and the registered text, and
   "Baixar PDF" prints it.
4. Read every audit line before `--apply` in production:
   `jq 'select(.field=="nSeqEvento")' out/<file>.jsonl`. An `invisivel` NF-e
   may answer its next CC-e with one 573 (recovered by a consSit); an
   `esgotada` one cannot take another CC-e. Read the refusals too:
   `jq 'select(.kind=="skip" and .field=="cce")' out/<file>.jsonl`.

## Rollback

Every target is new on the first run (`cartacorrecao (criar)`), and the source
`cce` documents are untouched. Rolling back means deleting the
`cartacorrecao/{id}` documents named in the `change` lines. A
`cartacorrecao (regravar)` line carries the previous record in `from`.
