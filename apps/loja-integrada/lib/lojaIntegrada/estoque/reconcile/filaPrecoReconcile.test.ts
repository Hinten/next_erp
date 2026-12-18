/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f3): the price queue phase, unit by unit,
 * against `testing/fakeDb.ts` with the REAL price producer over a recording queue
 * (`testing/filaPrecoReconcileLi.ts`) and the REAL price slot writer. The gate and its numerator,
 * the in-transit deferral, the non-converging holds across runs, the dry-run that enqueues
 * nothing, the drain decided once per run, the canary, the conta re-read, the batches on
 * `slot-preco`, the names, the requested conta's bypasses and origin, and every failure class.
 * Only a request sends (the module header): every test that enqueues names its conta in the run's
 * request (`PEDIDO_C1`), and every other conta under `on` counts its rows `naoSolicitada` — so
 * the horizon, which held only the nightly's own sends, now meets no batch. Invented ids (from
 * 1000), keys and prices only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  type CandidatoPrecoLi,
  type EnviadoPrecoLi,
  ID_RECONCILE_ESTOQUE_LI,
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
import { janelaPrecoLi } from '../../preco/agendadorPreco';
import { INTERVALO_SLOT_PRECO_LOTE_LI_MS } from '../../preco/slotPrecoLi';
import { falhaDoFunctions } from '../../testing/falhaDeEnfileiramento';
import { FakeDb, asDb, grpc } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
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
import { pisoDoSlotEstoqueLi, LiSlotEstoqueEmConflitoError } from '../slotEstoqueLi';
import {
  CONTADOR_DRENAGEM_PRECO_LI,
  CONTADOR_FILA_PRECO_INICIADA_LI,
  CONTADOR_TABELA_MUDOU_LI,
} from './armasReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  HORIZONTE_FILA_PRECO_RECONCILE_LI_MS,
  LOTE_FILA_PRECO_RECONCILE_LI,
  type PassoFilaPrecoLi,
  divergenciaEmMassaPrecoLi,
  emTransitoPrecoLi,
  limitePortaoPrecoLi,
} from './filaPrecoReconcile';
import { HORIZONTE_SUBANUNCIO_RECONCILE_LI_MS, LOTE_FILA_RECONCILE_LI } from './filaReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const H1 = '1111:0:2222:0';
const H2 = '1111:0:2223:0';
const SLOT_PRECO = `reconcileEstoqueLojaIntegrada/${ID_SLOT_PRECO_RECONCILE_LI}`;
const SLOT_ESTOQUE = `reconcileEstoqueLojaIntegrada/${ID_RECONCILE_ESTOQUE_LI}`;
const I = INTERVALO_SLOT_PRECO_LOTE_LI_MS;

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };

/**
 * The run's own "Atualizar preços" request for C1. Only a request sends (module header): every
 * test of the queue's MECHANICS (batches, slot, names, canary, re-read, failures) runs on the
 * requested conta; a run without one compares, logs and sends nothing.
 */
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

/** The previous run's end, with the tabelas it priced. */
const fimAnterior = (normal = 'tab-C1', promocional: string | null = null) => ({
  execucaoId: RUN_B,
  iniciadoEmMs: 1,
  concluidoEmMs: 2,
  tabelas: { normal, promocional },
  contadores: {},
});

