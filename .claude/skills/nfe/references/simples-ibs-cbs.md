# IBS/CBS on the NF-e of a Simples Nacional filial (CRT 1)

Sources: **NT 2026.005 v1.01** (`sources/nt/2026/NT_2026.005_v1.01_SimplesNacional.pdf`),
NT 2025.002 **v1.62** (read 2026-12-28, not vendored), CGSN 140 as changed by CGSN
190/196/199, Ato Conjunto RFB/CGIBS 4/2026 as changed by Ato 27 of 22/12/2026.
Every field below is in the vendored pack PL_010i v1.02.

Valid only for CRT 1 **outside** the regular IBS/CBS regime. The regular regime,
CRT 2 and CRT 3 have other rows in NT 2026.005 §2.3 and are not built.

## What is due from 01/03/2027

| Where | What |
|---|---|
| `det/prod/cAtivSN` (I17d, after `indTot`) | activity code, **every** item: `01`/`02` Anexo I, `03`/`04` Zona Franca de Manaus (Anexo II), `90` not taxable |
| `det/imposto/IBSCBS` | `CST`, `cClassTrib`, `gTribSN` (`gIBSSN` optional, `gCBSSN` required): effective rate (3v2-4) and value |
| `total/IBSCBSTot/gTribSN` | sums of the items: cStat 1275/1276 (presence), 1277 (IBS), 1284 (CBS). Without `IBSCBSTot`: 1119 |
| `det/vItem`, `total/vNFTot` | required because `IBSCBSTot` is there: 1004 (missing), 1094 (`vNFTot` ≠ Σ `vItem`), homologação 29/03/2027, **produção 26/04/2027** |

- ⛔ **Do not send** `tpRegimeIBSCBS` nor `gIBSCBS` (what `emitirReformaTributaria`
  sends). A missing `gIBSCBS` is excused for CRT 1 by UB13-30, exception 2 (1022).
- **It is a legal duty, not a SEFAZ block.** UB12-10 (1115) covers only CRT 3 in
  homologação and is "implementação futura" in produção; no rule refuses a missing
  `cAtivSN`. A note without them breaks CGSN 140 arts. 59/60/68, silently.
- The tax is **already in the price**: nothing is added, `vNFTot` = `vNF`
  (NT 2026.012 §4.3).
- `vBCIBSCBS` is required by the v1.02 XSD inside `IBSCBSTot`: `0.00`.
- **Returns mirror the sale** (NT 2026.005 §2.4): finNFe 4 and crédito 03/06 copy the
  `IBSCBS` of the referenced item, whatever month it is from. A nota de ajuste
  (finNFe 3) must not carry the group (1307). §2.4 also lists débito 09, the partial
  refusal issued by the buyer: the nota it copies is the supplier's.
- **An entrada that is not a return** (finNFe 1/2 with `tpNF` 0) is no supply of the
  filial, so it states no rate: only code `90` on the operação, else it is refused.
- ⚠️ **Government purchases are not built** (`gCompraGov`; no app fills it). In 2027
  and 2028, with `tpEnteGov = 1` (União), `pIBSSN` must be zero and `pCBSSN` the sum
  of the two rates (NT notes on UB115c/UB115f). `ibsCbsSimplesDoItem` always gives the
  ordinary split: teach it this rule before anything fills `gCompraGov`.

## The rate

`pCBSSN` = effective rate × CBS share; `pIBSSN` = effective rate × IBS share, with
the effective rate of the **month of the sale** (CGSN 140 art. 60).

Anexo I, 2027–2028: bands 1–5 CBS **15,33 %**, IBS **0,17 %**. RBT12 R$ 1.000.000 →
8,45 % → `pCBSSN` 1.2954, `pIBSSN` 0.0144; a R$ 100,00 item → 1.30 / 0.01.

- ⚠️ **Band 6** (RBT12 above R$ 3.600.000): CBS 34,02 %, IBS by the 5th band's
  formula, nominal rate **18,90 %** in 2027 and 2028 only: 19 % before, and again from
  2029 (CGSN 199/2026; Anexo II: 29,90 % and 30 %). The rate is in `tabelaSimples`; the split is not built, and the
  effective rate alone cannot tell band 6 from bands 4 and 5: a stored `rbt12` above
  R$ 3.600.000 refuses the nota (`receitaAcimaDaFaixa5`). While the monthly job is off
  there is none, and only the person who types the rate can know.
