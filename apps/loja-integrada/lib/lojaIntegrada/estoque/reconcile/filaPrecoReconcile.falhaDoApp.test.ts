/**
 * `filaPrecoReconcile.ts` (master plan step 13, PR 13-f3), a batch's enqueue failing with an Admin
 * SDK APP failure (`FirebaseAppError`) the producer did not name transient: the SDK reports an
 * access token its credential failed to refresh — a metadata server that did not answer — as
 * `app/invalid-credential`, and an answer it could not read as `app/internal-error`. A retry may
 * clear either, so neither is a broken deploy: the round finishes, the enqueued rows are recorded,
 * the unsent ones stay in the list, and the unit is the slice's `falha` (class and code only, never
 * the SDK's message) before the queue's last attempt; on it, the conta's rest is `tentativas-
 * esgotadas`. The near-miss: Cloud Tasks' own refusal (`FirebaseFunctionsError`
 * `functions/not-found`) stays contained on every attempt. Against `testing/fakeDb.ts`, the REAL
 * producer over a recording queue, the REAL slot writer; invented ids only; the global `fetch`
 * throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import type { CandidatoPrecoLi, EnviadoPrecoLi } from '@delfrance/schemas';

import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import { LiTarefasTransitoriasError } from '../../preco/agendadorPreco';
import {
  CORPO_DA_RESPOSTA_DO_TASKS,
  falhaDoApp,
  falhaDoFunctions,
} from '../../testing/falhaDeEnfileiramento';
import { FakeDb, asDb } from '../../testing/fakeDb';
import { filaPrecoGravadora, semearNaFilaPrecoLi } from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { CONTADOR_FILA_PRECO_INICIADA_LI } from './armasReconcile';
import { type EstadoContaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';
import {
  CONTADOR_FILA_PRECO_LI,
  FilaPrecoReconcileLi,
  MOTIVO_FILA_PRECO_LI,
  type PassoFilaPrecoLi,
} from './filaPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.falhaDoApp.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const F = CONTADOR_FILA_PRECO_LI;
const H1 = '1111:0:2222:0';
const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };

const candidatos = (n: number): CandidatoPrecoLi[] =>
  Array.from({ length: n }, (_, k) => ({
    i: String(1001 + k),
    p: `p-${String(1001 + k)}`,
    d: n - k,
    h: H1,
  }));
const linha = (i: string, n = 1): EnviadoPrecoLi => ({ i, h: H1, n });

/**
 * One conta, 25 candidates (two rounds of 20), each with a memory row, the run start already
 * counted, the run started by its "Atualizar preços" request (only a request sends); the send of
 * p-1005 fails with `falha`. Returns the steps up to the first non-`unidade`.
 */
