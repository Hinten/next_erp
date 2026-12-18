/**
 * `filaPrecoReconcile.ts`, the ROOT's bytes through the price queue phase (master plan step 13, PR
 * 13-f3; `estadoPrecoReconcile.ts`, "The commit's bytes"): the store read caps its lists at the
 * document bound less a reserve, and the queue phase rewrites the memory in the same root — so:
 *
 *  - the reserve still holds the store read's synthetic worst PLUS every counter the queue phase
 *    adds, each at its largest value, counted in the run's counters and in the end's copy;
 *  - over random roots, starts and batches, the root as it will be stored never grows by more than
 *    the queue phase's new counter entries (the memory written is a subset of the memory read,
 *    each kept row byte-identical; an enqueued row frees more in the list than it adds to the
 *    memory);
 *  - a root driven to the lists' cap, then through the queue phase and the conta's end, never
 *    trips the per-document bound.
 *
 * Every size by the reconcile's one measure. Invented ids and keys only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { CandidatoPrecoLi, EnviadoPrecoLi } from '@delfrance/schemas';

import {
  type AmbienteLi,
  CANARIO_ENV_LI,
  FLUXO_LI,
  VALVULA_ENV_LI,
  lerValvula,
} from '../../core/valvulas';
import { FakeDb, asDb } from '../../testing/fakeDb';
import {
  type ContaNaFilaPrecoSemeada,
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  raizPrecoLi,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  INICIO_RUN_RECONCILE_MS,
  RUN_A,
  RUN_B,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { bytesArmazenadosLi, bytesDoCampoLi, bytesDoDocumentoLi } from './bytesFirestoreLi';
import {
  FOLGA_BYTES_RAIZ_PRECO_LI,
  LIMITE_BYTES_LISTAS_PRECO_LI,
  ListaCandidatosPrecoLi,
} from './candidatosPrecoReconcile';
import {
  type EstadoContaPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  carregarEstadosPrecoLi,
  conterDocumentosPrecoLi,
} from './estadoPrecoReconcile';
import { CONTADOR_FILA_PRECO_LI, FilaPrecoReconcileLi } from './filaPrecoReconcile';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcile.bytes.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** mulberry32: a deterministic generator in [0, 1). */
function gerador(semente: number): () => number {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
const inteiro = (r: () => number, min: number, max: number) =>
  min + Math.floor(r() * (max - min + 1));

const ON: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'on', [CANARIO_ENV_LI.preco]: '*' };
const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };
const CHAVES = ['1111:0:2222:0', '1111:0:2223:0', '3333:2222:3333:0'] as const;

/** The queue phase's counter names (and the shared last-attempt one): what a start may ADD. */
const NOMES_DA_FILA = [...Object.values(CONTADOR_FILA_PRECO_LI), 'tentativasEsgotadas'];

/** The stored bytes of every queue counter as an entry of a counters map, at most once each. */
const BYTES_DOS_CONTADORES_DA_FILA = NOMES_DA_FILA.reduce(
  (soma, nome) => soma + bytesDoCampoLi(nome, 2 ** 52),
  0,
);

