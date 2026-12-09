import { type OrigemCmun, origemCmunSchema } from '@delfrance/schemas';
import { IBGE_UF_CODES } from './deps';

/**
 * One validated CEP faixa, ready for `cmunSchema.parse` in the import.
 *
 * `cMun` stays a STRING here — it is a 7-digit code, not a number, and the
 * Firestore schema stores it as written. `cepInicial`/`cepFinal` stay integers,
 * matching how the legacy CSV import (`int.parse`) stored them.
 */
export interface CMunFaixa {
  readonly cepInicial: number;
  readonly cepFinal: number;
  readonly cMun: string;
  readonly nomeMunicipio: string;
  /** UF sigla. Named `estado` to match `cmunSchema`, not the dump's `uf`. */
  readonly estado: string;
  /**
   * The row's provenance when the dump carried one (`viacep` for a faixa the
   * resolver learned and wrote back), `null` for a legacy row, which has none.
   * The import writes `origem ?? tabelao`, so a round trip never relabels a
   * ViaCEP-learned single-CEP faixa as authoritative.
   */
  readonly origem: OrigemCmun | null;
}

/**
 * Validation of the production `CMUN` dump.
 *
 * The dump is the ONLY copy of this dataset — there is no CSV, JSON or seed
 * file anywhere in `.old/`, and its provenance is undocumented. So every check
 * here is deliberately fatal and prints the offending rows: a corrupt export
 * has to be caught while a corrected one can still be obtained, not after the
 * table is imported and a wrong `<cMun>` is on a signed NF-e.
 */

/**
 * One JSONL line of the dump. `uf` is the legacy `TabelaoCmun` wire name; the
 * dump fills it from `estado` on rows this repo wrote (`src/dumpLine.ts`).
 * `origem` is present only on rows that had one.
 */
export interface CmunDumpRow {
  readonly cepInicial?: unknown;
  readonly cepFinal?: unknown;
  readonly cMun?: unknown;
  readonly nomeMunicipio?: unknown;
  readonly uf?: unknown;
  readonly origem?: unknown;
}

export class CmunDumpError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    const shown = issues.slice(0, 25);
    super(
      `O dump do CMUN falhou em ${issues.length} verificação(ões):\n` +
        shown.map((issue) => `  - ${issue}`).join('\n') +
        (issues.length > shown.length ? `\n  … e mais ${issues.length - shown.length}.` : ''),
    );
    this.name = 'CmunDumpError';
    this.issues = issues;
  }
}

export interface Gap {
  readonly from: number;
  readonly to: number;
  readonly size: number;
}

export interface GapReport {
  readonly count: number;
  /** How many CEP values fall in no faixa at all, between the first and last. */
  readonly cepsUncovered: number;
  /** The widest gaps, largest first. */
  readonly largest: readonly Gap[];
}

export interface ValidateResult {
  /** Sorted by `cepInicial`, disjoint, ready for `cmunSchema.parse`. */
  readonly ranges: readonly CMunFaixa[];
  /** Distinct 7-digit códigos represented. */
  readonly codeCount: number;
  /** Exterior rows (`uf: 'EX'` / `cMun: '9999999'`) dropped as unlookupable. */
  readonly droppedExterior: number;
  readonly gaps: GapReport;
  /** Non-fatal observations worth printing. */
  readonly warnings: readonly string[];
}

export interface ValidateOptions {
  /**
   * Enforce the "does this look like the whole of Brazil?" bands. On by default;
   * tests turn it off so they can use three-row fixtures.
   */
  readonly sanityBands?: boolean;
  /** How many gaps to include in the report. */
  readonly largestGaps?: number;
}

const MIN_CEP = 1_000_000;
const MAX_CEP = 99_999_999;

/**
 * Brazil has 5.570 municípios — a hard, known number, so this band is tight and
 * is the REAL truncation guard: a partial export loses municípios.
 */
const MIN_CODE_COUNT = 5_000;
const MAX_CODE_COUNT = 5_600;

/**
 * Faixas per município varies by source, so unlike the código count this is
 * only a coarse smoke check — hence the deliberately loose band. Do NOT tighten
 * it to a guess: a guard that cries wolf on a good export just gets disabled.
 * Duplication is already caught exactly by the overlap check, and truncation by
 * the código count above.
 *
 * The floor equals the código floor because every município present has at
 * least one faixa, so faixas >= códigos always holds. It used to be 5.570,
 * which assumed every município in Brazil is present. The real legacy table
 * holds about ONE faixa per município and lacks some of them: the 2026-12-03
 * dump had 5.534 faixas over 5.529 municípios, and that floor refused it.
 */
