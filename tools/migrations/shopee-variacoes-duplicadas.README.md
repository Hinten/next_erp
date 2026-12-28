# `shopee-variacoes-duplicadas`: remove duplicate Shopee variations

Deletes the variations a Shopee import created **beside** the real ones. It
happened when the listing was sold by size only and the ERP product had size plus
one colour: nothing matched, so the import made a new child per model, and those
children hold the Shopee links. The importer no longer does this; this script
cleans up what it left.

The product screen cannot do it: it refuses to delete a variation linked to a
listing, and Shopee links have no unlink button.

**Status: dry run by default.** It touches only the ids you pass.

## What it deletes

For each `duplicada`: the produto, its `variashopee` link and its `estoques` rows,
all of them in **one** transaction. `onProdutoDeleted` then sweeps the rest (stock
and edit history, tax rows), as when the product screen deletes a variation.

## When it refuses

One refusal on one variation stops the whole run.

| Reason                     | Meaning                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `filha-de-outro-produto`   | It is not a child of `pai`                                                                 |
| `id-inexistente`           | No produto has this id, while another target still exists: check for a typo                |
| `nao-criada-pelo-import`   | Its id is not the one the importer makes for its Shopee model                              |
| `sem-variacao-original`    | There is not exactly one variation that stays with the same options plus at least one more |
| `pai-aponta-para-ela`      | The parent's `filhoUnicoId` is this one, or fewer than two variations would stay           |
| `sem-vinculo-shopee-unico` | It has no Shopee link, or more than one                                                    |
| `vinculo-de-outro-anuncio` | Its link points to a listing of another produto                                            |
| `outro-canal`              | It is linked to another channel, or holds a subcollection the script does not know         |
| `estoque-reservado`        | A stock row has a reservation                                                              |
| `em-kit`                   | A kit uses it as a component. Checked again inside the delete                              |
| `em-pedido`                | An order changed since the import names it                                                 |

`ja-removida` is not a refusal. It shows only when **every** target is gone, because
one run deletes all of them or none. On the very first run it means the ids are wrong.

## What it reads

The parent and its children (`produtos.paiId`), each target's subcollections, one
kit lookup per target (`componentesKitKeys`), repeated inside the delete, and the
orders changed since the import (`pedidos (ultimaModificacao DESC)`), read again
after the delete. Every query rides a declared index.

## Runbook

1. Deploy the fixed importer first. Without it, step 5 creates the duplicates again.
2. Dry run, and read each line. Every target must say `ok`:

   ```bash
   pnpm --filter @delfrance/migrations migrate:shopee-variacoes-duplicadas --project <project-id> --target pai=<id>,duplicada=<id>,duplicada=<id>
   ```

3. The same command with `--apply`.
4. The same command again: every target must say `ja-removida`.
5. **Import the listing again right away.** Until then its Shopee variations are
   linked to nothing, so a new order would arrive without the product.

If it stops with `REFUSED: a kit began to use …`, somebody saved a kit with a
duplicate during the run. Nothing was deleted, although the log already lists the
documents. Change that kit to the original variation and go back to step 2.

If it prints `CHECK BY HAND`, an order arrived during the run: open it and pick the
right variation.

If it stops with an error, **do not assume that nothing was deleted**: the answer may
have been lost after the delete went through. Run the dry run again:

- every target says `ok`: nothing was deleted. Go back to step 3.
- every target says `ja-removida`: it was deleted. Go on to step 5, and look at the
  product's newest orders by hand, because the check after the delete did not run.

## Rollback

There is no undo command. The `out/` log keeps the full content of every deleted
document (`from`), which is enough to write them back by hand. It is written before
the delete, so it is there even if the run stops with an error: keep the file. The
stock and edit history of the duplicates is not in it.
