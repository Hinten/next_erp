import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import {
  FORMA_PAGAMENTO,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  MODALIDADE_FRETE,
  STATUS_PAGAMENTO,
  pedidoSchema,
  type FormaPagamento,
} from '@delfrance/schemas';
import { calcularAlteracoesEstoque } from '@delfrance/data/pedido';
import { OccEngine } from '@delfrance/data/testing';
import { getDb } from '../lib/admin';
import {
  CsvTikTokInvalido,
  PedidoTikTokInvalido,
  agruparCsvTikTok,
  lerPedidoTikTok,
  prazoDespachoTikTok,
} from './csv';
import { importarCsvTikTok } from './importarPedidos';
import { onIntegracaoTikTokChanged } from './intFrete';

vi.mock('../lib/admin', () => ({ getDb: vi.fn() }));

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
  resolverProdutoPorSkuExato: vi.fn(async (_db: unknown, sku: string) => {
    if (sku === 'SKU-EXEMPLO') return { produtoId: 'produto', via: 'sku-any' };
    if (sku === 'SKU-AMBIGUO') return { produtoId: null, via: 'ambiguous-sku' };
    return { produtoId: null, via: 'unresolved' };
  }),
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

function firestore(conta: Record<string, unknown> = {}) {
  const docs = new Map<string, Record<string, unknown>>([
    [
      'integracao/conta',
      {
        tipo: INTEGRACAO_TIPO.tiktok,
        ativo: true,
        nome: 'Conta TikTok de teste',
        dataCadastro: NOW,
        filialIntegracaoPedidoOuterRef: 'documents/filiais/filial',
        operacaoOuterRef: 'documents/operacao/venda',
        depositoOuterRef: 'documents/depositos/deposito',
        ...conta,
      },
    ],
    ['filiais/filial', {}],
    ['operacao/venda', { indIntermed: '0' }],
    ['depositos/deposito', {}],
  ]);
  const updateTime = { isEqual: (other: unknown) => other === updateTime };
  const ref = (path: string) => ({
    path,
    get: async () => ({
      exists: docs.has(path),
      data: () => docs.get(path),
      updateTime,
      readTime: { toMillis: () => NOW },
    }),
  });
  class CollectionQuery {
    constructor(
      readonly path: string,
      private readonly filtros: [string, unknown][] = [],
    ) {}

    doc(id: string) {
      return ref(`${this.path}/${id}`);
    }

    where(campo: string, _operador: '==', valor: unknown) {
      return new CollectionQuery(this.path, [...this.filtros, [campo, valor]]);
    }

    async get() {
      const prefixo = this.path + '/';
      return {
        docs: [...docs]
          .filter(
            ([path, data]) =>
              path.startsWith(prefixo) &&
              this.filtros.every(([campo, valor]) => data[campo] === valor),
          )
          .map(([path, data]) => ({ id: path.slice(prefixo.length), data: () => data })),
      };
    }
  }
  const engine = new OccEngine({
    applyWrite(kind, path, data) {
      const existente = docs.get(path);
      if (kind === 'update' && existente) {
        docs.set(path, { ...existente, ...data });
        return;
      }
      if (kind !== 'create' || existente) throw new Error('Unexpected write to ' + path);
      docs.set(path, data);
    },
  });
  const fake = {
    collection: (path: string) => new CollectionQuery(path),
    getAll: (...refs: ReturnType<typeof ref>[]) => Promise.all(refs.map((r) => r.get())),
    runTransaction: engine.runTransaction.bind(engine),
  };
  return { db: fake as unknown as Firestore, docs, engine };
}

