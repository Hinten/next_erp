import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import type { PipelineSpec } from '@delfrance/data';
import {
  buscarDevolucoes,
  buscarPedidosPorReferencia,
  buscarSaidasPorRastreio,
} from './referenciaDevolucaoBusca';

const { executar, grupo } = vi.hoisted(() => ({ executar: vi.fn(), grupo: vi.fn() }));
vi.mock('@/lib/data/pedidoCollection', () => ({
  pedidoCollection: { resolvePath: () => 'pedidos' },
  orderMLCollection: {},
}));
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: {}, NFEV4_COLLECTION_GROUP: 'nfev4' }));
vi.mock('@/lib/data/incidenteCollection', () => ({ incidenteCollection: {} }));
vi.mock('@delfrance/data', () => ({
  groupQuery: (_db: unknown, name: string) => ({ withConverter: () => name }),
  buildPipeline: (_db: unknown, spec: PipelineSpec) => spec,
  PIPELINE_ID_FIELD: 'rowId',
}));
vi.mock('firebase/firestore/pipelines', () => ({ execute: executar }));
vi.mock('firebase/firestore', () => ({
  where: (field: string, op: string, value: unknown) =>
    op === '==' ? { field, value } : { field, op, value },
  query: (name: string, condition: object) => ({ name, ...condition }),
  getDocsFromServer: grupo,
}));

const db = {} as Firestore;
const pai = (id: string) => ({
  ref: { parent: { parent: { id, parent: { path: 'pedidos' } } } },
  get: () => null,
});
const linha = (rowId: string, ehSaida: boolean, saidasRelacionadas?: string[]) => ({
  data: () => ({ rowId, ehSaida, saidasRelacionadas }),
});
beforeEach(() => {
  vi.resetAllMocks();
  grupo.mockResolvedValue({ docs: [pai('v1'), pai('v1'), pai('v2'), pai('entrada')] });
  executar.mockImplementation(async ({ idIn, filters }: PipelineSpec) => {
    if (idIn) return { results: idIn.map((id) => linha(id, id !== 'entrada')) };
    if (filters?.[0]?.field === 'saidasRelacionadas')
      return {
        results: [
          linha('parcial', false),
          linha('outra', false),
          linha('parcial', false),
          linha('venda', true),
        ],
      };
    return { results: [linha('v1', true)] };
  });
});

it.each([
  ['pedido:VEN-42', 'numero', 'VEN-000042'],
  ['pedido:123-1234567-1234567', 'numero', '123-1234567-1234567'],
  ['pedido:240905abcdefgh', 'numero', '240905ABCDEFGH'],
  ['transporte:40000000001', 'freteInicial.externalId', '40000000001'],
  ['transporte:ab123456789br', 'freteInicial.codRastreio', 'AB123456789BR'],
  ['transporte:\u200bbr123456789012x', 'freteInicial.codRastreio', 'BR123456789012X'],
])('looks up an exact sale for %s', async (term, field, value) => {
  expect(await buscarDevolucoes(db, term)).toEqual({ ids: ['parcial', 'outra'] });
  expect(executar).toHaveBeenCalledWith(
    expect.objectContaining({
      filters: [
        { field: 'ehSaida', op: 'eq', value: true },
        { field, op: 'eq', value },
      ],
    }),
  );
});

it.each([
  ['nfe:0042', 'nfev4', 'numeracao', 42],
  ['nfe:' + '1'.repeat(44), 'nfev4', 'chave', '1'.repeat(44)],
  ['pedido:2000123456789012', 'orderML', 'id', 2000123456789012],
] as const)(
  'returns every linked entry for %s, deduplicating sale and return ids',
  async (term, name, field, value) => {
    expect(await buscarDevolucoes(db, term)).toEqual({ ids: ['parcial', 'outra'] });
    expect(grupo).toHaveBeenCalledWith({ name, field, value });
    if (name === 'orderML')
      expect(executar).toHaveBeenCalledWith(
        expect.objectContaining({
          filters: expect.arrayContaining([{ field: 'numero', op: 'eq', value: String(value) }]),
        }),
      );
    expect(executar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filters: [{ field: 'saidasRelacionadas', op: 'array-contains-any', value: ['v1', 'v2'] }],
      }),
    );
  },
);

it('never falls through to the collection for a missing invoice', async () => {
  grupo.mockResolvedValue({ docs: [] });
  expect(await buscarDevolucoes(db, 'nfe:123')).toEqual({ ids: [] });
  expect(executar).not.toHaveBeenCalled();
});

