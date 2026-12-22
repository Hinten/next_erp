---
"@delfrance/schemas": patch
---

An operação imported from the legacy app without an `infCpl` key no longer blocks NF-e emission. `operacaoSchema` now reads a missing `infCpl` — and its five sibling nullable strings `cfop`, `cfopInterestadual`, `NCM`, `CEST` and `unidade` — as `null` (`.nullable().default(null)`), instead of failing with "infCpl: esperava um texto, recebeu undefined".

The Flutter model read each of these as `String?` and wrote the key only when it saved an operação, so one never re-saved after a field joined its model has no key at all. The strict read failed every emission (and consulta) of a pedido under such an operação; a devolução integral was the first to reach one in production. A missing CFOP/NCM/unidade still fails loudly at emission, naming the pedido and item. A wrong type (a number, a boolean) is still rejected.
