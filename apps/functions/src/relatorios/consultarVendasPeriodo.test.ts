import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { PERM, PERMISSOES_RELATORIOS_VENDAS } from '@delfrance/auth';
import { FIN_NFE_OPERACAO, TIPO_NFE, INTEGRACAO_TIPO } from '@delfrance/schemas';

const db = vi.hoisted(() => ({
  pipeline: vi.fn(),
  collection: vi.fn(),
  where: vi.fn(),
  sort: vi.fn(),
  aggregate: vi.fn(),
  execute: vi.fn(),
  doc: (path: string) => path,
  getAll: vi.fn(),
}));
vi.mock('../lib/admin', () => ({ getDb: () => db }));
import { consultarVendasPeriodoHandler } from './consultarVendasPeriodo';

const dates = { inicio: '2025-04-01', fim: '2025-04-30' };
function request(permissions: bigint | null, data: unknown = dates, su = false) {
  return {
    data,
    auth:
      permissions === null
        ? undefined
        : { uid: 'viewer', token: { permissions: permissions.toString(), su } },
  } as CallableRequest<unknown>;
}
const row = (fields: Record<string, unknown> = {}) => ({
  data: () => ({
    diaMs: Date.parse('2025-04-01T03:00Z'),
    saida: true,
    conta: 'integracao/a',
    operacao: null,
    reais: 120.3,
    quantidade: 1,
    invalidos: 0,
    ...fields,
  }),
});
const doc = (id: string, fields: Record<string, unknown>) => ({ id, data: () => fields });
function mockQuery() {
  for (const fn of [db.pipeline, db.collection, db.where, db.sort, db.aggregate])
    fn.mockReturnValue(db);
  db.execute.mockResolvedValue({ results: [] });
}
afterEach(() => vi.resetAllMocks());

describe('consultarVendasPeriodo', () => {
  it('checks both grants and the input before reading anything', async () => {
    await expect(consultarVendasPeriodoHandler(request(null))).rejects.toMatchObject({
      code: 'unauthenticated',
    });
    for (const perm of [
      0n,
      PERM.pedido.read,
      PERM.relatoriosVendas.read,
      PERM.relatoriosCheckouts.read | PERM.pedido.read,
    ]) {
      await expect(consultarVendasPeriodoHandler(request(perm))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
    await expect(
      consultarVendasPeriodoHandler(
        request(PERMISSOES_RELATORIOS_VENDAS, { ...dates, estado: 'cancelado' }),
      ),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(db.pipeline).not.toHaveBeenCalled();
  });
  it('accepts a superuser and avoids metadata reads on empty periods', async () => {
    mockQuery();
    expect(await consultarVendasPeriodoHandler(request(0n, dates, true))).toMatchObject({
      linhas: [],
      contas: [],
    });
    expect(db.execute).toHaveBeenCalledTimes(2);
    expect(db.getAll).not.toHaveBeenCalled();
  });
  it('includes only the requested account metadata and tolerates missing or malformed colors', async () => {
    mockQuery();
    db.execute.mockResolvedValueOnce({
      results: [row(), row({ conta: 'integracao/b' }), row({ conta: 'integracao/c' })],
    });
    const fields = { nome: 'Loja', tipo: INTEGRACAO_TIPO.amazon, token: 'private' };
    db.getAll.mockResolvedValueOnce([
      doc('a', { ...fields, cor: 0xff128899 }),
      doc('b', fields),
      doc('c', { ...fields, cor: 'bad' }),
    ]);
    const result = await consultarVendasPeriodoHandler(
      request(PERMISSOES_RELATORIOS_VENDAS, { ...dates, incluirCores: true }),
    );
    expect(db.getAll).toHaveBeenCalledOnce();
    expect(db.getAll.mock.calls[0]?.at(-1)).toEqual({
      fieldMask: ['nome', 'tipo', 'ativo', 'cor'],
    });
    expect(result.contas).toEqual(
      ['a', 'b', 'c'].map((id) => ({
        id,
        nome: 'Loja',
        tipo: INTEGRACAO_TIPO.amazon,
        ativa: true,
        cor: id === 'a' ? 0xff128899 : null,
      })),
    );
  });
  it('deducts only classified incoming returns and aggregates canonical and legacy refs once', async () => {
    mockQuery();
    const incoming = (operacao: string | null) =>
      row({ saida: false, conta: 'documents/integracao/a', operacao, reais: 10.15 });
    db.execute
      .mockResolvedValueOnce({
        results: [
          row(),
          row({ reais: 0, invalidos: 1 }),
          incoming('operacao/dev'),
          incoming('documents/operacao/dev'),
          incoming('operacao/compra'),
          incoming('operacao/saida'),
          incoming(null),
          incoming('operacao/missing'),
          incoming('produto/dev'),
          row({ conta: 'outra/a', reais: 21 }),
        ],
      })
      .mockResolvedValueOnce({ results: [row({ diaMs: Date.parse('2024-04-02T03:00Z') })] });
    db.getAll
      .mockResolvedValueOnce([
        doc('a', { nome: 'Loja', tipo: INTEGRACAO_TIPO.shopee, ativo: false, token: 'private' }),
      ])
      .mockResolvedValueOnce([
        doc('dev', { finNFe: FIN_NFE_OPERACAO.devolucao, tipo: TIPO_NFE.entrada, ativo: false }),
        doc('compra', { finNFe: FIN_NFE_OPERACAO.normal, tipo: TIPO_NFE.entrada }),
        doc('saida', { finNFe: FIN_NFE_OPERACAO.devolucao, tipo: TIPO_NFE.saida }),
      ]);
    const result = await consultarVendasPeriodoHandler(request(PERMISSOES_RELATORIOS_VENDAS));
    expect(db.execute).toHaveBeenCalledTimes(2);
    expect(db.getAll).toHaveBeenCalledTimes(2);
    expect(db.getAll.mock.calls[1]?.slice(0, -1)).toEqual([
      'operacao/dev',
      'operacao/compra',
      'operacao/saida',
      'operacao/missing',
    ]);
    expect(result.contas).toEqual([
      { nome: 'Loja', id: 'a', tipo: INTEGRACAO_TIPO.shopee, ativa: false },
    ]);
    expect(result.linhas).toEqual([
      {
        dia: '2025-04-01',
        anterior: false,
        conta: 'a',
        bruto: 12030,
        devolucoes: 2030,
        pedidos: 2,
      },
      { dia: '2025-04-01', anterior: false, conta: null, bruto: 2100, devolucoes: 0, pedidos: 1 },
      { dia: '2024-04-02', anterior: true, conta: 'a', bruto: 12030, devolucoes: 0, pedidos: 1 },
    ]);
    expect(result.valoresInvalidos).toBe(1);
    expect(result.operacoesNaoResolvidas).toBe(3);
  });
});