describe('the reserve under the document bound', () => {
  it('holds the store read’s synthetic worst PLUS every queue counter at its largest, twice (the run’s counters and the end’s copy)', () => {
    // The store read's synthetic worst, recomputed as its own suite does: 100 counter names of 64
    // characters (counters and the end's copy), two 1 500-byte tabela ids, one call's sample of
    // 100 ids, the cursor at its largest.
    const contadores = Object.fromEntries(
      Array.from({ length: 100 }, (_, k) => [`c${String(k).padStart(63, '0')}`, 2 ** 52]),
    );
    const tabela = 'x'.repeat(1_500);
    const fim = {
      execucaoId: RUN_B,
      iniciadoEmMs: 2 ** 52,
      concluidoEmMs: 2 ** 52,
      tabelas: { normal: tabela, promocional: tabela },
      contadores,
    };
    const amostra = Array.from({ length: 100 }, (_, k) => `li-sku-${String(k).padStart(65, '0')}`);
    const cursor = {
      execucaoId: RUN_A,
      balde: 31,
      apos: '9'.repeat(15),
      lote: 100,
      iniciadoEmMs: 2 ** 52,
    };
    const doLeitura =
      bytesArmazenadosLi(contadores) +
      bytesDoCampoLi('ultimoReconcilePreco', fim) +
      bytesArmazenadosLi(amostra) +
      bytesDoCampoLi('reconcilePreco', cursor);
    const pior = doLeitura + 2 * BYTES_DOS_CONTADORES_DA_FILA;
    expect(NOMES_DA_FILA.every((n) => n.length <= 20)).toBe(true);
    expect(BYTES_DOS_CONTADORES_DA_FILA).toBeLessThan(450);
    expect(pior).toBeGreaterThan(doLeitura);
    expect(pior).toBeLessThanOrEqual(FOLGA_BYTES_RAIZ_PRECO_LI);
    expect(LIMITE_BYTES_LISTAS_PRECO_LI + pior).toBeLessThan(
      MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
    );
  });
});

/**
 * The phase over one seeded conta; `rodar` drives it to the conta's end, checking `apos` each unit.
 * `pedida`: the run is C1's own "Atualizar preços" request — the only conta a run sends for.
 */
async function fase(
  fake: FakeDb,
  ambiente: AmbienteLi,
  fila = filaPrecoGravadora(),
  pedida = false,
): Promise<{
  readonly estado: EstadoContaPrecoLi;
  rodar(aposCada: (e: EstadoContaPrecoLi) => void): Promise<void>;
}> {
  const estados = await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: 'C1' }], {
    baldes: 'nenhum',
  });
  const estado = estados.get('C1');
  if (estado === undefined) throw new Error('C1 sem estado');
  const contadoresRun: Record<string, number> = { filaPrecoIniciada: 1 };
  const nova = () =>
    new FilaPrecoReconcileLi({
      db: asDb(fake),
      deps: {
        agoraMs: () => AGORA_RECONCILE_MS,
        tentativa: 0,
        logger: loggerGravador().logger,
        agendadorPreco: () => fila.agendador,
      },
      execucaoId: RUN_A,
      runIniciadoEmMs: INICIO_RUN_RECONCILE_MS,
      contas: ['C1'],
      valvula: lerValvula(FLUXO_LI.preco, ambiente),
      pedido: pedida ? { contaId: 'C1', permitirBaixar: false } : null,
      estadoDe: () => Promise.resolve(estado),
      raizCabeNoLote: () => true,
      cabe: () => true,
      contarRun: (nome, n = 1) => {
        contadoresRun[nome] = (contadoresRun[nome] ?? 0) + n;
      },
      contadorRun: (nome) => contadoresRun[nome] ?? 0,
      registrarMaximoRun: () => undefined,
    });
  return {
    estado,
    async rodar(aposCada) {
      const f = nova();
      for (let n = 0; n < 1_000; n += 1) {
        const passo = await f.unidade({ idx: 0, contaId: 'C1' });
        aposCada(estado);
        if (passo.tipo !== 'unidade') return;
      }
      throw new Error('a fila da conta não terminou');
    },
  };
}

/** The root as STORED now (the seeded document). */
const armazenada = (fake: FakeDb): number => {
  const dados = fake.ler(raizPrecoLi('C1'));
  if (dados === undefined) throw new Error('raiz ausente');
  return bytesDoDocumentoLi(raizPrecoLi('C1'), dados);
};

