/**
 * `despachoReconcile.ts` (master plan step 13, PR 13-f3; `estadoPrecoReconcile.ts`, "The commit's
 * bytes"): a queue START with nothing else pending runs whatever its in-transit buckets weigh (the
 * progress rule — handing it off would meet the same lone start next slice), so when those buckets
 * and its root could pass the commit's price share even alone, it defers only the buckets that fit
 * the room the slice binds (`folgaDoTransito`). The checkpoint's bound then never abandons the
 * conta's price arm for its own flags (`lote-preco-excedido`). Through the real dispatch against
 * `testing/fakeDb.ts`, a price-only run seeded at `fila-preco` under `dry-run`: one conta whose 64
 * candidates (two per bucket, long produto ids, so the buckets are the bulk) all moved since a
 * previous run priced with the same tabelas, and 300 kept memory rows riding its root. The
 * near-miss: a share that holds every bucket defers all 64. The clock is frozen; the global `fetch`
 * throws; invented ids and keys only.
 */
import type { DocumentReference } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, VALVULA_ENV_LI } from '../../core/valvulas';
import { type EscritaFake, FakeDb, asDb, increment } from '../../testing/fakeDb';
import {
  baldePrecoLi,
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  raizPrecoLi,
  semearNaFilaPrecoLi,
} from '../../testing/filaPrecoReconcileLi';
import {
  AGORA_RECONCILE_MS,
  RUN_A,
  RUN_B,
  agendadorGravador,
  filaEstoqueGravadora,
  loggerGravador,
} from '../../testing/reconcileEstoqueLi';
import { type ResultadoReconcileLi, despacharReconcileEstoqueLi } from './despachoReconcile';
import { bytesDaEscritaPrecoLi, carregarEstadosPrecoLi } from './estadoPrecoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error(
      'despachoReconcile.filaPreco.transito.test: o fetch global não pode ser chamado',
    );
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const DRY: AmbienteLi = { [VALVULA_ENV_LI.preco]: 'dry-run' };
const H = '1111:0:2222:0';
const CONTA = 'conta-1';
/** The per-document bound for these runs: the start's root (its 300 memory rows) fits it. */
const MAXIMO = 30_000;

/** The world (module header): 64 candidates in transit, two per bucket, 300 kept rows. */
function semear(): { fake: FakeDb; ids: string[] } {
  const fake = new FakeDb();
  const candidatos = Array.from({ length: 64 }, (_, k) => ({
    i: String(1_000 + k),
    p: `p-${String(k).padStart(3, '0')}-${'y'.repeat(300)}`,
    d: 10,
    h: H,
  }));
  semearNaFilaPrecoLi(fake, {
    contas: [
      {
        contaId: CONTA,
        contadores: { avaliados: 100_000 },
        candidatos,
        mantidos: Array.from({ length: 300 }, (_, k) => ({ i: String(5_000 + k), h: H, n: 1 })),
        entradas: Object.fromEntries(
          candidatos.map((x) => [
            x.i,
            entradaValidaPrecoLi(x.p, { a: { c: 2222, q: null }, ap: { c: 1111, q: null } }),
          ]),
        ),
        fimAnterior: {
          execucaoId: RUN_B,
          iniciadoEmMs: 1,
          concluidoEmMs: 2,
          tabelas: { normal: `tab-${CONTA}`, promocional: null },
          contadores: {},
        },
      },
    ],
  });
  return { fake, ids: candidatos.map((c) => c.i) };
}

/** What the start will measure: the same world loaded with its buckets, nothing marked. */
async function grupos(fake: FakeDb, ids: readonly string[]) {
  const estados = await carregarEstadosPrecoLi(asDb(fake), RUN_A, [{ idx: 0, contaId: CONTA }], {
    baldes: 'todos',
  });
  const e = estados.get(CONTA);
  if (e === undefined) throw new Error('sem estado');
  return e.transitoPorBaldePreco(ids);
}

/** The seeded chain from `seq` 5 under `dry-run` with the two byte bounds, until it ends. */
async function cadeia(fake: FakeDb, orcamento: number) {
  const log = loggerGravador();
  const preco = filaPrecoGravadora();
  const fatias: { resultado: ResultadoReconcileLi; escritas: EscritaFake[] }[] = [];
  let seq = 5;
  for (let n = 0; n < 40; n += 1) {
    const inicio = fake.escritas.length;
    const resultado = await despacharReconcileEstoqueLi(
      asDb(fake),
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
      {
        ambiente: DRY,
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
        orcamentoBytesPrecoLote: orcamento,
        orcamentoBytesDocumentoPreco: MAXIMO,
      },
    );
    fatias.push({ resultado, escritas: fake.escritas.slice(inicio) });
    if (resultado.kind !== 'continua') return { fatias, log, enviadas: preco.tentativas };
    seq = resultado.seq;
  }
  throw new Error('a cadeia não terminou');
}

