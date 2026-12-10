/**
 * Reforma Tributária do Consumo (RTC) — IBS / CBS / IS builders.
 *
 * Emits the NT 2025.002 **item-level** `IBSCBS` (Grupo UB) + optional `IS`
 * groups, and exposes the per-item value computation reused by the `<total>`
 * aggregator (`total.ts`) so the item and the total never drift.
 *
 * Scope: the **"tributação integral"** shape — CST + cClassTrib + the IBS-UF /
 * IBS-Município / CBS alíquotas. Diferimento / redução / monofásica / crédito
 * presumido subgroups are out of scope (future NT-driven follow-up). The
 * CST/cClassTrib codes are caller-supplied (the Anexo III/IV tables are
 * Portal-published, not vendored). See
 * `.claude/skills/nfe/references/rtc-ibs-cbs-is.md`.
 *
 * Per the wire codegen (`nfe-schema.ts`), `IS` and `IBSCBS` are **sibling**
 * slots under `det/imposto` (not nested), so the dispatcher attaches each
 * independently.
 */
import {
  COMPETENCIA_AAAA_MM,
  GRUPO_AJUSTE_RTC,
  vereditoIsRtc,
  type GrupoAjusteRtc,
} from '@delfrance/schemas';

import { NFeTributeError } from './errors';
import { fmtMoney, fmtQuantity, fmtRate, roundReais } from './format';
import {
  configuracaoIBSCBSSchema,
  type ConfiguracaoIBSCBS,
  type ConfiguracaoISRtc,
} from './schemas';
import type { TIS, TTribNFe } from '../types/nfe-schema';

/**
 * Strict-parse a stored, known-field partial `configuracaoIBSCBS` draft into
 * the complete typed RTC config. Throws `NFeTributeError` when RTC
 * emission is on for an item but its registered config is incomplete/invalid —
 * surfaced to the operator at emit time, never silently emitting bad values.
 * The same class as a partial ICMSSN900 group, because it is the same kind of
 * defect: a stored config the operator fixes and re-emits (#506).
 */
export function parseRtcConfig(raw: unknown): ConfiguracaoIBSCBS {
  const result = configuracaoIBSCBSSchema.safeParse(raw);
  if (result.success) return result.data;
  const first = result.error.issues[0];
  throw new NFeTributeError(
    `Invalid configuracaoIBSCBS (RTC emission is on for this item): ` +
      `${first?.path.join('.') ?? '(root)'} — ${first?.message ?? 'parse failed'}`,
  );
}

/** Per-item RTC monetary values — single source of truth for item + total. */
export interface RtcItemValues {
  readonly vBC: number;
  readonly vIBSUF: number;
  readonly vIBSMun: number;
  readonly vIBS: number;
  readonly vCBS: number;
  readonly vIS: number;
}

/**
 * Compute the per-item IBS/CBS/IS values from the config + the line total.
 * `vBC` defaults to `vProd` (Simples Nacional posture). Each value is rounded
 * at 2dp via the canonical `roundReais` (from the IEEE-754 double, byte-parity
 * with Dart's `duasCasasDecimais`), matching the PIS/COFINS path.
 */
export function computeRtcItemValues(cfg: ConfiguracaoIBSCBS, vProd: number): RtcItemValues {
  const vBC = cfg.vBC ?? vProd;
  const vIBSUF = roundReais((vBC * cfg.pIBSUF) / 100);
  const vIBSMun = roundReais((vBC * cfg.pIBSMun) / 100);
  const vIBS = roundReais(vIBSUF + vIBSMun);
  const vCBS = roundReais((vBC * cfg.pCBS) / 100);
  // IS has its own base (`vBCIS`); the fallback is the item line value, not the
  // IBS/CBS `vBC` override — keep them independent.
  const vIS = cfg.is != null ? computeIS(cfg.is, vProd) : 0;
  return { vBC, vIBSUF, vIBSMun, vIBS, vCBS, vIS };
}

/**
 * IS value: ad valorem (`pIS` over a base) takes precedence; otherwise per-unit
 * (`pISEspec × qTrib`). Returns 0 when neither is configured.
 */
