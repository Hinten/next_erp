import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { PERM, PERMISSOES_RELATORIO_MAIS_VENDIDOS } from '@delfrance/auth';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { boundedJson, runTool } from './review';
import { MAX_DIAS, SCAN_DEADLINE_MS } from './salesRanking';
import { McpError } from './types';

/**
 * Runs through `runTool`, so the order that matters is the real one: authorize,
 * scan outside any transaction, authorize again. Only the two auth calls are
 * replaced, and Firestore is an in-memory reader. All data is invented.
 */
const auth = vi.hoisted(() => ({ authorize: vi.fn(), consumeBudget: vi.fn() }));
vi.mock('./auth', async (original) => ({ ...(await original<object>()), ...auth }));

type Row = Record<string, unknown>;
type Sale = { produtoId: string; quantidade: number; invalidLines: number };
const actor = {
  uid: 'operator',
  authTime: 0,
  mask: (1n << 180n) - 1n,
  grant: { id: randomUUID(), hash: 'h', scopes: ['catalog.read'] },
};
const NOW = Date.UTC(2026, 10, 15, 15); // 12:00 on 2026-11-15 in São Paulo
const sale = (produtoId: string, quantidade: number, invalidLines = 0): Sale => ({
  produtoId,
  quantidade,
  invalidLines,
});

function setup(docs: Record<string, Row>, sales: Sale[][]) {
  const log: string[] = [];
  const masks = new Set<string>();
  const answers = [...sales];
  const execute = vi.fn(async () => {
    log.push('scan');
    return { results: (answers.shift() ?? []).map((row) => ({ data: () => row })) };
  });
  const chain: Record<string, unknown> = { execute };
  for (const stage of ['collection', 'where', 'sort', 'select', 'unnest', 'aggregate'])
    chain[stage] = () => chain;
  const snapshot = (path: string, mask?: string[]) => {
    const data = docs[path];
    return {
      id: path.split('/').at(-1)!,
      exists: !!data,
      data: () =>
        data && mask
          ? Object.fromEntries(Object.entries(data).filter(([key]) => mask.includes(key)))
          : data,
    };
  };
  const query = (path: string, fields?: string[]) => ({
    doc: (id: string) => ({ path: path + '/' + id, get: async () => snapshot(path + '/' + id) }),
    orderBy: () => query(path, fields),
    startAt: () => query(path, fields),
    endAt: () => query(path, fields),
    select: (...names: string[]) => query(path, names),
    limit: () => ({ path, fields }),
  });
  const getAll = vi.fn(async (...args: unknown[]) => {
    const { fieldMask } = args.pop() as { fieldMask: string[] };
    fieldMask.forEach((field) => masks.add(field));
    return (args as { path: string }[]).map(({ path }) => snapshot(path, fieldMask));
  });
  const tx = {
    get: async ({ path, fields }: { path: string; fields?: string[] }) => {
      const found = Object.keys(docs).filter((key) => key.startsWith(path + '/'));
      return { size: found.length, docs: found.map((key) => snapshot(key, fields)) };
    },
  };
  const db = {
    collection: (path: string) => query(path),
    doc: (path: string) => ({ path, get: async () => snapshot(path) }),
    pipeline: () => chain,
    getAll,
    runTransaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as Firestore;
  auth.authorize.mockImplementation(async () => {
    log.push('authorize');
    return actor.mask;
  });
  const call = async (input: Row = {}, name = 'listar_mais_vendidos') =>
    (await runTool(db, actor, name, input)) as { preview: Row; warnings: string[] };
  return { call, execute, getAll, masks, log };
}

const shop = (id: string) => ({ ['integracao/' + id]: { nome: 'Loja ' + id, tipo: 1 } });
const catalog = {
  'produtos/camisa': { nome: 'CALÇA Jeans Azul', sku: 'CJA', paiId: null, ehKit: false },
  'produtos/camisa-p': { nome: 'Calça Jeans Azul P', sku: 'CJA-P', paiId: 'camisa', ehKit: false },
  'produtos/camisa-m': { nome: 'Calça Jeans Azul M', sku: 'CJA-M', paiId: 'camisa', ehKit: false },
  'produtos/verde': {
    nome: 'Calça Verde',
    sku: 'CV',
    paiId: null,
    categoriaProdutoOuterRef: 'documents/categorias/calcas',
  },
  'produtos/bone': { nome: 'Boné', sku: 'B', paiId: null },
  'produtos/kit': {
    nome: 'Kit',
    ehKit: true,
    componentesKit: { 'camisa-p': { quantidade: 2 }, verde: { quantidade: 1 } },
  },
  'categorias/calcas': { nome: 'Calças', nomeCompleto: 'Roupas > Calças' },
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  auth.consumeBudget.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  __resetAllReadCaches();
});