- ⚠️ **2029 on** the IBS share changes every year and differs by band. Refused.
- ⚠️ **The RBT12 window moved** on 01/01/2027: the 12 months before the month
  *preceding* the period (CGSN 140 art. 21 II "a"). For March 2027: Feb/2026 to
  Jan/2027. `janelaRbt12` follows the competência, so 2026 months keep the old one.
  The rate of a month is therefore known when it starts: from 2027 the monthly job
  computes the **current** month (`competenciaAApurar`), not the previous one.
- **Start of activity**, from 2027 (art. 22 §§ 2 and 4): months 1–2 use the 1st band's
  rate, months 3–13 the mean of the months before the preceding one × 12
  (`regraDaRbt12`).
- The monthly job (`runApuracaoSimples`) stays **off** and does not feed the NF-e: the
  nota uses `aliquotaDeclarada`, which a person types every month.
- The NT defines no base. This repo uses the item's gross revenue
  (`receitaBrutaDeComponentes`: price − discount + freight + insurance + other).

## In this repo

The rule is pure and shared: `packages/schemas/src/simplesNacional/ibsCbsNaNota.ts`
(`resolverIbsCbsSimples` for the note, `ibsCbsSimplesDoItem` per item,
`modoIbsCbsSimples` for calculated / mirrored / absent). What it cannot calculate it
refuses; it never guesses a rate.

Settings, all on `filiais/{id}/simplesnacional/default`: `enviarIbsCbsNaNfe`
(**off** = today's XML), `cAtivSN` (`01` or `02`, never `90`), `aliquotaDeclarada` and its month
`competenciaAliquotaDeclarada`.
`operacao.cAtivSN` overrides the filial's code (`90` on an
operação that is not taxed).

Both screens exist: the filial's **Simples Nacional** tab and the operação's "Dados
gerais". The tab judges the values with the emission's own rule
(`situacaoIbsCbs` → `resolverIbsCbsSimples`) and does not save a state that would
stop every sale; a rate from another month only warns, because the PGDAS-D prevails
over the nota (art. 38-A §2-A). For the same reason a published apuração that
disagrees with the informed rate of the same month only warns. `saveSimplesConfig` judges the merged document again
inside its transaction, and `saveNfeConfig` does not turn the Reforma Tributária on
while this switch is on.

The emission reads them in `prepararIbsCbsSimples`
(`apps/nfe/lib/nfe/orchestrator/ibs-cbs-simples.ts`), carried on
`bundle.ibsCbsSimples`; a refusal is raised in `projetarNota`, before a number is
used. The XML is `buildIBSCBSSimples` (`tribute/simples.ts`) and `aggregateTotals`,
which throws when Σ `vItem` ≠ `vNF` — also inside `projetarNota` (`somarNota`), so the
batch refuses it before a number too.

| Nota | Where its group comes from |
|---|---|
| finNFe 1, 2 | calculated with the filial's rate. An **entrada** needs code `90` on the operação |
| finNFe 4, crédito 06 | the sale item in `dfeReferenciado`, read from its authorized XML; a partial return takes its share of the values by quantity |
| crédito 03 | the same, but it may reference only the whole nota (1042): items are matched by product code |
| finNFe 3 | none |
| débito 09 | the supplier's nota: refused, like a purchase return |
| any other crédito/débito | refused |

- A return reads nothing of today's rate or year: they refuse only what is calculated.
- With `enviarIbsCbsNaNfe` **off again**, a return still copies a sale that went out with
  the group, but an item it cannot copy goes out without it (logged) instead of refusing
  the nota. Only the Σ `vItem` check can still refuse. It costs one
  `nfev4` query per sale of 2027 on, only in a filial that has the settings document.
- A sale that stated nothing gives a return that states nothing. A sale **before
  2027** is known from the chave's `AAMM`, without a read.
- ⚠️ A **purchase return** (the origin is another company's nota) is refused: §2.4
  asks for a mirror, §2.3 forbids this filial the `gIBSCBS` a regular-regime
  supplier used, and no source read says which wins.

| Item | CST / cClassTrib | `gTribSN` |
|---|---|---|
| code 01/02, nothing saved | `000` / `000001` | yes |
| code 90, nothing saved | `410` / `410999` | no |
| a pair saved on the resolved `configuracaoIBSCBS` | the saved pair | only with CST 000 or 200 |

Only CST 000, 200, 400 and 410 are accepted. The CST table's indicators describe the
regular regime: by them a suspended operation (550) looks like a full sale.
