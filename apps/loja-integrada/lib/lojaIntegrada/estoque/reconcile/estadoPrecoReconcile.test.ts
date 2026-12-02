/**
 * `estadoPrecoReconcile.ts` (master plan step 13, PR 13-f1): the per-conta price state of one
 * slice — which contas are priced, the replace at load and its carry (`anteriores`), the entry
 * precedence, what the state writes back, the commit's price share and one document's bound in
 * bytes (the root measured as stored), a bucket written again by a retry, and the conta's end
 * counting what is counted after it. Against `testing/fakeDb.ts`; invented ids and prices.
 */
import { describe, expect, it } from 'vitest';
import { type EntradaSnapshotPrecoLi, FLAG_ENTRADA_PRECO_LI } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { RUN_A, RUN_B } from '../../testing/reconcileEstoqueLi';
import { dbRastreadoLi } from '../../testing/reconcilePrecoLi';
import { bytesArmazenadosLi, bytesDosCamposLi } from './bytesFirestoreLi';
import {
  DOCUMENTO_RAIZ_PRECO_LI,
  type DocumentoPendentePrecoLi,
  type EstadoContaPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  bytesDaEscritaPrecoLi,
  carregarEstadosPrecoLi,
  conterBytesDoLotePrecoLi,
  conterDocumentosPrecoLi,
  mesclarEntradaPrecoLi,
} from './estadoPrecoReconcile';

const TABELAS = { normal: 'tab-n', promocional: null };
const raiz = (conta: string) => `sincPrecoLojaIntegrada/${conta}`;
const balde = (conta: string, id: string) => `${raiz(conta)}/snapshot/${id}`;

const v = (p: string, extra: Partial<EntradaSnapshotPrecoLi> = {}): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  ...extra,
});

/** A price root of `execucaoId` for `conta`, and (when given) bucket contents. */
function semear(
  db: FakeDb,
  conta: string,
  execucaoId: string,
  baldes: Readonly<Record<string, unknown>> = {},
): void {
  db.seed(raiz(conta), {
    execucaoPreco: {
      execucaoId,
      tabelas: TABELAS,
      amostras: {},
      contadores: {},
      candidatos: [],
      mantidos: [],
    },
  });
  for (const [id, dados] of Object.entries(baldes)) db.seed(balde(conta, id), dados as never);
}

async function carregar(
  db: FakeDb,
  contas: readonly string[] = ['C1'],
  baldes: 'todos' | 'nenhum' = 'todos',
): Promise<Map<string, EstadoContaPrecoLi>> {
  return carregarEstadosPrecoLi(
    asDb(db),
    RUN_A,
    contas.map((contaId, idx) => ({ idx, contaId })),
    { baldes },
  );
}

/** The data of the state's write of `caminho` (whole fields), or `undefined`. */
function dadosEm(
  e: EstadoContaPrecoLi,
  caminho: string,
): Readonly<Record<string, unknown>> | undefined {
  const w = e.escritas().find((x) => x.ref.path === caminho);
  return w === undefined || w.tipo === 'apagar' ? undefined : w.dados;
}

async function estadoDeC1(db: FakeDb): Promise<EstadoContaPrecoLi> {
  const e = (await carregar(db)).get('C1');
  if (e === undefined) throw new Error('C1 não carregada');
  return e;
}

describe('mesclarEntradaPrecoLi — which entry wins', () => {
  it('EQUAL: the same produto again ⇒ the new entry (a re-evaluation), no duplicate', () => {
    expect(mesclarEntradaPrecoLi(v('p1', { n: 1111 }), v('p1', { n: 2222 }))).toEqual({
      entrada: v('p1', { n: 2222 }),
      novoDuplicado: false,
    });
    expect(mesclarEntradaPrecoLi(undefined, v('p1'))).toEqual({
      entrada: v('p1'),
      novoDuplicado: false,
    });
  });

  it('DISTINCT: another produto ⇒ `dup` of the FIRST, a new duplicate — from any flag; a `dup` stays `dup`', () => {
    expect(mesclarEntradaPrecoLi(v('p1'), v('p2'))).toEqual({
      entrada: { p: 'p1', f: 'dup' },
      novoDuplicado: true,
    });
    expect(mesclarEntradaPrecoLi({ p: 'p1', f: 'pai' }, v('p2'))).toEqual({
      entrada: { p: 'p1', f: 'dup' },
      novoDuplicado: true,
    });
    expect(mesclarEntradaPrecoLi({ p: 'p1', f: 'dup' }, v('p3'))).toEqual({
      entrada: { p: 'p1', f: 'dup' },
      novoDuplicado: false,
    });
  });
});

