import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import { QueryClient } from '@tanstack/react-query';
import { dimensoesDoKit, medidasEfetivasParaMapa, type ComponentesKit } from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import {
  fetchMedidasParaDimensoes,
  loadDimensoesEfetivas,
  loadMedidasParaDimensoes,
  medidasParaDimensoesQueryKey,
} from './medidas';

vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: vi.fn() }));
const batchMock = vi.mocked(getDocsByIds);

const db = {} as Firestore;

type Doc = Record<string, unknown>;

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

/** A kit's STORED values, deliberately wrong — nothing may read them. */
const ERRADO = {
  pesoBrutoKg: 99,
  pesoLiquidoKg: 98,
  alturaCm: 97,
  larguraCm: 96,
  profundidadeCm: 95,
};

const produto = (over: Doc = {}): Doc => ({
  nome: 'qualquer',
  pesoBrutoKg: 0.5,
  pesoLiquidoKg: 0.4,
  alturaCm: 4,
  larguraCm: 10,
  profundidadeCm: 15,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...over,
});

/** Serve each wave from one catalogue, echoing only the ids asked for. */
function catalogue(docs: Record<string, Doc>) {
  batchMock.mockImplementation(async (_db, _handle, ids) => {
    const out = new Map<string, Doc>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out as never;
  });
}

const ondas = () => batchMock.mock.calls.map((c) => c[2]);

beforeEach(() => {
  batchMock.mockReset();
});

describe('fetchMedidasParaDimensoes', () => {
  it('⭐ a kit line → its components → the parent a component needs, every wave from the server', async () => {
    catalogue({
      k: produto({ ehKit: true, componentesKit: kit({ c: 2, v: 1 }), ...ERRADO }),
      c: produto(),
      v: produto({ alturaCm: null, paiId: 'pai' }),
      pai: produto({ alturaCm: 3, larguraCm: 20, profundidadeCm: 25 }),
    });

    const mapa = await fetchMedidasParaDimensoes(db, ['produtos/k', 'k', null]);

    expect(ondas()).toEqual([['k'], ['c', 'v'], ['pai']]);
    for (const call of batchMock.mock.calls) expect(call[4]).toEqual({ source: 'server' });
    expect(Object.keys(mapa).sort()).toEqual(['c', 'k', 'pai', 'v']);
    expect(mapa.k).toMatchObject({ ehKit: true, componentesKit: kit({ c: 2, v: 1 }) });
    // What the projection keeps — nothing else of the doc.
    expect(Object.keys(mapa.c!).sort()).toEqual(
      [
        'alturaCm',
        'componentesKit',
        'ehKit',
        'larguraCm',
        'paiId',
        'pesoBrutoKg',
        'pesoLiquidoKg',
        'profundidadeCm',
      ].sort(),
    );
  });

  it('computes what the stored rollup computed, never the kit’s stored values', async () => {
    catalogue({
      k: produto({ ehKit: true, componentesKit: kit({ c: 2 }), ...ERRADO }),
      c: produto(),
    });
    const mapa = await fetchMedidasParaDimensoes(db, ['k']);
    const { medidas, recusas } = medidasEfetivasParaMapa(mapa);
    expect(recusas).toEqual({});
    expect(medidas.k).toEqual({ ...dimensoesDoKit(kit({ c: 2 }), { c: mapa.c! }), paiId: null });
    expect(medidas.k?.pesoBrutoKg).toBe(1);
  });

  it('a non-kit line: one wave, plus its parent under the pedido rule (both weights 0)', async () => {
    catalogue({
      v: produto({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'pai' }),
      pai: produto({ pesoBrutoKg: 2 }),
      ok: produto(),
    });
    await fetchMedidasParaDimensoes(db, ['v', 'ok']);
    expect(ondas()).toEqual([['ok', 'v'], ['pai']]);
  });

  it('a missing produto is null and stops there', async () => {
    catalogue({ k: produto({ ehKit: true, componentesKit: kit({ sumiu: 1 }) }) });
    const mapa = await fetchMedidasParaDimensoes(db, ['k']);
    expect(mapa.sumiu).toBeNull();
    expect(ondas()).toEqual([['k'], ['sumiu']]);
  });

  it('reads nothing for no ids', async () => {
    expect(await fetchMedidasParaDimensoes(db, [null, ''])).toEqual({});
    expect(batchMock).not.toHaveBeenCalled();
  });

  it('a read failure rejects — never a silent "missing"', async () => {
    batchMock.mockRejectedValue(new FirebaseError('unavailable', 'offline'));
    await expect(fetchMedidasParaDimensoes(db, ['p'])).rejects.toBeInstanceOf(FirebaseError);
  });
});

describe('loadMedidasParaDimensoes', () => {
  it('one cache entry per normalized id set', async () => {
    catalogue({ a: produto(), b: produto() });
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    await loadMedidasParaDimensoes(qc, db, ['b', 'a']);
    await loadMedidasParaDimensoes(qc, db, ['produtos/a', 'b', 'b']);
    expect(batchMock).toHaveBeenCalledTimes(1);
    expect(medidasParaDimensoesQueryKey(['b', 'produtos/a'])).toEqual([
      'produto-medidas-dimensoes',
      ['a', 'b'],
    ]);
  });
});

describe('loadDimensoesEfetivas', () => {
  it('computes per id, honouring exigirCaixa', async () => {
    catalogue({
      k: produto({ ehKit: true, componentesKit: kit({ c: 1 }), ...ERRADO }),
      c: produto({ alturaCm: null }),
      p: produto(),
    });
    const qc = new QueryClient();
    const r = await loadDimensoesEfetivas(qc, db, ['k', 'p'], { exigirCaixa: true });
    expect(r.get('k')).toEqual({ origem: 'recusado', motivo: 'semCaixa', ids: ['c'] });
    expect(r.get('p')?.origem).toBe('proprio');
  });
});