function computeIS(cfg: ConfiguracaoISRtc, vBCFallback: number): number {
  if (cfg.pIS != null) {
    const base = cfg.vBCIS ?? vBCFallback;
    return roundReais((base * cfg.pIS) / 100);
  }
  if (cfg.pISEspec != null && cfg.qTrib != null) {
    return roundReais(cfg.pISEspec * cfg.qTrib);
  }
  return 0;
}

/** Build the item-level `<IBSCBS>` (Grupo UB) wire value. */
export function buildIBSCBS(cfg: ConfiguracaoIBSCBS, vProd: number): TTribNFe {
  const v = computeRtcItemValues(cfg, vProd);
  return {
    CST: cfg.CST,
    cClassTrib: cfg.cClassTrib,
    gIBSCBS: {
      vBC: fmtMoney('IBSCBS.vBC', v.vBC),
      gIBSUF: {
        pIBSUF: fmtRate('pIBSUF', cfg.pIBSUF),
        vIBSUF: fmtMoney('vIBSUF', v.vIBSUF),
      },
      gIBSMun: {
        pIBSMun: fmtRate('pIBSMun', cfg.pIBSMun),
        vIBSMun: fmtMoney('vIBSMun', v.vIBSMun),
      },
      vIBS: fmtMoney('vIBS', v.vIBS),
      gCBS: {
        pCBS: fmtRate('pCBS', cfg.pCBS),
        vCBS: fmtMoney('vCBS', v.vCBS),
      },
    },
  };
}

/**
 * One item's IBS/CBS on a nota de débito whose tipo binds a fixed cClassTrib
 * (NT 2025.002 UB14-70): the tipo supplies the classification and the group
 * (`grupoDeAjusteDoTipo`, `@delfrance/schemas`), the operator the AMOUNTS —
 * no alíquota applies to a transfer, an adjustment or a reversal of credit.
 */
export interface AjusteIbsCbsItem {
  readonly cClassTrib: string;
  readonly grupo: GrupoAjusteRtc;
  readonly vIBS: number;
  readonly vCBS: number;
  /**
   * `AAAA-MM` — required by `gTransfCred` (UB106a, NT 2025.002 v1.60 /
   * PL_010i) and `gAjusteCompet` (UB113): `grupoExigeCompetencia`. Ignored by
   * the other groups.
   */
  readonly competApur: string | null;
}

/** The item's `competApur`, or a throw: the group cannot be emitted without it. */
function competApurDe(a: AjusteIbsCbsItem): string {
  if (a.competApur == null || !COMPETENCIA_AAAA_MM.test(a.competApur)) {
    throw new NFeTributeError(
      `${a.grupo} requires competApur as AAAA-MM, got ${JSON.stringify(a.competApur)}`,
    );
  }
  return a.competApur;
}

/**
 * Build the item-level `<IBSCBS>` of an adjustment item: CST + cClassTrib and
 * the ONE group the tipo names — never `gIBSCBS`, which none of these CSTs
 * (410, 800, 811) admits (`ind_gIBSCBS = 0`, cStat 1021).
 *
 * `gCredPresIBSZFM` is refused: crédito 02 cannot be emitted before 2029
 * (1145) and needs the item's `prod/tpCredPresIBSZFM`, which is not modelled.
 */
export function buildIBSCBSAjuste(a: AjusteIbsCbsItem): TTribNFe {
  const base = { CST: a.cClassTrib.slice(0, 3), cClassTrib: a.cClassTrib };
  switch (a.grupo) {
    case GRUPO_AJUSTE_RTC.transfCred:
      return {
        ...base,
        gTransfCred: {
          // UB106a — 1-1 since NT 2025.002 v1.60; SEFAZ refuses the lote (225) without it.
          competApur: competApurDe(a),
          vIBS: fmtMoney('gTransfCred.vIBS', a.vIBS),
          vCBS: fmtMoney('gTransfCred.vCBS', a.vCBS),
        },
      };
    case GRUPO_AJUSTE_RTC.ajusteCompet:
      return {
        ...base,
        gAjusteCompet: {
          competApur: competApurDe(a),
          vIBS: fmtMoney('gAjusteCompet.vIBS', a.vIBS),
          vCBS: fmtMoney('gAjusteCompet.vCBS', a.vCBS),
        },
      };
    case GRUPO_AJUSTE_RTC.estornoCred:
      return {
        ...base,
        gEstornoCred: {
          vIBSEstCred: fmtMoney('gEstornoCred.vIBSEstCred', a.vIBS),
          vCBSEstCred: fmtMoney('gEstornoCred.vCBSEstCred', a.vCBS),
        },
      };
    case GRUPO_AJUSTE_RTC.credPresIBSZFM:
      throw new NFeTributeError(
        'gCredPresIBSZFM is not emitted (crédito 02: from 2029, and prod/tpCredPresIBSZFM is not modelled)',
      );
  }
}

