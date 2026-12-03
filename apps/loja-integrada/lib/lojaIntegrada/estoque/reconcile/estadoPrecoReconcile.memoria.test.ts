/**
 * `estadoPrecoReconcile.ts`, the queue phase's state (master plan step 13, PR 13-f3; module
 * header, "The queue phase's state"): the memory rewrite (written only when it differs from the
 * array as STORED), its bytes as stored, its place in the list-bearing rule and in the
 * per-document cut, the in-transit flag, the `'nenhum'` → `'todos'` upgrade in place, and the
 * previous run's end as read. Against `testing/fakeDb.ts`; invented ids and keys only.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { RUN_A, RUN_B } from '../../testing/reconcileEstoqueLi';
import { bytesDoDocumentoLi } from './bytesFirestoreLi';
import {
  type EstadoContaPrecoLi,
  carregarEstadosPrecoLi,
  completarBaldesPrecoLi,
} from './estadoPrecoReconcile';

const TABELAS = { normal: 'tab-n', promocional: null };
const RAIZ = 'sincPrecoLojaIntegrada/C1';
const balde = (id: string) => `${RAIZ}/snapshot/${id}`;
const baldeDe = (idLi: string): string => baldeSnapshotEstoqueLi(idLi) ?? 'x';
const H1 = '1111:0:2222:0';
const H2 = '1111:0:2223:0';

const linha = (i: number, h = H1, n = 1): EnviadoPrecoLi => ({ i: String(i), h, n });
const v = (p: string, extra: Partial<EntradaSnapshotPrecoLi> = {}): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  ...extra,
});

function semearRaiz(db: FakeDb, extra: Readonly<Record<string, unknown>> = {}): void {
  db.seed(RAIZ, {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras: {},
      contadores: {},
      candidatos: [],
      mantidos: [],
    },
    ...extra,
  });
}

/** Every bucket of THIS run, `entradas` placed by id. */
function semearBaldes(db: FakeDb, entradas: Readonly<Record<string, EntradaSnapshotPrecoLi>>) {
  for (let n = 0; n < 32; n += 1) {
    const id = String(n).padStart(2, '0');
    const e = Object.fromEntries(Object.entries(entradas).filter(([i]) => baldeDe(i) === id));
    db.seed(balde(id), { execucaoId: RUN_A, e, anteriores: {} });
  }
}

async function estado(
  db: FakeDb,
  baldes: 'todos' | 'nenhum' = 'nenhum',
): Promise<EstadoContaPrecoLi> {
  const e = (
    await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: 'C1' }], { baldes })
  ).get('C1');
  if (e === undefined) throw new Error('C1 não carregada');
  return e;
}

/** The root's pending write's fields (`{}` with nothing pending). */
const dadosDaRaiz = (e: EstadoContaPrecoLi): Record<string, unknown> => {
  const [w] = e.escritasDaRaiz();
  return w !== undefined && w.tipo === 'gravar' ? { ...w.dados } : {};
};

describe('definirMemoriaPreco — written only when it differs from the array as STORED', () => {
  it('the same rows as stored ⇒ false, and the root’s write never names the memory', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001), linha(1002, H2, 2)] });
    const e = await estado(db);
    expect(e.definirMemoriaPreco([linha(1001), linha(1002, H2, 2)])).toBe(false);
    expect(e.escritasDaRaiz()).toEqual([]);
    e.contar('x');
    expect(Object.hasOwn(dadosDaRaiz(e), 'enviadosPreco')).toBe(false);
  });

  it('rows that differ ⇒ true, and the write names the memory WHOLE, sorted by numeric id', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const e = await estado(db);
    expect(e.definirMemoriaPreco([linha(10025), linha(9993, H2, 2)])).toBe(true);
    expect(dadosDaRaiz(e).enviadosPreco).toEqual([linha(9993, H2, 2), linha(10025)]);
    expect([...(e.memoriaPreco() as ReadonlyMap<string, EnviadoPrecoLi>).keys()]).toEqual([
      '10025',
      '9993',
    ]);
  });

  it('⚠️ NEAR-MISS: the identical rows in ANOTHER stored order are written once, sorted', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1002), linha(1001)] });
    const e = await estado(db);
    expect(e.definirMemoriaPreco([linha(1001), linha(1002)])).toBe(true);
    expect(e.escritasDaRaiz()).toHaveLength(1);
    expect(dadosDaRaiz(e).enviadosPreco).toEqual([linha(1001), linha(1002)]);
  });

  it('a field absent reads as an empty array: setting none writes nothing, setting a row writes it', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    const e = await estado(db);
    expect(e.definirMemoriaPreco([])).toBe(false);
    expect(e.escritasDaRaiz()).toEqual([]);
    expect(e.definirMemoriaPreco([linha(1001)])).toBe(true);
    expect(dadosDaRaiz(e).enviadosPreco).toEqual([linha(1001)]);
  });

  it('an UNREADABLE stored memory ⇒ always written, even empty: the rewrite repairs it', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: 'não é uma lista' });
    const e = await estado(db);
    expect(e.memoriaPreco()).toBe('ilegivel');
    expect(e.definirMemoriaPreco([])).toBe(true);
    expect(dadosDaRaiz(e).enviadosPreco).toEqual([]);
  });

  it('back to the stored rows within the slice ⇒ the write no longer names the memory', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const e = await estado(db);
    e.definirMemoriaPreco([linha(1002)]);
    expect(e.definirMemoriaPreco([linha(1001)])).toBe(false);
    expect(Object.hasOwn(dadosDaRaiz(e), 'enviadosPreco')).toBe(false);
  });

  it('an id twice ⇒ RangeError (a coding bug); a row off its schema ⇒ ZodError; nothing set', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const e = await estado(db);
    expect(() => e.definirMemoriaPreco([linha(1002), linha(1002, H2)])).toThrow(RangeError);
    expect(() => e.definirMemoriaPreco([{ i: '01', h: H1, n: 1 }])).toThrow(
      expect.objectContaining({ name: 'ZodError' }),
    );
    expect(e.escritasDaRaiz()).toEqual([]);
  });

  it('after the write landed (gravado), the stored array is the written one', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const e = await estado(db);
    e.definirMemoriaPreco([linha(1002)]);
    e.gravado(new Map());
    expect(e.escritasDaRaiz()).toEqual([]);
    expect(e.definirMemoriaPreco([linha(1002)])).toBe(false);
    expect(e.escritasDaRaiz()).toEqual([]);
  });
});

