// Repo-state guard: a kit's weight and box are COMPUTED from its components at
// the moment they are used (#2358), through one reader — `dimensoesEfetivas`
// (`packages/schemas/src/produto/pureLogic/dimensoesKit.ts`), fed by the Admin
// loader (`CarregadorDimensoes`, `@delfrance/data/admin/produtos`) on a server
// or the client loader (`apps/web/lib/produtos/medidas.ts`) in the browser.
// Nothing sends, quotes or shows a kit's STORED `pesoBrutoKg` / `pesoLiquidoKg`
// / `alturaCm` / `larguraCm` / `profundidadeCm`.
//
// ## Why this needs a guard rather than a review habit
//
// The five fields stay on every produto: a non-kit stores real values, the
// legacy corpus carries them on kits too (root CLAUDE.md rule 8 — never
// rewritten), and importers and the sole-member mirror keep writing them. The
// stored rollup that once maintained them on kits (`recalcularDimensoesKit`) was
// deleted by #2358, so a kit's stored copy is a frozen number nobody updates. A
// send path that reads it is not an error anywhere: it type-checks, it is
// non-null, and it ships a stale weight to a marketplace or a freight quote. The
// only signal would be a wrong shipping bill.
//
// ## What it checks
//
// Every non-test source file whose CODE (comment lines filtered) names one of
// the five fields — or one of the bulk readers that read them as a set
// (`projetarMedidas`, `CAMPOS_DIMENSOES_KIT`, `medidasDoProdutoArmazenado`,
// `CAMPOS_MEDIDAS_PRODUTO`, `produtoParaDimensoesArmazenado`,
// `CAMPOS_PRODUTO_PARA_DIMENSOES`) — is
// inventoried BY PATH with a class and a reason:
//
//   R — the reader, or a loader that feeds it.
//   C — reads COMPONENTS only, never a kit's own values; the reason names the
//       guard that refuses a kit as a component.
//   E — a send, quote or display path for a produto's effective weight/box. The
//       file must ALSO name a reader identifier in code (VERIFIED by a second
//       grep against LEITORES below), so "it goes through the reader" is a
//       checked claim, not prose.
//   B — a pure builder that turns ALREADY-computed values into a payload
//       (`publishCore.ts`, `montagemAnuncio.ts`, `pesoPedido`…). It names no
//       reader itself; ALIMENTADO_POR names the upstream file and symbol, and
//       the test verifies the symbol is exported here, the upstream names it,
//       and the upstream names a reader (or is itself a verified B).
//   W — writes, edits, imports or mirrors the fields; never sends them.
//   S — schema, type, label or doc text only.
//   D — diagnostic script, CLI rehearsal or test rig; never runs a send.
//
// Plus: a MUST_REACH anti-vacuity anchor, an unlisted-file test, a stale-entry
// test, synthetic controls on the pattern and the comment filter, and a check
// that no "known bypass" exemption list exists, so every E file is verified.
// While the rollup still ran (PR A of #2358) an `ANTES_DO_PR_B` list could
// excuse an E file that still read a kit's stored copy; with the rollup gone
// such an exemption is a stale weight shipped, so the list was deleted rather
// than kept empty.
//
// ## What it cannot catch (honest limits)
//
// It is LEXICAL. A whole produto passed into a builder in another file, a
// destructure under an alias (`const { pesoBrutoKg: p } = …` is caught, but
// `obj[campo]` over a computed key list is not), or a send path that reads the
// stored doc through a projection this pattern does not name is invisible. A B
// entry proves ONE named feed goes through the reader, not every caller of the
// builder. An E entry proves the file names the reader, not that every read in
// it does. The behavioural guards are the per-channel tests that store a WRONG
// weight/box on a kit and assert the payload or quote carries the computed one
// (ML `publish.test.ts`, Shopee `publicarAnuncio.test.ts`/`prepararKit.test.ts`,
// LI `entradaEnviar.test.ts` and `importarPedido.test.ts`, freight
// `seedVolumePadrao.test.ts` and `medidasProdutos.test.ts`, MCP `catalog.test.ts`,
// price tools `precoEmMassa.test.ts` / `loadCatalogo.test.ts` /
// `catalogPrices.test.ts`). This file guards the SET of files: a new file touching
// the fields has to say which side of the line it is on.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { gitGrep } from './lib/repo-scan.js';

/** Source only — the same scope as `firestore-transaction-inventory.test.js`. */
const PATHSPECS = [
  '*.ts',
  '*.tsx',
  '*.mjs',
  ':(exclude)*.test.ts',
  ':(exclude)*.test.tsx',
  ':(exclude)*.spec.ts',
  ':(exclude)apps/web/e2e/*',
  ':(exclude)tools/test-fixtures/*',
  ':(exclude)packages/config-eslint/rules/*',
];

/**
 * The five fields, plus the names that read them AS A SET. Without the last
 * six, a loader that projects the five through `medidasDoProdutoArmazenado`
 * or masks a `getAll` with `CAMPOS_MEDIDAS_PRODUTO` names no field at all —
 * `packages/data/src/admin/produtos/medidasProdutos.ts` was invisible to the
 * field-only pattern while it fed a freight Volume off the STORED copy (it now
 * loads through `CarregadorDimensoes`).
 */
