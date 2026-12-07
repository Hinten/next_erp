/**
 * `despachoReconcile.ts`, the LOST "Atualizar preços" request (master plan step 13, PR 13-g): a
 * first slice that carries a request no run will serve — another run holds the lease without
 * serving it, the price arm is inactive here, or the take does not price its conta — writes ONE
 * WARNING `pedido-de-preco-perdido`; the last-attempt release of a run that carries one names its
 * conta. A slice with no request logs exactly what it did. Against `testing/fakeDb.ts`; the global
 * `fetch` throws; invented ids.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { FASE_RECONCILE_ESTOQUE_LI, TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { type AmbienteLi, CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import { type DocData, FakeDb, asDb, grpc, increment } from '../../testing/fakeDb';
import { gravadorDeLog, seedCredencial } from '../../testing/fixtures';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
  seedContaComDeposito,
} from '../../testing/reconcileEstoqueLi';
import { despacharReconcileEstoqueLi } from './despachoReconcile';
import { LiReconcileEstoqueAdiadoError } from './execucaoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.pedidoPerdido.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  vi.unstubAllGlobals();
});

const RUN_PRECO = 'estoque-reconcile-preco-1800000000000-n-0123456789abcdef';
/** The run of the same click, made in the minute before. */
const RUN_PRECO_ANTERIOR = 'estoque-reconcile-preco-1799999940000-n-0123456789abcdef';
const PEDIDO = { contaId: 'C1', permitirBaixar: false };
const ESTOQUE_ON = { [VALVULA_ENV_LI.estoque]: 'on', [CANARIO_ENV_LI.estoque]: '*' };
const PRECO_ON = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
/** A value the promotion-clear form does not accept: the price arm is inactive, the valve `on`. */
const FORMA_ILEGIVEL = { LOJA_INTEGRADA_PRECO_PROMO_LIMPO: 'talvez' };

function emCurso(db: FakeDb, over: DocData = {}): void {
  db.seed(CAMINHO_RUN_RECONCILE_LI, {
    execucaoId: RUN_A,
    iniciadoEmMs: AGORA_RECONCILE_MS - 3_600_000,
    emExecucaoAteMs: AGORA_RECONCILE_MS + 3_600_000,
    seq: 4,
    fase: FASE_RECONCILE_ESTOQUE_LI.li,
    contas: ['C1'],
    idxConta: 0,
    walk: { ultimoDocPath: 'produtos/a/produtolojaintegrada/l1', concluida: true },
    candidatos: [],
    proximoSlotMs: null,
    contadores: {},
    ...over,
  });
}

function mundo(ambiente: AmbienteLi) {
  const db = new FakeDb();
  const log = loggerGravador();
  const fila = agendadorGravador();
  const despachar = (pedido: typeof PEDIDO | null, tentativa = 0) =>
    despacharReconcileEstoqueLi(
      asDb(db),
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: RUN_PRECO,
        seq: 0,
        ...(pedido === null ? {} : { precoSolicitado: pedido }),
      },
      {
        ambiente,
        agoraMs: () => AGORA_RECONCILE_MS,
        inicioMs: AGORA_RECONCILE_MS,
        tentativa,
        idTarefa: null,
        esperar: async () => undefined,
        increment,
        agendador: () => fila.agendador,
        agendadorEstoque: () => filaEstoqueGravadora().agendador,
        logger: log.logger,
        escrever: gravadorDeLog().escrever,
      },
    );
  const perdidos = () =>
    log.linhas
      .filter((l) => l.meta.motivo === 'pedido-de-preco-perdido')
      .map((l) => ({ nivel: l.nivel, ...l.meta }));
  return { db, log, fila, despachar, perdidos };
}

const linhaPerdida = (causa: string, emCursoDe: string | null) => ({
  nivel: 'warn',
  execucaoId: RUN_PRECO,
  seq: 0,
  contaId: 'C1',
  motivo: 'pedido-de-preco-perdido',
  causa,
  emCurso: emCursoDe,
});

describe('another run holds the lease (`ocupado`)', () => {
  it('a request ⇒ ONE WARNING naming the running one, no INFO, one read, no write, nothing enqueued', async () => {
    const m = mundo({ ...ESTOQUE_ON, ...PRECO_ON });
    emCurso(m.db);
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.perdidos()).toEqual([linhaPerdida('outra-execucao', RUN_A)]);
    expect(m.log.linhas.map((l) => l.nivel)).toEqual(['warn']);
    expect(m.db.leituras).toEqual([CAMINHO_RUN_RECONCILE_LI]);
    expect(m.db.escritas).toEqual([]);
    expect(m.fila.enfileirados).toEqual([]);
  });

  it('⚠️ NEAR-MISS: no request ⇒ the INFO as before, no WARNING', async () => {
    const m = mundo({ ...ESTOQUE_ON, ...PRECO_ON });
    emCurso(m.db);
    expect(await m.despachar(null)).toEqual({ kind: 'ocupado' });
    expect(m.log.linhas.map((l) => [l.nivel, l.meta.emCurso])).toEqual([['info', RUN_A]]);
  });

  it('a request with the price arm inactive too: still ONE WARNING (the inactive arm’s), and the INFO', async () => {
    const m = mundo(ESTOQUE_ON);
    emCurso(m.db);
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    expect(m.log.linhas.map((l) => l.nivel)).toEqual(['warn', 'info']);
  });
});

