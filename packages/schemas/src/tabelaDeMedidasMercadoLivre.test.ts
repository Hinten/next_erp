import { describe, expect, it } from 'vitest';

import { mlChartId as mlChartIdDoPreflight } from './mercadoLivreEdicao/preflight';
import {
  mlChartId,
  mlSizeChartSchema,
  mlSizeChartSyncRequestSchema,
  mlSizeChartWriteSchema,
  mlSizeChartsForConta,
} from './tabelaDeMedidasMercadoLivre';

/** Values that are not an ML chart id — it is digits, 1 to 24 of them. */
const RECUSADOS: ReadonlyArray<[string, unknown]> = [
  ['pontos e fragmento', '../users/me#'],
  ['query', '1594439?x='],
  ['barra', '1594439/rows'],
  ['pontos codificados', '%2e%2e'],
  ['barra invertida', '..\\x'],
  ['id de linha', '1594439:1'],
  ['letras', 'MLB1594439'],
  ['vazio', ''],
  ['espaço', '1594439 '],
  ['quebra de linha', '1594439\n'],
  ['longo demais', '1'.repeat(25)],
  ['número', 1594439],
];

/** The near-miss half: ids of the shape ML issues, at both ends of the length. */
const ACEITOS = ['1', '1594439', '700024641', '1'.repeat(24)];

const GUIA = { nome: 'Camisetas ML', domain_id: 'MLB-T_SHIRTS' };
const PEDIDO = {
  operationId: '5f0c1b9e-7a44-4a0b-9c1d-2e3f4a5b6c7d',
  chartIndex: 0,
  chart: GUIA,
};

describe('mlChartId', () => {
  it.each(RECUSADOS)('refuses %s', (_rotulo, valor) => {
    expect(mlChartId.safeParse(valor).success).toBe(false);
  });

  it.each(ACEITOS)('accepts %s', (valor) => {
    expect(mlChartId.parse(valor)).toBe(valor);
  });

  it('is ONE schema — the preflight re-export is this very object', () => {
    expect(mlChartIdDoPreflight).toBe(mlChartId);
  });
});

describe('mlSizeChartWriteSchema.id', () => {
  it.each(RECUSADOS)('refuses %s', (_rotulo, id) => {
    expect(mlSizeChartWriteSchema.safeParse({ ...GUIA, id }).success).toBe(false);
  });

  it.each(ACEITOS)('accepts %s', (id) => {
    expect(mlSizeChartWriteSchema.parse({ ...GUIA, id }).id).toBe(id);
  });

  it('still accepts a draft — a guia not yet created on ML has no id', () => {
    expect(mlSizeChartWriteSchema.parse({ ...GUIA, id: null }).id).toBeNull();
    expect(mlSizeChartWriteSchema.parse(GUIA).id).toBeUndefined();
  });
});

describe('mlSizeChartSyncRequestSchema', () => {
  it.each(RECUSADOS)('refuses a recoveryChartId with %s', (_rotulo, recoveryChartId) => {
    expect(mlSizeChartSyncRequestSchema.safeParse({ ...PEDIDO, recoveryChartId }).success).toBe(
      false,
    );
  });

  it.each(RECUSADOS)('refuses a chart.id with %s', (_rotulo, id) => {
    expect(
      mlSizeChartSyncRequestSchema.safeParse({ ...PEDIDO, chart: { ...GUIA, id } }).success,
    ).toBe(false);
  });

  it.each(ACEITOS)('accepts %s as recoveryChartId and as chart.id', (id) => {
    const parsed = mlSizeChartSyncRequestSchema.parse({
      ...PEDIDO,
      recoveryChartId: id,
      chart: { ...GUIA, id },
    });
    expect(parsed.recoveryChartId).toBe(id);
    expect(parsed.chart.id).toBe(id);
  });

  it('still accepts a request with neither', () => {
    const parsed = mlSizeChartSyncRequestSchema.parse({ ...PEDIDO, recoveryChartId: null });
    expect(parsed.recoveryChartId).toBeNull();
    expect(mlSizeChartSyncRequestSchema.parse(PEDIDO).recoveryChartId).toBeUndefined();
  });
});

describe('the READ slice stays tolerant — a stored legacy row must keep parsing', () => {
  // Only the write side is held to `mlChartId`. A stored row with any other id
  // still reads; it simply cannot be sent.
  it.each(['1594439:1', 'MLB1594439', '', 'guia antiga/1'])('reads a stored id %j', (id) => {
    expect(mlSizeChartSchema.parse({ id, nome: 'Legada' }).id).toBe(id);
    expect(mlSizeChartsForConta({ conta: { tabelas: [{ id, nome: 'Legada' }] } }, 'conta')).toEqual(
      [{ id, nome: 'Legada' }],
    );
  });
});