const PATTERN =
  '\\b(pesoBrutoKg|pesoLiquidoKg|alturaCm|larguraCm|profundidadeCm|projetarMedidas|CAMPOS_DIMENSOES_KIT|medidasDoProdutoArmazenado|CAMPOS_MEDIDAS_PRODUTO|produtoParaDimensoesArmazenado|CAMPOS_PRODUTO_PARA_DIMENSOES)\\b';

/** `//`, `/*`, or a jsdoc continuation `*` — prose that explains the rule is not a read. */
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/;

/** `path:line:text` -> `text`. git emits forward slashes on every platform. */
function textOf(hit) {
  return hit.replace(/^[^:]+:\d+:/, '');
}

/** `path:line:text` -> `path`. */
function fileOf(hit) {
  return hit.slice(0, hit.indexOf(':'));
}

/**
 * The core reader API — identifier → the file that defines it. Naming one of
 * these in code is what an E file is checked for.
 */
const LEITORES_NUCLEO = {
  dimensoesEfetivas: 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts',
  DimensoesEfetivas: 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts',
  medidasEfetivasParaMapa: 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts',
  maisPesadoDaFamilia: 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts',
  idsFaltandoParaDimensoes: 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts',
  CarregadorDimensoes: 'packages/data/src/admin/produtos/dimensoes.ts',
  carregarDimensoesEfetivas: 'packages/data/src/admin/produtos/dimensoes.ts',
  fetchMedidasParaDimensoes: 'apps/web/lib/produtos/medidas.ts',
  loadMedidasParaDimensoes: 'apps/web/lib/produtos/medidas.ts',
  loadDimensoesEfetivas: 'apps/web/lib/produtos/medidas.ts',
};

/**
 * Channel- or surface-level wrappers over the core — identifier → the file(s)
 * defining it. VERIFIED: each defining file exports the name AND names a core
 * identifier in code, so a wrapper cannot launder a stored read.
 */
const LEITORES_DO_CANAL = {
  // Mercado Livre — the pure planner lives in schemas so the web editor shows what publish sends
  planejarDimensoesPublicacaoMl: [
    'packages/schemas/src/produto/pureLogic/dimensoesPublicacaoMl.ts',
  ],
  planejarDimensoesPublicacao: [
    'apps/mercado-livre/lib/marketplace/anuncios/dimensoesPublicacao.ts',
  ],
  alvoFiscalComPesosEfetivos: [
    'apps/mercado-livre/lib/marketplace/anuncios/dimensoesPublicacao.ts',
  ],
  // Same name, one per channel app: ML's and Shopee's IO halves.
  carregarDimensoesDoAnuncio: [
    'apps/mercado-livre/lib/marketplace/anuncios/dimensoesLeitura.ts',
    'apps/shopee/lib/shopee/anuncios/publicarAnuncio.ts',
  ],
  // Shopee
  aplicarDimensoesShopee: ['apps/shopee/lib/shopee/anuncios/dimensoesAnuncio.ts'],
  dimensoesDaListagemShopee: ['apps/shopee/lib/shopee/anuncios/dimensoesAnuncio.ts'],
  // Loja Integrada
  calcularDimensoesDosKitsLi: ['apps/loja-integrada/lib/lojaIntegrada/anuncio/dimensoesKitLi.ts'],
  // Pedido freight (web) — the client loader into medidasEfetivasDoPedido (the same
  // pedido rule the LI importer runs). produtoPeso.ts names none of the five fields,
  // so it is not in INVENTARIO; its callers (seedVolumePadrao, VolumesEditor,
  // etiquetaActions) reach the reader through these two names.
  fetchMedidasDoPedido: ['apps/web/app/(app)/pedidos/_components/tabs/frete/produtoPeso.ts'],
  loadMedidasDoPedido: ['apps/web/app/(app)/pedidos/_components/tabs/frete/produtoPeso.ts'],
  // Produto form (web) — the draft in the form, not the stored doc
  dimensoesDoRascunho: ['apps/web/lib/produtos/dimensoesDoRascunho.ts'],
  carregarDimensoesDoRascunho: ['apps/web/lib/produtos/dimensoesDoRascunho.ts'],
  // Pedido freight (server) — the Loja Integrada order importer's default Volume
  medidasEfetivasDoPedido: ['packages/schemas/src/produto/pureLogic/medidasEfetivasDoPedido.ts'],
  lerMedidasDoPedidoAdmin: ['packages/data/src/admin/produtos/medidasProdutos.ts'],
  // Price tools — bulk-price screen (web) and MCP simular/propor_precos weigh a row here
  pesoEfetivoOuRecusa: ['packages/schemas/src/produto/pureLogic/precoEmMassa.ts'],
  computeRecalculoRow: ['packages/schemas/src/produto/pureLogic/precoEmMassa.ts'],
  // MCP — inside the tool's transaction
  dimensoesNaTransacao: ['packages/data/src/admin/catalogo/leitura.ts'],
  dimensoesDaPrevia: ['apps/functions/src/mcp/catalogVariants.ts'],
};