describe('the load — which contas are priced', () => {
  it('a root of THIS run ⇒ priced, with its tabelas; another run’s, one off its schema, or none ⇒ absent', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    semear(db, 'C2', RUN_B);
    db.seed(raiz('C3'), { execucaoPreco: { execucaoId: RUN_A } });
    const estados = await carregar(db, ['C1', 'C2', 'C3', 'C4']);
    expect([...estados.keys()]).toEqual(['C1']);
    expect(estados.get('C1')?.conta).toEqual({ idx: 0, contaId: 'C1', tabelas: TABELAS });
  });

  it('`todos` = ONE getAll of the roots, then ONE of the 32 buckets of the PRICED contas only; `nenhum` = the roots alone', async () => {
    const fake = new FakeDb();
    semear(fake, 'C1', RUN_A);
    semear(fake, 'C2', RUN_B);
    const { db, getAlls } = dbRastreadoLi(fake);
    const contas = [
      { idx: 0, contaId: 'C1' },
      { idx: 1, contaId: 'C2' },
    ];
    const estados = await carregarEstadosPrecoLi(db, RUN_A, contas, { baldes: 'todos' });
    expect(getAlls.map((g) => g.caminhos)).toEqual([
      [raiz('C1'), raiz('C2')],
      Array.from({ length: 32 }, (_, b) => balde('C1', String(b).padStart(2, '0'))),
    ]);
    expect(estados.get('C1')?.comBaldes).toBe(true);
    const so = getAlls.length;
    const raizes = await carregarEstadosPrecoLi(db, RUN_A, contas, { baldes: 'nenhum' });
    expect(getAlls.slice(so).map((g) => g.caminhos)).toEqual([[raiz('C1'), raiz('C2')]]);
    expect(raizes.get('C1')?.comBaldes).toBe(false);
    // No read at all for no conta, and none of the buckets when no conta is priced.
    const vazio = getAlls.length;
    await carregarEstadosPrecoLi(db, RUN_A, [], { baldes: 'todos' });
    await carregarEstadosPrecoLi(db, RUN_A, [{ idx: 0, contaId: 'C2' }], { baldes: 'todos' });
    expect(getAlls.slice(vazio).map((g) => g.caminhos)).toEqual([[raiz('C2')]]);
  });
});

describe('a bucket of another run is REPLACED at load, carrying `a`/`t` into `anteriores`', () => {
  it('another run’s bucket ⇒ `e` empty, every VALID entry’s `a` and `t` carried (absent keys omitted), marked to be written', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_B,
        e: {
          '7': v('p7', { a: { c: 1111, q: null } }),
          '39': v('p39', { t: true }),
          '71': v('p71', { a: { r: 'sem-preco' }, t: true }),
          '103': v('p103'),
          '135': { p: 'p135', f: 'pai' },
        },
      },
    });
    const e = await estadoDeC1(db);
    expect([...e.entradasDoBalde('07')]).toEqual([]);
    expect(dadosEm(e, balde('C1', '07'))).toEqual({
      execucaoId: RUN_A,
      e: {},
      anteriores: {
        '39': { tp: true },
        '7': { ap: { c: 1111, q: null } },
        '71': { ap: { r: 'sem-preco' }, tp: true },
      },
    });
  });

  it('this run’s bucket ⇒ kept as it is, not written; NEAR-MISS: a bucket off its schema ⇒ replaced with NOTHING carried', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_A,
        e: { '7': v('p7', { n: 1111 }) },
        anteriores: { '39': { tp: true } },
      },
      // Off its schema (a 0 reading) beside a VALID entry that does carry a target: nothing of
      // either is carried.
      '08': {
        execucaoId: RUN_B,
        e: { '8': { p: 'p8', f: 'v', n: 0 }, '40': v('p40', { a: { c: 1111, q: null }, t: true }) },
      },
    });
    const e = await estadoDeC1(db);
    expect(e.entrada('7')).toEqual(v('p7', { n: 1111 }));
    const caminhos = e.escritas().map((x) => x.ref.path);
    expect(caminhos).not.toContain(balde('C1', '07'));
    expect(dadosEm(e, balde('C1', '08'))).toEqual({
      execucaoId: RUN_A,
      e: {},
      anteriores: {},
    });
  });

  it('from a run that never priced an id (no `a`), its carried `ap` / `tp`; for an id it never re-wrote, its bucket’s own carry — NEAR-MISS: a priced entry’s old `tp` does not stick', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_B,
        e: {
          // Re-written by that run, which ended before its parents unit: the carry it took.
          '7': v('p7', { n: 2222, ap: { c: 1111, q: null }, tp: true }),
          // Priced by that run: ITS target; the deferral before it is not carried again.
          '39': v('p39', { a: { c: 3333, q: null }, ap: { c: 1111, q: null }, tp: true }),
          // A non-valid entry carries nothing, its own carry included.
          '71': { p: 'p71', f: 'pai' },
        },
        anteriores: {
          // Never re-written by that run: what its bucket still carried.
          '103': { ap: { c: 4444, q: 999 } },
          '71': { ap: { c: 5555, q: null } },
        },
      },
    });
    const e = await estadoDeC1(db);
    expect(dadosEm(e, balde('C1', '07'))?.anteriores).toEqual({
      '103': { ap: { c: 4444, q: 999 } },
      '39': { ap: { c: 3333, q: null } },
      '7': { ap: { c: 1111, q: null }, tp: true },
    });
  });

  it('one unfinished run between two never drops the carry: R1 prices, R2 faults on the conta, R3 still carries R1’s target', async () => {
    const R3 = 'estoque-reconcile-20270117';
    const db = new FakeDb();
    // R1 (RUN_B) finished: its targets stand in the bucket.
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_B,
        e: {
          '7': v('p7', { a: { c: 1111, q: null } }),
          '39': v('p39', { a: { c: 2222, q: null } }),
        },
      },
    });
    // R2 (RUN_A) re-writes id 7 and faults before its parents unit: no target of its own.
    const r2 = await estadoDeC1(db);
    r2.aplicar('7', v('p7', { n: 3333 }));
    for (const w of r2.escritas()) {
      if (w.tipo === 'gravar') db.seed(w.ref.path, { ...(db.ler(w.ref.path) ?? {}), ...w.dados });
    }
    // R3 loads R2's bucket.
    db.seed(raiz('C1'), {
      execucaoPreco: {
        execucaoId: R3,
        tabelas: TABELAS,
        amostras: {},
        contadores: {},
        candidatos: [],
        mantidos: [],
      },
    });
    const r3 = (
      await carregarEstadosPrecoLi(asDb(db), R3, [{ idx: 0, contaId: 'C1' }], { baldes: 'todos' })
    ).get('C1');
    if (r3 === undefined) throw new Error('C1 não carregada por R3');
    expect(dadosEm(r3, balde('C1', '07'))?.anteriores).toEqual({
      '39': { ap: { c: 2222, q: null } },
      '7': { ap: { c: 1111, q: null } },
    });
  });

  it('an ABSENT bucket ⇒ written too: the first ERP slice writes all 32', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const e = await estadoDeC1(db);
    expect(e.escritas()).toHaveLength(32);
    expect(e.escritas().every((x) => x.tipo === 'gravar' && x.versao === null)).toBe(true);
  });
});

