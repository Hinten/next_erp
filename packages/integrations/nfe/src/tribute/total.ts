/**
 * `<total>` builder — real ICMSTot aggregation.
 *
 * Sums per-item values from the validated tribute inputs. For Simples
 * Nacional the ICMS-debit total (vBC/vICMS) is zero for every CSOSN except
 * 900 (the only SN code that carries a real vICMS); CSOSN 101/201's
 * `vCredICMSSN` is the buyer's transferable credit, NOT emitter ICMS, so it
 * never rolls into ICMSTot. ICMS-ST values come from the SN201/202/203/500/900
 * sub-configs.
 *
 * ICMSTot `vPIS` / `vCOFINS` are Σ of the per-item `<vPIS>` / `<vCOFINS>` of
 * every item that carries the `<ICMS>` group — MOC 7.0 Anexo I rules 602 / 603
 * (NT 2011.004: "Total do PIS/da COFINS difere do somatório dos itens sujeitos
 * ao ICMS"). Each item value comes from `computePisCofinsItemValues`, the same
 * function the item builder emits, so the two cannot drift. An ISSQN item's
 * PIS/COFINS is kept out of ICMSTot (rule 602 counts only items subject to
 * ICMS). ⚠️ `ISSQNtot` is unreachable from the ERP: `apps/nfe` refuses an
 * ISSQN item before generation (#1656), and `aggregateISSQN` has no caller. Its
 * missing vPIS/vCOFINS (608 / 609), the `dCompet` the orchestrator would have
 * to thread in, and the vProd/vServ split (an ISSQN item's `vProd` still counts
 * in ICMSTot.vProd below) are the NF-e conjugada follow-up.
 *
 * Mirrors the Flutter aggregation in
 * `.old/packages/pedido_nfe/lib/src/pedido_nfe_base.dart:276-296`
 * (the bag of vBC_ICMSTot, vICMS_ICMSTot, … doubles).
 */
import { GRUPO_AJUSTE_RTC, MODO_GRUPOS_IMPOSTO, type ModoGruposImposto } from '@delfrance/schemas';

import { serializeFragment, type XmlValue } from '../xml';
import type {
  TIBSCBSMonoTot,
  TISTot,
  TNFe_infNFe_total,
  TNFe_infNFe_total_ICMSTot,
  TNFe_infNFe_total_ISSQNtot,
  TNFe_infNFe_total_retTrib,
} from '../types/nfe-schema';
import { fmtMoney, fmtMoneyOpt, roundReais } from './format';
import { CSOSN, IPI_TRIB_CSTS } from './schemas';
import { computePisCofinsItemValues } from './imposto';
import { NFeTributeError } from './errors';
import { computeRtcItemValues, parseRtcConfig, type AjusteIbsCbsItem } from './rtc';
import type { IbsCbsSimplesImposto } from './simples';

/**
 * Whole-NF-e values needed by aggregateISSQN that aren't derivable
 * from per-item imposto — today: `dCompet` (competence date, XSD-required
 * on `<ISSQNtot>`, YYYY-MM-DD).
 */
export interface ISSQNExtras {
  readonly dCompet: string;
  readonly cRegTrib?: '1' | '2' | '3' | '4' | '5' | '6';
}
import type { Imposto, TributeItem } from './schemas';