const KIT = 'packages/schemas/src/produto/pureLogic/dimensoesKit.ts';

/**
 * Path → 'CLASS — reason'. Grouped by class; the grouping IS the audit.
 *
 * ⚠️ A file whose reads span two classes is filed under the STRICTER one (E
 * over W, W over S), so an audit of the send paths cannot skim past it.
 */
const INVENTARIO = {
  // ---- R — the reader and its loaders ----------------------------------------
  [KIT]:
    'R — THE reader: dimensoesEfetivas / medidasEfetivasParaMapa / maisPesadoDaFamilia over dimensoesDoKit, plus the component projections its loaders share (produtoParaDimensoesArmazenado, projetarMedidas)',
  'packages/data/src/admin/produtos/dimensoes.ts':
    'R — CarregadorDimensoes: the Admin loader, masked getAll over CAMPOS_PRODUTO_PARA_DIMENSOES in waves driven by idsFaltandoParaDimensoes, per-instance memo only (never admin/cache)',
  'packages/data/src/admin/catalogo/leitura.ts':
    'R — dimensoesNaTransacao: the same waves as CarregadorDimensoes inside the caller’s transaction, for the MCP and the WhatsApp attendant; the readers beside it return whole records and pick no field',
  'apps/web/lib/produtos/medidas.ts':
    "R — the client loader: getDocsByIds(..., {source:'server'}) waves driven by idsFaltandoParaDimensoes, behind TanStack fetchQuery",
  'apps/web/lib/produtos/dimensoesDoRascunho.ts':
    'R — computes the FORM draft (the recipe being edited, not the stored doc) through dimensoesEfetivas; shared by PesoField, PrecoCustoManager and assistente/precos',
  'apps/mercado-livre/lib/marketplace/anuncios/dimensoesLeitura.ts':
    'R — ML IO half: one CarregadorDimensoes per publish, seeded projection via produtoParaDimensoesArmazenado',
  'packages/schemas/src/produto/pureLogic/precoEmMassa.ts':
    'R — pesoEfetivoOuRecusa / computeRecalculoRow route every row through dimensoesEfetivas over KitResolucaoComDimensoes.dimensoesByProdutoId (the loader’s map), the row as the root; a kit row’s stored weight is ignored when it has components, and a refused kit is an error row, never 0.25 kg',
  'apps/web/lib/produtos/bulkPreco/loadCatalogo.ts':
    'R — bulk-price loader: projects ProdutoPrecoRow (a non-kit’s own weights) and fills dimensoesByProdutoId from fetchMedidasParaDimensoes with the kit rows (temComposicaoDeKit) as roots; builds no component weight map',

  // ---- C — components only -----------------------------------------------------
  'apps/functions/src/mcp/catalogKit.ts':
    'C — loadComponents and auditar_kit project COMPONENT medidas only (kit components are refused by decidirComponente/validateStoredRecipes); recipePlan writes no weight/box, and previews and auditar_kit’s dimensoesCalculadas go through dimensoesNaTransacao',

  'apps/web/app/(app)/produtos/_components/KitManager.tsx':
    'C — projetarMedidas over each loaded COMPONENT (and the parent it falls back to) feeds dimensoesDoKit for the header display only (kit components are refused by decidirComponente); never reads or writes the kit’s own five',

  // ---- E — send / quote / display: must name a reader ----------------------------
  'packages/schemas/src/produto/pureLogic/dimensoesPublicacaoMl.ts':
    'E — ML pure planner (planejarDimensoesPublicacaoMl), shared by publish and the web ML tab: WEIGHT/SELLER_PACKAGE_* from DimensoesEfetivas; legacy variations[] family via maisPesadoDaFamilia over the kit members + a plain non-kit parent; a refused kit sends nothing',
  'apps/mercado-livre/lib/marketplace/anuncios/dimensoesPublicacao.ts':
    'E — ML planner re-export (planejarDimensoesPublicacao = the schemas planner) + fiscal weights from DimensoesEfetivas (alvoFiscalComPesosEfetivos); a refused kit sends nothing',
  'apps/mercado-livre/lib/marketplace/anuncios/publish.ts':
    'E — toPublishProduto fills the five from planejarDimensoesPublicacao, never from the produto doc; fiscal alvos via alvoFiscalComPesosEfetivos',
  'apps/shopee/lib/shopee/anuncios/dimensoesAnuncio.ts':
    'E — Shopee pure half: planoDeDimensoesShopee / dimensoesDaListagemShopee / aplicarDimensoesShopee overlay the computed parcel (family via maisPesadoDaFamilia)',
  'apps/shopee/lib/shopee/anuncios/publicarAnuncio.ts':
    'E — produtoParaPublicar projects the STORED five, and every caller overlays carregarDimensoesDoAnuncio (CarregadorDimensoes) + aplicarDimensoesShopee before a reader sees them',
  'apps/shopee/lib/shopee/kits/planoKit.ts':
    'E — native kit: produtoParaMedidas overlays ContextoKit.dimensoes through aplicarDimensoesShopee; K’s stored values are read only when nothing was computed',
  'packages/schemas/src/medidasLojaIntegrada.ts':
    'E — medidasDoMembroLi: a kit member takes only an origem:kit DimensoesEfetivas, never doPai nor its stored copy; a non-kit falls back to the root’s COMPUTED values',
  'apps/web/app/(app)/produtos/_components/PesoField.tsx':
    'E — on a kit with components the five inputs give way to the computed line (carregarDimensoesDoRascunho, the DRAFT as the loader root so the reader’s own parent rule decides what is read); a non-kit and an empty kit keep the editable inputs',
  'apps/web/app/(app)/produtos/_components/PrecoCustoManager.tsx':
    'E — price recalc uses the líquido computed by carregarDimensoesDoRascunho for a kit; the form value only for a non-kit',
  'apps/web/lib/produtos/assistente/precos.ts':
    'E — assistant price base: kit weight via carregarDimensoesDoRascunho, pesoKg null for kits so the stale form copy never decides',
  'apps/web/app/(app)/produtos/_components/mercado-livre/MercadoLivreEditor.tsx':
    'E — ML tab: kit values from fetchMedidasParaDimensoes + dimensoesEfetivas({exigirCaixa}); a kit FAMILY (recipes on the variations) through planejarDimensoesPublicacaoMl per listing model (legacy envelope / UP root); a non-kit keeps its own stored values',
  'apps/functions/src/mcp/catalogBase.ts':
    'E — productFields: stored five only for a produto that is not a kit with components (temComposicaoDeKit); a kit shows dimensoesNaTransacao’s computed values or null',
  'packages/schemas/src/produto/pureLogic/medidasEfetivasDoPedido.ts':
    'E — THE pedido view, shared by the LI order importer’s default Volume (lerMedidasDoPedidoAdmin over CarregadorDimensoes) and the web Frete tab / etiqueta (fetchMedidasDoPedido / loadMedidasDoPedido over the client loader): kit entries from medidasEfetivasParaMapa with paiId:null; refused kits and non-kit variations leaning on one go to recusas (no Volume), a boxless kit to kitsSemCaixa (standard box + warning); reads a non-kit’s stored values only for the pedido parent rule',
  'apps/functions/src/mcp/catalog.ts':
    'E — propor_produto / propor_alteracao_produto previews show dimensoesDaPrevia’s computed values; also the field validators (W) and the CAMPOS_DIMENSOES_KIT refusal of a weight/box edit on a kit (catalogPort’s kit-scope allowlist omits the five too)',
  'apps/functions/src/mcp/catalogEdit.ts':
    'E — propor_edicao_produto previews the whole family through dimensoesDaPrevia; also W: herdados copies the proposed weight/box onto the variations the same proposal creates (propor_variacoes refuses a kit)',
  'apps/functions/src/mcp/catalogVariants.ts':
    'E — dimensoesDaPrevia (over dimensoesNaTransacao) feeds the variation previews; also W: planVariants copies the parent’s stored five onto new variations (a kit child’s copy is never read: every reader computes)',

  // ---- B — builders fed by an E/R file (see ALIMENTADO_POR) -----------------------
  'apps/mercado-livre/lib/marketplace/anuncios/publishCore.ts':
    'B — atributosDePesoEPacote / buildParentAttributes turn PublishProduto’s five (publish.ts fills them from planejarDimensoesPublicacao) into WEIGHT/SELLER_PACKAGE_*',
  'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscais.ts':
    'B — enviarDadosFiscais reads alvo.produto/pai weights that dadosFiscaisAlvos.ts / publish.ts overlaid with alvoFiscalComPesosEfetivos',
  'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscaisPayload.ts':
    'B — montarDadosFiscais maps the weights dadosFiscais.ts hands it into net_weight/gross_weight',
  'packages/integrations/mercado-livre/src/mapping/attributes.ts':
    'B — attrPackageDimensions: the SELLER_PACKAGE_* wire shape of a box publishCore.ts already resolved',
  'apps/shopee/lib/shopee/anuncios/montagemAnuncio.ts':
    'B — pesoParaPublicar / dimensaoParaPublicar read ProdutoParaPublicar AFTER aplicarDimensoesShopee overlaid it',
  'packages/schemas/src/produto/pureLogic/volumePadrao.ts':
    'B — pesoPedido weighs the map it is handed (computed kit entries from medidasEfetivasParaMapa); also defines medidasDoProdutoArmazenado / CAMPOS_MEDIDAS_PRODUTO, the generic stored projection',
  'packages/schemas/src/produto/pureLogic/dimensoes.ts':
    'B — estimarDimensoes / dimensoesDoPacote / medidasFaltandoParaAnuncio over values handed in; defines ProdutoMedidas',
  'apps/web/app/(app)/produtos/_components/mercado-livre/ListingForm.tsx':
    'B — renders the MedidasDoAnuncio MercadoLivreEditor computed (calculadoDoKit caption on a kit)',

  // ---- W — write / edit / import / mirror; never a send ---------------------------
  'apps/functions/src/produtos/onProdutoChanged.ts':
    'W — CAMPOS_DIMENSOES_KIT only as the kit modification-history ignore list (a kit’s leftover stored five never produce a history row); no send, no write of the five',
  'apps/web/app/(app)/produtos/_components/VariationManager.tsx':
    'W — copies the parent’s five onto children / the sole member; no measurement columns',
  'apps/web/app/(app)/produtos/_components/produtoFields.ts': 'W — form field definitions',
  'apps/web/lib/produtos/revert.ts': 'W — Histórico restore field list',
  'packages/schemas/src/produto/pureLogic/padroesNovoProduto.ts':
    'W — PRODUTO_CREATE_DEFAULTS and medidasPadraoOmitidas: starting values for a NEW non-kit produto (web form + MCP propor_produto)',
  'apps/web/app/(app)/produtos/revisoes/productProposal.ts':
    'S — names the five only to mark a NEW non-kit proposal’s ERP defaults; skips kits',
  'packages/schemas/src/produto/pureLogic/familia.ts':
    'W — sole-member mirror copies the parent’s five (a kit member is itself a kit, so its copy is never read)',
  'apps/mercado-livre/lib/marketplace/anuncios/upSoleMemberWrite.ts':
    'W — UP sole-member planner input (the mirror write), not the publish payload',
  'apps/mercado-livre/lib/marketplace/importacao/import.ts': 'W — ML importer writes',
  'apps/mercado-livre/lib/marketplace/importacao/importCore.ts':
    'W — ML importer writes / fill-once',
  'packages/integrations/mercado-livre/src/mapping/importItem.ts':
    'W — maps an ML item’s WEIGHT/SELLER_PACKAGE_* INTO produto fields (import direction)',
  'apps/shopee/lib/shopee/produtos/mapeamento.ts': 'W — Shopee importer mapping',
  'apps/shopee/lib/shopee/produtos/planoImportacao.ts': 'W — Shopee import plan',
  'apps/loja-integrada/lib/lojaIntegrada/importacao/completar.ts':
    'W — LI import "completar": fills the ERP fields from the store',
  'apps/loja-integrada/lib/lojaIntegrada/importacao/familiaNova.ts':
    'W — LI import of a new family',
  'apps/loja-integrada/lib/lojaIntegrada/importacao/familiaDoJob.ts':
    'W — LI import job: MedidasErpLi presence constants',
  'packages/schemas/src/produtoImportacaoLi.ts': 'W — LI import projection of the store’s measures',

  // ---- S — schema / type / label / doc ---------------------------------------------
  'packages/schemas/src/produto/collection/produto.ts': 'S — the produto schema fields',
  'packages/schemas/src/produto/assistente.ts': 'S — assistant suggestion/confirmation schemas',
  'apps/functions/src/mcp/docs.ts': 'S — MCP field docs (say a kit’s values are computed)',
  'apps/functions/src/mcp/missing.ts':
    'S — advice text for the MCP agent: names which of the five a NEW product’s proposal input left out; skips kits, returns field names only and never a value',
  'packages/schemas/src/produto/pureLogic/mcpCamposPropostos.ts':
    'S — the input KEYS propor_produto / propor_alteracao_produto accept; MCP_PRODUTO_CAMPOS_DO_KIT lists the five as refused for a kit; reads no value',
  'apps/functions/src/produtos/assistente/sugestoes.ts':
    'S — names the fields only to filter suggestions; on a kit with components they are dropped and hidden from the model',
  'apps/web/lib/produtos/assistente/rascunho.ts':
    'S — projects the form draft to the assistant as labelled context; sugestoes.ts hides it on kits',
  'apps/web/app/(app)/produtos/_components/AssistenteConfirmacoes.tsx':
    'S — operator-confirmed measure inputs for the assistant',
  'apps/web/app/(app)/produtos/revisoes/Preview.tsx': 'S — revision preview labels',
  'apps/web/lib/loja-integrada/importacaoRotulos.ts': 'S — LI import labels',
  'apps/web/app/(app)/produtos/_components/shopee/ShopeeEditor.tsx':
    'S — projects the produto and, on any root without its own recipe, its variation children (produtoParaDimensoesArmazenado) only to ask temComposicaoDeKit, so a parcel refusal routes to the Kit tab; never reads or shows a weight or box',
  'apps/web/app/(app)/produtos/alterar-precos/_components/ProdutoPickerModal.tsx':
    'S — fills ProdutoPrecoRow’s two weights only because the type carries them: its rows feed buildPreviewRows (ProdutoParaPreview: id/sku/nome/custo/precos), never a weight consumer; any future weight use must go through pesoEfetivoOuRecusa / computeRecalculoRow, which require the loader’s dimensoesByProdutoId',
  'apps/web/lib/shopee/rascunho.ts':
    'S — maps a Shopee refusal field to the form field it routes to (componentesKit on a kit)',
  'apps/mercado-livre/lib/marketplace/anuncios/produtoSnapshotDiff.ts':
    'S — field list of the import round-trip diff report',
  'apps/shopee/lib/shopee/produtos/eixos.ts': 'S — Shopee package axis ↔ produto field names',

  // ---- D — diagnostic / CLI rehearsal / test rig -------------------------------------
  'apps/mercado-livre/scripts/inspect-anuncio.ts':
    'D — inspection script: stored vs re-import table',
  'apps/mercado-livre/scripts/probe-package-format.ts':
    'D — wire-format probe with a fixed fake box',
  'apps/shopee/lib/shopee/anuncios/publicarAnuncioCli.ts':
    'D — rehearsal CLI printing the dimension the plan already computed',
  'apps/shopee/lib/shopee/produtos/importarAnuncioCli.ts': 'D — import rehearsal CLI output',
  'apps/shopee/lib/shopee/pedidos/importarPedidoCli.ts':
    'D — order-import CLI: a VOLUME’s pesoBrutoKg, not a produto’s',
  'apps/loja-integrada/lib/lojaIntegrada/testing/rigEnviarLi.ts':
    'D — test rig (imported only by *.test.ts): seeds invented produto values',
  'apps/whatsapp/scripts/avaliacao/loja.ts':
    'D — the made-up shop of the AI evaluation: seeds invented produto values',
};

