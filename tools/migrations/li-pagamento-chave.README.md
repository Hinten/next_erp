# Audit: Loja Integrada pagamentos the importer cannot reach (#1996, check 3(d))

**Status: AUDIT ONLY.** This script has no `--apply` path and never writes.

## Why

The Loja Integrada order importer (`apps/loja-integrada`) never queries a
pedido's `pagamentos` subcollection. For each payment on the order it reads
exactly one document:

```text
pedidos/{pedido}/pagamentos/{sha256("integracao/<conta>-<payment id>")}
```

That key is `idPagamentoLi`, built on the shared `preimagemPagamentoLi`
(`@delfrance/schemas`). If a stored pagamento sits at **any other key**, the
importer cannot see it. On its next import of that order it creates the
platform's payment **beside** it, and then every consumer counts the paid sum
twice:

- `sumPagamentosPagos`;
- the server reconcile (`onPagamentoChanged`);
- the NF-e `detPag` group.

The legacy corpus holds two kinds of such documents. Both store `id: null`, which
is why #1996 phrases check 3(d) as "a pagamento whose stored `id` is empty or
null":

1. **The legacy importer's id-less payment** (`chave-nula-legada`).
   - The Flutter importer keyed each payment with
     `generateUid(integracaoPath, id.toString())`
     (`.old/packages/pedido/lib/src/models.dart:2000`).
   - Dart's `null.toString()` is `'null'`, so a payment that arrived without an
     id landed at `sha256("integracao/<conta>-null")`, with `id: null`.
   - There can be at most one per pedido.
   - That key is its only discriminator. If Loja Integrada now returns an id for
     that payment, the re-import adds a twin.
2. **An operator-added payment** (`sem-id`).
   - The legacy pedido form saved it with an auto id and no `id` field
     (`.old/lib/pedido/providers/cadastroPedidoProvider.dart:1090`).
   - The auto id is 64 lowercase hex characters, the same shape as a digest.
   - It is not a duplicate by itself. It becomes one only if the platform's
     payment is added beside it, i.e. when the pedido has no canonical document.

No offline script can re-key the first kind, because the key needs the payment
id and only Loja Integrada knows it. The second kind needs a human to decide.
So this census only counts and lists. The dedupe write is designed **only if it
finds something**, and in that case it runs before the first re-import (window
step 6).

## What it counts

**The pedidos in scope.** These are the pedidos the importer lands on, decided by
the same three checks as the paid re-check route (`conferenciaPagamento.ts`):

- the `integracaoPedidoOuterRef` names a Loja Integrada conta (`tipo` 3);
- the pedido id is `sha256(preimagemPedidoLi(conta, numero))`.

A pedido of the conta that fails the digest check (a manual pedido, a duplicate,
a devolução) is counted as "fora do importador" and skipped. The importer never
reaches it.

**Each stored pagamento of an in-scope pedido gets one class:**

| Class               | What it is                                                                              |
| ------------------- | --------------------------------------------------------------------------------------- |
| `canonico`          | At the key of its own stored id: the importer finds it                                  |
| `chave-nula-legada` | No stored id (`null`, absent, `''`), at the legacy `…-null` key                         |
| `sem-id`            | No stored id, at any other key (an operator payment)                                    |
| `id-fora-da-chave`  | A usable stored id at another key (a Mercado Pago link payment, a hand-made copy)       |
| `id-invalido`       | A stored id no imported payment carries (`'0'`, `'0123'`, a blank, the string `'null'`) |

The key decides, as it does for the importer. A numeric `123` at the key of
`123` is `canonico`. `'0123'` is never folded into `123`.

**Each pedido gets one verdict:**

| Verdict            | When                                                                                                                                        | Action                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `risco-duplicacao` | A `chave-nula-legada`; an `id-fora-da-chave` whose **own** id's key holds no document; or non-canonical documents with **no** canonical one | **This is the 3(d) count.** Design and run the dedupe write before window step 6 |
| `ja-coexistem`     | A canonical document beside a `sem-id` or `id-invalido` one, or an `id-fora-da-chave` whose own id's key is already taken                   | A reviewed list for the operator, also before window step 6                      |
| `ok`               | Only canonical documents, or none                                                                                                           | Nothing                                                                          |