interface PerItem {
  /**
   * `item.vProd` is the GROSS product value (summed into `ICMSTot.vProd`, which
   * must equal Σ wire `<prod><vProd>` **of the items with `indTot='1'`**).
   * `item.indTot` mirrors the det projection — `'0'` = não compõe o total
   * (MOC 7.0 W16 / rejection 610 family): the item's vProd stays OUT of
   * `vProd`/`vNF` while its tribute values still roll into the tax buckets
   * (rejections 531/532/533 compare against Σ of item-EMITTED values, which
   * an `indTot='0'` det still emits). Absent = composes.
   * `item.vBaseTributavel`, when present, is the net-of-discount tribute base
   * used for the RTC (IBS/CBS/IS) and the PIS/COFINS computations — it must
   * match the `vProd` the per-item `buildImpostoXml` received, so item and
   * total values agree. Defaults to `vProd` (no discount). The pedido-level
   * and per-item discounts flow into the total via `TotalExtras.vDesc`.
   * `item.qTrib` is the det's `<qTrib>`, the `qBCProd` of a per-unit PIS/COFINS
   * rate — the same quantity the per-item `buildImpostoXml` received.
   */
  readonly item: TributeItem & { readonly vBaseTributavel?: number; readonly indTot?: '0' | '1' };
  readonly imposto: Imposto;
  /**
   * The same `ajuste` the item's `buildImpostoXml` received (a nota de débito
   * whose tipo binds a fixed cClassTrib). It opens `IBSCBSTot` but adds nothing
   * to its vBC/vIBS/vCBS — W35/W47/W56 sum `gIBSCBS` only, which an adjustment
   * item never carries; `gEstornoCred` amounts go to the W59e group.
   */
  readonly ajuste?: AjusteIbsCbsItem;
  /**
   * The same `simples` the item's `buildImpostoXml` received (a Simples
   * Nacional filial, NT 2026.005). Any item carrying one opens `IBSCBSTot`,
   * `vNFTot` and every item's `vItem`.
   */
  readonly simples?: IbsCbsSimplesImposto;
  /**
   * The item's own share of the note-level {@link TotalExtras}, exactly as its
   * det carries it. Read only for `vItem`; required once any item has `simples`,
   * unless the note has no extras.
   */
  readonly componentes?: ComponentesDoItem;
}

/** What a det adds to or takes from its `vProd` ({@link TotalExtras}, per item). */
export interface ComponentesDoItem {
  readonly vFrete?: number;
  readonly vSeg?: number;
  readonly vDesc?: number;
  readonly vOutro?: number;
}

export interface TotalAggregation {
  readonly vBC: number;
  readonly vICMS: number;
  readonly vICMSDeson: number;
  readonly vFCP: number;
  readonly vBCST: number;
  readonly vST: number;
  readonly vFCPST: number;
  readonly vFCPSTRet: number;
  readonly vProd: number;
  readonly vFrete: number;
  readonly vSeg: number;
  readonly vDesc: number;
  readonly vII: number;
  readonly vIPI: number;
  readonly vIPIDevol: number;
  readonly vPIS: number;
  readonly vCOFINS: number;
  readonly vOutro: number;
  readonly vNF: number;
  // Optional ICMSTot fields — present only when relevant data is on
  // the NF-e. The XSD makes each `<vXxx>` element optional; the META
  // serializer omits anything left null/undefined.
  readonly vTotTrib?: number;
  readonly vFCPUFDest?: number;
  readonly vICMSUFDest?: number;
  readonly vICMSUFRemet?: number;
  /**
   * Reforma Tributária (IBS/CBS/IS) totals — present only when
   * `aggregateTotals` ran with `{ emitRtc: true }` AND at least one item
   * carried `configuracaoIBSCBS`. Drives the `IBSCBSTot` / `ISTot` /
   * `vNFTot` groups in `buildTotalObject`. `vNF` (ICMSTot) is never affected.
   */
  readonly rtc?: RtcTotalSummary;
  /**
   * The Simples Nacional's IBS/CBS (NT 2026.005) — present only when an item
   * carried `simples`. `vNF` is never affected: the tax is already in the price.
   */
  readonly simples?: SimplesTotalSummary;
}

/** What a note stating the Simples' IBS/CBS adds to `<total>` and to each det. */
export interface SimplesTotalSummary {
  /** `IBSCBSTot/gTribSN` — `null` when no item carries `gTribSN` (cStat 1276). */
  readonly gTribSN: { readonly vIBSSN: number; readonly vCBSSN: number } | null;
  /** `det/vItem` of each item, in the order received. Σ = `vNF` = `vNFTot`. */
  readonly vItens: readonly number[];
}

/** Summed per-item RTC values for the total-level `IBSCBSTot` / `ISTot`. */
export interface RtcTotalSummary {
  readonly vBCIBSCBS: number;
  readonly vIBSUF: number;
  readonly vIBSMun: number;
  readonly vIBS: number;
  readonly vCBS: number;
  readonly vIS: number;
  /** W59e `gEstornoCred` — present only when an item carries `gEstornoCred`. */
  readonly estornoCred?: { readonly vIBSEstCred: number; readonly vCBSEstCred: number };
}