/**
 * B entry → [upstream file, symbol]. Verified: the B file exports `symbol`, the
 * upstream names it in code, and the upstream names a reader (or is itself a B
 * whose own feed verifies).
 */
const ALIMENTADO_POR = {
  'apps/mercado-livre/lib/marketplace/anuncios/publishCore.ts': [
    'apps/mercado-livre/lib/marketplace/anuncios/publish.ts',
    'PublishProduto',
  ],
  'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscais.ts': [
    'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscaisAlvos.ts',
    'AlvoFiscal',
  ],
  'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscaisPayload.ts': [
    'apps/mercado-livre/lib/marketplace/anuncios/dadosFiscais.ts',
    'montarDadosFiscais',
  ],
  'packages/integrations/mercado-livre/src/mapping/attributes.ts': [
    'apps/mercado-livre/lib/marketplace/anuncios/publishCore.ts',
    'attrPackageDimensions',
  ],
  'apps/shopee/lib/shopee/anuncios/montagemAnuncio.ts': [
    'apps/shopee/lib/shopee/anuncios/canaisDoRascunho.ts',
    'pesoParaPublicar',
  ],
  'packages/schemas/src/produto/pureLogic/volumePadrao.ts': [
    'apps/web/app/(app)/pedidos/_components/tabs/frete/seedVolumePadrao.ts',
    'pesoPedido',
  ],
  'packages/schemas/src/produto/pureLogic/dimensoes.ts': [
    'apps/web/app/(app)/pedidos/_components/tabs/frete/seedVolumePadrao.ts',
    'estimarDimensoes',
  ],
  'apps/web/app/(app)/produtos/_components/mercado-livre/ListingForm.tsx': [
    'apps/web/app/(app)/produtos/_components/mercado-livre/MercadoLivreEditor.tsx',
    'MedidasDoAnuncio',
  ],
};