describe('aplicar — the carry is consumed by the id it belongs to', () => {
  async function comAnteriores(): Promise<EstadoContaPrecoLi> {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_B,
        e: {
          '7': v('p7', { a: { c: 1111, q: null }, t: true }),
          '39': v('p39', { a: { c: 2222, q: 999 } }),
        },
      },
    });
    return estadoDeC1(db);
  }

  it('a re-written `v` takes `ap` / `tp` and REMOVES its key; NEAR-MISS: another id’s `v` leaves the key', async () => {
    const e = await comAnteriores();
    e.aplicar('7', v('p7', { n: 3333 }));
    expect(e.entrada('7')).toEqual(v('p7', { n: 3333, ap: { c: 1111, q: null }, tp: true }));
    const dados = dadosEm(e, balde('C1', '07'));
    expect(dados?.anteriores).toEqual({ '39': { ap: { c: 2222, q: 999 } } });
  });

  it('a non-`v` entry carries nothing and leaves the key', async () => {
    const e = await comAnteriores();
    e.aplicar('7', { p: 'p7', f: FLAG_ENTRADA_PRECO_LI.pai });
    expect(e.entrada('7')).toEqual({ p: 'p7', f: 'pai' });
    expect(dadosEm(e, balde('C1', '07'))?.anteriores).toEqual({
      '39': { ap: { c: 2222, q: 999 } },
      '7': { ap: { c: 1111, q: null }, tp: true },
    });
  });

  it('the SAME produto re-evaluated on a later page keeps the `ap` / `tp` it took; it is no duplicate', async () => {
    const e = await comAnteriores();
    expect(e.aplicar('7', v('p7', { n: 3333 }))).toBe(false);
    expect(e.aplicar('7', v('p7', { n: 4444 }))).toBe(false);
    expect(e.entrada('7')).toEqual(v('p7', { n: 4444, ap: { c: 1111, q: null }, tp: true }));
    expect(e.contador('duplicados')).toBe(0);
  });

  it('two produtos on one store id ⇒ `dup` (counted once); a third adds nothing', async () => {
    const e = await comAnteriores();
    e.aplicar('71', v('pa'));
    expect(e.aplicar('71', v('pb'))).toBe(true);
    expect(e.aplicar('71', v('pc'))).toBe(false);
    expect(e.entrada('71')).toEqual({ p: 'pa', f: 'dup' });
    expect(e.contador('duplicados')).toBe(1);
  });

  it('`anteriores` is ALWAYS written whole — an emptied one as `{}`, and `limparAnteriores` empties every bucket', async () => {
    const e = await comAnteriores();
    e.aplicar('7', v('p7'));
    e.aplicar('39', v('p39'));
    expect(dadosEm(e, balde('C1', '07'))?.anteriores).toEqual({});
    const outro = await comAnteriores();
    outro.limparAnteriores();
    expect(dadosEm(outro, balde('C1', '07'))?.anteriores).toEqual({});
  });
});

