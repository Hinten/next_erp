import { corToHex } from '@delfrance/core';
import { dataCivilNoFuso, somarDiasCivis } from '@delfrance/core/datetime';
import { centavosDeReais, formatReais } from '@delfrance/core/money';
import {
  FUSO_FISCAL,
  INTEGRACAO_TIPO_LABELS,
  janelasVendas,
  type DatasVendas,
  type VendasPeriodo,
} from '@delfrance/schemas';

export function salesPresets(now: number) {
  const today = dataCivilNoFuso(now, FUSO_FISCAL);
  const yesterday = somarDiasCivis(today, -1)!;
  const lastMonth = somarDiasCivis(today.slice(0, 7) + '-01', -1)!;
  return {
    Hoje: { inicio: today, fim: today },
    'Até ontem': { inicio: yesterday.slice(0, 7) + '-01', fim: yesterday },
    'Últimos 7 dias': { inicio: somarDiasCivis(today, -7)!, fim: yesterday },
    'Últimos 30 dias': { inicio: somarDiasCivis(today, -30)!, fim: yesterday },
    'Mês anterior': { inicio: lastMonth.slice(0, 7) + '-01', fim: lastMonth },
    'Ano até ontem': { inicio: yesterday.slice(0, 4) + '-01-01', fim: yesterday },
  };
}

export function dateLabel(date: string) {
  return date.split('-').reverse().join('/');
}
export function rangeLabel(range: DatasVendas | null) {
  if (!range) return 'Sem data equivalente';
  return range.inicio === range.fim
    ? dateLabel(range.inicio)
    : dateLabel(range.inicio) + ' a ' + dateLabel(range.fim);
}
export const metrics = {
  liquido: 'Vendas líquidas',
  bruto: 'Vendas brutas',
  devolucoes: 'Devoluções',
  pedidos: 'Pedidos',
} as const;
export type Metric = keyof typeof metrics;
export type SummaryMetric = Metric | 'ticket' | 'taxa';
export type Totals = Record<Metric, number>;
export type Comparison = { current: Totals; previous: Totals };
export type Market = Comparison & { name: string; stores: Map<string, Comparison> };
export type Period = Comparison & {
  date: string;
  hasCurrent: boolean;
  hasPrevious: boolean;
  stores: Map<string, Comparison>;
};

function emptyTotals(): Totals {
  return { bruto: 0, devolucoes: 0, liquido: 0, pedidos: 0 };
}
function empty(): Comparison {
  return { current: emptyTotals(), previous: emptyTotals() };
}
function add(
  pair: Comparison,
  side: keyof Comparison,
  row: Pick<Totals, 'pedidos' | 'bruto' | 'devolucoes'>,
) {
  const t = pair[side];
  t.pedidos += row.pedidos;
  t.bruto += row.bruto;
  t.devolucoes += row.devolucoes;
  t.liquido = t.bruto - t.devolucoes;
}
export function valueOfMetric(t: Totals, key: SummaryMetric) {
  if (key === 'ticket') return t.pedidos ? centavosDeReais(t.bruto / 100 / t.pedidos) : null;
  if (key === 'taxa') return t.bruto > 0 ? t.devolucoes / t.bruto : null;
  return t[key];
}
const percentage = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 });
export function amount(n: number | null, key: SummaryMetric = 'liquido') {
  if (n === null) return '—';
  if (key === 'taxa') return percentage.format(n);
  return key === 'pedidos' ? n.toLocaleString('pt-BR') : formatReais(n / 100);
}
export function growth(current: number | null, previous: number | null) {
  return current === null || previous === null || previous <= 0
    ? null
    : (current - previous) / previous;
}
export function changeLabel(change: number | null) {
  return change === null
    ? 'Sem base de comparação'
    : (change > 0 ? '+' : '') + percentage.format(change);
}
export function channels(report: VendasPeriodo) {
  const labels = new Map<string, { market: string; name: string; color: string | null }>();
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const c of report.contas) {
    if (names.has(c.nome)) duplicates.add(c.nome);
    names.add(c.nome);
  }
  for (const c of report.contas) {
    labels.set(c.id, {
      market: INTEGRACAO_TIPO_LABELS[c.tipo],
      color: corToHex(c.cor),
      name: c.nome + (duplicates.has(c.nome) ? ' · ' + c.id : '') + (c.ativa ? '' : ' — inativo'),
    });
  }
  if (report.linhas.some((r) => r.conta === null))
    labels.set('', {
      market: 'Sem canal identificado',
      name: 'Sem canal identificado',
      color: null,
    });
  return labels;
}

function axisKey(date: string, previous: boolean) {
  // A synthetic 29/02 on the other axis is a label only, never converted to March.
  return previous ? String(Number(date.slice(0, 4)) + 1) + date.slice(4) : date;
}

export function compareSales(
  report: VendasPeriodo,
  dates: DatasVendas,
  market: string | null,
  store: string | null,
) {
  const labels = channels(report);
  const windows = janelasVendas(dates, report.geradoEm)!;
  const total = empty();
  const markets = new Map<string, Market>();
  const days = new Map<string, Period>();
  const months = new Map<string, Period>();
  function bucket(map: Map<string, Period>, date: string) {
    let period = map.get(date);
    if (!period) {
      period = { ...empty(), date, hasCurrent: false, hasPrevious: false, stores: new Map() };
      map.set(date, period);
    }
    return period;
  }
  for (const previous of [false, true]) {
    const range = previous ? windows.anterior : windows.atual;
    if (!range) continue;
    for (let d = range.inicio; d <= range.fim; d = somarDiasCivis(d, 1)!) {
      const date = axisKey(d, previous);
      for (const period of [bucket(days, date), bucket(months, date.slice(0, 7))]) {
        if (previous) period.hasPrevious = true;
        else period.hasCurrent = true;
      }
    }
  }
  for (const row of report.linhas) {
    const id = row.conta ?? '';
    const name = labels.get(id)!.market;
    if ((market && name !== market) || (store !== null && id !== store)) continue;
    const side = row.anterior ? 'previous' : 'current';
    const group = markets.get(name) ?? { ...empty(), name, stores: new Map<string, Comparison>() };
    markets.set(name, group);
    const account = group.stores.get(id) ?? empty();
    group.stores.set(id, account);
    for (const target of [total, group, account]) add(target, side, row);
    const key = axisKey(row.dia, row.anterior);
    for (const b of [days.get(key)!, months.get(key.slice(0, 7))!]) {
      add(b, side, row);
      const segment = b.stores.get(id) ?? empty();
      add(segment, side, row);
      b.stores.set(id, segment);
    }
  }
  const byDate = (a: Period, b: Period) => a.date.localeCompare(b.date);
  return {
    total,
    markets: [...markets.values()],
    days: [...days.values()].sort(byDate),
    months: [...months.values()].sort(byDate),
    labels,
  };
}
export type SalesComparison = ReturnType<typeof compareSales>;