interface Mundo {
  readonly fake: FakeDb;
  readonly fila: ReturnType<typeof filaPrecoGravadora>;
  readonly log: ReturnType<typeof loggerGravador>;
  readonly relogio: { agora: number };
  readonly contadoresRun: Record<string, number>;
  readonly estados: Map<string, EstadoContaPrecoLi>;
  readonly contas: readonly string[];
  /** A new phase (a slice) over the same states and counters. */
  fase(o?: {
    ambiente?: AmbienteLi;
    tentativa?: number;
    semProdutor?: boolean;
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
  const relogio = { agora: AGORA_RECONCILE_MS };
  const contadoresRun: Record<string, number> = { ...o.contadoresRun };
  const fase: Mundo['fase'] = (f = {}) =>
    new FilaPrecoReconcileLi({
      db: asDb(fake),
      deps: {
        agoraMs: () => relogio.agora,
        tentativa: f.tentativa ?? 0,
        logger: log.logger,
        ...(f.semProdutor === true ? {} : { agendadorPreco: () => fila.agendador }),
      },
      execucaoId: RUN_A,
      runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
      contas,
      valvula: lerValvula(FLUXO_LI.preco, f.ambiente ?? o.ambiente ?? ON),
      pedido: o.pedido ?? null,
      estadoDe: (idx) => Promise.resolve(estados.get(contas[idx] ?? '') ?? null),
      raizCabeNoLote: () => true,
      cabe: () => true,
      contarRun: (nome, n = 1) => {
        contadoresRun[nome] = (contadoresRun[nome] ?? 0) + n;
      },
      contadorRun: (nome) => contadoresRun[nome] ?? 0,
      registrarMaximoRun: (nome, n) => {
        if (n > (contadoresRun[nome] ?? 0)) contadoresRun[nome] = n;
      },
    });
  return { fake, fila, log, relogio, contadoresRun, estados, contas, fase };
}

/**
 * Every conta through the phase, a new phase per hand-off (a slice); stops at a `falha`. Returns
 * the steps taken.
 */
async function rodar(
  m: Mundo,
  o: { ambiente?: AmbienteLi; tentativa?: number; semProdutor?: boolean } = {},
): Promise<PassoFilaPrecoLi[]> {
  const passos: PassoFilaPrecoLi[] = [];
  let fase = m.fase(o);
  let idx = 0;
  for (let n = 0; n < 500 && idx < m.contas.length; n += 1) {
    const contaId = m.contas[idx] ?? '';
    const passo = await fase.unidade({ idx, contaId });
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
const memoriaDe = (m: Mundo, c = 'C1'): EnviadoPrecoLi[] => {
  const mem = estado(m, c).memoriaPreco();
  if (mem === 'ilegivel') throw new Error('memória ilegível');
  return [...mem.values()];
};
const produtosEnviados = (m: Mundo) => m.fila.enviadas.map((e) => e.tarefa.produtoId);
const leiturasDoSlot = (m: Mundo) => m.fake.leituras.filter((c) => c === SLOT_PRECO).length;
const linhasCom = (m: Mundo, motivo: string) =>
  m.log.linhas.filter((l) => l.meta.motivo === motivo);

/* -------------------------------------------------------------------------- */
/*                                  The pure parts                             */
/* -------------------------------------------------------------------------- */

describe('the mass gate (pure)', () => {
  it('the same constants as the stock queue phase: 100 a batch, 12 h ahead', () => {
    expect(LOTE_FILA_PRECO_RECONCILE_LI).toBe(LOTE_FILA_RECONCILE_LI);
    expect(LOTE_FILA_PRECO_RECONCILE_LI).toBe(100);
    expect(HORIZONTE_FILA_PRECO_RECONCILE_LI_MS).toBe(HORIZONTE_SUBANUNCIO_RECONCILE_LI_MS);
    expect(HORIZONTE_FILA_PRECO_RECONCILE_LI_MS).toBe(12 * 3_600_000);
  });

  it('50 rows pass at any count; at 1 000 evaluated 100 pass and 101 trip; ⚠️ NEAR-MISS 51 of 400 trips (the floor)', () => {
    for (const avaliados of [0, 100, 1_000, 100_000]) {
      expect(divergenciaEmMassaPrecoLi({ restantes: 50, avaliados })).toBe(false);
    }
    expect(divergenciaEmMassaPrecoLi({ restantes: 100, avaliados: 1_000 })).toBe(false);
    expect(divergenciaEmMassaPrecoLi({ restantes: 101, avaliados: 1_000 })).toBe(true);
    expect(divergenciaEmMassaPrecoLi({ restantes: 51, avaliados: 400 })).toBe(true);
    expect([
      limitePortaoPrecoLi(400),
      limitePortaoPrecoLi(1_000),
      limitePortaoPrecoLi(1_009),
    ]).toEqual([50, 100, 100]);
  });
});

describe('emTransitoPrecoLi (pure)', () => {
  const c: CandidatoPrecoLi = { i: '1001', p: 'p-1001', d: 1, h: H1 };
  const T = { normal: 'tab-C1', promocional: null };
  const base = {
    entrada: entradaValidaPrecoLi('p-1001', { a: { c: 1111, q: null }, ap: { c: 999, q: null } }),
    candidato: c,
    tabelasDoRun: T,
    tabelasAnteriores: T,
    solicitado: false,
  };

  it('a moved target, carried, the same tabelas ⇒ in transit', () => {
    expect(emTransitoPrecoLi(base)).toBe(true);
  });

  it.each([
    ['the previous run deferred it (`tp`)', { entrada: { ...base.entrada, tp: true as const } }],
    ['a NEW link (no `ap`)', { entrada: entradaValidaPrecoLi('p-1001') }],
    ['the target did not move', { entrada: { ...base.entrada, ap: { c: 1111, q: null } } }],
    [
      'the previous run priced other tabelas',
      { tabelasAnteriores: { normal: 'tab-x', promocional: null } },
    ],
    ['no previous end', { tabelasAnteriores: null }],
    ['the run’s requested conta', { solicitado: true }],
    ['an entry of another produto', { entrada: { ...base.entrada, p: 'p-outro' } }],
    ['no entry', { entrada: undefined }],
  ])('⚠️ NEAR-MISS: %s ⇒ not in transit', (_n, over) => {
    expect(emTransitoPrecoLi({ ...base, ...over })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                   The gate                                 */
/* -------------------------------------------------------------------------- */

describe('the mass gate, through the conta start', () => {
  // The gate weighs every conta but the requested one, which it never blocks: a run with no
  // request still decides it and logs it, and the rows it passes are counted `naoSolicitada`
  // ("Only a request sends"), never enqueued.
  it('100 of 1 000 evaluated pass: no ERROR, the 100 counted naoSolicitada, nothing enqueued', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(100) })] });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(100);
    expect(linhasCom(m, 'divergencia-em-massa')).toEqual([]);
  });

  it('101 of 1 000 trip: NOTHING of the conta enqueued, ONE ERROR, counted and sampled', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(101) })] });
    await rodar(m);
    expect(m.fila.enviadas).toEqual([]);
    expect(leiturasDoSlot(m)).toBe(1);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    const e = estado(m);
    expect([e.contador(F.bloqueadoDivergencia), e.contador(F.candidatosNoPortao)]).toEqual([
      1, 101,
    ]);
    expect(e.amostra('divergencia-em-massa')).toHaveLength(101);
    expect(linhasCom(m, 'divergencia-em-massa').map((l) => [l.nivel, l.meta])).toEqual([
      ['error', expect.objectContaining({ candidatos: 101, avaliados: 1_000, limite: 100 })],
    ]);
    // The memory of the rows not enqueued is dropped; the list emptied.
    expect(e.candidatosPreco()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: 51 of 400 trip (the floor is 50)', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(51), contadores: { avaliados: 400 } })],
    });
    await rodar(m);
    expect(m.fila.enviadas).toEqual([]);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(1);
  });

  it('deferred rows are OUT of the numerator: 110 candidates of which 20 in transit pass at 1 000', async () => {
    const lista = candidatos(110);
    const entradas = Object.fromEntries(
      lista.map((c, k) => [
        c.i,
        entradaValidaPrecoLi(c.p, k < 20 ? { ap: { c: 999, q: null } } : {}),
      ]),
    );
    const m = await mundo({
      contas: [conta({ candidatos: lista, entradas, fimAnterior: fimAnterior() })],
    });
    await rodar(m);
    expect(estado(m).contador(F.emTransito)).toBe(20);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(90);
    expect(m.fila.tentativas).toEqual([]);
  });

  it('held rows are OUT of the numerator: 110 candidates of which 20 non-converging pass at 1 000', async () => {
    const lista = candidatos(110);
    const m = await mundo({
      contas: [
        conta({
          candidatos: lista,
          enviadosPreco: lista.slice(0, 20).map((c) => linha(c.i, c.h, 2)),
        }),
      ],
    });
    await rodar(m);
    expect(estado(m).contador(F.naoConverge)).toBe(20);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(90);
    expect(m.fila.tentativas).toEqual([]);
  });

  it('the byte cap’s dropped candidates are IN it: 95 kept + 10 dropped at 1 000 trip — ⚠️ NEAR-MISS 95 + 5 pass', async () => {
    const trip = await mundo({
      contas: [
        conta({
          candidatos: candidatos(95),
          contadores: { avaliados: 1_000, candidatosDescartados: 10 },
        }),
      ],
    });
    await rodar(trip);
    expect(trip.fila.enviadas).toEqual([]);
    expect(estado(trip).contador(F.candidatosNoPortao)).toBe(105);
    const passa = await mundo({
      contas: [
        conta({
          candidatos: candidatos(95),
          contadores: { avaliados: 1_000, candidatosDescartados: 5 },
        }),
      ],
    });
    await rodar(passa);
    expect(estado(passa).contador(F.bloqueadoDivergencia)).toBe(0);
    expect(estado(passa).contador(F.naoSolicitada)).toBe(95);
    expect(passa.fila.tentativas).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 In transit                                 */
/* -------------------------------------------------------------------------- */

describe('in transit, through the conta start', () => {
  const moved = (over = {}) =>
    entradaValidaPrecoLi('p-1001', { a: { c: 1111, q: null }, ap: { c: 999, q: null }, ...over });

  // Only a conta no request names is ever deferred, and such a conta sends nothing ("Only a
  // request sends"): the deferral is still decided, flagged and logged; the rows it does not
  // defer are the ones counted `naoSolicitada`.
  it('a moved target, carried, the same tabelas ⇒ deferred: `t` written on its bucket, out of naoSolicitada, its memory row dropped', async () => {
    const m = await mundo({
      contas: [
        conta({
          candidatos: candidatos(2),
          entradas: { '1001': moved(), '1002': entradaValidaPrecoLi('p-1002') },
          enviadosPreco: [linha('1001')],
          fimAnterior: fimAnterior(),
        }),
      ],
    });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    const e = estado(m);
    expect(e.contador(F.emTransito)).toBe(1);
    expect(e.contador(F.naoSolicitada)).toBe(1);
    expect(e.entrada('1001')).toMatchObject({ t: true });
    expect(e.escritasDosBaldes().map((w) => w.ref.path)).toEqual([
      'sincPrecoLojaIntegrada/C1/snapshot/09',
    ]);
    expect(memoriaDe(m)).toEqual([]);
  });

  it.each([
    ['`tp` set', { entradas: { '1001': moved({ tp: true }) }, fimAnterior: fimAnterior() }],
    [
      'a new link (no `ap`)',
      { entradas: { '1001': entradaValidaPrecoLi('p-1001') }, fimAnterior: fimAnterior() },
    ],
    [
      'the previous end’s tabelas differ',
      { entradas: { '1001': moved() }, fimAnterior: fimAnterior('tab-x') },
    ],
    ['no previous end', { entradas: { '1001': moved() } }],
  ])(
    '⚠️ NEAR-MISS: %s ⇒ not deferred (counted naoSolicitada), no bucket written',
    async (_n, over) => {
      const m = await mundo({ contas: [conta({ candidatos: candidatos(1), ...over })] });
      await rodar(m);
      expect(m.fila.tentativas).toEqual([]);
      expect(estado(m).contador(F.emTransito)).toBe(0);
      expect(estado(m).contador(F.naoSolicitada)).toBe(1);
      expect(estado(m).escritasDosBaldes()).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: the run’s requested conta is never deferred', async () => {
    const m = await mundo({
      contas: [
        conta({
          candidatos: candidatos(1),
          entradas: { '1001': moved() },
          fimAnterior: fimAnterior(),
        }),
      ],
      pedido: { contaId: 'C1', permitirBaixar: false },
    });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-1001']);
    expect(estado(m).contador(F.emTransito)).toBe(0);
  });

  it('a row that is not deferred never dirties a bucket (no `t` without a deferral)', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(5) })] });
    await rodar(m, { ambiente: DRY });
    expect(estado(m).escritasDosBaldes()).toEqual([]);
    for (let k = 0; k < 5; k += 1) expect(estado(m).entrada(String(1001 + k))?.t).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/*                         Non-convergence across runs                        */
