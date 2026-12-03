# Audit: `integracao.modalidadeFreteImportacao` (#1091)

**Status: AUDIT ONLY — read-only; no `--apply` path, never writes.** It is a Phase 4 step of
the cutover runbook, #1208, and must be read **before** marketplace order import goes live
against real sellers.

## Why

The NF-e computes `vFrete` (→ `det.prod.vFrete`, `ICMSTot.vFrete` and the `vNF` sum) **only**
when `freteInicial.modalidade === '0'` (CIF). An order import seeds that block from the conta's
`modalidadeFreteImportacao`, FOB (`'1'`) when unset. A conta stored with `'0'` therefore puts
the freight the buyer already paid the marketplace into **every** nota of that seller —
silently. The store pays tax on a charge a third party collected.

The field is hidden from every canal panel in the new app, so its only sources are the
legacy Flutter integration screen and console edits on the legacy project. **Staging proves
nothing**: every fixture holds `null`. The answer only exists in production data.

## Four importers read it now — #1091 named one

| Conta tipo                    | Importer rule                                                                                                                                                           | A `'0'` means                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Mercado Livre, Shopee, Amazon | conta value, else FOB                                                                                                                                                   | **`frete-na-nota`** — the headline finding |
| Loja Integrada                | CIF **whenever the order has freight** (the LI payment includes it), whatever the conta says; the conta value decides freight-free orders only, and unset means CIF too | `li-sem-efeito` — harmless                 |
| any other tipo                | nothing reads the field                                                                                                                                                 | `sem-importador` — inert today             |

So the audit lists what #1091 asks for — every conta whose value is not absent, `null`, `'1'`
or `'2'` — and labels each row with what that value **does** (`efeito`).

| `efeito`                 | Value / tipo                                | Action                                                     |
| ------------------------ | ------------------------------------------- | ---------------------------------------------------------- |
| `frete-na-nota`          | `'0'` on ML / Shopee / Amazon               | decide: a genuine CIF seller keeps it; a mis-set → `null`  |
| `modalidade-nao-padrao`  | `'3'`, `'4'`, `'9'` on ML / Shopee / Amazon | review — `'9'` drops `<transp>` for a real shipment        |
| `li-so-pedido-sem-frete` | `'3'`, `'4'`, `'9'` on Loja Integrada       | review — applies to freight-free LI orders only            |
| `li-sem-efeito`          | `'0'` on Loja Integrada                     | none                                                       |
| `sem-importador`         | any listed value on a tipo with no importer | none today                                                 |
| `schema-recusa`          | not an enum string (`0`, `''`, `'CIF'` …)   | fix by hand — `integracaoSchema` rejects the conta's value |

## When

In the migration window, on the **NEW** project, after the Firestore import, and before the
marketplace order imports are switched on (#1208, Phase 4). Earlier is wrong: the legacy app
is the only writer of the source project until the window switches it off.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:integracao-modalidade-frete --project <new-project-id>
```

`--project` is required, never inferred, and matched against the service account
(`src/admin.ts`). `--apply` is REJECTED, not ignored.

## Reading the output

On stdout: the conta total, how many are `null`/absent and `'1'`/`'2'`, the count per
`efeito` (`frete-na-nota` is always printed, so a clean run says `frete-na-nota: 0`), and one
⚠️ line per `frete-na-nota` conta with its tipo, name and `ativo`.

`tools/migrations/out/<timestamp>-integracao-modalidade-frete-dryrun.jsonl` — one line per
listed conta:

- `path` — `integracao/<id>`;
- `field` — the `efeito`, so the file greps by it;
- `from` — `null` (nothing is ever written);
- `to` — `{ integracaoId, nome, tipo, tipoRotulo, ativo, classe, efeito, valorArmazenado, tipoDoValor }`.

An inactive conta (`ativo: false`) imports nothing today, but the value applies again the day
it is reactivated, so it is listed.

## Expected outcome

- **No `frete-na-nota` row** → nothing to do; record it on #1208.
- **Any `frete-na-nota` row** → decide per conta. If mis-set, clear it to `null` on that one
  document so the importer's FOB default applies, and re-check any pedido already imported for
  that seller before its NF-e is emitted.

## Verify

- Re-run after any correction: no unexpected rows.
- Spot-check one imported pedido per corrected conta: `freteInicial.modalidade` is `'1'`, and
  its NF-e shows `<vFrete>0.00</vFrete>` with `<transp><modFrete>1</modFrete>`.

## Cost

`integracao` is a small collection. The walk is the standard `orderBy(documentId())` key walk
on the existing `integracao (__name__ ASC)` index (#1895, `key-walks.json`), **projected** to
the four fields it reads (`modalidadeFreteImportacao`, `tipo`, `nome`, `ativo`). The
projection is also a safety property: an `integracao` document can hold tokens and seller
secrets, and none of them crosses the wire or reaches the JSONL.
