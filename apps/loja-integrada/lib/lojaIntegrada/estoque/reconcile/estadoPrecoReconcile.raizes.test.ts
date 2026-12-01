/**
 * `estadoPrecoReconcile.ts`, the commit's price share over the ROOTS (master plan step 13, PR
 * 13-f2; module header, "The commit's bytes"): the checkpoint's bound can drop only buckets, so the
 * phases that write a listed root ask {@link cabeRaizNoLotePrecoLi} before such a unit — the bytes
 * already pending, with the unit's root at its worst case — and a conta with NOTHING pending is
 * never handed to the checkpoint's `descartar` (which would mark its root, lists and all, to be
 * written). Every boundary pinned with its near-miss, by the module's own measure. Against
 * `testing/fakeDb.ts`; invented ids only.
 */
import { describe, expect, it } from 'vitest';
import type { CandidatoPrecoLi } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { RUN_A } from '../../testing/reconcileEstoqueLi';
import {
  type EstadoContaPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  MAX_BYTES_PRECO_LOTE_RECONCILE_LI,
  bytesDaEscritaPrecoLi,
  cabeRaizNoLotePrecoLi,
  carregarEstadosPrecoLi,
  conterBytesDoLotePrecoLi,
} from './estadoPrecoReconcile';

const TABELAS = { normal: 'tab-n', promocional: null };
const raiz = (conta: string) => `sincPrecoLojaIntegrada/${conta}`;

/** `n` invented candidates of `conta` (store ids from 1001). */
function candidatos(conta: string, n: number): CandidatoPrecoLi[] {
  return Array.from({ length: n }, (_, k) => ({
    i: String(1001 + k),
    p: `${conta}-p-${String(k)}`,
    d: 1,
    h: '1111:0:1:0',
  }));
}

/** A price root of THIS run for `conta`, its store-read lists holding `comCandidatos` rows. */
function semear(db: FakeDb, conta: string, comCandidatos = 0): void {
  db.seed(raiz(conta), {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras: {},
      contadores: {},
      candidatos: candidatos(conta, comCandidatos),
      mantidos: [],
    },
  });
}

/** The contas' states, in the given order (their index in the run), loaded with `baldes`. */
async function carregar(
  db: FakeDb,
  contas: readonly string[],
  baldes: 'todos' | 'nenhum' = 'nenhum',
): Promise<Map<string, EstadoContaPrecoLi>> {
  return carregarEstadosPrecoLi(
    asDb(db),
    RUN_A,
    contas.map((contaId, idx) => ({ idx, contaId })),
    { baldes },
  );
}

function estado(estados: ReadonlyMap<string, EstadoContaPrecoLi>, conta: string) {
  const e = estados.get(conta);
  if (e === undefined) throw new Error(`${conta} não carregada`);
  return e;
}

const LEITURA = { leitura: true, maximoDocumento: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI };
const FIM = { leitura: false, maximoDocumento: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI };

/**
 * A price root of THIS run for `conta`, pending, whose candidates list holds `linhas` rows of a
 * long invented produto id each — a root that grew with the store towards the per-document bound.
 */
function semearRaizGrande(db: FakeDb, conta: string, linhas: number): void {
  db.seed(raiz(conta), {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras: {},
      contadores: {},
      candidatos: Array.from({ length: linhas }, (_, k) => ({
        i: String(1001 + k),
        p: `${conta}-${String(k).padStart(4, '0')}-${'x'.repeat(1_000)}`,
        d: 1,
        h: '1111:0:1:0',
      })),
      mantidos: [],
    },
  });
}

