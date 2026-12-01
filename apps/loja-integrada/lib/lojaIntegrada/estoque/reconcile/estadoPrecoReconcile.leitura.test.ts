/**
 * `estadoPrecoReconcile.ts`, the store read's state (master plan step 13, PR 13-f2): the cursor,
 * the two lists, the memory as read, the root's bytes without the lists (an EQUALITY with the root
 * as stored), and the read-only buckets — never through the load that replaces a bucket of another
 * run. A root the store read never touched writes exactly what it wrote before. Against
 * `testing/fakeDb.ts`; invented ids and prices only.
 */
import { describe, expect, it } from 'vitest';
import {
  type CandidatoPrecoLi,
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  type ReconcileContaPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';
import { sincPrecoLojaIntegradaCollection } from '@delfrance/data/admin/collections';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { RUN_A, RUN_B } from '../../testing/reconcileEstoqueLi';
import { dbRastreadoLi } from '../../testing/reconcilePrecoLi';
import { bytesArmazenadosLi } from './bytesFirestoreLi';
import {
  type EstadoContaPrecoLi,
  carregarEstadosPrecoLi,
  lerBaldesPrecoLi,
} from './estadoPrecoReconcile';

const TABELAS = { normal: 'tab-n', promocional: null };
const raiz = (conta: string) => `sincPrecoLojaIntegrada/${conta}`;
const balde = (conta: string, id: string) => `${raiz(conta)}/snapshot/${id}`;
const baldeDe = (idLi: string): string => baldeSnapshotEstoqueLi(idLi) ?? 'x';

const v = (p: string, extra: Partial<EntradaSnapshotPrecoLi> = {}): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  ...extra,
});

const execucao = (execucaoId: string) => ({
  execucaoId,
  tabelas: TABELAS,
  amostras: {},
  contadores: {},
  candidatos: [],
  mantidos: [],
});

/** A price root of THIS run for `conta`, with `extra` root fields. */
function semearRaiz(db: FakeDb, conta: string, extra: Readonly<Record<string, unknown>> = {}) {
  db.seed(raiz(conta), { execucaoPreco: execucao(RUN_A), ...extra });
}

async function estado(
  db: FakeDb,
  baldes: 'todos' | 'nenhum' = 'nenhum',
  conta = 'C1',
): Promise<EstadoContaPrecoLi> {
  const e = (
    await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: conta }], { baldes })
  ).get(conta);
  if (e === undefined) throw new Error(`${conta} não carregada`);
  return e;
}

/** The data of the state's ROOT write, or `undefined` when none is pending. */
function dadosDaRaiz(e: EstadoContaPrecoLi): Readonly<Record<string, unknown>> | undefined {
  const [w] = e.escritasDaRaiz();
  return w === undefined || w.tipo === 'apagar' ? undefined : w.dados;
}

const cursor = (over: Partial<ReconcileContaPrecoLi> = {}): ReconcileContaPrecoLi => ({
  execucaoId: RUN_A,
  balde: 9,
  apos: '1001',
  lote: 50,
  iniciadoEmMs: 1_000,
  ...over,
});

/** `n` invented memory rows, ids from 10 000. */
const memoria = (n: number, deslocamento = 10_000): EnviadoPrecoLi[] =>
  Array.from({ length: n }, (_, k) => ({ i: String(deslocamento + k), h: '1111:0:2222:0', n: 1 }));

/** `n` invented candidates, ids from 20 000. */
const candidatos = (n: number): CandidatoPrecoLi[] =>
  Array.from({ length: n }, (_, k) => ({
    i: String(20_000 + k),
    p: `prod-${String(k)}`,
    d: k - 50,
    h: '3333:0:4444:5555',
  }));