describe('the run holding the lease serves the SAME request (two clicks in different minutes)', () => {
  /** The earlier click's run, as its take left it; `over` per near-miss. */
  const doMesmoPedido = (over: DocData = {}): DocData => ({
    execucaoId: RUN_PRECO_ANTERIOR,
    precoSolicitado: { execucaoId: RUN_PRECO_ANTERIOR, ...PEDIDO },
    contadores: { precoNoRun: 1 },
    ...over,
  });

  it('nothing is lost ⇒ the INFO with `mesmoPedido`, no WARNING', async () => {
    const m = mundo(PRECO_ON);
    emCurso(m.db, doMesmoPedido());
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.log.linhas.map((l) => [l.nivel, l.meta])).toEqual([
      ['info', { execucaoId: RUN_PRECO, seq: 0, emCurso: RUN_PRECO_ANTERIOR, mesmoPedido: true }],
    ]);
  });

  it.each<[string, DocData]>([
    [
      'the other lowering choice',
      {
        precoSolicitado: { execucaoId: RUN_PRECO_ANTERIOR, contaId: 'C1', permitirBaixar: true },
      },
    ],
    [
      'another conta',
      {
        precoSolicitado: { execucaoId: RUN_PRECO_ANTERIOR, contaId: 'C2', permitirBaixar: false },
        contas: ['C1', 'C2'],
      },
    ],
    ['a price arm that run dropped', { contadores: { precoNoRun: 1, precoAbandonado: 1 } }],
    ['a run that never carried the price arm', { contadores: {} }],
    ['a run that does not hold the conta', { contas: ['C2'] }],
    ['a request another run left stored', { precoSolicitado: { execucaoId: RUN_A, ...PEDIDO } }],
  ])('⚠️ NEAR-MISS: %s ⇒ the WARNING', async (_c, over) => {
    const m = mundo(PRECO_ON);
    emCurso(m.db, doMesmoPedido(over));
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.perdidos()).toEqual([linhaPerdida('outra-execucao', RUN_PRECO_ANTERIOR)]);
    expect(m.log.linhas).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: the price arm inactive here ⇒ that WARNING, and the INFO without `mesmoPedido` (that run drops its arm too)', async () => {
    const m = mundo(ESTOQUE_ON);
    emCurso(m.db, doMesmoPedido());
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    expect(m.log.linhas.filter((l) => l.nivel === 'info').map((l) => l.meta)).toEqual([
      { execucaoId: RUN_PRECO, seq: 0, emCurso: RUN_PRECO_ANTERIOR },
    ]);
  });
});

describe('the take does not price the requested conta (`conta-fora-da-execucao`)', () => {
  const TABELA = { tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n' };

  it('no conta left with a depósito ⇒ the WARNING beside the INFO', async () => {
    const m = mundo(PRECO_ON);
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'sem-contas' });
    expect(m.perdidos()).toEqual([linhaPerdida('conta-fora-da-execucao', null)]);
    expect(m.log.linhas.map((l) => l.nivel)).toEqual(['info', 'warn']);
  });

  it('the conta alone left the run ⇒ its own WARNING carries the motivo and the causa', async () => {
    const m = mundo(PRECO_ON);
    seedContaComDeposito(m.db, 'C2', 'documents/depositos/dep-2', TABELA);
    await m.despachar(PEDIDO);
    const { emCurso: _emCurso, ...linha } = linhaPerdida('conta-fora-da-execucao', null);
    expect(m.perdidos()).toEqual([linha]);
  });

  it('the conta is in the run and names no normal tabela any more ⇒ the WARNING beside the INFO', async () => {
    const m = mundo(PRECO_ON);
    seedContaComDeposito(m.db, 'C1', 'documents/depositos/dep-1');
    seedContaComDeposito(m.db, 'C2', 'documents/depositos/dep-2', TABELA);
    await m.despachar(PEDIDO);
    expect(m.perdidos()).toEqual([linhaPerdida('conta-fora-da-execucao', null)]);
    expect(
      m.log.linhas.filter((l) => l.msg.includes('conta sem tabela normal')).map((l) => l.meta),
    ).toEqual([{ execucaoId: RUN_PRECO, seq: 0, contaId: 'C1' }]);
  });

  it('⚠️ NEAR-MISS: ANOTHER conta of the run names no normal tabela ⇒ no such line', async () => {
    const m = mundo(PRECO_ON);
    seedContaComDeposito(m.db, 'C1', 'documents/depositos/dep-1', TABELA);
    seedContaComDeposito(m.db, 'C2', 'documents/depositos/dep-2');
    await m.despachar(PEDIDO);
    expect(m.perdidos()).toEqual([]);
    expect(m.log.linhas.some((l) => l.msg.includes('conta sem tabela normal'))).toBe(true);
  });

  it.each<[string, string | null]>([
    ['no conta left', null],
    ['the conta outside the run', 'C2'],
    ['the conta with no normal tabela', 'C1'],
  ])('⚠️ NEAR-MISS: %s and NO request ⇒ no such line', async (_c, conta) => {
    const m = mundo(PRECO_ON);
    if (conta !== null) seedContaComDeposito(m.db, conta, 'documents/depositos/dep-1');
    await m.despachar(null);
    expect(m.perdidos()).toEqual([]);
    expect(m.log.linhas.filter((l) => l.msg.includes('pedido de atualização'))).toEqual([]);
  });

  it.each<[string, string | null]>([
    ['no conta left', null],
    ['the conta outside the run', 'C2'],
    ['the conta with no normal tabela', 'C1'],
  ])(
    '⚠️ NEAR-MISS: %s with the price arm inactive ⇒ still ONE line with that motivo, the inactive arm’s',
    async (_c, conta) => {
      const m = mundo(ESTOQUE_ON);
      if (conta !== null) {
        seedContaComDeposito(m.db, conta, 'documents/depositos/dep-1');
        seedCredencial(m.db, conta);
      }
      await m.despachar(PEDIDO);
      expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    },
  );
});

