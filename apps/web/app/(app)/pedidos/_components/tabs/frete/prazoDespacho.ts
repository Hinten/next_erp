// Month and day (MMDD) from the Brazilian federal calendar. Optional days
// off, including Carnival and Corpus Christi, remain dispatch days.
const feriadosFixos = new Set([101, 421, 501, 907, 1012, 1102, 1115, 1120, 1225]);

// Gregorian Easter (Meeus/Jones/Butcher). Good Friday is two days earlier.
function sextaFeiraSanta(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(year, Math.floor(n / 31) - 1, (n % 31) + 1 - 2);
}

function diaUtil(date: Date): boolean {
  if (date.getDay() === 0 || date.getDay() === 6) return false;
  if (feriadosFixos.has((date.getMonth() + 1) * 100 + date.getDate())) return false;
  const sexta = sextaFeiraSanta(date.getFullYear());
  return date.getMonth() !== sexta.getMonth() || date.getDate() !== sexta.getDate();
}

/** Use the operator's local calendar, including across offset changes. */
export function prazoDespachoManual(now: Date): Date {
  const deadline = new Date(now.getTime());
  deadline.setHours(16, 0, 0, 0);
  if (now.getHours() >= 12) deadline.setDate(deadline.getDate() + 1);
  while (!diaUtil(deadline)) deadline.setDate(deadline.getDate() + 1);
  return deadline;
}