describe('the root never grows by more than the queue counters — a property', () => {
  it(
    '200 random roots, starts and batches (both valve modes, with and without a request, refusals mixed in): after every unit, the root as it will be stored ≤ as stored before + the queue counters’ bytes',
    // Heavy for a CI runner (5–10× slower than a laptop): 200 worlds of up to 300 rows each.
    { timeout: 60_000 },
    async () => {
      // What the draws reached: a sweep whose every unit went unmeasured would prove nothing.
      const visto = {
        medidas: 0,
        envios: 0,
        transito: 0,
        portao: 0,
        naoConverge: 0,
        naoSolicitada: 0,
      };
      for (let semente = 1; semente <= 200; semente += 1) {
        const r = gerador(semente);
        const ids = Array.from({ length: inteiro(r, 0, 300) }, (_, k) => String(1001 + k * 3));
        const memoria: EnviadoPrecoLi[] = [];
        const candidatos: CandidatoPrecoLi[] = [];
        const mantidos: EnviadoPrecoLi[] = [];
        for (const i of ids) {
          const h = CHAVES[inteiro(r, 0, 2)] ?? CHAVES[0];
          const temLinha = r() < 0.6;
          const linha = { i, h, n: inteiro(r, 1, 3) };
          if (temLinha) memoria.push(linha);
          const x = r();
          if (x < 0.5) {
            candidatos.push({
              i,
              p: `p-${i}-${'y'.repeat(inteiro(r, 0, 40))}`,
              d: inteiro(r, -99, 99),
              h,
            });
          } else if (x < 0.7 && temLinha) {
            mantidos.push(linha);
          }
        }
        const fake = new FakeDb();
        const seed: ContaNaFilaPrecoSemeada = {
          contaId: 'C1',
          contadores: {
            avaliados: r() < 0.8 ? 1_000_000 : inteiro(r, 0, 400),
            leituraCompleta: r() < 0.6 ? 1 : 0,
          },
          candidatos,
          mantidos,
          enviadosPreco: memoria,
          entradas: Object.fromEntries(
            candidatos.map((c) => [
              c.i,
              entradaValidaPrecoLi(c.p, r() < 0.2 ? { ap: { c: 999, q: null } } : {}),
            ]),
          ),
          fimAnterior:
            r() < 0.5
              ? {
                  execucaoId: RUN_B,
                  iniciadoEmMs: 1,
                  concluidoEmMs: 2,
                  tabelas: { normal: 'tab-C1', promocional: null },
                  contadores: {},
                }
              : null,
        };
        semearNaFilaPrecoLi(fake, { contas: [seed] });
        const antes = armazenada(fake);
        const fila = filaPrecoGravadora({
          falhar: () => (r() < 0.05 ? new ZodError([]) : null),
        });
        const ambiente = r() < 0.5 ? ON : DRY;
        // Only a request sends; the gate and the transit deferral weigh only the others. A
        // request is drawn under `on` only (under `dry-run` it changes no byte the gate's
        // forecast does not), so half the worlds still meet the gate.
        const pedida = ambiente === ON && r() < 0.5;
        const f = await fase(fake, ambiente, fila, pedida);
        await f.rodar((e) => {
          const depois = e.bytesDaRaizPendente();
          if (depois !== null) {
            visto.medidas += 1;
            expect(depois).toBeLessThanOrEqual(antes + BYTES_DOS_CONTADORES_DA_FILA);
          }
        });
        visto.envios += fila.enviadas.length;
        if (f.estado.contador(CONTADOR_FILA_PRECO_LI.emTransito) > 0) visto.transito += 1;
        if (f.estado.contador(CONTADOR_FILA_PRECO_LI.bloqueadoDivergencia) > 0) visto.portao += 1;
        if (f.estado.contador(CONTADOR_FILA_PRECO_LI.naoConverge) > 0) visto.naoConverge += 1;
        if (f.estado.contador(CONTADOR_FILA_PRECO_LI.naoSolicitada) > 0) visto.naoSolicitada += 1;
      }
      expect(visto.medidas).toBeGreaterThan(200);
      expect(visto.envios).toBeGreaterThan(1_000);
      expect(visto.transito).toBeGreaterThan(10);
      expect(visto.portao).toBeGreaterThan(10);
      expect(visto.naoConverge).toBeGreaterThan(10);
      expect(visto.naoSolicitada).toBeGreaterThan(10);
    },
  );
});

