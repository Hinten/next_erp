/**
 * `estadoPrecoReconcile.ts`, the roots' hand-off for the price QUEUE phase (master plan step 13,
 * PR 13-f3; module header, "The commit's bytes"): a queue unit may rewrite the conta's memory, so
 * with `memoria` a conta whose memory holds a row counts as list-bearing — its root at the
 * per-document bound — and a pending root whose memory was rewritten makes the commit list-bearing
 * for any unit; a queue START also weighs the buckets its in-transit flags will mark, measured
 * before any is made. Each boundary pinned with its near-miss; nothing pending always fits. Against
 * `testing/fakeDb.ts`; invented ids only.
 */
import { describe, expect, it } from 'vitest';
import { type EnviadoPrecoLi, FLAG_ENTRADA_PRECO_LI } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { entradaValidaPrecoLi, semearNaFilaPrecoLi } from '../../testing/filaPrecoReconcileLi';
import { RUN_A } from '../../testing/reconcileEstoqueLi';
import {
  type EstadoContaPrecoLi,
  cabeRaizNoLotePrecoLi,
  carregarEstadosPrecoLi,
} from './estadoPrecoReconcile';

const TABELAS = { normal: 'tab-n', promocional: null };
const MAXIMO = 10_000;

const linha = (i: number): EnviadoPrecoLi => ({ i: String(i), h: '1111:0:2222:0', n: 1 });

function semear(db: FakeDb, conta: string, memoria: readonly EnviadoPrecoLi[] = []): void {
  db.seed(`sincPrecoLojaIntegrada/${conta}`, {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: TABELAS,
      amostras: {},
      contadores: {},
      candidatos: [],
      mantidos: [],
    },
    enviadosPreco: [...memoria],
  });
}

async function carregar(db: FakeDb, contas: readonly string[]) {
  const estados = await carregarEstadosPrecoLi(
    asDb(db),
    RUN_A,
    contas.map((contaId, idx) => ({ idx, contaId })),
    { baldes: 'nenhum' },
  );
  const de = (conta: string): EstadoContaPrecoLi => {
    const e = estados.get(conta);
    if (e === undefined) throw new Error(`${conta} não carregada`);
    return e;
  };
  return { estados, de };
}

const fila = (orcamento: number) => ({
  orcamento,
  maximoDocumento: MAXIMO,
  leitura: false,
  memoria: true,
});
const fim = (orcamento: number) => ({ orcamento, maximoDocumento: MAXIMO, leitura: false });

describe('cabeRaizNoLotePrecoLi with `memoria` — the queue phase’s units', () => {
  it('a conta whose memory holds a row is list-bearing: exactly the share fits, one byte under hands off', async () => {
    const db = new FakeDb();
    semear(db, 'C0');
    semear(db, 'C1', [linha(1001)]);
    const { estados, de } = await carregar(db, ['C0', 'C1']);
    de('C0').contar('x');
    const pendentes = de('C0').bytesPendentes();
    expect(pendentes).toBeGreaterThan(0);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(pendentes + MAXIMO))).toEqual({
      cabe: true,
      pendentes,
    });
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(pendentes + MAXIMO - 1)).cabe).toBe(
      false,
    );
    // ⚠️ NEAR-MISS: the end (no `memoria`) only rewrites what its root holds — no list here.
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fim(pendentes + 1)).cabe).toBe(true);
  });

  it('an EMPTY memory and no list ⇒ the 13-f1 rule: it fits beside any pending root that holds no list', async () => {
    const db = new FakeDb();
    semear(db, 'C0');
    semear(db, 'C1');
    const { estados, de } = await carregar(db, ['C0', 'C1']);
    de('C0').contar('x');
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(1)).cabe).toBe(true);
  });

  it('an unreadable memory counts as holding a row (its size is unknown)', async () => {
    const db = new FakeDb();
    semear(db, 'C0');
    db.seed('sincPrecoLojaIntegrada/C1', {
      execucaoPreco: { execucaoId: RUN_A, tabelas: TABELAS },
      enviadosPreco: 'ilegível',
    });
    const { estados, de } = await carregar(db, ['C0', 'C1']);
    de('C0').contar('x');
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(1)).cabe).toBe(false);
  });

  it('ANOTHER pending root with a rewritten memory makes the commit list-bearing, for any unit — ⚠️ NEAR-MISS: its memory clean, it does not', async () => {
    const db = new FakeDb();
    semear(db, 'C0', [linha(1001)]);
    semear(db, 'C1');
    const suja = await carregar(db, ['C0', 'C1']);
    suja.de('C0').definirMemoriaPreco([linha(1002)]);
    expect(cabeRaizNoLotePrecoLi(suja.estados.values(), 'C1', fim(1)).cabe).toBe(false);
    expect(cabeRaizNoLotePrecoLi(suja.estados.values(), 'C1', fila(1)).cabe).toBe(false);

    const limpa = await carregar(db, ['C0', 'C1']);
    limpa.de('C0').contar('x');
    expect(cabeRaizNoLotePrecoLi(limpa.estados.values(), 'C1', fim(1)).cabe).toBe(true);
  });

  it('nothing pending ALWAYS fits — the progress rule — whatever the memory and the bounds', async () => {
    const db = new FakeDb();
    semear(db, 'C0');
    semear(db, 'C1', [linha(1001), linha(1002)]);
    const { estados } = await carregar(db, ['C0', 'C1']);
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(0))).toEqual({
      cabe: true,
      pendentes: 0,
    });
  });
});