/**
 * Whole-NF-e values that are NOT derivable from per-item imposto.
 * Today: vFrete (only when frete.modalidade='0'), vSeg (insurance),
 * vDesc (pedido-level discount), vOutro (catch-all).
 */
export interface TotalExtras {
  readonly vFrete?: number;
  readonly vSeg?: number;
  readonly vDesc?: number;
  readonly vOutro?: number;
}

/**
 * Aggregate per-item values into the ICMSTot bag. The bag is then
 * serialised by `buildTotalXml`. `extras` carries the whole-NF-e
 * values (frete, insurance, …) the orchestrator computes from
 * non-item sources (`pedido.freteInicial`, etc.).
 *
 * vNF is computed as `vProd + vST + vFCPST + vFrete + vSeg + vOutro
 * + vIPI − vDesc`, mirroring Flutter `pedido_nfe_base.dart:1729` and
 * the SEFAZ formula for `<vNF>` (NT 2018.005).
 *
 * `opts.grupos` must be the one each item's `buildImpostoXml` received: with
 * `somenteIbsCbs` (a nota de crédito/débito) no item emits ICMS, IPI, PIS or
 * COFINS, so their buckets stay zero whatever the stored configs say — the
 * totals must equal Σ of what the items EMIT (rejections 531/532/602/603).
 */