const MIN_RANGE_COUNT = MIN_CODE_COUNT;
const MAX_RANGE_COUNT = 25_000;

interface ParsedRow extends CMunFaixa {
  readonly sourceIndex: number;
}

/**
 * `cepInicial`/`cepFinal` MUST arrive as numbers. The legacy import ran
 * `int.parse` on the CSV and stored Firestore integers, so leading zeros are
 * already gone; a string-typed row would mean the dump mixed types and the
 * whole leading-zero assumption behind `Number(cep)` is void.
 */
function requireInteger(value: unknown, field: string, index: number, issues: string[]): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    issues.push(
      `linha ${index + 1}: ${field} deveria ser um inteiro (o legado grava Firestore integer), ` +
        `veio ${typeof value} ${JSON.stringify(value)}`,
    );
    return Number.NaN;
  }
  return value;
}

function parseRow(raw: CmunDumpRow, index: number, issues: string[]): ParsedRow | null {
  const before = issues.length;

  const cepInicial = requireInteger(raw.cepInicial, 'cepInicial', index, issues);
  const cepFinal = requireInteger(raw.cepFinal, 'cepFinal', index, issues);

  const cMunRaw = raw.cMun;
  if (typeof cMunRaw !== 'string' || !/^\d{7}$/.test(cMunRaw)) {
    issues.push(`linha ${index + 1}: cMun deveria ter 7 dígitos, veio ${JSON.stringify(cMunRaw)}`);
  }

  const uf = typeof raw.uf === 'string' ? raw.uf.toUpperCase() : '';
  if (!(uf in IBGE_UF_CODES)) {
    issues.push(`linha ${index + 1}: uf desconhecida ${JSON.stringify(raw.uf)}`);
  }

  // Absent/null = a legacy row (the import stamps it `tabelao`). Anything else
  // must be a known provenance: an unknown one would otherwise be written over
  // by the import's default and the distinction `origem` exists for is lost.
  let origem: OrigemCmun | null = null;
  if (raw.origem !== undefined && raw.origem !== null) {
    const parsedOrigem = origemCmunSchema.safeParse(raw.origem);
    if (parsedOrigem.success) origem = parsedOrigem.data;
    else issues.push(`linha ${index + 1}: origem desconhecida ${JSON.stringify(raw.origem)}`);
  }

  if (issues.length > before) return null;

  const cMun = cMunRaw as string;

  if (cepInicial < MIN_CEP || cepFinal > MAX_CEP) {
    issues.push(
      `linha ${index + 1}: faixa fora dos limites de CEP [${MIN_CEP}, ${MAX_CEP}]: ` +
        `${cepInicial}-${cepFinal}`,
    );
    return null;
  }
  if (cepFinal < cepInicial) {
    issues.push(`linha ${index + 1}: faixa invertida ${cepInicial}-${cepFinal}`);
    return null;
  }

  // THE check that catches a corrupt dump: the first 2 digits of an IBGE
  // município code are its state's code, so this cross-validates two columns
  // that were imported independently from the CSV.
  const expectedPrefix = IBGE_UF_CODES[uf as keyof typeof IBGE_UF_CODES];
  if (cMun.slice(0, 2) !== expectedPrefix) {
    issues.push(
      `linha ${index + 1}: cMun ${cMun} não pertence à UF ${uf} ` +
        `(prefixo esperado ${expectedPrefix}, veio ${cMun.slice(0, 2)})`,
    );
    return null;
  }

  return {
    cepInicial,
    cepFinal,
    cMun,
    nomeMunicipio: typeof raw.nomeMunicipio === 'string' ? raw.nomeMunicipio : '',
    estado: uf,
    origem,
    sourceIndex: index,
  };
}

function buildGapReport(rows: readonly ParsedRow[], largestGaps: number): GapReport {
  const gaps: Gap[] = [];
  let cepsUncovered = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const from = rows[i - 1]!.cepFinal + 1;
    const to = rows[i]!.cepInicial - 1;
    if (to < from) continue;
    const size = to - from + 1;
    cepsUncovered += size;
    gaps.push({ from, to, size });
  }

  return {
    count: gaps.length,
    cepsUncovered,
    largest: [...gaps].sort((a, b) => b.size - a.size).slice(0, largestGaps),
  };
}

/**
 * Validate + normalize a `CMUN` dump into importable faixas.
 *
 * Throws {@link CmunDumpError} listing every problem found, rather than the
 * first — one run should tell you everything wrong with the export.
 */