const contadores = (fake: FakeDb): Record<string, number> =>
  ((fake.ler(raizPrecoLi(CONTA))?.ultimoReconcilePreco as { contadores?: Record<string, number> })
    ?.contadores ?? {}) as Record<string, number>;

/** Every committed batch's price bytes, by the reconcile's one measure. */
function bytesDePrecoPorLote(escritas: readonly EscritaFake[]): number[] {
  const lotes = new Map<number, number>();
  for (const e of escritas) {
    if (e.lote === undefined || !e.caminho.startsWith('sincPrecoLojaIntegrada/')) continue;
    const bytes = bytesDaEscritaPrecoLi({
      tipo: 'gravar',
      ref: { path: e.caminho } as unknown as DocumentReference,
      dados: e.dados ?? {},
      versao: null,
    });
    lotes.set(e.lote, (lotes.get(e.lote) ?? 0) + bytes);
  }
  return [...lotes.values()];
}

/** The store ids whose STORED entry carries `t: true`, over the conta's 32 buckets. */
function sinalizados(fake: FakeDb): string[] {
  const ids: string[] = [];
  for (let n = 0; n < 32; n += 1) {
    const balde = fake.ler(baldePrecoLi(CONTA, String(n).padStart(2, '0')));
    const e = (balde?.e ?? {}) as Record<string, { t?: boolean }>;
    for (const [id, entrada] of Object.entries(e)) if (entrada.t === true) ids.push(id);
  }
  return ids.sort();
}

describe('a lone queue start whose flags and root pass the share: the buckets that fit, never the arm', () => {
  it(
    'a share holding the root and 16 buckets ⇒ those 32 ids deferred and stored flagged, the other 32 not; no ERROR, no arm abandoned, every commit within the share',
    { timeout: 60_000 },
    async () => {
      const w = semear();
      const g = await grupos(w.fake, w.ids);
      expect(g).toHaveLength(32);
      const metade = g.slice(0, 16);
      const orcamento = MAXIMO + metade.reduce((s, x) => s + x.bytes, 0);
      // The world under test: every bucket plus the root would pass this share.
      expect(MAXIMO + g.reduce((s, x) => s + x.bytes, 0)).toBeGreaterThan(orcamento);
      const r = await cadeia(w.fake, orcamento);
      expect(r.fatias.at(-1)?.resultado).toEqual({ kind: 'encerrado' });
      expect(r.log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      expect(contadores(w.fake)).toMatchObject({
        filaIniciada: 1,
        emTransito: 32,
        emTransitoNaoAdiados: 32,
      });
      expect(contadores(w.fake).armaFalhou).toBeUndefined();
      expect(sinalizados(w.fake)).toEqual(metade.flatMap((x) => x.ids).sort());
      for (const f of r.fatias) {
        for (const bytes of bytesDePrecoPorLote(f.escritas)) {
          expect(bytes).toBeLessThanOrEqual(orcamento);
        }
      }
      // A dry-run enqueues nothing, deferred or not.
      expect(r.enviadas).toEqual([]);
    },
  );

  it(
    '⚠️ NEAR-MISS: a share that holds the root and EVERY bucket ⇒ all 64 deferred and stored flagged, none counted as not deferred',
    { timeout: 60_000 },
    async () => {
      const w = semear();
      const g = await grupos(w.fake, w.ids);
      const orcamento = MAXIMO + g.reduce((s, x) => s + x.bytes, 0);
      const r = await cadeia(w.fake, orcamento);
      expect(r.log.linhas.filter((l) => l.nivel !== 'info')).toEqual([]);
      expect(contadores(w.fake)).toMatchObject({ filaIniciada: 1, emTransito: 64 });
      expect(contadores(w.fake).emTransitoNaoAdiados).toBeUndefined();
      expect(contadores(w.fake).armaFalhou).toBeUndefined();
      expect(sinalizados(w.fake)).toEqual([...w.ids].sort());
    },
  );
});
