import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  estoqueCollection,
  historicoFreteInicialCollection,
  importacaoLojaIntegradaCollection,
  integracaoCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';
import { MAX_TENTATIVAS_DEFERRED, TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import { PRAZO_LI_MS } from '@delfrance/integrations-loja-integrada';
import {
  CAUDA_DESPACHO_IMPORTACAO_LI_MS,
  ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS,
} from '@delfrance/schemas';

import { ATRASO_PAUSA_ANUNCIO_LI_S } from '../../lib/lojaIntegrada/anuncio/agendadorAnuncio';
import {
  PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
  PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS,
} from '../../lib/lojaIntegrada/anuncio/estadoAnuncio';
import { PIOR_PASSO_CRIAR_ANUNCIO_LI_MS } from '../../lib/lojaIntegrada/anuncio/criacaoAnuncio';
import { PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS } from '../../lib/lojaIntegrada/anuncio/passosEnviar';
import { PIOR_PASSO_ANUNCIO_LI_MS } from '../../lib/lojaIntegrada/anuncio/passosStatus';
import { __setRelogioDoCacheParaTestes } from '../../lib/lojaIntegrada/core/contaCache';
import { PRAZO_ULTIMA_ESCRITA_MS } from '../../lib/lojaIntegrada/core/escrita';
import { RITMO_ESCRITA_LI_MS } from '../../lib/lojaIntegrada/core/ritmo';
import { FILA_ESTOQUE_LI } from '../../lib/lojaIntegrada/estoque/agendadorEstoque';
import { PIOR_EXECUCAO_ESTOQUE_LI_MS } from '../../lib/lojaIntegrada/estoque/processarEstoque';
import { DURACAO_MAXIMA_SLICE_RECONCILE_LI_MS } from '../../lib/lojaIntegrada/estoque/reconcile/orcamentoReconcile';
import { DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS } from '../../lib/lojaIntegrada/importacao/orcamento';
import type { ImportadorPedidoLi } from '../../lib/lojaIntegrada/notificacoes/notificacao';
import { importarPedidoLi } from '../../lib/lojaIntegrada/pedidos/importarPedido';
import { FILA_PRECO_LI } from '../../lib/lojaIntegrada/preco/agendadorPreco';
import { PIOR_EXECUCAO_PRECO_LI_MS } from '../../lib/lojaIntegrada/preco/processarPreco';
import {
  PIOR_EXECUCAO_RASTREIO_LI_MS,
  PIOR_TENTATIVA_RECUSADA_RASTREIO_LI_MS,
} from '../../lib/lojaIntegrada/rastreio/processarRastreio';
import { FakeDb, asDb } from '../../lib/lojaIntegrada/testing/fakeDb';
import { espiarStdout, seedConta, seedCredencial } from '../../lib/lojaIntegrada/testing/fixtures';
import { seedNotificacaoLi } from '../../lib/lojaIntegrada/testing/notificacoes';

/**
 * The DECLARED options of every trigger in this codebase, and what the sweep
 * and expiry schedule bodies bind — which nothing else covers (the poller's
 * root has its own suite, `pollPedidos.test.ts`).
 *
 * `onSchedule` and `onTaskDispatched` record their options onto
 * `func.__endpoint` at import time and run nothing, so most of this file is a
 * pure config assertion. The cron, the zone and the timeout of a schedule are
 * never exercised by an emulator lane (the functions emulator does not drive
 * Cloud Scheduler), and the queue's rate and retry ladder are honoured by the
 * real Cloud Tasks only — an assertion here is the only place either can fail.
 *
 * ⚠️ Three maps — {@link AGENDAMENTOS}, {@link FILAS} and {@link GATILHOS} (the
 * Firestore triggers, with their paths in {@link CAMINHOS_DOS_GATILHOS}) — and
 * an exhaustiveness test for each, so a trigger added later lands covered or
 * reds this file. Shopee's codebase learned that one family at a time.
 *
 * `FUNCTIONS_REGION` is normally inlined at build time (esbuild `define` in
 * build.mjs); here it is stubbed BEFORE the import so `options.ts` does not
 * throw. `LOJA_INTEGRADA_TASKS_REGION` is saved and restored because
 * `options.ts` WRITES it, and `TASKS_INVOKER_SA` because the queue reads it at
 * module scope — none of the three may leak into other files of this project.
 */
const originalFunctionsRegion = process.env.FUNCTIONS_REGION;
process.env.FUNCTIONS_REGION = 'southamerica-east1';
const originalTasksRegion = process.env.LOJA_INTEGRADA_TASKS_REGION;
const originalTasksInvokerSa = process.env.TASKS_INVOKER_SA;
process.env.TASKS_INVOKER_SA =
  'apphosting@p.iam.gserviceaccount.com,1-compute@developer.gserviceaccount.com';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('./lib/admin', () => ({
  getDb: () => h.db,
  getAdminApp: () => {
    throw new Error('teste: nenhum app Admin real');
  },
}));

// The channel's functions run REAL (spied through), so a schedule's run below
// drives the real pipeline against the fake Firestore; the spies only record
// what the root bound. `importadorPedidoLi` is spied so a test can hand the root
// a sentinel and see it come out the other side.
vi.mock('../../lib/lojaIntegrada/notificacoes/notificacao', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../lib/lojaIntegrada/notificacoes/notificacao')>();
  return {
    ...real,
    importadorPedidoLi: vi.fn(real.importadorPedidoLi),
    reprocessarNotificacoesLi: vi.fn(real.reprocessarNotificacoesLi),
    reprocessarAdiadasLi: vi.fn(real.reprocessarAdiadasLi),
  };
});

const sweep = vi.hoisted(() => ({
  resultado: {
    contas: 4,
    semCredencial: 1,
    estacionadas: 1,
    expiracao: { criado: 1 },
    reconexao: { resolvido: 1 },
    orfaos: 0,
    erros: [{ etapa: 'conta', id: 'conta-li-9', erro: 'x' }],
  },
}));
vi.mock('../../lib/lojaIntegrada/conta/expiracaoSweep', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/lojaIntegrada/conta/expiracaoSweep')>()),
  sweepLojaIntegradaTokenExpiry: vi.fn(async () => sweep.resultado),
}));

// ⚠️ Keep this import at the TOP LEVEL — not in a `beforeAll`: module evaluation
// carries no hook timeout, and `./index` is the heaviest module here.
const modulo = await import('./index');
const {
  filaEscritaLojaIntegrada,
  filaEstoqueLojaIntegrada,
  filaLeituraLojaIntegrada,
  filaPrecoLojaIntegrada,
  onEstoqueLojaIntegrada,
  onHistoricoFreteLojaIntegrada,
  onImportacaoLojaIntegradaCriada,
  onIntegracaoLojaIntegradaChanged,
  onProdutoLojaIntegradaLinkChanged,
  pollLojaIntegradaPedidos,
  reconciliarEstoqueLojaIntegrada,
  reprocessLojaIntegradaNotifications,
  sweepLojaIntegradaTokenExpiry,
  varrerEscritasLojaIntegrada,
} = modulo;
const notificacao = await import('../../lib/lojaIntegrada/notificacoes/notificacao');
const notificacaoEscrita = await import('../../lib/lojaIntegrada/rastreio/notificacaoEscrita');
const { VARREDURA_ESCRITA_ORCAMENTO_MS } = await import('./filaEscrita');
const expiracao = await import('../../lib/lojaIntegrada/conta/expiracaoSweep');

afterAll(() => {
  if (originalFunctionsRegion === undefined) delete process.env.FUNCTIONS_REGION;
  else process.env.FUNCTIONS_REGION = originalFunctionsRegion;
  if (originalTasksRegion === undefined) delete process.env.LOJA_INTEGRADA_TASKS_REGION;
  else process.env.LOJA_INTEGRADA_TASKS_REGION = originalTasksRegion;
  if (originalTasksInvokerSa === undefined) delete process.env.TASKS_INVOKER_SA;
  else process.env.TASKS_INVOKER_SA = originalTasksInvokerSa;
});

/**
 * Every scheduled trigger this codebase exports. The exhaustiveness test makes
 * adding one mandatory. The poller's own options and bindings are pinned in
 * `pollPedidos.test.ts`.
 */
const AGENDAMENTOS = {
  pollLojaIntegradaPedidos,
  reconciliarEstoqueLojaIntegrada,
  reprocessLojaIntegradaNotifications,
  sweepLojaIntegradaTokenExpiry,
  varrerEscritasLojaIntegrada,
} as const;

/**
 * Every TASK-QUEUE trigger: exactly FOUR — the reads queue, the writes queue
 * (master plan step 7), the stock queue (step 12) and the price queue (step 13),
 * each dispatching on `tipo` (Firebase binds one function per queue). Stock has a
 * queue of its own because a full stock pass enqueues one task per produto and the
 * status write-back must never wait behind it; price has one for the same reason
 * twice over — a whole-catalogue reprice would hold the status write-back for
 * about a day on the writes queue, and every stock send on the stock queue. Both
 * take the writes queue's options exactly (pinned below), so each write queue
 * stays single-file on its own. A FIFTH `onTaskDispatched` here is a defect, not
 * a feature: the catalogue joins the writes queue.
 */