/** Files that must be in the scan for any `[]` below to mean anything. */
const MUST_REACH = [
  KIT,
  'packages/data/src/admin/produtos/dimensoes.ts',
  'apps/web/lib/produtos/medidas.ts',
  'packages/schemas/src/produto/pureLogic/volumePadrao.ts',
  'packages/schemas/src/medidasLojaIntegrada.ts',
  'apps/shopee/lib/shopee/anuncios/montagemAnuncio.ts',
  'apps/mercado-livre/lib/marketplace/anuncios/publishCore.ts',
  'packages/schemas/src/produto/pureLogic/medidasEfetivasDoPedido.ts',
  'packages/schemas/src/produto/pureLogic/precoEmMassa.ts',
];

const CLASSES = new Set(['R', 'C', 'E', 'B', 'W', 'S', 'D']);

/** Class letter of an INVENTARIO entry ('' when the value is malformed). */
function classeDe(path) {
  const m = /^([A-Z]) — \S/.exec(INVENTARIO[path] ?? '');
  return m ? m[1] : '';
}

const FIX = [
  'Fix: a kit’s weight and box are computed, never read off the produto (#2358).',
  'On a send/quote/display path, go through the reader: `dimensoesEfetivas` /',
  '`medidasEfetivasParaMapa` / `maisPesadoDaFamilia` (`@delfrance/schemas`), fed by',
  '`CarregadorDimensoes` (`@delfrance/data/admin/produtos`) on a server or',
  '`fetchMedidasParaDimensoes` (`@/lib/produtos/medidas`) in apps/web.',
  '',
  'If the file genuinely does not send a kit’s values (an importer, a label, a',
  'component-only read), add it to INVENTARIO in this test with its class and why.',
].join('\n');

