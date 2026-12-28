import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO, pedidoSchema } from '../pedido/collection/pedido';
import { ESTADO_FRETE } from './frete';
import { INTEGRACAO_TIPO } from '../integracao';
import {
  canalInicioElegivel,
  DESPACHO_METRICAS,
  inicioCheckoutJanela,
  despachoPorMetrica,
  proximoDespacho,
  rotuloDespacho,
  inicioDespachoJanela,
  inicioDespachoFonte,
  inicioDespachoCondicao,
  inicioDespachoPredicado,
  inicioDespachoHref,
  inicioVendasPredicado,
  vendedorPedidoPredicado,
  vendedoresPedidoSchema,
  parseInicioDespacho,
  vendasInicioResultado,
  mapQueryPredicate,
  type QueryPredicate,
  type DespachoMetrica,
} from './inicio';

it('matches the two seller paths without changing the stored value or including other users', () => {
  const field = pedidoSchema.shape.vendedorPedidoOuterRef;
  const predicate = vendedorPedidoPredicado('abc');
  for (const path of ['usuarios/abc', 'documents/usuarios/abc']) {
    expect(field.parse(path)).toBe(path);
    expect(matches(predicate, { vendedorPedidoOuterRef: path })).toBe(true);
  }
  for (const path of [null, 'usuarios/abcd', 'documents/usuarios/ABC', 'clientes/abc']) {
    expect(matches(predicate, { vendedorPedidoOuterRef: path })).toBe(false);
  }
  expect(field.safeParse('clientes/abc').success).toBe(false);
  expect(field.safeParse('usuarios/abc/more').success).toBe(false);
  expect(
    vendedoresPedidoSchema.safeParse([{ uid: 'abc', nome: 'Ana', email: 'private' }]).success,
  ).toBe(false);
});

it('asks for one indexed branch per seller path, and the /pedidos index that serves it exists', () => {
  expect(vendedorPedidoPredicado('abc')).toMatchObject({ op: 'in', fanOut: true });
  const { indexes } = JSON.parse(
    readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
  ) as { indexes: { collectionGroup: string; fields: { fieldPath: string; order?: string }[] }[] };
  const pedidos = indexes
    .filter((index) => index.collectionGroup === 'pedidos')
    .map((index) => index.fields.map((f) => `${f.fieldPath} ${f.order}`).join(', '));
  expect(pedidos).toContain(
    'vendedorPedidoOuterRef ASCENDING, ehSaida ASCENDING, timestamp DESCENDING',
  );
});