async function falhou(falha: Error, tentativa: number) {
  const fake = new FakeDb();
  semearNaFilaPrecoLi(fake, {
    contas: [
      {
        contaId: 'C1',
        contadores: { avaliados: 1_000 },
        candidatos: candidatos(25),
        enviadosPreco: candidatos(25).map((c) => linha(c.i)),
      },
    ],
  });
  const estados = await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'nenhum',
  });
  const fila = filaPrecoGravadora({ falhar: (t) => (t.produtoId === 'p-1005' ? falha : null) });
  const log = loggerGravador();
  const run: Record<string, number> = { [CONTADOR_FILA_PRECO_INICIADA_LI]: 1 };
  const fase = new FilaPrecoReconcileLi({
    db: asDb(fake),
    deps: {
      agoraMs: () => AGORA_RECONCILE_MS,
      tentativa,
      logger: log.logger,
      agendadorPreco: () => fila.agendador,
    },
    execucaoId: RUN_A,
    runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
    contas: ['C1'],
    valvula: lerValvula(FLUXO_LI.preco, ON),
    pedido: { contaId: 'C1', permitirBaixar: false },
    estadoDe: () => Promise.resolve(estados.get('C1') ?? null),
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
  for (let n = 0; n < 10; n += 1) {
    const passo = await fase.unidade({ idx: 0, contaId: 'C1' });
    passos.push(passo);
    if (passo.tipo !== 'unidade') break;
  }
  const estado = estados.get('C1') as EstadoContaPrecoLi;
  const memoria = estado.memoriaPreco();
  if (memoria === 'ilegivel') throw new Error('memória ilegível');
  return {
    passos,
    fila,
    log,
    estado,
    memoria: [...memoria.values()],
    naoInfo: log.linhas.filter((l) => l.nivel !== 'info'),
  };
}

describe('an Admin SDK app failure on an enqueue is retried, never read as a broken deploy', () => {
  it.each([
    ['app/invalid-credential (a token refresh that failed)', 'invalid-credential'],
    ['app/internal-error (an answer the SDK could not read)', 'internal-error'],
  ])(
    '%s before the last attempt ⇒ the round and the batch finish, the unsent row stays, the slice’s `falha` with class and code only',
    async (_n, codigo) => {
      const r = await falhou(falhaDoApp(codigo), 0);
      expect(r.passos.map((p) => p.tipo)).toEqual(['unidade', 'falha']);
      const passo = r.passos[1];
      if (passo?.tipo !== 'falha') throw new Error('sem falha');
      expect(passo.erro).toBeInstanceOf(LiTarefasTransitoriasError);
      expect(passo.erro).toMatchObject({
        classe: 'FirebaseAppError',
        codigo: `app/${codigo}`,
        httpStatus: null,
      });
      expect(String((passo.erro as Error).message)).not.toContain(CORPO_DA_RESPOSTA_DO_TASKS);
      // Both rounds went out but that row: nothing dropped, the row left to the retry.
      expect(r.fila.enviadas).toHaveLength(24);
      expect(r.estado.candidatosPreco().map((c) => c.i)).toEqual(['1005']);
      expect(r.estado.contador(F.enfileirados)).toBe(24);
      expect(r.estado.contador(F.naoEnfileirados)).toBe(0);
      // The sent rows count one more run; the unsent row keeps its own.
      expect(r.memoria).toEqual(candidatos(25).map((c) => linha(c.i, c.i === '1005' ? 1 : 2)));
      expect(r.naoInfo).toEqual([]);
    },
  );

  it('the same failure on the LAST attempt ⇒ `tentativas-esgotadas`, the unsent row dropped, never `fila-preco-recusada`', async () => {
    const r = await falhou(falhaDoApp('invalid-credential'), TASK_MAX_ATTEMPTS - 1);
    expect(r.passos.map((p) => p.tipo)).toEqual(['unidade', 'conta-encerrada']);
    expect(r.fila.enviadas).toHaveLength(24);
    expect(r.estado.contador(F.naoEnfileirados)).toBe(1);
    expect(r.estado.contador('tentativasEsgotadas')).toBe(1);
    expect(r.estado.candidatosPreco()).toEqual([]);
    expect(r.memoria.map((l) => l.i)).not.toContain('1005');
    expect(r.naoInfo.map((l) => [l.nivel, l.meta.motivo])).toEqual([
      ['error', MOTIVO_FILA_PRECO_LI.tentativasEsgotadas],
    ]);
  });

  it('⚠️ NEAR-MISS: Cloud Tasks’ own refusal (functions/not-found) stays the conta’s on the FIRST attempt: `fila-preco-recusada`, the next round dropped', async () => {
    const r = await falhou(falhaDoFunctions('not-found', 404), 0);
    expect(r.passos.map((p) => p.tipo)).toEqual(['unidade', 'conta-encerrada']);
    expect(r.fila.enviadas).toHaveLength(19);
    expect(r.estado.contador(F.naoEnfileirados)).toBe(6);
    expect(r.naoInfo.map((l) => [l.nivel, l.meta.motivo, l.meta.classe])).toEqual([
      ['error', MOTIVO_FILA_PRECO_LI.filaPrecoRecusada, 'FirebaseFunctionsError'],
    ]);
  });
});