describe('counters, samples, targets and the write back', () => {
  it('counters and samples live in the conta’s root (`execucaoPreco`), deduplicated and capped', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const e = await estadoDeC1(db);
    e.contar('validos', 2);
    e.contar('validos');
    e.contar('nada', 0);
    e.amostrar('retido', ['p2', 'p1', 'p2']);
    expect(dadosEm(e, raiz('C1'))).toMatchObject({
      execucaoPreco: { contadores: { validos: 3 }, amostras: { retido: ['p2', 'p1'] } },
    });
    expect(e.amostra('retido')).toEqual(['p1', 'p2']);
  });

  it('definirAlvo only on a valid entry (a RangeError otherwise); encerrar writes the end and clears the cursor', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const e = await estadoDeC1(db);
    e.aplicar('7', v('p7', { n: 1111 }));
    e.aplicar('8', { p: 'p8', f: FLAG_ENTRADA_PRECO_LI.naoSuportado });
    e.definirAlvo('7', { c: 1111, q: null });
    expect(e.entrada('7')?.a).toEqual({ c: 1111, q: null });
    expect(() => {
      e.definirAlvo('8', { c: 1, q: null });
    }).toThrow(RangeError);
    e.encerrar({
      execucaoId: RUN_A,
      iniciadoEmMs: 1,
      concluidoEmMs: 2,
      tabelas: TABELAS,
      contadores: { validos: 1 },
    });
    expect(dadosEm(e, raiz('C1'))).toMatchObject({
      reconcilePreco: null,
      ultimoReconcilePreco: { execucaoId: RUN_A, tabelas: TABELAS, contadores: { validos: 1 } },
    });
  });

  it('`contar(nome, 0)` adds no key and dirties nothing: a slice that only counts zeros writes no price document', async () => {
    const db = new FakeDb();
    db.seed(raiz('C1'), {
      execucaoPreco: {
        execucaoId: RUN_A,
        tabelas: TABELAS,
        amostras: {},
        contadores: { validos: 2 },
        candidatos: [],
        mantidos: [],
      },
    });
    const e = (await carregar(db, ['C1'], 'nenhum')).get('C1');
    if (e === undefined) throw new Error('C1 não carregada');
    e.contar('paisAusentes', 0);
    expect(e.raiz.execucaoPreco.contadores).toEqual({ validos: 2 });
    expect(e.escritas()).toEqual([]);
  });

  it('after the batch lands nothing is left to write, and the next write is under the new stamp', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const e = await estadoDeC1(db);
    e.contar('validos');
    const escritas = e.escritas();
    expect(escritas.length).toBeGreaterThan(0);
    const carimbo = db.seed('qualquer/coisa', {});
    e.gravado(new Map(escritas.map((x) => [x.ref.path, carimbo as never])));
    expect(e.escritas()).toEqual([]);
    e.contar('validos');
    const [proxima] = e.escritas();
    expect(proxima?.tipo === 'gravar' ? proxima.versao : null).toBe(carimbo);
  });
});

