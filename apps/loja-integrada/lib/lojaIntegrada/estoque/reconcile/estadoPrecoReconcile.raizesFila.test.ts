/**
 * `estadoPrecoReconcile.ts`, the roots' hand-off for the price QUEUE phase (master plan step 13,
 * PR 13-f3; module header, "The commit's bytes"): a queue unit may rewrite the conta's memory, so
 * with `memoria` a conta whose memory holds a row counts as list-bearing — its root at the
 * per-document bound — and a pending root whose memory was rewritten makes the commit list-bearing
 * for any unit. Each boundary pinned with its near-miss; nothing pending always fits. Against
 * `testing/fakeDb.ts`; invented ids only.
 */
import { describe, expect, it } from 'vitest';
import type { EnviadoPrecoLi } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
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
