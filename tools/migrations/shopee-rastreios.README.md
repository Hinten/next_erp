# Shopee package tracking lookup

Rehearse on staging first. A human operator repeats the verified steps in production with a separate matching service account. The runner requires an explicit project and writes JSONL under `out/`. Never reuse credentials across environments.

1. Confirm the `pedidos` ascending document key index and the new `freteInicial.rastreiosPacotes` array index are ready in database `default`. Release the updated Shopee shipment writers before applying the migration.
2. Run `pnpm --filter @delfrance/migrations migrate:shopee-rastreios --project <id>` with the target project's credentials. Review the dry run. It walks orders by key in pages of 300, projects three freight fields and plans only Shopee package lookups.
3. Repeat with `--apply`. Each update touches only the derived array and requires the original document update time. Review conflicts and repeat the dry run and apply until no changes remain.
4. Before releasing the web app, verify a multi-package order by each code, including a code omitted from the summary. Confirm the lookup uses the array index and a miss returns no unrelated customers.

To roll back, revert the web release before reverting shipment writers. Leave the additive array and index in place. Repeat the guarded reconciliation before enabling the search again.
