/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f3): the price queue phase's decisions that
 * `filaPrecoReconcile.test.ts` leaves open — what a dry-run never does, a started conta with
 * nothing left, the time budget unit by unit, the memory against another run's cursor and the
 * horizon, the batches' horizon cut, the closed valve and the producer root built once, the conta
 * read again at a LATER batch, the queue refusing a send the way only a broken deploy does, and a
 * run whose every priced conta is skipped. Only a request sends (module header): every batch here
 * runs on the run's REQUESTED conta, and the horizon that held the nightly's sends now meets no
 * batch. Same world as that suite (`testing/fakeDb.ts`, the REAL
 * producer over a recording queue, the REAL slot writer). Invented ids and keys only; the global
 * `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  type CandidatoPrecoLi,
  type EnviadoPrecoLi,
  ID_SLOT_PRECO_RECONCILE_LI,
  type PrecoSolicitadoTarefaReconcileLi,
} from '@delfrance/schemas';

import { relogioDoDocumentoUs } from '../../avisos/avisos';
import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import type { AgendadorPrecoLi } from '../../preco/agendadorPreco';
import { INTERVALO_SLOT_PRECO_LOTE_LI_MS } from '../../preco/slotPrecoLi';
import {
  CORPO_DA_RESPOSTA_DO_TASKS,
  falhaDeConfiguracaoDoFunctions,
  falhaDoFunctions,
} from '../../testing/falhaDeEnfileiramento';
import { FakeDb, asDb } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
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
import { CONTADOR_FILA_PRECO_INICIADA_LI, CONTADOR_TABELA_MUDOU_LI } from './armasReconcile';
import { type ContaPrecoRevistaLi, tabelaQuePedeRevisaoLi } from './contasPrecoReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  HORIZONTE_FILA_PRECO_RECONCILE_LI_MS,
  MOTIVO_FILA_PRECO_LI,
  type PassoFilaPrecoLi,
} from './filaPrecoReconcile';
import {
  UNIDADE_FILA_PRECO_RECONCILE_LI,
  type UnidadeFilaPrecoReconcileLi,
  cabeFilaPrecoReconcileLi,
} from './orcamentoPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.decisoes.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const U = UNIDADE_FILA_PRECO_RECONCILE_LI;
const H1 = '1111:0:2222:0';
const SLOT_PRECO = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const CONTA_DOC = 'integracao/C1';
const I = INTERVALO_SLOT_PRECO_LOTE_LI_MS;

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/** The run's own "Atualizar preços" request for C1: the only conta a run sends for. */
const PEDIDO_C1: PrecoSolicitadoTarefaReconcileLi = { contaId: 'C1', permitirBaixar: false };

/** `n` invented candidates from store id `base`, of key `h`, `d` from `n` down. */
function candidatos(n: number, base = 1001, h = H1): CandidatoPrecoLi[] {
  return Array.from({ length: n }, (_, k) => ({
    i: String(base + k),
    p: `p-${String(base + k)}`,
    d: n - k,
    h,
  }));
}

const linha = (i: string, h = H1, n = 1): EnviadoPrecoLi => ({ i, h, n });

const conta = (over: Partial<ContaNaFilaPrecoSemeada> = {}): ContaNaFilaPrecoSemeada => ({
  contaId: 'C1',
  contadores: { avaliados: 1_000 },
  ...over,
});

interface Mundo {
  readonly fake: FakeDb;
  readonly fila: ReturnType<typeof filaPrecoGravadora>;
  readonly log: ReturnType<typeof loggerGravador>;
  readonly contadoresRun: Record<string, number>;
  readonly estados: Map<string, EstadoContaPrecoLi>;
  readonly contas: readonly string[];
  /** How often the producer root was built, and how often its enqueue was called. */
  readonly raizes: { construidas: number; chamadas: number };
  /** A new phase (a slice) over the same states and counters. */
  fase(o?: {
    readonly tentativa?: number;
    readonly pedido?: PrecoSolicitadoTarefaReconcileLi | null;
  }): FilaPrecoReconcileLi;
}

async function mundo(o: {
  readonly contas: readonly ContaNaFilaPrecoSemeada[];
  readonly ambiente?: AmbienteLi;
  readonly pedido?: PrecoSolicitadoTarefaReconcileLi | null;
  readonly slotPreco?: number;
  readonly contadoresRun?: Record<string, number>;
  readonly fila?: ReturnType<typeof filaPrecoGravadora>;
  readonly fake?: FakeDb;
  readonly cabe?: (u: UnidadeFilaPrecoReconcileLi) => boolean;
}): Promise<Mundo> {
  const fake = o.fake ?? new FakeDb();
  if (o.fake === undefined) semearNaFilaPrecoLi(fake, { contas: o.contas });
  if (o.slotPreco !== undefined) fake.seed(SLOT_PRECO, { proximoSlotMs: o.slotPreco });
  const contas = o.contas.map((c) => c.contaId);
  const estados = await carregarEstadosPrecoLi(
    asDb(fake),
    RUN_A,
    contas.map((contaId, idx) => ({ idx, contaId })),
    { baldes: 'nenhum' },
  );
  const fila = o.fila ?? filaPrecoGravadora();
  const log = loggerGravador();
  const contadoresRun: Record<string, number> = { ...o.contadoresRun };
  const raizes = { construidas: 0, chamadas: 0 };
  const raiz = (): AgendadorPrecoLi => {
    raizes.construidas += 1;
    return {
      enfileirar: (t, op) => {
        raizes.chamadas += 1;
        return fila.agendador.enfileirar(t, op);
      },
    };
  };
  const fase: Mundo['fase'] = (f = {}) =>
    new FilaPrecoReconcileLi({
      db: asDb(fake),
      deps: {
        agoraMs: () => AGORA_RECONCILE_MS,
        tentativa: f.tentativa ?? 0,
        logger: log.logger,
        agendadorPreco: raiz,
      },
      execucaoId: RUN_A,
      runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
      contas,
      valvula: lerValvula(FLUXO_LI.preco, o.ambiente ?? ON),
      pedido: f.pedido !== undefined ? f.pedido : (o.pedido ?? null),
      estadoDe: (idx) => Promise.resolve(estados.get(contas[idx] ?? '') ?? null),
      raizCabeNoLote: () => true,
      cabe: o.cabe ?? (() => true),
      contarRun: (nome, n = 1) => {
        contadoresRun[nome] = (contadoresRun[nome] ?? 0) + n;
      },
      contadorRun: (nome) => contadoresRun[nome] ?? 0,
      registrarMaximoRun: (nome, n) => {
        if (n > (contadoresRun[nome] ?? 0)) contadoresRun[nome] = n;
      },
    });
  return { fake, fila, log, contadoresRun, estados, contas, raizes, fase };
}

/** Every conta through the phase, a new phase per hand-off (a slice); stops at a `falha`. */
async function rodar(m: Mundo, o: { readonly tentativa?: number } = {}) {
  const passos: PassoFilaPrecoLi[] = [];
  let fase = m.fase(o);
  let idx = 0;
  for (let n = 0; n < 500 && idx < m.contas.length; n += 1) {
    const passo = await fase.unidade({ idx, contaId: m.contas[idx] ?? '' });
    passos.push(passo);
    if (passo.tipo === 'conta-encerrada') idx += 1;
    else if (passo.tipo === 'passagem') fase = m.fase(o);
    else if (passo.tipo === 'falha' || passo.tipo === 'sem-orcamento') return passos;
  }
  return passos;
}

const estado = (m: Mundo, c = 'C1'): EstadoContaPrecoLi => {
  const e = m.estados.get(c);
  if (e === undefined) throw new Error(`${c} sem estado`);
  return e;
};
const memoriaDe = (m: Mundo): EnviadoPrecoLi[] => {
  const mem = estado(m).memoriaPreco();
  if (mem === 'ilegivel') throw new Error('memória ilegível');
  return [...mem.values()];
};
const leiturasDe = (m: Mundo, caminho: string) =>
  m.fake.leituras.filter((c) => c === caminho).length;
const idsDe = (lista: readonly { readonly i: string }[]) => lista.map((c) => c.i);
const naoInfo = (m: Mundo) => m.log.linhas.filter((l) => l.nivel !== 'info');

describe('dry-run: no re-read, no canary, the gate still forecast', () => {
  it('a conta re-pointed under dry-run is NOT read again: no WARNING, no stamp, no counter', async () => {
    const fake = new FakeDb();
    semearNaFilaPrecoLi(fake, { contas: [conta({ candidatos: candidatos(2) })] });
    fake.seed(CONTA_DOC, {
      ...(fake.ler(CONTA_DOC) ?? {}),
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-nova',
    });
    const m = await mundo({ ambiente: DRY, contas: [conta()], fake });
    const antes = leiturasDe(m, CONTA_DOC);
    await rodar(m);
    expect(leiturasDe(m, CONTA_DOC)).toBe(antes);
    expect(naoInfo(m)).toEqual([]);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBeUndefined();
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(0);
    expect(estado(m).contador(F.foraDoCanario)).toBe(0);
  });

  it('the mass gate is FORECAST under dry-run: 101 of 1 000 ⇒ ONE ERROR, counted', async () => {
    const m = await mundo({ ambiente: DRY, contas: [conta({ candidatos: candidatos(101) })] });
    await rodar(m);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(1);
    expect(estado(m).contador(F.candidatosNoPortao)).toBe(101);
    expect(
      m.log.linhas.filter((l) => l.meta.motivo === 'divergencia-em-massa').map((l) => l.nivel),
    ).toEqual(['error']);
  });

  it('the conta start empties `mantidos` (its rows stay in the memory)', async () => {
    const m = await mundo({
      ambiente: DRY,
      contas: [
        conta({
          candidatos: candidatos(2),
          mantidos: [linha('1050')],
          enviadosPreco: [linha('1050')],
        }),
      ],
    });
    await rodar(m);
    expect(estado(m).mantidosPreco()).toEqual([]);
    expect(memoriaDe(m)).toEqual([linha('1050')]);
  });
});

describe('a started conta with nothing left', () => {
  it.each([
    ['on', ON],
    ['dry-run', DRY],
  ] as const)('is closed at once under %s: no line, no re-read, no slot read', async (_n, amb) => {
    const m = await mundo({
      ambiente: amb,
      contas: [conta({ contadores: { avaliados: 1_000, filaIniciada: 1 } })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
    });
    const antes = leiturasDe(m, CONTA_DOC);
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({
      tipo: 'conta-encerrada',
    });
    expect(m.log.linhas).toEqual([]);
    expect(leiturasDe(m, CONTA_DOC)).toBe(antes);
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
  });
});

describe('the time budget, unit by unit', () => {
  it('the run start checks it FIRST: no time ⇒ sem-orcamento, no slot read, nothing counted', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(2) })], cabe: () => false });
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'sem-orcamento' });
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
    expect(m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI]).toBeUndefined();
  });

  it('a conta start that does not fit: sem-orcamento, its buckets unread, nothing in its root moved', async () => {
    const pedidas: UnidadeFilaPrecoReconcileLi[] = [];
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(2) })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      cabe: (u) => {
        pedidas.push(u);
        return u !== U.filaPrecoInicio;
      },
    });
    const leituras = m.fake.leituras.length;
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'sem-orcamento' });
    expect(pedidas).toEqual([U.filaPrecoInicio]);
    expect(m.fake.leituras.length).toBe(leituras);
    expect(estado(m).contador(F.filaIniciada)).toBe(0);
    expect(estado(m).bytesDaRaizPendente()).toBeNull();
    expect(idsDe(estado(m).candidatosPreco())).toEqual(['1001', '1002']);
  });

  it('⚠️ NEAR-MISS: only the BATCH refused ⇒ the start runs, then the batch stops the slice with nothing reserved', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(2) })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
      cabe: (u) => u !== U.filaPrecoLote,
    });
    const fase = m.fase();
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    expect(estado(m).contador(F.filaIniciada)).toBe(1);
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'sem-orcamento' });
    // Nothing reserved or enqueued; the list as the start left it.
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect(m.fila.tentativas).toEqual([]);
    expect(idsDe(estado(m).candidatosPreco())).toEqual(['1001', '1002']);
  });

  it('⚠️ NEAR-MISS: a started conta whose START row is refused still runs its batch (the batch row decides)', async () => {
    let recusada: UnidadeFilaPrecoReconcileLi | null = null;
    const pedidas: UnidadeFilaPrecoReconcileLi[] = [];
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(2) })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
      cabe: (u) => {
        pedidas.push(u);
        return u !== recusada;
      },
    });
    const fase = m.fase();
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    recusada = U.filaPrecoInicio;
    pedidas.length = 0;
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'conta-encerrada' });
    expect(pedidas).toEqual([U.filaPrecoLote]);
    expect(m.fila.enviadas.map((x) => x.tarefa.produtoId)).toEqual(['p-1001', 'p-1002']);
  });

  it('a batch checks the BATCH row (30 s): at 45 s a start fits, a batch does not', async () => {
    const inicio = AGORA_RECONCILE_MS - 45_000;
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(2) })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
      cabe: (u) => cabeFilaPrecoReconcileLi(() => AGORA_RECONCILE_MS, inicio, u),
    });
    const fase = m.fase();
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'sem-orcamento' });
    expect(m.fila.tentativas).toEqual([]);
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
  });
});

describe('the memory', () => {
  it("another run's cursor is no cursor: a read that never started keeps the memory WHOLE", async () => {
    // 1026 sits in bucket 2, 1033 in bucket 9; the other run's cursor stopped at bucket 5.
    const m = await mundo({
      ambiente: DRY,
      contas: [
        conta({
          contadores: { leituraEncerrada: 1, leituraCompleta: 0 },
          cursor: { execucaoId: RUN_B, balde: 5, apos: null, lote: 1, iniciadoEmMs: 1 },
          enviadosPreco: [linha('1026'), linha('1033')],
        }),
      ],
    });
    await rodar(m);
    expect(memoriaDe(m)).toEqual([linha('1026'), linha('1033')]);
  });

  /** 5 candidates with a memory row each, the slot two intervals inside the 12 h horizon. */
  const pertoDoHorizonte = (pedido: PrecoSolicitadoTarefaReconcileLi | null) =>
    mundo({
      contas: [
        conta({
          candidatos: candidatos(5),
          enviadosPreco: ['1001', '1002', '1003', '1004', '1005'].map((i) => linha(i)),
        }),
      ],
      slotPreco: AGORA_RECONCILE_MS + HORIZONTE_FILA_PRECO_RECONCILE_LI_MS - I - 1,
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido,
    });

  it('a conta no request names: every row it did not send leaves the memory (its run count restarts), whatever the horizon', async () => {
    const m = await pertoDoHorizonte(null);
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.adiadosHorizonte)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(5);
    expect(memoriaDe(m)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the requested conta in the same world sends all 5 (no horizon): each row counts one more run', async () => {
    const m = await pertoDoHorizonte(PEDIDO_C1);
    await rodar(m);
    expect(m.fila.enviadas).toHaveLength(5);
    expect(estado(m).contador(F.adiadosHorizonte)).toBe(0);
    expect(memoriaDe(m)).toEqual(candidatos(5).map((c) => linha(c.i, H1, 2)));
  });
});

describe('the batches', () => {
  // The horizon cut held the nightly's sends; the only conta that reaches a batch now is the
  // requested one, which has none: a slot 9 intervals short of the horizon cuts nothing.
  it('the requested conta is never cut at the horizon: 150 rows in two batches, two reservations, nothing deferred', async () => {
    const armazenado = AGORA_RECONCILE_MS + HORIZONTE_FILA_PRECO_RECONCILE_LI_MS - 9 * I;
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150), contadores: { avaliados: 2_000 } })],
      slotPreco: armazenado - 1,
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual(['unidade', 'unidade', 'conta-encerrada']);
    expect(m.fila.enviadas).toHaveLength(150);
    expect(estado(m).contador(F.adiadosHorizonte)).toBe(0);
    expect(estado(m).contador(F.reservasSlot)).toBe(2);
  });

  it('nothing would fit the horizon, no request ⇒ no batch: no reservation, nothing deferred, the rows naoSolicitada', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3) })],
      slotPreco: AGORA_RECONCILE_MS + HORIZONTE_FILA_PRECO_RECONCILE_LI_MS + 60_000,
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
    });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.adiadosHorizonte)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(3);
    expect(estado(m).contador(F.reservasSlot)).toBe(0);
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
  });

  it('a list reaching a batch with no request for its conta (unreachable: a coding bug) ⇒ TypeError before any slot read or enqueue', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(2) })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    // The requested run's start leaves the list; a slice with no request then meets it.
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    await expect(
      m.fase({ pedido: null }).unidade({ idx: 0, contaId: 'C1' }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
    expect(m.fila.tentativas).toEqual([]);
    // ⚠️ NEAR-MISS: the same list in a slice of the request sends.
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({
      tipo: 'conta-encerrada',
    });
    expect(m.fila.enviadas).toHaveLength(2);
  });

  it('the closed sweep-only valve stops at the round that met it (20 calls for 25 rows)', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(25) })],
      fila: filaPrecoGravadora({ desligado: true }),
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(m.raizes.chamadas).toBe(20);
    expect(estado(m).contador(F.naoEnfileirados)).toBe(25);
  });

  it('two batches in one slice: the producer root built ONCE, the conta read again ONCE', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150), contadores: { avaliados: 2_000 } })],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    const antes = leiturasDe(m, CONTA_DOC);
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual(['unidade', 'unidade', 'conta-encerrada']);
    expect(m.fila.enviadas).toHaveLength(150);
    expect(m.raizes.construidas).toBe(1);
    expect(leiturasDe(m, CONTA_DOC) - antes).toBe(1);
  });
});

describe('the conta read again at a LATER batch (a new slice)', () => {
  /** 150 candidates with a memory row each; the run start, the conta start and batch 1 run. */
  async function aposOLote1() {
    const m = await mundo({
      contas: [
        conta({
          candidatos: candidatos(150),
          contadores: { avaliados: 2_000 },
          enviadosPreco: candidatos(150).map((c) => linha(c.i)),
        }),
      ],
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    const fase = m.fase();
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    expect(await fase.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'unidade' });
    expect(m.fila.enviadas).toHaveLength(100);
    expect(m.fake.escritasEm(SLOT_PRECO)).toHaveLength(1);
    return m;
  }

  it('re-pointed since batch 1: the last 50 blocked, the list emptied, their rows dropped, ONE WARNING, tabelaMudouEmUs = the conta’s stamp, no second reservation', async () => {
    const m = await aposOLote1();
    const carimbo = m.fake.seed(CONTA_DOC, {
      ...(m.fake.ler(CONTA_DOC) ?? {}),
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-nova',
    });
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({
      tipo: 'conta-encerrada',
    });
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(50);
    expect(estado(m).candidatosPreco()).toEqual([]);
    expect(m.fila.enviadas).toHaveLength(100);
    expect(m.fake.escritasEm(SLOT_PRECO)).toHaveLength(1);
    // Only the 100 sent keep a row (one more run each); the 50 blocked rows are gone.
    expect(memoriaDe(m)).toEqual(candidatos(100).map((c) => linha(c.i, H1, 2)));
    expect(naoInfo(m).map((l) => [l.nivel, l.meta.motivo])).toEqual([['warn', 'tabela-mudou']]);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBe(relogioDoDocumentoUs(carimbo));
  });

  it('inactive since batch 1: the last 50 blocked, ONE WARNING, no stamp', async () => {
    const m = await aposOLote1();
    m.fake.seed(CONTA_DOC, { ...(m.fake.ler(CONTA_DOC) ?? {}), ativo: false });
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({
      tipo: 'conta-encerrada',
    });
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(50);
    expect(m.fila.enviadas).toHaveLength(100);
    expect(naoInfo(m).map((l) => [l.nivel, l.meta.motivo])).toEqual([['warn', 'conta-inativa']]);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBeUndefined();
  });

  it('⚠️ NEAR-MISS: the conta unchanged since batch 1 ⇒ the new slice enqueues the last 50', async () => {
    const m = await aposOLote1();
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({
      tipo: 'conta-encerrada',
    });
    expect(m.fila.enviadas).toHaveLength(150);
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(0);
    expect(m.fake.escritasEm(SLOT_PRECO)).toHaveLength(2);
    expect(naoInfo(m)).toEqual([]);
  });
});

describe('the queue refusing a send the way only a broken deploy does', () => {
  /** 25 candidates (two rounds of 20), each with a memory row; the send of p-1005 refused. */
  async function recusado(falha: Error, tentativa = 0) {
    const fila = filaPrecoGravadora({ falhar: (t) => (t.produtoId === 'p-1005' ? falha : null) });
    const m = await mundo({
      contas: [
        conta({
          candidatos: candidatos(25),
          enviadosPreco: candidatos(25).map((c) => linha(c.i)),
        }),
      ],
      fila,
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    const passos = await rodar(m, { tentativa });
    return { m, passos };
  }

  it.each([
    [
      'functions/not-found (no queue in the region)',
      falhaDoFunctions('not-found', 404),
      'FirebaseFunctionsError',
    ],
    [
      'functions/permission-denied',
      falhaDoFunctions('permission-denied', 403),
      'FirebaseFunctionsError',
    ],
    [
      'the SDK’s own config failure (no httpResponse)',
      falhaDeConfiguracaoDoFunctions('projeto'),
      'FirebaseFunctionsError',
    ],
  ] as const)(
    '%s: the conta’s round finishes, the rest dropped (naoEnfileirados), ONE ERROR with class and code only — never a throw, on any attempt',
    async (_n, falha, classe) => {
      for (const tentativa of [0, TASK_MAX_ATTEMPTS - 1]) {
        const { m, passos } = await recusado(falha, tentativa);
        expect(passos.map((p) => p.tipo)).toEqual(['unidade', 'conta-encerrada']);
        // The first round's 19 others enqueued and counted; p-1005 and the next round dropped.
        expect(m.fila.enviadas).toHaveLength(19);
        expect(m.raizes.chamadas).toBe(20);
        expect(estado(m).contador(F.enfileirados)).toBe(19);
        expect(estado(m).contador(F.naoEnfileirados)).toBe(6);
        expect(estado(m).contador('tentativasEsgotadas')).toBe(0);
        expect(estado(m).candidatosPreco()).toEqual([]);
        // The sent rows count one more run; the dropped rows leave the memory.
        const enviados = candidatos(20)
          .filter((c) => c.i !== '1005')
          .map((c) => linha(c.i, H1, 2));
        expect(memoriaDe(m)).toEqual(enviados);
        const erros = naoInfo(m);
        expect(erros.map((l) => [l.nivel, l.meta.motivo])).toEqual([
          ['error', MOTIVO_FILA_PRECO_LI.filaPrecoRecusada],
        ]);
        expect(erros[0]?.meta).toMatchObject({
          contaId: 'C1',
          classe,
          codigo: falha.code,
          naoEnfileirados: 6,
        });
        expect(falha.code).toMatch(/^functions\//);
        expect(JSON.stringify(m.log.linhas)).not.toContain(CORPO_DA_RESPOSTA_DO_TASKS);
      }
    },
  );

  it('⚠️ NEAR-MISS: a TRANSIENT Cloud Tasks failure (functions/unknown-error, answered) is the slice’s `falha` before the last attempt', async () => {
    const { m, passos } = await recusado(falhaDoFunctions('unknown-error', 503));
    expect(passos.map((p) => p.tipo)).toEqual(['unidade', 'falha']);
    // The whole batch went out but that row; nothing dropped, the row left to the retry.
    expect(m.fila.enviadas).toHaveLength(24);
    expect(idsDe(estado(m).candidatosPreco())).toEqual(['1005']);
    expect(estado(m).contador(F.naoEnfileirados)).toBe(0);
    expect(naoInfo(m)).toEqual([]);
  });
});

describe('a run whose every priced conta is skipped', () => {
  it('under `on`: every step closes its conta, no slot read, no hand-off, the run start never counted', async () => {
    const m = await mundo({
      contas: [
        conta({ candidatos: candidatos(1), contadores: { armaFalhou: 1 } }),
        conta({ contaId: 'C2', candidatos: candidatos(1, 2001), contadores: { paisConcluido: 0 } }),
      ],
    });
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual(['conta-encerrada', 'conta-encerrada']);
    expect(leiturasDe(m, SLOT_PRECO)).toBe(0);
    expect(m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI]).toBeUndefined();
    expect(m.log.linhas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: one conta to work on ⇒ the run start reads the slot once and hands off', async () => {
    const m = await mundo({
      contas: [
        conta({ candidatos: candidatos(1), contadores: { armaFalhou: 1 } }),
        conta({ contaId: 'C2', candidatos: candidatos(1, 2001) }),
      ],
      pedido: { contaId: 'C2', permitirBaixar: false },
    });
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual([
      'conta-encerrada',
      'passagem',
      'unidade',
      'conta-encerrada',
    ]);
    // The run start's read, then C2's one reservation.
    expect(leiturasDe(m, SLOT_PRECO)).toBe(2);
    expect(m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI]).toBe(1);
  });
});

describe('tabelaQuePedeRevisaoLi at the run start itself', () => {
  it('created EXACTLY at the run start and never written ⇒ 0 (a conta of this run); written since ⇒ its stamp', () => {
    const inicio = 1_800_000_000_000_000;
    const r: ContaPrecoRevistaLi = {
      contaId: 'C1',
      existe: true,
      ativo: true,
      tabelas: { normal: 'tab-n', promocional: null },
      nome: '',
      versaoUs: inicio,
      criadaUs: inicio,
    };
    expect(tabelaQuePedeRevisaoLi(r, undefined, inicio)).toBe(0);
    expect(tabelaQuePedeRevisaoLi({ ...r, versaoUs: inicio + 1 }, undefined, inicio)).toBe(
      inicio + 1,
    );
  });
});
