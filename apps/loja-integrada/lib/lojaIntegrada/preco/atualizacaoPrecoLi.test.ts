/**
 * `atualizacaoPrecoLi.ts` (master plan step 13, PR 13-g): "Atualizar preços" — the run's id, the
 * whole first slice through the REAL reads-queue producer, the lease before the slot, the drain
 * check and the open avisos that lift it, the 202's sentences. The last section is the SEAM: the
 * REAL queue phase and price end (through `despacharReconcileEstoqueLi`, the shipped harness
 * imported) decide the avisos this core then reads, over one `testing/fakeDb.ts`. The global
 * `fetch` throws; invented ids.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  type CandidatoPrecoLi,
  ID_EXECUCAO_ESTOQUE_LI_REGEX,
  MODO_PRECO_LI,
  type PrecoSolicitadoTarefaReconcileLi,
  TIPO_AVISO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  chaveDeAviso,
  idTarefaReconcileEstoqueLi,
  tarefaReconcileEstoqueLiSchema,
} from '@delfrance/schemas';

import { CANARIO_ENV_LI, VALVULA_ENV_LI } from '../core/valvulas';
import {
  type AgendadorReconcileEstoqueLi,
  type FilaReconcileEstoqueLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
  criarAgendadorReconcileEstoqueLi,
} from '../estoque/reconcile/agendadorReconcile';
import { despacharReconcileEstoqueLi } from '../estoque/reconcile/despachoReconcile';
import { idExecucaoManualLi } from '../estoque/reconcile/reconcileManualLi';
import { FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import { falhaDoFunctions } from '../testing/falhaDeEnfileiramento';
import { filaPrecoGravadora, semearNaFilaPrecoLi } from '../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
} from '../testing/reconcileEstoqueLi';
import {
  PREFIXO_EXECUCAO_PRECO_LI,
  idExecucaoPrecoLi,
  iniciarAtualizacaoPrecoLi,
  mensagemAtualizacaoPrecoLi,
} from './atualizacaoPrecoLi';

beforeEach(() => {
  __resetAllReadCaches();
  vi.stubGlobal('fetch', () => {
    throw new Error('atualizacaoPrecoLi.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  vi.unstubAllGlobals();
});

const AGORA = AGORA_RECONCILE_MS;
const MINUTO = Math.floor(AGORA / 60_000) * 60_000;
const SLOT = 'reconcileEstoqueLojaIntegrada/slot-preco';
/** Bulk sends queued for hours. */
const DRENANDO = AGORA + 6 * 3_600_000;

const parado = (conta: string, entidade: string) =>
  `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoParado, conta, entidade })}`;
const divergencia = (conta: string) => parado(conta, 'divergencia-em-massa');
const naoBaixado = (conta: string) =>
  `avisos/${chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado, conta })}`;

const idDe = (contaId: string, permitirBaixar: boolean, agoraMs = AGORA) =>
  idExecucaoPrecoLi({ contaId, permitirBaixar, agoraMs });

/** The reads queue behind the REAL producer: every whole payload, a repeated name refused. */
function filaLeituraGravadora() {
  const nomes = new Set<string>();
  const enviados: { readonly tarefa: unknown; readonly opcoes: unknown }[] = [];
  const fila: FilaReconcileEstoqueLi = {
    async enqueue(tarefa, opcoes) {
      await Promise.resolve();
      if (nomes.has(opcoes.id)) throw falhaDoFunctions('task-already-exists', 409);
      nomes.add(opcoes.id);
      enviados.push({ tarefa, opcoes });
    },
  };
  return {
    enviados,
    agendador: criarAgendadorReconcileEstoqueLi({ fila: () => fila, desligado: false }),
  };
}

async function pedir(
  db: FakeDb,
  o: {
    readonly contaId?: string;
    readonly permitirBaixar?: boolean;
    readonly agoraMs?: number;
    readonly agendador?: () => AgendadorReconcileEstoqueLi;
  } = {},
) {
  const g = filaLeituraGravadora();
  const r = await iniciarAtualizacaoPrecoLi({
    db: asDb(db),
    contaId: o.contaId ?? 'C1',
    permitirBaixar: o.permitirBaixar ?? false,
    agendador: o.agendador ?? (() => g.agendador),
    agoraMs: o.agoraMs ?? AGORA,
  });
  return { r, enviados: g.enviados };
}