export function aggregateTotals(
  items: ReadonlyArray<PerItem>,
  extras: TotalExtras = {},
  opts: { emitRtc?: boolean; grupos?: ModoGruposImposto } = {},
): TotalAggregation {
  const somenteIbsCbs = opts.grupos === MODO_GRUPOS_IMPOSTO.somenteIbsCbs;
  let vProd = 0;
  let vBC = 0;
  let vICMS = 0;
  let vBCST = 0;
  let vST = 0;
  let vFCPST = 0;
  let vFCPSTRet = 0;
  let vIPI = 0;
  let vPIS = 0;
  let vCOFINS = 0;
  // RTC (IBS/CBS/IS) accumulators — populated only with `{ emitRtc: true }`.
  let rtcBC = 0;
  let rtcIBSUF = 0;
  let rtcIBSMun = 0;
  let rtcIBS = 0;
  let rtcCBS = 0;
  let rtcIS = 0;
  let rtcCount = 0;
  let estIBS = 0;
  let estCBS = 0;
  let estCount = 0;

  for (const { item, imposto, ajuste, simples } of items) {
    // First, so no branch below can answer for an item that asks for both.
    if (simples != null && (opts.emitRtc || ajuste != null)) {
      throw new NFeTributeError(
        'the Simples Nacional IBS/CBS (gTribSN) and the Reforma Tributária groups never go together',
      );
    }
    // `indTot='0'` (não compõe o total, #398): vProd stays out of the goods
    // total — SEFAZ validates ICMSTot.vProd against Σ vProd of indTot=1 items
    // only. Deliberate deviation from the legacy Flutter engine, which emitted
    // indTot='0' but summed unconditionally (a latent totals-mismatch
    // rejection); tribute buckets below still sum EVERY item.
    if (item.indTot !== '0') vProd += item.vProd;
    // RTC runs for every item (incl. ISSQN-only) before the ICMS `continue`.
    // Base = the net-of-discount tribute value (matches the per-item
    // `buildImpostoXml` base), NOT the gross `vProd` accumulated above.
    if (ajuste != null) {
      if (!opts.emitRtc) {
        throw new NFeTributeError(
          'an IBS/CBS adjustment item needs the filial to emit the Reforma Tributária',
        );
      }
      rtcCount += 1;
      if (ajuste.grupo === GRUPO_AJUSTE_RTC.estornoCred) {
        estIBS += ajuste.vIBS;
        estCBS += ajuste.vCBS;
        estCount += 1;
      }
    } else if (simples != null) {
      // Its amounts are summed by `totaisDoSimples`; nothing here is added to vNF.
    } else if (somenteIbsCbs && (!opts.emitRtc || imposto.configuracaoIBSCBS == null)) {
      // The same refusal `buildImpostoXml` makes for this item: without IBS/CBS
      // it would emit no tax group at all.
      throw new NFeTributeError(
        'nota de crédito/débito carries only IBS/CBS: every item needs it, with the Reforma Tributária on',
      );
    } else if (opts.emitRtc && imposto.configuracaoIBSCBS != null) {
      const rtcBase = item.vBaseTributavel ?? item.vProd;
      const r = computeRtcItemValues(parseRtcConfig(imposto.configuracaoIBSCBS), rtcBase);
      rtcBC += r.vBC;
      rtcIBSUF += r.vIBSUF;
      rtcIBSMun += r.vIBSMun;
      rtcIBS += r.vIBS;
      rtcCBS += r.vCBS;
      rtcIS += r.vIS;
      rtcCount += 1;
    }
    // IBS/CBS only: nothing below is on the wire for this item.
    if (somenteIbsCbs) continue;
    vIPI += vIpiDoItem(imposto);
    const icms = imposto.configuracaoICMS;
    // ISSQN-only item — no ICMS contribution. An item carrying <ISSQN> emits NO
    // <ICMS> (xs:choice; buildImpostoXml drops the ICMS config when ISSQN is set),
    // so its ICMS/ST config must NOT roll into the totals — otherwise ICMSTot
    // carries vICMS/vBCST/vST no item ever emitted (a totals mismatch SEFAZ rejects).
    if (icms == null || imposto.configuracaoISSQN != null) continue;
    // PIS/COFINS (602/603): only items that carry <ICMS> — past the `continue`
    // above — and regardless of indTot, whose rule covers vProd alone. Sum the
    // per-item ROUNDED values the det emits, on the same net base and quantity
    // `buildImpostoXml` received; rounding a raw Σ instead can land a cent away.
    const pisCofins = computePisCofinsItemValues(imposto, {
      vProd: item.vBaseTributavel ?? item.vProd,
      qTrib: item.qTrib,
    });
    vPIS += pisCofins.vPIS;
    vCOFINS += pisCofins.vCOFINS;
    // CSOSN 101/201 contribute NOTHING to ICMSTot.vBC/vICMS. `vCredICMSSN` is
    // the Simples Nacional transferable credit (LC 123/2006 art. 23) that the
    // buyer may appropriate — it is not ICMS debited by the emitter, and the
    // ICMSSN101/ICMSSN201 item groups carry no <vICMS> element. Adding it here
    // makes ICMSTot.vICMS > Σ item vICMS (which is 0), which SEFAZ rejects with
    // cStat 532 ("Total do ICMS difere do somatório dos itens", MOC 7.0 Anexo I
    // W04). Only CSOSN 900's real <vICMS> rolls up (below). Matches the legacy
    // Flutter engine, whose vICMS_ICMSTot stays 0 for SN-credit notes.
    const st = stDoItem(imposto);
    vBCST += st.vBCST;
    vST += st.vST;
    vFCPST += st.vFCPST;
    if (icms.csosn === CSOSN.icmsCobradoAnteriormente && icms.csosn500) {
      vFCPSTRet += icms.csosn500.vFCPSTRet ?? 0;
    } else if (icms.csosn === CSOSN.outros && icms.csosn900) {
      vBC += icms.csosn900.vBC ?? 0;
      vICMS += icms.csosn900.vICMS ?? 0;
    }
    // CSOSN 102/103/300/400 add nothing to the ICMS bucket.
  }

  const vFrete = extras.vFrete ?? 0;
  const vSeg = extras.vSeg ?? 0;
  const vDesc = extras.vDesc ?? 0;
  const vOutro = extras.vOutro ?? 0;
  const vNF = roundReais(vProd + vST + vFCPST + vFrete + vSeg + vOutro + vIPI - vDesc);
  const simplesTot = totaisDoSimples(items, vNF, somenteIbsCbs);
  return {
    vBC: roundReais(vBC),
    vICMS: roundReais(vICMS),
    vICMSDeson: 0,
    vFCP: 0,
    vBCST: roundReais(vBCST),
    vST: roundReais(vST),
    vFCPST: roundReais(vFCPST),
    vFCPSTRet: roundReais(vFCPSTRet),
    vProd: roundReais(vProd),
    vFrete: roundReais(vFrete),
    vSeg: roundReais(vSeg),
    vDesc: roundReais(vDesc),
    vII: 0,
    vIPI: roundReais(vIPI),
    vIPIDevol: 0,
    vPIS: roundReais(vPIS),
    vCOFINS: roundReais(vCOFINS),
    vOutro: roundReais(vOutro),
    vNF,
    ...(opts.emitRtc && rtcCount > 0
      ? {
          rtc: {
            vBCIBSCBS: roundReais(rtcBC),
            vIBSUF: roundReais(rtcIBSUF),
            vIBSMun: roundReais(rtcIBSMun),
            vIBS: roundReais(rtcIBS),
            vCBS: roundReais(rtcCBS),
            vIS: roundReais(rtcIS),
            ...(estCount > 0
              ? {
                  estornoCred: { vIBSEstCred: roundReais(estIBS), vCBSEstCred: roundReais(estCBS) },
                }
              : {}),
          },
        }
      : {}),
    ...(simplesTot != null ? { simples: simplesTot } : {}),
  };
}

