# Notas Técnicas — chronological NT changelog (NF-e modelo 55)

This is the index of every NT relevant to NF-e modelo 55 layout 4.00 still in
effect, with one-line summary, production date and which skill files each
amends. Use it to triage: "is NT XXXX.YYY relevant to the change I'm
making?"

Source PDFs live under `references/sources/nt/<year>/`. **In-tree, not
downloaded at runtime** (sandbox blocks `*.fazenda.gov.br`).

Coverage: NT 2011 onwards. Pre-2011 NTs (layout 1.x/2.x) were pruned —
the MOC 7.0 baseline already subsumes them and the layouts they amended
are obsolete.

Where a row says "details: PDF", read the original NT from
`references/sources/nt/<year>/`; the one-liner here is a triage hint, not a
substitute.

## 2026 (in progress)

| NT | Production | Topic | Skill impact |
|---|---|---|---|
| **`2026.012 v1.00`** | campos: 15/03/2027 · **obrigatórios: 05/04/2027** (teste 25/01 e 15/03/2027) | **Valor final do produto** (preço de gôndola): `vUnComFinal`/`vProdFinal` (I11e/f), o final de desconto, frete, seguro e outras despesas, e os totais W01b–j | ⚠️ **Afeta toda NF-e.** Lida em 28/12/2026, **PDF não vendorado**. A RV I11d-30 (**cStat 1369**) recusa o item sem os valores finais **sem exceção por CRT**; 1372–1375 fazem o mesmo para frete, seguro, desconto e outras despesas maiores que zero. No CRT 1 o IBS/CBS não é somado de novo ao valor final (§4.3). O ERP não emite esses campos e o XSD vendorado não os tem. |
| **`2026.007 v1.00`** | **teste 01/09/2026 · prod 03/11/2026** | **Emissão por Contribuinte exclusivo do IBS/CBS + RVs de cadastro LCC-RFB** | **MAJOR para os testes live.** §5.10 obriga todo CNPJ citado (emitente `C02`, destinatário `E02`, retirada `F02`, entrega `G02`, autor de evento) a existir na **LCC-RFB** — réplica nacional do cadastro CNPJ da RFB — e a estar `02-Ativa`. Novos cStat **178–186**, numa faixa que nenhuma tabela pública catalogava. É a causa do `181` em `emission.homologacao` e do `178` em SVC-AN (#1471, #1612). Também permite NF-e **sem IE** para contribuinte exclusivo de IBS/CBS (RVs C17-11/42/43, C18-50) e veda NFC-e a esse emitente. Detalhe em `cstat-rejeicoes.md` §178–186. |
| `2026.006 v1.00` | — | ⚠️ **não vendorada — conteúdo não lido** | Desconhecido. Baixar do portal e vendorar antes de assumir irrelevância. |
| **`2026.005 v1.01`** | campos: 14/12/2026 · evento 412140: futura | **Simples Nacional**: `tpRegimeIBSCBS` (C21a), `cAtivSN` por item (I17d), `gTribSN` (UB115a) | Lida em 28/12/2026, **PDF não vendorado**. Um CRT 1 sem o regime regular do IBS/CBS “deve informar” `cAtivSN` (01 = revenda) e não informa `gIBSCBS`; a NT não traz RV que recuse a falta. O ERP não emite nenhum dos três. |
| **`2026.004 v1.01`** | **teste 01/06/2026 · prod 01/07/2026** | Altera schema NFC-e/NF-e — **CNPJ Alfanumérico** | ✅ **Schema pack trocado e tipos regerados** — `PL_010d_v1.03` vendorado, substituindo `PL_010c` (ver `sources/nt/2026/` e o `MANIFEST.json`). `TCnpj`/`TCnpjVar` → `[0-9A-Z]{12}[0-9]{2}`, `TCnpjOpc` → `[0-9]{0}|[0-9A-Z]{12}[0-9]{2}`, `TChNFe` → `[0-9]{6}[0-9A-Z]{12}[0-9]{26}`, `infNFe/@Id` idem. ⚠️ A janela alfanumérica da chave é **exatamente as posições 6–17** (o corpo de 12 caracteres do CNPJ); os 2 DV do CNPJ e todo o resto seguem numéricos — por isso os consumidores de `chave.slice(6,20)` continuam corretos. O pacote traz de carona o grupo PAA da NT 2026.001 (`infPAA`/`PAASignature`). Pinado por `test/xsd/cnpj-alfanumerico.test.ts`. |
| `2026.003 v1.00` | — | ⚠️ **não vendorada — atribuição não verificada** | Esta linha dizia "DANFE Simplificado Tipo 2", mas esse é o assunto da **2026.002** (verificado na capa do PDF vendorado). Sem o PDF da 2026.003 não há como dizer do que ela trata. |
| `2026.002 v1.00` | Maio/2026 | **Operações de vendas presenciais e não presenciais com impressão do DANFE Simplificado Tipo 2** | Out of scope — layout **NFC-e** (modelo 65). Nosso DANFE modelo 55 está em `references/danfe.md`; o Tipo 2 simplificado não. ⚠️ Corrigido: a tabela antes marcava esta linha como "tbd" e atribuía o assunto à 2026.003. Título lido da capa de `sources/nt/2026/NT_2026.002_v1.00.pdf`. |
| `2026.001 v1.00` | — | PAA — Pagamento Antecipado de Adquirente | New flow related to RTC; cross-reference with `rtc-ibs-cbs-is.md` (gPagAntecipado Grupo BC). |

⚠️ **A numeração das NTs não é densa aqui** — este repositório só conhece as que
alguém vendorou à mão. `*.fazenda.gov.br` é bloqueado pelo proxy de egresso do
sandbox (ver o cabeçalho deste arquivo), então **nenhum agente consegue baixar
uma NT**: peça o PDF ao humano e coloque-o em `sources/nt/<ano>/`. A 2026.007 só
entrou aqui porque foi enviada dessa forma, e ela já havia quebrado o CI duas
vezes (#1471 em 03/09, #1612 em 17/09) enquanto estava ausente.

> **LCC-RFB ≠ NT 2024.002.** A LCC-RFB é descrita num **Boletim Técnico**, série
> distinta das Notas Técnicas. Não confundir `Boletim Técnico 2024.002` com a
> `NT 2024.002` (eConf — confirmação eletrônica) da tabela de 2024 abaixo:
> mesmo número, séries diferentes, assuntos sem relação. As RVs que o CI
> encontra estão na **NT 2026.007**, que é o que está vendorado.

> **CNPJ Alfanumérico**: a separate companion document
> `DFe NTCJ 2025.001 CNPJ Alfa v1.00` (under `nt/2025/`) introduces the
> alphanumeric CNPJ format (RFB Instrução Normativa 2.229/2024). The NF-e
> schemas were updated by NT 2026.004 and **the pack swap is done** (row above).
> ⚠️ The correct shape is `[0-9A-Z]{12}[0-9]{2}` — **not** `[0-9A-Z]{14}`: the two
> check digits stay numeric. `validateCNPJ` in `@delfrance/core/documents` already
> implements it (módulo 11 weighting each character by `charCodeAt − 48`) and is
> the canonical implementation — reuse it, never re-derive it.
> ⚠️ **Existing CNPJs never become alphanumeric**; only newly registered ones do,
> so our own emitente CNPJ will not change format on its own — it becomes real
> the day a NEW filial is opened. The application nonetheless supports it end to
> end since #1619: `filial.cnpj` accepts `[0-9A-Z]{12}[0-9]{2}`, `computeCDV`
> weights by `ASCII − 48`, and the DANFE/ZPL renderers carry the letters through
> to the barcode. We must of course still accept alfa from every counterparty.
> ✅ **The migration is COMPLETE.** Both the schema and the application layer
> are migrated: #1615 (schema pack), #1616 + #1618 (every counterparty field,
> the PII-redaction regexes, `raizCnpj`, the Melhor Envio PJ/PF split, the CNPJ
> lookup gates), #1620 (the homologação fixture) and #1619 (the emitente —
> `filial.cnpj`, the chave de acesso and its DV, the filial `CnpjInput`, the
> DANFE chave and its Code 128 subset). ⚠️ Two things stay numeric-only ON
> PURPOSE and are not gaps: `filial.ie`/`iest`/`imun` (Inscrição Estadual is a
> state register, untouched by IN 2.229/2024) and `consultaCnpj.ts`'s BrasilAPI
> gate (the public base genuinely cannot answer for an alfa CNPJ — SEFAZ
> Consulta Cadastro is the only registry that can).

