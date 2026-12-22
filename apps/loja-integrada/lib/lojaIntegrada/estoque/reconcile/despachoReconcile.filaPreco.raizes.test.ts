/**
 * `despachoReconcile.ts`, the commit's price share over the ROOTS through the price QUEUE phase
 * (master plan step 13, PR 13-f3; `estadoPrecoReconcile.ts`, "The commit's bytes"): a queue unit
 * may rewrite the conta's memory in its root, so each one is weighed before it runs, and the end
 * weighs a rewritten memory as a list. Through the real dispatch against `testing/fakeDb.ts`, a
 * price-only run seeded at `fila-preco` (`testing/filaPrecoReconcileLi.ts`):
 *
 *  - six priced contas whose roots, in ONE commit, would pass a lowered share: every commit's
 *    price documents within it, every conta drained, and every root as the run leaves it at the
 *    default share;
 *  - a share that holds one root, and one that holds none: the run still ends (no livelock);
 *  - the end after the queue phase: a conta's end weighed beside another root whose memory the
 *    queue start rewrote — exactly the share fits, one byte under hands off before that end;
 *  - two queue starts whose in-transit flags mark every bucket: the second start hands off, so
 *    no conta loses its arm to the commit's bound.
 *
 * Only a request sends (`filaPrecoReconcile.ts`, "Only a request sends"): the runs `semear` builds
 * carry an "Atualizar preços" request for `conta-1`, which alone enqueues; every other conta's
 * queue start still rewrites its root (its rows counted `naoSolicitada`, its memory rewritten), so
 * each is still weighed. The clock is frozen, so every hand-off here is the byte check's. The global `fetch` throws.
 * Invented ids and keys only.
 */
import type { DocumentReference } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { type CandidatoPrecoLi, TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import { type EscritaFake, FakeDb, asDb, increment } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  raizPrecoLi,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
  RUN_B,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import {
  type DepsReconcileEstoqueLi,
  type ResultadoReconcileLi,
  despacharReconcileEstoqueLi,
} from './despachoReconcile';
import { bytesDoDocumentoLi } from './bytesFirestoreLi';
import {
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  bytesDaEscritaPrecoLi,
} from './estadoPrecoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.filaPreco.raizes.test: o fetch global não pode ser chamado');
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

const ehRaizDePreco = (caminho: string): boolean => /^sincPrecoLojaIntegrada\/[^/]+$/.test(caminho);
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

function ultimoLote(escritas: readonly EscritaFake[]): EscritaFake[] {
  const doRun = escritas.filter((e) => e.caminho === CAMINHO_RUN_RECONCILE_LI).at(-1);
  if (doRun?.lote === undefined) throw new Error('a fatia não gravou o run');
  return escritas.filter((e) => e.lote === doRun.lote);
}

const fases = (resultados: readonly ResultadoReconcileLi[]): string[] =>
  resultados.map((r) =>
    r.kind === 'continua'
      ? `${r.fase}${r.fasePreco === undefined ? '' : `/${r.fasePreco}`}`
      : r.kind,
  );

/** Conta `n`'s candidate `k`: four-digit ids, distinct across contas, a long produto id. */
function candidatoDe(n: number, k: number, tamanho = 380): CandidatoPrecoLi {
  const i = String(32 * (100 * (n + 1) + k) + (k % 32));
  return {
    i,
    p: `conta-${String(n + 1)}-${String(k).padStart(3, '0')}-${'x'.repeat(tamanho)}`,
    d: 20 - k,
    h: H,
  };
}

/**
 * `n` contas at `fila-preco`, each with `filhos` candidates (produto ids of `tamanho` characters),
 * a memory row for the first `memoria` of them (another key: each send changes it), and
 * `mantidos` kept rows the memory holds too (so every rewritten memory carries them); the run
 * started by `conta-1`'s "Atualizar preços" request (the only conta it sends for).
 */
