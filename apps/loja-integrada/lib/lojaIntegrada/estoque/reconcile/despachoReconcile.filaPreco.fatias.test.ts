/**
 * `despachoReconcile.ts`, how the slice binds and drives the price QUEUE phase (master plan step
 * 13, PR 13-f3) where `despachoReconcile.filaPreco.test.ts` leaves it open: the roots' hand-off
 * with its `memoria` clause (a conta whose memory holds a row, though it holds no list), the RUN's
 * window naming every send, the progress a failing slice stores before it rethrows, and the time
 * budget ending a slice at a batch. Through the real dispatch against `testing/fakeDb.ts`, a
 * price-only run seeded at `fila-preco` (`testing/filaPrecoReconcileLi.ts`). Only a request sends
 * (`filaPrecoReconcile.ts`, "Only a request sends"): every run that enqueues here stores an
 * "Atualizar preços" request for `conta-1` (`PEDIDO_CONTA_1`). Invented ids and keys only; the
 * global `fetch` throws.
 */
import type { DocumentReference } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { type EnviadoPrecoLi, TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import { janelaPrecoLi } from '../../preco/agendadorPreco';
import { falhaDoFunctions } from '../../testing/falhaDeEnfileiramento';
import { type EscritaFake, FakeDb, asDb, increment } from '../../testing/fakeDb';
import {
  filaPrecoGravadora,
  raizPrecoLi,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import { bytesDaEscritaPrecoLi } from './estadoPrecoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.filaPreco.fatias.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };
const H = '1111:0:2222:0';
const MAXIMO = 12_000;

/** The run document's stored "Atualizar preços" request for `conta-1`, made by this run. */
const PEDIDO_CONTA_1 = {
  precoSolicitado: { execucaoId: RUN_A, contaId: 'conta-1', permitirBaixar: false },
} as const;

const ehDePreco = (caminho: string): boolean => caminho.startsWith('sincPrecoLojaIntegrada/');

function bytesDe(e: EscritaFake): number {
  return bytesDaEscritaPrecoLi({
    tipo: 'gravar',
    ref: { path: e.caminho } as unknown as DocumentReference,
    dados: e.dados ?? {},
    versao: null,
  });
}

function porLote(escritas: readonly EscritaFake[]): EscritaFake[][] {
  const lotes = new Map<number, EscritaFake[]>();
  for (const e of escritas) {
    if (e.lote === undefined) continue;
    lotes.set(e.lote, [...(lotes.get(e.lote) ?? []), e]);
  }
  return [...lotes.entries()].sort(([a], [b]) => a - b).map(([, ws]) => ws);
}

const bytesDePreco = (lote: readonly EscritaFake[]): number =>
  lote.filter((e) => ehDePreco(e.caminho)).reduce((soma, e) => soma + bytesDe(e), 0);

interface Fatia {
  readonly resultado: ResultadoReconcileLi;
  readonly escritas: readonly EscritaFake[];
}

/** The deps of one slice, the clock frozen unless `extra` says otherwise. */
function depsDe(
  ambiente: AmbienteLi,
  preco: ReturnType<typeof filaPrecoGravadora>,
  log: ReturnType<typeof loggerGravador>,
  extra: Partial<DepsReconcileEstoqueLi> = {},
): DepsReconcileEstoqueLi {
  return {
    ambiente,
    agoraMs: () => AGORA_RECONCILE_MS,
    inicioMs: AGORA_RECONCILE_MS,
    tentativa: 0,
    idTarefa: null,
    esperar: () => Promise.resolve(),
    increment,
    agendador: () => agendadorGravador().agendador,
    agendadorEstoque: () => filaEstoqueGravadora().agendador,
    agendadorPreco: () => preco.agendador,
    logger: log.logger,
    escrever: () => undefined,
    ...extra,
  };
}

/** The seeded chain from `seq` 5, until a slice does not hand off. */
async function cadeia(
  fake: FakeDb,
  ambiente: AmbienteLi,
  extra: Partial<DepsReconcileEstoqueLi> = {},
  log = loggerGravador(),
) {
  const preco = filaPrecoGravadora();
  const fatias: Fatia[] = [];
  let seq = 5;
  for (let n = 0; n < 40; n += 1) {
    const inicio = fake.escritas.length;
    const resultado = await despacharReconcileEstoqueLi(
      asDb(fake),
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
      depsDe(ambiente, preco, log, extra),
    );
    fatias.push({ resultado, escritas: fake.escritas.slice(inicio) });
    if (resultado.kind !== 'continua') return { fatias, preco };
    seq = resultado.seq;
  }
  throw new Error('a cadeia não terminou');
}

/**
 * Two contas at `fila-preco`, NO candidates: `conta-1` with no memory; `conta-2` whose store read
 * did NOT finish (this run's cursor at bucket 1) and whose memory holds rows in bucket 0 (dropped
 * by the start) and many past the cursor (kept) — so its queue start writes a large rewritten
 * memory while neither conta holds a list.
 */
function semMemoriaEComMemoria(): FakeDb {
  const fake = new FakeDb();
  const mantidas: EnviadoPrecoLi[] = Array.from({ length: 120 }, (_, k) => ({
    i: String(32 * (40 + k) + 1 + (k % 31)),
    h: H,
    n: 1,
  }));
  const largadas: EnviadoPrecoLi[] = Array.from({ length: 20 }, (_, k) => ({
    i: String(32 * (200 + k)),
    h: H,
    n: 1,
  }));
  semearNaFilaPrecoLi(fake, {
    contas: [
      { contaId: 'conta-1', contadores: { avaliados: 1_000 } },
      {
        contaId: 'conta-2',
        contadores: { avaliados: 1_000, leituraCompleta: 0 },
        cursor: {
          execucaoId: RUN_A,
          balde: 1,
          apos: null,
          lote: 1,
          iniciadoEmMs: INICIO_RUN_RECONCILE_MS,
        },
        enviadosPreco: [...mantidas, ...largadas],
      },
    ],
  });
  return fake;
}

const escreveMemoria = (f: Fatia, conta: string): boolean =>
  f.escritas.some((e) => e.caminho === raizPrecoLi(conta) && e.dados?.enviadosPreco !== undefined);

describe('a queue unit weighs a conta whose MEMORY holds a row, though it holds no list', () => {
  it(
    'its start hands the slice off behind another pending root; at a share both roots pass together, no arm is abandoned',
    { timeout: 30_000 },
    async () => {
      // 1. The share = the per-document bound: the second start hands off before it runs.
      const medida = semMemoriaEComMemoria();
      const r = await cadeia(medida, DRY, {
        orcamentoBytesPrecoLote: MAXIMO,
        orcamentoBytesDocumentoPreco: MAXIMO,
      });
      const [primeira, segunda] = r.fatias;
      if (primeira === undefined || segunda === undefined) throw new Error('fatias');
      expect(escreveMemoria(primeira, 'conta-2')).toBe(false);
      expect(escreveMemoria(segunda, 'conta-2')).toBe(true);
      const p1 = primeira.escritas
        .filter((e) => e.caminho === raizPrecoLi('conta-1'))
        .reduce((s, e) => s + bytesDe(e), 0);
      const r2 = segunda.escritas
        .filter((e) => e.caminho === raizPrecoLi('conta-2'))
        .reduce((s, e) => s + bytesDe(e), 0);
      expect(p1).toBeGreaterThan(0);
      expect(r2).toBeGreaterThan(p1);

      // 2. A share that holds each root alone and not both together.
      const orcamento = p1 + r2 - 1;
      const w = semMemoriaEComMemoria();
      const log = loggerGravador();
      const { fatias } = await cadeia(
        w,
        DRY,
        { orcamentoBytesPrecoLote: orcamento, orcamentoBytesDocumentoPreco: MAXIMO },
        log,
      );
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      for (const f of fatias) {
        for (const lote of porLote(f.escritas)) {
          expect(bytesDePreco(lote)).toBeLessThanOrEqual(orcamento);
        }
      }
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      for (const conta of ['conta-1', 'conta-2']) {
        const fim = w.ler(raizPrecoLi(conta))?.ultimoReconcilePreco as {
          contadores: Record<string, number>;
        };
        expect(fim.contadores.armaFalhou).toBeUndefined();
        expect(fim.contadores.filaIniciada).toBe(1);
      }
      expect((w.ler(raizPrecoLi('conta-2'))?.enviadosPreco as unknown[]).length).toBe(120);
    },
  );
});

describe("the RUN's window names every send (the slice binds the run's start)", () => {
  it(
    "a slice 10 minutes into the run names its sends by the run's start window, never the clock's",
    { timeout: 30_000 },
    async () => {
      const fake = new FakeDb();
      semearNaFilaPrecoLi(fake, {
        run: PEDIDO_CONTA_1,
        contas: [
          {
            contaId: 'conta-1',
            contadores: { avaliados: 1_000 },
            candidatos: [
              { i: '1001', p: 'p-1001', d: 2, h: H },
              { i: '1002', p: 'p-1002', d: 1, h: H },
            ],
          },
        ],
      });
      const { fatias, preco } = await cadeia(fake, ON);
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      expect(janelaPrecoLi(INICIO_RUN_RECONCILE_MS)).not.toBe(janelaPrecoLi(AGORA_RECONCILE_MS));
      expect(preco.enviadas.map((e) => [e.tarefa.janela, e.tarefa.origem])).toEqual([
        [janelaPrecoLi(INICIO_RUN_RECONCILE_MS), 'atualizacao'],
        [janelaPrecoLi(INICIO_RUN_RECONCILE_MS), 'atualizacao'],
      ]);
    },
  );
});

describe('a transient failure inside the queue phase', () => {
  it(
    'the slice stores what it completed BEFORE rethrowing: the sent rows leave the stored list and count in the stored memory; the retry at the same seq sends only the failed row',
    { timeout: 30_000 },
    async () => {
      const fake = new FakeDb();
      semearNaFilaPrecoLi(fake, {
        run: PEDIDO_CONTA_1,
        contas: [
          {
            contaId: 'conta-1',
            contadores: { avaliados: 1_000 },
            candidatos: ['1001', '1002', '1003'].map((i, k) => ({
              i,
              p: `p-${i}`,
              d: 3 - k,
              h: H,
            })),
          },
        ],
      });
      let falhando = true;
      const preco = filaPrecoGravadora({
        falhar: (t) =>
          falhando && t.produtoId === 'p-1002' ? falhaDoFunctions('unknown-error') : null,
      });
      const fatia = (seq: number) =>
        despacharReconcileEstoqueLi(
          asDb(fake),
          { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
          depsDe(ON, preco, loggerGravador()),
        );
      // The run start's hand-off.
      const passagem = await fatia(5);
      if (passagem.kind !== 'continua') throw new Error('sem passagem');
      // The batch: p-1001 and p-1003 go out, p-1002 fails transiently ⇒ the slice rethrows.
      await expect(fatia(passagem.seq)).rejects.toBeDefined();
      expect(preco.enviadas.map((e) => e.tarefa.produtoId).sort()).toEqual(['p-1001', 'p-1003']);
      const raiz = fake.ler(raizPrecoLi('conta-1'));
      const execucao = raiz?.execucaoPreco as { candidatos: { i: string }[] };
      expect(execucao.candidatos.map((c) => c.i)).toEqual(['1002']);
      expect(raiz?.enviadosPreco).toEqual([
        { i: '1001', h: H, n: 1 },
        { i: '1003', h: H, n: 1 },
      ]);
      // The run document stays at that slice's seq, still in the queue phase.
      expect(fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
        seq: passagem.seq,
        fasePreco: 'fila-preco',
      });

      // The queue's retry of that slice, the failure gone: only the failed row is enqueued.
      falhando = false;
      const tentativasAntes = preco.tentativas.length;
      const retentativa = await fatia(passagem.seq);
      expect(retentativa.kind).not.toBe('parado');
      expect(preco.tentativas.length - tentativasAntes).toBe(1);
      expect(preco.enviadas.map((e) => e.tarefa.produtoId).sort()).toEqual([
        'p-1001',
        'p-1002',
        'p-1003',
      ]);
    },
  );
});

describe('the time budget ends a slice at a batch', () => {
  it(
    'a clock 41 s into the slice after batch 1: the slice hands off at fila-preco on the same conta, the next slice sends batch 2',
    { timeout: 30_000 },
    async () => {
      const fake = new FakeDb();
      semearNaFilaPrecoLi(fake, {
        // The run start already stored (its own hand-off is pinned elsewhere).
        run: {
          ...PEDIDO_CONTA_1,
          contadores: { precoNoRun: 1, estoqueForaDoRun: 1, filaPrecoIniciada: 1 },
        },
        contas: [
          {
            contaId: 'conta-1',
            contadores: { avaliados: 2_000 },
            candidatos: Array.from({ length: 150 }, (_, k) => ({
              i: String(1001 + k),
              p: `p-${String(1001 + k)}`,
              d: 150 - k,
              h: H,
            })),
          },
        ],
      });
      const relogio = { agora: AGORA_RECONCILE_MS, avancou: false };
      // The first enqueue costs 41 s of the slice: batch 2 (a 30 s worst case) no longer fits 70 s.
      const preco = filaPrecoGravadora({
        falhar: () => {
          if (!relogio.avancou) {
            relogio.agora += 41_000;
            relogio.avancou = true;
          }
          return null;
        },
      });
      const log = loggerGravador();
      const fatia = (seq: number) =>
        despacharReconcileEstoqueLi(
          asDb(fake),
          { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
          depsDe(ON, preco, log, { agoraMs: () => relogio.agora, inicioMs: relogio.agora }),
        );
      const primeira = await fatia(5);
      expect(primeira).toMatchObject({ kind: 'continua', fase: 'fila', fasePreco: 'fila-preco' });
      expect(preco.enviadas).toHaveLength(100);
      expect(fake.ler(CAMINHO_RUN_RECONCILE_LI)).toMatchObject({
        idxConta: 0,
        fasePreco: 'fila-preco',
      });
      const raiz = fake.ler(raizPrecoLi('conta-1'))?.execucaoPreco as {
        candidatos: { i: string }[];
      };
      expect(raiz.candidatos).toHaveLength(50);
      if (primeira.kind !== 'continua') throw new Error('sem continuação');

      // The next slice starts its own budget: batch 2, then the end.
      let r = await fatia(primeira.seq);
      expect(preco.enviadas).toHaveLength(150);
      for (let n = 0; n < 5 && r.kind === 'continua'; n += 1) r = await fatia(r.seq);
      expect(r).toEqual({ kind: 'encerrado' });
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
    },
  );
});