function seedLease(db: FakeDb, over: Record<string, unknown> = {}): void {
  db.seed(CAMINHO_RUN_RECONCILE_LI, {
    execucaoId: RUN_A,
    seq: 3,
    iniciadoEmMs: AGORA - 3_600_000,
    emExecucaoAteMs: AGORA + 3_600_000,
    ...over,
  });
}

/* -------------------------------------------------------------------------- */
/*                                 The run's id                               */
/* -------------------------------------------------------------------------- */

describe('idExecucaoPrecoLi', () => {
  it('estoque-reconcile-preco-<ms of the minute>-<b|n>-<16 hex>: inside the run grammar, one id for every ms of a minute', () => {
    expect(idDe('C1', false)).toMatch(
      new RegExp(`^estoque-reconcile-preco-${String(MINUTO)}-n-[0-9a-f]{16}$`),
    );
    expect(idDe('C1', true)).toMatch(/-b-[0-9a-f]{16}$/);
    expect(ID_EXECUCAO_ESTOQUE_LI_REGEX.test(idDe('C1', false))).toBe(true);
    expect(idDe('C1', false, MINUTO)).toBe(idDe('C1', false, MINUTO + 59_999));
  });

  it('⚠️ NEAR-MISS: the other choice, another conta, the next minute and the stock button in the same minute each name another run', () => {
    const ids = [
      idDe('C1', false),
      idDe('C1', true),
      idDe('C2', false),
      // Document ids are case-sensitive.
      idDe('c1', false),
      idDe('C1', false, MINUTO + 60_000),
      idExecucaoManualLi(AGORA),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    expect(idExecucaoManualLi(AGORA).startsWith(`${PREFIXO_EXECUCAO_PRECO_LI}-`)).toBe(false);
  });

  it('a 128-character conta id still makes a task that parses', () => {
    const contaId = 'c'.repeat(128);
    const tarefa = {
      tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
      execucaoId: idDe(contaId, true),
      seq: 0,
      precoSolicitado: { contaId, permitirBaixar: true },
    };
    expect(tarefaReconcileEstoqueLiSchema.parse(tarefa)).toEqual(tarefa);
  });
});

/* -------------------------------------------------------------------------- */
/*                          The first slice, and the reads                    */
/* -------------------------------------------------------------------------- */

describe('iniciarAtualizacaoPrecoLi — the enqueue', () => {
  it.each([false, true])(
    'permitirBaixar %s: the WHOLE first slice through the REAL producer, no delay; two masked reads, no query, no write',
    async (permitirBaixar) => {
      const db = new FakeDb();
      const getAll = vi.spyOn(db, 'getAll');
      const { r, enviados } = await pedir(db, { permitirBaixar });
      const execucaoId = idDe('C1', permitirBaixar);
      expect(r).toEqual({ tipo: 'enfileirado', execucaoId, atrasDaFila: false });
      expect(enviados).toEqual([
        {
          tarefa: {
            tipo: 'estoque-reconcile',
            execucaoId,
            seq: 0,
            precoSolicitado: { contaId: 'C1', permitirBaixar },
          },
          opcoes: { id: idTarefaReconcileEstoqueLi(execucaoId, 0) },
        },
      ]);
      expect(db.leituras).toEqual([CAMINHO_RUN_RECONCILE_LI, SLOT]);
      expect(getAll.mock.calls.map((c) => c.at(-1))).toEqual([
        { fieldMask: ['execucaoId', 'seq', 'emExecucaoAteMs', 'iniciadoEmMs'] },
        { fieldMask: ['proximoSlotMs'] },
      ]);
      expect(db.consultas).toEqual([]);
      expect(db.escritas).toEqual([]);
    },
  );

  it('a double click: one minute ⇒ ONE task and the same answer; the next minute and the other choice ⇒ another task each', async () => {
    const db = new FakeDb();
    const g = filaLeituraGravadora();
    const agendador = () => g.agendador;
    const a = await pedir(db, { agendador, agoraMs: MINUTO });
    const b = await pedir(db, { agendador, agoraMs: MINUTO + 59_999 });
    expect(b.r).toEqual(a.r);
    expect(g.enviados).toHaveLength(1);
    await pedir(db, { agendador, agoraMs: MINUTO + 60_000 });
    await pedir(db, { agendador, agoraMs: MINUTO, permitirBaixar: true });
    expect(g.enviados).toHaveLength(3);
  });

  it('the closed valve ⇒ tarefas-desligadas; a transient Cloud Tasks failure and a Firestore failure are RETHROWN', async () => {
    const desligada = agendadorGravador(() => new LiTarefasDesligadasError());
    expect((await pedir(new FakeDb(), { agendador: () => desligada.agendador })).r).toEqual({
      tipo: 'tarefas-desligadas',
      execucaoId: idDe('C1', false),
    });
    const transitoria = agendadorGravador(
      () =>
        new LiTarefasTransitoriasError('FirebaseFunctionsError', 'functions/unknown-error', 503),
    );
    await expect(
      pedir(new FakeDb(), { agendador: () => transitoria.agendador }),
    ).rejects.toBeInstanceOf(LiTarefasTransitoriasError);

    for (const caminho of [CAMINHO_RUN_RECONCILE_LI, SLOT, divergencia('C1')]) {
      const db = new FakeDb();
      db.seed(SLOT, { proximoSlotMs: DRENANDO });
      db.falharLeitura(caminho, grpc(14, 'indisponível (inventado)'));
      const g = filaLeituraGravadora();
      await expect(pedir(db, { agendador: () => g.agendador }), caminho).rejects.toThrow(
        'indisponível',
      );
      expect(g.enviados).toEqual([]);
    }
  });
});

describe('iniciarAtualizacaoPrecoLi — the lease first', () => {
  it('a run HOLDING the lease beside a future slot ⇒ em-andamento with ITS id; the slot is never read, nothing enqueued', async () => {
    const db = new FakeDb();
    seedLease(db);
    db.seed(SLOT, { proximoSlotMs: DRENANDO });
    const { r, enviados } = await pedir(db);
    expect(r).toEqual({ tipo: 'em-andamento', execucaoId: RUN_A });
    expect(db.leituras).toEqual([CAMINHO_RUN_RECONCILE_LI]);
    expect(enviados).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a released or an expired lease does not hold it', async () => {
    for (const emExecucaoAteMs of [0, AGORA - 1]) {
      const db = new FakeDb();
      seedLease(db, { emExecucaoAteMs });
      expect((await pedir(db)).r.tipo).toBe('enfileirado');
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                                  The drain                                 */
/* -------------------------------------------------------------------------- */

describe('iniciarAtualizacaoPrecoLi — the drain', () => {
  it.each<
    [
      string,
      Readonly<Record<string, Readonly<Record<string, unknown>>>>,
      boolean,
      'drenando' | 'enfileirado',
    ]
  >([
    ['no aviso row', {}, false, 'drenando'],
    ['no aviso row, ticked', {}, true, 'drenando'],
    ['the divergence row RESOLVED', { [divergencia('C1')]: { resolvidoEm: 5 } }, true, 'drenando'],
    ['the divergence row open (no stamp)', { [divergencia('C1')]: {} }, false, 'enfileirado'],
    ['the same, ticked', { [divergencia('C1')]: {} }, true, 'enfileirado'],
    [
      'the divergence row open (a null stamp)',
      { [divergencia('C1')]: { resolvidoEm: null } },
      false,
      'enfileirado',
    ],
    [
      'the same, a null stamp, ticked',
      { [divergencia('C1')]: { resolvidoEm: null } },
      true,
      'enfileirado',
    ],
    [
      'an open refused lowering, TICKED',
      { [naoBaixado('C1')]: { resolvidoEm: null } },
      true,
      'enfileirado',
    ],
    [
      '⚠️ an open refused lowering, UNTICKED',
      { [naoBaixado('C1')]: { resolvidoEm: null } },
      false,
      'drenando',
    ],
    [
      '⚠️ a RESOLVED refused lowering, ticked',
      { [naoBaixado('C1')]: { resolvidoEm: 5 } },
      true,
      'drenando',
    ],
    [
      '⚠️ ANOTHER conta’s open refused lowering, ticked',
      { [naoBaixado('C2')]: { resolvidoEm: null } },
      true,
      'drenando',
    ],
    [
      '⚠️ ANOTHER conta’s open divergence row',
      { [divergencia('C2')]: { resolvidoEm: null } },
      true,
      'drenando',
    ],
    [
      '⚠️ this conta’s `nao-converge` row open',
      { [parado('C1', 'nao-converge')]: { resolvidoEm: null } },
      true,
      'drenando',
    ],
  ])('a future slot, %s', async (_caso, avisos, permitirBaixar, tipo) => {
    const db = new FakeDb();
    db.seed(SLOT, { proximoSlotMs: DRENANDO });
    for (const [caminho, dados] of Object.entries(avisos)) db.seed(caminho, dados);
    const getAll = vi.spyOn(db, 'getAll');
    const { r, enviados } = await pedir(db, { permitirBaixar });
    expect(r).toEqual(
      tipo === 'drenando'
        ? { tipo, ateMs: DRENANDO }
        : { tipo, execucaoId: idDe('C1', permitirBaixar), atrasDaFila: true },
    );
    expect(enviados).toHaveLength(tipo === 'drenando' ? 0 : 1);
    // One more read: the row(s) this request answers, masked.
    expect(db.leituras).toEqual([
      CAMINHO_RUN_RECONCILE_LI,
      SLOT,
      divergencia('C1'),
      ...(permitirBaixar ? [naoBaixado('C1')] : []),
    ]);
    expect(getAll).toHaveBeenCalledTimes(3);
    expect(getAll.mock.calls[2]?.at(-1)).toEqual({ fieldMask: ['resolvidoEm'] });
    expect(db.consultas).toEqual([]);
    expect(db.escritas).toEqual([]);
  });

  it.each<[string, Readonly<Record<string, unknown>> | null]>([
    ['absent', null],
    ['with no instant', {}],
    ['not a number', { proximoSlotMs: 'amanhã' }],
    ['null', { proximoSlotMs: null }],
    ['exactly now', { proximoSlotMs: AGORA }],
    ['in the past', { proximoSlotMs: AGORA - 1 }],
  ])(
    'a slot %s fails open: enqueued, not behind the queue, no aviso read — an open row changes nothing',
    async (_caso, slot) => {
      const db = new FakeDb();
      if (slot !== null) db.seed(SLOT, slot);
      db.seed(divergencia('C1'), { resolvidoEm: null });
      const { r } = await pedir(db);
      expect(r).toMatchObject({ tipo: 'enfileirado', atrasDaFila: false });
      expect(db.leituras).toEqual([CAMINHO_RUN_RECONCILE_LI, SLOT]);
    },
  );

  it('⚠️ NEAR-MISS: one ms ahead of now is a drain', async () => {
    const db = new FakeDb();
    db.seed(SLOT, { proximoSlotMs: AGORA + 1 });
    expect((await pedir(db)).r).toEqual({ tipo: 'drenando', ateMs: AGORA + 1 });
  });

  it('a re-pointed conta (its previous price end was for other tabelas) is no exception, and that end is never read; the open divergence row is its way through', async () => {
    const db = new FakeDb();
    const raiz = 'sincPrecoLojaIntegrada/C1';
    db.seed('integracao/C1', { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-nova' });
    db.seed(raiz, {
      ultimoReconcilePreco: { tabelas: { normal: 'tab-velha', promocional: null } },
    });
    db.seed(SLOT, { proximoSlotMs: DRENANDO });
    expect((await pedir(db)).r.tipo).toBe('drenando');
    db.seed(divergencia('C1'), { resolvidoEm: null });
    expect((await pedir(db)).r.tipo).toBe('enfileirado');
    expect(db.leituras).not.toContain(raiz);
  });
});

/* -------------------------------------------------------------------------- */
/*                                The sentences                               */
/* -------------------------------------------------------------------------- */

describe('mensagemAtualizacaoPrecoLi', () => {
  const INICIO =
    'Atualização de preços enfileirada. A conferência passa por todas as contas ativas com depósito (e pelo estoque, quando ligado); a fila decide pela própria configuração o que envia desta conta, um preço de cada vez.';
  const FIM =
    'Se outra conferência começar antes, esta atualização é descartada, e nenhum aviso é criado por isso: se os preços não mudarem na loja, peça de novo quando a outra terminar. Peça uma conta por vez.';

  it('every clause on, and every clause off, whole', () => {
    expect(
      mensagemAtualizacaoPrecoLi({
        modo: MODO_PRECO_LI.dryRun,
        permitirBaixar: true,
        chamadas: false,
        atrasDaFila: true,
      }),
    ).toBe(
      `${INICIO} Esta atualização permite enviar também preços menores. O que for enviado sai depois dos envios que já estão na fila. Este backend está com o preço em modo de teste. As chamadas à Loja Integrada estão desligadas neste backend. ${FIM}`,
    );
    expect(
      mensagemAtualizacaoPrecoLi({
        modo: MODO_PRECO_LI.on,
        permitirBaixar: false,
        chamadas: true,
        atrasDaFila: false,
      }),
    ).toBe(`${INICIO} Esta atualização não permite baixar preços. ${FIM}`);
  });

  it('each clause follows its OWN flag, in all 16 combinations', () => {
    for (const modo of [MODO_PRECO_LI.on, MODO_PRECO_LI.dryRun])
      for (const permitirBaixar of [false, true])
        for (const chamadas of [false, true])
          for (const atrasDaFila of [false, true]) {
            const p = { modo, permitirBaixar, chamadas, atrasDaFila };
            const frase = mensagemAtualizacaoPrecoLi(p);
            expect(
              {
                modo: frase.includes('modo de teste') ? 'dry-run' : 'on',
                permitirBaixar: frase.includes('permite enviar também preços menores'),
                chamadas: !frase.includes('estão desligadas neste backend'),
                atrasDaFila: frase.includes('depois dos envios que já estão na fila'),
              },
              JSON.stringify(p),
            ).toEqual(p);
          }
  });
});

/* -------------------------------------------------------------------------- */
/*          The seam: the real queue phase and price end, then this core      */
/* -------------------------------------------------------------------------- */

describe('the seam with the reconcile run', () => {
  const PRECO_ON = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };

  const candidatos = (n: number): CandidatoPrecoLi[] =>
    Array.from({ length: n }, (_, k) => ({
      i: String(1001 + k),
      p: `p-${String(1001 + k)}`,
      d: n - k,
      h: '1111:0:2222:0',
    }));

  /**
   * One price-only run over `db`, seeded where its store read ended and driven to its end by the
   * real dispatcher: the queue phase, then the price end. Answers what it enqueued.
   */
  async function execucao(
    db: FakeDb,
    ordem: number,
    o: {
      readonly candidatos: number;
      readonly contadores?: Readonly<Record<string, number>>;
      readonly pedido?: PrecoSolicitadoTarefaReconcileLi;
      /** The price canary; default `*`. */
      readonly canario?: string;
    },
  ): Promise<number> {
    semearNaFilaPrecoLi(db, {
      contas: [
        {
          contaId: 'C1',
          contadores: { avaliados: 100, ...o.contadores },
          candidatos: candidatos(o.candidatos),
        },
      ],
      run: {
        iniciadoEmMs: INICIO_RUN_RECONCILE_MS + ordem * 60_000,
        ...(o.pedido === undefined ? {} : { precoSolicitado: { execucaoId: RUN_A, ...o.pedido } }),
      },
    });
    const preco = filaPrecoGravadora();
    let seq = 5;
    for (let n = 0; n < 20; n += 1) {
      const r = await despacharReconcileEstoqueLi(
        asDb(db),
        { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
        {
          ambiente:
            o.canario === undefined ? PRECO_ON : { ...PRECO_ON, [CANARIO_ENV_LI.preco]: o.canario },
          agoraMs: () => AGORA,
          inicioMs: AGORA,
          tentativa: 0,
          idTarefa: null,
          esperar: () => Promise.resolve(),
          increment,
          agendador: () => agendadorGravador().agendador,
          agendadorEstoque: () => filaEstoqueGravadora().agendador,
          agendadorPreco: () => preco.agendador,
          logger: loggerGravador().logger,
          escrever: () => undefined,
        },
      );
      if (r.kind !== 'continua') {
        expect(r).toEqual({ kind: 'encerrado' });
        return preco.enviadas.length;
      }
      seq = r.seq;
    }
    throw new Error('a execução não terminou');
  }

  const tipoDe = async (db: FakeDb, permitirBaixar: boolean) =>
    (await pedir(db, { permitirBaixar })).r.tipo;

  it(
    'a night that trips the mass gate leaves its row open: a drain refuses neither choice',
    { timeout: 30_000 },
    async () => {
      const db = new FakeDb();
      expect(await execucao(db, 0, { candidatos: 60 })).toBe(0);
      expect(db.ler(divergencia('C1'))).toMatchObject({ params: { produtos: 60 } });
      db.seed(SLOT, { proximoSlotMs: DRENANDO });
      expect(await tipoDe(db, false)).toBe('enfileirado');
      expect(await tipoDe(db, true)).toBe('enfileirado');
    },
  );

  it(
    'a requested run whose store read did NOT finish, but queued sends, answers that row: the next click meets the drain',
    { timeout: 30_000 },
    async () => {
      const db = new FakeDb();
      await execucao(db, 0, { candidatos: 60 });
      const enviadas = await execucao(db, 1, {
        candidatos: 60,
        contadores: { leituraCompleta: 0 },
        pedido: { contaId: 'C1', permitirBaixar: false },
      });
      expect(enviadas).toBe(60);
      // Its own reservation is the drain.
      expect(await tipoDe(db, false)).toBe('drenando');
    },
  );

  it.each([
    ['NONE of its candidates: nothing queued, the row stays and a drain refuses no click', 999, 0],
    ['ONE of them: that send answers the row, and the next click meets the drain', 1001, 1],
  ])(
    'a requested run, its read finished, under a canary list naming %s',
    { timeout: 30_000 },
    async (_c, recurso, esperadas) => {
      const db = new FakeDb();
      await execucao(db, 0, { candidatos: 60 });
      const enviadas = await execucao(db, 1, {
        candidatos: 60,
        canario: `C1:${String(recurso)}`,
        pedido: { contaId: 'C1', permitirBaixar: true },
      });
      expect(enviadas).toBe(esperadas);
      db.seed(SLOT, { proximoSlotMs: DRENANDO });
      expect(await tipoDe(db, true)).toBe(esperadas === 0 ? 'enfileirado' : 'drenando');
    },
  );

  it(
    'an unticked requested run with refused lowerings: unticked refused, ticked passes ONCE — the ticked run and the drained night after it leave nothing open',
    { timeout: 30_000 },
    async () => {
      const db = new FakeDb();
      const enviadas = await execucao(db, 0, {
        candidatos: 3,
        contadores: { naoBaixados: 2 },
        pedido: { contaId: 'C1', permitirBaixar: false },
      });
      expect(enviadas).toBe(3);
      expect(await tipoDe(db, false)).toBe('drenando');
      expect(await tipoDe(db, true)).toBe('enfileirado');

      await execucao(db, 1, { candidatos: 5, pedido: { contaId: 'C1', permitirBaixar: true } });
      expect(await tipoDe(db, true)).toBe('drenando');
      // The nightly during the drain still finds the two lowerings the queue has not sent yet.
      expect(await execucao(db, 2, { candidatos: 3, contadores: { naoBaixados: 2 } })).toBe(0);
      expect(await tipoDe(db, true)).toBe('drenando');
    },
  );
});