describe('the commit’s bytes — Firestore’s storage formula, and the price share of one commit', () => {
  it('bytesArmazenadosLi: null and a boolean 1, a number 8, a string UTF-8 + 1, an array its elements, a map its keys and values PLUS its own 32', () => {
    expect(bytesArmazenadosLi(null)).toBe(1);
    expect(bytesArmazenadosLi(true)).toBe(1);
    expect(bytesArmazenadosLi(1111)).toBe(8);
    expect(bytesArmazenadosLi(0.5)).toBe(8);
    expect(bytesArmazenadosLi('ab')).toBe(3);
    // Multi-byte text counts its UTF-8 bytes, never its length.
    expect(bytesArmazenadosLi('é')).toBe(3);
    expect(bytesArmazenadosLi([1, 'a'])).toBe(10);
    expect(bytesArmazenadosLi({ p: 'p7', f: 'v', n: 2222 })).toBe(2 + 3 + 2 + 2 + 2 + 8 + 32);
    expect(bytesArmazenadosLi({ a: { c: 1, q: null } })).toBe(2 + (2 + 8 + 2 + 1 + 32) + 32);
    expect(bytesArmazenadosLi(undefined)).toBe(0);
  });

  it('bytesDaEscritaPrecoLi: the whole document — its name (each segment + 1, plus 16), the fixed 32 ONCE and its fields, each map inside with its own 32 (by hand: 344)', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const e = await estadoDeC1(db);
    e.contar('validos');
    const w = e.escritas().find((x) => x.ref.path === raiz('C1'));
    if (w === undefined || w.tipo === 'apagar') throw new Error('sem escrita da raiz');
    // The name: 'sincPrecoLojaIntegrada' 23, 'C1' 3, plus 16.
    const nome = 23 + 3 + 16;
    // `execucaoPreco` (14) and its map: `execucaoId` 11 + RUN_A (26 + 1); `tabelas` 8 + the map
    // { `normal` 7 + 'tab-n' 6, `promocional` 12 + null 1, + 32 }; `amostras` 9 + {} 32;
    // `contadores` 11 + { `validos` 8 + 8, + 32 }; `candidatos` 11 + [] 0; `mantidos` 9 + [] 0;
    // and the map's own 32.
    const execucaoPreco =
      14 + (11 + 27 + (8 + (13 + 13 + 32)) + (9 + 32) + (11 + (16 + 32)) + 11 + 9 + 32);
    expect(RUN_A).toHaveLength(26);
    expect(execucaoPreco).toBe(270);
    expect(bytesDaEscritaPrecoLi(w)).toBe(nome + execucaoPreco + 32);
    expect(bytesDaEscritaPrecoLi(w)).toBe(344);
  });

  it('conterBytesDoLotePrecoLi: in run order, EXACTLY the budget fits; one byte under drops the conta that passes it, whose root still counts', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    semear(db, 'C2', RUN_A);
    const estados = await carregar(db, ['C1', 'C2']);
    const c1 = estados.get('C1');
    const c2 = estados.get('C2');
    if (c1 === undefined || c2 === undefined) throw new Error('contas não carregadas');
    c1.contar('validos');
    c2.contar('validos');
    const total = c1.bytesPendentes() + c2.bytesPendentes();
    const fora: string[] = [];
    const descartar = (e: EstadoContaPrecoLi): void => {
      fora.push(e.conta.contaId);
      e.descartarBaldesPendentes();
    };
    // Handed C2 first: the RUN's order (C1 at 0, C2 at 1) decides, never the iterable's.
    conterBytesDoLotePrecoLi([c2, c1], total, descartar);
    expect(fora).toEqual([]);
    conterBytesDoLotePrecoLi([c2, c1], total - 1, descartar);
    expect(fora).toEqual(['C2']);
    // C2 kept its root only: the 32 buckets are no longer written this slice.
    expect(c2.escritas().map((x) => x.ref.path)).toEqual([raiz('C2')]);
    expect(c1.escritas()).toHaveLength(33);
  });
});