/** Files whose CODE (comment lines excluded) matches PATTERN. */
function ficheirosQueLeem() {
  const hits = gitGrep({ patterns: PATTERN, pathspecs: PATHSPECS, mode: 'extended', list: false });
  return [...new Set(hits.filter((h) => !COMMENT_LINE.test(textOf(h))).map(fileOf))].sort();
}

const TODOS_OS_LEITORES = [...Object.keys(LEITORES_NUCLEO), ...Object.keys(LEITORES_DO_CANAL)];
const SIMBOLOS = [
  ...new Set([...TODOS_OS_LEITORES, ...Object.values(ALIMENTADO_POR).map(([, s]) => s)]),
];

/**
 * file → { names: Set<identifier>, exports: Set<identifier> } over every
 * identifier this test reasons about, from ONE memoized `git grep`.
 */
function simbolosPorFicheiro() {
  const alternacao = SIMBOLOS.join('|');
  const hits = gitGrep({
    patterns: `\\b(${alternacao})\\b`,
    pathspecs: PATHSPECS,
    mode: 'extended',
    list: false,
  });
  const nome = new RegExp(`\\b(${alternacao})\\b`, 'g');
  const exportado = new RegExp(
    `^\\s*export\\s+(?:declare\\s+)?(?:default\\s+)?(?:async\\s+)?(?:abstract\\s+)?(?:function\\*?|const|let|class|interface|type)\\s+(${alternacao})\\b`,
  );
  /** @type {Map<string, { names: Set<string>, exports: Set<string> }>} */
  const porFicheiro = new Map();
  for (const h of hits) {
    const texto = textOf(h);
    if (COMMENT_LINE.test(texto)) continue;
    const f = fileOf(h);
    const entrada = porFicheiro.get(f) ?? { names: new Set(), exports: new Set() };
    for (const m of texto.matchAll(nome)) entrada.names.add(m[1]);
    const e = exportado.exec(texto);
    if (e) entrada.exports.add(e[1]);
    porFicheiro.set(f, entrada);
  }
  return porFicheiro;
}