const FILAS = {
  filaLeituraLojaIntegrada,
  filaEscritaLojaIntegrada,
  filaEstoqueLojaIntegrada,
  filaPrecoLojaIntegrada,
} as const;

/**
 * Every FIRESTORE-TRIGGER export — the third sibling of {@link AGENDAMENTOS}
 * and {@link FILAS}, and it exists for the same reason. A gen2 Firestore
 * trigger carries `eventTrigger`, so the two exhaustiveness tests that filter
 * on `scheduleTrigger` / `taskQueueTrigger` enumerate it in NEITHER: without
 * this map its region, its `database`, its secrets and its `retry` would be read
 * by nothing.
 *
 * The failure it guards is the silent one: an `onDocument*` bound to the
 * `(default)` sentinel, or with no `database` at all, deploys fine and never
 * fires, with nothing anywhere to say so. Master plan step 20 added the first
 * (`onIntegracaoLojaIntegradaChanged`), step 7 the second, and step 9 the third
 * and fourth (`onProdutoLojaIntegradaLinkChanged`, the anchor, and
 * `onImportacaoLojaIntegradaCriada`, the import's job-creation trigger), step 12
 * the fifth (`onEstoqueLojaIntegrada`, the stock trigger, on every ERP stock
 * record — the same path `apps/functions`' storage codebase listens on). Step 13's
 * price trigger (`onPrecoLojaIntegrada`) was REMOVED: a price reaches the store
 * only through an operator's click. The `every GATILHO…` tests below walk the MAP,
 * never a named trigger, so each one lands covered.
 */
const GATILHOS = {
  onIntegracaoLojaIntegradaChanged,
  onHistoricoFreteLojaIntegrada,
  onProdutoLojaIntegradaLinkChanged,
  onImportacaoLojaIntegradaCriada,
  onEstoqueLojaIntegrada,
} as const;

/**
 * The document path each trigger must listen on — derived from the HANDLE,
 * never a second literal, plus an ANCHOR literal so the comparison can never be
 * two `undefined`s agreeing. `satisfies` over the {@link GATILHOS} keys: a
 * trigger with no row here does not compile.
 */
const CAMINHOS_DOS_GATILHOS = {
  onIntegracaoLojaIntegradaChanged: {
    colecao: integracaoCollection.resolvePath({}),
    ancora: 'integracao',
    folha: '{integracaoId}',
  },
  onHistoricoFreteLojaIntegrada: {
    colecao: historicoFreteInicialCollection.resolvePath({ pedidoId: '{pedidoId}' }),
    ancora: 'pedidos/{pedidoId}/historicoFtIni',
    folha: '{historicoId}',
  },
  onProdutoLojaIntegradaLinkChanged: {
    colecao: produtoLojaIntegradaLinkCollection.resolvePath({ produtoId: '{produtoId}' }),
    ancora: 'produtos/{produtoId}/produtolojaintegrada',
    folha: '{linkId}',
  },
  onImportacaoLojaIntegradaCriada: {
    colecao: importacaoLojaIntegradaCollection.resolvePath({}),
    ancora: 'importacoesLojaIntegrada',
    folha: '{jobId}',
  },
  onEstoqueLojaIntegrada: {
    colecao: estoqueCollection.resolvePath({ produtoId: '{produtoId}' }),
    ancora: 'produtos/{produtoId}/estoques',
    folha: '{estoqueId}',
  },
} as const satisfies Record<
  keyof typeof GATILHOS,
  { colecao: string; ancora: string; folha: string }
>;

type Endpoint = Record<string, unknown>;

function endpointOf(fn: unknown): Endpoint {
  return (fn as { __endpoint: Endpoint }).__endpoint;
}

function gatilhoDe(fn: unknown): { schedule?: string; timeZone?: string } {
  return endpointOf(fn).scheduleTrigger as { schedule?: string; timeZone?: string };
}

interface GatilhoDeFila {
  retryConfig: {
    maxAttempts?: number;
    minBackoffSeconds?: number;
    maxBackoffSeconds?: number;
    maxDoublings?: number;
  };
  rateLimits: { maxConcurrentDispatches?: number; maxDispatchesPerSecond?: number };
  invoker?: string[];
}

function filaDe(fn: unknown): GatilhoDeFila {
  return endpointOf(fn).taskQueueTrigger as GatilhoDeFila;
}

interface GatilhoDeEvento {
  eventFilters?: { database?: string };
  eventFilterPathPatterns?: { document?: string };
  retry?: boolean;
}

function gatilhoDeEvento(fn: unknown): GatilhoDeEvento {
  return endpointOf(fn).eventTrigger as GatilhoDeEvento;
}

/** The module's exports that carry an endpoint with `chave`. */
function exportadosCom(chave: string): string[] {
  return Object.entries(modulo as unknown as Record<string, unknown>)
    .filter(([, valor]) => {
      const endpoint = (valor as { __endpoint?: Endpoint } | null)?.__endpoint;
      return endpoint !== undefined && endpoint[chave] !== undefined;
    })
    .map(([nome]) => nome)
    .sort();
}

function rodarAgendamento(fn: unknown): Promise<void> {
  return (fn as { run(evento: unknown): Promise<void> }).run({});
}

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
let fake: FakeDb;
const chamadasDeRede: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  fake = new FakeDb();
  h.db = asDb(fake);
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => Date.now());
  vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', undefined);
  vi.stubGlobal('fetch', (input: unknown) => {
    chamadasDeRede.push(String(input));
    return Promise.reject(new Error('teste: nenhuma chamada de rede é permitida'));
  });
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(chamadasDeRede).toEqual([]);
  chamadasDeRede.length = 0;
});

/* -------------------------------------------------------------------------- */
/*                                The schedules                               */
/* -------------------------------------------------------------------------- */

describe('reprocessLojaIntegradaNotifications — the options', () => {
  it('runs every ten minutes, America/Sao_Paulo', () => {
    // The hot lane re-drives `failed` rows older than 1 h, the deferred lane
    // rides the same tick on a 24 h per-row window, so the tick does not set
    // the per-row cadence. Ten minutes keeps the instance warm (a 30-minute
    // tick paid a whole cold start every time).
    expect(gatilhoDe(reprocessLojaIntegradaNotifications).schedule).toBe('*/10 * * * *');
    expect(gatilhoDe(reprocessLojaIntegradaNotifications).timeZone).toBe('America/Sao_Paulo');
  });

  it('the interval between two ticks outlasts the timeout — ticks never overlap (the sweep has no claim step)', () => {
    const timeoutS = Number(endpointOf(reprocessLojaIntegradaNotifications).timeoutSeconds);
    expect(timeoutS).toBe(540);
    expect(10 * 60).toBeGreaterThan(timeoutS);
  });

  it('has timeoutSeconds 540 — twenty paced rows do not fit the 60 s default', () => {
    expect(endpointOf(reprocessLojaIntegradaNotifications).timeoutSeconds).toBe(540);
  });
});