describe('ONE document’s bound — conterDocumentosPrecoLi (Firestore’s 1 MiB per document)', () => {
  it('900 000 bytes: the root schema’s own bound, 148 576 under the 1 MiB document limit', () => {
    expect(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI).toBe(900_000);
    expect(1_048_576 - MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI).toBe(148_576);
  });

  /** C1 with ONE bucket (`'09'`: 1001, 1033 and 1065) larger than every other document, C2 with one entry. */
  async function duasContas(): Promise<{
    readonly c1: EstadoContaPrecoLi;
    readonly c2: EstadoContaPrecoLi;
  }> {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    semear(db, 'C2', RUN_A);
    const estados = await carregar(db, ['C1', 'C2']);
    const c1 = estados.get('C1');
    const c2 = estados.get('C2');
    if (c1 === undefined || c2 === undefined) throw new Error('contas não carregadas');
    for (const id of ['1001', '1033', '1065']) c1.aplicar(id, v(`p${id}`, { n: 1111, pr: 999 }));
    c2.aplicar('2001', v('p2001', { n: 2222 }));
    return { c1, c2 };
  }

  it('the LARGEST pending document by the storage formula: a bucket by its id, the root as `raiz`', async () => {
    const { c1 } = await duasContas();
    const w = c1.escritas().find((x) => x.ref.path === balde('C1', '09'));
    if (w === undefined) throw new Error('sem escrita do balde 09');
    expect(c1.maiorDocumentoPendente()).toEqual({
      documento: '09',
      bytes: bytesDaEscritaPrecoLi(w),
    });
    // The root is pending only once something changed it; a long sample makes it the largest.
    c1.amostrar('retido', [`p-${'x'.repeat(1400)}`]);
    const raizW = c1.escritasDaRaiz()[0];
    if (raizW === undefined) throw new Error('sem escrita da raiz');
    expect(c1.maiorDocumentoPendente()).toEqual({
      documento: DOCUMENTO_RAIZ_PRECO_LI,
      bytes: bytesDaEscritaPrecoLi(raizW),
    });
  });

  it('EXACTLY the bound fits; ONE byte under contains that conta alone: its buckets dropped, handed over with its largest document, its root still written', async () => {
    const { c1, c2 } = await duasContas();
    const maior = c1.maiorDocumentoPendente();
    if (maior === null) throw new Error('nada pendente');
    const vistos: [string, DocumentoPendentePrecoLi][] = [];
    const excedido = (e: EstadoContaPrecoLi, doc: DocumentoPendentePrecoLi): void => {
      vistos.push([e.conta.contaId, doc]);
      e.contar('armaFalhou');
    };
    conterDocumentosPrecoLi([c2, c1], maior.bytes, excedido);
    expect(vistos).toEqual([]);
    expect(c1.escritas()).toHaveLength(32);
    conterDocumentosPrecoLi([c2, c1], maior.bytes - 1, excedido);
    expect(vistos).toEqual([['C1', maior]]);
    // C1: the root alone (the counter the caller added), no bucket; C2 untouched.
    expect(c1.escritas().map((x) => x.ref.path)).toEqual([raiz('C1')]);
    expect(dadosEm(c1, raiz('C1'))).toMatchObject({
      execucaoPreco: { contadores: { armaFalhou: 1 } },
    });
    expect(c2.escritas()).toHaveLength(32);
  });

  it('in RUN order, whatever order the states come in', async () => {
    const { c1, c2 } = await duasContas();
    const vistos: string[] = [];
    conterDocumentosPrecoLi([c2, c1], 10, (e) => vistos.push(e.conta.contaId));
    expect(vistos).toEqual(['C1', 'C2']);
  });

  it('⚠️ the ROOT past the bound is cut to the run, its tabelas and its counters (the samples emptied) and still written; NEAR-MISS: a root exactly at the bound is written whole', async () => {
    const { c1 } = await duasContas();
    c1.contar('validos', 3);
    c1.amostrar(
      'retido',
      Array.from({ length: 40 }, (_, i) => `p${String(i)}-${'x'.repeat(1000)}`),
    );
    const raizW = c1.escritasDaRaiz()[0];
    if (raizW === undefined) throw new Error('sem escrita da raiz');
    const bytesRaiz = bytesDaEscritaPrecoLi(raizW);
    expect(c1.maiorDocumentoPendente()).toEqual({
      documento: DOCUMENTO_RAIZ_PRECO_LI,
      bytes: bytesRaiz,
    });

    const intacta = c1.escritasDaRaiz();
    conterDocumentosPrecoLi([c1], bytesRaiz, () => undefined);
    expect(c1.escritasDaRaiz()).toEqual(intacta);
    expect(c1.escritasDosBaldes()).toHaveLength(32);

    const vistos: DocumentoPendentePrecoLi[] = [];
    conterDocumentosPrecoLi([c1], bytesRaiz - 1, (e, doc) => {
      vistos.push(doc);
      e.contar('armaFalhou');
    });
    expect(vistos).toEqual([{ documento: DOCUMENTO_RAIZ_PRECO_LI, bytes: bytesRaiz }]);
    expect(c1.escritasDosBaldes()).toEqual([]);
    const cortada = c1.escritasDaRaiz()[0];
    if (cortada === undefined || cortada.tipo !== 'gravar' || raizW.tipo !== 'gravar') {
      throw new Error('a raiz não é gravada');
    }
    expect(bytesDaEscritaPrecoLi(cortada)).toBeLessThanOrEqual(bytesRaiz - 1);
    // Tier 1: the same update, under the slice's own read of the root.
    expect(cortada.versao).toEqual(raizW.versao);
    expect(cortada.dados).toEqual({
      execucaoPreco: {
        execucaoId: RUN_A,
        tabelas: TABELAS,
        amostras: {},
        contadores: { validos: 3, armaFalhou: 1 },
        candidatos: [],
        mantidos: [],
      },
    });
  });

  it('a root that cannot fit even cut is not written at all: the conta never fails the commit', async () => {
    const { c1 } = await duasContas();
    c1.contar('validos');
    conterDocumentosPrecoLi([c1], 10, () => undefined);
    expect(c1.escritas()).toEqual([]);
  });
});