export function validateDump(
  rows: readonly CmunDumpRow[],
  options: ValidateOptions = {},
): ValidateResult {
  const sanityBands = options.sanityBands ?? true;
  const largestGaps = options.largestGaps ?? 20;

  const issues: string[] = [];
  const warnings: string[] = [];

  const parsed: ParsedRow[] = [];
  let droppedExterior = 0;

  rows.forEach((raw, index) => {
    // Exterior rows describe no CEP faixa anyone can look up. Drop them
    // explicitly (and report the count) rather than letting '99…' codes sit in
    // a table whose only job is CEP → município.
    // Case-insensitive: the main path uppercases `uf` before validating, so
    // a lowercase 'ex' row would otherwise skip this drop and land in the
    // encoded table as a bogus faixa.
    if ((typeof raw.uf === 'string' && raw.uf.toUpperCase() === 'EX') || raw.cMun === '9999999') {
      droppedExterior += 1;
      return;
    }
    const row = parseRow(raw, index, issues);
    if (row) parsed.push(row);
  });

  // Sort before the overlap check — the dump's document order is arbitrary
  // (the legacy seed used Firestore auto-ids).
  parsed.sort((a, b) => a.cepInicial - b.cepInicial || a.cepFinal - b.cepFinal);

  for (let i = 1; i < parsed.length; i += 1) {
    const previous = parsed[i - 1]!;
    const current = parsed[i]!;
    if (current.cepInicial <= previous.cepFinal) {
      issues.push(
        `faixas sobrepostas: ${previous.cepInicial}-${previous.cepFinal} (${previous.cMun}, ` +
          `linha ${previous.sourceIndex + 1}) e ${current.cepInicial}-${current.cepFinal} ` +
          `(${current.cMun}, linha ${current.sourceIndex + 1})`,
      );
    }
  }

  const codes = new Set(parsed.map((row) => row.cMun));

  if (sanityBands) {
    if (parsed.length < MIN_RANGE_COUNT || parsed.length > MAX_RANGE_COUNT) {
      issues.push(
        `total de faixas fora da banda esperada [${MIN_RANGE_COUNT}, ${MAX_RANGE_COUNT}]: ` +
          `${parsed.length} — o export parece truncado ou duplicado`,
      );
    }
    if (codes.size < MIN_CODE_COUNT || codes.size > MAX_CODE_COUNT) {
      issues.push(
        `municípios distintos fora da banda esperada [${MIN_CODE_COUNT}, ${MAX_CODE_COUNT}]: ` +
          `${codes.size} (o Brasil tem 5.570)`,
      );
    }
  }

  if (issues.length > 0) throw new CmunDumpError(issues);

  // Non-fatal: the same município spelled two ways across its faixas. Harmless
  // today (nothing reads the name) but a tell that the CSV had dirty rows.
  const nameByCode = new Map<string, string>();
  const conflicting = new Set<string>();
  for (const row of parsed) {
    if (row.nomeMunicipio === '') continue;
    const seen = nameByCode.get(row.cMun);
    if (seen === undefined) nameByCode.set(row.cMun, row.nomeMunicipio);
    else if (seen !== row.nomeMunicipio) conflicting.add(row.cMun);
  }
  if (conflicting.size > 0) {
    warnings.push(
      `${conflicting.size} município(s) com nomeMunicipio divergente entre suas faixas ` +
        `(ex.: ${[...conflicting].slice(0, 5).join(', ')})`,
    );
  }
  if (droppedExterior > 0) {
    warnings.push(`${droppedExterior} linha(s) de exterior (uf=EX / cMun=9999999) descartada(s)`);
  }

  return {
    ranges: parsed.map(({ sourceIndex: _ignored, ...faixa }) => faixa),
    codeCount: codes.size,
    droppedExterior,
    gaps: buildGapReport(parsed, largestGaps),
    warnings,
  };
}

/** Human-readable gap report — goes in the vendoring PR body. */
export function formatGapReport(gaps: GapReport): string {
  if (gaps.count === 0) return 'Nenhum buraco entre as faixas.';
  const lines = gaps.largest.map(
    (gap) =>
      `  ${String(gap.from).padStart(8, '0')}–${String(gap.to).padStart(8, '0')}  ` +
      `(${gap.size.toLocaleString('pt-BR')} CEPs)`,
  );
  return (
    `${gaps.count.toLocaleString('pt-BR')} buraco(s) entre faixas, ` +
    `${gaps.cepsUncovered.toLocaleString('pt-BR')} CEPs sem faixa.\n` +
    `Maiores:\n${lines.join('\n')}`
  );
}