/* -------------------------------------------------------------------------- */

describe('non-convergence across three runs', () => {
  /**
   * One run of C1 with these candidates over the memory `memoria` — by default a run C1's own
   * "Atualizar preços" request started (the holds apply to it too); returns the memory after it.
   */
  async function umaNoite(
    lista: CandidatoPrecoLi[],
    memoria: EnviadoPrecoLi[],
    pedido: PrecoSolicitadoTarefaReconcileLi | null = PEDIDO_C1,
  ) {
    const m = await mundo({
      contas: [conta({ candidatos: lista, enviadosPreco: memoria })],
      pedido,
    });
    await rodar(m);
    return { m, memoria: memoriaDe(m) };
  }

  it('the same key enqueued on runs 1 and 2 (n 1, then 2) ⇒ run 3 HOLDS it and samples it', async () => {
    const lista = candidatos(1);
    const r1 = await umaNoite(lista, []);
    expect(produtosEnviados(r1.m)).toEqual(['p-1001']);
    expect(r1.memoria).toEqual([linha('1001', H1, 1)]);
    const r2 = await umaNoite(lista, r1.memoria);
    expect(produtosEnviados(r2.m)).toEqual(['p-1001']);
    expect(r2.memoria).toEqual([linha('1001', H1, 2)]);
    const r3 = await umaNoite(lista, r2.memoria);
    expect(produtosEnviados(r3.m)).toEqual([]);
    expect(r3.memoria).toEqual([linha('1001', H1, 2)]);
    expect(estado(r3.m).contador(F.naoConverge)).toBe(1);
    expect(estado(r3.m).amostra('nao-converge')).toEqual(['p-1001']);
  });

  it('⚠️ NEAR-MISS: the store value changed (a new key) ⇒ enqueued again, n back to 1', async () => {
    const r = await umaNoite(candidatos(1, 1001, H2), [linha('1001', H1, 2)]);
    expect(produtosEnviados(r.m)).toEqual(['p-1001']);
    expect(r.memoria).toEqual([linha('1001', H2, 1)]);
  });

  it('⚠️ NEAR-MISS: a run with NO request never counts a key (nothing enqueued): the next request sends it', async () => {
    const lista = candidatos(1);
    const noturna = await umaNoite(lista, [linha('1001', H1, 1)], null);
    expect(noturna.m.fila.tentativas).toEqual([]);
    expect(estado(noturna.m).contador(F.naoSolicitada)).toBe(1);
    expect(estado(noturna.m).contador(F.naoConverge)).toBe(0);
    expect(noturna.memoria).toEqual([]);
    const pedida = await umaNoite(lista, noturna.memoria);
    expect(produtosEnviados(pedida.m)).toEqual(['p-1001']);
    expect(pedida.memoria).toEqual([linha('1001', H1, 1)]);
  });
});