describe('reprocessLojaIntegradaNotifications — what the run binds', () => {
  it('drains the HOT lane, then the DEFERRED one, 10 rows each, with ONE set of read deps', async () => {
    await rodarAgendamento(reprocessLojaIntegradaNotifications);

    const quente = vi.mocked(notificacao.reprocessarNotificacoesLi);
    const adiada = vi.mocked(notificacao.reprocessarAdiadasLi);
    expect(quente).toHaveBeenCalledTimes(1);
    expect(adiada).toHaveBeenCalledTimes(1);
    expect(quente.mock.invocationCallOrder[0]).toBeLessThan(
      adiada.mock.invocationCallOrder[0] ?? 0,
    );

    const [dbQuente, optsQuente, depsQuente] = quente.mock.calls[0] ?? [];
    const [dbAdiada, optsAdiada, depsAdiada] = adiada.mock.calls[0] ?? [];
    expect(dbQuente).toBe(h.db);
    expect(dbAdiada).toBe(h.db);
    // The limit EXACTLY, and nothing else: an `olderThanMs` here would move the
    // shared core's window, a `now` would freeze its clock.
    expect(optsQuente).toEqual({ limit: 10 });
    expect(optsAdiada).toEqual({ limit: 10 });
    expect(depsAdiada).toBe(depsQuente);

    // The sweep is not a task: same flow, no attempt, no task id.
    expect(depsQuente?.registro).toEqual({ fluxo: 'intake', tentativa: null, idTarefa: null });
    // The environment passed WHOLE and live — the context reads the switch.
    expect(depsQuente?.ambiente).toBe(process.env);

    // The importer's `mapa` union: the union sentinel, every element passed through.
    const uniao = depsQuente?.arrayUnion('x', 'y');
    expect(uniao).toBeInstanceOf(FieldValue);
    expect((uniao as FieldValue).isEqual(FieldValue.arrayUnion('x', 'y'))).toBe(true);
    expect((uniao as FieldValue).isEqual(FieldValue.arrayRemove('x', 'y'))).toBe(false);

    // ONE process-wide CEP client across runs (its memo and in-flight dedup).
    await rodarAgendamento(reprocessLojaIntegradaNotifications);
    const proxima = quente.mock.calls[1]?.[2];
    expect(depsQuente?.viaCep).toBeDefined();
    expect(proxima?.viaCep).toBe(depsQuente?.viaCep);
  });

  it('binds the importer from the REAL seam table, read per run', async () => {
    // A sentinel the seam hands back: the root must pass exactly it. A root that
    // hard-coded the order import (or cached the table at load) would pass this
    // test's sibling and fail this one.
    const sentinela: ImportadorPedidoLi = () => Promise.resolve({ kind: 'importado' });
    vi.mocked(notificacao.importadorPedidoLi).mockReturnValueOnce(sentinela);

    await rodarAgendamento(reprocessLojaIntegradaNotifications);

    expect(notificacao.importadorPedidoLi).toHaveBeenCalledTimes(1);
    const deps = vi.mocked(notificacao.reprocessarNotificacoesLi).mock.calls[0]?.[2];
    expect(deps?.importador).toBe(sentinela);
  });

  it('and with the seam untouched it is the table itself — the step-5 order import', async () => {
    await rodarAgendamento(reprocessLojaIntegradaNotifications);

    const deps = vi.mocked(notificacao.reprocessarNotificacoesLi).mock.calls[0]?.[2];
    expect(deps?.importador).toBe(notificacao.DESTINO_TIPO_LI.pedido);
    expect(deps?.importador).toBe(importarPedidoLi);
    // ONE set of read deps: the deferred lane runs the same importer.
    expect(vi.mocked(notificacao.reprocessarAdiadasLi).mock.calls[0]?.[2]).toBe(deps);
  });

  it('D17: runs the real pipeline, the step-5 importer bound: with the switch off a failed row MIGRATES to deferred, and a deferred one stays', async () => {
    const stdout = espiarStdout();
    try {
      const falhou = seedNotificacaoLi(fake, 'conta-li-1', '1001', 'failed');
      const adiada = seedNotificacaoLi(fake, 'conta-li-1', '1002', 'deferred');

      await rodarAgendamento(reprocessLojaIntegradaNotifications);

      // The seam is FILLED, and still nothing reached it: the switch refused
      // first, before any Firestore read of the conta.
      const deps = vi.mocked(notificacao.reprocessarNotificacoesLi).mock.calls[0]?.[2];
      expect(deps?.importador).toBe(importarPedidoLi);
      expect(fake.leituras.filter((c) => !c.startsWith('notificacoesLojaIntegrada/'))).toEqual([]);
      expect(fake.ler(falhou)).toMatchObject({
        status: 'deferred',
        tentativas: 0,
        erro: 'adiado/chamadas-desligadas',
      });
      // Seeded with 3 deferred passes: this one is the 4th, still below the cap.
      expect(fake.ler(adiada)).toMatchObject({
        status: 'deferred',
        tentativas: 4,
        erro: 'adiado/chamadas-desligadas',
      });

      // The switch refused before any conta read, and its line carries the
      // sweep's registro — the binding the queue's own line would carry.
      const bloqueadas = stdout
        .escritas()
        .map((linha) => JSON.parse(linha) as Record<string, unknown>)
        .filter((linha) => linha.evento === 'chamada-bloqueada');
      expect(bloqueadas).toHaveLength(2);
      for (const linha of bloqueadas) {
        expect(linha).toMatchObject({
          conta: 'conta-li-1',
          fluxo: 'intake',
          tentativa: null,
          idTarefa: null,
        });
      }
    } finally {
      stdout.restaurar();
    }
  });

  it('D17: with the switch off, a deferred row’s LAST pass parks through the real pipeline, and the bound exhaustion signal stays silent — no ERROR line, no aviso', async () => {
    const stdout = espiarStdout();
    const erro = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const erroConsole = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const adiada = seedNotificacaoLi(fake, 'conta-li-1', '1003', 'deferred', {
        tentativas: MAX_TENTATIVAS_DEFERRED - 1,
      });

      await rodarAgendamento(reprocessLojaIntegradaNotifications);

      // The switch refused before any conta read: a RETURNED defer, parked at
      // the deferred cap, whose `erro` is the record.
      expect(fake.ler(adiada)).toMatchObject({
        status: 'parked',
        tentativas: MAX_TENTATIVAS_DEFERRED,
        erro: 'adiado/chamadas-desligadas',
      });
      expect(fake.leituras.filter((c) => !c.startsWith('notificacoesLojaIntegrada/'))).toEqual([]);
      // `onRetriesExhausted` is bound (step 5), but it answers a THROWN
      // park only: neither ERROR line, and the one write is the park's mark.
      expect(erro).not.toHaveBeenCalled();
      expect(erroConsole).not.toHaveBeenCalled();
      expect(fake.escritas.map((e) => e.caminho)).toEqual([adiada]);
    } finally {
      erro.mockRestore();
      erroConsole.mockRestore();
      stdout.restaurar();
    }
  });

  it('logs the two lanes SEPARATELY, and a per-row failure by document id only', async () => {
    vi.mocked(notificacao.reprocessarNotificacoesLi).mockResolvedValueOnce({
      processed: 2,
      outcomes: { deferred: 1, failed: 1 },
      errors: [{ docId: 'conta-li-1:1001:poll:-', message: 'mensagem-que-nao-vai-ao-log' }],
    });
    vi.mocked(notificacao.reprocessarAdiadasLi).mockResolvedValueOnce({
      processed: 3,
      outcomes: { deferred: 3 },
      errors: [],
    });

    await rodarAgendamento(reprocessLojaIntegradaNotifications);

    // `readCache` is THIS lane's delta, `null` when the lane touched no cache —
    // as here, where both lanes are stubbed.
    expect(info).toHaveBeenNthCalledWith(1, '[loja-integrada] reprocess sweep (quente)', {
      processed: 2,
      outcomes: { deferred: 1, failed: 1 },
      errorCount: 1,
      readCache: null,
    });
    expect(info).toHaveBeenNthCalledWith(2, '[loja-integrada] reprocess sweep (adiada)', {
      processed: 3,
      outcomes: { deferred: 3 },
      errorCount: 0,
      readCache: null,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[loja-integrada] reprocess sweep (quente) had per-doc failures',
      { docIds: ['conta-li-1:1001:poll:-'] },
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('mensagem-que-nao-vai-ao-log');
  });

  // The stubbed lanes above touch no cache, so both deltas are `null` there and
  // a deferred lane measured from the HOT lane's mark would read the same. Here
  // the lanes run real: the hot lane's one row loads the conta through the read
  // cache, the deferred lane has no row and reads nothing — so its delta must
  // come out zero, not the hot lane's reads counted a second time.
  it("measures each lane's readCache from ITS OWN mark — the deferred lane does not repeat the hot lane's reads", async () => {
    vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', 'on');
    seedConta(fake, 'conta-li-1');
    seedCredencial(fake, 'conta-li-1');
    const falhou = seedNotificacaoLi(fake, 'conta-li-1', '1001', 'failed');
    // The switch is ON here, so the real importer would call the platform: a
    // sentinel that reads nothing takes its place, and the lanes stay real.
    const importados: string[] = [];
    vi.mocked(notificacao.importadorPedidoLi).mockReturnValueOnce((_db, _ctx, payload) => {
      importados.push(payload.numero);
      return Promise.resolve({ kind: 'sem-mudanca' });
    });

    await rodarAgendamento(reprocessLojaIntegradaNotifications);

    // Anti-vacuity: the hot lane really ran its row through the context and the
    // importer, and the resolved row is gone.
    expect(importados).toEqual(['1001']);
    expect(fake.ler(falhou)).toBeUndefined();
    expect(info).toHaveBeenNthCalledWith(
      1,
      '[loja-integrada] reprocess sweep (quente)',
      expect.objectContaining({
        processed: 1,
        readCache: { 'li:integracao': { hits: 0, misses: 1 } },
      }),
    );
    expect(info).toHaveBeenNthCalledWith(
      2,
      '[loja-integrada] reprocess sweep (adiada)',
      expect.objectContaining({
        processed: 0,
        readCache: { 'li:integracao': { hits: 0, misses: 0 } },
      }),
    );
  });
});

describe('sweepLojaIntegradaTokenExpiry', () => {
  it('runs DAILY at 06:30 America/Sao_Paulo', () => {
    // The first warning is 30 days out and the date is typed by an operator: a
    // daily walk is what keeps the horizon from passing between two ticks.
    expect(gatilhoDe(sweepLojaIntegradaTokenExpiry).schedule).toBe('30 6 * * *');
    expect(gatilhoDe(sweepLojaIntegradaTokenExpiry).timeZone).toBe('America/Sao_Paulo');
  });

  it('is NOT weekly — `30 6 * * 1` reads the same at a glance', () => {
    expect(gatilhoDe(sweepLojaIntegradaTokenExpiry).schedule).not.toBe('30 6 * * 1');
  });

  it('has timeoutSeconds 120', () => {
    expect(endpointOf(sweepLojaIntegradaTokenExpiry).timeoutSeconds).toBe(120);
  });

  it('binds the database, a tier-0 increment, the clock in ms and the functions logger', async () => {
    const antes = Date.now();
    await rodarAgendamento(sweepLojaIntegradaTokenExpiry);
    const depois = Date.now();

    const chamadas = vi.mocked(expiracao.sweepLojaIntegradaTokenExpiry).mock.calls;
    expect(chamadas).toHaveLength(1);
    const [db, deps] = chamadas[0] ?? [];
    expect(db).toBe(h.db);
    expect(deps?.nowMs).toBeGreaterThanOrEqual(antes);
    expect(deps?.nowMs).toBeLessThanOrEqual(depois);
    expect(deps?.logger).toBe(logger);
    const incremento = deps?.increment(2);
    expect(incremento).toBeInstanceOf(FieldValue);
    expect((incremento as FieldValue).isEqual(FieldValue.increment(2))).toBe(true);
    // NEAR-MISS: the step is passed through, not fixed at 1.
    expect((incremento as FieldValue).isEqual(FieldValue.increment(1))).toBe(false);
  });

  it('logs one line of counters', async () => {
    await rodarAgendamento(sweepLojaIntegradaTokenExpiry);

    expect(info).toHaveBeenCalledExactlyOnceWith('[loja-integrada] token expiry sweep', {
      contas: 4,
      semCredencial: 1,
      estacionadas: 1,
      expiracao: { criado: 1 },
      reconexao: { resolvido: 1 },
      orfaos: 0,
      errorCount: 1,
    });
  });
});

/* -------------------------------------------------------------------------- */
/*                                  The queue                                 */
/* -------------------------------------------------------------------------- */

describe('filaLeituraLojaIntegrada — the declared options', () => {
  const fila = filaDe(filaLeituraLojaIntegrada);

  it('dispatches ONE task at a time, one per second — a correctness property, not a knob', () => {
    // The pacer sleeps 2 000 ms before every Loja Integrada call; only under
    // concurrency 1 does that bound the queue to 30 calls a minute across task
    // boundaries. Exact equality: a 2 here halves the guarantee and still
    // "has a rate limit".
    expect(fila.rateLimits).toEqual({ maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 });
  });

  it('gives up exactly when the pipeline starts to persist: maxAttempts IS TASK_MAX_ATTEMPTS', () => {
    // The handler persists instead of throwing on the attempt this constant calls
    // last. A queue that gave up earlier drops the notification with no failure
    // document; one that gave up later re-delivers a payload already recorded.
    expect(fila.retryConfig.maxAttempts).toBe(TASK_MAX_ATTEMPTS);
    // ÂNCORA: the ladder arithmetic below is written for three.
    expect(TASK_MAX_ATTEMPTS).toBe(3);
  });

  it('backs off 60 s → 300 s with ONE doubling, so each retry lands in a fresh minute', () => {
    expect(fila.retryConfig.minBackoffSeconds).toBe(60);
    expect(fila.retryConfig.maxBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxDoublings).toBe(1);
  });

  it('has timeoutSeconds 300 — neither the 60 s default nor the 540 of a sweep', () => {
    const timeout = endpointOf(filaLeituraLojaIntegrada).timeoutSeconds;
    expect(timeout).toBe(300);
    expect(timeout).not.toBe(60);
    expect(timeout).not.toBe(540);
  });

  it('has 512 MiB of memory — 256 MiB ran out on the production nightly', () => {
    // The nightly reconcile's first slice peaked at 271-272 MiB with the price
    // arm alone at the production catalogue; the stock arm adds the store's
    // stock list, the snapshot and the kits map to the same slices
    // (filaLeitura.ts, "Options").
    expect(endpointOf(filaLeituraLojaIntegrada).availableMemoryMb).toBe(512);
  });

  it('closes its whole retry ladder inside HALF the hot sweep window', () => {
    // N runs and the N-1 backoffs BETWEEN them must fit in at most half of the
    // hour after which the hot sweep re-drives a `failed` row: 3 × 300 + 2 × 300.
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpointOf(filaLeituraLojaIntegrada).timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const escadaSegundos = tentativas * execucao + Math.max(tentativas - 1, 0) * backoff;
    expect(escadaSegundos).toBe(1500);
    expect(escadaSegundos).toBeLessThanOrEqual(1800);
  });

  it('closes the SAME ladder with ONE product import as a co-tenant: each attempt may wait one import dispatch', () => {
    // The import (master plan step 9) rides this queue at concurrency 1, so an order-intake
    // attempt may first wait for one import dispatch — at most its budget plus its tail
    // (`importacao/orcamento.ts`). With that wait on every attempt, the ladder still fits half
    // the hot sweep's hour: 3 × (300 + 100) + 2 × 300 = 1 800. That is K = 1 import running:
    // the next test states what K imports at once cost.
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpointOf(filaLeituraLojaIntegrada).timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const despachoDaImportacaoS =
      (ORCAMENTO_DESPACHO_IMPORTACAO_LI_MS + CAUDA_DESPACHO_IMPORTACAO_LI_MS) / 1000;
    const escadaSegundos =
      tentativas * (execucao + despachoDaImportacaoS) + Math.max(tentativas - 1, 0) * backoff;
    expect(despachoDaImportacaoS).toBe(100);
    // The dispatch's own ceiling IS that sum (the budget module derives it, never a third number).
    expect(DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS).toBe(despachoDaImportacaoS * 1000);
    expect(escadaSegundos).toBe(1800);
    expect(escadaSegundos).toBeLessThanOrEqual(1800);
    // And a dispatch fits the queue's own timeout, with room for the platform's start-up.
    expect(despachoDaImportacaoS).toBeLessThan(execucao);
  });

  it('with K imports running at once (one per conta), each attempt may wait K dispatches: half the hour holds for K = 1 only, the whole hour up to K = 7', () => {
    // The start guard allows one running import PER CONTA, and every conta's chain rides this one
    // queue. An intake task waits for the dispatch running when it arrived and for every chain's
    // continuation scheduled before it (each chain has at most one queued at a time): K
    // dispatches, so the ladder is 3 × (300 + K × 100) + 2 × 300. Two contas importing at once
    // (2 100 s) no longer fit half the hot sweep's hour — the margin, not the bound: a ladder that
    // fits the hour still closes before the hot sweep re-drives the row.
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpointOf(filaLeituraLojaIntegrada).timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const despachoS = DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS / 1000;
    const escada = (k: number): number =>
      tentativas * (execucao + k * despachoS) + Math.max(tentativas - 1, 0) * backoff;
    const MEIA_HORA = 1800;
    const HORA_DO_SWEEP_QUENTE = 3600;
    expect(escada(1)).toBe(1800);
    expect(escada(1)).toBeLessThanOrEqual(MEIA_HORA);
    // ⚠️ NEAR-MISS: one more import at once breaks the half-hour margin.
    expect(escada(2)).toBe(2100);
    expect(escada(2)).toBeGreaterThan(MEIA_HORA);
    // The largest K whose ladder still closes inside the hot sweep's hour.
    const kMaximo = Math.max(
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].filter((k) => escada(k) <= HORA_DO_SWEEP_QUENTE),
    );
    expect(kMaximo).toBe(7);
  });

  it('the stock reconcile is ONE chain for every conta: an intake attempt waits at most ONE reconcile slice (the import’s 100 s) — K = imports running + 1', () => {
    // Master plan step 12 (PR 12-g): the daily reconcile rides this queue as ONE chain of slices
    // for every conta (contas run one after another inside it), each slice held to the import's
    // own budget + tail — the SAME constant, never a third number. So it is one co-tenant whatever
    // the number of contas: alone, the ladder is the K = 1 case; beside one import, K = 2.
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpointOf(filaLeituraLojaIntegrada).timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const sliceS = DURACAO_MAXIMA_SLICE_RECONCILE_LI_MS / 1000;
    expect(DURACAO_MAXIMA_SLICE_RECONCILE_LI_MS).toBe(DURACAO_MAXIMA_DESPACHO_IMPORTACAO_LI_MS);
    const escada = (k: number): number =>
      tentativas * (execucao + k * sliceS) + Math.max(tentativas - 1, 0) * backoff;
    // The reconcile alone: 3 × (300 + 100) + 2 × 300.
    expect(escada(1)).toBe(1800);
    expect(escada(1)).toBeLessThanOrEqual(1800);
    // ⚠️ NEAR-MISS: beside one import it no longer fits half the hour, but still fits the hour.
    expect(escada(2)).toBe(2100);
    expect(escada(2)).toBeGreaterThan(1800);
    expect(escada(2)).toBeLessThanOrEqual(3600);
  });

  it('declares the invoker, the leg whose absence fails invisibly (#1133)', () => {
    expect(fila.invoker).toEqual([
      'apphosting@p.iam.gserviceaccount.com',
      '1-compute@developer.gserviceaccount.com',
    ]);
  });
});