function matches(predicate: QueryPredicate, row: Record<string, unknown>): boolean {
  return mapQueryPredicate<boolean>(predicate, {
    and: (children) => children.every(Boolean),
    or: (children) => children.some(Boolean),
    leaf: ({ field, op, value }) => {
      const actual = field
        .split('.')
        .reduce<unknown>(
          (current, key) =>
            current && typeof current === 'object'
              ? (current as Record<string, unknown>)[key]
              : undefined,
          row,
        );
      if (op === 'in') return value.includes(actual as string);
      if (op === 'eq') return actual === value;
      if (typeof actual !== 'number' || typeof value !== 'number') return false;
      return op === 'lt'
        ? actual < value
        : op === 'lte'
          ? actual <= value
          : op === 'gt'
            ? actual > value
            : actual >= value;
    },
  });
}
describe('dashboard local calendar', () => {
  it.each([25, 26, 27, 28])('uses the correct Friday–Monday window on September %s', (day) => {
    const window = inicioDespachoJanela(new Date(2026, 8, day, 14));
    const first = day === 25 ? 25 : 26;
    const next = day === 25 ? 26 : 29;
    expect(window).toEqual({
      inicioUs: new Date(2026, 8, first).getTime() * 1000,
      fimUs: (new Date(2026, 8, next).getTime() - 1) * 1000,
    });
  });
  it.each([
    [8, 24, 25, 26],
    [8, 25, 26, 29],
    [8, 26, 27, 28],
    [8, 27, 28, 29],
    [8, 28, 29, 30],
    [8, 30, 31, 32],
    [11, 31, 32, 33],
  ] as const)('previews local deadlines from month %i day %i', (month, day, first, next) => {
    const amanha = proximoDespacho(new Date(2026, month, day, 14));
    expect(amanha).toEqual({
      inicioUs: new Date(2026, month, first).getTime() * 1000,
      fimUs: new Date(2026, month, next).getTime() * 1000 - 1,
    });
    expect(rotuloDespacho({ ...amanha, canalId: 'a', metrica: 'paraAmanha' })).toBe(
      day === 25 ? 'Para segunda' : 'Para amanhã',
    );
  });
  it('keeps the Monday week crossing a month boundary', () => {
    const now = new Date(2026, 9, 1, 13);
    expect(inicioCheckoutJanela(now)).toEqual({
      diaMs: new Date(2026, 9, 1).getTime(),
      mesMs: new Date(2026, 9, 1).getTime(),
      semanaMs: new Date(2026, 8, 28).getTime(),
      inicioMs: new Date(2026, 8, 28).getTime(),
      fimMs: now.getTime(),
    });
  });
});
describe('dispatch counters and destination sets', () => {
  const window = { canalId: 'a', inicioUs: 1000, fimUs: 2000 };
  const row = (
    id: string,
    deadline: number,
    state: string,
    printed = false,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    ehSaida: true,
    estado: ESTADO_PEDIDO.pago,
    integracaoPedidoOuterRef: 'documents/integracao/a',
    foiImpresso: printed,
    freteInicial: { estado: state, prazoDespacho: deadline },
    ...overrides,
  });
  const rows = [
    row('overdue', 999, ESTADO_FRETE.emSeparacao),
    row('start', 1000, ESTADO_FRETE.iniciado),
    row('packed', 1500, ESTADO_FRETE.empacotado),
    row('label', 1500, ESTADO_FRETE.aguardandoPostagem, true),
    row('checkout', 1500, ESTADO_FRETE.checkFinalizado),
    row('pickup', 1500, ESTADO_FRETE.aguardandoRetirada),
    row('end', 2000, ESTADO_FRETE.iniciado, true),
    row('future', 2001, ESTADO_FRETE.iniciado),
    row('future-printed', 2001, ESTADO_FRETE.iniciado, true),
    row('future-ready', 9000, ESTADO_FRETE.checkFinalizado),
    row('future-packed', 9000, ESTADO_FRETE.empacotado),
    row('old-ready', 999, ESTADO_FRETE.checkFinalizado),
    row('posted', 1500, ESTADO_FRETE.postado),
    row('in-transit', 1500, ESTADO_FRETE.aCaminho),
    row('incoming', 1500, ESTADO_FRETE.iniciado, false, { ehSaida: false }),
    row('unpaid', 1500, ESTADO_FRETE.iniciado, false, { estado: ESTADO_PEDIDO.iniciado }),
    row('other-channel', 1500, ESTADO_FRETE.iniciado, false, {
      integracaoPedidoOuterRef: 'documents/integracao/b',
    }),
  ];
  it('includes pending orders at both preview boundaries even inside the current weekend', () => {
    const date = new Date(2026, 8, 26);
    const current = { canalId: 'a', ...inicioDespachoJanela(date), amanha: proximoDespacho(date) };
    const { inicioUs, fimUs } = current.amanha;
    const predicate = inicioDespachoPredicado(despachoPorMetrica(current, 'paraAmanha'));
    for (const deadline of [inicioUs - 1, inicioUs, fimUs, fimUs + 1]) {
      const order = row('order', deadline, ESTADO_FRETE.iniciado);
      expect(matches(inicioDespachoFonte(current), order)).toBe(true);
      expect(matches(predicate, order)).toBe(deadline === inicioUs || deadline === fimUs);
    }
    expect(matches(predicate, row('ready', inicioUs, ESTADO_FRETE.checkFinalizado))).toBe(false);
  });
  const expected: Record<DespachoMetrica, string[]> = {
    faltam: ['overdue', 'start', 'packed', 'label', 'end'],
    atrasados: ['overdue'],
    despachados: ['checkout', 'pickup', 'future-ready'],
    faltaImprimir: ['overdue', 'start', 'packed'],
    paraAmanha: ['future', 'future-printed'],
    proximosDias: ['future', 'future-printed', 'future-packed'],
    proximosDiasSemImpressao: ['future', 'future-packed'],
    total: ['overdue', 'start', 'packed', 'label', 'checkout', 'pickup', 'end', 'future-ready'],
  };
  it.each(Object.keys(DESPACHO_METRICAS) as DespachoMetrica[])(
    '%s links match their counter, including exact bounds and future prepared orders',
    (metrica) => {
      const value = despachoPorMetrica(
        { ...window, amanha: { inicioUs: 2001, fimUs: 8999 } },
        metrica,
      );
      const decoded = parseInicioDespacho(
        new URL(inicioDespachoHref(value), 'https://example.com').searchParams
          .get('inicioDespacho')!
          .slice(3),
      );
      expect(decoded).toEqual(value);
      expect(
        rows
          .filter(
            (r) =>
              matches(inicioDespachoFonte(window), r) && matches(inicioDespachoCondicao(value), r),
          )
          .map((r) => r.id),
      ).toEqual(expected[metrica]);
      expect(
        rows.filter((r) => matches(inicioDespachoPredicado(decoded!), r)).map((r) => r.id),
      ).toEqual(expected[metrica]);
      expect(
        matches(
          inicioDespachoPredicado(value),
          row('bare', 1500, ESTADO_FRETE.iniciado, false, {
            integracaoPedidoOuterRef: 'integracao/a',
          }),
        ),
      ).toBe(metrica === 'faltam' || metrica === 'faltaImprimir' || metrica === 'total');
    },
  );
  it.each([
    '{}',
    'null',
    '{',
    JSON.stringify({ ...window, metrica: 'unknown' }),
    JSON.stringify({ ...window, metrica: 'faltam', canalId: '../b' }),
    JSON.stringify({ ...window, metrica: 'faltam', inicioUs: 3000 }),
    JSON.stringify({ ...window, metrica: 'faltam', extra: true }),
  ])('rejects malformed presets %s', (value) => expect(parseInicioDespacho(value)).toBeNull());
});
describe('sales and channels', () => {
  it('isolates the seller and outgoing paid/finalized orders within the window', () => {
    const predicate = inicioVendasPredicado('seller', 1000, 2000);
    const base = {
      vendedorPedidoOuterRef: 'documents/usuarios/seller',
      ehSaida: true,
      estado: ESTADO_PEDIDO.pago,
      timestamp: 1000,
    };
    expect(matches(predicate, base)).toBe(true);
    expect(
      matches(predicate, {
        ...base,
        vendedorPedidoOuterRef: 'usuarios/seller',
        estado: ESTADO_PEDIDO.finalizado,
        timestamp: 2000,
      }),
    ).toBe(true);
    for (const patch of [
      { vendedorPedidoOuterRef: 'usuarios/other' },
      { ehSaida: false },
      { estado: ESTADO_PEDIDO.iniciado },
      { timestamp: 999 },
      { timestamp: 2001 },
    ])
      expect(matches(predicate, { ...base, ...patch })).toBe(false);
  });
  it('returns zero for no sales and rounds average using the money helper', () => {
    expect(vendasInicioResultado(0, 0, 1, 2).ticketMedio).toBe(0);
    expect(vendasInicioResultado(100, 3, 1, 2).ticketMedio).toBe(33.33);
  });
  it('includes eligible active tipos and excludes inactive or non-dispatch channels', () => {
    const eligible = [
      'mercadoLivre',
      'lojaIntegrada',
      'magalu',
      'shopee',
      'amazon',
      'tiktok',
      'balcao',
    ];
    for (const [name, tipo] of Object.entries(INTEGRACAO_TIPO)) {
      expect(canalInicioElegivel({ tipo, ativo: true })).toBe(eligible.includes(name));
      expect(canalInicioElegivel({ tipo, ativo: false })).toBe(false);
    }
  });
});