describe('a root at the lists’ cap, through the queue phase and the end', () => {
  /**
   * A root whose lists fill the cap beside a large stored memory (what the store read leaves), and
   * how many candidates the cap kept.
   */
  async function raizNoLimite(): Promise<{ readonly fake: FakeDb; readonly candidatos: number }> {
    const fake = new FakeDb();
    const ids = Array.from({ length: 4_000 }, (_, k) => String(1_001 + k));
    const memoria = ids.map((i) => ({ i, h: '1111:0:2222:0', n: 1 }));
    semearNaFilaPrecoLi(fake, {
      contas: [{ contaId: 'C1', enviadosPreco: memoria, contadores: { avaliados: 10_000_000 } }],
    });
    const e = (
      await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: 'C1' }], {
        baldes: 'nenhum',
      })
    ).get('C1');
    if (e === undefined) throw new Error('C1 sem estado');
    // The store read's own cap: the kept rows first, then the candidates, the lowest dropped.
    const lista = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [] });
    lista.aplicar(e.bytesDaRaizSemListasPreco(), {
      mantidos: memoria.slice(0, 500),
      candidatos: ids.slice(500).map((i, k) => ({
        i,
        p: `p-${i}-${'z'.repeat(200)}`,
        d: k % 50,
        h: '1111:0:3333:0',
      })),
    });
    e.definirListasPreco(lista.lista());
    const [w] = e.escritasDaRaiz();
    if (w === undefined || w.tipo !== 'gravar') throw new Error('sem escrita da raiz');
    await w.ref.update(w.dados);
    // Entries for every candidate, so the start can look each one up.
    const candidatos = lista.lista().candidatos;
    for (const c of candidatos) {
      const balde = String(Number(c.i) % 32).padStart(2, '0');
      const caminho = `${raizPrecoLi('C1')}/snapshot/${balde}`;
      const atual = fake.ler(caminho) ?? { execucaoId: RUN_A, e: {}, anteriores: {} };
      fake.seed(caminho, {
        ...atual,
        e: { ...(atual.e as Record<string, unknown>), [c.i]: entradaValidaPrecoLi(c.p) },
      });
    }
    return { fake, candidatos: candidatos.length };
  }

  it.each([
    ['on', ON],
    ['dry-run', DRY],
  ] as const)(
    '%s: never past the per-document bound after any unit, nor after the end — documento-preco-excedido never fires',
    // Heavy for a CI runner: thousands of rows through every batch.
    { timeout: 60_000 },
    async (_n, ambiente) => {
      const { fake, candidatos } = await raizNoLimite();
      const antes = armazenada(fake);
      expect(antes).toBeGreaterThan(LIMITE_BYTES_LISTAS_PRECO_LI - 2_000);
      expect(antes).toBeLessThanOrEqual(LIMITE_BYTES_LISTAS_PRECO_LI);
      expect(candidatos).toBeGreaterThan(1_000);
      const fila = filaPrecoGravadora();
      // The run C1's own request started: the only conta a run sends for.
      const f = await fase(fake, ambiente, fila, true);
      let medidas = 0;
      await f.rodar((e) => {
        const bytes = e.bytesDaRaizPendente();
        // Every unit leaves the root to be written: the start, and each batch's counters.
        expect(bytes).not.toBeNull();
        medidas += 1;
        expect(bytes ?? 0).toBeLessThanOrEqual(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI);
      });
      expect(medidas).toBeGreaterThan(0);
      // Under `on` the whole capped list went out; under `dry-run` nothing did.
      expect(fila.enviadas).toHaveLength(ambiente === ON ? candidatos : 0);
      f.estado.encerrar({
        execucaoId: RUN_A,
        iniciadoEmMs: INICIO_RUN_RECONCILE_MS,
        concluidoEmMs: AGORA_RECONCILE_MS,
        tabelas: f.estado.conta.tabelas,
        contadores: { ...f.estado.raiz.execucaoPreco.contadores },
      });
      const excedidos: string[] = [];
      conterDocumentosPrecoLi([f.estado], MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI, (_e, maior) => {
        excedidos.push(maior.documento);
      });
      expect(excedidos).toEqual([]);
      expect(f.estado.bytesDaRaizPendente() ?? 0).toBeLessThanOrEqual(
        MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
      );
    },
  );
});