/**
 * The WRITES queue (master plan step 7). Every Loja Integrada write runs here,
 * its sweep included, and the rule-7 argument of the status write-back rests on
 * these numbers: one dispatch at a time, one instance serving one request, and
 * a retry that can only start after an abandoned attempt can no longer write.
 * The real Cloud Tasks honours them; no emulator lane can — so this block is
 * the only place a change to them fails.
 */
describe('filaEscritaLojaIntegrada — the declared options', () => {
  const fila = filaDe(filaEscritaLojaIntegrada);
  const endpoint = endpointOf(filaEscritaLojaIntegrada);
  const timeoutMs = (endpoint.timeoutSeconds as number) * 1000;

  it('dispatches ONE task at a time, one per second — exactly the reads queue’s rate', () => {
    expect(fila.rateLimits).toEqual({ maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 });
  });

  it('runs on ONE instance serving ONE request: an abandoned dispatch cannot run beside the next on a SECOND instance', () => {
    // NEAR-MISS of the codebase default (`maxInstances: 10`, options.ts) and of
    // the gen2 default concurrency (80 when CPU >= 1). This NARROWS the overlap,
    // it does not close it: a still-running abandoned handler and a duplicate
    // delivery remain, logged as `escrita-duplicada` by the history check.
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.concurrency).toBe(1);
  });

  it('gives up exactly when the pipeline starts to persist: maxAttempts IS TASK_MAX_ATTEMPTS', () => {
    expect(fila.retryConfig.maxAttempts).toBe(TASK_MAX_ATTEMPTS);
    expect(TASK_MAX_ATTEMPTS).toBe(3);
  });

  it('backs off a FLAT 300 s (no doubling): +5 and +10 minutes', () => {
    expect(fila.retryConfig.minBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxDoublings).toBe(0);
  });

  it('a retry starts only after the abandoned attempt can no longer write: minBackoff ≥ the last PUT start + one PUT deadline', () => {
    // No write starts later than PRAZO_ULTIMA_ESCRITA_MS after the dispatch
    // began, and a write that starts is cut by PRAZO_LI_MS.escrita.
    expect(PRAZO_ULTIMA_ESCRITA_MS).toBe(260_000);
    expect(PRAZO_LI_MS.escrita).toBe(20_000);
    expect((fila.retryConfig.minBackoffSeconds ?? 0) * 1000).toBeGreaterThanOrEqual(
      PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita,
    );
    // …and the last write can end before the platform cuts the attempt.
    expect(PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita).toBeLessThanOrEqual(timeoutMs);
  });

  it('has timeoutSeconds 300, and the worst run (134 s) plus the varredura budget (140 s) fits in it', () => {
    expect(endpoint.timeoutSeconds).toBe(300);
    // The worst run and the worst try that throws for a retry are MEASURED on
    // the flow's real call and wait sequence (every call at its full deadline):
    // `processarRastreio.test.ts` pins that no run of its one-write grid is
    // slower than these constants and that the grid reaches each one exactly.
    // ÂNCORA: the values the plan states.
    expect(PIOR_EXECUCAO_RASTREIO_LI_MS).toBe(134_000);
    expect(PIOR_TENTATIVA_RECUSADA_RASTREIO_LI_MS).toBe(68_000);
    expect(PIOR_TENTATIVA_RECUSADA_RASTREIO_LI_MS).toBeLessThanOrEqual(
      PIOR_EXECUCAO_RASTREIO_LI_MS,
    );
    // A row the varredura starts just inside its budget still ends in time.
    expect(VARREDURA_ESCRITA_ORCAMENTO_MS).toBe(140_000);
    expect(VARREDURA_ESCRITA_ORCAMENTO_MS + PIOR_EXECUCAO_RASTREIO_LI_MS).toBeLessThanOrEqual(
      timeoutMs,
    );
  });

  it('closes its whole retry ladder inside the hot sweep window: 3 × 300 + 2 × 300 = 1 500 ≤ 1 800', () => {
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpoint.timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const escadaSegundos = tentativas * execucao + Math.max(tentativas - 1, 0) * backoff;
    expect(escadaSegundos).toBe(1500);
    expect(escadaSegundos).toBeLessThanOrEqual(1800);
  });

  it('declares the invoker, the leg whose absence fails invisibly (#1133)', () => {
    expect(fila.invoker).toEqual([
      'apphosting@p.iam.gserviceaccount.com',
      '1-compute@developer.gserviceaccount.com',
    ]);
  });

  it('a listing step waits out another dispatch’s store write until that write can no longer be in flight', () => {
    // The reservation is stamped by a dispatch that began before it; that dispatch starts no
    // write later than PRAZO_ULTIMA_ESCRITA_MS after it began, and a write is cut at
    // PRAZO_LI_MS.escrita. A younger reservation of another dispatch makes the step WAIT.
    expect(PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS).toBe(300_000);
    expect(PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS).toBeGreaterThanOrEqual(
      PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita,
    );
  });

  it('a listing step’s worst case fits one attempt, and a job reads as stalled only after a whole retry ladder', () => {
    // One dispatch runs one step; its slowest step, every call at its whole deadline.
    expect(PIOR_PASSO_ANUNCIO_LI_MS).toBe(68_000);
    expect(PIOR_PASSO_ANUNCIO_LI_MS).toBeLessThanOrEqual(timeoutMs);
    // 30 min covers one task's whole retry ladder plus the pause delay; a chain stalled longer may be
    // taken over, which is safe because a stale chain's decisions and reservations lose.
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const backoffMs = (fila.retryConfig.maxBackoffSeconds ?? 0) * 1000;
    const escadaMs = tentativas * timeoutMs + Math.max(tentativas - 1, 0) * backoffMs;
    expect(PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS).toBe(1_800_000);
    expect(PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS).toBeGreaterThanOrEqual(
      escadaMs + ATRASO_PAUSA_ANUNCIO_LI_S * 1000,
    );
  });

  it('a listing task that looks a category or brand up on a whole list fits one attempt too', () => {
    // The deciding GET and one catalogue list at its page ceiling, every call at its whole
    // deadline; that task sends nothing, so the last-write bound does not apply to it.
    expect(PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS).toBe(244_000);
    expect(PIOR_PASSO_COM_CATALOGO_ANUNCIO_LI_MS).toBeLessThanOrEqual(timeoutMs);
  });

  it('a listing task that creates a product fits one attempt, and its POST starts inside the last-write bound', () => {
    // Two reads, the POST and its confirming search, every call at its whole deadline.
    expect(PIOR_PASSO_CRIAR_ANUNCIO_LI_MS).toBe(92_000);
    expect(PIOR_PASSO_CRIAR_ANUNCIO_LI_MS).toBeLessThanOrEqual(timeoutMs);
    const pesquisaMs = 2 * RITMO_ESCRITA_LI_MS + PRAZO_LI_MS.leitura;
    const inicioDoPostMs = PIOR_PASSO_CRIAR_ANUNCIO_LI_MS - pesquisaMs - PRAZO_LI_MS.escrita;
    expect(inicioDoPostMs).toBe(48_000);
    expect(inicioDoPostMs).toBeLessThanOrEqual(PRAZO_ULTIMA_ESCRITA_MS);
  });
});

