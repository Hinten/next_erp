# Events: cancelamento, carta de correção, inutilização

## RecepcaoEvento (events)

All NF-e events go through the `RecepcaoEvento4` web service. The request is an
`<envEvento>` lote of `<evento>` elements; each `<evento>` has an `<infEvento>`
that is **signed individually** (see `assinatura.md`).

`infEvento.Id` = `ID` + `tpEvento` (6) + `chNFe` (44) + `nSeqEvento` (2).

| tpEvento | Event |
|---|---|
| 110110 | Carta de Correção (CC-e) |
| 110111 | Cancelamento |
| 110112 | Cancelamento por substituição (NFC-e) |
| 110140 | EPEC |
| 210200 | Confirmação da Operação (manifestação destinatário) |
| 210210 | Ciência da Operação |
| 210220 | Desconhecimento da Operação |
| 210240 | Operação não Realizada |

Response: `retEnvEvento` → `retEvento` → `infEvento` with `cStat`:
- `135` — evento registrado e vinculado à NF-e (success).
- `136` — evento registrado mas **não** vinculado à NF-e.
- `155` — cancelamento homologado fora de prazo.
- otherwise — rejected.

The authorized event document is `procEventoNFe` (the signed evento +
`retEvento`).

## Cancelamento (tpEvento=110111)

- Requires the NF-e to be **authorized** (`cStat=100`).
- `detEvento` carries `nProt` (the authorization protocol) and `xJust`
  (justification, **15–255 chars**).
- Legal deadline: within **24 h** of authorization (after that some UFs still
  accept it as `155`, fora de prazo). Past the UF limit → rejected.
- A cancelled NF-e cannot be reused; its número is consumed.

## Carta de Correção — CC-e (tpEvento=110110)

- `detEvento` carries `xCorrecao` (the correction text) and `xCondUso` (fixed
  legal text).
- `nSeqEvento` increments per correction (1, 2, 3, …); the latest supersedes,
  so a new CC-e must carry EVERY correction to consider (MOC 7.0 §5.10).