describe('the cursor', () => {
  it('absent ⇒ null, and the root writes NO cursor until one is set; then the write names it', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    const e = await estado(db);
    expect(e.cursorPreco()).toBeNull();
    expect(e.escritasDaRaiz()).toEqual([]);
    e.definirCursorPreco(cursor());
    expect(e.cursorPreco()).toEqual(cursor());
    expect(dadosDaRaiz(e)?.reconcilePreco).toEqual(cursor());
  });

  it('a stored cursor of the run is read back; one off its schema reads as none', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1', { reconcilePreco: cursor() });
    semearRaiz(db, 'C2', { reconcilePreco: cursor({ lote: 101 }) });
    semearRaiz(db, 'C3', { reconcilePreco: cursor({ apos: '1002' }) });
    expect((await estado(db, 'nenhum', 'C1')).cursorPreco()).toEqual(cursor());
    expect((await estado(db, 'nenhum', 'C2')).cursorPreco()).toBeNull();
    // `apos` outside the cursor's bucket (1002 is bucket 10, not 9).
    expect((await estado(db, 'nenhum', 'C3')).cursorPreco()).toBeNull();
  });

  it('⚠️ NEAR-MISS: a STORED cursor the slice did not set is never rewritten — the root writes exactly what it wrote before the store read existed', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1', { reconcilePreco: cursor() });
    const e = await estado(db);
    e.contar('retidos');
    const dados = dadosDaRaiz(e);
    expect(Object.keys(dados ?? {})).toEqual(['execucaoPreco']);
    expect(dados).toEqual(
      sincPrecoLojaIntegradaCollection.parseMerge({ execucaoPreco: e.raiz.execucaoPreco }),
    );
  });

  it('the conta’s end clears the cursor (`null`), whatever this slice set', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    const e = await estado(db);
    e.definirCursorPreco(cursor());
    e.encerrar({
      execucaoId: RUN_A,
      iniciadoEmMs: 1_000,
      concluidoEmMs: 2_000,
      tabelas: TABELAS,
      contadores: {},
    });
    const dados = dadosDaRaiz(e);
    expect(dados?.reconcilePreco).toBeNull();
    expect(dados?.ultimoReconcilePreco).toMatchObject({ execucaoId: RUN_A });
  });

  it('a cursor off its schema is refused when set (a ZodError), nothing marked to write', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    const e = await estado(db);
    expect(() => {
      e.definirCursorPreco(cursor({ lote: 0 }));
    }).toThrow();
    expect(e.escritasDaRaiz()).toEqual([]);
  });
});

describe('the memory, as read', () => {
  it('absent or `null` ⇒ empty; the FIRST row of an id wins; one off its schema ⇒ ilegivel', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    semearRaiz(db, 'C2', { enviadosPreco: null });
    semearRaiz(db, 'C3', {
      enviadosPreco: [
        { i: '1001', h: '1111:0:2222:0', n: 1 },
        { i: '1001', h: '9999:0:9999:0', n: 2 },
        { i: '1002', h: '1111:0:2222:0', n: 2 },
      ],
    });
    semearRaiz(db, 'C4', { enviadosPreco: [{ i: '1001', h: 'x', n: 1 }] });
    expect((await estado(db, 'nenhum', 'C1')).memoriaPreco()).toEqual(new Map());
    expect((await estado(db, 'nenhum', 'C2')).memoriaPreco()).toEqual(new Map());
    const m = (await estado(db, 'nenhum', 'C3')).memoriaPreco();
    expect(m).not.toBe('ilegivel');
    expect(m === 'ilegivel' ? null : [...m.values()]).toEqual([
      { i: '1001', h: '1111:0:2222:0', n: 1 },
      { i: '1002', h: '1111:0:2222:0', n: 2 },
    ]);
    expect((await estado(db, 'nenhum', 'C4')).memoriaPreco()).toBe('ilegivel');
  });

  it('the memory is never written by the root (the write names only its own fields)', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1', { enviadosPreco: memoria(3) });
    const e = await estado(db);
    e.definirCursorPreco(cursor());
    e.definirListasPreco({ candidatos: candidatos(2), mantidos: memoria(1) });
    expect(Object.keys(dadosDaRaiz(e) ?? {}).sort()).toEqual(['execucaoPreco', 'reconcilePreco']);
  });
});