describe('a bucket written again by a retry is the same bucket', () => {
  /**
   * The previous run's bucket `'07'`: 7 priced and deferred (its carry), 39 priced and never
   * re-written this run (its carry stays in `anteriores`).
   */
  function semearAnterior(db: FakeDb): void {
    semear(db, 'C1', RUN_A, {
      '07': {
        execucaoId: RUN_B,
        e: {
          '7': v('p7', { a: { c: 1111, q: null }, t: true }),
          '39': v('p39', { a: { c: 2222, q: 999 } }),
        },
      },
    });
  }

  it('a page applied again over THIS run’s landed bucket gives the same bucket, the carry taken ONCE; its parents unit sets the same target again', async () => {
    const db = new FakeDb();
    semearAnterior(db);
    // The first attempt: the page, then the parents unit; the bucket's batch LANDS, the root's not.
    const primeira = await estadoDeC1(db);
    primeira.aplicar('7', v('p7', { n: 3333 }));
    const doPasseio = dadosEm(primeira, balde('C1', '07'));
    primeira.definirAlvo('7', { c: 3333, q: null });
    const pousado = dadosEm(primeira, balde('C1', '07'));
    if (pousado === undefined || doPasseio === undefined) throw new Error('balde não escrito');
    expect(pousado.e).toEqual({
      '7': v('p7', { n: 3333, a: { c: 3333, q: null }, ap: { c: 1111, q: null }, tp: true }),
    });
    expect(pousado.anteriores).toEqual({ '39': { ap: { c: 2222, q: 999 } } });
    db.seed(balde('C1', '07'), { ...pousado });

    // The retry reads it back as this run's and walks the same page again.
    const retry = await estadoDeC1(db);
    expect(retry.aplicar('7', v('p7', { n: 3333 }))).toBe(false);
    expect(dadosEm(retry, balde('C1', '07'))).toEqual(doPasseio);
    retry.definirAlvo('7', { c: 3333, q: null });
    expect(dadosEm(retry, balde('C1', '07'))).toEqual(pousado);
    expect(retry.contador('duplicados')).toBe(0);
  });

  it('a duplicate the landed bucket already holds is not NEW to the retry (`duplicados` lower, never higher); the entry is the same', async () => {
    const db = new FakeDb();
    semearAnterior(db);
    const primeira = await estadoDeC1(db);
    primeira.aplicar('71', v('pa'));
    expect(primeira.aplicar('71', v('pb'))).toBe(true);
    const pousado = dadosEm(primeira, balde('C1', '07'));
    if (pousado === undefined) throw new Error('balde não escrito');
    db.seed(balde('C1', '07'), { ...pousado });
    // The retry walks again only the page of `pb` (the page of `pa` landed under an earlier cursor).
    const retry = await estadoDeC1(db);
    expect(retry.aplicar('71', v('pb'))).toBe(false);
    expect(retry.entrada('71')).toEqual({ p: 'pa', f: 'dup' });
    expect(retry.contador('duplicados')).toBe(0);
  });
});