## 2025 — the big year

| NT | Production | Topic | Skill impact |
|---|---|---|---|
| **`2025.002 v1.60`** (dez/2026) — schema **PL_010i_v1.02** (07/12/2026) | **1ª etapa: homologação até 07/12/2026, produção 14/12/2026**; 2ª 22/03/2027; 3ª 26/04/2027 | **Reforma Tributária — novos campos em três etapas** | Vendorizado só o schema; a NT em si **não** foi destilada. ⚠️ `gTransfCred/competApur` (UB106a) virou **1-1**: sem ele, cStat 225 (SEFAZ-SP homologação desde 08/12/2026) — emitido por `buildIBSCBSAjuste`, regra única `grupoExigeCompetencia`. RV B25.1-30 (cStat 1289) bloqueia `tpNFDebito` 03 e 08 — o pré-voo recusa as duas (`TP_NF_DEBITO_BLOQUEADOS`, #2387). Vide `rtc-ibs-cbs-is.md` § PL_010i. |
| **`2025.002 v1.53`** (out/2026; v1.40 mai/2026, v1.50 jun/2026, v1.51 jul/2026, v1.52 set/2026) | **Homologação 01/07/2026 (CRT=3); produção: UB12-10 "implementação futura" (v1.51+)** | **Reforma Tributária — IBS/CBS/IS** | **MAJOR.** Full new tax layer (Grupo UB item-level, Grupo W03 totals), new finalities (Crédito/Débito), cClassTrib, new events 112110-412130, cStat ampliado a 4 dígitos, nProt a 15/17. v1.50 reformulou a monofásica de combustíveis; v1.51 alterou B25-80, VC02-14 (devolução só por item, produção 05/10/2026), VC02-30, UB112-10, UB116-10, UB131-20 e o cronograma da UB12-10 (riscou a produção em 03/08/2026 e o CRT=1/2/4 em 04/01/2027: em produção o IBS/CBS segue obrigatório por lei, mas não por RV). v1.52 (set/2026) adiou a VC02-14 para 03/11 e corrigiu a VC02-50; **v1.53** (publicada 30/10/2026, produção 16/11/2026) devolveu o `refNFe` à devolução — cabeçalho OU item, nunca os dois; a VC02-14 (321) só recusa a falta dos dois —, limitou o cabeçalho da devolução a um `NFref` (B25-40, 255) e tornou `nItem` opcional (VC03-20 virou implementação futura). As outras RVs da v1.53, revisadas em 30/11/2026: VC02-20 (1072) virou implementação futura (o pré-voo segue bloqueando, como política); VC02-40/50 (1193/1194) comparam **CNPJ Base ou CPF**, e a 1194 só vale se a nota referenciada for de saída; VC02-30 e VC03-20 ganharam a condição "se item possui DFe referenciado"; UB12-10 ganhou a nota "na devolução, chave no cabeçalho ou no item" (exceção pré-2027); 3BA02-50…68 (545/546/566/567/581, teto de valor da devolução) só se aplicam com `refNFe` no cabeçalho — nunca às nossas devoluções, referenciadas por item. XSD pack **PL_010f_v1.04** vendorizado (`tpNFCredito` 06, `cIndOp`, `ISUFEmit`, `emit/IE` opcional, `IS/adRemIS`, `tpImp` 6 = DANFE Simplificado Tipo 2). Dedicated reference: `rtc-ibs-cbs-is.md` (seção PL_010f). |
| **`2025.001 v1.03`** | **03/11/2025** | **Simplificação Operacional** | **MAJOR.** Síncrono mandatório para lote=1 (cStat 452); atraso na emissão reduzido de 30→7 dias; novas RVs em cobrança/pagamento; NFC-e QR Code v3. Dedicated reference: `sincrono-vs-assincrono.md`. cstat-rejeicoes.md atualizado. |

## 2024

| NT | Topic | Skill impact |
|---|---|---|
| `2024.003 v1.10` | Produtos AGRO NF-e (detalhamento de campos agro) | Item-level fields para produtos agropecuários — schemas/nfe.ts pode precisar de ajustes para emitentes do agronegócio. |
| `2024.002 v1.00` | eConf — confirmação eletrônica | Novo evento. Em homologação no momento da prune (mai/2026). Verificar status em produção antes de implementar. |
| `2024.001 v1.20` | Detalhes técnicos diversos (details: PDF) | Minor — consultar PDF. |

## 2023

| NT | Topic | Skill impact |
|---|---|---|
| **`2023.002 v1.02` (Out/2026)** | **Eliminação da autorização assíncrona e dos serviços de inutilização em AC/BA/SP** | **MAJOR para emissão em lote.** Homologação até **01/02/2027**, produção **05/04/2027**: GAP03a-6 rejeita `indSinc=0` com **129** (55/65). Com GAP03a-1/**764**, exige uma NF-e por requisição; o lote do ERP permanece possível com tarefas individuais. Inutilização: desligamento técnico em **11/11/2026**, distinto do guarda legal de **01/11/2026** já implementado. PDF vendorado; ver `nt-2023-002-v1.02.md`, `sincrono-vs-assincrono.md`, `webservices.md`, `cstat-rejeicoes.md` e `eventos.md`. |
| `2023.005 v1.02` | Evento Insucesso na Entrega NF-e | Novo evento (código 110131 ou similar). Relevante para `eventos.md` se a aplicação suportar manifestação do transportador. |
| `2023.004 v1.20` | Campos e Regras — atualizações gerais | Detalhamentos no leiaute (consultar PDF). Provavelmente já refletidos no XSD vendorado. |
| `2023.001 v1.60` | Tributação monofásica dos combustíveis | Novo regime para combustíveis: CST-Mono, novos campos. Afeta itens com `cProdANP`. Cross-ref RTC: NT 2025.002 mantém vínculo com tributação monofásica (cClassTrib 620xxx). |

## 2022

| NT | Topic | Skill impact |
|---|---|---|
| `2022.005 v1.11` | DIFAL — diferencial de alíquota interestadual | Sub-campos de partilha ICMS em operações interestaduais. Reflete LC 190/22. |
| `2022.004 v1.10` | Regras de Validação ISSQN | Novas RVs para itens de serviço (Grupo U). |
| `2022.003 v1.11` | Referenciamento (consSitNFe) | Aprimoramento da consulta por chave; relevante para `recovery` flow. |
| `2022.002 v1.30a` | Equiparação Exportação e outras alterações | Operações equiparadas a exportação ganham campos específicos. |
| `2022.001 v1.00` | **WS Consulta GTIN** — novo serviço | Novo endpoint `NfeConsultaGTIN` — validação de GTIN contra o cadastro nacional. Wire em `webservices.md`/`src/operations/` se precisar antes do envio. |

## 2021

| NT | Topic | Skill impact |
|---|---|---|
| `2021.004 v1.35` | Novos Campos e Regras | Ajustes diversos (consultar PDF). |
| `2021.003 v1.40` | Validação GTIN Grupo IV | Item-level GTIN passou a ser validado em mais classificações. RVs específicas. |
| `2021.002 v1.12` | Nota Fiscal Fácil (NFF) | Modelo simplificado para emissão por MEI/pequeno produtor. Pode ou não estar em escopo. |
| `2021.001 v1.01` | Evento Comprovante de Entrega NF-e | Novo evento. Relevante para `eventos.md` em apps que precisem registrar entrega. |

## 2020 (post-MOC 7.0)

| NT | Topic | Skill impact |
|---|---|---|
| `2020.007 v1.40` | Evento Ator do NF-e Transportador | Permite o transportador atualizar/manifestar sobre uma NF-e. |
| `2020.006 v1.31` | Intermediador e Marketplace (`indIntermed`, `infIntermed`) | Novo grupo YB no leiaute para operações via marketplace. Implementado no XSD MOC 7.0. |
| `2020.005 v1.21` | Regras de Validação — atualizações | Detalhamentos diversos. |
| `2020.003 v1.00` | NF-e de Energia Elétrica | Campos específicos para distribuidoras. |
| `2020.002 v1.01` | Específica para IPI | Detalhamentos no Grupo O (IPI). |
| `2020.001 v1.60` | Manifestação do Destinatário | Eventos 210200-210220. Já maduro; relevante para `eventos.md`. |

## 2019

| NT | Topic | Skill impact |
|---|---|---|
| `2019.001 v1.70` | Regras de Validação — pacote consolidado | Várias RVs reescritas. Mantido como provenance; conteúdo já está em MOC 7.0. |

## 2018

| NT | Topic | Skill impact |
|---|---|---|
| `2018.005 v1.52` | Alteração de leiaute NF-e / NFC-e (campos auxiliares) | **Importante para recovery**: introduziu cMsg/xMsg em retConsReciNFe (Sequência XML PR13–PR15). Vide `consultarLote` parsing. |
| `2018.002 v1.00` | (details: PDF) | Minor. |
| `2018.001 v1.10` | Emitente CPF | Possibilita emitente Pessoa Física (Produtor Rural CPF). RVs no Grupo C. |

## 2017

| NT | Topic | Skill impact |
|---|---|---|
| `2017.001 v1.50` | Ajustes diversos no leiaute | Detalhamentos no Grupo I/M/W. |

## 2016 (layout 4.00 baseline)

| NT | Topic | Skill impact |
|---|---|---|
| **`2016.002 v1.61`** | **Layout 4.00 — a NT-mãe deste leiaute** | Define o formato 4.00 que o skill todo trata. Referência histórica essencial. |
| `2016.001 v1.40` | Tabela de Unidades de Medida Tributáveis | Tabela de uTrib. Operacional. |

## 2015 (NFC-e infrastructure & qrCode foundations)

| NT | Topic | Skill impact |
|---|---|---|
| `2015.003 v1.94` | Ajustes NFC-e (out of scope NF-e-only mas mantém RVs compartilhadas) | RVs referenciadas pelo modelo 55 também. |
| `2015.002 v1.41` | Layout 4.00 — base original | Precursora de NT 2016.002. Mantida por provenance. |
| `2015.001 v1.30` | Ajustes pré-4.00 | Histórico. |

## 2014 (services & EPEC)

| NT | Topic | Skill impact |
|---|---|---|
| `2014.003 v1.02` | Ajustes diversos | Minor. |
| `2014.002 v1.30` | **WS NFeDistribuicaoDFe** | Define o serviço para baixar DF-e de interesse (compras feitas, NF-e contra o CNPJ). Crítico para fluxo de "manifestação do destinatário". |
| `2014.001 v1.30` | **Evento EPEC** | Evento Prévio de Emissão em Contingência. Define `tpEmis=4`. Vide `contingencia.md`. |

## 2013 (events & SVC foundations)

| NT | Topic | Skill impact |
|---|---|---|
| `2013.008 v1.00` | **Cancelamento de NF-e via Evento** (substitui o antigo NfeCancelamento) | Atual mecanismo de cancelamento (Evento 110111). Vide `eventos.md`. |
| `2013.007 v1.03` | **SVC — SEFAZ Virtual de Contingência** | Define a infraestrutura SVC-AN e SVC-RS, `tpEmis=6/7`. Vide `contingencia.md`. |
| `2013.006 v1.00` | Resolução 13 + FCI (Ficha Conteúdo de Importação) | Campos para apuração de conteúdo importado em operações interestaduais. |
| `2013.005 v1.22` | Ajustes no leiaute | Várias correções menores. |
| `2013.004 v1.00` | Resolução 13 — continuação | vBC e alíquota específicas. |
| `2013.003 v1.00a` | **Lei da Transparência** (`vTotTrib`) | Campo de tributos totais — informativo ao consumidor. Obrigatório em Z02. |
| `2013.002 v1.00b` | B2B (manifestação automática) | Histórico. |

## 2012 (only foundational kept)

| NT | Topic | Skill impact |
|---|---|---|
| `2012.005c` | Resolução SF 13 — alíquota 4% interestadual para bens importados | Mantido como provenance para cálculos de ICMS interestadual em produtos importados. |

## 2011 (only foundational kept)

| NT | Topic | Skill impact |
|---|---|---|
| `2011.006c` | **Evento Cancelamento — origem** | Primeira NT a definir Cancelamento como Evento. Foi consolidada pela NT 2013.008 mas a `tpEvento=110111` foi criada aqui. |

## Pre-2011

Layouts 1.x/2.x. Removidos do `sources/` durante a prune — superados pelo
layout 4.00 e pela MOC 7.0. Se algum dia precisar consultar uma NT 2007/2008/2009/2010,
ela está no portal SEFAZ:
`https://www.nfe.fazenda.gov.br/portal/listaConteudo.aspx?tipoConteudo=04BIflQt1aY=`
(o sandbox bloqueia esse domínio — precisa baixar manualmente).

## Quando uma nova NT for publicada (workflow)

1. Baixar PDF para `references/sources/nt/<year>/` (manualmente — sandbox
   bloqueado).
2. Ler Resumo + Histórico de Alterações + Cronograma (geralmente as primeiras
   3-5 páginas).
3. Adicionar uma linha aqui com NT/data/tópico/impacto.
4. Se o impacto for grande (como NT 2025.001/002), criar reference dedicada
   em `references/<tema>.md` e atualizar `SKILL.md`.
5. Se o impacto for pequeno (correção de RV, novo CFOP), atualizar apenas
   `cstat-rejeicoes.md` ou o reference correspondente.
6. Commit no formato:
   `nfe skill: incorporate NT XXXX.YYY <topic>`