it('rejects invalid links and propagates lookup failures', async () => {
  await expect(buscarDevolucoes(db, 'nfe:1234567890')).rejects.toThrow(/44 dígitos/);
  expect(grupo).not.toHaveBeenCalled();
  grupo.mockRejectedValue(new Error('offline'));
  await expect(buscarDevolucoes(db, 'nfe:42')).rejects.toThrow('offline');
});

describe('tracking lookups', () => {
  type Linhas = Record<string, ReturnType<typeof linha>[]>;
  /** Rows per filtered field. Direction-filtered lookups answer as `field:ehSaida`. */
  function responder(linhas: Linhas) {
    grupo.mockResolvedValue({ docs: [] });
    executar.mockImplementation(async ({ filters = [] }: PipelineSpec) => {
      const direcao = filters.find((f) => f.field === 'ehSaida');
      const campo = filters.find((f) => f.field !== 'ehSaida')!.field;
      return { results: linhas[direcao ? campo + ':' + String(direcao.value) : campo] ?? [] };
    });
  }
  const incidente = (id: string, operacaoIncidente: string | null) => ({
    ...pai(id),
    get: (campo: string) =>
      campo === 'resolucao.frete.operacaoIncidente' ? operacaoIncidente : undefined,
  });
  const comIncidentes = (campo: string, docs: ReturnType<typeof incidente>[]) =>
    grupo.mockImplementation(async (consulta: { name: string; field: string }) => ({
      docs: consulta.name === 'incidentes' && consulta.field === campo ? docs : [],
    }));

  it('finds sales by summary code, shipment id or package code, once each', async () => {
    responder({
      'freteInicial.codRastreio:true': [linha('v1', true)],
      'freteInicial.externalId:true': [linha('v2', true)],
      // The package lookup carries no direction, so a return comes back too.
      'freteInicial.rastreiosPacotes': [linha('v1', true), linha('v3', true), linha('e1', false)],
    });
    const { ids } = await buscarSaidasPorRastreio(db, ' ab123456789br ');
    expect([...ids].sort()).toEqual(['v1', 'v2', 'v3']);
    expect(executar).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [
          { field: 'freteInicial.rastreiosPacotes', op: 'array-contains', value: 'AB123456789BR' },
        ],
      }),
    );
    expect(grupo).not.toHaveBeenCalled();
  });

  it('answers a missed or blank code with no ids', async () => {
    responder({});
    expect(await buscarSaidasPorRastreio(db, 'XYZ')).toEqual({ ids: [] });
    executar.mockClear();
    expect(await buscarSaidasPorRastreio(db, '\u200b')).toEqual({ ids: [] });
    expect(executar).not.toHaveBeenCalled();
  });

  it('joins the returns of a matching sale with returns carrying the code', async () => {
    responder({
      'freteInicial.codRastreio:true': [linha('v1', true)],
      'freteInicial.codRastreio:false': [linha('propria', false), linha('ambas', false)],
      saidasRelacionadas: [linha('ligada', false), linha('ambas', false)],
    });
    const { ids } = await buscarDevolucoes(db, 'transporte:XYZ');
    expect([...ids].sort()).toEqual(['ambas', 'ligada', 'propria']);
  });

  it.each(['codigosDevolucao', 'resolucao.frete.codigoDevolucao', 'resolucao.frete.codRastreio'])(
    'finds the return of a sale whose incidente has the code in %s',
    async (campo) => {
      responder({ saidasRelacionadas: [linha('devolucao', false)] });
      comIncidentes(campo, [incidente('v9', 'devolucao')]);
      expect(await buscarDevolucoes(db, 'transporte:RET1')).toEqual({ ids: ['devolucao'] });
      expect(executar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          filters: [{ field: 'saidasRelacionadas', op: 'array-contains-any', value: ['v9'] }],
        }),
      );
    },
  );

  it('ignores the code of a new shipment to the customer', async () => {
    responder({ saidasRelacionadas: [linha('devolucao', false)] });
    comIncidentes('resolucao.frete.codRastreio', [incidente('v9', 'reenvio')]);
    expect(await buscarDevolucoes(db, 'transporte:ENV1')).toEqual({ ids: [] });
  });

  it('propagates a failed lookup instead of answering "none"', async () => {
    responder({});
    executar.mockRejectedValue(new Error('offline'));
    await expect(buscarSaidasPorRastreio(db, 'XYZ')).rejects.toThrow('offline');
  });
});

