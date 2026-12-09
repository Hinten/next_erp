# `conversa-cliente-outer-ref` — one identity field for the chat inbox

Backfills `chat/{id}.clienteOuterRef` from `usarioOuterRef`, so the inbox's
**Cliente** filter can be a single equality on one field.

**WhatsApp é excluído desta passagem desde #1084.** Use
`migrate:whatsapp-contato-cliente`, que também registra identidades, consolida
histórico e preserva links. Esta passagem continua atendendo os outros canais;
duas migrações não devem decidir o cliente de uma mesma conversa WhatsApp.

```bash
# pre-flight — counts every verdict, logs no per-doc lines, writes nothing
pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref --project <project-id> --report-only

# dry-run (default) — logs every doc it WOULD touch, writes nothing
pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref --project <project-id>

# write — --escritas is optional (default 96, allowed 1–256)
pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref --project <project-id> --apply [--escritas 96]
```

`--report-only` is the pass to run **first**. A dry-run enumerates documents; the
numbers that decide anything are how many land on **`sem-cliente`** and
**`ambiguo`** — the latter needs a human _before_ an `--apply` run, not after it.

## Why it exists

A Firestore `==` cannot OR two fields. Every Mercado Livre importer writes
`clienteOuterRef` (#768); WhatsApp writes it as of #1159; the legacy corpus
carries only `usarioOuterRef`. While both populations exist, filtering the inbox
by a customer silently returns a _subset_ of their threads — which looks like
"this customer has not written much", not like a bug.

This pass converges the stored data so the read side can be one equality forever
(#1159, #1160).

## ⚠️ Read this before scheduling the run

**Inside the cutover window, ordered between two other steps:**

| #   | step                                                             | why the order matters                                                                     |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1   | legacy data import                                               | the corpus has to exist before it can be mapped                                           |
| 2   | **this pass**                                                    |                                                                                           |
| 3   | `chat(clienteOuterRef, ultima_modificacao)` index deploy (#1160) |                                                                                           |
| 4   | `apps/web` deploy carrying the new filter                        | before this, an operator filtering by customer sees a correct-looking but half-empty list |

The pass is idempotent, so an early run is not _harmful_ — it is simply not
finished. The legacy app is the sole live writer on the source project until the
window switches it off, so the authoritative run is the one inside the window.

**This writes data only, and only where the field is ABSENT.** It never
overwrites a `clienteOuterRef` a live writer already set, and no reader is
narrowed: `useClienteLink`'s `usarioOuterRef` fallback stays exactly as it is.
That fallback is what keeps `sem-cliente` and `ambiguo` conversas usable, since
they will still have no cliente ref when this finishes.

## The verdicts

| verdict          | meaning                                                        | action                                            |
| ---------------- | -------------------------------------------------------------- | ------------------------------------------------- |
| `ja-normalizado` | `clienteOuterRef` already set                                  | never written — this is what makes a re-run cheap |
| `sem-usuario`    | anonymous conversa, nothing to map from                        | skipped, counted                                  |
| `resolvido`      | exactly one cliente claims the usuario                         | **written**                                       |
| `sem-cliente`    | no cliente carries that `userCliente`                          | reported, left untouched                          |
| `ambiguo`        | two or more clientes claim it                                  | reported, left untouched                          |
| `ref-invalida`   | `usarioOuterRef` does not name a ROOT `usuarios` or `user` doc | reported, left untouched                          |

**`ambiguo` above zero is a finding, not a nuisance.** It means duplicated cliente
identities exist in the corpus — the condition #1067 exists to prevent. Picking
the lower doc id would hide a real defect behind a coin flip, and merging clientes
is a human decision, never a side effect of a backfill. Resolve those first, then
re-run; they become `resolvido` once one claimant remains.

⚠️ **To enumerate them, use the DRY-RUN, not the report.** `--report-only` writes
no JSONL and prints at most 20 (labelled `amostra`), so it cannot list the
twenty-first. The dry-run logs every one:

```bash
pnpm --filter @delfrance/migrations migrate:conversa-cliente-outer-ref --project <project-id>
grep '"kind":"skip"' tools/migrations/out/*-conversa-cliente-outer-ref-*-dryrun.jsonl
```

Each `skip` line carries the conversa path, the usuario id and every claiming
cliente id.

**`sem-cliente`** is usually benign — a contact that was never paired, or whose
cliente was deleted. Writing a ref derived from the uid would aim the filter at a
`clientes` doc that does not exist, which is strictly worse than the absent field
the UI already handles.

## Legacy `user` refs

The legacy Flutter app kept its users in **`user`**, not `usuarios`
(`.old/packages/user/lib/src/models.dart`: `USUARIO_COLLECTION = 'user'`). So in
the imported corpus **both** sides of the join name `user`:

- `chat.usarioOuterRef` is an `OuterRefField` → `documents/user/<uid>`;
- `clientes.userCliente` is an `OuterRefField` to the same model →
  `documents/user/<uid>`, or the bare `user/<uid>` where the legacy chat wrote
  `user.docId?.path`.

`migrate:acesso-legado` copies every `user/<uid>` to `usuarios/<uid>` **under the
same uid**, so the pass folds `user/X`, `usuarios/X`, with or without
`documents/` or a leading `/`, to the one uid `X`, on both sides. A
subcollection doc (`clientes/c1/user/X`), any other collection, a bare id and a
relative uid (`user/.`, `user/..`) stay `ref-invalida`. Case is not folded. The
fold is the shared `usuarioIdDaRef` from `@delfrance/schemas`, the same reader
the `/chat` cliente link uses, so the two cannot disagree on who a ref names.
`transform.test.ts` pins both halves.

**The uid is trusted: the pass never reads `usuarios` or `user`.** It writes a
`clientes` ref. The evidence for that link is that the conversa and the cliente
name the same uid, and a `usuarios` doc adds nothing to that equality. Checking
for one would cost a third scan, and it would tie the pass to `acesso-legado`
having run first, with a missing doc hidden as `sem-cliente`. The legacy app
joined the two the same way (`usarioOuterRef__path__whereIn(userCliente)`), and
`migrate:whatsapp-contato-cliente` makes the same call.

**`outer-ref-formato` does not cover this.** It normalizes the prefix
(`user/X` → `documents/user/X`), never the collection a ref points at. It may run
before or after this pass: both prefixes fold here.

### Expected rehearsal counts (`migracacao-teste`)

The first `--report-only` (2026-12-04), from before this fold, mapped nothing:

```
clientes indexados: 130575 doc(s) → 0 usuario(s) referenciado(s)
chat: 18643 conversa(s)
  whatsapp-passe-especifico    10719
  ref-invalida                  7924   usarioOuterRef aponta para "user", não "usuarios"
```

With the fold, the uid count should be well above zero. The **7,924** should split
into `resolvido` / `sem-cliente` / `ambiguo`, with `ref-invalida` near **0**:
any that remain now name something other than a root user doc, and are a real
finding. `whatsapp-passe-especifico` must stay at **10,719**, because that routing
reads `origem` only.

The live `/chat` fallback had the same blind spot: `useClienteLink` queried the
`usuarios` spellings only, so a legacy thread with no `clienteOuterRef` read
"not found" and **Criar cliente** created a duplicate. The `apps/web` half of
#1173 fixed it with the same fold: `clienteUserRefCandidates` now queries all four
stored spellings, and the prefill writes `documents/usuarios/<uid>`.

## Verification

The second pass **is** the verification. After `--apply`, run `--report-only`
again:

- `resolvido` must be **0** — everything mappable was mapped.
- `sem-cliente` / `ambiguo` / `ref-invalida` must be **unchanged** — those are
  reported, never written, so they cannot move on their own.
- any **conflito** count from the `--apply` run should be **0** on the re-run:
  a conflito means another writer set `clienteOuterRef` between the read and the
  write, so the pass left it alone. Re-running re-evaluates it against the
  current value and it lands on `ja-normalizado`.
- `ja-normalizado` must have grown by exactly the previous `resolvido` count.

Then spot-check in the app: open `/chat`, filter by a customer who has both a
WhatsApp thread and a Mercado Livre thread, and confirm both appear.

## Cost

One root-collection scan of `clientes` to build the uid index, then one of
`chat`. Firestore Enterprise bills **data scanned**, so the index is built once
in memory rather than issuing a `where('userCliente','in',…)` per conversa —
that would be one query per document against a collection this pass reads in full
anyway.

Both scans page by document key and ride the **declared** key indexes
`clientes(__name__ ASC)` and `chat(__name__ ASC)` (#1895, listed in
`key-walks.json`). Enterprise has no implicit key index: without one every page
re-scans the whole collection (#1895 measured 1,665 index rows read per page of
300 on `pedidos`). Those key indexes are the only ones this needs. A `where`
could not narrow the `chat` scan either: the documents needing a change are the
ones where a field is **missing**, and Firestore cannot query for the absence of
a field.

Both walks are **projected** to the fields the pass reads: `clientes` to
`userCliente`, `chat` to `origem`, `clienteOuterRef` and `usarioOuterRef`. A
conversa carries `mensagensId` / `mensagensIdMap`, which grow with the thread,
so whole-document pages can be far larger than the three scalars the decision
needs. The projection does not change which index serves the walk. Read units are
the same or lower (not measured); the certain saving is transfer and decode time
per page. `migrate.test.ts` pins that every field the decision reads is in the
projection — a missing `clienteOuterRef` would read as "not yet normalized" and
turn `ja-normalizado` into an overwrite.

**Wall time inside the freeze.** Each `resolvido` conversa is one guarded
update (`lastUpdateTime` precondition — rule 7 tier 1), which cannot be batched
without letting one stale document fail the rest. The JSONL is written per page
in document order after that page's writes settle; if a write faults, every
write that landed is logged first, then the run aborts (re-run it — it is
idempotent).

**Measured, first version (2026-12, `migracacao-teste`, from a laptop):**
`--apply` took **3 min 55 s** for 1,580 writes. That version wrote 16 at a time
per page and read the next page only after. At the ≈0.25 s guarded round trip
measured on the same copy, the writes were only ≈25 s of it (1,580 ÷ 16 × 0.25 s);
the rest is the two reads — the `clientes` index and the `chat` walk.

**Now:** the `chat` walk goes through `caminharEscrevendo` (`src/caminhada.ts`,
#2303): the next page is read while this page's writes run, and one pool of
`--escritas` writes (default 96, once 16) serves every page. The writes now hide
under the reads: expect `--apply` ≈ the dry-run time, ≈3.5 min on the rehearsal
copy (`max(T_dry, R × L / escritas)` with R the `resolvido` count
`--report-only` prints, L ≈ 0.25 s). This pass gains little; it moved so every
in-window walk shares one mechanism and one progress line
(`[conversa-cliente-outer-ref] … escritas/s …`, every 20 pages, then a closing
`tempo da caminhada` line).