/* -------------------------------------------------------------------------- */
/*                       Valve, drain, canary, revision                       */
/* -------------------------------------------------------------------------- */

describe('the valve', () => {
  it('a refused lowering is never enqueued: the queue sends only the list (a snapshot entry outside it stays put)', async () => {
    const m = await mundo({
      contas: [
        conta({
          candidatos: candidatos(1),
          entradas: {
            '1001': entradaValidaPrecoLi('p-1001'),
            '1002': entradaValidaPrecoLi('p-1002'),
          },
        }),
      ],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-1001']);
  });

  it('dry-run ENQUEUES NOTHING and never touches slot-preco: the list emptied, the memory rewritten, ONE INFO', async () => {
    const m = await mundo({
      ambiente: DRY,
      contas: [conta({ candidatos: candidatos(3), enviadosPreco: [linha('1001'), linha('2001')] })],
    });
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual(['conta-encerrada']);
    expect(m.fila.tentativas).toEqual([]);
    expect(leiturasDoSlot(m)).toBe(0);
    expect(m.fake.ler(SLOT_PRECO)).toBeUndefined();
    expect(estado(m).candidatosPreco()).toEqual([]);
    // The read finished: none of these rows is kept.
    expect(memoriaDe(m)).toEqual([]);
    expect(m.log.linhas.filter((l) => l.msg.endsWith('fila de preço da conta'))).toEqual([
      expect.objectContaining({
        nivel: 'info',
        meta: expect.objectContaining({ modo: 'dry-run', candidatos: 3, enfileiraveis: 0 }),
      }),
    ]);
    expect(m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI]).toBe(1);
  });

  it('⚠️ NEAR-MISS: `on` reads the slot ONCE, hands off, then reserves and enqueues', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(3) })], pedido: PEDIDO_C1 });
    const passos = await rodar(m);
    expect(passos.map((p) => p.tipo)).toEqual(['passagem', 'unidade', 'conta-encerrada']);
    expect(m.fila.enviadas).toHaveLength(3);
    expect(m.fake.escritasEm(SLOT_PRECO)).toHaveLength(1);
  });

  it('the run start hands off BEFORE any reservation: filaPrecoIniciada counted, nothing reserved yet', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(3) })] });
    const passo = await m.fase().unidade({ idx: 0, contaId: 'C1' });
    expect(passo).toEqual({ tipo: 'passagem' });
    expect(m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI]).toBe(1);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect(estado(m).contador(F.filaIniciada)).toBe(0);
  });

  it('a stored memory that does not move is NOT written (a read that never started keeps it whole)', async () => {
    const m = await mundo({
      ambiente: DRY,
      contas: [
        conta({
          contadores: { leituraEncerrada: 1, leituraCompleta: 0 },
          enviadosPreco: [linha('1001'), linha('1002', H2, 2)],
        }),
      ],
    });
    await rodar(m, { ambiente: DRY });
    expect(
      estado(m)
        .escritasDaRaiz()
        .map((w) => (w.tipo === 'gravar' ? Object.keys(w.dados) : [])),
    ).toEqual([['execucaoPreco']]);
  });

  it('the valve changed `on` → `dry-run` between the start and a batch: the rest dropped, ONE INFO `valvula`', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150), contadores: { avaliados: 2_000 } })],
      pedido: PEDIDO_C1,
    });
    const fase = m.fase();
    expect((await fase.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('passagem');
    const nova = m.fase();
    expect((await nova.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('unidade');
    expect((await nova.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('unidade');
    expect(m.fila.enviadas).toHaveLength(100);
    const seca = m.fase({ ambiente: DRY });
    expect((await seca.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('conta-encerrada');
    expect(m.fila.enviadas).toHaveLength(100);
    expect(estado(m).contador(F.naoEnfileirados)).toBe(50);
    expect(estado(m).candidatosPreco()).toEqual([]);
    expect(linhasCom(m, 'valvula')).toHaveLength(1);
    // The rows left without an enqueue lose their memory; the enqueued keep theirs.
    expect(memoriaDe(m)).toHaveLength(100);
  });
});

describe('the drain', () => {
  it('slot-preco in the future ⇒ nothing nightly enqueued, ONE INFO, drenagem on the conta', async () => {
    const futuro = AGORA_RECONCILE_MS + 3_600_000;
    const m = await mundo({ contas: [conta({ candidatos: candidatos(3) })], slotPreco: futuro });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(m.contadoresRun[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(estado(m).contador(F.drenagem)).toBe(1);
    expect(estado(m).contador(F.adiadosDrenagem)).toBe(3);
    expect(linhasCom(m, 'drenagem-em-curso').map((l) => l.meta.horizonteMs)).toEqual([3_600_000]);
    expect(m.fake.ler(SLOT_PRECO)).toEqual({ proximoSlotMs: futuro });
  });

  // A conta with no request sends nothing either way ("Only a request sends"): what the drain
  // decides for it is WHICH counter its rows land in — `adiadosDrenagem` under a drain,
  // `naoSolicitada` otherwise.
  it('⚠️ NEAR-MISS: a stored instant AT now is no drain: the rows counted naoSolicitada, not adiadosDrenagem', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(1) })],
      slotPreco: AGORA_RECONCILE_MS,
    });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(m.contadoresRun[CONTADOR_DRENAGEM_PRECO_LI]).toBeUndefined();
    expect([
      estado(m).contador(F.drenagem),
      estado(m).contador(F.adiadosDrenagem),
      estado(m).contador(F.naoSolicitada),
    ]).toEqual([0, 0, 1]);
  });

  it('decided ONCE per run: the requested first conta’s own reservation never drains the second', async () => {
    const m = await mundo({
      contas: [
        conta({ candidatos: candidatos(2) }),
        conta({ contaId: 'C2', candidatos: candidatos(2, 2001) }),
      ],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-1001', 'p-1002']);
    // The run start's read, then C1's one reservation; C2 reaches no batch.
    expect(leiturasDoSlot(m)).toBe(2);
    expect(m.contadoresRun[CONTADOR_DRENAGEM_PRECO_LI]).toBeUndefined();
    expect([
      estado(m, 'C2').contador(F.drenagem),
      estado(m, 'C2').contador(F.naoSolicitada),
    ]).toEqual([0, 2]);
  });

  it('the slot read failing on the LAST attempt fails CLOSED: nothing nightly enqueued, ONE ERROR', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(2) })] });
    m.fake.falharLeitura(SLOT_PRECO, grpc(14, 'UNAVAILABLE'));
    await rodar(m, { tentativa: TASK_MAX_ATTEMPTS - 1 });
    expect(m.fila.tentativas).toEqual([]);
    expect(m.contadoresRun[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(linhasCom(m, 'tentativas-esgotadas').map((l) => l.nivel)).toEqual(['error']);
  });

  it('⚠️ NEAR-MISS: before the last attempt the read’s failure is the slice’s `falha`, nothing counted', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(2) })] });
    const erro = grpc(14, 'UNAVAILABLE');
    m.fake.falharLeitura(SLOT_PRECO, erro);
    expect(await m.fase().unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'falha', erro });
    expect(m.contadoresRun).toEqual({});
  });
});

