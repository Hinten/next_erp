import { OccEngine, type OccTransaction } from '@delfrance/data/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `onProdutoChanged` is `retry: true`, so every delivery may be repeated, late or
 * out of order. These tests drive the TRIGGER (`onProdutoChanged.run`) over an
 * in-memory Firestore whose transactions really conflict (`OccEngine`), and pin that
 * the variations always end on the parent's current price. Mock data only.
 */
const h = vi.hoisted(() => ({ db: undefined as unknown, erro: vi.fn() }));
vi.mock('../lib/admin', () => ({ getDb: () => h.db }));
vi.mock('firebase-functions', async (original) => {
  const real = await original<typeof import('firebase-functions')>();
  return { ...real, logger: { ...real.logger, info: vi.fn(), warn: vi.fn(), error: h.erro } };
});

import { LIMITE_DE_REENTREGA_MS, onProdutoChanged } from './onProdutoChanged';

type Doc = Record<string, unknown>;

function criarBanco(inicial: Record<string, Doc>) {
  const docs = new Map(Object.entries(inicial));
  const selecoes: string[][] = [];
  const leituras: string[] = [];
  const occ = new OccEngine({
    applyWrite: (kind, path, data) => {
      const atual = docs.get(path);
      if (kind === 'update' && !atual) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
      docs.set(path, kind === 'update' ? { ...atual, ...data } : data);
    },
  });
  const snap = (path: string) => ({
    id: path.split('/').at(-1)!,
    ref: ref(path),
    exists: docs.has(path),
    updateTime: 'ut-1',
    data: () => docs.get(path),
  });
  const escrever = (kind: 'set' | 'update', path: string, data: Doc) =>
    occ.runTransaction(async (tx: OccTransaction) => {
      tx[kind]({ path }, data);
    });
  function ref(path: string) {
    return {
      id: path.split('/').at(-1)!,
      path,
      get: async () => {
        leituras.push(path);
        return snap(path);
      },
      set: (data: Doc) => escrever('set', path, data),
      update: (data: Doc) => escrever('update', path, data),
    };
  }
  const consulta = (path: string, casa: (d: Doc) => boolean, campos?: string[]) => ({
    // ⚠️ NOT the collection path: `OccEngine` versions a collection by ANY write in
    // it, so a write to the PARENT would conflict with the children query and hide a
    // parent read that skipped the transaction.
    path: 'consulta',
    select: (...nomes: string[]) => {
      selecoes.push(nomes);
      return consulta(path, casa, nomes);
    },
    limit: () => consulta(path, casa, campos),
    get: async () => {
      const achados = [...docs].filter(
        ([p, d]) => p.startsWith(`${path}/`) && p.split('/').length === 2 && casa(d),
      );
      return {
        docs: achados.map(([p, d]) => ({
          ...snap(p),
          data: () => (campos ? Object.fromEntries(campos.map((c) => [c, d[c]])) : d),
        })),
      };
    },
  });
  const db = {
    collection: (path: string) => ({
      doc: (id: string) => ref(`${path}/${id}`),
      where: (campo: string, op: string, valor: unknown) =>
        consulta(path, (d) =>
          op === 'array-contains'
            ? ((d[campo] as unknown[]) ?? []).includes(valor)
            : d[campo] === valor,
        ),
    }),
    runTransaction: <T>(fn: (tx: OccTransaction) => Promise<T>) => occ.runTransaction(fn),
  };
  const historico = () => [...docs.keys()].filter((p) => p.includes('/historicoDeModificacoes/'));
  return { db, docs, occ, selecoes, leituras, historico, escrever };
}

const preco = (valor: number) => ({ tabela: { valor } });
const PAI: Doc = { nome: 'Pai', paiId: null, propagatePriceToChildren: true };
const familia = (doPai: number, dosFilhos: number, extra: Doc = {}) => ({
  'produtos/pai': { ...PAI, precos: preco(doPai), ...extra },
  'produtos/f1': { nome: 'F1', paiId: 'pai', precos: preco(dosFilhos) },
  'produtos/f2': { nome: 'F2', paiId: 'pai', precos: preco(dosFilhos) },
  'produtos/outro': { nome: 'De outra família', paiId: 'pai2', precos: preco(dosFilhos) },
});