/**
 * Build the optional item-level `<IS>` (Imposto Seletivo) wire value.
 *
 * ⚠️ The XSD is NOT a choice between the two modes: once the value sequence
 * opens, `vBCIS` and `pIS` are BOTH required, then an optional `adRemIS` (the
 * per-unit rate — named `pISEspec` until PL_010f) with an optional
 * `uTrib` + `qTrib` pair, then `vIS`. So a per-unit IS still carries the base
 * and a `pIS` of 0. (The per-unit path emitted `pISEspec` alone before, which
 * no pack ever accepted.) `vBCIS` defaults to the item line value (`vProd`).
 *
 * The stored config keeps its `pISEspec` name; only the wire element moved.
 *
 * The mode — and the refusals — come from `vereditoIsRtc` (`@delfrance/schemas`),
 * the same verdict the web imposto editor refuses a save with (#1696 review).
 */
export function buildIS(cfg: ConfiguracaoISRtc, vProd: number): TIS {
  const out: TIS = {
    CSTIS: cfg.CSTIS,
    cClassTribIS: cfg.cClassTribIS,
  };
  const v = vereditoIsRtc(cfg);
  switch (v.tipo) {
    case 'adValorem': {
      const vBCIS = cfg.vBCIS ?? vProd;
      out.vBCIS = fmtMoney('vBCIS', vBCIS);
      out.pIS = fmtRate('pIS', v.pIS);
      out.vIS = fmtMoney('vIS', roundReais((vBCIS * v.pIS) / 100));
      return out;
    }
    case 'porUnidade':
      out.vBCIS = fmtMoney('vBCIS', cfg.vBCIS ?? vProd);
      out.pIS = fmtRate('pIS', 0);
      out.adRemIS = fmtRate('adRemIS', v.pISEspec);
      out.uTrib = v.uTrib;
      out.qTrib = fmtQuantity('qTrib', v.qTrib);
      out.vIS = fmtMoney('vIS', roundReais(v.pISEspec * v.qTrib));
      return out;
    case 'uTribAusente':
      // `uTrib` + `qTrib` are one XSD sequence: both or neither.
      throw new NFeTributeError('buildIS: a per-unit IS (pISEspec + qTrib) also needs uTrib');
    case 'semAliquota':
      // `configuracaoISRtcSchema`'s refine keeps this out of a parsed config;
      // a defensive backstop so `buildIS` can never emit a valueless `<IS>`.
      throw new NFeTributeError(
        'buildIS: IS requires pIS (ad valorem) or pISEspec + qTrib (per unit)',
      );
  }
}

/**
 * 2025–2026 RTC **test** alíquotas (per NT 2025.002 RV UB18-10 / UB56-10:
 * pIBSUF 0,1% and pCBS 0,9% in the transition years). A convenience for
 * fixtures/defaults — real rates always come from the registered config.
 * Years ≥ 2027 use the 0,05% reference; later years are TBD by SEFAZ.
 */
export function rtcTestRatesForYear(year: number): {
  pIBSUF: number;
  pIBSMun: number;
  pCBS: number;
} {
  if (year <= 2026) return { pIBSUF: 0.1, pIBSMun: 0, pCBS: 0.9 };
  return { pIBSUF: 0.05, pIBSMun: 0, pCBS: 0.9 };
}
