import { beforeEach, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import type { PipelineSpec } from '@delfrance/data';
import { buscarDevolucoes } from './referenciaDevolucaoBusca';

const { executar, grupo } = vi.hoisted(() => ({ executar: vi.fn(), grupo: vi.fn() }));
vi.mock('@/lib/data/pedidoCollection', () => ({
  pedidoCollection: { resolvePath: () => 'pedidos' },
  orderMLCollection: {},
}));
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: {}, NFEV4_COLLECTION_GROUP: 'nfev4' }));
vi.mock('@delfrance/data', () => ({
  groupQuery: (_db: unknown, name: string) => ({ withConverter: () => name }),
  buildPipeline: (_db: unknown, spec: PipelineSpec) => spec,
  PIPELINE_ID_FIELD: 'rowId',
}));
vi.mock('firebase/firestore/pipelines', () => ({ execute: executar }));
vi.mock('firebase/firestore', () => ({
  where: (field: string, _op: string, value: unknown) => ({ field, value }),
  query: (name: string, condition: object) => ({ name, ...condition }),
  getDocsFromServer: grupo,
}));

const db = {} as Firestore;
const pai = (id: string) => ({ ref: { parent: { parent: { id, parent: { path: 'pedidos' } } } } });
const linha = (rowId: string, ehSaida: boolean) => ({ data: () => ({ rowId, ehSaida }) });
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
