# Audit: kit variations without components (`2026-12-kit-variacoes-sem-componentes-audit`)

A read-only list of the kits the products screen refuses to save, because a
variation has no components. It writes nothing and has no `--apply` path.

## Why

What sells is the variation, and a kit variation without components moves **no
stock**. The products screen now blocks **every** save of such a kit, even one
that only changes the price. Run this **before** releasing that web version, so
the kits can be fixed first.

It also lists kit variations whose «É kit» flag is off. Older saves created them
that way, and a sale then moves the variation's own stock, not its components'.
Saving that variation's components again turns the flag on.

## Running it

`--project` is required and matched against the service account. A person runs
it; agents never run it against production.

1. **Counts only:**

   ```bash
   pnpm --filter @delfrance/migrations audit:kit-variacoes-sem-componentes --project <project-id> --report-only
   ```

   `passam a bloquear ao salvar` is the number of kits the new rule stops.

2. **The list,** one JSONL row per kit in `tools/migrations/out/`, with its SKU,
   its name and the variations to fix:

   ```bash
   pnpm --filter @delfrance/migrations audit:kit-variacoes-sem-componentes --project <project-id>
   ```

   `reason` is `variacao-sem-componentes`, or `variacao-sem-marca` when only the
   flag is wrong.

3. **Fix by hand.** Open `/produtos/<id>/editar`, Kit tab, click «Gerar
   Variações», check every variation and save. The generated recipe is a
   suggestion, so adjust it when it is wrong.

It reads each `produtos` document once, projected to nine fields, on the
declared index `produtos (__name__ ASC)`. Running it again is harmless.
