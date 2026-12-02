# Audit: `integracao` docs without a usable `nome` (`2026-12-integracao-nome-audit`)

A read-only census of every `integracao` document, per `tipo`, sorted into five
buckets by what its `nome` holds. It writes nothing and has no `--apply` path.

It is the count that [#1957](https://github.com/Hinten/next_erp/issues/1957)
step 2 asks for: after the Firestore import, no Loja Integrada conta (`tipo` 3)
may lack the `nome` field. Its place in the cutover is the matching row of
[#1208](https://github.com/Hinten/next_erp/issues/1208).

## Why a missing `nome` matters

Every enumeration of contas orders by `nome`, and a classic Firestore `orderBy`
**drops every document that lacks the ordered field**. Nothing fails; the conta
is simply not there. For Loja Integrada that query is `listarContasLojaIntegrada`
(`apps/loja-integrada/lib/lojaIntegrada/core/contas.ts`), so a conta without
`nome` is invisible to:

- the order poller;
- the token-expiry sweep, whose pass (b) would then close the conta's open rows
  as `conta-removida`;
- the wrong-store guard on a token save;
- the stock trigger's depósito map and the price trigger's tabela map;
- the daily reconcile.

Amazon (`tipo` 8) enumerates the same way (`listarContasAmazon`,
`apps/amazon/lib/amazon/core/contas.ts`), and the web's conta list for every
channel uses the same `(tipo, nome)` order (`integracaoMeta.defaultQuery`). So
the census covers every `tipo`, and prints a line for Amazon beside the #1957
gate.

Both `contas.ts` headers chose this on purpose: a data check at the cutover,
not a second, unordered query in the app.

## Why the expected answer is 0

The legacy Flutter model declares `nome` as a required, non-nullable string
(`canal_de_vendas` package, `Integracao`). Its `toJson` always writes the field,
its `fromJson` throws on a document without one, and its conta form rejects a
blank name. No legacy server code writes `integracao` at all. So a conta without
`nome` can only come from a hand edit in the console. The census confirms that
on the real data instead of assuming it.

## The buckets

| bucket      | stored `nome`                        | visible in the lists? | what breaks                                  |
| ----------- | ------------------------------------ | --------------------- | -------------------------------------------- |
| `ok`        | a non-empty string                   | yes                   | nothing                                      |
| `ausente`   | **no `nome` key**                    | **no**                | everything listed above (**the #1957 gate**) |
| `nulo`      | `null`                               | yes                   | the form will not save it; `int_frete` sync  |
| `vazio`     | `''` exactly                         | yes                   | the form will not save it; `int_frete` sync  |
| `nao-texto` | any other value (a number, a map, …) | yes                   | the form will not save it; `int_frete` sync  |

- Only `ausente` hides a conta: `orderBy` keeps a document whose field exists,
  whatever it holds.
- The other three fail `integracaoSchema.nome` (`z.string().min(1).max(255)`),
  and the shared `int_frete` sync treats them as a missing name, so a conta
  without a freight doc comes out `incompleto` in the adoption pass.
- `' '` is `ok`: the schema's `min(1)` does not trim, and neither does this
  census.
- A document with no numeric `tipo` is counted under `desconhecido`.

## What it reads, and what it never logs

The walk pages `integracao` by document key on the declared index
`integracao (__name__ ASC)` (`key-walks.json`), **projected to `tipo` and
`nome`**. So the legacy `token_id` credential that some of these documents still
carry ([`li-token-legado.README.md`](li-token-legado.README.md)) never enters
the process. The collection holds a few dozen documents, so the cost is a
handful of reads.

A JSONL row names the document, its `tipo` and its bucket. It never carries the
stored value:

```json
{
  "kind": "skip",
  "path": "integracao/<doc-id>",
  "field": "nome",
  "value": { "tipo": 3, "bucket": "ausente" },
  "reason": "nome-ausente"
}
```

`reason` is `nome-ausente` for the bucket that hides a conta and `nome-invalido`
for the other three.

## Running it

`--project` is required and matched against the service account. Every command
below is run by a person; agents never run it against any project.

1. **Count.** Prints the table and the two gate lines, and logs no per-document
   rows.

   ```bash
   pnpm --filter @delfrance/migrations audit:integracao-nome --project <new-project-id> --report-only
   ```

   The line that gates #1957:

   ```text
   GATE #1957 — tipo 3 (Loja Integrada) sem campo nome: 0 (deve ser 0)
   ```

2. **Only if a count is not 0: list the documents.** The default mode writes one
   row per document that is not `ok` to a timestamped `-dryrun` JSONL under
   `tools/migrations/out/`.

   ```bash
   pnpm --filter @delfrance/migrations audit:integracao-nome --project <new-project-id>
   ```

3. **Fix by hand.** For each listed `integracao/<doc-id>`, open it in the
   Firebase console (database `default`) and set `nome` to the store's real name,
   as a **string**. Nobody but the operator knows that name, which is why the
   census has no `--apply` that would invent one. Then repeat step 1 until both
   gate lines read 0.

   Fix `nulo`, `vazio` and `nao-texto` rows the same way. They do not gate the
   channel, but each one leaves a conta that cannot be saved from the web.

`--apply` is refused with an error, so nobody can believe it wrote something.

## When

1. **Rehearse on the throwaway rehearsal project**, the full copy of legacy
   production. **Not on staging**: every staging conta was written through this
   app's schema, which requires `nome`, so staging always reads 0 and proves
   nothing about the legacy corpus.
2. **In the window (ADR 0013 Phase 2)**, on the **new** project:
   - **after** the `integracao` import, because an earlier run is superseded by
     the legacy app's later writes;
   - **before** the Loja Integrada `int_frete` adoption pass
     ([#1960](https://github.com/Hinten/next_erp/issues/1960)), so a name fixed by
     hand is the one the adoption pass mirrors into the freight doc;
   - **before** the Phase 3 `loja-integrada` functions deploy (#1957 step 3), so
     the conta trigger is not yet there to fire on a hand edit. An import fires
     no triggers.
3. Never against the legacy project.

The audit is read-only, so running it again at any time is harmless.