/**
 * The `<vIPI>` an item emits. Only IPITrib CSTs (00/49/50/99) emit one; IPINT
 * CSTs carry a stored vIPI in some legacy configs but emit nothing, so counting
 * it would make ICMSTot.vIPI > Σ item vIPI. Mirrors buildIPI's IPI_TRIB_CSTS gate.
 */
function vIpiDoItem(imposto: Imposto): number {
  const ipi = imposto.configuracaoIPI;
  return ipi?.vIPI != null && IPI_TRIB_CSTS.has(ipi.CST) ? ipi.vIPI : 0;
}

/** The ICMS-ST and FCP-ST an item emits — zero for an ISSQN item (no `<ICMS>`). */
function stDoItem(imposto: Imposto): { vBCST: number; vST: number; vFCPST: number } {
  const icms = imposto.configuracaoICMS;
  const zero = { vBCST: 0, vST: 0, vFCPST: 0 };
  if (icms == null || imposto.configuracaoISSQN != null) return zero;
  if (icms.csosn === CSOSN.tributadaComCreditoComSt && icms.csosn201) {
    const c = icms.csosn201;
    return { vBCST: c.vBCST, vST: c.vICMSST, vFCPST: c.vFCPST ?? 0 };
  }
  if (
    (icms.csosn === CSOSN.tributadaSemCreditoComSt ||
      icms.csosn === CSOSN.isencaoFaixaReceitaBrutaComSt) &&
    icms.csosn202ou203
  ) {
    const c = icms.csosn202ou203;
    return { vBCST: c.vBCST, vST: c.vICMSST, vFCPST: c.vFCPST ?? 0 };
  }
  if (icms.csosn === CSOSN.outros && icms.csosn900) {
    const c = icms.csosn900;
    return { vBCST: c.vBCST ?? 0, vST: c.vICMSST ?? 0, vFCPST: c.vFCPST ?? 0 };
  }
  return zero;
}

/**
 * The Simples Nacional totals of a note (NT 2026.005 W59h), or `null` when no
 * item carries `simples` — then nothing at all is added to the XML.
 *
 * `vItem` is "sua participação no total da nota" (XSD): the same parts `vNF`
 * adds, per item. An `indTot='0'` item takes part with neither its goods nor its
 * discount, as in `vNF`.
 *
 * ⚠️ Σ `vItem` is compared with `vNF` and a difference THROWS: SEFAZ would answer
 * 1094 after the note was numbered and signed. Two things cause it: `componentes`
 * that are not the ones the dets carry, or an item with a fraction of a cent —
 * `vNF` rounds the sum once, each `vItem` is rounded alone. Of the item's parts
 * only IPI, ICMS-ST and FCP-ST are stored amounts an operator types, so the
 * message names the items that have such a fraction there.
 */