describe('a run released on the queue’s last attempt', () => {
  it.each<[string, typeof PEDIDO | null, DocData]>([
    ['a request ⇒ the ERROR names its conta', PEDIDO, { precoSolicitadoConta: 'C1' }],
    ['⚠️ NEAR-MISS: no request ⇒ the ERROR as before', null, {}],
  ])('%s', async (_c, pedido, extra) => {
    const m = mundo(PRECO_ON);
    seedContaComDeposito(m.db, 'C1', 'documents/depositos/dep-1', {
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
    });
    m.db.falharConsulta('produtolojaintegrada', grpc(14, 'UNAVAILABLE'));
    expect(await m.despachar(pedido, TASK_MAX_ATTEMPTS - 1)).toEqual({
      kind: 'tentativas-esgotadas',
    });
    expect(m.db.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ seq: 1, emExecucaoAteMs: 0 });
    expect(m.log.linhas.filter((l) => l.nivel === 'error').map((l) => l.meta)).toEqual([
      {
        execucaoId: RUN_PRECO,
        seq: 0,
        fase: FASE_RECONCILE_ESTOQUE_LI.erp,
        motivo: 'tentativas-esgotadas',
        ...extra,
      },
    ]);
  });
});

describe('the price arm is inactive', () => {
  it('a request with both valves off ⇒ the WARNING, zero reads', async () => {
    const m = mundo({});
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'desligado' });
    expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    expect(m.db.leituras).toEqual([]);
  });

  it('⚠️ NEAR-MISS: no request with both valves off ⇒ no line at all', async () => {
    const m = mundo({});
    expect(await m.despachar(null)).toEqual({ kind: 'desligado' });
    expect(m.log.linhas).toEqual([]);
    expect(m.db.leituras).toEqual([]);
  });

  it('an unreadable promotion-clear form ⇒ the WARNING beside the form’s own ERROR', async () => {
    const m = mundo({ ...PRECO_ON, ...FORMA_ILEGIVEL });
    await m.despachar(PEDIDO);
    expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    expect(m.log.linhas.filter((l) => l.nivel === 'error')).toHaveLength(1);
  });

  it('the price valve unset beside a stock valve `on` ⇒ the WARNING, and the run still starts', async () => {
    const m = mundo(ESTOQUE_ON);
    seedContaComDeposito(m.db, 'C1', 'documents/depositos/dep-1');
    seedCredencial(m.db, 'C1');
    expect((await m.despachar(PEDIDO)).kind).not.toBe('desligado');
    expect(m.perdidos()).toEqual([linhaPerdida('preco-inativo', null)]);
    expect(m.db.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({ execucaoId: RUN_PRECO });
  });
});

describe('no line when the request is not lost', () => {
  it('the price arm active and the lease free ⇒ none, and the run carries the request', async () => {
    const m = mundo(PRECO_ON);
    seedContaComDeposito(m.db, 'C1', 'documents/depositos/dep-1', {
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-n',
    });
    seedCredencial(m.db, 'C1');
    await m.despachar(PEDIDO);
    expect(m.perdidos()).toEqual([]);
    expect(m.db.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
      execucaoId: RUN_PRECO,
      precoSolicitado: PEDIDO,
    });
  });

  it('a run that STARTED this minute (`adiar`) ⇒ the retryable throw with no line; its retry, met by a running chain, logs once', async () => {
    const m = mundo(PRECO_ON);
    emCurso(m.db, { emExecucaoAteMs: 0, iniciadoEmMs: AGORA_RECONCILE_MS });
    await expect(m.despachar(PEDIDO)).rejects.toBeInstanceOf(LiReconcileEstoqueAdiadoError);
    expect(m.perdidos()).toEqual([]);
    emCurso(m.db);
    expect(await m.despachar(PEDIDO)).toEqual({ kind: 'ocupado' });
    expect(m.perdidos()).toEqual([linhaPerdida('outra-execucao', RUN_A)]);
  });
});