describe('toolbar search', () => {
  beforeEach(() => {
    grupo.mockResolvedValue({ docs: [] });
  });

  it('labels both exact matches in Saídas and keeps the entry out', async () => {
    executar.mockImplementation(async ({ filters }: PipelineSpec) => {
      const campo = filters?.find(({ field }) => field !== 'ehSaida')?.field;
      const results =
        campo === 'numero'
          ? [linha('pedido', true), linha('entrada', false)]
          : campo === 'freteInicial.externalId'
            ? [linha('envio', true)]
            : [];
      return { results };
    });
    const resultado = await buscarPedidosPorReferencia(db, true, '51234');
    expect(resultado.ids).toEqual(['pedido', 'envio']);
    expect(resultado.labelsById).toEqual(
      new Map([
        ['pedido', ['Número do pedido']],
        ['envio', ['ID do envio']],
      ]),
    );
    // No incidente answered, so nothing is labelled as a return.
    expect(grupo.mock.calls.map(([consulta]) => consulta.name)).toEqual(
      Array(3).fill('incidentes'),
    );
    for (const [consulta] of executar.mock.calls as [PipelineSpec][]) {
      expect(consulta.limit).toBeUndefined();
      expect(consulta.filters?.some(({ op }) => op === 'gte' || op === 'lte')).toBe(false);
    }
  });

  describe('by a return code in Saídas', () => {
    const CODIGO = '40000000001';
    /** The sale and an entrada both hold the incidente, saved with `operacao`. */
    const responder = (campo: string, operacao: string | null, vendaPorEnvio = false) => {
      grupo.mockImplementation(async ({ field }: { field: string }) => ({
        docs:
          field === campo ? ['v1', 'e1'].map((id) => ({ ...pai(id), get: () => operacao })) : [],
      }));
      executar.mockImplementation(async ({ idIn, filters }: PipelineSpec) => ({
        results: idIn
          ? idIn.map((id) => linha(id, id !== 'e1'))
          : vendaPorEnvio && filters?.some(({ field }) => field === 'freteInicial.externalId')
            ? [linha('v2', true)]
            : [],
      }));
    };

    it('finds the sale by the marketplace label, and leaves the entrada out', async () => {
      responder('codigosDevolucao', null);
      const { ids } = await buscarPedidosPorReferencia(db, true, ` ${CODIGO}\u200b`);
      expect(ids).toEqual(['v1']);
      expect(grupo).toHaveBeenCalledWith({
        name: 'incidentes',
        field: 'codigosDevolucao',
        op: 'array-contains',
        value: CODIGO,
      });
    });

    it('labels it apart from a sale whose own shipment has that number', async () => {
      responder('codigosDevolucao', null, true);
      const { labelsById } = await buscarPedidosPorReferencia(db, true, CODIGO);
      expect(labelsById).toEqual(
        new Map([
          ['v2', ['ID do envio']],
          ['v1', ['Código da devolução']],
        ]),
      );
    });

    it('a new shipment to the customer is not a return, but its claim’s label still is', async () => {
      responder('resolucao.frete.codRastreio', 'reenvio');
      expect((await buscarPedidosPorReferencia(db, true, CODIGO)).ids).toEqual([]);
      responder('codigosDevolucao', 'reenvio');
      expect((await buscarPedidosPorReferencia(db, true, CODIGO)).ids).toEqual(['v1']);
    });
  });

  it('joins both prefix sources and marks a capped result as partial', async () => {
    executar.mockImplementation(async ({ filters = [], limit, select }: PipelineSpec) => {
      const direcao = filters.find(({ field }) => field === 'ehSaida')?.value;
      const prefixo = filters.find(({ op }) => op === 'gte');
      if (prefixo && direcao === true) {
        expect(prefixo.value).toBe('VEN-0004');
        return { results: Array.from({ length: limit! }, (_, i) => linha('v' + i, true)) };
      }
      if (prefixo && direcao === false) return { results: [linha('ambas', false)] };
      const relacao = filters.find(({ field }) => field === 'saidasRelacionadas');
      if (Array.isArray(relacao?.value)) {
        expect(relacao.value.length).toBeLessThanOrEqual(30);
        expect(select).toContain('saidasRelacionadas');
        expect(relacao.value).not.toContain('v60');
        return relacao.value.includes('v0')
          ? {
              results: [
                linha('ambas', false, ['v0']),
                linha('ligada', false, ['v0']),
                linha('v0', true, ['v0']),
              ],
            }
          : { results: [] };
      }
      return { results: [] };
    });
    const resultado = await buscarDevolucoes(db, 'busca:ven-0004');
    expect(resultado).toMatchObject({ ids: ['ambas', 'ligada'], truncated: true });
    expect(resultado).toHaveProperty(
      'labelsById',
      new Map([
        ['ambas', ['Número da entrada', 'Pedido de origem']],
        ['ligada', ['Pedido de origem']],
      ]),
    );
  });
});