function totaisDoSimples(
  items: ReadonlyArray<PerItem>,
  vNF: number,
  somenteIbsCbs: boolean,
): SimplesTotalSummary | null {
  if (!items.some((i) => i.simples != null)) return null;
  const vItens = items.map(({ item, imposto, componentes: c }) => {
    const st = somenteIbsCbs ? null : stDoItem(imposto);
    return roundReais(
      (item.indTot === '0' ? 0 : item.vProd - (c?.vDesc ?? 0)) +
        (c?.vFrete ?? 0) +
        (c?.vSeg ?? 0) +
        (c?.vOutro ?? 0) +
        (st == null ? 0 : st.vST + st.vFCPST + vIpiDoItem(imposto)),
    );
  });
  const soma = roundReais(vItens.reduce((a, b) => a + b, 0));
  if (soma !== vNF) {
    const comFracao = items.flatMap(({ imposto }, i) => {
      if (somenteIbsCbs) return []; // none of the three is on the wire
      const st = stDoItem(imposto);
      const valores = [vIpiDoItem(imposto), st.vST, st.vFCPST];
      return valores.some((v) => v !== roundReais(v)) ? [i + 1] : [];
    });
    throw new NFeTributeError(
      `the items' vItem add up to ${soma}, but the note's total is ${vNF} (SEFAZ cStat 1094)` +
        (comFracao.length > 0
          ? `: the IPI, ICMS-ST or FCP-ST value of item(s) ${comFracao.join(', ')} has a fraction of a cent — store it with 2 decimals`
          : ''),
    );
  }
  const grupos = items.flatMap((i) => (i.simples?.gTribSN != null ? [i.simples.gTribSN] : []));
  return {
    gTribSN:
      grupos.length === 0
        ? null
        : {
            vIBSSN: roundReais(grupos.reduce((s, g) => s + g.vIBSSN, 0)),
            vCBSSN: roundReais(grupos.reduce((s, g) => s + g.vCBSSN, 0)),
          },
    vItens,
  };
}

/**
 * Aggregate per-item ISSQN values into the optional `<ISSQNtot>` block.
 *
 * Returns `undefined` when no item carries `configuracaoISSQN` (the
 * common case for retail). When at least one item is ISSQN, `extras.dCompet`
 * is required by the XSD, and a caller must supply it. `apps/nfe` never calls
 * this: it refuses ISSQN items (#1656), and threading `dCompet` in is part of
 * the NF-e conjugada follow-up.
 *
 * vServ is the sum of `item.vProd` for ISSQN items (per Lei Complementar
 * 116/2003 — service revenue, not merchandise). The rest are summed
 * directly off `configuracaoISSQN` fields.
 */
export function aggregateISSQN(
  items: ReadonlyArray<PerItem>,
  extras?: ISSQNExtras,
): TNFe_infNFe_total_ISSQNtot | undefined {
  const issqnItems = items.filter((p) => p.imposto.configuracaoISSQN != null);
  if (issqnItems.length === 0) return undefined;
  if (extras == null) {
    throw new Error('aggregateISSQN: extras.dCompet is required when items carry ISSQN');
  }

  let vServ = 0;
  let vBC = 0;
  let vISS = 0;
  let vDeducao = 0;
  let vDescIncond = 0;
  let vDescCond = 0;
  let vISSRet = 0;
  let vOutro = 0;

  for (const { item, imposto } of issqnItems) {
    const issqn = imposto.configuracaoISSQN!;
    vServ += item.vProd;
    vBC += issqn.vBC;
    vISS += issqn.vISSQN;
    vDeducao += issqn.vDeducao ?? 0;
    vDescIncond += issqn.vDescIncond ?? 0;
    vDescCond += issqn.vDescCond ?? 0;
    vISSRet += issqn.vISSRet ?? 0;
    vOutro += issqn.vOutro ?? 0;
  }

  const out: TNFe_infNFe_total_ISSQNtot = {
    vServ: fmtMoney('vServ', roundReais(vServ)),
    vBC: fmtMoney('vBC', roundReais(vBC)),
    vISS: fmtMoney('vISS', roundReais(vISS)),
    dCompet: extras.dCompet,
  };
  if (vDeducao > 0) out.vDeducao = fmtMoney('vDeducao', roundReais(vDeducao));
  if (vDescIncond > 0) out.vDescIncond = fmtMoney('vDescIncond', roundReais(vDescIncond));
  if (vDescCond > 0) out.vDescCond = fmtMoney('vDescCond', roundReais(vDescCond));
  if (vISSRet > 0) out.vISSRet = fmtMoney('vISSRet', roundReais(vISSRet));
  if (vOutro > 0) out.vOutro = fmtMoney('vOutro', roundReais(vOutro));
  if (extras.cRegTrib != null) out.cRegTrib = extras.cRegTrib;
  return out;
}