/**
 * The STOCK queue (master plan step 12, PR 12-e). Its options are the writes
 * queue's, EXACTLY, and for the same reasons: one send run at a time, one
 * instance serving one request, and a retry that can only start after an
 * abandoned attempt can no longer write. The real Cloud Tasks honours them; no
 * emulator lane can — so this block is the only place a change to them fails.
 */
describe('filaEstoqueLojaIntegrada — the declared options', () => {
  const fila = filaDe(filaEstoqueLojaIntegrada);
  const endpoint = endpointOf(filaEstoqueLojaIntegrada);
  const timeoutMs = (endpoint.timeoutSeconds as number) * 1000;

  it('dispatches ONE task at a time, one per second', () => {
    expect(fila.rateLimits).toEqual({ maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 });
  });

  it('runs on ONE instance serving ONE request', () => {
    // NEAR-MISS of the codebase default (`maxInstances: 10`, options.ts) and of
    // the gen2 default concurrency. Narrowed, not closed: an abandoned handler
    // still running and a duplicate delivery remain, each writing an ABSOLUTE
    // quantity decided by its own fresh read.
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.concurrency).toBe(1);
  });

  it('gives up exactly when the run concludes a refused write: maxAttempts IS TASK_MAX_ATTEMPTS', () => {
    expect(fila.retryConfig.maxAttempts).toBe(TASK_MAX_ATTEMPTS);
    expect(TASK_MAX_ATTEMPTS).toBe(3);
  });

  it('backs off a FLAT 300 s (no doubling)', () => {
    expect(fila.retryConfig.minBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxDoublings).toBe(0);
  });

  it('a retry starts only after the abandoned attempt can no longer write: minBackoff ≥ the last PUT start + one PUT deadline', () => {
    expect((fila.retryConfig.minBackoffSeconds ?? 0) * 1000).toBeGreaterThanOrEqual(
      PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita,
    );
    expect(PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita).toBeLessThanOrEqual(timeoutMs);
  });

  it('has timeoutSeconds 300, and the worst run (68 s) fits in it, its PUT starting far inside the write deadline', () => {
    expect(endpoint.timeoutSeconds).toBe(300);
    // MEASURED on the run's real call and wait sequence (every call at its full
    // deadline): `processarEstoque.test.ts` pins that no run of its grid is
    // slower and that the grid reaches it exactly. ÂNCORA: the value stated.
    expect(PIOR_EXECUCAO_ESTOQUE_LI_MS).toBe(68_000);
    expect(PIOR_EXECUCAO_ESTOQUE_LI_MS).toBeLessThanOrEqual(timeoutMs);
    // The PUT follows the deciding GET at once: two pacer intervals and one read
    // deadline after the dispatch began, at the latest.
    const inicioDoPutMs = 2 * RITMO_ESCRITA_LI_MS + PRAZO_LI_MS.leitura;
    expect(inicioDoPutMs).toBe(24_000);
    expect(inicioDoPutMs).toBeLessThan(PRAZO_ULTIMA_ESCRITA_MS);
  });

  it('closes its whole retry ladder inside half an hour: 3 × 300 + 2 × 300 = 1 500 ≤ 1 800', () => {
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpoint.timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const escadaSegundos = tentativas * execucao + Math.max(tentativas - 1, 0) * backoff;
    expect(escadaSegundos).toBe(1500);
    expect(escadaSegundos).toBeLessThanOrEqual(1800);
  });

  it('declares the invoker, the leg whose absence fails invisibly (#1133)', () => {
    expect(fila.invoker).toEqual([
      'apphosting@p.iam.gserviceaccount.com',
      '1-compute@developer.gserviceaccount.com',
    ]);
  });

  it('its options are the writes queue’s, EXACTLY — queue, retry ladder, instances, CPU and timeout', () => {
    expect(filaDe(filaEstoqueLojaIntegrada)).toEqual(filaDe(filaEscritaLojaIntegrada));
    const escrita = endpointOf(filaEscritaLojaIntegrada);
    expect(endpoint.concurrency).toBe(escrita.concurrency);
    expect(endpoint.maxInstances).toBe(escrita.maxInstances);
    expect(endpoint.cpu).toBe(escrita.cpu);
    expect(endpoint.timeoutSeconds).toBe(escrita.timeoutSeconds);
    expect(endpoint.region).toEqual(escrita.region);
  });
});

