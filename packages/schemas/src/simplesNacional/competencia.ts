/**
 * Competências fiscais (`YYYY-MM`) e a janela de 12 meses da RBT12.
 *
 * ⚠️ **O mês fiscal é o mês de São Paulo, não o de UTC.** `data_emissao` é ms
 * epoch, e uma nota emitida em 28/02 às 23h30 em São Paulo é 01/03 02h30 em
 * UTC. Cortar a janela em UTC jogaria essa nota para março — um erro de uma
 * nota por virada de mês, sempre na fronteira, sempre plausível.
 *
 * O fuso é passado explicitamente e nunca lido do processo: `apps/nfe` roda com
 * `TZ=America/Sao_Paulo` e os demais backends em UTC, então a mesma função
 * responderia diferente conforme o serviço — que é exatamente o que a regra
 * `delfrance/no-ambient-timezone` existe para impedir.
 */

/** O fuso em que a apuração do Simples é feita. */
export const FUSO_FISCAL = 'America/Sao_Paulo';

/** `'2026-09'`. */
export type Competencia = string;

const COMPETENCIA_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Decompõe `'2026-09'` em `{ ano: 2026, mes: 9 }`; `null` se malformada. */
export function parseCompetencia(competencia: string): { ano: number; mes: number } | null {
  const m = COMPETENCIA_RE.exec(competencia);
  if (m == null) return null;
  return { ano: Number(m[1]), mes: Number(m[2]) };
}

/** `{ ano: 2026, mes: 9 }` → `'2026-09'`. */
export function formatCompetencia(ano: number, mes: number): Competencia {
  return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}`;
}

/**
 * O offset do fuso, em minutos, no instante dado — descoberto pelo próprio
 * `Intl` em vez de assumido.
 *
 * ⚠️ O Brasil aboliu o horário de verão em 2019 e São Paulo é UTC−3 fixo desde
 * então, mas assumir `-180` deixaria a conta errada para qualquer data anterior
 * (o corpus legado tem NF-e de 2018) e para qualquer mudança futura de regra.
 * Perguntar custa uma formatação por fronteira, duas por apuração.
 */
function offsetMinutos(instanteUtcMs: number, fuso: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = Object.fromEntries(
    fmt.formatToParts(new Date(instanteUtcMs)).map((x) => [x.type, x.value]),
  );
  // `hour` can come back as '24' at midnight in some ICU versions.
  const hora = Number(p.hour) % 24;
  const comoUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    hora,
    Number(p.minute),
    Number(p.second),
  );
  return (comoUtc - instanteUtcMs) / 60_000;
}

/**
 * O primeiro instante de `YYYY-MM` no fuso fiscal, em ms epoch.
 *
 * Duas passadas: a primeira chuta o offset a partir da meia-noite UTC, a
 * segunda o corrige com o offset que vale no instante encontrado. Isso acerta
 * inclusive uma fronteira que caia dentro de uma mudança de offset.
 */
export function inicioDaCompetencia(
  competencia: string,
  fuso: string = FUSO_FISCAL,
): number | null {
  const partes = parseCompetencia(competencia);
  if (partes === null) return null;
  const meiaNoiteUtc = Date.UTC(partes.ano, partes.mes - 1, 1, 0, 0, 0);
  const primeiroChute = meiaNoiteUtc - offsetMinutos(meiaNoiteUtc, fuso) * 60_000;
  return meiaNoiteUtc - offsetMinutos(primeiroChute, fuso) * 60_000;
}

/** A competência seguinte: `'2026-12'` → `'2027-01'`. */
export function proximaCompetencia(competencia: string): Competencia | null {
  const p = parseCompetencia(competencia);
  if (p === null) return null;
  return p.mes === 12 ? formatCompetencia(p.ano + 1, 1) : formatCompetencia(p.ano, p.mes + 1);
}

/** `n` competências antes: `('2026-01', 1)` → `'2025-12'`. */
export function competenciaAnterior(competencia: string, n = 1): Competencia | null {
  const p = parseCompetencia(competencia);
  if (p === null || n < 0) return null;
  const total = p.ano * 12 + (p.mes - 1) - n;
  if (total < 0) return null;
  return formatCompetencia(Math.floor(total / 12), (total % 12) + 1);
}

/**
 * The first competência under the rules of CGSN 190/2026 (in force on
 * 01/01/2027): a window that closes one month earlier, another start-of-activity
 * rule (`regraDaRbt12`) and another 6th band (`tabelaSimples`).
 */
export const PRIMEIRA_COMPETENCIA_CGSN_190 = '2027-01';

/** Whether a (well-formed) competência is under CGSN 190. `YYYY-MM` sorts as text. */
export function valeCgsn190(competencia: Competencia): boolean {
  return competencia >= PRIMEIRA_COMPETENCIA_CGSN_190;
}

/**
 * The RBT12 window of a competência, half-open `[inicio, fim)` — always twelve
 * months, and the competência itself is never in it:
 *
 * | competência | the twelve months | rule |
 * |---|---|---|
 * | up to 2026-12 | right before it | LC 123 art. 18 §1º |
 * | from 2027-01 | before the month that precedes it | CGSN 140 art. 21 II "a" (CGSN 190) |
 *
 * For 2027-03: Feb/2026 to Jan/2027. The month left out is why the rate of a
 * month is already known when its first nota goes out.
 */
export function janelaRbt12(
  competencia: string,
  fuso: string = FUSO_FISCAL,
): { readonly inicioMs: number; readonly fimMs: number; readonly primeira: Competencia } | null {
  const fim = competenciaAnterior(competencia, valeCgsn190(competencia) ? 1 : 0);
  const primeira = fim === null ? null : competenciaAnterior(fim, 12);
  if (fim === null || primeira === null) return null;
  const inicioMs = inicioDaCompetencia(primeira, fuso);
  const fimMs = inicioDaCompetencia(fim, fuso);
  if (inicioMs === null || fimMs === null) return null;
  return { inicioMs, fimMs, primeira };
}

/** A janela do próprio mês de apuração, meia-aberta `[inicio, fim)`. */
export function janelaDaCompetencia(
  competencia: string,
  fuso: string = FUSO_FISCAL,
): { readonly inicioMs: number; readonly fimMs: number } | null {
  const proxima = proximaCompetencia(competencia);
  if (proxima === null) return null;
  const inicioMs = inicioDaCompetencia(competencia, fuso);
  const fimMs = inicioDaCompetencia(proxima, fuso);
  if (inicioMs === null || fimMs === null) return null;
  return { inicioMs, fimMs };
}

/** A competência a que um instante pertence, no fuso fiscal. */
export function competenciaDe(instanteMs: number, fuso: string = FUSO_FISCAL): Competencia {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
  });
  return fmt.format(new Date(instanteMs)).slice(0, 7);
}

/**
 * The competência the monthly run computes when it runs at `instanteMs`.
 *
 * - Until 2026, the month that has just closed: a rule may read the competência
 *   itself (1st month of activity).
 * - From 2027, the current month. No rule reads it or the month before it, and
 *   it is the rate the notas of this month state, so it has to be known now.
 *
 * At the turn, January 2027 computes 2027-01 and no run computes 2026-12, which
 * reads the same twelve months ({@link janelaRbt12}).
 */
export function competenciaAApurar(instanteMs: number): Competencia {
  const atual = competenciaDe(instanteMs);
  return valeCgsn190(atual) ? atual : competenciaAnterior(atual)!;
}