describe('best sellers: period', () => {
  const periodo = async (input: Row) => (await setup(catalog, []).call(input)).preview.periodo;

  it('defaults to 30 fiscal days including today', async () => {
    expect(await periodo({})).toEqual({
      inicio: '2026-10-17',
      fim: '2026-11-15',
      fuso: 'America/Sao_Paulo',
      parcial: true,
    });
  });

  it('accepts exactly two years and refuses one day more', async () => {
    expect(MAX_DIAS).toBe(731);
    expect(await periodo({ inicio: '2023-11-01', fim: '2025-10-31' })).toMatchObject({
      inicio: '2023-11-01',
      parcial: false,
    });
    const { call, execute } = setup(catalog, []);
    await expect(call({ inicio: '2023-11-01', fim: '2025-11-01' })).rejects.toThrow('731');
    await expect(call({ ultimosDias: 732 })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    [{ inicio: '2026-11-01' }, 'juntos'],
    [{ fim: '2026-11-01' }, 'juntos'],
    [{ ultimosDias: 7, inicio: '2026-11-01', fim: '2026-11-02' }, 'não os dois'],
    [{ inicio: '2026-11-02', fim: '2026-11-01' }, 'inválido'],
    [{ inicio: '2026-02-30', fim: '2026-03-01' }, 'inválido'],
    [{ inicio: '2026-02-01', fim: '2026-02-30' }, 'inválido'],
    [{ inicio: '2026-11-01', fim: '2026-11-16' }, 'hoje (2026-11-15)'],
    [{ inicio: '2027-01-01', fim: '2027-01-31' }, 'hoje (2026-11-15)'],
  ])('refuses %j before reading orders', async (input, message) => {
    const { call, execute } = setup(catalog, []);
    await expect(call(input)).rejects.toThrow(message);
    expect(execute).not.toHaveBeenCalled();
  });

  it('accepts a period ending today, by the fiscal calendar', async () => {
    // Already the 16th in UTC, still the 15th in São Paulo.
    vi.setSystemTime(Date.UTC(2026, 10, 16, 2, 59));
    const month = { inicio: '2026-11-01', fim: '2026-11-15' };
    expect(await periodo(month)).toMatchObject({ ...month, parcial: true });
    await expect(periodo({ ...month, fim: '2026-11-16' })).rejects.toThrow('2026-11-15');
  });
});

describe('best sellers: access', () => {
  it.each([
    ['sales report', PERM.relatoriosVendas.read],
    ['orders', PERM.pedido.read],
    ['integrations', PERM.integracao.read],
  ])('explains a missing %s permission and reads no order', async (_name, bit) => {
    const { call, execute } = setup(catalog, []);
    auth.authorize.mockResolvedValue(PERMISSOES_RELATORIO_MAIS_VENDIDOS & ~bit);
    await expect(call()).rejects.toThrow('não tem acesso ao relatório');
    expect(execute).not.toHaveBeenCalled();
    expect(auth.consumeBudget).not.toHaveBeenCalled();
  });

  it('works with exactly the permissions of the ERP report', async () => {
    const { call, log } = setup(catalog, [[sale('bone', 1)]]);
    auth.authorize.mockImplementation(async () => {
      log.push('authorize');
      return PERMISSOES_RELATORIO_MAIS_VENDIDOS;
    });
    expect((await call()).preview.totalUnidades).toBe(1);
    expect(log).toEqual(['authorize', 'scan', 'authorize']);
  });

  it('returns nothing when the access is lost during the scan, wholly or in part', async () => {
    for (const lost of [
      () => Promise.reject(new McpError('revogado')),
      () => Promise.resolve(PERM.produto.read),
    ]) {
      __resetAllReadCaches();
      const { call, execute } = setup(catalog, [[sale('bone', 1)]]);
      auth.authorize.mockReset();
      auth.authorize.mockResolvedValueOnce(actor.mask).mockImplementationOnce(lost);
      await expect(call()).rejects.toThrow(McpError);
      expect(execute).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses unknown accounts and categories before reading orders', async () => {
    const { call, execute } = setup({ ...catalog, ...shop('a') }, []);
    await expect(call({ integracaoIds: ['a', 'typo'] })).rejects.toThrow('typo');
    await expect(call({ categoriaId: 'typo' })).rejects.toThrow('Categoria não encontrada');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('best sellers: cache and budget', () => {
  it('charges a scan by its length and a repeated question nothing', async () => {
    const { call, execute } = setup({ ...catalog, ...shop('a'), ...shop('b') }, [
      [sale('bone', 1)],
      [sale('bone', 2)],
    ]);
    const first = await call({ integracaoIds: ['b', 'a'] });
    expect(auth.consumeBudget.mock.calls.map(([, , cost]) => cost)).toEqual([5]);
    // The same accounts in another order are the same question.
    expect(await call({ integracaoIds: ['a', 'b', 'a'] })).toEqual(first);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(auth.consumeBudget).toHaveBeenCalledTimes(1);
    // Near-miss: a subset of the accounts is a different one.
    expect((await call({ integracaoIds: ['a'] })).preview.totalUnidades).toBe(2);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('fits two compared years in the limit of one minute', async () => {
    const { call } = setup(catalog, []);
    await call({ ultimosDias: 731, compararAnoAnterior: true });
    expect(auth.consumeBudget.mock.calls.map(([, , cost]) => cost)).toEqual([90]);
  });

  it('charges only the uncached half of a comparison', async () => {
    const { call, execute } = setup(catalog, []);
    await call();
    await call({ compararAnoAnterior: true });
    await call({ compararAnoAnterior: true });
    expect(auth.consumeBudget.mock.calls.map(([, , cost]) => cost)).toEqual([5, 5]);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('scans neither period of a comparison over the limit', async () => {
    const { call, execute } = setup(catalog, []);
    // The minute still has room for one of the two periods.
    auth.consumeBudget.mockImplementation(async (_db, _actor, cost: number) => {
      if (cost > 45) throw new McpError('Limite de chamadas');
    });
    await expect(call({ ultimosDias: 731, compararAnoAnterior: true })).rejects.toThrow('Limite');
    expect(execute).not.toHaveBeenCalled();
  });

  it('answers before the function is cut off, and keeps the late result', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { call, execute } = setup(catalog, []);
    let finish!: (value: { results: { data: () => Sale }[] }) => void;
    execute.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const refused = expect(call()).rejects.toThrow('período menor');
    await vi.advanceTimersByTimeAsync(SCAN_DEADLINE_MS);
    await refused;
    finish({ results: [{ data: () => sale('bone', 2) }] });
    expect((await call()).preview.totalUnidades).toBe(2);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(auth.consumeBudget).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never scans past the limit and never caches a failure', async () => {
    const { call, execute } = setup(catalog, [[sale('bone', 3)]]);
    auth.consumeBudget.mockRejectedValueOnce(new McpError('Limite de chamadas'));
    await expect(call()).rejects.toThrow('Limite de chamadas');
    expect(execute).not.toHaveBeenCalled();
    for (const code of [4, 8]) {
      execute.mockRejectedValueOnce(Object.assign(new Error('backend detail'), { code }));
      await expect(call()).rejects.toThrow('período menor');
    }
    const denied = Object.assign(new Error('denied'), { code: 7 });
    execute.mockRejectedValueOnce(denied);
    await expect(call()).rejects.toBe(denied);
    expect((await call()).preview.totalUnidades).toBe(3);
  });
});

describe('best sellers: answer', () => {
  it('ranks parents with their variations and expands kits', async () => {
    const { call } = setup(catalog, [
      [sale('kit', 2), sale('camisa-m', 3), sale('bone', 4), sale('verde', 0.1)],
    ]);
    const { preview } = await call();
    expect(preview).toMatchObject({
      totalUnidades: 13.1,
      totalProdutos: 3,
      truncado: false,
      todasAsContas: true,
      geradoEm: new Date(NOW).toISOString(),
    });
    expect(preview.produtos).toEqual([
      {
        posicao: 1,
        produtoId: 'camisa',
        nome: 'CALÇA Jeans Azul',
        sku: 'CJA',
        unidades: 7,
        variacoes: [
          { produtoId: 'camisa-p', nome: 'Calça Jeans Azul P', sku: 'CJA-P', unidades: 4 },
          { produtoId: 'camisa-m', nome: 'Calça Jeans Azul M', sku: 'CJA-M', unidades: 3 },
        ],
      },
      { posicao: 2, produtoId: 'bone', nome: 'Boné', sku: 'B', unidades: 4, variacoes: [] },
      {
        posicao: 3,
        produtoId: 'verde',
        nome: 'Calça Verde',
        sku: 'CV',
        unidades: 2.1,
        variacoes: [],
      },
    ]);
  });

  it('filters by name and category keeping the position and the totals of the full ranking', async () => {
    const sales = [sale('bone', 9), sale('camisa-p', 5), sale('verde', 3)];
    const { call } = setup(catalog, [sales]);
    const found = async (input: Row) => {
      const { preview } = await call(input);
      expect(preview).toMatchObject({ totalUnidades: 17, totalProdutos: 3 });
      return (preview.produtos as Row[]).map(({ posicao, produtoId }) => [posicao, produtoId]);
    };
    // Equal: accents, case and word order. Near-miss: one of the words is absent.
    expect(await found({ nome: 'azul calca' })).toEqual([[2, 'camisa']]);
    expect(await found({ nome: 'calca' })).toEqual([
      [2, 'camisa'],
      [3, 'verde'],
    ]);
    expect(await found({ nome: 'calca vermelha' })).toEqual([]);
    expect(await found({ categoriaId: 'calcas' })).toEqual([[3, 'verde']]);
    expect(await found({ categoriaId: 'calcas', nome: 'azul' })).toEqual([]);
  });

  it('finds a match beyond the first batch and says when there are more', async () => {
    const docs: Record<string, Row> = {};
    const sales = Array.from({ length: 250 }, (_, i) => {
      docs['produtos/p' + i] = { nome: i % 100 === 99 ? 'Meia ' + i : 'Outro ' + i };
      return sale('p' + i, 1000 - i);
    });
    const { call } = setup(docs, [sales]);
    const two = await call({ nome: 'meia', limite: 2 });
    expect((two.preview.produtos as Row[]).map((p) => p.posicao)).toEqual([100, 200]);
    expect(two.preview.truncado).toBe(false);
    expect((await call({ nome: 'meia', limite: 1 })).preview.truncado).toBe(true);
    expect((await call({ limite: 50 })).preview).toMatchObject({ truncado: true });
  });

  it('reads the names of a long ranking in parallel', async () => {
    const sales = Array.from({ length: 1000 }, (_, i) => sale('p' + i, 1000 - i));
    const docs = Object.fromEntries(sales.map((s) => ['produtos/' + s.produtoId, { nome: 'X' }]));
    const { call, getAll } = setup(docs, [sales]);
    await call();
    const read = getAll.getMockImplementation()!;
    getAll.mockClear();
    let active = 0;
    let peak = 0;
    getAll.mockImplementation(async (...args) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return read(...args);
    });
    expect((await call({ nome: 'nenhum' })).preview.produtos).toEqual([]);
    expect(getAll).toHaveBeenCalledTimes(10);
    expect(peak).toBe(4);
  });

  it('compares with the same days of last year', async () => {
    const { call } = setup(catalog, [
      [sale('bone', 9), sale('verde', 3)],
      [sale('bone', 6), sale('camisa-p', 50)],
    ]);
    const { preview, warnings } = await call({
      inicio: '2024-02-29',
      fim: '2024-02-29',
      compararAnoAnterior: true,
    });
    expect(preview).toMatchObject({
      periodoAnterior: { inicio: '2023-02-28', fim: '2023-02-28' },
      totalAnoAnterior: 56,
      produtos: [
        { produtoId: 'bone', unidadesAnoAnterior: 6, variacaoPercentual: 50 },
        { produtoId: 'verde', unidadesAnoAnterior: 0, variacaoPercentual: null },
      ],
    });
    expect(warnings).toEqual([]);
  });

  it('warns about every kind of incomplete data', async () => {
    const { call } = setup(
      {
        ...catalog,
        'produtos/vazio': { ehKit: true },
        'produtos/externo': { ehKit: true, componentesKit: { kit: { quantidade: 1 } } },
        'produtos/torto': { ehKit: 'sim' },
      },
      [
        [
          sale('excluido', 5),
          sale('NONE', 4),
          sale('bone', 1, 2),
          sale('vazio', 1),
          sale('externo', 1),
          sale('torto', 1),
        ],
        [sale('NONE', 7)],
      ],
    );
    const { preview, warnings } = await call({ compararAnoAnterior: true });
    expect(warnings[0]).toContain('inclui hoje');
    const all = warnings.join('\n');
    for (const part of [
      'excluídos do cadastro, mantidos pelo ID: 1 ocorrências, 5 unidades. Exemplos (IDs): excluido.',
      'sem produto vinculado, fora do ranking: 1 ocorrências, 4 unidades.',
      'Itens com quantidade ou estrutura inválida',
      'Kits sem composição válida',
      'Kits dentro de kits',
      'Produtos com cadastro inválido',
      'Ano anterior: Itens de pedido sem produto vinculado, fora do ranking: 1 ocorrências, 7',
    ])
      expect(all).toContain(part);
    expect((preview.produtos as Row[])[0]).toMatchObject({
      produtoId: 'excluido',
      nome: null,
      excluidoDoCadastro: true,
      unidades: 5,
    });
  });

  it('reads only the catalog fields it shows and leaks nothing else', async () => {
    const { call, masks } = setup(
      {
        ...catalog,
        'produtos/bone': { nome: 'Boné', sku: 'B', custo: 987.65, precos: { a: 1 } },
        'integracao/a': { nome: 'Loja', tipo: 1, access_token: 'segredo', user_id: 1 },
      },
      [[sale('bone', 1)]],
    );
    const raw = JSON.stringify(await call({ integracaoIds: ['a'], nome: 'bone' }));
    expect(raw).not.toMatch(/987|segredo|access_token|user_id|pedidoId|cliente/i);
    expect([...masks].sort()).toEqual([
      'ativo',
      'categoriaProdutoOuterRef',
      'componentesKit',
      'ehKit',
      'nome',
      'paiId',
      'sku',
      'tipo',
    ]);
  });

  it('fits 50 products with more than 20 long-named variations each in one response', async () => {
    const docs: Record<string, Row> = {};
    const sales: Sale[] = [];
    for (let p = 0; p < 50; p++) {
      docs['produtos/pai-' + p] = { nome: 'Ç'.repeat(120), sku: 'SKU-' + p };
      for (let v = 0; v < 25; v++) {
        const id = 'pai-' + p + '-variacao-' + v;
        docs['produtos/' + id] = { nome: 'Ç'.repeat(120), sku: 'S'.repeat(30), paiId: 'pai-' + p };
        sales.push(sale(id, 100 - v));
      }
    }
    const answer = await setup(docs, [sales]).call({ limite: 50 });
    const [first] = answer.preview.produtos as { variacoes: Row[]; variacoesOmitidas: number }[];
    expect([first!.variacoes.length, first!.variacoesOmitidas]).toEqual([20, 5]);
    expect(() => boundedJson(answer, 450_000)).not.toThrow();
  });
});

describe('opcoes_catalogo: accounts and categories', () => {
  const docs = {
    ...catalog,
    'integracao/a': { nome: 'Loja A', tipo: 1, ativo: false, access_token: 'segredo' },
  };

  it('lists the IDs the ranking takes, without credentials', async () => {
    const { call } = setup(docs, []);
    const contas = await call({ tipo: 'contas' }, 'opcoes_catalogo');
    expect(contas.preview.opcoes).toEqual([
      { integracaoId: 'a', nome: 'Loja A', tipo: 'Mercado Livre', ativo: false },
    ]);
    const categorias = await call({ tipo: 'categorias' }, 'opcoes_catalogo');
    expect(categorias.preview.opcoes).toEqual([
      { categoriaId: 'calcas', nome: 'Calças', nomeCompleto: 'Roupas > Calças' },
    ]);
  });

  it('needs the read access of each one', async () => {
    const { call } = setup(docs, []);
    auth.authorize.mockResolvedValue(PERM.produto.read);
    await expect(call({ tipo: 'contas' }, 'opcoes_catalogo')).rejects.toThrow('integrações');
    await expect(call({ tipo: 'categorias' }, 'opcoes_catalogo')).rejects.toThrow('categorias');
  });
});