**Why an `id-fora-da-chave` is checked against its own key.** The importer reads
one key per platform payment, each one on its own. A payment with id `2` stored
at a random key is covered only by a document at the key of `2`. A canonical
document for payment `1` on the same pedido does not cover it.

**`ja-coexistem` is not "safe".** Take an order with more platform payments than
canonical documents, where an operator's `sem-id` document stands in for the
missing one. It lands in `ja-coexistem`, because only Loja Integrada knows how
many payments the order has. So the list is reviewed before step 6, and the
census never prints "no write needed" while the list is non-empty.

## When

- **Now, as a rehearsal,** on `migracacao-teste` (the 2026-11-26 copy of
  production). Its counts decide whether a dedupe write is needed at all.
- **Authoritatively inside the window:** ADR 0013 Phase 2, after the Firestore
  import and before the read switch is set (#1996 steps 3 and 6). Until the
  window switches it off, the legacy app keeps writing the source project, so
  an earlier count is superseded. The census reads only, so re-running it is
  free of side effects.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:li-pagamento-chave --project <project-id>
```

Output: `tools/migrations/out/<timestamp>-li-pagamento-chave-dryrun.jsonl`.

- **The JSONL file** has one line per pedido whose verdict is not `ok`:
  `field` holds the verdict, and `to` holds the pedido's conta, `numero`,
  `estado`, `valorCobrado` and every stored pagamento with its class.
- **Stdout** prints four lines:
  1. the conta and pedido counts;
  2. the pagamentos per class;
  3. the pedidos per verdict;
  4. `risco-duplicacao` split into open pedidos and finished ones
     (`finalizado`/`cancelado`).

## What it reads, and what it costs

- **`integracao`:** read once, projected to `tipo`.
- **`pedidos`:** key-walked by document id on the declared `pedidos (__name__ ASC)`
  index. Projected to `integracaoPedidoOuterRef`, `numero`, `estado` and
  `valorCobrado`, so no `itens` or `freteInicial` map crosses the wire.
- **The `pagamentos` collection group:** key-walked on the declared
  COLLECTION_GROUP `pagamentos (__name__ ASC)` index. Projected to `id`, `valor`,
  `status_pagamento`, `forma_de_pagamento` and `metodoPagamentoOuterRef`.
  - A per-pedido subcollection read would have no declared index behind it on
    Enterprise, which is why the group is walked instead, as
    `2026-06-pedido-pagamento-micros` does.
  - Only root `pedidos/{id}/pagamentos/{id}` documents under an in-scope pedido
    count.
- **No new index.** Both walks are rows in `key-walks.json`, so
  `scripts/check-key-walks.mjs` can prove on the target project that each one
  rides its index.
- **Not read:** the legacy singular `pagamento` subcollection. The importer never
  reads it and the app never sums it, so a document there doubles nothing. The
  legacy Loja Integrada importer wrote the plural.
- **No personal data** in the output: ids, amounts and codes only.

## What to paste back

The four stdout lines. If `risco-duplicacao` or `ja-coexistem` is not 0, also
paste the JSONL lines for those verdicts, so the dedupe write and the review can
be designed against real shapes.

## ⛔ Agents never run this

The target projects hold real data (root `CLAUDE.md` rule 8). A human runs it
and pastes the summary back.

## Code

- `src/2026-12-li-pagamento-chave/predicate.ts`: the pure decision and its
  reasoning.
- `src/2026-12-li-pagamento-chave/audit.ts`: the walks.
- Tests sit beside both.

## Related

- #1996, check 3(d): the window issue this census serves.
- #1208: the cutover runbook.
- `apps/loja-integrada/lib/lojaIntegrada/pedidos/orderIdsLi.ts` and
  `escritaPagamento.ts`: the importer's keys and its read by key.
- `packages/data/src/admin/pedidoReconcile.ts`, `pagamentoLegadoDoMesmoPagamento`:
  the same class of legacy-key problem, for Mercado Pago payments.