describe('the lists', () => {
  it('set whole and read back; a row off its schema is a ZodError', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    const e = await estado(db);
    e.definirListasPreco({ candidatos: candidatos(3), mantidos: memoria(2) });
    expect(e.candidatosPreco()).toEqual(candidatos(3));
    expect(e.mantidosPreco()).toEqual(memoria(2));
    expect(dadosDaRaiz(e)?.execucaoPreco).toMatchObject({
      candidatos: candidatos(3),
      mantidos: memoria(2),
    });
    expect(() => {
      e.definirListasPreco({
        candidatos: [{ i: '01', p: 'x', d: 1, h: '1:0:1:0' }],
        mantidos: [],
      });
    }).toThrow();
  });
});

describe('the root’s bytes without the lists — an EQUALITY with the root as stored', () => {
  it.each([0, 1, 1_000])(
    'with %i rows of each list, a stored memory of 500 rows and a cursor set: base + Σ rows === the root as stored',
    async (n) => {
      const db = new FakeDb();
      semearRaiz(db, 'C1', {
        enviadosPreco: memoria(500),
        ultimoReconcilePreco: {
          execucaoId: RUN_B,
          iniciadoEmMs: 1,
          concluidoEmMs: 2,
          tabelas: TABELAS,
          contadores: { pedidos: 3 },
        },
      });
      const e = await estado(db);
      e.contar('pedidos', 7);
      e.definirCursorPreco(cursor());
      const base = e.bytesDaRaizSemListasPreco();
      const c = candidatos(n);
      const m = memoria(n, 50_000);
      e.definirListasPreco({ candidatos: c, mantidos: m });
      const linhas = [...c, ...m].reduce((soma, r) => soma + bytesArmazenadosLi(r), 0);
      expect(base + linhas).toBe(e.bytesDaRaizPendente());
      // The base does not move with the lists.
      expect(e.bytesDaRaizSemListasPreco()).toBe(base);
    },
  );

  it('the row oracle: a candidate stores 51 + |i| + |p| + |h|, a memory row 48 + |i| + |h|', () => {
    const c: CandidatoPrecoLi = { i: '1001', p: 'prod-1', d: -12, h: '1111:0:2222:0' };
    const m: EnviadoPrecoLi = { i: '1001', h: '1111:0:2222:0', n: 2 };
    expect(bytesArmazenadosLi(c)).toBe(51 + 4 + 6 + 13);
    expect(bytesArmazenadosLi(m)).toBe(48 + 4 + 13);
  });

  it('measured whether or not anything is pending, and the end’s fields counted once set', async () => {
    const db = new FakeDb();
    semearRaiz(db, 'C1');
    const e = await estado(db);
    expect(e.bytesDaRaizPendente()).toBeNull();
    const antes = e.bytesDaRaizSemListasPreco();
    e.contar('x');
    expect(e.bytesDaRaizSemListasPreco()).toBe(e.bytesDaRaizPendente());
    expect(e.bytesDaRaizSemListasPreco()).toBeGreaterThan(antes);
    e.encerrar({
      execucaoId: RUN_A,
      iniciadoEmMs: 1,
      concluidoEmMs: 2,
      tabelas: TABELAS,
      contadores: { x: 1 },
    });
    expect(e.bytesDaRaizSemListasPreco()).toBe(e.bytesDaRaizPendente());
  });
});

