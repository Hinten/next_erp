/**
 * `despachoReconcile.ts`, the price store read's failure checkpoint SPLIT across batches (master
 * plan step 13, PR 13-f2): every price ROOT still rides the LAST batch, with the run document. The
 * batch bound is lowered for this file only (a module mock), so the two-conta GOLDEN world
 * (`testing/reconcilePrecoLi.ts`, imported, never edited) already splits; every other rule is the
 * shipped one. In production a split needs more than 400 pending per-conta writes in a failing
 * slice, which no small world reaches.
 *
 * No call to the store: the global `fetch` throws; the by-id paths are answered by the invented
 * dynamic store (`testing/lojaPrecoReconcileLi.ts`). Invented ids and prices only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import { TIPO_TAREFA_RECONCILE_ESTOQUE_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CHAMADAS_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import type { EscritaFake } from '../../testing/fakeDb';
import {
  type LojaPrecoReconcileLi,
  lojaPrecoReconcileLi,
} from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
} from '../../testing/reconcileEstoqueLi';
import {
  CONTA_PRECO_A,
  CONTA_PRECO_B,
  type MundoReconcilePrecoLi,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { despacharReconcileEstoqueLi } from './despachoReconcile';

vi.mock('./execucaoReconcile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./execucaoReconcile')>()),
  // Two contas' roots fit the last batch; anything more splits.
  MAX_ESCRITAS_LOTE_RECONCILE_LI: 2,
}));

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.liPreco.lotes.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const SO_PRECO: AmbienteLi = { [CHAMADAS_ENV_LI]: 'on', [VALVULA_ENV_LI.preco]: 'dry-run' };
const RAIZ_A = `sincPrecoLojaIntegrada/${CONTA_PRECO_A}`;
const RAIZ_B = `sincPrecoLojaIntegrada/${CONTA_PRECO_B}`;
const IDS = [1001, 1002, 1003, 1004, 1007, 2001];

/** The world's store, with the by-id paths answered by `loja`. */
function fetchComposto(m: MundoReconcilePrecoLi, loja: LojaPrecoReconcileLi): typeof fetch {
  return (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    return new URL(texto).pathname.startsWith('/v1/produto_preco')
      ? loja.fetch(entrada, init)
      : m.plataforma.fetch(entrada, init);
  };
}

/** Slices until one does not hand off or one throws; the LAST slice's error and own writes. */
async function ultimaFatia(
  m: MundoReconcilePrecoLi,
  loja: LojaPrecoReconcileLi,
): Promise<{ readonly erro: unknown; readonly escritas: readonly EscritaFake[] }> {
  let seq = 0;
  for (let n = 0; n < 80; n += 1) {
    const inicio = m.fake.escritas.length;
    // A slice that throws stops the chain: its error is the result (never a catch clause).
    const r = await despacharReconcileEstoqueLi(
      m.db,
      { tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId: RUN_A, seq },
      m.deps({
        inicioMs: m.relogio.agora,
        lerPrecosPorIdLi,
        fetch: fetchComposto(m, loja),
        tentativa: 0,
      }),
    ).then(
      (resultado) => ({ resultado, erro: null as unknown }),
      (err: unknown) => ({ resultado: null, erro: err }),
    );
    const escritas = m.fake.escritas.slice(inicio);
    if (r.resultado === null || r.resultado.kind !== 'continua') {
      return { erro: r.erro, escritas };
    }
    seq = r.resultado.seq;
    m.relogio.agora += m.entreFatiasMs;
  }
  throw new Error('a cadeia não terminou');
}

describe('the store read’s failure checkpoint, split across batches', () => {
  it(
    'a 5xx on attempt 0 with more writes than one batch holds: every price ROOT rides the LAST batch, with the run document',
    { timeout: 30_000 },
    async () => {
      __resetAllReadCaches();
      const m = mundoReconcilePrecoLi({
        ambiente: SO_PRECO,
        passos: { porLeituraMs: 0, porChamadaMs: 0 },
      });
      const loja = lojaPrecoReconcileLi({
        linhas: IDS.map((id) => [id, linhaPrecoLi(id)] as const),
      });
      loja.proximas.push(500);
      const { erro, escritas } = await ultimaFatia(m, loja);
      expect(erro).toMatchObject({ name: 'LiHttpError', status: 500 });
      const ultimo = escritas.at(-1)?.lote;
      // The checkpoint DID split: more batches than the run's own and one more.
      expect(new Set(escritas.map((e) => e.lote)).size).toBeGreaterThan(2);
      expect(escritas.filter((e) => e.lote === ultimo).map((e) => e.caminho)).toContain(
        CAMINHO_RUN_RECONCILE_LI,
      );
      for (const raiz of [RAIZ_A, RAIZ_B]) {
        const daRaiz = escritas.filter((e) => e.caminho === raiz);
        expect(daRaiz.length, raiz).toBeGreaterThan(0);
        expect(daRaiz.at(-1)?.lote, raiz).toBe(ultimo);
      }
    },
  );
});