describe('the ROOT as Firestore will STORE it, and the end that counts what follows it', () => {
  /** Invented memory rows: what a later build's queue phase would keep on the root. */
  const ENVIADOS = Array.from({ length: 200 }, (_, k) => ({
    i: String(5000 + k),
    h: `${String(k + 1)}:1111:999:1`,
    n: 1,
  }));
  const ULTIMO_ANTERIOR = {
    execucaoId: RUN_B,
    iniciadoEmMs: 1,
    concluidoEmMs: 2,
    tabelas: TABELAS,
    contadores: Object.fromEntries(
      Array.from({ length: 40 }, (_, k) => [`contadorAnterior${String(k)}`, k]),
    ),
  };
  const CURSOR_ANTERIOR = { execucaoId: RUN_B, balde: 32, apos: null, lote: 100, iniciadoEmMs: 1 };
  const FIM = {
    execucaoId: RUN_A,
    iniciadoEmMs: 10,
    concluidoEmMs: 20,
    tabelas: TABELAS,
    contadores: { validos: 1 },
  };

  /** C1's root of THIS run beside the fields its `update` never names, loaded without buckets. */
  async function raizComGuardados(): Promise<EstadoContaPrecoLi> {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const semente = db.ler(raiz('C1'));
    db.seed(raiz('C1'), {
      ...semente,
      enviadosPreco: ENVIADOS,
      ultimoReconcilePreco: ULTIMO_ANTERIOR,
      reconcilePreco: CURSOR_ANTERIOR,
    });
    const e = (await carregar(db, ['C1'], 'nenhum')).get('C1');
    if (e === undefined) throw new Error('C1 não carregada');
    return e;
  }

  it('⚠️ the fields the `update` keeps count — the memory, the previous end and the cursor: ONE byte under that size contains the conta (the root cut, still written with them); exactly at it, nothing changes', async () => {
    const c1 = await raizComGuardados();
    c1.contar('validos');
    c1.amostrar('retido', [`p-${'x'.repeat(1000)}`]);
    const w = c1.escritasDaRaiz()[0];
    if (w === undefined) throw new Error('sem escrita da raiz');
    const guardados = bytesDosCamposLi({
      enviadosPreco: ENVIADOS,
      ultimoReconcilePreco: ULTIMO_ANTERIOR,
      reconcilePreco: CURSOR_ANTERIOR,
    });
    // The kept fields outweigh the write itself: a measure of the write alone would miss most.
    expect(guardados).toBeGreaterThan(bytesDaEscritaPrecoLi(w));
    const armazenada = bytesDaEscritaPrecoLi(w) + guardados;
    expect(c1.bytesDaRaizPendente()).toBe(armazenada);
    expect(c1.maiorDocumentoPendente()).toEqual({
      documento: DOCUMENTO_RAIZ_PRECO_LI,
      bytes: armazenada,
    });

    const vistos: DocumentoPendentePrecoLi[] = [];
    const excedido = (e: EstadoContaPrecoLi, doc: DocumentoPendentePrecoLi): void => {
      vistos.push(doc);
      e.contar('armaFalhou');
    };
    conterDocumentosPrecoLi([c1], armazenada, excedido);
    expect(vistos).toEqual([]);
    expect(c1.escritasDaRaiz()).toEqual([w]);

    conterDocumentosPrecoLi([c1], armazenada - 1, excedido);
    expect(vistos).toEqual([{ documento: DOCUMENTO_RAIZ_PRECO_LI, bytes: armazenada }]);
    // Cut (the sample emptied), written, and held to the bound WITH the fields it keeps.
    expect(dadosEm(c1, raiz('C1'))).toEqual({
      execucaoPreco: {
        execucaoId: RUN_A,
        tabelas: TABELAS,
        amostras: {},
        contadores: { validos: 1, armaFalhou: 1 },
        candidatos: [],
        mantidos: [],
      },
    });
    const cortada = c1.bytesDaRaizPendente();
    expect(cortada).not.toBeNull();
    expect(cortada).toBeLessThanOrEqual(armazenada - 1);
  });

  it('NEAR-MISS: a field the write NAMES is counted once, as written — at the conta’s end the previous end and the cursor are replaced, and only the memory is kept', async () => {
    const c1 = await raizComGuardados();
    c1.encerrar(FIM);
    const w = c1.escritasDaRaiz()[0];
    if (w === undefined || w.tipo !== 'gravar') throw new Error('sem escrita da raiz');
    expect(Object.keys(w.dados).sort()).toEqual([
      'execucaoPreco',
      'reconcilePreco',
      'ultimoReconcilePreco',
    ]);
    expect(c1.bytesDaRaizPendente()).toBe(
      bytesDaEscritaPrecoLi(w) + bytesDosCamposLi({ enviadosPreco: ENVIADOS }),
    );
  });

  it('a root with no field beyond the write measures as the write; nothing pending measures `null`', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const c1 = await estadoDeC1(db);
    expect(c1.bytesDaRaizPendente()).toBeNull();
    c1.contar('validos');
    const w = c1.escritasDaRaiz()[0];
    if (w === undefined) throw new Error('sem escrita da raiz');
    expect(c1.bytesDaRaizPendente()).toBe(bytesDaEscritaPrecoLi(w));
  });

  it('⚠️ once the conta’s end is set, a counter counted after it (a byte bound at the checkpoint) is in its `ultimoReconcilePreco` too — the root’s two counter maps agree; NEAR-MISS: counting before the end sets no end', async () => {
    const db = new FakeDb();
    semear(db, 'C1', RUN_A);
    const c1 = await estadoDeC1(db);
    c1.contar('validos');
    expect(dadosEm(c1, raiz('C1'))).not.toHaveProperty('ultimoReconcilePreco');

    c1.encerrar(FIM);
    c1.contar('armaFalhou');
    c1.contar('documentoExcedido');
    const dados = dadosEm(c1, raiz('C1'));
    const contadores = { validos: 1, armaFalhou: 1, documentoExcedido: 1 };
    expect(dados).toMatchObject({
      execucaoPreco: { contadores },
      ultimoReconcilePreco: { ...FIM, contadores },
      reconcilePreco: null,
    });

    // The root cut keeps the end, with those counters.
    c1.amostrar('retido', [`p-${'x'.repeat(1000)}`]);
    const inteira = c1.bytesDaRaizPendente();
    if (inteira === null) throw new Error('sem escrita da raiz');
    c1.conterRaizPendente(inteira - 1);
    expect(dadosEm(c1, raiz('C1'))).toMatchObject({
      execucaoPreco: { amostras: {}, contadores },
      ultimoReconcilePreco: { ...FIM, contadores },
    });
  });
});