describe('cabeRaizNoLotePrecoLi — the roots’ hand-off', () => {
  it('the bounds it weighs by: the per-document bound sits under the commit’s price share', () => {
    expect(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI).toBeLessThan(MAX_BYTES_PRECO_LOTE_RECONCILE_LI);
  });

  it('at the DEFAULT bounds, a store-read unit fits beside three pending roots each near the per-document bound — ⚠️ NEAR-MISS beside a fourth it hands off', async () => {
    const db = new FakeDb();
    const grandes = ['GR1', 'GR2', 'GR3', 'GR4'];
    for (const conta of grandes) semearRaizGrande(db, conta, 800);
    semear(db, 'C5');
    const estados = await carregar(db, [...grandes, 'C5']);
    const padrao = {
      leitura: true,
      maximoDocumento: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
      orcamento: MAX_BYTES_PRECO_LOTE_RECONCILE_LI,
    };
    // The world under test: each pending root near its bound, never past it.
    const bytes = grandes.map((conta) => {
      estado(estados, conta).contar('validos');
      return estado(estados, conta).bytesPendentes();
    });
    for (const b of bytes) {
      expect(b).toBeLessThanOrEqual(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI);
      expect(b).toBeGreaterThan(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI * 0.9);
    }
    const [b1 = 0, b2 = 0, b3 = 0] = bytes;
    // Only three pending: the fourth root loaded, unchanged.
    const soTres = await carregar(db, [...grandes, 'C5']);
    for (const conta of grandes.slice(0, 3)) estado(soTres, conta).contar('validos');
    expect(cabeRaizNoLotePrecoLi(soTres.values(), 'C5', padrao)).toEqual({
      cabe: true,
      pendentes: b1 + b2 + b3,
    });
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C5', padrao)).toEqual({
      cabe: false,
      pendentes: bytes.reduce((a, b) => a + b, 0),
    });
  });

  it('NOTHING pending ⇒ the unit runs whatever the bounds (the progress rule) — ⚠️ NEAR-MISS one pending write and a zero share hands off', async () => {
    const db = new FakeDb();
    semear(db, 'C1', 3);
    semear(db, 'C2', 3);
    const estados = await carregar(db, ['C1', 'C2']);
    for (const limites of [LEITURA, FIM]) {
      expect(cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...limites, orcamento: 0 })).toEqual({
        cabe: true,
        pendentes: 0,
      });
    }
    estado(estados, 'C1').contar('validos');
    const pendentes = estado(estados, 'C1').bytesPendentes();
    expect(pendentes).toBeGreaterThan(0);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...LEITURA, orcamento: 0 })).toEqual({
      cabe: false,
      pendentes,
    });
  });

  it.each([
    ['a store-read unit', LEITURA],
    ['the conta’s end, beside a pending root holding a list', FIM],
  ] as const)(
    '%s: EXACTLY the share fits (pending + the per-document bound); ⚠️ NEAR-MISS one byte under hands off',
    async (_caso, limites) => {
      const db = new FakeDb();
      semear(db, 'C1', 5);
      semear(db, 'C2');
      const estados = await carregar(db, ['C1', 'C2']);
      estado(estados, 'C1').contar('validos');
      const pendentes = estado(estados, 'C1').bytesPendentes();
      const exato = pendentes + limites.maximoDocumento;
      expect(
        cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...limites, orcamento: exato }),
      ).toEqual({ cabe: true, pendentes });
      expect(
        cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...limites, orcamento: exato - 1 }).cabe,
      ).toBe(false);
    },
  );

  it('the same pending bytes with the per-document bound one byte larger hands off (the worst case is the bound, never the root as it stands)', async () => {
    const db = new FakeDb();
    semear(db, 'C1', 5);
    semear(db, 'C2', 5);
    const estados = await carregar(db, ['C1', 'C2']);
    estado(estados, 'C1').contar('validos');
    const pendentes = estado(estados, 'C1').bytesPendentes();
    const orcamento = pendentes + 1_000;
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...FIM, maximoDocumento: 1_000, orcamento })
        .cabe,
    ).toBe(true);
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...FIM, maximoDocumento: 1_001, orcamento })
        .cabe,
    ).toBe(false);
  });

  it('NO store-read list in the commit (the commit as PR 13-f1 made it) ⇒ the conta’s end fits past the share — ⚠️ NEAR-MISS a store-read unit on the same commit, or the conta’s own root holding a list, hands off', async () => {
    const db = new FakeDb();
    semear(db, 'C1');
    semear(db, 'C2');
    semear(db, 'C3', 1);
    const estados = await carregar(db, ['C1', 'C2', 'C3']);
    estado(estados, 'C1').contar('validos');
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...FIM, orcamento: 1 }).cabe).toBe(true);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C2', { ...LEITURA, orcamento: 1 }).cabe).toBe(
      false,
    );
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C3', { ...FIM, orcamento: 1 }).cabe).toBe(
      false,
    );
  });

  it('only a PENDING root’s list counts: a loaded, unchanged root holding one adds nothing — ⚠️ NEAR-MISS once it is pending, the conta’s end beside it is weighed', async () => {
    const db = new FakeDb();
    semear(db, 'C1', 4);
    semear(db, 'C2');
    semear(db, 'C3');
    const estados = await carregar(db, ['C1', 'C2', 'C3']);
    estado(estados, 'C2').contar('validos');
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C3', { ...FIM, orcamento: 1 }).cabe).toBe(true);
    estado(estados, 'C1').contar('validos');
    const r = cabeRaizNoLotePrecoLi(estados.values(), 'C3', { ...FIM, orcamento: 1 });
    expect(r).toEqual({
      cabe: false,
      pendentes: estado(estados, 'C1').bytesPendentes() + estado(estados, 'C2').bytesPendentes(),
    });
  });

  it('a conta NOT loaded in the slice may hold any list: its end is weighed — ⚠️ NEAR-MISS the same conta loaded with both lists empty is not', async () => {
    const db = new FakeDb();
    semear(db, 'C1');
    semear(db, 'C2');
    const soC1 = await carregar(db, ['C1']);
    estado(soC1, 'C1').contar('validos');
    expect(cabeRaizNoLotePrecoLi(soC1.values(), 'C2', { ...FIM, orcamento: 1 }).cabe).toBe(false);
    const ambas = await carregar(db, ['C1', 'C2']);
    estado(ambas, 'C1').contar('validos');
    expect(cabeRaizNoLotePrecoLi(ambas.values(), 'C2', { ...FIM, orcamento: 1 }).cabe).toBe(true);
  });

  it('the conta’s OWN root is left out (it counts at its worst case) and its own pending buckets are in', async () => {
    const db = new FakeDb();
    semear(db, 'C1', 2);
    // No stored bucket: loaded with them, all 32 are replaced and marked to be written.
    const estados = await carregar(db, ['C1'], 'todos');
    const c1 = estado(estados, 'C1');
    c1.contar('validos');
    const daRaiz = c1.escritasDaRaiz().reduce((s, w) => s + bytesDaEscritaPrecoLi(w), 0);
    const dosBaldes = c1.bytesDosBaldesPendentes();
    expect(c1.escritasDosBaldes()).toHaveLength(32);
    expect(dosBaldes).toBe(c1.bytesPendentes() - daRaiz);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', { ...LEITURA, orcamento: 1 })).toEqual({
      cabe: false,
      pendentes: dosBaldes,
    });
    // The buckets dropped, only its own root is pending: the progress rule again.
    c1.descartarBaldesPendentes();
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', { ...LEITURA, orcamento: 1 })).toEqual({
      cabe: true,
      pendentes: 0,
    });
  });

  it('temListasPreco: either list holding a row — ⚠️ NEAR-MISS both empty', async () => {
    const db = new FakeDb();
    semear(db, 'C1', 1);
    semear(db, 'C2');
    const estados = await carregar(db, ['C1', 'C2']);
    expect(estado(estados, 'C1').temListasPreco()).toBe(true);
    expect(estado(estados, 'C2').temListasPreco()).toBe(false);
    estado(estados, 'C2').definirListasPreco({
      candidatos: [],
      mantidos: [{ i: '2001', h: '1111:0:1:0', n: 1 }],
    });
    expect(estado(estados, 'C2').temListasPreco()).toBe(true);
  });
});

