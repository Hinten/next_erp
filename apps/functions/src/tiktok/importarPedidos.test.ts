import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO, MODALIDADE_FRETE, STATUS_PAGAMENTO } from '@delfrance/schemas';
import { OccEngine } from '@delfrance/data/testing';
import { CsvTikTokInvalido, agruparCsvTikTok, lerPedidoTikTok, prazoDespachoTikTok } from './csv';
import { importarCsvTikTok } from './importarPedidos';

vi.mock('@delfrance/data/admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/admin')>()),
  resolveCodigoMunicipio: vi.fn(async () => '3550308'),
}));
vi.mock('@delfrance/data/admin/clientes', () => ({
  findOrCreateCliente: vi.fn(async () => ({ clienteId: 'cliente' })),
}));
vi.mock('@delfrance/data/admin/enderecos', () => ({
  ensureEndereco: vi.fn(async () => 'endereco'),
}));
vi.mock('@delfrance/data/admin/produtos', () => ({
  resolverProdutoPorSkuExato: vi.fn(async (_db: unknown, sku: string) =>
    sku === 'SKU-EXEMPLO'
      ? { produtoId: 'produto', via: 'sku-any' }
      : { produtoId: null, via: 'unresolved' },
  ),
}));

const ORDER = '600000000000000001';
const NOW = Date.parse('2026-12-08T02:15:00Z'); // December 7 in São Paulo.
const BASE = {
  'Order ID': ORDER,
  'Package ID': '6000000000000000001',
  'Order Status': 'A ser enviado',
  'Order Substatus': 'Aguardando envio',
  'SKU ID': '6000000000000000002',
  'Seller SKU': 'SKU-EXEMPLO',
  'Product Name': 'Produto, edição "exemplo"\nCor de exemplo',
  Quantity: '1',
  'SKU Subtotal Before Discount': 'BRL 69,99',
  'SKU Subtotal After Discount': 'BRL 61,33',
  'Shipping Fee After Discount': 'BRL 0,00',
  'Order Amount': 'BRL 67,26',
  'Payment Method': 'Parcelamento de cartão de crédito',
  'Created Time': '12/04/2026 5:06:32 PM\t',
  'Paid Time': '12/04/2026 5:08:00 PM\t',
  'CPF Number': '52998224725\t',
  'CPF Name': 'Cliente Exemplo',
  Recipient: 'Cliente Exemplo',
  'Phone #': '(+55)119******00',
  'Street Name': 'Rua Exemplo',
  'Street Number': '10',
  Neighborhood: 'Bairro Exemplo',
  'House Name or Number': '',
  City: 'São Paulo',
  State: 'SP',
  Country: 'Brasil',
  Zipcode: '01001000\t',
};

function csv(...rows: Partial<typeof BASE>[]): string {
  const encode = (s: string) => '"' + s.replaceAll('"', '""') + '"';
  const lines = rows.map((row) =>
    Object.values({ ...BASE, ...row })
      .map(encode)
      .join(','),
  );
  return '\uFEFF' + [Object.keys(BASE).join(','), ...lines].join('\r\n');
}

function firestore() {
  const docs = new Map<string, Record<string, unknown>>([
    [
      'integracao/conta',
      {
        tipo: INTEGRACAO_TIPO.tiktok,
        ativo: true,
        filialIntegracaoPedidoOuterRef: 'documents/filiais/filial',
        operacaoOuterRef: 'documents/operacao/venda',
        depositoOuterRef: 'documents/depositos/deposito',
      },
    ],
    ['filiais/filial', {}],
    ['operacao/venda', { indIntermed: '0' }],
    ['depositos/deposito', {}],
  ]);
  const updateTime = { isEqual: (other: unknown) => other === updateTime };
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path), updateTime }),
  });
  const engine = new OccEngine({
    applyWrite(kind, path, data) {
      if (kind !== 'create' || docs.has(path)) throw new Error('Unexpected write to ' + path);
      docs.set(path, data);
    },
  });
  const fake = {
    collection: (path: string) => ({ doc: (id: string) => ref(path + '/' + id) }),
    getAll: (...refs: ReturnType<typeof ref>[]) => Promise.all(refs.map((r) => r.get())),
    runTransaction: engine.runTransaction.bind(engine),
  };
  return { db: fake as unknown as Firestore, docs, engine };
}