describe('the read-only buckets', () => {
  /** Bucket `'09'` of THIS run (1001 → 9), bucket `'10'` of another run, `'11'` off its schema. */
  function semearBaldes(db: FakeDb): void {
    db.seed(balde('C1', '09'), { execucaoId: RUN_A, e: { '1001': v('p1') }, anteriores: {} });
    db.seed(balde('C1', '10'), { execucaoId: RUN_B, e: { '1002': v('p2') }, anteriores: {} });
    db.seed(balde('C1', '11'), { execucaoId: RUN_A, e: { '1003': { p: 'p3', f: 'zz' } } });
  }

  it('ONE getAll of exactly the ids asked; this run’s with its entries, any other (another run, off its schema, absent) with none — and NOTHING written', async () => {
    const fake = new FakeDb();
    semearBaldes(fake);
    const { db, getAlls } = dbRastreadoLi(fake);
    const lidos = await lerBaldesPrecoLi(db, 'C1', RUN_A, ['09', '10', '11', '12']);
    expect(getAlls).toEqual([
      {
        caminhos: ['09', '10', '11', '12'].map((id) => balde('C1', id)),
        mascara: null,
      },
    ]);
    expect(lidos.get('09')).toEqual({ id: '09', desteRun: true, e: new Map([['1001', v('p1')]]) });
    for (const id of ['10', '11', '12']) {
      expect(lidos.get(id)).toEqual({ id, desteRun: false, e: new Map() });
    }
    expect(fake.escritas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the 13-f1 load of the SAME bucket of another run DOES mark it to write (it replaces it) — the store read never uses it', async () => {
    const fake = new FakeDb();
    semearRaiz(fake, 'C1');
    semearBaldes(fake);
    const e = await estado(fake, 'todos');
    const caminhos = e.escritasDosBaldes().map((w) => w.ref.path);
    expect(caminhos).toContain(balde('C1', '10'));
    expect(caminhos).not.toContain(balde('C1', '09'));
  });

  it('an entry stored in a bucket its id does not belong to is NOT read from that bucket (else the cursor would jump to the id’s own bucket)', async () => {
    expect(baldeDe('1001')).toBe('09');
    expect(baldeDe('1002')).toBe('10');
    const fake = new FakeDb();
    fake.seed(balde('C1', '09'), {
      execucaoId: RUN_A,
      e: { '1001': v('p1'), '1002': v('p2') },
      anteriores: {},
    });
    const { db } = dbRastreadoLi(fake);
    const lidos = await lerBaldesPrecoLi(db, 'C1', RUN_A, ['09']);
    expect([...(lidos.get('09')?.e.keys() ?? [])]).toEqual(['1001']);
  });

  it('an empty list reads nothing', async () => {
    const fake = new FakeDb();
    const { db, getAlls } = dbRastreadoLi(fake);
    expect(await lerBaldesPrecoLi(db, 'C1', RUN_A, [])).toEqual(new Map());
    expect(getAlls).toEqual([]);
  });

  it('IN MEMORY first: a state loaded `todos` shows a target this slice set and has not written — ⚠️ NEAR-MISS: the stored bucket does not have it', async () => {
    const fake = new FakeDb();
    semearRaiz(fake, 'C1');
    semearBaldes(fake);
    const e = await estado(fake, 'todos');
    e.definirAlvo('1001', { c: 1111, q: null });
    expect(e.baldeDeLeituraPreco(baldeDe('1001'))).toEqual({
      id: '09',
      desteRun: true,
      e: new Map([['1001', v('p1', { a: { c: 1111, q: null } })]]),
    });
    // A bucket of another run, as the load replaced it: this run's, empty (what will be stored).
    expect(e.baldeDeLeituraPreco('10')).toEqual({ id: '10', desteRun: true, e: new Map() });
    const doFirestore = await lerBaldesPrecoLi(asDb(fake), 'C1', RUN_A, ['09']);
    expect(doFirestore.get('09')?.e.get('1001')?.a).toBeUndefined();
    // A state loaded without its buckets has no in-memory view.
    expect((await estado(fake, 'nenhum')).baldeDeLeituraPreco('09')).toBeUndefined();
  });
});
