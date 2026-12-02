/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f3), the conta start's step 4: under the price
 * valve EXACTLY `on`, a DRAIN is decided BEFORE the mass gate for every conta but the run's
 * requested one. A drained conta enqueues nothing and is never weighed by the gate — no ERROR, no
 * `divergencia-em-massa` sample, no gate counter — so its price end (`fimPrecoReconcile.ts`) leaves
 * BOTH `lojaIntegradaPrecoParado` rows untouched: a bootstrap's drain never raises or reopens a
 * divergence row. The near-misses: the same list with no drain trips the gate and raises the row;
 * the run's requested conta is never drained; `dry-run` reads no slot and keeps the gate. The phase
 * and the end run over one `testing/fakeDb.ts`, the REAL producer over a recording queue, the REAL
 * aviso writer; invented ids and keys only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CandidatoPrecoLi,
  ID_SLOT_PRECO_RECONCILE_LI,
  type PrecoSolicitadoTarefaReconcileLi,
  TIPO_AVISO,
  chaveDeAviso,
} from '@delfrance/schemas';

import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import { FakeDb, asDb, increment } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
  filaPrecoGravadora,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { CONTADOR_DRENAGEM_PRECO_LI, CONTADOR_FILA_PRECO_INICIADA_LI } from './armasReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  MOTIVO_FILA_PRECO_LI,
  type PassoFilaPrecoLi,
} from './filaPrecoReconcile';
import { FimPrecoReconcileLi } from './fimPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.drenagemPortao.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const H1 = '1111:0:2222:0';
const SLOT_PRECO = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
/** A bulk drain under way: the price slot six hours ahead of the run's clock. */
const SLOT_ADIANTE = AGORA_RECONCILE_MS + 6 * 3_600_000;

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/** `n` invented candidates from store id `base`, `d` from `n` down. */
function candidatos(n: number, base = 1001): CandidatoPrecoLi[] {
  return Array.from({ length: n }, (_, k) => ({
    i: String(base + k),
    p: `p-${String(base + k)}`,
    d: n - k,
    h: H1,
  }));
}

const conta = (contaId: string, n: number, base = 1001): ContaNaFilaPrecoSemeada => ({
  contaId,
  contadores: { avaliados: 1_000 },
  candidatos: candidatos(n, base),
});

const parado = (contaId: string, motivo: 'divergencia-em-massa' | 'nao-converge') =>
  `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta: contaId, entidade: motivo })}`;

/** An OPEN Parado row of an earlier night, as seeded. */
function semearAberto(fake: FakeDb, contaId: string): void {
  for (const motivo of ['divergencia-em-massa', 'nao-converge'] as const) {
    fake.seed(parado(contaId, motivo), {
      tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
      conta: contaId,
      entidade: motivo,
      motivo,
      params: { loja: `Loja ${contaId}`, motivo, produtos: 9 },
      relogioEvento: 1,
      resolvidoEm: null,
    });
  }
}

interface Noite {
  readonly fake: FakeDb;
  readonly fila: ReturnType<typeof filaPrecoGravadora>;
  readonly log: ReturnType<typeof loggerGravador>;
  readonly run: Record<string, number>;
  readonly passos: PassoFilaPrecoLi[];
  /** Each seeded Parado row as it stood before the night, by path. */
  readonly antes: ReadonlyMap<string, unknown>;
  estado(contaId: string): EstadoContaPrecoLi;
}

/**
 * One night of `contas`: the queue phase over every conta (a new phase per hand-off, a slice), then
 * each conta's price end, both on the same states, the open Parado rows seeded first.
 */