/**
 * The PRICE queue (master plan step 13, PR 13-d). Its options are the stock
 * queue's, EXACTLY — and so the writes queue's — for the same reasons: one send
 * run at a time, one instance serving one request, and a retry that can only
 * start after an abandoned attempt can no longer write. The real Cloud Tasks
 * honours them; no emulator lane can — so this block is the only place a change
 * to them fails.
 */
describe('filaPrecoLojaIntegrada — the declared options', () => {
  const fila = filaDe(filaPrecoLojaIntegrada);
  const endpoint = endpointOf(filaPrecoLojaIntegrada);
  const timeoutMs = (endpoint.timeoutSeconds as number) * 1000;

  it('dispatches ONE task at a time, one per second', () => {
    expect(fila.rateLimits).toEqual({ maxConcurrentDispatches: 1, maxDispatchesPerSecond: 1 });
  });

  it('runs on ONE instance serving ONE request', () => {
    // NEAR-MISS of the codebase default (`maxInstances: 10`, options.ts) and of
    // the gen2 default concurrency. Narrowed, not closed: an abandoned handler
    // still running and a duplicate delivery remain, each writing an ABSOLUTE
    // price decided by its own fresh read.
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.concurrency).toBe(1);
  });

  it('gives up exactly when the run concludes a refused write: maxAttempts IS TASK_MAX_ATTEMPTS', () => {
    expect(fila.retryConfig.maxAttempts).toBe(TASK_MAX_ATTEMPTS);
    expect(TASK_MAX_ATTEMPTS).toBe(3);
  });

  it('backs off a FLAT 300 s (no doubling)', () => {
    expect(fila.retryConfig.minBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxBackoffSeconds).toBe(300);
    expect(fila.retryConfig.maxDoublings).toBe(0);
  });

  it('a retry starts only after the abandoned attempt can no longer write: minBackoff ≥ the last PUT start + one PUT deadline', () => {
    expect((fila.retryConfig.minBackoffSeconds ?? 0) * 1000).toBeGreaterThanOrEqual(
      PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita,
    );
    expect(PRAZO_ULTIMA_ESCRITA_MS + PRAZO_LI_MS.escrita).toBeLessThanOrEqual(timeoutMs);
  });

  it('has timeoutSeconds 300, and the worst run (68 s) fits in it, its PUT starting far inside the write deadline', () => {
    expect(endpoint.timeoutSeconds).toBe(300);
    // MEASURED on the run's real call and wait sequence (every call at its full
    // deadline): `processarPreco.test.ts` pins that no run of its grid is slower
    // and that the grid reaches it exactly. ÂNCORA: the value stated.
    expect(PIOR_EXECUCAO_PRECO_LI_MS).toBe(68_000);
    expect(PIOR_EXECUCAO_PRECO_LI_MS).toBeLessThanOrEqual(timeoutMs);
    // The PUT follows the deciding GET at once: two pacer intervals and one read
    // deadline after the dispatch began, at the latest.
    const inicioDoPutMs = 2 * RITMO_ESCRITA_LI_MS + PRAZO_LI_MS.leitura;
    expect(inicioDoPutMs).toBe(24_000);
    expect(inicioDoPutMs).toBeLessThan(PRAZO_ULTIMA_ESCRITA_MS);
  });

  it('closes its whole retry ladder inside half an hour: 3 × 300 + 2 × 300 = 1 500 ≤ 1 800', () => {
    const tentativas = fila.retryConfig.maxAttempts ?? 0;
    const execucao = endpoint.timeoutSeconds as number;
    const backoff = fila.retryConfig.maxBackoffSeconds ?? 0;
    const escadaSegundos = tentativas * execucao + Math.max(tentativas - 1, 0) * backoff;
    expect(escadaSegundos).toBe(1500);
    expect(escadaSegundos).toBeLessThanOrEqual(1800);
  });

  it('declares the invoker, the leg whose absence fails invisibly (#1133)', () => {
    expect(fila.invoker).toEqual([
      'apphosting@p.iam.gserviceaccount.com',
      '1-compute@developer.gserviceaccount.com',
    ]);
  });

  it('its options are the stock queue’s, EXACTLY — queue, retry ladder, instances, CPU and timeout', () => {
    expect(filaDe(filaPrecoLojaIntegrada)).toEqual(filaDe(filaEstoqueLojaIntegrada));
    const estoque = endpointOf(filaEstoqueLojaIntegrada);
    expect(endpoint.concurrency).toBe(estoque.concurrency);
    expect(endpoint.maxInstances).toBe(estoque.maxInstances);
    expect(endpoint.cpu).toBe(estoque.cpu);
    expect(endpoint.timeoutSeconds).toBe(estoque.timeoutSeconds);
    expect(endpoint.region).toEqual(estoque.region);
  });
});

describe('reconciliarEstoqueLojaIntegrada — the options (master plan step 12, PR 12-g)', () => {
  /** The minutes past the hour a five-field cron fires at, computed (`*`, `*\/n`, `a,b`). */
  function minutosDoCron(cron: string): Set<number> {
    const [campo = ''] = cron.split(' ');
    const minutos = new Set<number>();
    for (const parte of campo.split(',')) {
      const passo = /^\*\/(\d+)$/.exec(parte);
      if (parte === '*') for (let m = 0; m < 60; m += 1) minutos.add(m);
      else if (passo !== null) for (let m = 0; m < 60; m += Number(passo[1])) minutos.add(m);
      else minutos.add(Number(parte));
    }
    return minutos;
  }

  it('fires daily at 04:23 America/Sao_Paulo, with a 60 s timeout (one enqueue) and a scheduler retry', () => {
    expect(gatilhoDe(reconciliarEstoqueLojaIntegrada).schedule).toBe('23 4 * * *');
    expect(gatilhoDe(reconciliarEstoqueLojaIntegrada).timeZone).toBe('America/Sao_Paulo');
    expect(endpointOf(reconciliarEstoqueLojaIntegrada).timeoutSeconds).toBe(60);
    const retry = (
      endpointOf(reconciliarEstoqueLojaIntegrada).scheduleTrigger as {
        retryConfig?: { retryCount?: number };
      }
    ).retryConfig;
    expect(retry?.retryCount).toBe(3);
  });

  it('⚠️ minute 23 is fired by NO other schedule of the codebase (computed, not eyeballed)', () => {
    const outros = Object.entries(AGENDAMENTOS).filter(
      ([nome]) => nome !== 'reconciliarEstoqueLojaIntegrada',
    );
    expect(outros).toHaveLength(4);
    for (const [nome, fn] of outros) {
      const cron = gatilhoDe(fn).schedule ?? '';
      expect(minutosDoCron(cron).has(23), nome).toBe(false);
    }
    // ÂNCORA: the helper sees what each cron fires — `*\/5` fires 0 and 55, `15,45` its two.
    expect(minutosDoCron('*/5 * * * *').has(55)).toBe(true);
    expect(minutosDoCron('15,45 * * * *')).toEqual(new Set([15, 45]));
    expect(minutosDoCron('23 4 * * *')).toEqual(new Set([23]));
  });
});