describe('TikTok Shop CSV', () => {
  it('mirrors account changes and preserves the freight record on deletion', async () => {
    const { db, docs } = firestore();
    vi.mocked(getDb).mockReturnValue(db);
    const contaPath = 'integracao/conta';
    const fretePath = 'int_frete/tiktok-conta';
    const antes = docs.get(contaPath)!;
    async function disparar(before: unknown, after: unknown) {
      await onIntegracaoTikTokChanged.run({
        params: { integracaoId: 'conta' },
        data: { before: { data: () => before }, after: { data: () => after } },
      } as Parameters<typeof onIntegracaoTikTokChanged.run>[0]);
    }

    await disparar(null, antes);
    expect(docs.get(fretePath)).toMatchObject({ nome: antes.nome, ativo: true });
    const renomeada = {
      ...antes,
      nome: 'Outro nome de teste',
      filialIntegracaoPedidoOuterRef: 'documents/filiais/nova',
    };
    docs.set(contaPath, renomeada);
    await disparar(antes, renomeada);
    expect(docs.get(fretePath)).toMatchObject({
      nome: renomeada.nome,
      filialIntegracaoFreteOuterRef: renomeada.filialIntegracaoPedidoOuterRef,
    });

    docs.delete(contaPath);
    await disparar(renomeada, undefined);
    expect(docs.get(fretePath)).toMatchObject({ nome: renomeada.nome, ativo: false });
    expect([...docs.keys()].filter((path) => path.startsWith('int_frete/'))).toEqual([fretePath]);
  });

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

  it('maps each exact TikTok payment label and names an unknown one in the rejection', () => {
    const ler = (metodo: string) =>
      lerPedidoTikTok(
        agruparCsvTikTok(csv({ 'Payment Method': metodo, 'Order Amount': 'BRL 61,33' })).get(
          ORDER,
        )!,
      );
    const carteira = FORMA_PAGAMENTO.carteira_digital_transferencia_bancaria;
    const formas: [string, FormaPagamento, string][] = [
      ['Pix', FORMA_PAGAMENTO.pix, 'TikTok Shop'],
      ['Cartão de crédito', FORMA_PAGAMENTO.cartao_credito, 'TikTok Shop'],
      ['Parcelamento de cartão de crédito', FORMA_PAGAMENTO.cartao_credito, 'TikTok Shop'],
      ['Cartão de crédito/débito', FORMA_PAGAMENTO.outros, 'TikTok Cartão'],
      [
        'Cartão de crédito/débito + Saldo do TikTok Shop',
        FORMA_PAGAMENTO.outros,
        'TikTok Cartão + Saldo',
      ],
      ['Pix + Saldo do TikTok Shop', FORMA_PAGAMENTO.outros, 'TikTok Pix + Saldo'],
      ['PayLater', FORMA_PAGAMENTO.outros, 'TikTok PayLater'],
      ['Apple Pay', carteira, 'TikTok Shop'],
      ['Google Pay', carteira, 'TikTok Shop'],
    ];
    for (const [metodo, forma, descricaoPagamento] of formas) {
      expect(ler(metodo), metodo).toMatchObject({ forma, descricaoPagamento });
    }

    // Near-misses stay unrecognised: the match is exact, with no case or
    // Unicode-normalisation fold (NFD "ã"/"é" differ from the NFC labels), a
    // debit-only label is not folded into the combined label's answer, and the
    // balance is mapped only in the two combinations seen in an export.
    for (const metodo of [
      'PIX',
      'Cartao de credito',
      'Cartão de crédito'.normalize('NFD'),
      'Cartão de débito',
      'Saldo do TikTok Shop',
      'Pix + Saldo',
      'Cartão de crédito/débito + Saldo',
      'Paylater',
      'PayLater + Saldo do TikTok Shop',
    ]) {
      expect(() => ler(metodo), metodo).toThrow(
        new PedidoTikTokInvalido(
          'Forma de pagamento não reconhecida no CSV: ' + JSON.stringify(metodo) + '.',
        ),
      );
    }
    expect(() => ler('Pagamento Exemplo')).toThrow(
      'Forma de pagamento não reconhecida no CSV: "Pagamento Exemplo".',
    );
    expect(() => ler('')).toThrow('Forma de pagamento não reconhecida no CSV: "".');
  });

  it('rejects broken files and computes the deadline on the import date in São Paulo', () => {
    expect(() => agruparCsvTikTok(csv({}) + '"')).toThrow(CsvTikTokInvalido);
    expect(() => agruparCsvTikTok('Order ID\n' + ORDER)).toThrow('Colunas ausentes');
    expect(() => agruparCsvTikTok(csv({ 'Order ID': '6.00E+17' }))).toThrow('Order ID inválido');
    expect(prazoDespachoTikTok(NOW)).toBe(Date.parse('2026-12-07T19:00:00Z') * 1000);
  });

  it('saves one paid FOB order and one payment for an unmatched SKU on concurrent uploads', async () => {
    const { db, docs, engine } = firestore();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    let staged = 0;
    engine.beforeCommit = async ({ writes }) => {
      if (!writes.some((write) => write.path.startsWith('pedidos/'))) return;
      expect(writes).toHaveLength(2);
      staged += 1;
      if (staged === 2) release();
      await barrier;
    };

    const arquivo = csv({ 'Seller SKU': 'SKU-AUSENTE' });
    const [um, dois] = await Promise.all([
      importarCsvTikTok(db, 'conta', arquivo, NOW),
      importarCsvTikTok(db, 'conta', arquivo, NOW),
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
        skusSemVinculo: ['SKU-AUSENTE'],
      }),
    );
    expect(engine.txLog.some((entry) => entry.phase === 'abort')).toBe(true);
    expect([...docs.keys()].filter((path) => path.startsWith('int_frete/'))).toEqual([
      'int_frete/tiktok-conta',
    ]);
    expect(docs.get('int_frete/tiktok-conta')).toMatchObject({
      tipo: INTEGRACAO_FRETE.tiktok,
      nome: 'Conta TikTok de teste',
      ativo: true,
      contaTikTokFreteOuterRef: 'documents/integracao/conta',
      filialIntegracaoFreteOuterRef: 'documents/filiais/filial',
    });
    const pedidoId = 'tiktok-' + ORDER;
    const order = docs.get('pedidos/' + pedidoId);
    expect(order).toMatchObject({
      numero: ORDER,
      valorCobrado: 61.33,
      itensIds: ['NONE'],
      itens: {
        NONE: [
          {
            produtoUid: null,
            ensureUniqueId: '1',
            sku: 'SKU-AUSENTE',
            mktplaceId: BASE['SKU ID'],
            nomeDeVenda: BASE['Product Name'],
            quantidade: 1,
            precoDeVenda: 69.99,
            descontoUnitario: 8.66,
          },
        ],
      },
      freteInicial: {
        modalidade: MODALIDADE_FRETE.fob,
        integracaoFreteOuterRef: 'documents/int_frete/tiktok-conta',
        valorCobrado: 0,
        prazoDespacho: prazoDespachoTikTok(NOW),
      },
    });
    expect(calcularAlteracoesEstoque(pedidoSchema.parse(order).itens, new Map())).toEqual({});
    const pagamentoPath = 'pedidos/' + pedidoId + '/pagamentos/' + pedidoId;
    const pagamento = docs.get(pagamentoPath);
    expect(pagamento).toMatchObject({
      valor: 61.33,
      forma_de_pagamento: FORMA_PAGAMENTO.cartao_credito,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
      descricaoPagamento: 'TikTok Shop',
    });
    expect(await importarCsvTikTok(db, 'conta', csv({}), NOW + 86_400_000)).toMatchObject({
      pedidos: [{ status: 'existente' }],
    });
    expect(docs.get('pedidos/' + pedidoId)).toBe(order);
    expect(docs.get(pagamentoPath)).toBe(pagamento);
    expect([...docs.keys()].filter((path) => path.startsWith('pedidos/'))).toHaveLength(2);
  });

  it.each([
    ['Cartão de crédito/débito', 'TikTok Cartão'],
    ['Cartão de crédito/débito + Saldo do TikTok Shop', 'TikTok Cartão + Saldo'],
    ['Pix + Saldo do TikTok Shop', 'TikTok Pix + Saldo'],
  ])('saves a %j order as one "outros" payment named %j', async (metodo, descricaoPagamento) => {
    const { db, docs } = firestore();
    const arquivo = csv({ 'Payment Method': metodo, 'Order Amount': 'BRL 61,33' });
    expect(await importarCsvTikTok(db, 'conta', arquivo, NOW)).toMatchObject({
      pedidos: [{ status: 'importado', diferencaExcluidaCentavos: 0 }],
    });
    const pedidoId = 'tiktok-' + ORDER;
    expect(docs.get('pedidos/' + pedidoId + '/pagamentos/' + pedidoId)).toMatchObject({
      valor: 61.33,
      forma_de_pagamento: FORMA_PAGAMENTO.outros,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
      descricaoPagamento,
    });
  });

  it('provisions freight on a duplicate-only upload and preserves the existing order and payment', async () => {
    const { db, docs } = firestore({ dataCadastro: null });
    const pedidoPath = 'pedidos/tiktok-' + ORDER;
    const pagamentoPath = pedidoPath + '/pagamentos/tiktok-' + ORDER;
    expect(await importarCsvTikTok(db, 'conta', csv({}), NOW)).toMatchObject({
      pedidos: [{ status: 'importado' }],
    });
    const original = docs.get(pedidoPath);
    const pagamento = docs.get(pagamentoPath);
    expect(original).toMatchObject({
      freteInicial: {
        externalOptionIntegracao: INTEGRACAO_FRETE.tiktok,
        externalOptionId: ORDER,
        integracaoFreteOuterRef: null,
        prazoDespacho: prazoDespachoTikTok(NOW),
      },
    });
    expect(docs.has('int_frete/tiktok-conta')).toBe(false);

    docs.set('integracao/conta', { ...docs.get('integracao/conta'), dataCadastro: NOW });
    expect(await importarCsvTikTok(db, 'conta', csv({}), NOW + 86_400_000)).toMatchObject({
      pedidos: [{ status: 'existente' }],
    });
    expect(docs.has('int_frete/tiktok-conta')).toBe(true);
    expect(docs.get(pedidoPath)).toBe(original);
    expect(docs.get(pagamentoPath)).toBe(pagamento);
  });

  it('keeps matched and unmatched lines in the total and moves stock only for the matched item', async () => {
    const { docs, db } = firestore();
    const valores = {
      'Shipping Fee After Discount': 'BRL 0,71',
      'Order Amount': 'BRL 123,37',
    };
    const outcome = await importarCsvTikTok(
      db,
      'conta',
      csv(valores, { ...valores, 'Seller SKU': 'SKU-AUSENTE', 'SKU ID': '' }),
      NOW,
    );
    expect(outcome.pedidos).toMatchObject([
      {
        status: 'importado',
        orderId: ORDER,
        freteExcluidoCentavos: 71,
        skusSemVinculo: ['SKU-AUSENTE'],
      },
    ]);
    const pedidoId = 'tiktok-' + ORDER;
    const pedido = pedidoSchema.parse(docs.get('pedidos/' + pedidoId));
    expect(pedido).toMatchObject({
      valorCobrado: 122.66,
      itensIds: ['produto', 'NONE'],
      itens: {
        produto: [{ produtoUid: 'produto', sku: 'SKU-EXEMPLO' }],
        NONE: [{ produtoUid: null, sku: 'SKU-AUSENTE', mktplaceId: null, ensureUniqueId: '2' }],
      },
    });
    expect(calcularAlteracoesEstoque(pedido.itens, new Map([['produto', {}]]))).toEqual({
      produto: 1,
    });
    expect(docs.get('pedidos/' + pedidoId + '/pagamentos/' + pedidoId)).toMatchObject({
      valor: 122.66,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
  });

  it.each([
    ['SKU-AMBIGUO', 'Seller SKU ambíguo: SKU-AMBIGUO'],
    ['', 'Item sem Seller SKU.'],
  ])(
    'rejects the whole order with invalid Seller SKU %j and imports valid siblings',
    async (sku, motivo) => {
      const { docs, db } = firestore();
      const valido = '600000000000000002';
      const outcome = await importarCsvTikTok(
        db,
        'conta',
        csv(
          { 'Order Amount': 'BRL 122,66' },
          { 'Order Amount': 'BRL 122,66', 'Seller SKU': sku },
          { 'Order ID': valido },
        ),
        NOW,
      );
      expect(outcome.pedidos).toMatchObject([
        { status: 'rejeitado', orderId: ORDER, motivo },
        { status: 'importado', orderId: valido, skusSemVinculo: [] },
      ]);
      expect([...docs.keys()].filter((path) => path.startsWith('pedidos/tiktok-' + ORDER))).toEqual(
        [],
      );
    },
  );
});