async function noite(o: {
  readonly contas: readonly ContaNaFilaPrecoSemeada[];
  readonly ambiente?: AmbienteLi;
  readonly slot?: number;
  readonly pedido?: PrecoSolicitadoTarefaReconcileLi | null;
  readonly run?: Record<string, number>;
}): Promise<Noite> {
  const fake = new FakeDb();
  semearNaFilaPrecoLi(fake, { contas: o.contas });
  const antes = new Map<string, unknown>();
  for (const c of o.contas) {
    semearAberto(fake, c.contaId);
    for (const motivo of ['divergencia-em-massa', 'nao-converge'] as const) {
      antes.set(parado(c.contaId, motivo), structuredClone(fake.ler(parado(c.contaId, motivo))));
    }
  }
  if (o.slot !== undefined) fake.seed(SLOT_PRECO, { proximoSlotMs: o.slot });
  const ids = o.contas.map((c) => c.contaId);
  const estados = await carregarEstadosPrecoLi(
    asDb(fake),
    RUN_A,
    ids.map((contaId, idx) => ({ idx, contaId })),
    { baldes: 'nenhum' },
  );
  const fila = filaPrecoGravadora();
  const log = loggerGravador();
  const run: Record<string, number> = { ...o.run };
  const valvula = lerValvula(FLUXO_LI.preco, o.ambiente ?? ON);
  const estadoDe = (idx: number) => Promise.resolve(estados.get(ids[idx] ?? '') ?? null);
  const fase = () =>
    new FilaPrecoReconcileLi({
      db: asDb(fake),
      deps: {
        agoraMs: () => AGORA_RECONCILE_MS,
        tentativa: 0,
        logger: log.logger,
        agendadorPreco: () => fila.agendador,
      },
      execucaoId: RUN_A,
      runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
      contas: ids,
      valvula,
      pedido: o.pedido ?? null,
      estadoDe,
      raizCabeNoLote: () => true,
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
  let f = fase();
  let idx = 0;
  for (let n = 0; n < 200 && idx < ids.length; n += 1) {
    const passo = await f.unidade({ idx, contaId: ids[idx] ?? '' });
    passos.push(passo);
    if (passo.tipo === 'conta-encerrada') idx += 1;
    else if (passo.tipo === 'passagem') f = fase();
    else if (passo.tipo !== 'unidade') throw new Error(`passo inesperado: ${passo.tipo}`);
  }
  const fim = new FimPrecoReconcileLi({
    db: asDb(fake),
    deps: { agoraMs: () => AGORA_RECONCILE_MS, increment, logger: log.logger },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ids,
    valvula,
    estadoDe,
  });
  for (let k = 0; k < ids.length; k += 1) await fim.unidade(k);
  return {
    fake,
    fila,
    log,
    run,
    passos,
    antes,
    estado: (contaId) => {
      const e = estados.get(contaId);
      if (e === undefined) throw new Error(`${contaId} sem estado`);
      return e;
    },
  };
}

const naoInfo = (n: Noite) => n.log.linhas.filter((l) => l.nivel !== 'info');
const resumo = (n: Noite, contaId: string) =>
  n.log.linhas.filter(
    (l) => l.msg.endsWith('fila de preço da conta') && l.meta.contaId === contaId,
  );

describe('a drain night: the drain decided BEFORE the gate', () => {
  it('101 of 1 000 on a drain night ⇒ drained, never gated: no ERROR, no sample, both Parado rows byte for byte', async () => {
    const n = await noite({ contas: [conta('C1', 101)], slot: SLOT_ADIANTE });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    const e = n.estado('C1');
    expect(e.contador(F.drenagem)).toBe(1);
    expect(e.contador(F.adiadosDrenagem)).toBe(101);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(0);
    expect(e.contador(F.candidatosNoPortao)).toBe(0);
    expect(e.amostra('divergencia-em-massa')).toEqual([]);
    expect(n.fila.tentativas).toEqual([]);
    expect(naoInfo(n)).toEqual([]);
    // The summary line still shows what the gate would have weighed.
    expect(resumo(n, 'C1').map((l) => l.meta)).toEqual([
      expect.objectContaining({
        bloqueio: MOTIVO_FILA_PRECO_LI.drenagemEmCurso,
        restantes: 101,
        avaliados: 1_000,
        limite: 100,
        enfileiraveis: 0,
      }),
    ]);
    // The price end ran, under `on` and live, and moved neither row.
    expect(e.contador(F.filaIniciada)).toBe(1);
    for (const motivo of ['divergencia-em-massa', 'nao-converge'] as const) {
      expect(n.antes.get(parado('C1', motivo))).toMatchObject({ resolvidoEm: null });
      expect(n.fake.ler(parado('C1', motivo))).toEqual(n.antes.get(parado('C1', motivo)));
    }
    expect(n.fake.escritasEm(parado('C1', 'divergencia-em-massa'))).toEqual([]);
    expect(n.fake.escritasEm(parado('C1', 'nao-converge'))).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the same 101 of 1 000 with NO drain ⇒ ONE ERROR, the gate counted, the open divergence row raised again with its count', async () => {
    const n = await noite({ contas: [conta('C1', 101)] });
    expect(n.run[CONTADOR_DRENAGEM_PRECO_LI]).toBeUndefined();
    const e = n.estado('C1');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(1);
    expect(e.contador(F.candidatosNoPortao)).toBe(101);
    expect(naoInfo(n).map((l) => [l.nivel, l.meta.motivo])).toEqual([
      ['error', 'divergencia-em-massa'],
    ]);
    expect(n.fila.tentativas).toEqual([]);
    expect(n.fake.ler(parado('C1', 'divergencia-em-massa'))).toMatchObject({
      params: { motivo: 'divergencia-em-massa', produtos: 101 },
      resolvidoEm: null,
    });
    expect(n.fake.escritasEm(parado('C1', 'divergencia-em-massa'))).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: 100 of 1 000 (exactly 10 %, the gate open) on a drain night ⇒ drained the same way', async () => {
    const n = await noite({ contas: [conta('C1', 100)], slot: SLOT_ADIANTE });
    const e = n.estado('C1');
    expect(e.contador(F.drenagem)).toBe(1);
    expect(e.contador(F.adiadosDrenagem)).toBe(100);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(0);
    expect(naoInfo(n)).toEqual([]);
    expect(n.fake.escritasEm(parado('C1', 'divergencia-em-massa'))).toEqual([]);
  });

  it('the run’s REQUESTED conta is never drained nor gated: its 101 enqueued and its open divergence row resolved, while a nightly conta beside it is drained', async () => {
    const n = await noite({
      contas: [conta('C1', 101), conta('C2', 101, 2001)],
      slot: SLOT_ADIANTE,
      pedido: { contaId: 'C1', permitirBaixar: false },
    });
    const c1 = n.estado('C1');
    expect(c1.contador(F.drenagem)).toBe(0);
    expect(c1.contador(F.bloqueadoDivergencia)).toBe(0);
    expect(c1.contador(F.enfileirados)).toBe(101);
    expect(n.fila.enviadas.map((x) => x.tarefa.contaId)).toEqual(Array(101).fill('C1'));
    expect(n.fake.ler(parado('C1', 'divergencia-em-massa'))?.resolvidoEm).not.toBeNull();
    // The nightly conta of the same night: drained, never gated, its rows untouched.
    const c2 = n.estado('C2');
    expect(c2.contador(F.drenagem)).toBe(1);
    expect(c2.contador(F.bloqueadoDivergencia)).toBe(0);
    expect(n.fake.escritasEm(parado('C2', 'divergencia-em-massa'))).toEqual([]);
    expect(naoInfo(n)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: `dry-run` reads no slot, so a drain decided earlier in the run by an `on` slice gates as before: ONE ERROR, no drain counted', async () => {
    const n = await noite({
      contas: [conta('C1', 101)],
      ambiente: DRY,
      slot: SLOT_ADIANTE,
      run: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1, [CONTADOR_DRENAGEM_PRECO_LI]: 1 },
    });
    const e = n.estado('C1');
    expect(e.contador(F.drenagem)).toBe(0);
    expect(e.contador(F.bloqueadoDivergencia)).toBe(1);
    expect(naoInfo(n).map((l) => [l.nivel, l.meta.motivo])).toEqual([
      ['error', 'divergencia-em-massa'],
    ]);
    // Not live under dry-run: the end reads and writes no aviso.
    expect(n.fake.escritasEm(parado('C1', 'divergencia-em-massa'))).toEqual([]);
  });
});