const entregar = (id: string, before: Doc, after: Doc, time = new Date().toISOString()) =>
  onProdutoChanged.run({
    id,
    time,
    params: { produtoId: 'pai' },
    data: { before: { data: () => before }, after: { data: () => after } },
  } as never);
const mudouPreco = (de: number, para: number): [Doc, Doc] => [
  { ...PAI, precos: preco(de) },
  { ...PAI, precos: preco(para) },
];

let banco: ReturnType<typeof criarBanco>;
const usar = (inicial: Record<string, Doc>) => {
  banco = criarBanco(inicial);
  h.db = banco.db;
};
const precosDosFilhos = () => ['f1', 'f2'].map((id) => banco.docs.get(`produtos/${id}`)?.precos);

beforeEach(() => h.erro.mockReset());
afterEach(() => vi.useRealTimers());

describe('onProdutoChanged — deploy options', () => {
  it('is redelivered on failure and has more than the 256 MiB default', () => {
    const { eventTrigger, availableMemoryMb } = onProdutoChanged.__endpoint;
    expect(eventTrigger?.retry).toBe(true);
    expect(availableMemoryMb).toBe(512);
  });
});

describe('onProdutoChanged — repeated and out-of-order price events', () => {
  it('copies the new price to the variations of this parent only, reading only precos', async () => {
    usar(familia(20, 10));
    await entregar('e1', ...mudouPreco(10, 20));
    expect(precosDosFilhos()).toEqual([preco(20), preco(20)]);
    expect(banco.docs.get('produtos/outro')?.precos).toEqual(preco(10));
    expect(banco.selecoes).toEqual([['precos']]);
  });

  it('an older event delivered after a newer one never brings the old price back', async () => {
    usar(familia(30, 10)); // 10 → 20 → 30, both writes already stored
    await entregar('e2', ...mudouPreco(20, 30));
    await entregar('e1', ...mudouPreco(10, 20));
    expect(precosDosFilhos()).toEqual([preco(30), preco(30)]);
  });

  it('the same event twice writes one history row and copies once', async () => {
    usar(familia(20, 10));
    await entregar('e1', ...mudouPreco(10, 20));
    const commits = () => banco.occ.txLog.filter((t) => t.phase === 'commit').length;
    const antes = banco.docs.get('produtos/f1');
    const depoisDaPrimeira = commits();
    await entregar('e1', ...mudouPreco(10, 20));
    expect(banco.historico()).toHaveLength(1);
    // Same object: the second run had nothing to write on the variation.
    expect(banco.docs.get('produtos/f1')).toBe(antes);
    expect(commits()).toBeGreaterThan(depoisDaPrimeira); // it DID run again
  });

  // The 2026-12-28 loss: the history row may be stored, the copy is not.
  it('a delivery that dies before the copy rejects, and its redelivery finishes the job', async () => {
    usar(familia(20, 10));
    const morte = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    banco.occ.beforeCommit = ({ writes }) => {
      if (writes.some((w) => w.path === 'produtos/f1')) throw morte;
    };
    await expect(entregar('e1', ...mudouPreco(10, 20))).rejects.toBe(morte);
    expect(precosDosFilhos()).toEqual([preco(10), preco(10)]);
    expect(banco.historico()).toHaveLength(1);

    banco.occ.beforeCommit = null;
    await entregar('e1', ...mudouPreco(10, 20));
    expect(precosDosFilhos()).toEqual([preco(20), preco(20)]);
    expect(banco.historico()).toHaveLength(1);
  });

  // A re-read outside a transaction passes every test above and fails this one.
  it('a price written between the read and the copy wins', async () => {
    usar(familia(20, 10));
    let concorrente = false;
    banco.occ.beforeCommit = async ({ writes }) => {
      if (concorrente || !writes.some((w) => w.path === 'produtos/f1')) return;
      concorrente = true;
      await banco.escrever('update', 'produtos/pai', { precos: preco(30) });
    };
    await entregar('e1', ...mudouPreco(10, 20));
    expect(concorrente).toBe(true);
    expect(precosDosFilhos()).toEqual([preco(30), preco(30)]);
  });

  it.each([
    ['stopped propagating', { propagatePriceToChildren: false }],
    ['became a variation', { paiId: 'avo' }],
  ])('a late event of a parent that has since %s copies nothing', async (_caso, extra) => {
    usar(familia(20, 10, extra));
    await entregar('e1', ...mudouPreco(10, 20));
    expect(precosDosFilhos()).toEqual([preco(10), preco(10)]);
  });

  it('a late event of a deleted parent copies nothing and leaves no orphan history row', async () => {
    const { 'produtos/pai': _pai, ...filhos } = familia(20, 10);
    usar(filhos);
    await entregar('e1', ...mudouPreco(10, 20));
    expect(banco.historico()).toEqual([]);
    expect(precosDosFilhos()).toEqual([preco(10), preco(10)]);
  });

  it('a cost-only change reads no variation', async () => {
    usar(familia(20, 10));
    const pai = { ...PAI, precos: preco(20) };
    await entregar('e1', { ...pai, custo: 1 }, { ...pai, custo: 2 });
    expect(banco.selecoes).toEqual([]);
    expect(precosDosFilhos()).toEqual([preco(10), preco(10)]);
  });
});

