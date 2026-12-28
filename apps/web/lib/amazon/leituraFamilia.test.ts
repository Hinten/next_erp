import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError, initializeApp } from 'firebase/app';
import {
  getFirestore,
  queryEqual,
  type CollectionReference,
  type DocumentData,
  type FirestoreDataConverter,
  type Query,
} from 'firebase/firestore';
import { produtoSchema } from '@delfrance/schemas';

import { produtoCollection } from '@/lib/data/produtoCollection';

import { CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON, LIMITE_FILHOS_FAMILIA_AMAZON } from './familia';

/**
 * The reads of a produto's Amazon screens (PR 11-c2). Firestore is doubled at `getDocs` only;
 * the refs and queries are real, so every path and query asserted is the one the server sees.
 * The query helpers are wrapped in spies to pin which fields the children read names.
 */

type Dados = Record<string, unknown>;

const h = vi.hoisted(() => ({
  /** `produtos/{id}` → its `prodAmazon` docs. */
  particoes: new Map<string, { id: string; dados: Record<string, unknown> }[]>(),
  /** The children read's answer, in the order the server returns it. */
  filhos: [] as { id: string; dados: Record<string, unknown> }[],
  /** `true`, or the one produto id whose partition comes from the cache. */
  doCache: false as boolean | string,
  falhaDe: null as string | null,
  lidas: [] as string[],
  consultas: [] as unknown[],
  emVoo: 0,
  maiorEmVoo: 0,
  lotes: 0,
}));

/** A snapshot doc that runs the ref's converter, as the SDK does. */
function docDe(
  ref: { readonly converter: FirestoreDataConverter<unknown> | null },
  caminho: string,
  id: string,
  dados: Dados,
) {
  return {
    id,
    data: () =>
      ref.converter === null
        ? dados
        : ref.converter.fromFirestore(
            { id, data: () => dados, ref: { path: `${caminho}/${id}` } } as never,
            undefined,
          ),
  };
}

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs: async (alvo: Query | CollectionReference) => {
    if (alvo.type === 'query') {
      h.consultas.push(alvo);
      return {
        docs: h.filhos.map((f) => docDe(alvo, 'produtos', f.id, f.dados)),
        metadata: { fromCache: h.doCache === true },
      };
    }
    const ref = alvo as CollectionReference;
    const produtoId = ref.path.split('/')[1] ?? '';
    expect(ref.path).toBe(`produtos/${produtoId}/prodAmazon`);
    h.lidas.push(produtoId);
    if (h.emVoo === 0) h.lotes += 1;
    h.emVoo += 1;
    h.maiorEmVoo = Math.max(h.maiorEmVoo, h.emVoo);
    await Promise.resolve();
    h.emVoo -= 1;
    if (h.falhaDe === produtoId) {
      throw new FirebaseError('permission-denied', 'Missing or insufficient permissions.');
    }
    return {
      docs: (h.particoes.get(produtoId) ?? []).map((d) => docDe(ref, ref.path, d.id, d.dados)),
      metadata: { fromCache: h.doCache === true || h.doCache === produtoId },
    };
  },
}));

vi.mock('@delfrance/data', async (importOriginal) => {
  const real = await importOriginal<typeof import('@delfrance/data')>();
  return {
    ...real,
    whereEqual: vi.fn(real.whereEqual),
    orderByField: vi.fn(real.orderByField),
    limit: vi.fn(real.limit),
  };
});

const dados = await import('@delfrance/data');
const real = await vi.importActual<typeof import('@delfrance/data')>('@delfrance/data');
const { lerFilhosDaFamiliaAmazon, lerParticaoAmazon, lerParticoesAmazon } =
  await import('./leituraFamilia');
const { getDocs } = await import('firebase/firestore');

const db = getFirestore(
  initializeApp({ projectId: 'demo-leitura-familia' }, 'leitura-familia'),
  'default',
);

