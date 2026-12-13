# Client search backfill

The client directory and chat inbox search use indexed fragments generated from each client's name and primary phone. New writes compute these fields atomically. Imported documents need a one-time pass.

Track the operation in [#2373](https://github.com/Hinten/next_erp/issues/2373).

On the cutover night the [`cutover`](cutover.README.md) command runs this pass, after both the phone normalization and the WhatsApp merge: a WhatsApp decision can replace a client's main phone or create a client. If you run it by hand, keep that order. It never runs between a WhatsApp apply that stopped halfway and its retry, because the retry refuses clients that changed.

`--apply` keeps 96 writes in flight by default. `--escritas <n>` (1–256) changes that.

1. In the destination Enterprise project, follow Phase 0 of [the cutover tracker](https://github.com/Hinten/next_erp/issues/1208) to deploy the two `clientes` indexes and generated rules. Confirm both indexes are `READY` on database `default`.
2. During Phase 2b, after the client phone normalization pass and the WhatsApp merge, and before enabling the updated apps, run the commands below with a service account for the destination project.

   ```sh
   pnpm --filter @delfrance/migrations migrate:cliente-busca --project <NEW>
   pnpm --filter @delfrance/migrations migrate:cliente-busca --project <NEW> --apply
   pnpm --filter @delfrance/migrations migrate:cliente-busca --project <NEW>
   ```

3. Confirm the final dry run reports zero changes. If the log records a concurrent write, rerun the pass and confirm the result again. The log records document IDs and outcomes.
4. Before opening traffic, verify an accented middle-of-name match, a phone fragment that matches only in **Contém**, a true suffix match, and a CPF match in the chat inbox. In staging, use Query Explain on the name and phone Pipeline queries with selective hits and misses. Confirm the corresponding array index is used and record scanned data and latency.

If the app rollout is reverted, the derived fields can stay in place. Before retrying the rollout, repeat the backfill and its zero-change check so intervening writes are reflected.