describe('varrerEscritasLojaIntegrada — the options', () => {
  it('ticks at :15 and :45 America/Sao_Paulo, offset from the reads sweep, with a 60 s timeout (it only enqueues)', () => {
    expect(gatilhoDe(varrerEscritasLojaIntegrada).schedule).toBe('15,45 * * * *');
    expect(gatilhoDe(varrerEscritasLojaIntegrada).timeZone).toBe('America/Sao_Paulo');
    expect(endpointOf(varrerEscritasLojaIntegrada).timeoutSeconds).toBe(60);
  });
});

/* -------------------------------------------------------------------------- */
/*                            The Firestore triggers                          */
/* -------------------------------------------------------------------------- */

describe('the Firestore triggers (GATILHOS)', () => {
  it("every GATILHO binds the NAMED 'default' database — never '(default)', never an absent one", () => {
    // THE load-bearing assertion of this block, and it MUST be an exact equality
    // on the parsed field — never a `JSON.stringify(...).toContain('default')`:
    // the serialized endpoint always carries `"namespace":"(default)"`, and an
    // OMITTED `database` defaults to `"(default)"` too, so a substring check
    // passes in every case and guards nothing. Firestore Enterprise names this
    // project's database literally `default`; a trigger bound to `(default)`
    // deploys fine and never fires. This offline pin, not the emulator lane,
    // guards the binding: the emulator auto-creates any database it is asked
    // for, so a wrong one is not proven to fail there.
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      const banco = gatilhoDeEvento(fn).eventFilters?.database;
      expect(banco, nome).toBe('default');
      // NEAR-MISS: the sentinel spelling and the absent value, both refused.
      expect(banco, nome).toBeDefined();
      expect(banco, nome).not.toBe('(default)');
    }
  });

  it('every GATILHO declares retry: true', () => {
    // At-least-once redelivery for transient Firestore failures; without it the
    // event is dropped on the first one. A redelivery replays the ORIGINAL
    // before/after, and every arm but one is safe under that: the conta reconcile
    // reads neither (it re-reads the conta itself), the conta trigger's depósito arm
    // (PR 12-g) enqueues ONE task NAMED by the after side's update time (a replay
    // re-meets it), the history trigger, the
    // stock trigger and the price trigger enqueue NAMED tasks (the stock and
    // price ones keep no state and write nothing; their tasks re-read the stock,
    // or the ERP and the store, when they run), and the anchor's
    // remove re-derives from a guarded re-read of the
    // links stored now. ⚠️ The anchor's ADD is the exception: a blind `arrayUnion`
    // handled after its link's close (Eventarc gives no order, and a retried create
    // can land late) leaves a conta listed with no counting link, which nothing
    // removes. Accepted as the over-inclusive direction; the trigger's docblock says
    // why and what closing it would cost.
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      expect(gatilhoDeEvento(fn).retry, nome).toBe(true);
    }
  });

  it('every GATILHO listens on the path of its CAMINHOS_DOS_GATILHOS row — and no two on the same one', () => {
    // A guessed collection name deploys fine and never fires, exactly like a
    // wrong `database`. Distinctness catches a whole trigger copy-pasted with the
    // first one's `document:` kept.
    const caminhos: string[] = [];
    for (const [nome, fn] of Object.entries(GATILHOS)) {
      const esperado = CAMINHOS_DOS_GATILHOS[nome as keyof typeof GATILHOS];
      const caminho = gatilhoDeEvento(fn).eventFilterPathPatterns?.document;
      expect(caminho, nome).toBe(`${esperado.colecao}/${esperado.folha}`);
      // ÂNCORA: the handle really resolved the collection.
      expect(esperado.colecao, nome).toBe(esperado.ancora);
      caminhos.push(caminho ?? '');
    }
    expect(new Set(caminhos).size).toBe(caminhos.length);
    expect(Object.keys(CAMINHOS_DOS_GATILHOS).sort()).toEqual(Object.keys(GATILHOS).sort());
  });

  it('⚠️ build.mjs DEFINES the database id the triggers bind', () => {
    // A SOURCE assertion, because no runtime assertion can see it: unbundled,
    // `process.env.FIREBASE_DATABASE_ID ?? 'default'` answers `'default'` with
    // or without a define, so the exact-equality test above stays green over a
    // build that dropped it. The define does not change the answer for an UNSET
    // variable (the source's `??` already yields `default`, as `src/lib/admin.ts`
    // does unbundled); what it adds is narrower — `||` turns a BLANK export into
    // `default` (under `??` a blank reaches firebase-functions as `''`, which it
    // binds as `(default)`), the preflight table prints what the build baked
    // (`tools/deploy-env/preflight.test.js` fails a define that table omits), and
    // in the bundle it replaces `admin.ts`'s read too, so the binding and
    // `getDb()` share the build-time value. Remove the define and THIS test is
    // what goes red.
    const build = readFileSync(fileURLToPath(new URL('../build.mjs', import.meta.url)), 'utf8');

    expect(build).toContain("'process.env.FIREBASE_DATABASE_ID': JSON.stringify(databaseId)");
    expect(build).toContain("process.env.FIREBASE_DATABASE_ID || 'default'");
    // ÂNCORA: the file really was read and really is this codebase's build.
    expect(build).toContain("'process.env.FUNCTIONS_REGION': JSON.stringify(region)");
  });
});

/* -------------------------------------------------------------------------- */
/*                         Across every exported trigger                      */
/* -------------------------------------------------------------------------- */