/**
 * Aggregate per-item retentions into the optional `<retTrib>` block.
 *
 * Sums the 7 SEFAZ-wire fields across every item's `retencao`:
 * vRetPIS, vRetCOFINS, vRetCSLL, vBCIRRF, vIRRF, vBCRetPrev, vRetPrev.
 * Returns `undefined` when no item carries retentions (typical for
 * retail Simples Nacional). Each output field is omitted unless the
 * cumulative sum is > 0 — matches Flutter parity and avoids emitting
 * zeroed-out retentions that confuse SEFAZ downstream.
 */
export function aggregateRetTrib(
  items: ReadonlyArray<PerItem>,
): TNFe_infNFe_total_retTrib | undefined {
  let vRetPIS = 0;
  let vRetCOFINS = 0;
  let vRetCSLL = 0;
  let vBCIRRF = 0;
  let vIRRF = 0;
  let vBCRetPrev = 0;
  let vRetPrev = 0;
  let any = false;

  for (const { imposto } of items) {
    const r = imposto.retencao;
    if (r == null) continue;
    any = true;
    vRetPIS += r.vRetPIS ?? 0;
    vRetCOFINS += r.vRetCOFINS ?? 0;
    vRetCSLL += r.vRetCSLL ?? 0;
    vBCIRRF += r.vBCIRRF ?? 0;
    vIRRF += r.vIRRF ?? 0;
    vBCRetPrev += r.vBCRetPrev ?? 0;
    vRetPrev += r.vRetPrev ?? 0;
  }
  if (!any) return undefined;

  const out: TNFe_infNFe_total_retTrib = {};
  if (vRetPIS > 0) out.vRetPIS = fmtMoney('vRetPIS', roundReais(vRetPIS));
  if (vRetCOFINS > 0) out.vRetCOFINS = fmtMoney('vRetCOFINS', roundReais(vRetCOFINS));
  if (vRetCSLL > 0) out.vRetCSLL = fmtMoney('vRetCSLL', roundReais(vRetCSLL));
  if (vBCIRRF > 0) out.vBCIRRF = fmtMoney('vBCIRRF', roundReais(vBCIRRF));
  if (vIRRF > 0) out.vIRRF = fmtMoney('vIRRF', roundReais(vIRRF));
  if (vBCRetPrev > 0) out.vBCRetPrev = fmtMoney('vBCRetPrev', roundReais(vBCRetPrev));
  if (vRetPrev > 0) out.vRetPrev = fmtMoney('vRetPrev', roundReais(vRetPrev));
  return out;
}

/**
 * Build the typed `<total>` value. Every ICMSTot field is required
 * by the XSD; the META walker emits them in XSD order. Optional
 * `ISSQNtot` and `retTrib` blocks ride alongside when relevant.
 */