describe('the queue start’s own bucket writes — its in-transit flags, weighed before they are made', () => {
  /** Conta C1 at `fila-preco` with candidates in buckets 1, 2 and 3 (ids 1025, 1026, 1027, 1057). */
  async function comBaldes() {
    const db = new FakeDb();
    const candidatos = ['1025', '1026', '1027', '1057'].map((i) => ({
      i,
      p: `p-${i}`,
      d: 1,
      h: '1111:0:2222:0',
    }));
    semearNaFilaPrecoLi(db, {
      contas: [
        { contaId: 'C0', contadores: { avaliados: 1_000 } },
        {
          contaId: 'C1',
          contadores: { avaliados: 1_000 },
          candidatos,
          entradas: {
            ...Object.fromEntries(candidatos.map((c) => [c.i, entradaValidaPrecoLi(c.p)])),
            1090: { p: 'p-1090', f: FLAG_ENTRADA_PRECO_LI.duplicado },
          },
        },
      ],
    });
    const estados = await carregarEstadosPrecoLi(
      asDb(db),
      RUN_A,
      [
        { idx: 0, contaId: 'C0' },
        { idx: 1, contaId: 'C1' },
      ],
      { baldes: 'todos' },
    );
    const de = (conta: string): EstadoContaPrecoLi => {
      const e = estados.get(conta);
      if (e === undefined) throw new Error(`${conta} não carregada`);
      return e;
    };
    return { estados, de };
  }

  it('measured before marking, EXACTLY what the marking then adds to the pending buckets', async () => {
    const { de } = await comBaldes();
    const e = de('C1');
    expect(e.bytesDosBaldesPendentes()).toBe(0);
    const previstos = e.bytesDoTransitoPreco(['1025', '1057', '1026']);
    expect(previstos).toBeGreaterThan(0);
    // Nothing marked by the measure.
    expect(e.bytesDosBaldesPendentes()).toBe(0);
    for (const id of ['1025', '1057', '1026']) e.marcarEmTransitoPreco(id);
    expect(e.bytesDosBaldesPendentes()).toBe(previstos);
  });

  it('⚠️ NEAR-MISS: a bucket already marked counts only what its new flags add; an entry already flagged adds nothing', async () => {
    const { de } = await comBaldes();
    const e = de('C1');
    e.marcarEmTransitoPreco('1025');
    // 1057 shares bucket 1 with 1025 (already to be written): only its own `t: true`, 3 bytes.
    const previsto = e.bytesDoTransitoPreco(['1057']);
    expect(previsto).toBe(3);
    expect(e.bytesDoTransitoPreco(['1025'])).toBe(0);
    // 1026 is bucket 2's, unmarked: the whole bucket.
    expect(e.bytesDoTransitoPreco(['1026'])).toBeGreaterThan(3);
    const antes = e.bytesDosBaldesPendentes();
    e.marcarEmTransitoPreco('1057');
    expect(e.bytesDosBaldesPendentes() - antes).toBe(previsto);
  });

  it('an entry that is not a valid one ⇒ RangeError, as the marking would', async () => {
    const { de } = await comBaldes();
    expect(() => de('C1').bytesDoTransitoPreco(['1090'])).toThrow(RangeError);
  });

  it('weighed beside the pending bytes: exactly the share fits, one byte under hands off; nothing else pending, the start runs whatever its buckets', async () => {
    const { estados, de } = await comBaldes();
    const baldes = de('C1').bytesDoTransitoPreco(['1025', '1026', '1027']);
    // Nothing else pending: the progress rule.
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C1', { ...fila(1), baldesDaUnidade: baldes }),
    ).toEqual({ cabe: true, pendentes: 0 });
    de('C0').contar('x');
    const pendentes = de('C0').bytesPendentes();
    const exato = pendentes + baldes + MAXIMO;
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C1', { ...fila(exato), baldesDaUnidade: baldes })
        .cabe,
    ).toBe(true);
    expect(
      cabeRaizNoLotePrecoLi(estados.values(), 'C1', {
        ...fila(exato - 1),
        baldesDaUnidade: baldes,
      }).cabe,
    ).toBe(false);
    // ⚠️ NEAR-MISS: the same share without the start's buckets fits.
    expect(cabeRaizNoLotePrecoLi(estados.values(), 'C1', fila(exato - 1)).cabe).toBe(true);
  });
});
