---
"@delfrance/schemas": minor
---

The devolução reference verdicts now say which refusals are SEFAZ's and which are this ERP's policy (NT 2025.002 v1.53, published 30/10/2026, produção 16/11/2026).

v1.53 lets a devolução reference its origin in the header (`refNFe`) OR per item, and made `nItem` optional (VC03-20 "implementação futura"). SEFAZ-SP homologação has authorized an `NFref`-only devolução since 2026-11-16. The emitter still references per item, so nothing it emits changes — only how the pre-flight attributes its refusals.

- **New `devolucaoSoReferenciaNoCabecalho`** (`bloqueia`, `cStat: null`): a devolução referencing its origin by `NFref` alone. It used to be reported as SEFAZ's 321 with the text "não é mais aceita".
- **`devolucaoSemReferenciaPorItem`** (321) now fires only when the devolução references nothing, which is what VC02-14 still refuses. Its text drops "A referência só pela chave da nota não é mais aceita."
- **`refItemSemNItem`** keeps blocking, but as policy: `cStat` 1048 → `null`, so its message no longer ends in "(SEFAZ 1048)".