function nomeiaLeitor(porFicheiro, f) {
  const names = porFicheiro.get(f)?.names ?? new Set();
  return TODOS_OS_LEITORES.some((l) => names.has(l));
}

describe('a kit’s weight and box are read through one reader (#2358)', () => {
  it('the scan actually reaches the reader, both loaders and the send paths', () => {
    // ⚠️ Anti-vacuity. Every assertion below expects `[]`, which passes just as
    // happily over an empty pathspec or a pattern that stopped matching.
    const reached = new Set(ficheirosQueLeem());
    const missing = MUST_REACH.filter((f) => !reached.has(f));
    expect(
      missing,
      [
        'These files were not reached by the scan, so every other assertion in this',
        'file is passing over an empty set:',
        ...missing.map((f) => `  - ${f}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('has no UNLISTED file reading the five fields', () => {
    const naoListados = ficheirosQueLeem().filter((f) => !(f in INVENTARIO));
    expect(
      naoListados,
      [
        'These files name pesoBrutoKg / pesoLiquidoKg / alturaCm / larguraCm / profundidadeCm',
        '(or a bulk reader of them) in code and are not in INVENTARIO:',
        '',
        ...naoListados.map((f) => `  - ${f}`),
        '',
        FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('has no STALE entry for a file that no longer reads them', () => {
    const atuais = new Set(ficheirosQueLeem());
    const obsoletos = Object.keys(INVENTARIO).filter((f) => !atuais.has(f));
    expect(
      obsoletos,
      [
        'These INVENTARIO entries no longer match anything — renamed, deleted, or no longer',
        'reading the fields. Remove them:',
        ...obsoletos.map((f) => `  - ${f}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('every entry is "CLASS — reason" with a known class', () => {
    const malformados = Object.keys(INVENTARIO).filter((f) => !CLASSES.has(classeDe(f)));
    expect(malformados, `Use one of ${[...CLASSES].join('/')}, then " — " and the reason.`).toEqual(
      [],
    );
  });

  it('⚠️ every LEITORES identifier is exported where it is said to live, and a channel wrapper names the core', () => {
    const porFicheiro = simbolosPorFicheiro();
    const problemas = [];
    for (const [ident, f] of Object.entries(LEITORES_NUCLEO)) {
      if (!porFicheiro.get(f)?.exports.has(ident)) problemas.push(`${ident}: not exported by ${f}`);
    }
    const nucleo = Object.keys(LEITORES_NUCLEO);
    for (const [ident, fs] of Object.entries(LEITORES_DO_CANAL)) {
      for (const f of fs) {
        const e = porFicheiro.get(f);
        if (!e?.exports.has(ident)) problemas.push(`${ident}: not exported by ${f}`);
        if (!nucleo.some((n) => e?.names.has(n)))
          problemas.push(`${ident}: ${f} names no core reader (${nucleo.join(', ')})`);
      }
    }
    expect(
      problemas,
      [
        'A reader identifier this test trusts is not what it claims to be — renamed, moved,',
        'or a wrapper that no longer reaches the core reader:',
        ...problemas.map((p) => `  - ${p}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ every E entry names a reader in code, so "goes through the reader" is checked, not prose', () => {
    const porFicheiro = simbolosPorFicheiro();
    const semLeitor = Object.keys(INVENTARIO)
      .filter((f) => classeDe(f) === 'E')
      .filter((f) => !nomeiaLeitor(porFicheiro, f));
    expect(
      semLeitor,
      [
        'These files are classed E (send / quote / display) but name no reader identifier',
        '(LEITORES_NUCLEO / LEITORES_DO_CANAL) outside comments, so nothing shows that the',
        'weight/box they read went through the reader:',
        ...semLeitor.map((f) => `  - ${f}`),
        '',
        FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ no E entry is exempt from the reader check — the rollup that made one safe is gone', () => {
    // Until #2358's PR B, `ANTES_DO_PR_B` could excuse an E file that still read
    // a kit's STORED copy, because the rollup kept that copy current. Nothing
    // maintains it now, so an exemption is a stale weight shipped. The list was
    // deleted, not kept empty. ⚠️ This is a LEXICAL check on this file: it fails
    // on a top-level `const` whose name marks an exemption list (`ANTES_*`,
    // `ISENTOS`, `EXCECOES`, `EXEMPT*`, `PENDENTES`). An exemption written any
    // other way (an inline `&&` in the E filter above) is for review to catch.
    const ficheiro = readFileSync(fileURLToPath(import.meta.url), 'utf8');
    const isencoes = ficheiro
      .split('\n')
      .filter((l) => /^const\s+[A-Z_]*(ANTES|ISENT|EXCEC|EXEMPT|PENDENTE)[A-Z_]*\s*=/.test(l));
    expect(
      isencoes,
      'A kit’s stored weight/box is maintained by nothing: every E file must name a reader, with no exemption list.',
    ).toEqual([]);
  });

  it('⚠️ every B entry is fed by a verified reader path', () => {
    const porFicheiro = simbolosPorFicheiro();
    const bs = Object.keys(INVENTARIO).filter((f) => classeDe(f) === 'B');
    const problemas = [];
    for (const f of bs) if (!(f in ALIMENTADO_POR)) problemas.push(`${f}: no ALIMENTADO_POR entry`);
    for (const f of Object.keys(ALIMENTADO_POR))
      if (classeDe(f) !== 'B') problemas.push(`${f}: in ALIMENTADO_POR but not classed B`);

    /** @param {string} f @param {Set<string>} visto */
    const verificado = (f, visto) => {
      if (visto.has(f)) return `cycle through ${f}`;
      visto.add(f);
      const feed = ALIMENTADO_POR[f];
      if (!feed) return `${f}: no ALIMENTADO_POR entry`;
      const [upstream, simbolo] = feed;
      if (!porFicheiro.get(f)?.exports.has(simbolo)) return `${f} does not export ${simbolo}`;
      if (!porFicheiro.get(upstream)?.names.has(simbolo))
        return `${upstream} does not name ${simbolo} in code`;
      if (nomeiaLeitor(porFicheiro, upstream)) return null;
      if (classeDe(upstream) === 'B') return verificado(upstream, visto);
      return `${upstream} (feeding ${f}) names no reader and is not a verified B`;
    };
    for (const f of Object.keys(ALIMENTADO_POR)) {
      const erro = verificado(f, new Set());
      if (erro && !problemas.includes(erro)) problemas.push(erro);
    }
    expect(
      problemas,
      [
        'A builder (class B) must be fed by a file that goes through the reader:',
        ...problemas.map((p) => `  - ${p}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('⚠️ the pattern and the comment filter: catch code, spare prose and near-misses', () => {
    // Controls on synthetic lines, so neither can rot into matching nothing (or
    // everything) while the suite still reports green.
    const pattern = new RegExp(PATTERN);
    const codigo = [
      'const peso = p.pesoBrutoKg;',
      "const a = ler('alturaCm');",
      'const { pesoLiquidoKg } = produto;',
      'const m = projetarMedidas(snap.data());',
      'fieldMask: [...CAMPOS_MEDIDAS_PRODUTO],',
      'mapa[id] = produtoParaDimensoesArmazenado(d);',
    ];
    const quaseIguais = [
      'const x = KIT_PESO_BRUTO_FALLBACK_KG;',
      'const total = pesoBrutoKgTotal;',
      'const y = alturaCmMax;',
    ];
    const prosa = [
      '// pesoBrutoKg is computed for a kit',
      ' * never read `alturaCm` off a kit',
      '/* larguraCm */',
    ];
    expect(codigo.filter((l) => !pattern.test(l))).toEqual([]);
    expect(quaseIguais.filter((l) => pattern.test(l))).toEqual([]);
    expect(prosa.filter((l) => !COMMENT_LINE.test(l))).toEqual([]);
    expect(codigo.filter((l) => COMMENT_LINE.test(l))).toEqual([]);
  });
});