describe('TikTok Shop CSV', () => {
  it('preserves long IDs and groups the sample shape into 35 orders from 36 items', () => {
    const pedidos = agruparCsvTikTok(
      csv(
        ...Array.from({ length: 35 }, (_, i) => ({
          'Order ID': String(BigInt(ORDER) + BigInt(i)) + '\t',
        })),
        { 'Seller SKU': 'VARIACAO-2', 'Order Amount': 'BRL 67,26' },
      ),
    );
    expect(pedidos.size).toBe(35);
    expect(pedidos.get(ORDER)).toHaveLength(2);
    expect(pedidos.get(ORDER)?.[0]?.['Product Name']).toBe(BASE['Product Name']);
    expect([...pedidos.values()].flat()).toHaveLength(36);
  });

  it('counts shipping once per order and excludes only the positive installment residual', () => {
    const rows = agruparCsvTikTok(
      csv(
        { 'Shipping Fee After Discount': 'BRL 0,71', 'Order Amount': 'BRL 100,00' },
        {
          'SKU Subtotal Before Discount': 'BRL 39,80',
          'SKU Subtotal After Discount': 'BRL 30,00',
          'Shipping Fee After Discount': 'BRL 0,71',
          'Order Amount': 'BRL 100,00',
        },
      ),
    ).get(ORDER)!;
    expect(lerPedidoTikTok(rows)).toMatchObject({
      valorCentavos: 9133,
      freteExcluidoCentavos: 71,
      diferencaExcluidaCentavos: 796,
    });
    const pix = agruparCsvTikTok(csv({ 'Payment Method': 'Pix' })).get(ORDER)!;
    expect(() => lerPedidoTikTok(pix)).toThrow('diverge');
  });

  it('rejects broken files and computes the deadline on the import date in São Paulo', () => {
    expect(() => agruparCsvTikTok(csv({}) + '"')).toThrow(CsvTikTokInvalido);
    expect(() => agruparCsvTikTok('Order ID\n' + ORDER)).toThrow('Colunas ausentes');
    expect(() => agruparCsvTikTok(csv({ 'Order ID': '6.00E+17' }))).toThrow('Order ID inválido');
    expect(prazoDespachoTikTok(NOW)).toBe(Date.parse('2026-12-07T19:00:00Z') * 1000);
  });

  it('saves one paid FOB order and one matching payment on concurrent uploads', async () => {
    const { db, docs, engine } = firestore();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let staged = 0;
    engine.beforeCommit = async ({ writes }) => {
      if (writes.length === 0) return;
      expect(writes).toHaveLength(2);
      staged += 1;
      if (staged === 2) release();
      await barrier;
    };

    const [um, dois] = await Promise.all([
      importarCsvTikTok(db, 'conta', csv({}), NOW),
      importarCsvTikTok(db, 'conta', csv({}), NOW),
    ]);
    expect([um.pedidos[0]?.status, dois.pedidos[0]?.status].sort()).toEqual([
      'existente',
      'importado',
    ]);
    expect([um.pedidos[0], dois.pedidos[0]]).toContainEqual(
      expect.objectContaining({
        status: 'importado',
        freteExcluidoCentavos: 0,
        diferencaExcluidaCentavos: 593,
      }),
    );
    expect(engine.txLog.some((entry) => entry.phase === 'abort')).toBe(true);
    const pedidoId = 'tiktok-' + ORDER;
    const order = docs.get('pedidos/' + pedidoId);
    expect(order).toMatchObject({
      numero: ORDER,
      valorCobrado: 61.33,
      freteInicial: {
        modalidade: MODALIDADE_FRETE.fob,
        valorCobrado: 0,
        prazoDespacho: prazoDespachoTikTok(NOW),
      },
    });
    expect(docs.get('pedidos/' + pedidoId + '/pagamentos/' + pedidoId)).toMatchObject({
      valor: 61.33,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(await importarCsvTikTok(db, 'conta', csv({}), NOW + 86_400_000)).toMatchObject({
      pedidos: [{ status: 'existente' }],
    });
    expect(docs.get('pedidos/' + pedidoId)).toBe(order);
  });

  it('rejects the whole order if any SKU is missing and still imports a valid sibling with FOB charges', async () => {
    const { docs, db } = firestore();
    const otherId = '600000000000000002';
    const outcome = await importarCsvTikTok(
      db,
      'conta',
      csv(
        { 'Order Amount': 'BRL 122,66' },
        { 'Seller SKU': 'SKU-AUSENTE', 'Order Amount': 'BRL 122,66' },
        {
          'Order ID': otherId,
          'Shipping Fee After Discount': 'BRL 0,71',
          'Order Amount': 'BRL 62,04',
        },
      ),
      NOW,
    );
    expect(outcome.pedidos).toMatchObject([
      { status: 'rejeitado', orderId: ORDER, motivo: expect.stringContaining('SKU-AUSENTE') },
      { status: 'importado', orderId: otherId, freteExcluidoCentavos: 71 },
    ]);
    expect([...docs.keys()].filter((p) => p.startsWith('pedidos/tiktok-' + ORDER))).toEqual([]);
    expect(docs.get('pedidos/tiktok-' + otherId)).toMatchObject({ valorCobrado: 61.33 });
  });
});
