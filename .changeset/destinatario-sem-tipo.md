---
"@delfrance/schemas": minor
"@delfrance/integrations-nfe": minor
---

Emit to a migrated cliente that has a CPF/CNPJ but no `tipo`, as the legacy app did.

- `@delfrance/schemas`: new `tipoClienteEfetivo(cliente)` — the stored `tipo` when present, otherwise the kind the `cpf_cnpj` length names (11 → pessoa física, 14 → pessoa jurídica), otherwise `null`. Legacy parity with Flutter's `Cliente.ehPF` / `ehPJ`. Read-only: nothing writes the deduced kind back.
- `@delfrance/integrations-nfe`: `buildDest` reads the destinatário's kind through it (the `indIEDest` ladder and the CPF/CNPJ choice), and so does the `<entrega>` recebedor fallback. A deduced document is emitted only when its check digit holds. The identity part of `dest` is now `buildIdentidadeDest(cliente, ehExterior)`, exported so `apps/nfe` can dry-run it before a número is allocated.