describe('the canary', () => {
  it('only `<conta>:<store id>` entries are enqueued; the rest counted foraDoCanario, their rows dropped', async () => {
    const m = await mundo({
      ambiente: { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: 'C1:1002,C9:1001' },
      contas: [conta({ candidatos: candidatos(3), enviadosPreco: [linha('1001'), linha('1003')] })],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-1002']);
    expect(estado(m).contador(F.foraDoCanario)).toBe(2);
    expect(memoriaDe(m)).toEqual([linha('1002')]);
  });
});

describe('the conta re-read', () => {
  it('re-pointed at another tabela: its rows dropped, ONE WARNING, tabelaMudouEmUs = the conta’s stamp', async () => {
    const fake = new FakeDb();
    semearNaFilaPrecoLi(fake, { contas: [conta({ candidatos: candidatos(2) })] });
    const carimbo = fake.seed('integracao/C1', {
      ...(fake.ler('integracao/C1') ?? {}),
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-nova',
    });
    const m = await mundo({ contas: [conta()], fake, pedido: PEDIDO_C1 });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(2);
    expect(
      m.log.linhas.filter((l) => l.meta.motivo === 'tabela-mudou').map((l) => l.nivel),
    ).toEqual(['warn']);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBe(relogioDoDocumentoUs(carimbo));
    expect(memoriaDe(m)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the same re-point, NO request ⇒ never re-read: no WARNING, no stamp, the rows counted naoSolicitada', async () => {
    const fake = new FakeDb();
    semearNaFilaPrecoLi(fake, { contas: [conta({ candidatos: candidatos(2) })] });
    fake.seed('integracao/C1', {
      ...(fake.ler('integracao/C1') ?? {}),
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-nova',
    });
    const m = await mundo({ contas: [conta()], fake });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(2);
    expect(linhasCom(m, 'tabela-mudou')).toEqual([]);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBeUndefined();
  });

  it.each([
    ['its normal tabela removed', { tabelaNormalOuterRef: null }],
    ['inactive', { ativo: false }],
  ])('⚠️ NEAR-MISS: %s ⇒ rows dropped, no stamp', async (_n, over) => {
    const fake = new FakeDb();
    semearNaFilaPrecoLi(fake, { contas: [conta({ candidatos: candidatos(2), conta: over })] });
    const m = await mundo({ contas: [conta()], fake, pedido: PEDIDO_C1 });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.candidatosBloqueados)).toBe(2);
    expect(m.contadoresRun[CONTADOR_TABELA_MUDOU_LI]).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/*                         Batches, slot, names, horizon                       */
/* -------------------------------------------------------------------------- */

describe('the batches on slot-preco', () => {
  it('at most 100 a batch, ONE reservation of exactly its size, 8 s apart, on slot-preco — never atual', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150), contadores: { avaliados: 2_000 } })],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(m.fila.enviadas).toHaveLength(150);
    const escritas = m.fake.escritasEm(SLOT_PRECO).map((e) => e.dados);
    const piso = pisoDoSlotEstoqueLi(AGORA_RECONCILE_MS);
    expect(escritas).toEqual([
      { proximoSlotMs: piso + 100 * I },
      { proximoSlotMs: piso + 150 * I },
    ]);
    // The run document (the stock slot's home) never moves for price.
    expect(m.fake.escritasEm(SLOT_ESTOQUE)).toEqual([]);
    expect(m.fake.ler(SLOT_ESTOQUE)?.proximoSlotMs).toBeUndefined();
    const instantes = m.fila.enviadas.map((e) => e.scheduleTime.getTime());
    expect(instantes.slice(0, 3)).toEqual([piso, piso + I, piso + 2 * I]);
    expect(new Set(instantes).size).toBe(150);
    expect(estado(m).contador(F.reservasSlot)).toBe(2);
    expect(estado(m).contador(F.enfileirados)).toBe(150);
  });

  it('sends in the candidates’ one order (the most under-priced first)', async () => {
    const lista: CandidatoPrecoLi[] = [
      { i: '1001', p: 'p-a', d: -5, h: H1 },
      { i: '1002', p: 'p-b', d: 30, h: H1 },
      { i: '1003', p: 'p-c', d: 30, h: H1 },
      { i: '1004', p: 'p-d', d: 7, h: H1 },
    ];
    const m = await mundo({ contas: [conta({ candidatos: lista })], pedido: PEDIDO_C1 });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-b', 'p-c', 'p-d', 'p-a']);
  });

  it('ids-only tasks, named by the RUN’s window — ⚠️ NEAR-MISS: never the clock’s at the enqueue', async () => {
    const m = await mundo({
      contas: [
        conta({ candidatos: candidatos(2), tabelas: { normal: 'tab-C1', promocional: 'tab-pr' } }),
      ],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    const janela = janelaPrecoLi(INICIO_RUN_RECONCILE_MS);
    expect(janela).not.toBe(janelaPrecoLi(AGORA_RECONCILE_MS));
    expect(m.fila.enviadas.map((e) => e.tarefa)).toEqual(
      ['p-1001', 'p-1002'].map((produtoId) => ({
        tipo: 'preco',
        contaId: 'C1',
        produtoId,
        origem: 'atualizacao',
        janela,
        geracao: 0,
        baixar: false,
        tabelaNormalId: 'tab-C1',
        tabelaPromocionalId: 'tab-pr',
      })),
    );
  });

  // The 12 h horizon held the nightly's own sends, which no longer exist ("Only a request
  // sends"): a conta with no request reaches no batch at all, so nothing is reserved, deferred or
  // enqueued whatever the slot holds; the requested conta has no horizon (below).
  it('no request ⇒ no batch whatever the slot: no reservation, no adiadosHorizonte, the rows counted naoSolicitada', async () => {
    const armazenado = AGORA_RECONCILE_MS + HORIZONTE_FILA_PRECO_RECONCILE_LI_MS - I;
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(5) })],
      slotPreco: armazenado - 1,
    });
    // A stored instant in the future is a drain: the run start sees none (the drain is tested apart).
    m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI] = 1;
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect(leiturasDoSlot(m)).toBe(0);
    expect(estado(m).contador(F.adiadosHorizonte)).toBe(0);
    expect(estado(m).contador(F.reservasSlot)).toBe(0);
    expect(estado(m).contador(F.naoSolicitada)).toBe(5);
    expect(memoriaDe(m)).toEqual([]);
    expect(m.log.linhas.filter((l) => l.msg.includes('no horizonte'))).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the requested conta has NO horizon — enqueued past 12 h, within the schedule limit', async () => {
    const armazenado = AGORA_RECONCILE_MS + HORIZONTE_FILA_PRECO_RECONCILE_LI_MS + 60_000;
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3) })],
      slotPreco: armazenado,
      pedido: { contaId: 'C1', permitirBaixar: false },
    });
    m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI] = 1;
    await rodar(m);
    expect(m.fila.enviadas.map((e) => e.scheduleTime.getTime())).toEqual([
      armazenado,
      armazenado + I,
      armazenado + 2 * I,
    ]);
  });

  it('past the schedule limit ⇒ ONE ERROR `slot-preco-esgotado`, nothing enqueued, the rest counted and dropped', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3), enviadosPreco: [linha('1001')] })],
      slotPreco: AGORA_RECONCILE_MS + 29 * 24 * 3_600_000,
      pedido: { contaId: 'C1', permitirBaixar: false },
    });
    m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI] = 1;
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.slotEsgotado)).toBe(3);
    expect(linhasCom(m, 'slot-preco-esgotado').map((l) => l.nivel)).toEqual(['error']);
    expect(memoriaDe(m)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                       The run's requested conta                            */
/* -------------------------------------------------------------------------- */

describe('only a request sends (module header)', () => {
  const duasContas = () => [
    conta({ candidatos: candidatos(3) }),
    conta({ contaId: 'C2', candidatos: candidatos(2, 2001) }),
  ];
  const resumoDe = (m: Mundo, contaId: string) =>
    m.log.linhas.find((l) => l.msg.endsWith('fila de preço da conta') && l.meta.contaId === contaId)
      ?.meta;

  it('on + canary `*`, a request for C1: only C1’s rows enqueued (all `atualizacao`); C2 counted naoSolicitada, bloqueio `nao-solicitada`, nothing of it reserved', async () => {
    const m = await mundo({ contas: duasContas(), pedido: PEDIDO_C1 });
    await rodar(m);
    expect(m.fila.tentativas).toHaveLength(3);
    expect(
      m.fila.enviadas.map((e) => [e.tarefa.contaId, e.tarefa.produtoId, e.tarefa.origem]),
    ).toEqual([
      ['C1', 'p-1001', 'atualizacao'],
      ['C1', 'p-1002', 'atualizacao'],
      ['C1', 'p-1003', 'atualizacao'],
    ]);
    expect([estado(m).contador(F.naoSolicitada), estado(m).contador(F.enfileirados)]).toEqual([
      0, 3,
    ]);
    const c2 = estado(m, 'C2');
    expect([c2.contador(F.naoSolicitada), c2.contador(F.enfileirados)]).toEqual([2, 0]);
    expect(c2.contador(F.reservasSlot)).toBe(0);
    expect(c2.candidatosPreco()).toEqual([]);
    expect(resumoDe(m, 'C2')).toMatchObject({
      modo: 'on',
      bloqueio: 'nao-solicitada',
      restantes: 2,
      enfileiraveis: 0,
    });
    expect(resumoDe(m, 'C1')).toMatchObject({ bloqueio: null, enfileiraveis: 3 });
    // ONE reservation, C1's.
    expect(m.fake.escritasEm(SLOT_PRECO)).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: the same run under `dry-run` counts NO naoSolicitada (and enqueues nothing)', async () => {
    const m = await mundo({ ambiente: DRY, contas: duasContas(), pedido: PEDIDO_C1 });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect([
      estado(m).contador(F.naoSolicitada),
      estado(m, 'C2').contador(F.naoSolicitada),
    ]).toEqual([0, 0]);
    expect(resumoDe(m, 'C2')).toMatchObject({ modo: 'dry-run', bloqueio: null });
  });

  it('⚠️ NEAR-MISS: no request at all (the nightly) under `on` ⇒ every conta naoSolicitada, nothing enqueued, slot-preco never written', async () => {
    const m = await mundo({ contas: duasContas() });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
    expect([
      estado(m).contador(F.naoSolicitada),
      estado(m, 'C2').contador(F.naoSolicitada),
    ]).toEqual([3, 2]);
  });
});

describe('the run’s requested conta (precoSolicitado)', () => {
  it.each([true, false])(
    'its sends are `atualizacao` with its permitirBaixar (%s); the other conta sends nothing (naoSolicitada)',
    async (permitirBaixar) => {
      const m = await mundo({
        contas: [
          conta({ candidatos: candidatos(1) }),
          conta({ contaId: 'C2', candidatos: candidatos(1, 2001) }),
        ],
        pedido: { contaId: 'C1', permitirBaixar },
      });
      await rodar(m);
      expect(
        m.fila.enviadas.map((e) => [e.tarefa.contaId, e.tarefa.origem, e.tarefa.baixar]),
      ).toEqual([['C1', 'atualizacao', permitirBaixar]]);
      expect(estado(m, 'C2').contador(F.naoSolicitada)).toBe(1);
    },
  );

  it('⚠️ NEAR-MISS: a request naming ANOTHER conta lifts nothing for this one', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(101) })],
      pedido: { contaId: 'C9', permitirBaixar: true },
    });
    await rodar(m);
    expect(m.fila.tentativas).toEqual([]);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(1);
  });

  it('bypasses the gate and the drain', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150) })],
      slotPreco: AGORA_RECONCILE_MS + 3_600_000,
      pedido: { contaId: 'C1', permitirBaixar: false },
    });
    await rodar(m);
    expect(m.contadoresRun[CONTADOR_DRENAGEM_PRECO_LI]).toBe(1);
    expect(m.fila.enviadas).toHaveLength(150);
    expect(estado(m).contador(F.bloqueadoDivergencia)).toBe(0);
  });

  it('but NOT the canary, NOT the valve, NOT the non-converging holds', async () => {
    const pedido = { contaId: 'C1', permitirBaixar: false };
    const canario = await mundo({
      ambiente: { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: 'C1:1001' },
      contas: [conta({ candidatos: candidatos(2) })],
      pedido,
    });
    await rodar(canario);
    expect(produtosEnviados(canario)).toEqual(['p-1001']);
    const seca = await mundo({
      ambiente: DRY,
      contas: [conta({ candidatos: candidatos(2) })],
      pedido,
    });
    await rodar(seca);
    expect(seca.fila.tentativas).toEqual([]);
    const retida = await mundo({
      contas: [conta({ candidatos: candidatos(2), enviadosPreco: [linha('1001', H1, 2)] })],
      pedido,
    });
    await rodar(retida);
    expect(produtosEnviados(retida)).toEqual(['p-1002']);
  });
});

