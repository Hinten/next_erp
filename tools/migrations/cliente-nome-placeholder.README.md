# Placeholder client names → phone number

Many clients came from WhatsApp with a profile name of one character (`.`, `A`, one emoji), an empty name, or the legacy `Anônimo`. Such a name identifies nobody and makes the row hard to find or click. Lucas decided on 2026-12-15 that such a name shows the phone number instead.

The WhatsApp backend now applies that rule to every new message: a placeholder name becomes the contact's real profile name when Meta sends one, else the formatted phone. A name typed by an operator is never replaced. This pass applies the same rule once to the names already stored, which would otherwise wait for each contact's next message.

The rule lives in one place, `nomePlaceholder` in `packages/schemas/src/clienteIdentity.ts`, shared by the live resolver and this script.

## What it changes

- **`clientes`**: a placeholder `nome` and a valid main `telefone` → `nome` becomes the formatted phone (`+55 (11) 98765-4321`, with the 9th digit), and `nomeBusca`/`nomeBuscaFragmentos` are rebuilt from it in the same write.
- **`chat` (WhatsApp conversations only)**: a placeholder `nome` → the linked client's real name if it has one, else the conversation's own WhatsApp phone.

It leaves alone a real name (two or more characters, such as `Jo`), a name that is already a phone, a client without a valid phone, a BSUID-only conversation whose client has no real name, and every non-WhatsApp conversation.

Each change is logged with its category (`nome:um-caractere`, `nome:vazio` or `nome:anonimo`), so the dry run shows how many rows each kind is. Each write is preconditioned on the document's update time: a document edited after the read is skipped and logged, never overwritten. The pass is idempotent: a second run finds nothing to change.

## Running it

The production data has already moved to the Enterprise project, so this is an ordinary post-cutover pass. Run it with a service account for that project, after the WhatsApp backend with the new name rule is rolled out (otherwise a message arriving in between could write a one-character name again).

```sh
pnpm --filter @delfrance/migrations migrate:cliente-nome-placeholder --project <PROJECT>
pnpm --filter @delfrance/migrations migrate:cliente-nome-placeholder --project <PROJECT> --apply
pnpm --filter @delfrance/migrations migrate:cliente-nome-placeholder --project <PROJECT>
```

1. Read the dry run's counts per category. `nome:vazio` covers clients with no name at all, not only WhatsApp ones; if that number is larger than expected, look at a few rows before applying.
2. Apply, then confirm the final dry run reports zero changes. If the log records a concurrent write, rerun and confirm again.
3. In the app, open **Clientes** and the chat inbox and check that a few of the logged rows now show the phone.

`--apply` keeps 96 writes in flight by default; `--escritas <n>` (1–256) changes that. Both walks page by document key, so the `clientes` and `chat` `__name__` indexes from `key-walks.json` must exist on database `default`.
