import { getDocs, type Firestore } from 'firebase/firestore';
import { expect, it, vi } from 'vitest';
import { identificarBusca } from './buscaCliente';
import { buscarIds } from './buscarIds';

vi.mock('@delfrance/data', () => ({ groupQuery: () => 'incidentes' }));
vi.mock('@/lib/data/incidenteCollection', () => ({ incidenteCollection: {} }));
vi.mock('firebase/firestore', () => ({
  or: (...filters: unknown[]) => ({ or: filters }),
  documentId: () => 'id',
  where: (field: string, op: string, value: unknown) => ({ field, op, value }),
  query: (_ref: unknown, filter: unknown) => filter,
  limit: vi.fn(),
  getDocs: vi.fn(),
}));
vi.mock('@/lib/data/pedidoCollection', () => ({
  pedidoCollection: { ref: () => ({ withConverter: () => ({ path: 'pedidos' }) }) },
}));
vi.mock('@/lib/data/clienteCollection', () => ({ clienteCollection: { ref: () => ({}) } }));
vi.mock('./buscaPorEndereco', () => ({ ENDERECO_SEARCH_LIMIT: 30 }));
const db = {} as Firestore;
function result(...docs: unknown[]) {
  vi.mocked(getDocs).mockResolvedValueOnce({ docs } as Awaited<ReturnType<typeof getDocs>>);
}
function pedido(id: string, ref: string | null) {
  return { id, get: (key: string) => (key === 'clientePedidoOuterRef' ? ref : null) };
}
function incidente(id: string) {
  return { ref: { parent: { parent: { id, parent: { path: 'pedidos' } } } } };
}
it('combines shipping, return tracking and reverse codes and fetches each missing order once', async () => {
  result(pedido('p1', 'documents/clientes/A'), pedido('p2', null));
  result(incidente('p1'), incidente('p3'));
  result(incidente('p3'), incidente('p4'));
  result(pedido('p3', 'clientes/B'), pedido('p4', 'clientes/A'));
  const value = 'RET-123';
  expect(await buscarIds(db, { tipo: 'Rastreio', value })).toEqual(['A', 'B']);
  expect(getDocs).toHaveBeenCalledWith({
    or: [
      { field: 'freteInicial.codRastreio', op: '==', value },
      { field: 'freteInicial.rastreiosPacotes', op: 'array-contains', value },
    ],
  });
  for (const field of ['resolucao.frete.codRastreio', 'resolucao.frete.codigoDevolucao']) {
    expect(getDocs).toHaveBeenCalledWith({ field, op: '==', value });
  }
  expect(getDocs).toHaveBeenCalledWith({ field: 'id', op: 'in', value: ['p3', 'p4'] });
});
it('ignores unrelated references', async () => {
  result(pedido('p1', 'documents/produtos/B'));
  expect(await buscarIds(db, { tipo: 'Pedido', value: 'VEN-000042' })).toEqual([]);
});
it('finds canonical and punctuated documents in one lookup', async () => {
  result({ id: 'C' });
  const value = '01234567890';
  expect(await buscarIds(db, { tipo: 'CPF', value })).toEqual(['C']);
  expect(getDocs).toHaveBeenCalledWith({
    field: 'cpf_cnpj',
    op: 'in',
    value: [value, '012.345.678-90'],
  });
});

it('looks up ambiguous Shopee numbers by both exact keys and returns distinct customers', async () => {
  const value = '260910KJBHUJ12';
  const busca = identificarBusca(value.toLowerCase(), 'Inteligente', true);
  result({ id: 'A' });
  result(pedido('p1', 'clientes/A'), pedido('p2', 'clientes/B'));
  expect(await buscarIds(db, busca)).toEqual(['A', 'B']);
  expect(getDocs).toHaveBeenCalledWith({
    field: 'cpf_cnpj',
    op: 'in',
    value: [value, '26.091.0KJ/BHUJ-12'],
  });
  expect(getDocs).toHaveBeenCalledWith({ field: 'numero', op: '==', value });
});
