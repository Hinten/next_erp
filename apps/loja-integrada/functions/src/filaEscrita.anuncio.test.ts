import { FieldValue } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  TIPO_TAREFA_ANUNCIO_LI,
  idTarefaAnuncioLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../lib/lojaIntegrada/core/contaCache';
import { type DocData, FakeDb, asDb } from '../../lib/lojaIntegrada/testing/fakeDb';
import { AGORA_MS, espiarStdout, seedConta } from '../../lib/lojaIntegrada/testing/fixtures';

/**
 * The WRITES queue's `anuncio` branch (master plan step 11): one listing step, dispatched through
 * the REAL dispatch against the fake Firestore (spied through, so a test reads what the root
 * bound), the ONE log line of raw ids, and the listing producer the root binds — the writes queue,
 * on the admin app. `filaEscrita.test.ts` covers the other branches; the declared options live in
 * `index.test.ts`. No network is reachable, the read switch and the listing valve stay off, and
 * the queue is a recording fake.
 *
 * `FUNCTIONS_REGION` and `TASKS_INVOKER_SA` are stubbed before the import, as the build would
 * inline them, and restored after.
 */
const originalFunctionsRegion = process.env.FUNCTIONS_REGION;
process.env.FUNCTIONS_REGION = 'southamerica-east1';
const originalTasksInvokerSa = process.env.TASKS_INVOKER_SA;
process.env.TASKS_INVOKER_SA = '1-compute@developer.gserviceaccount.com';

const APP = vi.hoisted(() => ({ __app: 'admin' }));
const h = vi.hoisted(() => ({
  db: null as unknown,
  enqueue: vi.fn((..._args: unknown[]): Promise<void> => Promise.resolve()),
  taskQueue: vi.fn(),
  getFunctions: vi.fn(),
}));
vi.mock('./lib/admin', () => ({ getDb: () => h.db, getAdminApp: () => APP }));
vi.mock('firebase-admin/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/functions')>()),
  getFunctions: (...args: unknown[]) => {
    h.getFunctions(...args);
    return { taskQueue: h.taskQueue };
  },
}));
vi.mock('../../lib/lojaIntegrada/anuncio/despachoAnuncio', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('../../lib/lojaIntegrada/anuncio/despachoAnuncio')>();
  return { ...real, despacharAnuncioLi: vi.fn(real.despacharAnuncioLi) };
});

const { filaEscritaLojaIntegrada } = await import('./filaEscrita');
const anuncio = await import('../../lib/lojaIntegrada/anuncio/despachoAnuncio');

afterAll(() => {
  if (originalFunctionsRegion === undefined) delete process.env.FUNCTIONS_REGION;
  else process.env.FUNCTIONS_REGION = originalFunctionsRegion;
  if (originalTasksInvokerSa === undefined) delete process.env.TASKS_INVOKER_SA;
  else process.env.TASKS_INVOKER_SA = originalTasksInvokerSa;
});

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const EXEC = 'exec-1';
const DOC = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
const LINHA = '[loja-integrada] tarefa da fila de escritas';
const CAMINHO_DA_FILA = 'locations/southamerica-east1/functions/filaEscritaLojaIntegrada';

const tarefa = (seq: number) => ({
  tipo: TIPO_TAREFA_ANUNCIO_LI,
  contaId: CONTA,
  produtoId: RAIZ,
  execucao: EXEC,
  seq,
});

function docAnuncio(over: DocData = {}): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'pausar',
    estado: 'executando',
    execucao: EXEC,
    seq: 0,
    pausas: 0,
    despacho: null,
    passo: null,
    atualizadoEm: AGORA_MS - 60_000,
    ...over,
  };
}

interface RequisicaoDeTarefa {
  readonly data: unknown;
  readonly retryCount?: number;
  readonly id?: string;
}

function rodar(req: RequisicaoDeTarefa): Promise<void> {
  return (filaEscritaLojaIntegrada as unknown as { run(r: RequisicaoDeTarefa): Promise<void> }).run(
    req,
  );
}

/** The single `logger.info` payload the dispatch emitted. */
function linhaUnica(): Record<string, unknown> {
  expect(info).toHaveBeenCalledTimes(1);
  const [mensagem, campos] = info.mock.calls[0] as [string, Record<string, unknown>];
  expect(mensagem).toBe(LINHA);
  return campos;
}

let info: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let fake: FakeDb;
let stdout: ReturnType<typeof espiarStdout>;
const chamadasDeRede: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  h.enqueue.mockImplementation(() => Promise.resolve());
  h.taskQueue.mockReturnValue({ enqueue: h.enqueue });
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  error = vi.spyOn(logger, 'error').mockImplementation(() => {});
  stdout = espiarStdout();
  fake = new FakeDb();
  h.db = asDb(fake);
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubEnv('LOJA_INTEGRADA_CHAMADAS', undefined);
  vi.stubEnv('LOJA_INTEGRADA_MODO_ANUNCIO', undefined);
  vi.stubEnv('LOJA_INTEGRADA_CANARIO_ANUNCIO', undefined);
  vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', undefined);
  vi.stubEnv('LOJA_INTEGRADA_TASKS_REGION', undefined);
  vi.stubGlobal('fetch', (input: unknown) => {
    chamadasDeRede.push(String(input));
    return Promise.reject(new Error('teste: nenhuma chamada de rede é permitida'));
  });
});