describe('every trigger of the codebase', () => {
  const TODOS = { ...AGENDAMENTOS, ...FILAS, ...GATILHOS };

  it('every onSchedule export is in AGENDAMENTOS — and there are exactly five', () => {
    expect(exportadosCom('scheduleTrigger')).toEqual(Object.keys(AGENDAMENTOS).sort());
    expect(Object.keys(AGENDAMENTOS)).toHaveLength(5);
    expect(exportadosCom('scheduleTrigger')).toEqual([
      'pollLojaIntegradaPedidos',
      'reconciliarEstoqueLojaIntegrada',
      'reprocessLojaIntegradaNotifications',
      'sweepLojaIntegradaTokenExpiry',
      'varrerEscritasLojaIntegrada',
    ]);
  });

  it('the task exports are EXACTLY {filaEscritaLojaIntegrada, filaEstoqueLojaIntegrada, filaLeituraLojaIntegrada, filaPrecoLojaIntegrada}', () => {
    expect(exportadosCom('taskQueueTrigger')).toEqual(Object.keys(FILAS).sort());
    expect(exportadosCom('taskQueueTrigger')).toEqual([
      'filaEscritaLojaIntegrada',
      'filaEstoqueLojaIntegrada',
      'filaLeituraLojaIntegrada',
      'filaPrecoLojaIntegrada',
    ]);
  });

  it('every event-trigger export is in GATILHOS — exactly {onEstoqueLojaIntegrada, onHistoricoFreteLojaIntegrada, onImportacaoLojaIntegradaCriada, onIntegracaoLojaIntegradaChanged, onProdutoLojaIntegradaLinkChanged}', () => {
    // The third exhaustiveness twin: the two above filter on `scheduleTrigger`
    // and `taskQueueTrigger`, so an `onDocument*` export would otherwise have its
    // `database`, region, secrets and `retry` read by nothing.
    expect(exportadosCom('eventTrigger')).toEqual(Object.keys(GATILHOS).sort());
    expect(exportadosCom('eventTrigger')).toEqual([
      'onEstoqueLojaIntegrada',
      'onHistoricoFreteLojaIntegrada',
      'onImportacaoLojaIntegradaCriada',
      'onIntegracaoLojaIntegradaChanged',
      'onProdutoLojaIntegradaLinkChanged',
    ]);
    // The price trigger was removed on purpose: a price reaches the store only
    // through an operator's click. It must never come back as an export.
    expect(exportadosCom('eventTrigger')).not.toContain('onPrecoLojaIntegrada');
  });

  it('there is no HTTPS or callable trigger', () => {
    expect(exportadosCom('httpsTrigger')).toEqual([]);
    expect(exportadosCom('callableTrigger')).toEqual([]);
  });

  it('the THREE families are DISJOINT — nothing is a schedule, a queue and a trigger at once', () => {
    // An export in two maps would satisfy both exhaustiveness tests and have its
    // options read by the wrong set. All THREE pairs: with three families there
    // are three ways to duplicate, and two of them would pass a check written
    // for two.
    const familias = { AGENDAMENTOS, FILAS, GATILHOS };
    const pares = [
      ['AGENDAMENTOS', 'FILAS'],
      ['AGENDAMENTOS', 'GATILHOS'],
      ['FILAS', 'GATILHOS'],
    ] as const;

    for (const [a, b] of pares) {
      const naPrimeira = new Set(Object.keys(familias[a]));
      for (const nome of Object.keys(familias[b])) {
        expect(naPrimeira.has(nome), `${nome} is in ${a} AND in ${b}`).toBe(false);
      }
    }
  });

  it('every runtime export IS a trigger — a constant exported here would read as a function name', () => {
    expect(Object.keys(modulo).sort()).toEqual(Object.keys(TODOS).sort());
  });

  it('the queue export key is exactly FILA_LEITURA_LI — the enqueue target', () => {
    // `index.ts` asserts the pair at module load (a half-rename fails Firebase's
    // codebase analysis); this pins it offline, where the failure names itself.
    expect(notificacao.FILA_LEITURA_LI in modulo).toBe(true);
    expect(notificacao.FILA_LEITURA_LI).toBe('filaLeituraLojaIntegrada');
  });

  it('and the module-load assertion really fires on a half-rename', async () => {
    // The handler module renamed its export while the constant stayed: loading
    // `index.ts` must THROW (Firebase's codebase analysis then fails the deploy
    // loudly) — the pin above alone would not notice the assertion deleted.
    vi.resetModules();
    vi.doMock('./filaLeitura', () => ({ filaRenomeada: {} }));
    try {
      await expect(import('./index')).rejects.toThrow(
        "function-name drift: functions/src/filaLeitura.ts must export a handler named 'filaLeituraLojaIntegrada'",
      );
    } finally {
      vi.doUnmock('./filaLeitura');
      vi.resetModules();
    }
  });

  it('the WRITES queue export key is exactly FILA_ESCRITA_LI — the writes producer’s target', () => {
    expect(notificacaoEscrita.FILA_ESCRITA_LI in modulo).toBe(true);
    expect(notificacaoEscrita.FILA_ESCRITA_LI).toBe('filaEscritaLojaIntegrada');
  });

  it('and its own module-load assertion fires on a half-rename of the writes queue', async () => {
    vi.resetModules();
    vi.doMock('./filaEscrita', () => ({ filaEscritaRenomeada: {} }));
    try {
      await expect(import('./index')).rejects.toThrow(
        "function-name drift: functions/src/filaEscrita.ts must export a handler named 'filaEscritaLojaIntegrada'",
      );
    } finally {
      vi.doUnmock('./filaEscrita');
      vi.resetModules();
    }
  });

  it('the STOCK queue export key is exactly FILA_ESTOQUE_LI — every stock producer’s target', () => {
    expect(FILA_ESTOQUE_LI in modulo).toBe(true);
    expect(FILA_ESTOQUE_LI).toBe('filaEstoqueLojaIntegrada');
  });

  it('and its own module-load assertion fires on a half-rename of the stock queue', async () => {
    vi.resetModules();
    vi.doMock('./filaEstoque', () => ({ filaEstoqueRenomeada: {} }));
    try {
      await expect(import('./index')).rejects.toThrow(
        "function-name drift: functions/src/filaEstoque.ts must export a handler named 'filaEstoqueLojaIntegrada'",
      );
    } finally {
      vi.doUnmock('./filaEstoque');
      vi.resetModules();
    }
  });

  it('the PRICE queue export key is exactly FILA_PRECO_LI — every price producer’s target', () => {
    expect(FILA_PRECO_LI in modulo).toBe(true);
    expect(FILA_PRECO_LI).toBe('filaPrecoLojaIntegrada');
  });

  it('and its own module-load assertion fires on a half-rename of the price queue', async () => {
    vi.resetModules();
    vi.doMock('./filaPreco', () => ({ filaPrecoRenomeada: {} }));
    try {
      await expect(import('./index')).rejects.toThrow(
        "function-name drift: functions/src/filaPreco.ts must export a handler named 'filaPrecoLojaIntegrada'",
      );
    } finally {
      vi.doUnmock('./filaPreco');
      vi.resetModules();
    }
  });

  it('declares NO secret anywhere — the token lives per conta in Firestore, and the conta trigger never calls the platform', () => {
    // A declared secret missing from Secret Manager fails the whole deploy. Read off the
    // SERIALISED manifest, what the CLI receives: since firebase-functions 7.4.1 an omitted
    // `secrets` is the `RESET_VALUE` sentinel (JSON `null`), and the deploy CLEARS any
    // binding the function still had.
    for (const [nome, fn] of Object.entries(TODOS)) {
      const manifesto = JSON.parse(JSON.stringify(endpointOf(fn)));
      expect(manifesto.secretEnvironmentVariables ?? [], nome).toEqual([]);
    }
  });

  it('runs in the inlined region (the bare options import, #1108)', () => {
    for (const [nome, fn] of Object.entries(TODOS)) {
      expect(endpointOf(fn).region, nome).toEqual(['southamerica-east1']);
    }
  });

  it('caps instances at 10 — except the THREE write queues, each held to ONE', () => {
    const umaInstancia = new Set([
      'filaEscritaLojaIntegrada',
      'filaEstoqueLojaIntegrada',
      'filaPrecoLojaIntegrada',
    ]);
    for (const [nome, fn] of Object.entries(TODOS)) {
      const esperado = umaInstancia.has(nome) ? 1 : 10;
      expect(endpointOf(fn).maxInstances, nome).toBe(esperado);
    }
  });

  it('the schedules are DISTINCT', () => {
    const crons = Object.values(AGENDAMENTOS).map((fn) => gatilhoDe(fn).schedule);
    expect(new Set(crons).size).toBe(crons.length);
  });

  /**
   * Fractional CPU (`functions/DEPLOY.md`, "Fractional CPU"). Below one vCPU
   * Cloud Run serves ONE request per instance, and the deploy refuses any other
   * declared concurrency. The CLI would also fill in a missing `concurrency: 1`
   * by itself, which is why each of these declares it: the invariant below reads
   * the declared value, and an instance limit is a queue's CAPACITY only once
   * the concurrency is known to be one.
   */
  it('runs EXACTLY the three write queues and the order poller on fractional CPU (gcf_gen1)', () => {
    expect(exportadosCom('cpu')).toEqual([
      'filaEscritaLojaIntegrada',
      'filaEstoqueLojaIntegrada',
      'filaPrecoLojaIntegrada',
      'pollLojaIntegradaPedidos',
    ]);
    for (const nome of exportadosCom('cpu')) {
      expect(endpointOf(TODOS[nome as keyof typeof TODOS]).cpu, nome).toBe('gcf_gen1');
    }
  });

  it('every fractional-CPU function declares concurrency 1, and every such queue has an instance for each dispatch', () => {
    for (const nome of exportadosCom('cpu')) {
      const endpoint = endpointOf(TODOS[nome as keyof typeof TODOS]);
      expect(endpoint.concurrency, nome).toBe(1);
      const fila = endpoint.taskQueueTrigger as GatilhoDeFila | undefined;
      if (fila === undefined) continue;
      // A dispatch with no instance free may be answered 429, and Cloud Tasks
      // spends an attempt on it.
      expect(fila.rateLimits.maxConcurrentDispatches ?? Infinity, nome).toBeLessThanOrEqual(
        endpoint.maxInstances as number,
      );
    }
  });

  it('every function has 512 MiB — the whole bundle loads in each, and fractional CPU allows no more', () => {
    // Read off the REAL exports, with `options.ts` applied: 256 MiB left the stock
    // queue and the poller 8–9 % of room in production. And Cloud Run refuses more
    // than 512 MiB below half a vCPU, so a larger default would fail the deploy of
    // the four functions above; one that needs more declares it for itself.
    for (const [nome, fn] of Object.entries(TODOS)) {
      expect(endpointOf(fn).availableMemoryMb, nome).toBe(512);
    }
  });

  it('NEAR-MISS: the reads queue stays on a full vCPU — the nightly reconcile parses the store’s whole lists', () => {
    // Same queue shape as the write queues (one dispatch at a time), but its
    // slices are CPU-bound where theirs wait: see `filaLeitura.ts`.
    expect(endpointOf(filaLeituraLojaIntegrada).cpu).toBeUndefined();
    expect(endpointOf(filaLeituraLojaIntegrada).availableMemoryMb).toBe(512);
  });
});
