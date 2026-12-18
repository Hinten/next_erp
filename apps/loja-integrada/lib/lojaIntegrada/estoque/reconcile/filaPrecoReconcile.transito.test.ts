/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f3), the conta start's step 2 when its
 * in-transit flags could pass the commit's price share even alone: only the buckets that fit the
 * room the slice reports (`folgaDoTransito`) are deferred (`transitoQueCabePrecoLi`, pure); the
 * other ids in transit get no flag, stay in the list — under `on` counted `naoSolicitada` like any
 * row of a conta no request names (only a request sends, and the requested conta is never in
 * transit) — and are counted `emTransitoNaoAdiados`, and they stay OUT of the mass gate's numerator, as the deferred
 * ones do. The near-misses: a room that holds every bucket defers them all, and no room reported
 * at all (unbounded) too. Against `testing/fakeDb.ts`, the REAL producer over a recording queue;
 * invented ids and keys only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandidatoPrecoLi } from '@delfrance/schemas';

import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import { FakeDb, asDb } from '../../testing/fakeDb';
import {
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  RUN_B,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { CONTADOR_FILA_PRECO_INICIADA_LI } from './armasReconcile';
import {
  type EstadoContaPrecoLi,
  type TransitoDoBaldePrecoLi,
  carregarEstadosPrecoLi,
} from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  type PassoFilaPrecoLi,
  transitoQueCabePrecoLi,
} from './filaPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.transito.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const H = '1111:0:2222:0';
const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };

const grupo = (balde: string, bytes: number, ...ids: string[]): TransitoDoBaldePrecoLi => ({
  balde,
  ids,
  bytes,
});

describe('transitoQueCabePrecoLi — the buckets a lone start may still flag (pure)', () => {
  const grupos = [grupo('00', 400, 'a'), grupo('01', 300, 'b', 'c'), grupo('02', 100, 'd')];

  it('bucket by bucket: one that fills the room to the byte is taken; ⚠️ NEAR-MISS one byte less and it is skipped', () => {
    expect(transitoQueCabePrecoLi(grupos, 700)).toEqual(['a', 'b', 'c']);
    expect(transitoQueCabePrecoLi(grupos, 699)).toEqual(['a', 'd']);
  });

  it('a bucket that does not fit is skipped, a later smaller one still taken; every bucket when the room holds them all', () => {
    expect(transitoQueCabePrecoLi(grupos, 450)).toEqual(['a']);
    expect(transitoQueCabePrecoLi(grupos, 500)).toEqual(['a', 'd']);
    expect(transitoQueCabePrecoLi(grupos, 800)).toEqual(['a', 'b', 'c', 'd']);
    expect(transitoQueCabePrecoLi(grupos, Number.POSITIVE_INFINITY)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a bucket whose flags add nothing is always taken, even with no room at all; ⚠️ NEAR-MISS a 1-byte one is not', () => {
    const nada = [grupo('03', 0, 'e'), grupo('04', 1, 'f')];
    expect(transitoQueCabePrecoLi(nada, -5)).toEqual(['e']);
    expect(transitoQueCabePrecoLi(nada, 0)).toEqual(['e']);
    expect(transitoQueCabePrecoLi(nada, 1)).toEqual(['e', 'f']);
  });
});

/** Store id of candidate `k`: four per bucket over buckets 00..31 (`k % 32` is the bucket). */
const idDe = (k: number): string => String(1_024 + 32 * Math.floor(k / 32) + (k % 32));

/**
 * One conta, `n` candidates whose ERP target moved since a previous run priced with the same
 * tabelas (all in transit), 1 000 evaluated; nothing else in its list.
 */
function semear(n: number): { fake: FakeDb; candidatos: CandidatoPrecoLi[] } {
  const fake = new FakeDb();
  const candidatos = Array.from({ length: n }, (_, k) => ({
    i: idDe(k),
    p: `p-${idDe(k)}`,
    d: n - k,
    h: H,
  }));
  semearNaFilaPrecoLi(fake, {
    contas: [
      {
        contaId: 'C1',
        contadores: { avaliados: 1_000 },
        candidatos,
        entradas: Object.fromEntries(
          candidatos.map((c) => [
            c.i,
            entradaValidaPrecoLi(c.p, { a: { c: 2222, q: null }, ap: { c: 1111, q: null } }),
          ]),
        ),
        fimAnterior: {
          execucaoId: RUN_B,
          iniciadoEmMs: 1,
          concluidoEmMs: 2,
          tabelas: { normal: 'tab-C1', promocional: null },
          contadores: {},
        },
      },
    ],
  });
  return { fake, candidatos };
}

/** The phase over the seeded conta under `on`, the run start already counted, `folga` reported. */
async function rodar(fake: FakeDb, folga: ((contaId: string) => number) | undefined) {
  const estados = await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'nenhum',
  });
  const fila = filaPrecoGravadora();
  const log = loggerGravador();
  const run: Record<string, number> = { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 };
  const fase = new FilaPrecoReconcileLi({
    db: asDb(fake),
    deps: {
      agoraMs: () => AGORA_RECONCILE_MS,
      tentativa: 0,
      logger: log.logger,
      agendadorPreco: () => fila.agendador,
    },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ['C1'],
    valvula: lerValvula(FLUXO_LI.preco, ON),
    pedido: null,
    estadoDe: () => Promise.resolve(estados.get('C1') ?? null),
    raizCabeNoLote: () => true,
    ...(folga === undefined ? {} : { folgaDoTransito: folga }),
    cabe: () => true,
    contarRun: (nome, n = 1) => {
      run[nome] = (run[nome] ?? 0) + n;
    },
    contadorRun: (nome) => run[nome] ?? 0,
    registrarMaximoRun: (nome, n) => {
      if (n > (run[nome] ?? 0)) run[nome] = n;
    },
  });
  const passos: PassoFilaPrecoLi[] = [];
  for (let k = 0; k < 20; k += 1) {
    const passo = await fase.unidade({ idx: 0, contaId: 'C1' });
    passos.push(passo);
    if (passo.tipo !== 'unidade') break;
  }
  return { estado: estados.get('C1') as EstadoContaPrecoLi, fila, log, passos };
}