function semear(
  n: number,
  filhos: number,
  o: { readonly memoria?: number; readonly mantidos?: number; readonly tamanho?: number } = {},
): { fake: FakeDb; contas: string[] } {
  const fake = new FakeDb();
  const contas: ContaNaFilaPrecoSemeada[] = Array.from({ length: n }, (_, c) => {
    const candidatos = Array.from({ length: filhos }, (__, k) => candidatoDe(c, k, o.tamanho));
    const mantidos = Array.from({ length: o.mantidos ?? 0 }, (__, k) => ({
      i: String(32 * (100 * (c + 1) + 50 + k) + (k % 32)),
      h: H,
      n: 1,
    }));
    return {
      contaId: `conta-${String(c + 1)}`,
      contadores: { avaliados: 100_000 },
      candidatos,
      mantidos,
      enviadosPreco: [
        ...mantidos,
        ...candidatos.slice(0, o.memoria ?? 0).map((x) => ({ i: x.i, h: '44:0:55:0', n: 1 })),
      ],
    };
  });
  semearNaFilaPrecoLi(fake, {
    contas,
    run: { precoSolicitado: { execucaoId: RUN_A, contaId: 'conta-1', permitirBaixar: false } },
  });
  return { fake, contas: contas.map((c) => c.contaId) };
}

interface Fatia {
  readonly resultado: ResultadoReconcileLi;
  readonly escritas: readonly EscritaFake[];
}

/** The seeded chain from `seq` 5, the clock frozen, until a slice does not hand off. */
async function cadeia(
  fake: FakeDb,
  ambiente: AmbienteLi,
  extra: Partial<DepsReconcileEstoqueLi> = {},
  log = loggerGravador(),
): Promise<{ fatias: Fatia[]; enviadas: number }> {
  const preco = filaPrecoGravadora();
  const fatias: Fatia[] = [];
  let seq = 5;
  for (let n = 0; n < 60; n += 1) {
    const inicio = fake.escritas.length;
    const resultado = await despacharReconcileEstoqueLi(
      asDb(fake),
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
      {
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
      },
    );
    fatias.push({ resultado, escritas: fake.escritas.slice(inicio) });
    if (resultado.kind !== 'continua') return { fatias, enviadas: preco.enviadas.length };
    seq = resultado.seq;
  }
  throw new Error('a cadeia não terminou');
}

const contadoresDe = (fake: FakeDb, conta: string): Record<string, number> =>
  ((fake.ler(raizPrecoLi(conta))?.ultimoReconcilePreco as { contadores?: Record<string, number> })
    ?.contadores ?? {}) as Record<string, number>;

const ORCAMENTO = 24_000;
const MAXIMO = 12_000;
const FILHOS = 20;