export function buildTotalObject(
  totals: TotalAggregation,
  optional: {
    issqnTot?: TNFe_infNFe_total_ISSQNtot;
    retTrib?: TNFe_infNFe_total_retTrib;
  } = {},
): TNFe_infNFe_total {
  const ICMSTot: TNFe_infNFe_total_ICMSTot = {
    vBC: fmtMoney('vBC', totals.vBC),
    vICMS: fmtMoney('vICMS', totals.vICMS),
    vICMSDeson: fmtMoney('vICMSDeson', totals.vICMSDeson),
    vFCP: fmtMoney('vFCP', totals.vFCP),
    vBCST: fmtMoney('vBCST', totals.vBCST),
    vST: fmtMoney('vST', totals.vST),
    vFCPST: fmtMoney('vFCPST', totals.vFCPST),
    vFCPSTRet: fmtMoney('vFCPSTRet', totals.vFCPSTRet),
    vProd: fmtMoney('vProd', totals.vProd),
    vFrete: fmtMoney('vFrete', totals.vFrete),
    vSeg: fmtMoney('vSeg', totals.vSeg),
    vDesc: fmtMoney('vDesc', totals.vDesc),
    vII: fmtMoney('vII', totals.vII),
    vIPI: fmtMoney('vIPI', totals.vIPI),
    vIPIDevol: fmtMoney('vIPIDevol', totals.vIPIDevol),
    vPIS: fmtMoney('vPIS', totals.vPIS),
    vCOFINS: fmtMoney('vCOFINS', totals.vCOFINS),
    vOutro: fmtMoney('vOutro', totals.vOutro),
    vNF: fmtMoney('vNF', totals.vNF),
  };
  const vTotTrib = fmtMoneyOpt('vTotTrib', totals.vTotTrib);
  if (vTotTrib != null) ICMSTot.vTotTrib = vTotTrib;
  const vFCPUFDest = fmtMoneyOpt('vFCPUFDest', totals.vFCPUFDest);
  if (vFCPUFDest != null) ICMSTot.vFCPUFDest = vFCPUFDest;
  const vICMSUFDest = fmtMoneyOpt('vICMSUFDest', totals.vICMSUFDest);
  if (vICMSUFDest != null) ICMSTot.vICMSUFDest = vICMSUFDest;
  const vICMSUFRemet = fmtMoneyOpt('vICMSUFRemet', totals.vICMSUFRemet);
  if (vICMSUFRemet != null) ICMSTot.vICMSUFRemet = vICMSUFRemet;

  const out: TNFe_infNFe_total = { ICMSTot };
  if (optional.issqnTot != null) out.ISSQNtot = optional.issqnTot;
  if (optional.retTrib != null) out.retTrib = optional.retTrib;
  // Reforma Tributária totals (NT 2025.002, Grupo W03). `vNFTot` = `vNF` plus
  // the RTC tributes ("por fora"); `ICMSTot.vNF` stays untouched (the 2025–2026
  // transition rule — RV VB01-10 Exceção 1). The diferimento / crédito-presumido
  // sub-fields are zero in the tributação-integral shape we emit.
  if (totals.rtc != null) {
    const r = totals.rtc;
    const ibsCbsTot: TIBSCBSMonoTot = {
      vBCIBSCBS: fmtMoney('vBCIBSCBS', r.vBCIBSCBS),
      gIBS: {
        gIBSUF: { vDif: '0.00', vDevTrib: '0.00', vIBSUF: fmtMoney('vIBSUF', r.vIBSUF) },
        gIBSMun: { vDif: '0.00', vDevTrib: '0.00', vIBSMun: fmtMoney('vIBSMun', r.vIBSMun) },
        vIBS: fmtMoney('vIBS', r.vIBS),
        vCredPres: '0.00',
        vCredPresCondSus: '0.00',
      },
      gCBS: {
        vDif: '0.00',
        vDevTrib: '0.00',
        vCBS: fmtMoney('vCBS', r.vCBS),
        vCredPres: '0.00',
        vCredPresCondSus: '0.00',
      },
    };
    if (r.estornoCred != null) {
      ibsCbsTot.gEstornoCred = {
        vIBSEstCred: fmtMoney('vIBSEstCred', r.estornoCred.vIBSEstCred),
        vCBSEstCred: fmtMoney('vCBSEstCred', r.estornoCred.vCBSEstCred),
      };
    }
    out.IBSCBSTot = ibsCbsTot;
    if (r.vIS > 0) {
      const isTot: TISTot = { vIS: fmtMoney('vIS', r.vIS) };
      out.ISTot = isTot;
    }
    out.vNFTot = fmtMoney('vNFTot', roundReais(totals.vNF + r.vIBS + r.vCBS + r.vIS));
  }
  // The Simples Nacional's (NT 2026.005): no regular-regime base, so `vBCIBSCBS`
  // — required by the XSD — is zero, and `vNFTot` = `vNF` (NT 2026.012 §4.3).
  if (totals.simples != null) {
    const g = totals.simples.gTribSN;
    out.IBSCBSTot = {
      vBCIBSCBS: '0.00',
      ...(g != null
        ? {
            gTribSN: {
              vIBSSN: fmtMoney('vIBSSN', g.vIBSSN),
              vCBSSN: fmtMoney('vCBSSN', g.vCBSSN),
            },
          }
        : {}),
    };
    out.vNFTot = fmtMoney('vNFTot', totals.vNF);
  }
  return out;
}

/**
 * Emit the `<total>` XML block from a `TotalAggregation`. Element
 * ordering and text escaping are owned by `serializeFragment`'s
 * META-driven walker (same path used by `ide` / `emit` / `dest`).
 */
export function buildTotalXml(
  totals: TotalAggregation,
  optional: {
    issqnTot?: TNFe_infNFe_total_ISSQNtot;
    retTrib?: TNFe_infNFe_total_retTrib;
  } = {},
): string {
  return serializeFragment(
    'TNFe_infNFe_total',
    'total',
    buildTotalObject(totals, optional) as unknown as XmlValue,
  );
}