describe('the root’s bytes with a rewritten memory — an EQUALITY with the root as stored', () => {
  it.each([
    ['grows', [linha(1001), linha(1002), linha(1003), linha(1004)]],
    ['shrinks', [linha(1001)]],
    ['empties', []],
  ] as const)(
    'the memory %s: bytesDaRaizPendente === the document once the write lands',
    async (_n, nova) => {
      const db = new FakeDb();
      semearRaiz(db, {
        enviadosPreco: [linha(1001), linha(1002, H2, 2)],
        reconcilePreco: null,
      });
      const e = await estado(db);
      e.contar('filaIniciada');
      e.definirMemoriaPreco(nova);
      const previsto = e.bytesDaRaizPendente();
      const [w] = e.escritasDaRaiz();
      if (w === undefined || w.tipo !== 'gravar') throw new Error('sem escrita da raiz');
      await w.ref.update(w.dados);
      const armazenado = db.ler(RAIZ);
      if (armazenado === undefined) throw new Error('raiz ausente');
      expect(armazenado.enviadosPreco).toEqual([...nova]);
      expect(previsto).toBe(bytesDoDocumentoLi(RAIZ, armazenado));
    },
  );
});

describe('temListasPreco / temMemoriaPreco', () => {
  it('a rewritten memory holding a row is a list — ⚠️ NEAR-MISS: the same memory clean is not; a rewritten EMPTY one is not', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const limpa = await estado(db);
    expect(limpa.temListasPreco()).toBe(false);
    expect(limpa.temMemoriaPreco()).toBe(true);

    const suja = await estado(db);
    suja.definirMemoriaPreco([linha(1002)]);
    expect(suja.temListasPreco()).toBe(true);

    const vazia = await estado(db);
    vazia.definirMemoriaPreco([]);
    expect(vazia.temListasPreco()).toBe(false);
    expect(vazia.temMemoriaPreco()).toBe(false);
  });

  it('temMemoriaPreco: none ⇒ false; an unreadable memory ⇒ true (its size is unknown)', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    expect((await estado(db)).temMemoriaPreco()).toBe(false);
    const ilegivel = new FakeDb();
    semearRaiz(ilegivel, { enviadosPreco: [{ i: 'x' }] });
    expect((await estado(ilegivel)).temMemoriaPreco()).toBe(true);
  });
});

describe('conterRaizPendente — the rewritten memory goes before the root write', () => {
  it('a root past the bound only by its rewritten memory: the memory is dropped (the stored one stands), the root still writes', async () => {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [linha(1001)] });
    const e = await estado(db);
    e.contar('filaIniciada');
    const semMemoria = e.bytesDaRaizPendente() ?? 0;
    e.definirMemoriaPreco(Array.from({ length: 50 }, (_, k) => linha(2000 + k)));
    expect(e.bytesDaRaizPendente()).toBeGreaterThan(semMemoria);
    e.conterRaizPendente(semMemoria);
    expect(e.escritasDaRaiz()).toHaveLength(1);
    expect(Object.hasOwn(dadosDaRaiz(e), 'enviadosPreco')).toBe(false);
    expect(e.bytesDaRaizPendente()).toBe(semMemoria);
    // The memory in memory is the stored one again.
    expect([...(e.memoriaPreco() as ReadonlyMap<string, EnviadoPrecoLi>).values()]).toEqual([
      linha(1001),
    ]);
  });

  it('⚠️ NEAR-MISS: under the bound nothing is cut', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    const e = await estado(db);
    e.definirMemoriaPreco([linha(2001), linha(2002)]);
    const bytes = e.bytesDaRaizPendente() ?? 0;
    e.conterRaizPendente(bytes);
    expect(dadosDaRaiz(e).enviadosPreco).toEqual([linha(2001), linha(2002)]);
  });
});