describe('six priced contas whose roots, in ONE commit, would pass the share', () => {
  it(
    'every commit’s price documents within the share; every conta drained and ended (the requested one sent, the others naoSolicitada); every root as the run leaves it at the default share',
    { timeout: 30_000 },
    async () => {
      const w = semear(6, 10, { memoria: 5, mantidos: 50, tamanho: 100 });
      // The world under test: each root as stored (its lists and memory) under the bound, all of
      // them together past the share.
      const raizes = w.contas.map((c) =>
        bytesDoDocumentoLi(raizPrecoLi(c), w.fake.ler(raizPrecoLi(c)) ?? {}),
      );
      expect(Math.max(...raizes)).toBeLessThan(MAXIMO);
      expect(raizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(ORCAMENTO);
      const log = loggerGravador();
      const { fatias, enviadas } = await cadeia(
        w.fake,
        ON,
        { orcamentoBytesPrecoLote: ORCAMENTO, orcamentoBytesDocumentoPreco: MAXIMO },
        log,
      );
      for (const f of fatias) {
        for (const lote of porLote(f.escritas))
          expect(bytesDePreco(lote)).toBeLessThanOrEqual(ORCAMENTO);
      }
      // The run start's hand-off, then at least one of the byte check's inside the queue phase.
      expect(
        fatias.filter((f) => fases([f.resultado])[0] === 'fila/fila-preco').length,
      ).toBeGreaterThanOrEqual(2);
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      expect(enviadas).toBe(10);
      for (const conta of w.contas) {
        expect(contadoresDe(w.fake, conta)).toMatchObject(
          conta === 'conta-1'
            ? { filaIniciada: 1, enfileirados: 10 }
            : { filaIniciada: 1, naoSolicitada: 10 },
        );
        expect(contadoresDe(w.fake, conta).armaFalhou).toBeUndefined();
      }

      // The hand-offs move no outcome: the same world at the default share.
      const base = semear(6, 10, { memoria: 5, mantidos: 50, tamanho: 100 });
      const r = await cadeia(base.fake, ON);
      expect(r.fatias.length).toBeLessThan(fatias.length);
      for (const conta of w.contas) {
        expect(w.fake.ler(raizPrecoLi(conta))).toEqual(base.fake.ler(raizPrecoLi(conta)));
      }
    },
  );
});

describe('no livelock: the first root of a slice always proceeds', () => {
  it(
    'a share that holds ONE root at its worst case: one conta’s queue units a slice, the run ends, every conta drained',
    { timeout: 30_000 },
    async () => {
      const w = semear(4, FILHOS);
      const log = loggerGravador();
      const { fatias, enviadas } = await cadeia(
        w.fake,
        ON,
        { orcamentoBytesPrecoLote: MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI },
        log,
      );
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      // Inside the queue phase, never two roots in one commit.
      for (const f of fatias.filter((x) => fases([x.resultado])[0] === 'fila/fila-preco')) {
        expect(f.escritas.filter((e) => ehRaizDePreco(e.caminho)).length).toBeLessThanOrEqual(1);
      }
      // Only the requested conta sends; the three others count their rows naoSolicitada.
      expect(enviadas).toBe(FILHOS);
      for (const conta of w.contas.slice(1)) {
        expect(contadoresDe(w.fake, conta)).toMatchObject({ naoSolicitada: FILHOS });
      }
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
    },
  );

  it(
    'a share smaller than any one root: each conta’s arm abandoned at its checkpoint (ONE ERROR each), the run still ends',
    { timeout: 30_000 },
    async () => {
      const w = semear(3, FILHOS);
      const log = loggerGravador();
      const { fatias } = await cadeia(w.fake, ON, { orcamentoBytesPrecoLote: 1 }, log);
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      for (const conta of w.contas) expect(contadoresDe(w.fake, conta).armaFalhou).toBe(1);
      expect(
        log.linhas.filter((l) => l.nivel !== 'info').map((l) => [l.meta.motivo, l.meta.contaId]),
      ).toEqual(w.contas.map((conta) => ['lote-preco-excedido', conta]));
    },
  );
});

describe('the end after the queue phase weighs a rewritten memory', () => {
  /**
   * Two contas whose queue starts (dry-run) rewrite their memory: one held row (the candidate's
   * own key, n 2) stays, one row the rewrite drops — so a REWRITTEN memory rides the end's commit.
   */
  function comMemoria(): FakeDb {
    const fake = new FakeDb();
    const contas = [0, 1].map((c): ContaNaFilaPrecoSemeada => {
      const candidatos = Array.from({ length: 5 }, (_, k) => candidatoDe(c, k));
      return {
        contaId: `conta-${String(c + 1)}`,
        contadores: { avaliados: 100_000 },
        candidatos,
        enviadosPreco: [
          { i: candidatos[0]?.i ?? '', h: H, n: 2 },
          { i: '9999', h: H, n: 1 },
        ],
      };
    });
    semearNaFilaPrecoLi(fake, { contas });
    return fake;
  }

  it(
    'exactly the share fits both ends in ONE slice — ⚠️ NEAR-MISS one byte under hands off BEFORE the second end',
    { timeout: 30_000 },
    async () => {
      const base = comMemoria();
      const r = await cadeia(base, DRY, { orcamentoBytesDocumentoPreco: MAXIMO });
      expect(fases(r.fatias.map((f) => f.resultado))).toEqual(['encerrado']);
      const [unica] = r.fatias;
      if (unica === undefined) throw new Error('sem fatia');
      // The second conta's root carries its rewritten memory.
      expect(Object.keys(base.ler(raizPrecoLi('conta-2'))?.enviadosPreco as object)).toHaveLength(
        1,
      );
      const pendentes = bytesDePreco(
        ultimoLote(unica.escritas).filter((e) => e.caminho !== raizPrecoLi('conta-2')),
      );
      const exato = pendentes + MAXIMO;

      const noLimite = comMemoria();
      const rNoLimite = await cadeia(noLimite, DRY, {
        orcamentoBytesDocumentoPreco: MAXIMO,
        orcamentoBytesPrecoLote: exato,
      });
      expect(fases(rNoLimite.fatias.map((f) => f.resultado))).toEqual(['encerrado']);

      const acima = comMemoria();
      const rAcima = await cadeia(acima, DRY, {
        orcamentoBytesDocumentoPreco: MAXIMO,
        orcamentoBytesPrecoLote: exato - 1,
      });
      expect(fases(rAcima.fatias.map((f) => f.resultado))).toEqual(['fim', 'encerrado']);
      const [antes, depois] = rAcima.fatias;
      expect(
        antes?.escritas.some(
          (e) =>
            e.caminho === raizPrecoLi('conta-2') && e.dados?.ultimoReconcilePreco !== undefined,
        ),
      ).toBe(false);
      expect(
        depois?.escritas.filter((e) => ehRaizDePreco(e.caminho)).map((e) => e.caminho),
      ).toEqual([raizPrecoLi('conta-2')]);
      for (const conta of ['conta-1', 'conta-2']) {
        expect(acima.ler(raizPrecoLi(conta))).toEqual(base.ler(raizPrecoLi(conta)));
      }
    },
  );
});

describe('a queue start weighs the buckets its in-transit flags will mark', () => {
  /**
   * Two contas with 64 candidates each, two per bucket (long produto ids, so the buckets are the
   * bulk), priced the night before with the same tabelas; with `transito`, every entry's target
   * moved since (`a` ≠ `ap`), so each start flags all 64 and marks its 32 buckets to be written.
   */
  function semearTransito(transito: boolean): FakeDb {
    const fake = new FakeDb();
    const contas = [0, 1].map((c): ContaNaFilaPrecoSemeada => {
      const contaId = `conta-${String(c + 1)}`;
      const candidatos = Array.from({ length: 64 }, (_, k) => {
        const i = String(10_000 * (c + 1) + 1_000 + 224 * Math.floor(k / 32) + (k % 32));
        return {
          i,
          p: `c${String(c)}-${String(k).padStart(3, '0')}-${'y'.repeat(300)}`,
          d: 10,
          h: H,
        };
      });
      return {
        contaId,
        contadores: { avaliados: 100_000 },
        candidatos,
        entradas: Object.fromEntries(
          candidatos.map((x) => [
            x.i,
            entradaValidaPrecoLi(x.p, {
              a: { c: 2222, q: null },
              ap: transito ? { c: 1111, q: null } : { c: 2222, q: null },
            }),
          ]),
        ),
        fimAnterior: {
          execucaoId: RUN_B,
          iniciadoEmMs: 1,
          concluidoEmMs: 2,
          tabelas: { normal: `tab-${contaId}`, promocional: null },
          contadores: {},
        },
      };
    });
    semearNaFilaPrecoLi(fake, { contas });
    return fake;
  }

  const LIMITES = { orcamentoBytesPrecoLote: 50_000, orcamentoBytesDocumentoPreco: 10_000 };

  it(
    'two starts whose flags together would pass the share: the second hands off, no arm abandoned, every commit within the share — ⚠️ NEAR-MISS with no target moved, one slice',
    { timeout: 30_000 },
    async () => {
      const w = semearTransito(true);
      const log = loggerGravador();
      const { fatias } = await cadeia(w, DRY, LIMITES, log);
      expect(fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      expect(fatias.length).toBeGreaterThan(1);
      for (const f of fatias) {
        for (const lote of porLote(f.escritas)) {
          expect(bytesDePreco(lote)).toBeLessThanOrEqual(LIMITES.orcamentoBytesPrecoLote);
        }
      }
      expect(log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      for (const conta of ['conta-1', 'conta-2']) {
        expect(contadoresDe(w, conta)).toMatchObject({ filaIniciada: 1, emTransito: 64 });
        expect(contadoresDe(w, conta).armaFalhou).toBeUndefined();
      }

      const parado = semearTransito(false);
      const r = await cadeia(parado, DRY, LIMITES);
      expect(fases(r.fatias.map((f) => f.resultado))).toEqual(['encerrado']);
      for (const conta of ['conta-1', 'conta-2']) {
        expect(contadoresDe(parado, conta).emTransito).toBeUndefined();
      }
    },
  );
});