const LINK = { contaAmazonOuterRef: 'documents/integracao/conta-1', sku: 'SKU-1' };
const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i + 1)}`);

beforeEach(() => {
  h.particoes.clear();
  h.filhos = [];
  h.doCache = false;
  h.falhaDe = null;
  h.lidas = [];
  h.consultas = [];
  h.emVoo = 0;
  h.maiorEmVoo = 0;
  h.lotes = 0;
  vi.mocked(dados.whereEqual).mockClear();
  vi.mocked(dados.orderByField).mockClear();
  vi.mocked(dados.limit).mockClear();
});

describe('lerParticaoAmazon', () => {
  it("reads the produto's whole prodAmazon subcollection, each doc with its path and raw data", async () => {
    h.particoes.set('raiz', [{ id: 'l1', dados: LINK }]);
    await expect(lerParticaoAmazon(db, 'raiz', getDocs)).resolves.toEqual({
      docs: [{ produtoId: 'raiz', linkId: 'l1', dados: LINK }],
      doCache: false,
    });
    expect(h.lidas).toEqual(['raiz']);
  });

  it('NEAR-MISS: an answer from the cache says so', async () => {
    h.doCache = 'raiz';
    await expect(lerParticaoAmazon(db, 'raiz', getDocs)).resolves.toMatchObject({ doCache: true });
  });
});

describe('lerParticoesAmazon', () => {
  it('12 partitions ⇒ never more than 5 in flight, in 3 batches, each read once', async () => {
    for (const id of ids(12)) h.particoes.set(id, [{ id: `l-${id}`, dados: LINK }]);
    const { docs, doCache } = await lerParticoesAmazon(db, ids(12));
    expect(h.maiorEmVoo).toBe(5);
    expect(h.lotes).toBe(3);
    expect(h.lidas).toEqual(ids(12));
    expect(docs.map((d) => d.produtoId)).toEqual(ids(12));
    expect(doCache).toBe(false);
  });

  it('NEAR-MISS: 5 partitions ⇒ one batch', async () => {
    await lerParticoesAmazon(db, ids(5));
    expect(h.maiorEmVoo).toBe(5);
    expect(h.lotes).toBe(1);
    expect(h.lidas).toHaveLength(5);
  });

  it('another batch size is kept to', async () => {
    await lerParticoesAmazon(db, ids(5), { emVoo: 2 });
    expect(h.maiorEmVoo).toBe(2);
    expect(h.lotes).toBe(3);
  });

  it('an id listed twice is read once', async () => {
    await lerParticoesAmazon(db, ['raiz', 'f1', 'raiz']);
    expect(h.lidas).toEqual(['raiz', 'f1']);
  });

  it('one partition from the cache ⇒ the whole answer is marked as not checked', async () => {
    h.doCache = 'p7';
    await expect(lerParticoesAmazon(db, ids(8))).resolves.toMatchObject({ doCache: true });
  });

  it('NEAR-MISS: every partition from the server ⇒ checked; no id ⇒ no read', async () => {
    await expect(lerParticoesAmazon(db, ids(8))).resolves.toMatchObject({ doCache: false });
    h.lidas = [];
    await expect(lerParticoesAmazon(db, [])).resolves.toEqual({ docs: [], doCache: false });
    expect(h.lidas).toEqual([]);
  });

  it('one failing partition rejects the whole read with its error: no partial list', async () => {
    h.falhaDe = 'p3';
    await expect(lerParticoesAmazon(db, ids(4))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('reads with the reader it is given', async () => {
    let chamadas = 0;
    function ler<A, D extends DocumentData>(consulta: Query<A, D>) {
      chamadas += 1;
      return getDocs(consulta);
    }
    await lerParticoesAmazon(db, ['raiz', 'f1'], { ler });
    expect(chamadas).toBe(2);
  });

  it.each([[0], [-1], [1.5], [Number.NaN]])(
    'NEAR-MISS: a batch size of %j is a bug ⇒ RangeError, and nothing is read',
    async (emVoo) => {
      await expect(lerParticoesAmazon(db, ids(3), { emVoo })).rejects.toThrow(RangeError);
      expect(h.lidas).toEqual([]);
    },
  );
});

/** The children query built from a pair of fields, as the reader builds it. */
const consultaDosCampos = (campos: readonly [string, string]) =>
  real.buildQuery(produtoCollection.ref(db, {}).withConverter(null), [
    real.whereEqual(campos[0], 'raiz'),
    real.orderByField(campos[1]),
    real.limit(LIMITE_FILHOS_FAMILIA_AMAZON + 2),
  ]);

const filhos = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `f${String(i + 1).padStart(2, '0')}`,
    dados: { nome: `Filho ${String(i + 1).padStart(2, '0')}`, paiId: 'raiz' },
  }));

describe('lerFilhosDaFamiliaAmazon', () => {
  it('the query names exactly the fields of CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON, and two more than the limit', async () => {
    await lerFilhosDaFamiliaAmazon(db, 'raiz');
    const [campoPai, campoOrdem] = CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON;
    expect(vi.mocked(dados.whereEqual).mock.calls).toEqual([[campoPai, 'raiz']]);
    expect(vi.mocked(dados.orderByField).mock.calls).toEqual([[campoOrdem]]);
    expect(vi.mocked(dados.limit).mock.calls).toEqual([[LIMITE_FILHOS_FAMILIA_AMAZON + 2]]);
    expect(h.consultas).toHaveLength(1);
    expect(queryEqual(h.consultas[0] as Query, consultaDosCampos(['paiId', 'nome']))).toBe(true);
  });

  it('NEAR-MISS: the comparison tells another order field apart', async () => {
    await lerFilhosDaFamiliaAmazon(db, 'raiz');
    const lida = h.consultas[0] as Query;
    expect(queryEqual(lida, consultaDosCampos(['paiId', 'ordem']))).toBe(false);
    expect(
      queryEqual(
        lida,
        real.buildQuery(produtoCollection.ref(db, {}).withConverter(null), [
          real.whereEqual('paiId', 'raiz'),
          real.limit(LIMITE_FILHOS_FAMILIA_AMAZON + 2),
        ]),
      ),
    ).toBe(false);
  });

  it(`${String(LIMITE_FILHOS_FAMILIA_AMAZON + 1)} children found ⇒ the first ${String(LIMITE_FILHOS_FAMILIA_AMAZON)}, flagged`, async () => {
    h.filhos = filhos(LIMITE_FILHOS_FAMILIA_AMAZON + 1);
    const lida = await lerFilhosDaFamiliaAmazon(db, 'raiz');
    expect(lida.filhos).toHaveLength(LIMITE_FILHOS_FAMILIA_AMAZON);
    expect(lida.filhos.at(-1)?.id).toBe('f50');
    expect(lida.excedeLimite).toBe(true);
  });

  it(`NEAR-MISS: exactly ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} children ⇒ all of them, not flagged`, async () => {
    h.filhos = filhos(LIMITE_FILHOS_FAMILIA_AMAZON);
    const lida = await lerFilhosDaFamiliaAmazon(db, 'raiz');
    expect(lida.filhos).toHaveLength(LIMITE_FILHOS_FAMILIA_AMAZON);
    expect(lida.excedeLimite).toBe(false);
  });

  it(`a root stored as its own parent is never listed: with ${String(LIMITE_FILHOS_FAMILIA_AMAZON)} children, all of them, not flagged`, async () => {
    const todos = filhos(LIMITE_FILHOS_FAMILIA_AMAZON + 1);
    h.filhos = [{ id: 'raiz', dados: { nome: 'A raiz', paiId: 'raiz' } }, ...todos.slice(0, -1)];
    const lida = await lerFilhosDaFamiliaAmazon(db, 'raiz');
    expect(lida.filhos.map((f) => f.id)).toEqual(todos.slice(0, -1).map((f) => f.id));
    expect(lida.excedeLimite).toBe(false);
    // NEAR-MISS: one more child ⇒ flagged.
    h.filhos = [h.filhos[0]!, ...todos];
    expect((await lerFilhosDaFamiliaAmazon(db, 'raiz')).excedeLimite).toBe(true);
  });

  it('each child arrives as stored, with no schema default filled in', async () => {
    const guardado = { nome: 'Filho', paiId: 'raiz' };
    // The produto schema accepts it and would fill defaults: the converter is not run.
    const convertido = produtoSchema.safeParse(guardado);
    expect(convertido.success).toBe(true);
    expect(Object.keys(convertido.data ?? {}).length).toBeGreaterThan(Object.keys(guardado).length);
    h.filhos = [{ id: 'f1', dados: guardado }];
    await expect(lerFilhosDaFamiliaAmazon(db, 'raiz')).resolves.toEqual({
      filhos: [{ id: 'f1', raw: guardado }],
      excedeLimite: false,
      doCache: false,
    });
  });

  it('NEAR-MISS: an answer from the cache says so', async () => {
    h.doCache = true;
    await expect(lerFilhosDaFamiliaAmazon(db, 'raiz')).resolves.toMatchObject({ doCache: true });
  });
});