describe('marcarEmTransitoPreco', () => {
  it('flags a `v` entry and marks EXACTLY its bucket to be written', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, { '1001': v('p1'), '1002': v('p2') });
    const e = await estado(db, 'todos');
    e.marcarEmTransitoPreco('1001');
    expect(e.escritasDosBaldes().map((w) => w.ref.path)).toEqual([balde(baldeDe('1001'))]);
    expect(e.entrada('1001')).toEqual(v('p1', { t: true }));
    expect(e.entrada('1002')).toEqual(v('p2'));
  });

  it('⚠️ NEAR-MISS: an entry already flagged marks no bucket', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, { '1001': v('p1', { t: true }) });
    const e = await estado(db, 'todos');
    e.marcarEmTransitoPreco('1001');
    expect(e.escritasDosBaldes()).toEqual([]);
  });

  it('an entry that is not `v`, or none ⇒ RangeError', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, { '1001': { p: 'p1', f: FLAG_ENTRADA_PRECO_LI.pai } });
    const e = await estado(db, 'todos');
    expect(() => e.marcarEmTransitoPreco('1001')).toThrow(RangeError);
    expect(() => e.marcarEmTransitoPreco('1002')).toThrow(RangeError);
  });
});

describe('completarBaldesPrecoLi — the upgrade in place', () => {
  it('a state loaded without buckets: ONE getAll of the 32; then 0 (already held)', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, { '1001': v('p1', { a: { c: 1111, q: null } }) });
    const e = await estado(db);
    expect(e.baldes.size).toBe(0);
    const getAll = vi.spyOn(db, 'getAll');
    expect(await completarBaldesPrecoLi(asDb(db), e, RUN_A)).toBe(32);
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]).toHaveLength(32);
    expect(e.comBaldes).toBe(true);
    expect(e.entrada('1001')).toEqual(v('p1', { a: { c: 1111, q: null } }));
    expect(e.escritasDosBaldes()).toEqual([]);
    expect(await completarBaldesPrecoLi(asDb(db), e, RUN_A)).toBe(0);
    expect(getAll).toHaveBeenCalledTimes(1);
  });

  it('another run’s bucket is replaced and marked to be written — the `todos` loader’s rule', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, {});
    db.seed(balde('09'), {
      execucaoId: RUN_B,
      e: { '1001': v('p1', { a: { c: 1111, q: null } }) },
    });
    const e = await estado(db);
    await completarBaldesPrecoLi(asDb(db), e, RUN_A);
    expect(e.escritasDosBaldes().map((w) => w.ref.path)).toEqual([balde('09')]);
    expect(e.entrada('1001')).toBeUndefined();
  });

  it('`nenhum` then upgraded EQUALS a state loaded `todos`: entries, carries and pending writes', async () => {
    const semear = (db: FakeDb) => {
      semearRaiz(db);
      semearBaldes(db, { '1001': v('p1', { a: { c: 1111, q: null }, ap: { c: 999, q: null } }) });
      db.seed(balde('10'), {
        execucaoId: RUN_B,
        e: { '1002': v('p2', { a: { c: 2222, q: null }, t: true }) },
      });
    };
    const a = new FakeDb();
    semear(a);
    const b = new FakeDb();
    semear(b);
    const upgraded = await estado(a);
    await completarBaldesPrecoLi(asDb(a), upgraded, RUN_A);
    const todos = await estado(b, 'todos');
    expect([...upgraded.entradas()]).toEqual([...todos.entradas()]);
    const w = (e: EstadoContaPrecoLi) =>
      e.escritasDosBaldes().map((x) => [x.ref.path, x.tipo === 'gravar' ? x.dados : null]);
    expect(w(upgraded)).toEqual(w(todos));
  });

  it('a state that holds its buckets cannot have others installed over them', async () => {
    const db = new FakeDb();
    semearRaiz(db);
    semearBaldes(db, {});
    const e = await estado(db, 'todos');
    expect(() => e.instalarBaldesPrecoLi(new Map(e.baldes))).toThrow(RangeError);
  });
});

describe('fimAnteriorPreco — the previous run’s end as read', () => {
  const fim = (execucaoId: string) => ({
    execucaoId,
    iniciadoEmMs: 1,
    concluidoEmMs: 2,
    tabelas: TABELAS,
    contadores: { pedidos: 3 },
  });

  it('another run’s stored end is read', async () => {
    const db = new FakeDb();
    semearRaiz(db, { ultimoReconcilePreco: fim(RUN_B) });
    expect((await estado(db)).fimAnteriorPreco()).toEqual(fim(RUN_B));
  });

  it.each([
    ['absent', {}],
    ['null', { ultimoReconcilePreco: null }],
    ['off its schema', { ultimoReconcilePreco: { execucaoId: RUN_B } }],
    ['THIS run’s', { ultimoReconcilePreco: fim(RUN_A) }],
  ] as const)('%s ⇒ null', async (_n, extra) => {
    const db = new FakeDb();
    semearRaiz(db, extra);
    expect((await estado(db)).fimAnteriorPreco()).toBeNull();
  });
});