describe('onProdutoChanged — the redelivery limit', () => {
  const AGORA = Date.parse('2026-12-28T18:00:00.000Z');
  const haMs = (ms: number) => new Date(AGORA - ms).toISOString();
  beforeEach(() => vi.useFakeTimers({ now: AGORA, toFake: ['Date'] }));

  it('drops an event past the limit loudly, naming the produto, and touches nothing', async () => {
    usar(familia(20, 10));
    await entregar('e1', ...mudouPreco(10, 20), haMs(LIMITE_DE_REENTREGA_MS + 1));
    expect(h.erro).toHaveBeenCalledTimes(1);
    expect(h.erro.mock.calls[0]![0]).toMatch(/pai — evento e1 descartado depois de 6 h/);
    expect(banco.historico()).toEqual([]);
    expect(precosDosFilhos()).toEqual([preco(10), preco(10)]);
  });

  it('still processes an event exactly at the limit', async () => {
    usar(familia(20, 10));
    await entregar('e1', ...mudouPreco(10, 20), haMs(LIMITE_DE_REENTREGA_MS));
    expect(h.erro).not.toHaveBeenCalled();
    expect(precosDosFilhos()).toEqual([preco(20), preco(20)]);
  });
});

describe('onProdutoChanged — a late kit repoint', () => {
  const comp = { quantidade: 1, limitarEstoque: true, timestamp: null };
  const kit = (alvo: string): Doc => ({
    paiId: null,
    ehKit: true,
    componentesKit: { [alvo]: comp },
    componentesKitKeys: [alvo],
  });
  const ponteiro = (filhoUnicoId: string | null): Doc => ({
    nome: 'Pai',
    paiId: null,
    filhoUnicoId,
  });

  // The pointer went a → b → c; the a → b event is only now being redelivered.
  it('sends kits to the CURRENT member, not to the one this event named', async () => {
    usar({ 'produtos/pai': ponteiro('c'), 'produtos/k1': kit('a'), 'produtos/k2': kit('b') });
    await entregar('e1', ponteiro('a'), ponteiro('b'));
    expect(banco.docs.get('produtos/k1')?.componentesKitKeys).toEqual(['c']);
    expect(banco.docs.get('produtos/k2')?.componentesKitKeys).toEqual(['c']);
  });

  it('leaves kits alone when the pointer has since been cleared', async () => {
    usar({ 'produtos/pai': ponteiro(null), 'produtos/k1': kit('a') });
    await entregar('e1', ponteiro('a'), ponteiro('b'));
    expect(banco.docs.get('produtos/k1')?.componentesKitKeys).toEqual(['a']);
  });
});
