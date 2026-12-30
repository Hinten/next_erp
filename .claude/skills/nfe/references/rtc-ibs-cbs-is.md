# Reforma Tributária do Consumo (RTC) — IBS / CBS / IS

Source of truth: **NT 2025.002 v1.51** (Jul/2026), `references/sources/nt/2025/`, with
the XSD pack **PL_010i_v1.02** vendored (NT 2025.002 v1.60 — see “PL_010i” and
“PL_010f” below). The v1.40 PDF stays beside it for provenance; the **v1.60 PDF
is NOT vendored** — only its `gTransfCred/competApur` change was read and
applied (#2381's follow-up), so the rest of v1.60 is not distilled here yet.
Legal basis: **Lei Complementar 214/2025** + **EC 132/2023**, regulated by
**Ajuste SINIEF 49/2025**. This NT supersedes RT NT 2024.002.

## What changed and when

Three new taxes enter the NF-e layout 4.00 at the item level and totals:

| Tributo | Federal? | Detalhes |
|---|---|---|
| **IBS** — Imposto sobre Bens e Serviços | State + municipal (split UF / Município) | Replaces ICMS + ISS (long transition) |
| **CBS** — Contribuição sobre Bens e Serviços | Federal | Replaces PIS + COFINS |
| **IS**  — Imposto Seletivo | Federal | "Sin tax" on health/environment-harmful goods |

### Cronograma (CRT=3 — Regime Normal)

| Phase | What |
|---|---|
| **Jul/2025** | Campos IBS/CBS facultativos em homologação; em produção **erro de schema se enviados**. |
| **Out/2025** | Facultativos em ambos; **sem valor jurídico**. |
| **01/01/2026** | **Valor jurídico** quando preenchidos. Ainda facultativos por RV. |
| **01/07/2026** | **Obrigatórios em homologação** (RV UB12-10 rejeita a ausência, `cStat=1115`, em NF-e com `dhEmi` ≥ 01/07/2026 de emitente CRT=3). |
| **Produção** | **RV UB12-10 = "implementação futura"** desde a v1.51 (jul/2026), mantido na v1.53: o preenchimento "não será exigido por regra de validação, porém permanece obrigatório conforme a legislação vigente" — com valor jurídico desde 01/01/2026, e as RVs aplicadas a quem preenche. A data de produção 03/08/2026 (v1.40) foi riscada na v1.51. |
| **2027+** | Alíquotas reduzidas (pIBSUF/pIBSMun de 0,1% → 0,05% para 2027-2028); referência publicada para anos posteriores. |
| **CRT=1/2/4 e monofásica** | **CRT=1/2: NT 2026.005**, a partir de 01/03/2027 — ver `simples-ibs-cbs.md`. Monofásica: orientações em NT futura. A data 04/01/2027 que a v1.40 dava à UB12-10 para CRT=1/2/4 foi riscada na v1.51. |

**Produção não recusa a falta do IBS/CBS por RV** (UB12-10 é implementação
futura), mas a lei já o exige do CRT=3; a homologação recusa (1115) desde
01/07/2026. Neste repo a RTC é ligada por filial (`emitirReformaTributaria`).
Exceções da UB12-10: devolução (finNFe 4) ou complementar (finNFe 2) que
referencia NF-e emitida **antes de 2027** — a v1.53 acrescenta que, na
devolução, a chave pode estar no cabeçalho (`NFref`) ou no item
(`DFeReferenciado`) —; e combustível da tabela monofásica (`cProdANP`).

## XML groups — item level (Grupo UB)

NT 2025.002 introduces a single new item-level wrapper, `Grupo UB`, that
sits parallel to `Grupo M` (ICMS) under `det/imposto`. Schema:
`DFeTiposBasicos_v1.00.xsd` (referenced from `nfe_v4.00.xsd` from 2026).

```
det/imposto/
├── ICMS         ← legacy, still required during transition
├── II           ← legacy
├── IPI          ← legacy
├── PIS / PISST  ← legacy (replaced by CBS, but still emitted in transition)
├── COFINS / COFINSST  ← legacy
├── ISSQN        ← legacy
└── IBSCBS       ← NEW (Grupo UB12)
    ├── CST                     UB13  3 dígitos
    ├── cClassTrib              UB14  6 dígitos (vide tabela)
    ├── gIBSCBS (1-1)           UB15  group de info IBS+CBS
    │   ├── vBC                 UB16  base de cálculo
    │   ├── gIBSUF (1-1)        UB17  group IBS da UF
    │   │   ├── pIBSUF          UB18  alíquota
    │   │   ├── gDif (0-1)      UB21  diferimento
    │   │   ├── gDevTrib (0-1)  UB24  devolução cashback
    │   │   ├── gRed (0-1)      UB26  redução de alíquota
    │   │   └── vIBSUF          UB35  valor
    │   ├── gIBSMun (1-1)       UB36  group IBS do Município
    │   │   ├── pIBSMun         UB37
    │   │   ├── gDif (0-1)      UB40
    │   │   ├── gDevTrib (0-1)  UB43
    │   │   ├── gRed (0-1)      UB45
    │   │   └── vIBSMun         UB54
    │   ├── vIBS                UB54a  soma vIBSUF + vIBSMun
    │   ├── gCBS (1-1)          UB55  group CBS
    │   │   ├── pCBS            UB56
    │   │   ├── gDif (0-1)      UB59
    │   │   ├── gDevTrib (0-1)  UB62
    │   │   ├── gRed (0-1)      UB64
    │   │   ├── gALCZFMCBS (0-1) UB66a  alíquota zero em ZFM/ALC
    │   │   └── vCBS            UB67
    │   ├── gTribRegular (0-1)  UB68  "tributação que seria sem suspensão"
    │   ├── gTribCompraGov (0-1) UB82a  compras governamentais
    │   ├── gIBSCBSMono (0-1)   UB84  monofásica combustíveis
    │   ├── gTransfCred (0-1)   UB106 transferência de crédito
    │   │   ├── competApur      UB106a AAAA-MM, 1-1 desde a v1.60 (PL_010i) — PRIMEIRO filho
    │   │   ├── vIBS            UB107
    │   │   └── vCBS            UB108
    │   ├── gAjusteCompet (0-1) UB112 ajuste de competência
    │   ├── gEstornoCred (0-1)  UB116 estorno de crédito
    │   └── gCredPresOper (0-1) UB120 crédito presumido
    │       ├── vBCCredPres     UB121
    │       ├── cCredPres       UB122 (vide Anexo IV)
    │       ├── gIBSCredPres    UB123
    │       ├── gCBSCredPres    UB127
    │       └── gCredPresIBSZFM UB131 ZFM-específico
    └── IS (0-1)                UB01  Imposto Seletivo (futuro)
        ├── CSTIS               UB02
        ├── cClassTribIS        UB03
        ├── vBCIS               UB05
        ├── pIS                 UB06
        ├── adRemIS             UB07  alíquota por unidade (era `pISEspec` até o PL_010f)
        ├── uTrib / qTrib       UB09/10  unidade tributável
        └── vIS                 UB11
```

## XML groups — total level (Grupo W03)

```
total/
├── ICMSTot      ← legacy, mantido na transição
├── ISSQNtot     ← legacy
└── (novos campos no nível total da NF-e)
    ├── ISTot (0-1)               W31   group total do IS
    │   └── vIS                   W33
    ├── IBSCBSTot (0-1)           W34   group total IBS+CBS
    │   ├── vBCIBSCBS             W35
    │   ├── gIBS                  W36
    │   │   ├── gIBSUF (W37)      vDif, vDevTrib, vIBSUF
    │   │   ├── gIBSMun (W42)     vDif, vDevTrib, vIBSMun
    │   │   ├── vIBS              W47
    │   │   ├── vCredPres         W48
    │   │   └── vCredPresCondSus  W49
    │   ├── gCBS (W50)            vDif, vDevTrib, vCBS, vCredPres, vCredPresCondSus
    │   ├── gMono (W57)           vIBSMono, vCBSMono, retenções, anteriores
    │   └── gEstornoCred (W59e)   vIBSEstCred, vCBSEstCred
└── vNFTot (W60)                  valor total da NF-e com IBS + CBS + IS
```

**Key principle**: IS, IBS, CBS são **"por fora"** (added on top, not
embedded). The total NF value (`vNF` em `ICMSTot`) **soma** vIBS + vCBS +
vIS (regra VB01-10).

## CST + cClassTrib model

The traditional `CST` (3 dígitos) classifies tax situation. **NT 2025.002
adds `cClassTrib` (6 dígitos)** — Código de Classificação Tributária — that
links the CST to **specific articles of LC 214/2025** and drives RV
behavior dynamically.

- **The vendored NT PDF does NOT contain these tables.**
  `references/sources/nt/2025/NT_2025.002_*.pdf` is the **layout + RV spec
  only**; its own annex page (82 in v1.40, 95 in v1.51) lists Anexo I/II as *"Tabela a ser publicada"* and
  Anexo III (`cClassTrib`) / IV (`cCredPres`) as published **na aba Documentos →
  Diversos** do Portal Nacional NF-e (`www.nfe.fazenda.gov.br`). The actual
  6-digit codes, the CST table, and the alíquotas live in those **separate
  spreadsheets**. The agent sandbox can't reach `*.fazenda.gov.br`, but the
  public SVRS mirror is reachable, and the NF-e rows of Anexo III + the CST table
  + Anexo IV are **vendored in `@delfrance/schemas`** (#333) — see
  `sources/nt/2025/cClassTrib-CST-tables-SOURCE.md`.
- The first 3 digits of `cClassTrib` mirror the `CST`; the last 3 identify the
  specific legal hypothesis under LC 214/2025.
- Dynamic indicators per cClassTrib row determine if each subgroup (`gDif`,
  `gRed`, `gTribRegular`, `gCredPresOper`, `gTransfCred`, `gIBSCBSMono`,
  etc.) is **vedado** (forbidden), **permitido** (optional), or
  **exigido** (required). Reading the table is mandatory before emitting
  the corresponding subgroup; sending a forbidden subgroup → rejection.

**Regra geral (venda tributada normal):** `CST=000` ("Tributação integral") +
`cClassTrib=000001` — official description **"Situações tributadas integralmente
pelo IBS e CBS"**. This is the standard taxable-sale pair the repo's RTC fixture
uses (`impostoCsosn102ComRtc`). ✅ **Confirmed against the official SVRS table**
(`dfe-portal.svrs.rs.gov.br/Cff/ClassificacaoTributaria`), which lists `000001`
as the CST-000 entry — see `references/sources/nt/2025/cClassTrib-CST-tables-SOURCE.md`.
(An earlier run with the non-existent `000000` returned **cStat=1023**
"Classificação Tributária inexistente".) **Simples Nacional** uses the general
codes — there is **no Simples-specific cClassTrib**, and the IBS/CBS fields são
**facultativos para CRT=1** (UB12-10 só cobra o CRT=3; o CRT=1/2/4 terá NT
futura, a tributação dele começa em 2027). The live homologação test (#313)
validates the full NF-e end-to-end.

Other cClassTrib examples (special cases — descriptions from the vendored SVRS
table, which corrected two swapped pairs this list used to carry):
- `410030` — Estorno de crédito por perecimento, deteriorização, roubo, furto ou
  extravio (tpNFDebito=07)
- `800001` — Fusão, cisão ou incorporação (tpNFDebito=05 / tpNFCredito=05)
- `800002` — Transferência de crédito do associado, inclusive as cooperativas
  singulares (tpNFDebito=01)
- `810001` — Crédito presumido sobre o valor apurado nos fornecimentos a partir
  da ZFM (tpNFCredito=02)
- `811001` — Anulação de crédito por saídas imunes/isentas (tpNFDebito=02)
- `811002` — Débitos de notas fiscais não processadas na apuração (tpNFDebito=03)
- `811003` — Desenquadramento do Simples Nacional (tpNFDebito=08)
- `620004` — Monofásica sobre mistura de EAC com gasolina A em percentual
  **superior** ao obrigatório
- `620005` — Monofásica sobre mistura de EAC com gasolina A em percentual
  **inferior** ao obrigatório

### In-repo validation + picker (#333)

The codes are no longer pure free-text. `@delfrance/schemas`
(`imposto/cclasstrib.ts` + `cclasstrib.data.ts`, **pure, zero-dep** modules next
to the tribute schemas) vendors the **NF-e rows of Anexo III** (97 of 164 on
2026-09-28) and the **CST IBS/CBS table**, each with its `ind_g*` indicators,
plus the validator; `imposto/ccredpres.ts` carries Anexo IV. Two layers:

- **Emit-time (`configuracaoIBSCBSSchema` superRefine → `parseRtcConfig`)**
  enforces **only the structural rule**: `cClassTrib[0:3] === CST` (RV
  UB13/UB14). It is always correct regardless of table staleness, so a bad pair
  fails loud at emission. The same first-3 refine guards `cClassTribIS`/`CSTIS`.
- **UI (the shared `components/imposto/RtcSection`, behind produto + operação +
  categoria)** swaps the two free-text inputs for searchable `Autocomplete`s
  (CST + cClassTrib, filtered by the chosen CST) showing the table descriptions.
  **Free-entry is preserved** — a code the snapshot does not know can be typed;
  `validateCstClassTrib` shows a non-blocking warning (`cst-mismatch` vs
  `not-in-table`). Table *membership* is **never** an emit-time block.

The CST labels are the **official** names (derived from the table). The
indicators (`IND_CST_IBSCBS`, `IND_CCLASSTRIB`) say which groups a code requires
— e.g. CST 800 → `gTransfCred`, 810 → `gCredPresIBSZFM`, 811 → `gAjusteCompet`,
`410030` → `gEstornoCred`. Refresh routine:
`sources/nt/2025/cClassTrib-CST-tables-SOURCE.md`. Still out: `cClassTribIS`
(Anexo II, *a ser publicada*).

## Notas de Débito and Notas de Crédito (new finalities)

NT 2025.002 cria **finalidades** novas em `finNFe` (B25):

```
finNFe = 1 — NF-e normal
finNFe = 2 — NF-e complementar
finNFe = 3 — NF-e de ajuste
finNFe = 4 — Devolução de mercadoria
finNFe = 5 — Nota de crédito       ← NOVO
finNFe = 6 — Nota de débito        ← NOVO
```

Com sub-campos obrigatórios `tpNFDebito` (B25.1) ou `tpNFCredito` (B25.2),
conforme a finalidade.

**`tpNFDebito` valores:**
1. Transferência de créditos para Cooperativas
2. Anulação de Crédito por Saídas Imunes/Isentas
3. Débitos de notas fiscais não processadas na apuração
4. Multa e juros
5. Transferência de crédito na sucessão
6. Pagamento antecipado
7. Perda em estoque (Perecimento, Perda, Furto, Roubo)
8. Desenquadramento do SN
9. Retorno por recusa parcial na entrega (emitida pelo **destinatário**)

⚠️ **v1.60 (dez/2026) bloqueia os tipos 3 e 8**: RV **B25.1-30** →
**cStat 1289** "Rejeição: Tipo de nota de débito bloqueado" para `finNFe=6`
com `tpNFDebito` 03 ou 08 — homologação até 07/12/2026, produção 14/12/2026.
Os valores continuam no enum do XSD (e o ERP mantém 811002/811003 reservados
a eles, pela UB14-60), mas nenhuma nota assim é autorizada; a NT não dá data
de liberação. Os outros sete tipos (01, 02, 04, 05, 06, 07, 09) seguem valendo.

**`tpNFCredito` valores:**
1. Multa e Juros
2. Apropriação de crédito presumido de IBS sobre o saldo devedor na ZFM
   (art. 450, § 1º, LC 214/25)
3. Retorno por recusa total na entrega ou por não localização do destinatário
   na tentativa de entrega
4. Redução de valores
5. Transferência de crédito na sucessão
6. Retorno por recusa parcial na entrega

**Oito** tipos amarram o cClassTrib de todo item (UB14-70/80): débito 01 →
800002, 02 → 811001, 03 → 811002, 05 → 800001, 07 → 410030, 08 → 811003;
crédito 02 → 810001, 05 → 800001. Os demais (débito 04/06/09, crédito
01/03/04/06) são "não limitar". A tabela inversa (UB14-60, cStat 1202) proíbe esses sete
códigos em qualquer outra nota — inclusive numa venda comum. **NF-e de Crédito
tipo 2 (ZFM)** só pode ser emitida a partir de **janeiro/2029** (RV B25.2-30).

### Ajuste SINIEF 49/2025 — obrigatório desde 01/01/2027

Texto consolidado lido no CONFAZ em 28/12/2026 (alterado pelos Ajustes 8, 15, 20,
27 e 34/2026). A cláusula quinta-A (Ajuste 27/2026) obriga **os contribuintes** a
partir de **01/01/2027**, sem exceção para o Simples Nacional. O adiamento da
RTC para 01/03/2027 (Ato Conjunto RFB/CGIBS 27/2026) **não** cita este ajuste.

| Hipótese | Nota | Quem emite |
|---|---|---|
| Recusa total ou destinatário não localizado (cl. 5ª, I) | entrada, `finNFe 5` / `tpNFCredito 03`, natOp “Retorno por Recusa ou não localização”, `refNFe` da saída, `dest` = o da saída | o remetente |
| Recusa parcial, destinatário **não contribuinte** (cl. 5ª, II, a) | idem, `tpNFCredito 06` | o remetente |
| Recusa parcial, destinatário contribuinte (cl. 5ª, II, b) | saída, `finNFe 6` / `tpNFDebito 09` | o destinatário |
| Redução de valores ou quantidades (cl. 4ª) | entrada, `finNFe 5` / `tpNFCredito 04`, justificativa em `infAdFisco` | o remetente |
| Perda em estoque (cl. 3ª) | saída, `finNFe 6` / `tpNFDebito 07`, CFOP 5.927, `dest` = o emitente | o contribuinte |
| Entrega futura com pagamento antecipado (cl. 2ª) | saída, `finNFe 6` / `tpNFDebito 06`, CFOP 5.922/6.922 | o contribuinte |

- A **devolução comum** (`finNFe 4`, o cliente recebeu e devolveu) não está no
  ajuste e não muda.
- É obrigação legal: nenhuma RV da NT 2025.002 v1.62 recusa a `finNFe 4` no
  lugar da `finNFe 5`. SEFAZ também não exige IBS/CBS no crédito 03/04/06 nem no
  débito 09 em produção (UB12-10 “implementação futura”), por isso o ERP os emite
  com a Reforma Tributária desligada. ⚠️ Essa combinação não foi medida contra a
  SEFAZ, e o débito 09 nunca foi transmitido.
- ⚠️ Na recusa parcial (crédito 06 e débito 09) o ajuste pede `refNFe`, mas a RV
  da NT exige `DFeReferenciado` por item (1038) e recusa os dois juntos (1010): o
  ERP segue a RV.
- ⚠️ **Duas RV do débito 09 só entram depois de 01/01/2027** (v1.60, 2ª e 3ª
  etapas): CFOP de devolução obrigatório (I08-140, 327) em 22/02/2027 na
  homologação e **22/03/2027** na produção; referência por item (1038) em
  29/03/2027 e **26/04/2027**. Até lá a SEFAZ autoriza a nota sem elas, então quem
  barra é o ERP: item recusado sem referência **bloqueia** no débito 09
  (`debitoRetornoItemSemReferencia`), enquanto nos outros tipos é só aviso. O CFOP
  o ERP não confere (a tabela não é vendorizada).
- Débito 06 e 07 continuam exigindo a Reforma Tributária ligada.
- **Como emitir o débito 09** (a filial recebeu a entrega de um fornecedor e
  recusou parte dela): operação de **saída**, `finNFe 6`, `tpNFDebito 09`, natureza
  “Retorno por Recusa Parcial”, `dest` = o fornecedor, só os itens recusados. Cada
  item referencia a chave **do fornecedor** e o `nItem` de lá, na aba Fiscal do
  pedido — uma nota do fornecedor por nota de débito (1130). O CFOP tem de ser de
  devolução (I08-140/144, 327/328): 5.949/6.949 não servem. O ERP não importa o XML
  do fornecedor: itens, valores e chave são digitados.
- ⚠️ **Falta no ERP**: o crédito 04 (cl. 4ª, V) e o débito 07 (cl. 3ª, VI) pedem a
  justificativa em `infAdFisco`. `buildInfAdic` só preenche `infCpl`, e nem o
  pedido nem a operação têm um campo para ela: a nota sai sem a justificativa e
  sem aviso.

### Neste repo (#330)

- **Operação**: `finNFe` 5/6 + `tpNFDebito`/`tpNFCredito` (`operacao.ts`); o
  formulário valida B25-110/120, B25.1 e B25.2 com as MESMAS regras do pré-voo
  (`violacoesDaOperacao`). Débito 03/08 (`TP_NF_DEBITO_BLOQUEADOS`,
  `imposto/notaCreditoDebito.ts`) é a violação `tpNFDebitoBloqueado` (1289):
  o formulário não salva a operação, o gerador (`ide.ts`) e o pré-voo do
  `apps/nfe` recusam antes de consumir número, e o painel de ajuste do pedido
  não oferece editor — como crédito 02/05, que o ERP não emite por política. `tpNFCredito` 06 (retorno por recusa parcial) entrou
  com o PL_010f: modo `completo` (exceção da B25-80), referência por item
  permitida (exceção da 1042) e exigida (1038), cClassTrib “não limitar”.
  `tpNFDebito` 09 (PL_010i) é o espelho dele do lado do destinatário: mesmo modo,
  referência por item exigida, cClassTrib “não limitar”.
- **Grupos do item** (`modoGruposImposto`, `imposto/notaCreditoDebito.ts`):
  `somenteIbsCbs` — só `IS` + `IBSCBS`, nenhum ICMS/ISSQN/IPI/PIS/COFINS (B25-80,
  cStat 1001) — para toda nota 5/6, **exceto** crédito 03/04/06 e débito 07/09
  (`completo`, as exceções da própria RV). `buildImpostoXml` e
  `aggregateTotals` recebem o MESMO modo (`modoGruposFor` no `apps/nfe`), então
  det e total não divergem.
- **Recusado antes do número** (`violacoesDoDocumento`): nota 5/6 sem a Reforma
  Tributária ligada, **exceto crédito 03/04/06 e débito 09**
  (`notaAjusteDispensaRtc` — ver “Ajuste SINIEF 49/2025” acima); com ela ligada, item sem `configuracaoIBSCBS` (tipos de `gIBSCBS`
  comum) ou sem os valores do ajuste (tipos de cClassTrib fixo); e os dois
  tipos que o ERP **não emite** (`tipoAindaNaoEmitido`):
  - **crédito 02** (ZFM): proibido antes de 2029 (1145) e exige
    `prod/tpCredPresIBSZFM` (I05k), que não é modelado;
  - **crédito 05** (sucessão): **contraditório na v1.40 e na v1.51** — o 800001 tem CST 800,
    que EXIGE `gTransfCred` (1132), e a UB106-30 só aceita `gTransfCred` em
    nota de DÉBITO (1133). Nenhum item satisfaz as duas. Reconferir na v1.50.

  Emitíveis: **débito 01, 02, 04–07 e 09** (03/08 bloqueados pela SEFAZ, 1289),
  **crédito 01, 03, 04 e 06** (débito 06 autorizado na homologação SEFAZ-SP em
  2026-09-28).
- **Grupos de ajuste** (tipos de cClassTrib fixo, #330 parte 3): o **tipo** dá
  CST + cClassTrib + grupo (`grupoDeAjusteDoTipo`, derivado dos indicadores do
  Anexo III — nunca uma tabela digitada); o **item** dá os valores
  (`itens[*].ajusteRtc = { vIBS, vCBS, competApur }`, editado na aba Fiscal).
  O `configuracaoIBSCBS` do produto **não é lido** — a transferência ou o
  estorno é da operação, não do produto. Nenhum desses CSTs admite `gIBSCBS`
  (`ind_gIBSCBS = 0`), então o grupo de ajuste é o IBS/CBS inteiro do item:

  | Tipo | cClassTrib | Grupo | Regras |
  |---|---|---|---|
  | débito 01 / 05 | 800002 / 800001 | `gTransfCred {competApur, vIBS, vCBS}` (competApur desde a v1.60) | 1129: IBS ou CBS > 0; `competApur` AAAA-MM, mês da emissão ou anterior (UB106a) |
  | débito 02 / 03 / 08 | 811001 / 811002 / 811003 | `gAjusteCompet {competApur, vIBS, vCBS}` | 1171: IBS ou CBS > 0; `competApur` AAAA-MM, mês da emissão ou anterior (UB113). 03/08 bloqueados desde a v1.60 (1289) |
  | débito 07 | 410030 | `gEstornoCred {vIBSEstCred, vCBSEstCred}` + modo `completo` | valores podem ser zero (exceção da UB116-30) |

  **Totais**: `IBSCBSTot` vBC/vIBS/vCBS somam SÓ `gIBSCBS` (W35/W47/W56), então
  uma nota só de ajustes leva `IBSCBSTot` zerado (e presente — W34-20); o
  estorno vai para `IBSCBSTot/gEstornoCred` (W59e–g, 1176/1177).
- **Simples Nacional**: 5/6 são **neutras** na receita bruta (sinal 0, contadas
  em `notasNeutras`) — ajustam IBS/CBS, não o preço de uma venda.
- ⚠️ B25-30/40/50/60 também valem para finNFe 2 (complementar); o módulo cobre
  só a metade do crédito, de propósito.
- ⚠️ I08 (327/328): crédito 03 só aceita CFOP de devolução — a tabela de CFOP
  não é vendorizada, então essa regra fica com a SEFAZ.

### Referência por item — `det/DFeReferenciado` (Grupo VC, #330)

Último filho de `<det>`: `chaveAcesso` (TChNFe) + `nItem` opcional (1–990, o
`det/@nItem` da nota original). Neste repo: `itens[*].dfeReferenciado` no
pedido (editado na aba Fiscal), emitido por `det.ts`. As regras que a SEFAZ
aplica moram em `@delfrance/schemas` (`imposto/regrasDoDocumento.ts`,
`violacoesDoDocumento`) e servem a DOIS lados — o editor mostra como aviso, o
pré-voo do `apps/nfe` recusa antes de consumir número:

⚠️ **A v1.60 renumerou o grupo.** A tabela (e os comentários do código) usa os
números da v1.53; na v1.60+ são: VC02-05 → VC01-20 (1010), VC02-07 → VC01-40
(1042), VC02-10 → VC01-30 (1038), VC02-14 → VC01-50 (321), VC02-40 → VC02-60
(1193) e VC02-50 → VC02-70 (1194). **VC02-40 agora é outra regra**, a 679. Guie-se
pelo cStat.

| cStat | Regra | O que recusa |
|---|---|---|
| 1010 | VC02-05 | `NFref` (por nota) E referência por item juntos |
| 1042 | VC02-07 | referência por item em nota de crédito (exceto `tpNFCredito` 06) |
| 1038 | VC02-10 | falta referência por item em `tpNFDebito` 03/04/09 ou `tpNFCredito` 06 (09: produção só em 26/04/2027) |
| 679 | VC02-40 **(v1.60)** | **saída** cujo item referencia modelo 65, 59 ou NF-e com `tpImp` 6, exceto finNFe 2/4 e débito 03/04 (produção 14/12/2026). O pré-voo barra 65 e 59 (`refItemModeloInvalido`); o `tpImp` 6 a chave não diz, fica com a SEFAZ |
| 321 | VC02-14 | **v1.53** (30/10/2026; homologação até 09/11, produção **16/11/2026**): devolução **sem referência nenhuma** — nem `refNFe` no cabeçalho, nem `DFeReferenciado` no item. As duas juntas são 1010 (VC02-05). Exceção: CFOP 5.921/6.921. ⚠️ v1.40–v1.52 exigiam SÓ por item e **proibiam `refNFe`** — foi o que o #1683 mediu (321 COM e SEM a Reforma Tributária, julgada por item `[nItem: N]`); a SEFAZ-SP homologação passou a aceitar `NFref` sozinho entre 10/11 e 16/11/2026 |
| 255 | B25-40 | **v1.53**: devolução com **mais de um** `NFref` (produção 16/11/2026) |
| 1072 | VC02-20 | mesma chave + nItem em dois itens (sem `nItem`, só a chave) — **v1.53: a regra inteira virou implementação futura**; o pré-voo segue bloqueando, como política (`refItemDuplicada`, sem cStat) |
| 1130 | VC02-30 | mais de uma chave referenciada (exceto `tpNFDebito` 03, `tpNFDebito` 07 — v1.51 — e devolução). v1.53 só explicitou a condição "se item possui DFe referenciado" |
| 1193 | VC02-40 | devolução: emitentes diferentes entre os itens — **v1.53: "CNPJ Base ou CPF"** (a raiz de 8 caracteres; antes, o CNPJ inteiro). Aviso — NFA |
| 1194 | VC02-50 | devolução de saída **referenciando nota de saída** (v1.53): emitente referenciado ≠ destinatário, por **CNPJ Base ou CPF**. Aviso — NFA, e a chave não diz se a referenciada é de saída |
| 1039 | VC03-10 | `nItem` informado em `tpNFDebito` 03 |
| 1048 | VC03-20 | `nItem` ausente (exceto `tpNFDebito` 03) — **v1.53: implementação futura**, `nItem` é opcional |

Política deste repo: referência por item só com a Reforma Tributária ligada na
filial (`emitirReformaTributaria`), como todo o resto da NT 2025.002 — **exceto
na devolução** (finNFe 4), onde ela é OBRIGATÓRIA em todo item, com ou sem a
Reforma Tributária. ⚠️ Desde a **v1.53** isso é **política nossa, não veredito
da SEFAZ**: a SEFAZ voltou a aceitar `NFref` sozinho na devolução, e `nItem`
ficou opcional (VC03-20 virou implementação futura). O pré-voo
(`violacoesDaReferenciaDaDevolucao`, `refItemSemNItem`) continua mais estrito
que a SEFAZ, por política — e por isso esses bloqueios saem SEM cStat: `NFref`
sozinho é `devolucaoSoReferenciaNoCabecalho`, `nItem` ausente é
`refItemSemNItem`, a mesma chave + `nItem` repetida é `refItemDuplicada`. Só a
devolução sem referência nenhuma carrega o 321.

"CNPJ Base ou CPF" no pré-voo (`emitenteDaChave`): CNPJ pelos 8 primeiros
caracteres, CPF inteiro. O campo de 14 da chave não diz qual dos dois carrega —
a **série** diz (NT 2018.001: 910–969 = emitente CPF, com três zeros à
esquerda), então um CPF nunca casa com a raiz de CNPJ que o campo preenchido
aparenta.

**3BA02-50/54/58/64/68** (545 / 546 / 566 / 567 / 581 — valor total, ICMS, FCP,
ICMS UF destino e FCP UF destino da devolução acima da soma das NF-e
referenciadas, NT 2022.005): a **v1.53** as reescreveu na NT 2025.002 com a
condição "se informado documento fiscal referenciado **no cabeçalho**
(`refNFe`)". Como este repo referencia toda devolução por item, nenhuma delas
se aplica às nossas devoluções; o pré-voo não as replica (são regras de banco
de dados da SEFAZ).

⭐ **Devolução — o que a SEFAZ-SP homologação respondeu (#1683, run
37629331453, 2026-10-07 — sob a v1.51)**, devoluções de entrada interestaduais
(CFOP 2202 — NUNCA 1202 numa sonda: o 1.202 estava na lista de exceção da antiga
B25-70 e passaria pelo motivo errado):

| Forma | RTC | cStat |
|---|---|---|
| só `NFref` | ligada | 321 |
| só `NFref` | **desligada** | **321** — a nota de rodapé "RV só com IBS/CBS" NÃO isenta a VC02-14 |
| só `DFeReferenciado` | **desligada** | **100** — referência por item sem RTC é aceita |
| só `DFeReferenciado` | ligada | 100 |
| 2 itens, só o 1º referenciado | ligada | 321 `[nItem: 2]` — julgada por item |

⭐ **Sob a v1.53** (o canário `rtc.homologacao.test.ts`, 1 nota de origem): só
`NFref` com a RTC desligada → **100**. Último 321 em 10/11/2026 17:40Z (run
42866654495), primeiro 100 em 16/11/2026 14:01Z (run 43880761258) — a SEFAZ-SP
implantou na homologação depois do "até 09/11" (a NT avisa que a data varia por
UF). As demais linhas da tabela acima NÃO foram re-medidas.

Em produção, em 07/10/2026, o app legado (sem `DFeReferenciado`) ainda tinha
devoluções só com `NFref` autorizadas — e com a v1.53 elas seguem válidas,
desde que com **um único** `NFref` (B25-40, 255, a partir de 16/11/2026).

**Como o repo cumpre**: `nItem` é uma POSIÇÃO fixada na emissão (este app numera
por `naOrdemDoPedido`; o legado, por uma ordenação instável, com `cProd = sku ??
gtin ?? produtoUid` cortado em 60), então só o XML autorizado diz qual é.
`lerItensDoProc` (`@delfrance/schemas`, regex, tudo-ou-nada) lê os `<det>` do
`xml_nfe_proc` da origem, e `referenciarItensDaDevolucao`
(`@delfrance/data/pedido`) acha a linha de cada item devolvido: `cProd` por
prioridade (sku, gtin, produtoUid), o preço escolhe entre linhas do mesmo
produto, e depois a ORDEM DAS LINHAS; cada linha é reivindicada uma vez (nunca
1072). O que não se acha fica com a chave e `nItem: null` — nunca um número
chutado, porque a SEFAZ não confere se o `nItem` referenciado existe. Os dois
fluxos de devolução (troca #488, integral #551) já gravam as referências; a aba
Fiscal tem "Preencher a partir das NF-e de origem" para o resto.

## Grupo BB — Compras Governamentais

NT 2025.002 **renomeou Grupo BB** (era "antecipação de pagamento", que
migrou para o novo Grupo BC). Agora `BB01` = `gCompraGov`:

```
gCompraGov (0-1)            BB01
├── tpEnteGov               BB02   1=União, 2=Estado, 3=DF, 4=Município,
│                                  5=Consórcio Público, 6=Comitê Gestor IBS
├── pRedutor                BB03   percentual de redução (art. 472/370 LC 214/25)
├── tpOperGov               BB04   1=fornecimento c/ pagamento posterior
│                                  2=recebimento do pagamento c/ fornecimento já realizado
│                                  3=fornecimento c/ pagamento já realizado
│                                  4=recebimento do pagamento c/ fornecimento posterior
└── refDFeAnt (0-99)        BB05   chave de acesso do DFe anterior (44 caracteres)
                                   (PL_010f) tpOperGov 1 e 4: proibida (1195 / BB05-50);
                                   2: exatamente UMA (1196 / BB05-30); 3: obrigatória (BB05-40)
```

**Neste repo (#331)**: só na biblioteca — `buildCompraGov` (`generator/compraGov.ts`)
monta o grupo e recusa a cardinalidade acima e referências duplicadas (BB05-140).
Nenhum pedido carrega `gCompraGov` ainda: o `pRedutor` aplicado às alíquotas de
IBS/CBS de cada item (art. 472/370) e o modelo de dados são o follow-up "full
gCompraGov".

## Grupo BC — Antecipação de Pagamento

Novo grupo, contém o que era o antigo BB:

```
gPagAntecipado (0-1)        BC01
└── refNFe (1-99)           BC02   chaves de NF-e (modelo 55) emitidas anteriormente
                                   para abater parcelas de antecipação
```

RV `11BC01-10`/`20`/`30`: validações que vinculam tpNFDebito=06 (Pagamento
antecipado) a referenciamento via gPagAntecipado.

**Neste repo (#331)**: `pedido.chNFePagamentoAntecipado` (editado na aba Fiscal),
emitido como `ide/gPagAntecipado` só com a Reforma Tributária ligada — com ela
desligada, chaves informadas **recusam** a nota antes do número (não somem em
silêncio). O page model recusa chave que não seja NF-e 55 com DV correto,
duplicada ou além de 99. A existência da nota e o tipo débito 06 (11BC01-20/30)
ficam com a SEFAZ (banco de dados).

## Outras inclusões no Grupo B (Identificação)

| Campo | ID | Descrição |
|---|---|---|
| `dPrevEntrega` | B10a | Data prevista de entrega/disponibilização, **opcional**. Só com finNFe 1 ou 4 (B10a-40); **proibida** com modFrete 1 (FOB), 4 (próprio do destinatário) e 9 (sem transporte) (B10a-50); nunca antes de `dhSaiEnt` (ou `dhEmi`), no máximo 3 meses depois, só a data (B10a-20/30). Atualizável via Evento 112150. **Neste repo (#331)**: derivada de `freteInicial.dataPrevisaoEntrega` (data no fuso do emitente) e **omitida** — nunca recusada — fora das janelas (`dPrevEntregaParaEmissao`). |
| `cMunFGIBS` | B12a | Município de consumo (fato gerador IBS/CBS). Só preenchido quando `indPres=5` (operação presencial fora do estabelecimento) e nem endereço dest nem local de entrega informados. **Não modelado**: toda nota deste ERP tem endereço do destinatário. |
| `cIndOp` | B25d | Código indicador do local da operação de fornecimento, **opcional** (proibido na NFC-e, B25d-10; conforme a tabela "Código Indicador de Local da Operação", B25d-20). Os códigos `010104` (leilão judicial / licitação pública) e `010105` (constatação de irregularidade) **exigem** o grupo `<retirada>` (B25d-30, 1110). **Não modelado**: o ERP não emite `<retirada>`. |

## Outras inclusões no Grupo C (Emitente)

| Campo | ID | Descrição |
|---|---|---|
| `ISUFEmit` | C22 | Inscrição SUFRAMA do emitente. Obrigatório quando operação se beneficia de alíquota zero CBS em ZFM/ALC (arts. 451 e 466 LC 214/25). 8-9 dígitos. Município do emitente só da ZFM/ALC (C22-10, 1185 — 12 municípios listados na NT); DV validado em C22-20 (1186). **Neste repo (#331)**: `filial.isuf`, emitido só com a Reforma Tributária ligada; a C22-10 é recusada antes do número (`MUNICIPIOS_SUFRAMA_EMITENTE`); a C22-20 fica com a SEFAZ — a NT não publica o algoritmo do DV. |

## Eventos novos da RTC (todos para NF-e modelo 55)

| Código | Evento | Autor |
|---|---|---|
| `112110` | Informação de efetivo pagamento integral (libera crédito presumido) | Emitente |
| `112120` | Importação em ALC/ZFM não convertida em isenção | Emitente |
| `112130` | Perecimento/perda/roubo/furto em transporte CIF | Emitente |
| `112140` | Fornecimento não realizado com pagamento antecipado | Emitente |
| `112150` | Atualização da Data de Previsão de Entrega | Emitente |
| `211110` | Solicitação de Apropriação de crédito presumido | Emitente ou Destinatário |
| `211124` | Perecimento em transporte FOB (autor adquirente) | Destinatário |
| `211128` | Aceite de débito na apuração por emissão de nota de crédito | Destinatário |
| `211130` | Imobilização de Item (ativo imobilizado) | Destinatário |
| `211140` | Solicitação de Apropriação de Crédito de Combustível | Destinatário |
| `211150` | Solicitação de Apropriação de Crédito (depende da atividade do adquirente) | Destinatário |
| `212110` | Manifestação sobre Pedido de Transferência de Crédito de IBS em Sucessão | Sucessora |
| `212120` | Idem CBS | Sucessora |
| `412120` | Manifestação do Fisco sobre Pedido de Transferência IBS Sucessão | Fisco |
| `412130` | Idem CBS | Fisco |
| `110001` | **Cancelamento genérico de qualquer evento** acima | Mesmo autor do evento cancelado |

> **Lote de eventos**: o WS de eventos historicamente aceita até 20 eventos
> em uma requisição, mas a NT **orienta explicitamente** que para esses
> novos eventos da RTC sejam enviados **individualmente** (lote de 1)
> para evitar perda de controle em rejeições parciais. Sugere que **futuramente
> o uso de lote para eventos será eliminado**.

Evento **`211120` (Destinação para consumo pessoal) foi removido** —
revogado pela LC 227/2026.

## Resposta da SEFAZ — cStat agora tem 4 dígitos

NT 2025.002 §5.1 alterou o schema:

- **`cStat` aumentado de 3 → 4 dígitos** (tipo `3-4` no leiaute novo).
  A nova faixa numérica destina-se às rejeições exclusivas dos novos
  impostos. Códigos legados continuam com 3 dígitos.
- **`nProt` aumentado para 15 ou 17 dígitos** (NFC-e em algumas UFs
  estava perto do esgotamento da numeração).
- O alargamento mora nos tipos `TStat` (`[0-9]{3,4}`) e `TProt`
  (`[0-9]{15}|[0-9]{17}`) de `tiposBasico_v4.00.xsd` e, para a família de
  eventos, de `tiposBasico_v1.03.xsd` — ambos já vendorizados (PL_010c/PL_010d).
  Todo root de resposta que os usa herda: `retEnviNFe_v4.00`,
  `retConsReciNFe_v4.00`, `retConsSitNFe_v4.00`, `retInutNFe_v4.00`,
  `retEnvEvento_v1.00`, `retConsStatServ_v4.00` (e o `detEvento` de
  cancelamento, que carrega o `nProt` armazenado).
- Duas exceções que **não** alargaram: `retEvento/infEvento/@Id` continua
  `ID[0-9]{15}` (schema da SEFAZ — se ela devolver 17 dígitos ali, nosso gate
  de entrada recusa a resposta de um evento já registrado; um reenvio de
  cancelamento recupera via 573), e o pacote de Consulta Cadastro 2.00
  (`generated/conscad`) mantém `TStat` com 3 dígitos.

**Implicação para o código**: um cStat vindo da SEFAZ já passou pelo gate XSD.
Para um valor que não passou (armazenado, montado à mão) use `isCStat`
(`packages/integrations/nfe/src/state/index.ts`) — nunca um regex local. O
`classifyCStat` compara strings exatas, então todo código de 4 dígitos da RTC
cai em `rejeitada` → `done-rejected`, que é o tratamento certo. Pins:
`test/xsd/larguras-cstat-nprot.test.ts` e `test/danfe/nprot-17.test.ts`.

## Principais novas RVs (rejeições)

Categorização por área. Lista completa no PDF (~150 RVs novas).

### Identificação e finalidades

| RV | cStat | Quando rejeita |
|---|---|---|
| `B10a-10` | 1153 | NFC-e com dPrevEntrega informado |
| `B10a-20` | 1154 | dPrevEntrega > 3 meses após dhSaiEnt |
| `B10a-30` | 1155 | dPrevEntrega anterior a dhSaiEnt |
| `B10a-40` | 1156 | dPrevEntrega informado para finNFe ≠ 1 (normal) ou 4 (devolução) |
| `B25-30` / `B25-40` | 254 / 255 | NF referenciada ausente / mais de uma — finNFe=2 e crédito 01/03/04 |
| `B25-50` / `B25-60` | 269 / 678 | NF referenciada de outro CNPJ / outra UF — finNFe=2 e crédito 03/04 |
| `B25-65` | 1027 | crédito 02 (ZFM) com NF referenciada |
| `B25-80` | 1001 | Crédito/Débito com ICMS/ISSQN/IPI/II/PIS/COFINS(-ST)/ICMSUFDest/impostoDevol (exceto crédito 03/04/06 e débito 07/09) |
| `B25-100` | 1003 | NF-e de Crédito referenciando modelo ≠ 55 (crédito 03 aceita 65) |
| `B25-110` / `B25-120` | 1161 / 1162 | crédito que não é entrada / débito que não é saída |
| `B25.1-10` / `B25.1-20` | 1139 / 1009 | `tpNFDebito` sem finNFe=6 / finNFe=6 sem `tpNFDebito` |
| `B25.1-30` | 1289 | finNFe=6 com `tpNFDebito` 03 ou 08 — tipo bloqueado (v1.60; homologação até 07/12/2026, produção 14/12/2026) |
| `B25.2-10` / `B25.2-20` | 1163 / 1164 | `tpNFCredito` sem finNFe=5 / finNFe=5 sem `tpNFCredito` |
| `B25.2-30` | 1145 | NF-e de Crédito tipo 2 (ZFM) com ano emissão < 2029 |
| `B25.2-40` | 1152 | crédito 03 (retorno) que não é entrada |

### IBS/CBS — Item

| RV | cStat | Quando rejeita |
|---|---|---|
| `UB12-10` | 1115 | **IBS/CBS não informado** — homologação: CRT=3 com `dhEmi` ≥ 01/07/2026; produção: **implementação futura** (v1.51+; CRT=1/2/4 em NT futura). Exceções: NF-e devolução/complementar referenciando NF-e anterior a **2027** (v1.53: na devolução, chave no cabeçalho ou no item); combustíveis na tabela monofásica. |
| `UB13-10` | 1020 | CST IBS/CBS inexistente |
| `UB13-20` | 1021 | gIBSCBS informado quando CST não permite |
| `UB13-30` | 1022 | gIBSCBS ausente quando CST exige |
| `UB14-10` | 1023 | cClassTrib inexistente |
| `UB14-20` | 1024 | cClassTrib incompatível com CST |
| `UB14-60` | 1202 | cClassTrib vinculado a um tipo de nota (410030, 800001/2, 810001, 811001/2/3) em outra nota |
| `UB14-70` / `UB14-80` | 1200 / 1201 | cClassTrib diferente do exigido pelo `tpNFDebito` / `tpNFCredito` |
| `UB16-10` | 1104 | Base de cálculo IBS/CBS difere do somatório |
| `UB18-10` | 1026 | pIBSUF inválida para o ano (0,1% em 2025-2026, 0,05% em 2027-2028) |
| `UB35-10` | 1041 | vIBSUF difere do calculado |
| `UB56-10` | 1037 | pCBS inválida (0,9% em 2025-2026; alíquota efetiva após 2027) |
| `UB66a-10/20` | 1190/1191 | gALCZFMCBS sem ISUFEmit OU produto fora da lista permitida em ZFM |

### Total

| RV | cStat | Quando rejeita |
|---|---|---|
| `W07-10` | 564 | Total dos itens difere do somatório (incluindo IBS/CBS/IS via indTot=1) |
| `W34-10/20` | 1118/1119 | Total IBSCBSTot informado/ausente incorretamente |
| `W47-10` | 1085 | Total IBS difere da soma dos vIBS dos itens |
| `W56-10` | 1091 | Total CBS difere da soma dos vCBS |
| `W60-10` | 1094 | vNFTot difere da soma dos vItem |

## Notas para implementação

1. **`indTot` matters**. O total geral W07 considera apenas itens com
   `prod/indTot=1`. Pareça que muda nada, mas com IBS/CBS o cálculo do
   item agora inclui esses tributos no `vItem`.
2. **`pAliqEfet` é calculada**, não informada por mão. Fórmula em UB28-10:
   - Sem compra governamental: `pAliqEfet = pIBSUF × (1 - pRedAliq/100)`
   - Com compra gov: `pAliqEfet = pIBSUF × (1 - pRedAliq/100) × (1 - pRedutor/100)`
   - 4 casas decimais, arredondamento na última.
3. **Crédito presumido em condição suspensiva** (`vCredPresCondSus`) só
   pode ser usado a partir de **2033** (UB126-10 / UB130-10).
4. **Cashback** (`gDevTrib`): valor de devolução de tributo aplicável a
   energia elétrica, água, esgoto, gás natural — conforme arts. 117/118
   LC 214/25.
5. **Eventos não devem ser enviados em lote** para a RTC; a NT orienta
   explicitamente envio individual.
6. **Não somar vIBS/vCBS/vIS em 2025 e 2026** ao `vItem` para garantir
   compatibilidade durante a transição (Exceção 1 das RVs VB01-10/20).

## Schemas

| Arquivo | Propósito |
|---|---|
| `DFeTiposBasicos_v1.00.xsd` | Tipos básicos compartilhados (CST, cClassTrib, etc.) |
| `nfe_v4.00.xsd` | Layout da NF-e atualizado |
| `envEventoNFe_v9.99.xsd` | Wrapper genérico de envio de eventos |
| `e112110_v1.00.xsd` … `e412130_v1.00.xsd` | Schemas específicos por evento (um por código de evento listado acima) |

Quando este projeto regenerar tipos TypeScript a partir dos XSDs (vide
`codegen.md`), incluir esses schemas — eles ainda não estão sob
`packages/integrations/nfe/generated/`.

## PL_010i_v1.02 (NT 2025.002 v1.60 + NT 2026.011) — o que o pacote mudou

Publicado no Portal em **07/12/2026**; implantação “até 07/12/2026” na
homologação e **14/12/2026** na produção (1ª etapa da v1.60). Vendorizado sobre
o PL_010f do mesmo jeito: só `leiauteNFe_v4.00.xsd` e `DFeTiposBasicos_v1.00.xsd`
mudaram de conteúdo. É **cumulativo** — traz também o PL_010g/PL_010h (NT
2026.006 `gPgtoVinc`; NT 2026.008 `vUnComLiq`/`vProdLiq`/`vProdLiqTot`), que
nunca foram vendorizados sozinhos. A pasta `Evento/` do zip (eventos da RTC, NT
2026.011) **não** foi vendorizada. Proveniência e sha256 em `MANIFEST.json`;
pinado por `test/xsd/pl010i.test.ts`, que falha contra o PL_010f (verificado).

- ⚠️ **`gTransfCred/competApur` (UB106a, `TCompetApur`, 1-1) é o PRIMEIRO
  filho do grupo.** A homologação da SEFAZ-SP passou a exigir em **08/12/2026**:
  o débito 05 sem o campo voltou **cStat 225** (“Falha no Schema XML do lote”)
  com um `protNFe` **sem `chNFe`** — o `NFeAutorizacao` quebrava na validação
  da resposta até o #2381 (`validateRetEnviNFe`) tornar o cStat legível.
  Débito 01 e 05 agora exigem a competência como o `gAjusteCompet`:
  `grupoExigeCompetencia` (`@delfrance/schemas`) é a regra única que o
  `buildIBSCBSAjuste`, a `violacoesDoDocumento` e a aba Fiscal leem.
- **`det/DFeReferenciado` repete** (`maxOccurs` 99, débito de perda): o `parse`
  devolve lista; o DANFE junta as chaves de todas.
- **`tpNFDebito` 09** (retorno por recusa parcial, do destinatário): emitido — ver
  “Ajuste SINIEF 49/2025”.
- Opcionais novos que não emitimos: `indBemMovelUsado` 2/3,
  `gEstornoCred/dPerda`, `xDecPag`, `gRedBC`, `indTransicao408`, `gTribSN`,
  `gIdentificacaoAdicional` (emit/dest), `gContranotaPR`, `identProd`,
  `gPagAntecipado`/`gRefNFe` no item, `cCIBObra`, `nDPI`.

## PL_010f_v1.04 (NT 2025.002 v1.50/v1.51) — o que o pacote mudou

Vendorizado sobre o PL_010d: só `leiauteNFe_v4.00.xsd` e
`DFeTiposBasicos_v1.00.xsd` mudaram de conteúdo (os outros três arquivos do zip
diferem só no `
` final). Pinado por `test/xsd/pl010f.test.ts`, que também
falha contra o pacote anterior (verificado):

- **`tpNFCredito` 06** — retorno por recusa parcial na entrega.
- **`ide/cIndOp`** (6 dígitos, entre `indIntermed` e `procEmi`) — não modelado
  (os códigos que o usam exigem `<retirada>`) — e **`emit/ISUFEmit`** (8–9
  dígitos, depois de `CRT`) — emitido desde o #331, a partir de `filial.isuf`.
- **`emit/IE` virou opcional.** O DANFE imprime o campo vazio quando falta.
- **`vNFTot`** passou de `TDec_1302Opc` a `TDec_1302`: aceita `0.00`.
- **`IS/pISEspec` → `IS/adRemIS`.** ⚠️ O XSD nunca foi uma escolha entre os
  modos: com o grupo de valores aberto, `vBCIS` e `pIS` são SEMPRE
  obrigatórios, depois `adRemIS` opcional e o par `uTrib`+`qTrib`. O caminho
  “por unidade” do `buildIS` emitia `pISEspec` sozinho — inválido em todo
  pacote; agora leva a base, `pIS` 0 e `adRemIS`. (A UB13-40 soma
  `qTrib × adRemIS / 100` ao valor — “implementação futura”, e o `/100` para
  uma alíquota POR UNIDADE parece erro do texto; mantivemos `qTrib × adRemIS`.)
- **`gIBSCBS` passou a ser `TCIBS_NFe`** — idêntico ao `TCIBS` anterior mais
  o `gCBS/gALCZFMCBS` opcional: nosso XML não muda.
- **Monofásica reestruturada** (`gIBSMonoAdRem`/`gIBSMonoAdValorem`,
  `gCBSMonoAdRem`/`gCBSMonoAdValorem`) — não emitimos monofásica.
- **`protNFe/infProt`**: o par `cMsg`+`xMsg` pode repetir até 5 vezes e `xMsg`
  vai a 255. O codegen não propaga `maxOccurs` de uma `xs:sequence` aos filhos
  (vide `codegen.md`), então o `parse` fica com a PRIMEIRA mensagem; nada lê
  esses campos hoje.
- **Regras da v1.51 que tocam o que emitimos**: B25-80 ganhou exceções para o
  débito 06 (PIS/COFINS em 2026 e IPI **permitidos**, não exigidos — o débito
  06 continua só IBS/CBS); VC02-30 isenta o débito 07; VC02-14 (devolução)
  passou a exigir referência **por item**, sem a lista de CFOPs de exceção, e
  iria à produção em **05/10/2026** — com ou sem a Reforma Tributária, como a
  homologação confirmou (#1683). ⚠️ A v1.52 adiou para 03/11 e a **v1.53
  desfez**: cabeçalho OU item (ver "Referência por item" acima). Crédito 02 e
  05 seguem recusados pelos mesmos motivos da v1.40. A v1.51 também riscou a
  produção da UB12-10 (03/08/2026 → implementação futura).

## Anexos do NT 2025.002

Per the NT's own annex page (**82** in v1.40, **95** in v1.51), **none of these
annex tables are embedded in the PDF** (verified in both vendored PDFs — they
carry the layout, RVs and events, but no code lists):

- **Anexo I** — NCM do Imposto Seletivo (NCMs sujeitos a IS). *"Tabela a ser publicada."*
- **Anexo II** — Tabela `cClassTribIS` (classificação do IS). *"Tabela a ser publicada."*
- **Anexo III** — Tabela `cClassTrib` (classificação do IBS/CBS).
  Publicada **na aba Documentos → Diversos** do Portal Nacional NF-e.
- **Anexo IV** — Tabela `cCredPres` (crédito presumido). Idem (Documentos → Diversos).

Estas tabelas **não são versionadas neste skill** — são dados operacionais que
mudam fora do ciclo de NT (e o sandbox não acessa `*.fazenda.gov.br`). Consultar
o Portal antes de implementar mapeamento. O par regra-geral
(`CST=000` + `cClassTrib=000001`) está em "CST + cClassTrib model" acima.

**Onde obter + status de publicação + mirror acessível (SVRS):** veja
`sources/nt/2025/cClassTrib-CST-tables-SOURCE.md` — a `cClassTrib` está
**publicada desde 06/05/2025** (`.xlsx`, Portal NF-e → Documentos → Diversos).

## Implementation status in this repo (#313)

The RTC **infrastructure** is built for **Simples Nacional**, gated **off by
default** (PR #313). What exists:

- **Wire types already in codegen.** `generated/moc7.0/types/nfe-schema.ts`
  carries `TTribNFe` (item `IBSCBS`), `TCIBS`, `TIS`, `TIBSCBSMonoTot`
  (`IBSCBSTot`), and the `total` slots. The serializer is META-driven —
  **no XSD regen** was needed for the core layout.
- **Builders** in `packages/integrations/nfe/src/tribute/rtc.ts`:
  `buildIBSCBS` (item Grupo UB), `buildIS` (item IS), `computeRtcItemValues`
  (shared item↔total math), `parseRtcConfig` (strict build-time validation;
  throws `NFeTributeError`, so `apps/nfe` reports a draft as a per-item 400).
  Only the **"tributação integral"** shape is modelled (CST + cClassTrib +
  IBS-UF/Mun + CBS); diferimento / redução / monofásica / crédito presumido
  are follow-ups.
- **Input schema** `configuracaoIBSCBSSchema` in `tribute/schemas.ts`. On
  `impostoSchema` it is stored **leniently** (`z.unknown`) so a half-filled
  registration never breaks the resolver (which falls through on parse
  failure); the strict shape is enforced only at emit time by `parseRtcConfig`.
- **The 2025–2026 transition rule is honored**: `ICMSTot.vNF` is **never**
  changed; the RTC tributes ride "por fora" in `IBSCBSTot` / `ISTot` /
  `vNFTot` (RV VB01-10 Exceção 1).
- **Gate**: per-filial `nfeConfig.emitirReformaTributaria` (default `false`),
  toggled in the filial NF-e config screen, threaded as `{ emitRtc }` from the
  orchestrator into `buildImpostoXml` / `aggregateTotals`. Flag **off ⇒ emitted
  XML byte-identical to pre-RTC**.
- **Registration UI**: the RTC editor is the shared `components/imposto/RtcSection`
  (CST, cClassTrib, IBS-UF/Mun + CBS alíquotas + optional IS), rendered behind the
  produto, operação and categoria screens via `ImpostoConfigEditor` (#352). CST +
  cClassTrib are searchable `Autocomplete`s driven by the vendored table (#333),
  with free-entry + a non-blocking compatibility warning.
- **Codes are validated, not pure free-text (#333)** — the NF-e rows of Anexo III,
  the CST IBS/CBS table (with indicators) and Anexo IV live in `@delfrance/schemas`
  (`imposto/cclasstrib*.ts`, `imposto/ccredpres.ts`); the emit-time schema
  enforces the structural `cClassTrib[0:3] === CST` rule, and the UI warns on
  unknown/mismatched codes while still allowing free-entry. `cClassTribIS`
  (Anexo II) is still unpublished. See "CST + cClassTrib model" → "In-repo
  validation + picker (#333)".
- **Live homologação proof**: `test/operations/rtc.homologacao.test.ts` (serie
  4) emits a CRT=1 NF-e with the RTC groups against SEFAZ-SP homologação and
  asserts `cStat=100` — advisory in `ci-nfe.yml`'s `nfe-live` job, fatal on
  `workflow_dispatch`. Its cClassTrib `000001` is a row of the vendored table;
  only the alíquotas are test values.

**Deferred (tracked follow-ups):** the categoria RTC view; `finNFe` 5/6 (nota de crédito/débito);
Grupo BB/BC + the Grupo B additions; the new RTC events (112110…412130);
and RTC activation for CRT=3 (Phase D,
#312). **A Simples Nacional filial does not turn `emitirReformaTributaria` on**: from
01/03/2027 it sends another group, `gTribSN` (`simples-ibs-cbs.md`).