describe('conterBytesDoLotePrecoLi — a conta with NOTHING pending is never handed over', () => {
  it('past the share, the conta with no pending write is skipped and stays unwritten — ⚠️ NEAR-MISS the same conta with one pending write is handed over', async () => {
    const db = new FakeDb();
    semear(db, 'C1');
    semear(db, 'C2', 3);
    semear(db, 'C3');
    const estados = await carregar(db, ['C1', 'C2', 'C3']);
    estado(estados, 'C1').contar('validos');
    estado(estados, 'C3').contar('validos');
    const orcamento = estado(estados, 'C1').bytesPendentes() - 1;
    const fora: string[] = [];
    const descartar = (e: EstadoContaPrecoLi): void => {
      fora.push(e.conta.contaId);
      // What the slice's callback does to a conta it abandons: a count on its root.
      e.contar('armaFalhou');
    };
    conterBytesDoLotePrecoLi(estados.values(), orcamento, descartar);
    expect(fora).toEqual(['C1', 'C3']);
    expect(estado(estados, 'C2').escritas()).toEqual([]);

    estado(estados, 'C2').contar('validos');
    fora.length = 0;
    conterBytesDoLotePrecoLi(estados.values(), orcamento, descartar);
    expect(fora).toEqual(['C1', 'C2', 'C3']);
  });
});