/* -------------------------------------------------------------------------- */
/*                                   Failures                                  */
/* -------------------------------------------------------------------------- */

describe('failures', () => {
  it('a strict-parse refusal (ZodError) ⇒ recusadosFila, its row dropped; the others enqueued', async () => {
    const fila = filaPrecoGravadora({
      falhar: (t) => (t.produtoId === 'p-1002' ? new ZodError([]) : null),
    });
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3), enviadosPreco: [linha('1002')] })],
      fila,
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(produtosEnviados(m)).toEqual(['p-1001', 'p-1003']);
    expect(estado(m).contador(F.recusadosFila)).toBe(1);
    expect(memoriaDe(m).map((l) => l.i)).toEqual(['1001', '1003']);
    expect(estado(m).candidatosPreco()).toEqual([]);
  });

  it('the closed sweep-only valve ⇒ ONE WARNING, the rest naoEnfileirados, the list dropped', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3) })],
      fila: filaPrecoGravadora({ desligado: true }),
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(m.fila.enviadas).toEqual([]);
    expect(estado(m).contador(F.naoEnfileirados)).toBe(3);
    expect(
      m.log.linhas.filter((l) => l.msg.includes('tarefas desligadas')).map((l) => l.nivel),
    ).toEqual(['warn']);
    expect(estado(m).candidatosPreco()).toEqual([]);
  });

  it('a transient enqueue failure: the batch finishes, then `falha`; the enqueued left the list', async () => {
    const fila = filaPrecoGravadora({
      falhar: (t) => (t.produtoId === 'p-1002' ? falhaDoFunctions('unknown-error') : null),
    });
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3) })],
      fila,
      pedido: PEDIDO_C1,
    });
    const passos = await rodar(m);
    expect(passos.at(-1)).toMatchObject({ tipo: 'falha' });
    expect(produtosEnviados(m)).toEqual(['p-1001', 'p-1003']);
    expect(
      estado(m)
        .candidatosPreco()
        .map((c) => c.i),
    ).toEqual(['1002']);
  });

  it('the same on the LAST attempt ⇒ naoEnfileirados, ONE ERROR, conta-encerrada', async () => {
    const fila = filaPrecoGravadora({
      falhar: (t) => (t.produtoId === 'p-1002' ? falhaDoFunctions('unknown-error') : null),
    });
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(3) })],
      fila,
      pedido: PEDIDO_C1,
    });
    const passos = await rodar(m, { tentativa: TASK_MAX_ATTEMPTS - 1 });
    expect(passos.at(-1)).toEqual({ tipo: 'conta-encerrada' });
    expect(estado(m).contador(F.naoEnfileirados)).toBe(1);
    expect(estado(m).contador('tentativasEsgotadas')).toBe(1);
    expect(linhasCom(m, 'tentativas-esgotadas').map((l) => l.nivel)).toEqual(['error']);
    expect(memoriaDe(m).map((l) => l.i)).toEqual(['1001', '1003']);
  });

  it('the slot’s contention ⇒ `falha` — ⚠️ NEAR-MISS: contained on the last attempt', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(2) })], pedido: PEDIDO_C1 });
    m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI] = 1;
    const fase = m.fase();
    // Every write of the slot loses to another writer.
    const outro = (k: number): void => {
      m.fake.antesDaProximaEscrita(SLOT_PRECO, async () => {
        m.fake.seed(SLOT_PRECO, { proximoSlotMs: AGORA_RECONCILE_MS + k * 1_000 });
        if (k < 10) outro(k + 1);
        await Promise.resolve();
      });
    };
    outro(1);
    expect((await fase.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('unidade');
    const passo = await fase.unidade({ idx: 0, contaId: 'C1' });
    expect(passo.tipo).toBe('falha');
    expect(passo.tipo === 'falha' ? passo.erro : null).toBeInstanceOf(LiSlotEstoqueEmConflitoError);
    outro(1);
    const ultima = m.fase({ tentativa: TASK_MAX_ATTEMPTS - 1 });
    expect(await ultima.unidade({ idx: 0, contaId: 'C1' })).toEqual({ tipo: 'conta-encerrada' });
    expect(estado(m).contador(F.naoEnfileirados)).toBe(2);
  });

  it('no producer bound, under `on` ⇒ TypeError BEFORE any slot read or write', async () => {
    const m = await mundo({ contas: [conta({ candidatos: candidatos(2) })], pedido: PEDIDO_C1 });
    m.contadoresRun[CONTADOR_FILA_PRECO_INICIADA_LI] = 1;
    const fase = m.fase({ semProdutor: true });
    expect((await fase.unidade({ idx: 0, contaId: 'C1' })).tipo).toBe('unidade');
    await expect(fase.unidade({ idx: 0, contaId: 'C1' })).rejects.toBeInstanceOf(TypeError);
    expect(leiturasDoSlot(m)).toBe(0);
    expect(m.fake.escritasEm(SLOT_PRECO)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: no producer under `dry-run` ⇒ no error (no send is due)', async () => {
    const m = await mundo({ ambiente: DRY, contas: [conta({ candidatos: candidatos(2) })] });
    const passos = await rodar(m, { semProdutor: true });
    expect(passos.map((p) => p.tipo)).toEqual(['conta-encerrada']);
  });

  it('a replay after a lost checkpoint re-reserves LATER instants on the advanced slot, yet re-meets every send by NAME: none doubled', async () => {
    const m = await mundo({
      contas: [conta({ candidatos: candidatos(150), contadores: { avaliados: 2_000 } })],
      pedido: PEDIDO_C1,
    });
    await rodar(m);
    expect(m.fila.enviadas).toHaveLength(150);
    const primeiraPassada = m.fake.escritasEm(SLOT_PRECO).map((e) => e.dados?.proximoSlotMs);
    expect(primeiraPassada).toHaveLength(2);
    // The same fake: the root as last stored (its whole list, no queue start), the slot as this
    // run's batches left it, the run start already stored (as its own hand-off keeps it).
    const again = await mundo({
      contas: [conta()],
      fake: m.fake,
      fila: m.fila,
      contadoresRun: { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 },
      pedido: PEDIDO_C1,
    });
    await rodar(again);
    expect(m.fila.enviadas).toHaveLength(150);
    expect(m.fila.tentativas).toHaveLength(300);
    // Two more reservations, each past the first passada's last instant: other instants, the
    // same names (the run's window).
    const todas = m.fake.escritasEm(SLOT_PRECO).map((e) => Number(e.dados?.proximoSlotMs));
    expect(todas).toHaveLength(4);
    expect(todas[2]).toBeGreaterThan(Number(primeiraPassada[1]));
    expect(new Set(m.fila.tentativas.slice(150))).toEqual(new Set(m.fila.tentativas.slice(0, 150)));
  });

  it('a conta not priced, whose arm failed, or whose parents phase did not conclude: skipped, no line, no write', async () => {
    const m = await mundo({
      contas: [
        conta({ candidatos: candidatos(1), contadores: { armaFalhou: 1 } }),
        conta({ contaId: 'C2', candidatos: candidatos(1, 2001), contadores: { paisConcluido: 0 } }),
      ],
      ambiente: DRY,
    });
    await rodar(m);
    expect(estado(m).contador(F.filaIniciada)).toBe(0);
    expect(estado(m, 'C2').contador(F.filaIniciada)).toBe(0);
    expect(m.log.linhas).toEqual([]);
  });
});