/** The grupos the start will measure: the same world loaded with its buckets, nothing marked. */
async function gruposDe(fake: FakeDb, ids: readonly string[]) {
  const estados = await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'todos',
  });
  const e = estados.get('C1');
  if (e === undefined) throw new Error('C1 sem estado');
  return e.transitoPorBaldePreco(ids);
}

describe('a lone start whose flags could pass the share: only the buckets that fit are deferred', () => {
  it(
    '150 in transit, a room for 8 buckets: their 40 ids deferred and flagged, the other 110 left under `on` (naoSolicitada, never enqueued), counted, and OUT of the gate (110 of 1 000 would trip it)',
    { timeout: 30_000 },
    async () => {
      const { fake, candidatos } = semear(150);
      const grupos = await gruposDe(
        fake,
        candidatos.map((c) => c.i),
      );
      expect(grupos).toHaveLength(32);
      const folga = grupos.slice(0, 8).reduce((s, g) => s + g.bytes, 0);
      const adiados = grupos.slice(0, 8).flatMap((g) => g.ids);
      expect(adiados).toHaveLength(40);
      const r = await rodar(fake, () => folga);
      expect(r.estado.contador(F.emTransito)).toBe(adiados.length);
      expect(r.estado.contador(F.emTransitoNaoAdiados)).toBe(150 - adiados.length);
      // Not deferred ⇒ never flagged in memory: the flags are exactly the deferred ids'.
      for (const id of adiados) expect(r.estado.entrada(id)?.t).toBe(true);
      const naoAdiados = candidatos.map((c) => c.i).filter((i) => !adiados.includes(i));
      for (const id of naoAdiados) expect(r.estado.entrada(id)?.t).toBeUndefined();
      // The gate did not weigh them: no ERROR, nothing blocked; every one left, none enqueued.
      expect(r.estado.contador(F.bloqueadoDivergencia)).toBe(0);
      expect(r.log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      expect(r.estado.contador(F.naoSolicitada)).toBe(naoAdiados.length);
      expect(r.fila.tentativas).toEqual([]);
      expect(
        r.log.linhas.find((l) => l.msg.endsWith('fila de preço da conta'))?.meta,
      ).toMatchObject({
        emTransito: adiados.length,
        emTransitoNaoAdiados: 150 - adiados.length,
        restantes: naoAdiados.length,
        bloqueio: 'nao-solicitada',
      });
    },
  );

  it('⚠️ NEAR-MISS: a room that holds every bucket ⇒ all 150 deferred, nothing enqueued, none counted as not deferred', async () => {
    const { fake, candidatos } = semear(150);
    const grupos = await gruposDe(
      fake,
      candidatos.map((c) => c.i),
    );
    const folga = grupos.reduce((s, g) => s + g.bytes, 0);
    const r = await rodar(fake, () => folga);
    expect(r.estado.contador(F.emTransito)).toBe(150);
    expect(r.estado.contador(F.emTransitoNaoAdiados)).toBe(0);
    expect(r.fila.tentativas).toEqual([]);
    expect(candidatos.every((c) => r.estado.entrada(c.i)?.t === true)).toBe(true);
  });

  it('⚠️ NEAR-MISS: no room reported (the dependency absent) ⇒ unbounded, every id deferred', async () => {
    const { fake } = semear(40);
    const r = await rodar(fake, undefined);
    expect(r.estado.contador(F.emTransito)).toBe(40);
    expect(r.estado.contador(F.emTransitoNaoAdiados)).toBe(0);
    expect(r.passos.map((p) => p.tipo)).toEqual(['conta-encerrada']);
  });
});