- The only CC-e rule on the number is GA03: 1–20 (cStat 594). There is NO
  "último + 1" rule for the CC-e (P13-14 is the prorrogação event's), so a gap
  is legal — which is what lets `apps/nfe` skip a number whose outcome it does
  not know (#1676).
- SEFAZ keeps `(chNFe, tpEvento, nSeqEvento)` unique — a resend at a sequence it
  already holds is **573** (MOC 3P15-10), whatever the text. To learn WHAT it
  registered there, read the event back from a consSit:
  `extrairEventosNFe(retConsSitXml, TP_EVENTO_CCE)` over
  `consultarSituacaoNFeComXml` gives each event's `nSeqEvento`, `xCorrecao`,
  `nProt`, `dhRegEvento` and its signed `procEventoNFe` (standalone, verifiable),
  which `parseCceRetorno` / the DANFE-CC-e accept in place of a `retEnvEvento`.
  Never treat a CC-e 573 as success the way cancelamento does: it is keyed on
  the number alone, so an UNREGISTERED correction would be marked registered.
  `apps/nfe` reserves the number before the send and resolves a 573 through
  that read-back (`carta-correcao-reserva.ts`, #1676). ⚠️ Unverified live:
  whether SEFAZ-SP's consSit lists CC-e `procEventoNFe`s with a readable
  `detEvento`, and whether `retConsSitNFe_v4.00.xsd` (whose `TRetEvento` lacks
  `cOrgaoAutor`) accepts every reply that carries events.
- A CC-e **cannot** correct: values/tax variables (base, alíquota, quantities),
  data that changes issuer or recipient, or the emission/exit date. Those
  require cancelamento + reissue.

## Inutilização (NfeInutilizacao4)

Used to "burn" a range of NF-e numbers that will never be used (e.g. a gap left
by NF-e pendentes de retorno that were never authorized).

- Request `<inutNFe>` → `<infInut>` (signed). `infInut.Id` =
  `ID` + cUF(2) + ano(2) + CNPJ(14) + mod(2) + serie(3) + nNFIni(9) + nNFFin(9).
- Fields: `tpAmb`, `xServ=INUTILIZAR`, `cUF`, `ano`, `CNPJ`, `mod`, `serie`,
  `nNFIni`, `nNFFin`, `xJust` (15–255).
- Synchronous. Response `retInutNFe` → `infInut`; `cStat=102` "Inutilização de
  número homologado" → success, with `nProt`.
- Inutilização is **not** for numbers that were actually authorized — for those
  use cancelamento.
- ⛔ **Ended in AC, BA and SP from 01/11/2026.** Ajuste SINIEF nº 40/2026
  (CONFAZ, signed 04/09/2026, DOU 14/09/2026) adds § 6º to cláusula décima
  quarta of Ajuste SINIEF 7/05: "O Pedido de Inutilização de Número da NF-e
  previsto no 'caput' não se aplica aos Estados do Acre, Bahia e São Paulo."
  Ajuste SINIEF 38/2026 does the same for NFC-e. SEFAZ-SP switched homologação
  off ahead of that date: from 2026-10-22 every request gets **cStat 998
  "Rejeição: Serviço Desativado"** (#2030). Expect the same in produção from
  01/11. Inutilização still exists in the other UFs. Primary source:
  `confaz.fazenda.gov.br/legislacao/ajustes/2026/AJ040_26`.
- **NT 2023.002 v1.02 (Out/2026), pp. 4, 6 e 10:** cronograma técnico de
  desligamento em AC/BA/SP até 11/11/2026 (homologação) e em 11/11/2026
  (produção), podendo retornar HTTP 404 ou 998. Isso não altera o guarda
  legal de 01/11 já implementado. A SEFAZ-BA anunciou desligamento em 03/11;
  conciliar o comunicado da UF antes de inferir disponibilidade. Ver
  [a referência e suas fontes](nt-2023-002-v1.02.md#inutilização-distinguir-prazo-legal-e-desligamento-do-serviço).
- ⚠️ A **rejection** may carry `<dhRecbto>0001-01-01T00:00:00+00:00</dhRecbto>`
  (.NET `DateTime.MinValue`), first seen from SEFAZ-SP homologação on 2026-10-22.
  MOC 7.0 Tabela 5-10 says dhRecbto/nProt "não serão preenchidos em caso de
  erro", but `retInutNFe_v4.00.xsd` keeps dhRecbto required and its pattern
  rejects year 0001. `validateRetInutNFe` (`src/xsd/index.ts`) tolerates exactly
  that: cStat ≠ 102, the sentinel value, and an otherwise XSD-valid reply. Any
  other bad value, or the sentinel on a 102, still throws.
- Rejections the MOC lists (Tabela 5-12): 241 (a número in the faixa was already
  used, also by an EPEC), 256 (faixa overlaps an earlier inutilização), 563
  (identical pedido already exists), 201 (more than 10,000 números), 240
  (irregularidade fiscal do emitente), 453/454 (ano out of bounds).

## Phase mapping

The vertical slice (Phase A) implements **autorização only**. Cancelamento and
inutilização are Phase B; CC-e is Phase C. This file is the reference for those
later phases — and for the recovery loop, which must *inutilizar* truly-unused
numbers it finds while reconciling pendentes de retorno. ⛔ Except in AC, BA and
SP from 01/11/2026 (Ajuste SINIEF nº 40/2026, above): there a truly-unused
número is left as a gap, with nothing to send. The Ajuste is a waiver; no other
event replaces the pedido. Precedent: when CT-e lost inutilização (Ajuste SINIEF
31/2022), SEFAZ-SP answered that a gap needs no additional procedure as long as
the documents before and after it keep the sequence (RC 28386/2023,
RC 28214/2023). An AUTHORIZED NF-e still needs cancelamento. One pure rule
decides it — `inutilizacaoSeAplica(uf, instanteMs)` in `@delfrance/schemas` —
and both `apps/nfe`'s `inutilizarNumeracao` (refuses before any SEFAZ call,
HTTP 422 `INUTILIZACAO_NAO_SE_APLICA`) and the `apps/web` inutilização screen
read it. No code path inutilizes automatically today; the only caller is the
operator's `POST /api/nfe/inutilizar`.