afterEach(() => {
  info.mockRestore();
  warn.mockRestore();
  error.mockRestore();
  stdout.restaurar();
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(chamadasDeRede).toEqual([]);
  chamadasDeRede.length = 0;
});

describe('an `anuncio` task', () => {
  it('runs the REAL dispatch: the valve unset ends the job `erro valvula`, one line of raw ids', async () => {
    seedConta(fake, CONTA);
    fake.seed(DOC, docAnuncio());

    await rodar({ data: tarefa(0), retryCount: 0, id: idTarefaAnuncioLi(EXEC, 0) });

    expect(fake.ler(DOC)).toMatchObject({
      estado: ESTADO_ANUNCIO_LI.erro,
      codigo: CODIGO_ANUNCIO_LI.valvula,
    });
    expect(linhaUnica()).toEqual({
      fila: 'filaEscritaLojaIntegrada',
      tipo: 'anuncio',
      outcome: 'fim',
      kind: ESTADO_ANUNCIO_LI.erro,
      detail: null,
      contaId: CONTA,
      produtoId: RAIZ,
      execucao: EXEC,
      seq: 0,
      tentativa: 0,
    });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('a payload the schema refuses is dropped with zero reads; the line carries the raw ids, never the payload', async () => {
    fake.seed(DOC, docAnuncio());

    await rodar({
      data: { ...tarefa(0), seq: '1', extra: 'valor-que-nao-sai' },
      retryCount: 0,
      id: 't',
    });

    expect(fake.leituras).toEqual([]);
    const linha = linhaUnica();
    expect(linha).toEqual({
      fila: 'filaEscritaLojaIntegrada',
      tipo: 'anuncio',
      outcome: 'payload-invalido',
      kind: null,
      detail: null,
      contaId: CONTA,
      produtoId: RAIZ,
      execucao: EXEC,
      // A seq that is not an integer is logged as `null`, never as what arrived.
      seq: null,
      tentativa: 0,
    });
    expect(JSON.stringify(linha)).not.toContain('valor-que-nao-sai');
  });

  it('binds the run: the LIVE environment, the attempt and task id, a tier-0 increment, the functions logger, a fresh id per dispatch', async () => {
    fake.seed(DOC, docAnuncio());
    const id = idTarefaAnuncioLi(EXEC, 0);

    await rodar({ data: tarefa(0), retryCount: 2, id });

    const chamada = vi.mocked(anuncio.despacharAnuncioLi).mock.calls[0];
    expect(chamada?.[0]).toBe(h.db);
    expect(chamada?.[1]).toEqual(tarefa(0));
    const deps = chamada?.[2];
    expect(deps?.ambiente).toBe(process.env);
    expect(deps?.tentativa).toBe(2);
    expect(deps?.registro).toEqual({ tentativa: 2, idTarefa: id });
    expect(deps?.logger).toBe(logger);
    expect(deps?.fetch).toBeUndefined();
    // The production step table: nothing is injected.
    expect(deps?.passos).toBeUndefined();
    const a = deps?.novoId();
    const b = deps?.novoId();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).not.toBe(a);
    const incremento = deps?.increment(3);
    expect(incremento).toBeInstanceOf(FieldValue);
    expect((incremento as FieldValue).isEqual(FieldValue.increment(3))).toBe(true);
  });

  it('stamps the dispatch start FIRST and hands it to the run (the write deadline)', async () => {
    fake.seed(DOC, docAnuncio());
    let relogio = 5_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      relogio += 7;
      return relogio;
    });

    await rodar({ data: tarefa(0), retryCount: 0, id: 't' });

    const deps = vi.mocked(anuncio.despacharAnuncioLi).mock.calls[0]?.[2];
    expect(deps?.inicioDaTarefaMs).toBe(5_000_007);
    expect(deps?.agoraMs()).toBeGreaterThan(deps?.inicioDaTarefaMs ?? Infinity);
  });
});

describe('the listing producer the root binds', () => {
  it('re-queues a step another dispatch stored onto the WRITES queue, on the admin app, named, at 60 s', async () => {
    // The stored seq is one ahead: the courtesy, the one enqueue a dispatch makes before its valve.
    fake.seed(DOC, docAnuncio({ seq: 1 }));

    await rodar({ data: tarefa(0), retryCount: 0, id: 't' });

    expect(h.getFunctions).toHaveBeenCalledExactlyOnceWith(APP);
    expect(h.taskQueue).toHaveBeenCalledExactlyOnceWith(CAMINHO_DA_FILA);
    expect(h.enqueue.mock.calls).toEqual([
      [tarefa(1), { id: idTarefaAnuncioLi(EXEC, 1), scheduleDelaySeconds: 60 }],
    ]);
    expect(linhaUnica()).toMatchObject({ outcome: 'cortesia', kind: null, seq: 0 });
  });

  it('NEAR-MISS: with the tasks valve closed nothing is resolved, and the attempt rethrows', async () => {
    vi.stubEnv('LOJA_INTEGRADA_TASKS_DISABLED', '1');
    fake.seed(DOC, docAnuncio({ seq: 1 }));

    await expect(rodar({ data: tarefa(0), retryCount: 0, id: 't' })).rejects.toThrow();

    expect(h.getFunctions).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(fake.ler(DOC)).toMatchObject({ seq: 1, estado: ESTADO_ANUNCIO_LI.executando });
  });
});
