/**
 * Simples Nacional tributary engine.
 *
 * Public entry points for the NF-e orchestrator:
 *
 *   - `buildImpostoXml(imposto, item)`  per-item `<imposto>` XML
 *   - `computePisCofinsItemValues(imposto, item)`
 *                                       the item's vPIS / vCOFINS (the
 *                                       values `buildImpostoXml` emits)
 *   - `aggregateTotals(items)`          ICMSTot aggregation
 *   - `buildTotalXml(totals)`           `<total>` XML
 *   - `buildTranspXml(opts?)`           `<transp>` XML
 *   - `buildPagXml(payments)`           `<pag>` XML
 *
 * Schema mirrors of the Flutter Imposto + ConfiguracaoICMS + confPIS /
 * confCOFINS live in `./schemas` — the orchestrator can `.parse()` raw
 * Firestore data through them at the boundary.
 *
 * Scope: **Simples Nacional only** (CSOSN 101–900). Regime Normal CST
 * is Phase D; the dispatcher throws `NFeTributeError` if a non-SN CRT
 * arrives.
 */
export { buildImpostoXml, computePisCofinsItemValues, NFeTributeError } from './imposto';
export {
  aggregateISSQN,
  aggregateRetTrib,
  aggregateTotals,
  buildTotalXml,
  type ISSQNExtras,
  type ComponentesDoItem,
  type RtcTotalSummary,
  type SimplesTotalSummary,
  type TotalAggregation,
} from './total';
export {
  buildIBSCBS,
  buildIBSCBSAjuste,
  buildIS,
  computeRtcItemValues,
  rtcTestRatesForYear,
  type AjusteIbsCbsItem,
  type RtcItemValues,
} from './rtc';
export { buildIBSCBSSimples, type IbsCbsSimplesImposto } from './simples';
export { buildTranspXml, modFreteSchema, type ModFrete } from './transp';
export { buildPagXml, paymentSchema, tPagSchema, type Payment, type TPag } from './pag';
export {
  TributeFormatError,
  fmtMoney,
  fmtMoneyOpt,
  fmtQuantity,
  fmtRate,
  fmtRateOpt,
  fmtUnitValue,
  fmtUnitValueOpt,
  roundReais,
} from './format';
export {
  configuracaoIBSCBSSchema,
  configuracaoISRtcSchema,
  cstIpiSchema,
  cstPisCofinsSchema,
  configuracaoICMSSchema,
  configuracaoIPISchema,
  configuracaoISSQNSchema,
  confPISSchema,
  confCOFINSSchema,
  crtSchema,
  csosnSchema,
  impostoSchema,
  indISSSchema,
  indIncentivoSchema,
  IPI_TRIB_CSTS,
  modBCSchema,
  modBCSTSchema,
  origemSchema,
  retencaoSchema,
  tributeItemSchema,
  type ConfCOFINS,
  type ConfPIS,
  type ConfiguracaoIBSCBS,
  type ConfiguracaoICMS,
  type ConfiguracaoIPI,
  type ConfiguracaoISRtc,
  type ConfiguracaoISSQN,
  type Crt,
  type Csosn,
  type CstIpi,
  type Imposto,
  type IndISS,
  type IndIncentivo,
  type ModBC,
  type ModBCST,
  type Origem,
  type Retencao,
  type TributeItem,
} from './schemas';
