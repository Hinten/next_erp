import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import type { Produto } from '@delfrance/schemas';

/**
 * Read-count coverage for the print path's cover-photo resolver.
 *
 * The comum print is the BATCH path — `batch.ts` drives many pedidos in bounded
 * waves — so how many documents this resolver reads per photo is a real cost on
 * a database that bills data scanned (root `CLAUDE.md` rule 1). Resolving the
 * candidate ladder eagerly would triple it permanently, so the healthy case is
 * pinned here at one read per distinct photo.
 */
/**
 * `docs` serves BOTH resolvers in this file — an arquivo carries `url`, an
 * estoque row carries the counters — so the fixture type is the union rather
 * than either one. Each test seeds only the shape its resolver reads.
 */
type DocFixture =
  | { url: string | null }
  | { quantidade: number; quantidadeReservada: number; localizacao: string }
  | Produto;

const { reads, docs, failures } = vi.hoisted(() => ({
  reads: { current: [] as string[] },
  docs: { current: {} as Record<string, DocFixture | undefined> },
  /** A read of this id REJECTS with the stored error (counted in `reads` first). */
  failures: { current: {} as Record<string, Error | undefined> },
}));

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    getDoc: async (ref: { id: string }) => {
      reads.current.push(ref.id);
      const failure = failures.current[ref.id];
      if (failure) throw failure;
      const data = docs.current[ref.id];
      return { exists: () => data !== undefined, data: () => data };
    },
  };
});

vi.mock('@/lib/data/estoqueProdutoCollection', () => ({
  estoqueProdutoCollection: {
    docRef: (_db: unknown, _scope: unknown, id: string) => ({ id }),
  },
}));

vi.mock('@delfrance/storage', () => ({
  arquivoCollection: {
    docRef: (_db: unknown, _scope: unknown, id: string) => ({ id }),
  },
}));

vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    docRef: (_db: unknown, _scope: unknown, id: string) => ({ id }),
  },
}));

import { varianteFakePath } from '@delfrance/schemas';
import { buildFotoResolver, buildStockResolver } from './assemble';

const db = {} as Firestore;

/** A produto whose upload wrote all three optimistic derivative refs. */
function produto(id: string): Produto {
  return {
    fotos: [
      {
        arquivoOuterRef: `arquivos/${id}`,
        arquivo200pxOuterRef: `arquivos/${id}_200`,
        arquivo400pxOuterRef: `arquivos/${id}_400`,
        arquivoJpegOuterRef: `arquivos/${id}_jpeg`,
      },
    ],
  } as unknown as Produto;
}

afterEach(() => {
  reads.current = [];
  docs.current = {};
  failures.current = {};
  vi.clearAllMocks();
});

describe('buildFotoResolver', () => {
  it('reads ONE document per photo when the preferred derivative exists', async () => {
    docs.current = { p1_200: { url: 'https://cdn/p1_200.jpg' } };
    const resolve = await buildFotoResolver(db, new Map([['p1', produto('p1')]]));
    expect(resolve('p1')).toBe('https://cdn/p1_200.jpg');
    // ⚠️ The whole point: NOT ['p1_200', 'p1_400', 'p1'].
    expect(reads.current).toEqual(['p1_200']);
  });

  it('only the produtos that missed pay for the next rung', async () => {
    // p1 healthy, p2 degraded (no derivatives, original intact).
    docs.current = {
      p1_200: { url: 'https://cdn/p1_200.jpg' },
      p2: { url: 'https://cdn/p2.jpg' },
    };
    const resolve = await buildFotoResolver(
      db,
      new Map([
        ['p1', produto('p1')],
        ['p2', produto('p2')],
      ]),
    );
    expect(resolve('p1')).toBe('https://cdn/p1_200.jpg');
    expect(resolve('p2')).toBe('https://cdn/p2.jpg');
    // Wave 1 asks both; wave 2 asks only p2; p1 never reaches its lower rungs.
    expect(reads.current).toEqual(['p1_200', 'p2_200', 'p2_400', 'p2']);
  });

  it('falls through to the original when no derivative document exists', async () => {
    docs.current = { p1: { url: 'https://cdn/p1.jpg' } };
    const resolve = await buildFotoResolver(db, new Map([['p1', produto('p1')]]));
    expect(resolve('p1')).toBe('https://cdn/p1.jpg');
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  it('fetches a shared photo once, however many produtos name it', async () => {
    docs.current = { shared_200: { url: 'https://cdn/shared.jpg' } };
    const p = produto('shared');
    const resolve = await buildFotoResolver(
      db,
      new Map([
        ['a', p],
        ['b', p],
      ]),
    );
    expect(resolve('a')).toBe('https://cdn/shared.jpg');
    expect(resolve('b')).toBe('https://cdn/shared.jpg');
    expect(reads.current).toEqual(['shared_200']);
  });

  it('returns null when every candidate is missing, and reads each once', async () => {
    docs.current = {};
    const resolve = await buildFotoResolver(db, new Map([['p1', produto('p1')]]));
    expect(resolve('p1')).toBeNull();
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  it('treats a doc that exists with a null url as an empty rung', async () => {
    docs.current = { p1_200: { url: null }, p1: { url: 'https://cdn/p1.jpg' } };
    const resolve = await buildFotoResolver(db, new Map([['p1', produto('p1')]]));
    expect(resolve('p1')).toBe('https://cdn/p1.jpg');
  });

  it('reads nothing for a produto with no photo, and resolves unknown ids to null', async () => {
    const semFoto = { fotos: null } as unknown as Produto;
    const resolve = await buildFotoResolver(db, new Map([['p1', semFoto]]));
    expect(resolve('p1')).toBeNull();
    expect(resolve('desconhecido')).toBeNull();
    expect(resolve(null)).toBeNull();
    expect(reads.current).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                    a photo record that may not be read                     */
/* -------------------------------------------------------------------------- */

/**
 * Every rung is read inside one `Promise.all`, so a refusal that is not
 * narrowed rejects the whole print model — every line of the sheet, for one
 * photo. A refused record is an empty rung instead: that produto falls to its
 * next candidate and the others are untouched.
 *
 * Both halves are pinned. A tolerance wider than `permission-denied` would
 * print a sheet without photos during an outage and call it a success.
 */
describe('buildFotoResolver — a photo record that may not be read', () => {
  const denied = () =>
    new FirebaseError('permission-denied', 'Missing or insufficient permissions.');

  it('costs that rung alone: the produto falls to its next one, the others resolve', async () => {
    failures.current = { p1_200: denied() };
    docs.current = {
      p1_400: { url: 'https://cdn/p1_400.jpg' },
      p2_200: { url: 'https://cdn/p2_200.jpg' },
    };
    const resolve = await buildFotoResolver(
      db,
      new Map([
        ['p1', produto('p1')],
        ['p2', produto('p2')],
      ]),
    );
    expect(resolve('p1')).toBe('https://cdn/p1_400.jpg');
    expect(resolve('p2')).toBe('https://cdn/p2_200.jpg');
    // The refused id is asked for once and never again; p2 pays for no second rung.
    expect(reads.current).toEqual(['p1_200', 'p2_200', 'p1_400']);
  });

  it('prints no photo for a produto whose every rung is refused, and still resolves', async () => {
    failures.current = { p1_200: denied(), p1_400: denied(), p1: denied() };
    docs.current = { p2_200: { url: 'https://cdn/p2_200.jpg' } };
    const resolve = await buildFotoResolver(
      db,
      new Map([
        ['p1', produto('p1')],
        ['p2', produto('p2')],
      ]),
    );
    expect(resolve('p1')).toBeNull();
    expect(resolve('p2')).toBe('https://cdn/p2_200.jpg');
  });

  // The near-miss: a different code is an outage and must still take the model down.
  it('rethrows every OTHER FirebaseError', async () => {
    failures.current = { p1_200: new FirebaseError('unavailable', 'Backend unavailable') };
    docs.current = { p1_400: { url: 'https://cdn/p1_400.jpg' } };
    await expect(buildFotoResolver(db, new Map([['p1', produto('p1')]]))).rejects.toThrow(
      'Backend unavailable',
    );
  });

  it('rethrows a non-Firebase error untouched', async () => {
    failures.current = { p1_200: new TypeError('boom') };
    await expect(buildFotoResolver(db, new Map([['p1', produto('p1')]]))).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  // The code alone is not the test: an error that merely carries the same
  // `code` is not a FirebaseError, and takes the model down like any other.
  it('rethrows a non-Firebase error that carries the same code', async () => {
    const lookalike = Object.assign(new Error('not from the SDK'), { code: 'permission-denied' });
    failures.current = { p1_200: lookalike };
    docs.current = { p1_400: { url: 'https://cdn/p1_400.jpg' } };
    await expect(buildFotoResolver(db, new Map([['p1', produto('p1')]]))).rejects.toBe(lookalike);
  });
});

/* -------------------------------------------------------------------------- */
/*                 a variation without photos prints its parent's             */
/* -------------------------------------------------------------------------- */

/**
 * A pedido line names the CHILD (the variation that was sold), and a family's
 * photos usually live on the parent. The legacy print fell back to the parent
 * (`Produto.tumbnailCapa`); without that every such line printed "sem foto"
 * while the produto screens showed a photo.
 *
 * ⚠️ The near-miss matters as much: a child WITH its own photo must keep it,
 * and must not pay for a parent read it does not need.
 */
describe('buildFotoResolver — a variation without photos prints its parent’s', () => {
  const AZUL = varianteFakePath('g-cor', 'v-azul');
  const PRETO = varianteFakePath('g-cor', 'v-preto');

  /** A legacy-shaped photo (original only), optionally tagged for a variante. */
  const foto = (id: string, variantePath: string | null = null) => ({
    arquivoOuterRef: `documents/arquivos/${id}`,
    arquivo200pxOuterRef: null,
    arquivo400pxOuterRef: null,
    arquivoJpegOuterRef: null,
    grupoDeVariacoesOuterRef: variantePath ? 'documents/grupoDeVariacoes/g-cor' : null,
    variantePath,
  });

  const filho = (over: Partial<Produto> = {}): Produto =>
    ({ nome: 'filho', paiId: 'pai', variacoesUid: [AZUL], fotos: null, ...over }) as Produto;

  const pai = (fotos: ReturnType<typeof foto>[]): Produto =>
    ({ nome: 'pai', paiId: null, variacoesUid: null, fotos }) as unknown as Produto;

  it('prints the parent photo tagged for the child’s variante', async () => {
    docs.current = {
      pai: pai([foto('geral'), foto('preto', PRETO), foto('azul', AZUL)]),
      azul: { url: 'https://cdn/azul.jpg' },
      geral: { url: 'https://cdn/geral.jpg' },
    };
    const resolve = await buildFotoResolver(db, new Map([['filho', filho()]]));
    expect(resolve('filho')).toBe('https://cdn/azul.jpg');
    // One read for the parent, one for its photo — nothing else.
    expect(reads.current).toEqual(['pai', 'azul']);
  });

  it('falls back to the parent’s first photo when none is tagged for the child', async () => {
    // A family of one: the sole member has no variantes at all.
    docs.current = {
      pai: pai([foto('primeira'), foto('segunda')]),
      primeira: { url: 'https://cdn/primeira.jpg' },
    };
    const resolve = await buildFotoResolver(db, new Map([['filho', filho({ variacoesUid: [] })]]));
    expect(resolve('filho')).toBe('https://cdn/primeira.jpg');
  });

  it('keeps the child’s OWN photo and never reads the parent', async () => {
    docs.current = {
      pai: pai([foto('azul', AZUL)]),
      azul: { url: 'https://cdn/azul.jpg' },
      propria: { url: 'https://cdn/propria.jpg' },
    };
    const resolve = await buildFotoResolver(
      db,
      new Map([['filho', filho({ fotos: [foto('propria')] } as Partial<Produto>)]]),
    );
    expect(resolve('filho')).toBe('https://cdn/propria.jpg');
    expect(reads.current).toEqual(['propria']);
  });

  it('keeps the child’s own photo even when its documents are gone', async () => {
    // The decision is on the refs, like the Dart and the produto screen: a
    // child that has a photo does not borrow the parent's.
    docs.current = { pai: pai([foto('azul', AZUL)]), azul: { url: 'https://cdn/azul.jpg' } };
    const resolve = await buildFotoResolver(
      db,
      new Map([['filho', filho({ fotos: [foto('sumiu')] } as Partial<Produto>)]]),
    );
    expect(resolve('filho')).toBeNull();
    expect(reads.current).toEqual(['sumiu']);
  });

  it('reuses a parent already on the sheet, and reads a shared parent once', async () => {
    docs.current = {
      pai: pai([foto('azul', AZUL), foto('preto', PRETO)]),
      azul: { url: 'https://cdn/azul.jpg' },
      preto: { url: 'https://cdn/preto.jpg' },
    };
    const comPai = await buildFotoResolver(
      db,
      new Map([
        ['pai', pai([foto('azul', AZUL), foto('preto', PRETO)])],
        ['filho', filho()],
      ]),
    );
    expect(comPai('filho')).toBe('https://cdn/azul.jpg');
    expect(reads.current).not.toContain('pai');

    reads.current = [];
    const irmaos = await buildFotoResolver(
      db,
      new Map([
        ['filho-azul', filho()],
        ['filho-preto', filho({ variacoesUid: [PRETO] })],
      ]),
    );
    expect(irmaos('filho-azul')).toBe('https://cdn/azul.jpg');
    expect(irmaos('filho-preto')).toBe('https://cdn/preto.jpg');
    expect(reads.current.filter((id) => id === 'pai')).toHaveLength(1);
  });

  it('prints no photo when the parent document does not exist', async () => {
    docs.current = {};
    const resolve = await buildFotoResolver(db, new Map([['filho', filho()]]));
    expect(resolve('filho')).toBeNull();
    expect(reads.current).toEqual(['pai']);
  });

  it('reads nothing for a paiId that cannot name another produto', async () => {
    docs.current = { pai: pai([foto('azul', AZUL)]), azul: { url: 'https://cdn/azul.jpg' } };
    const resolve = await buildFotoResolver(
      db,
      new Map([
        ['vazio', filho({ paiId: '' })],
        ['proprio', filho({ paiId: 'proprio' })],
        ['caminho', filho({ paiId: 'produtos/pai' })],
      ]),
    );
    expect(resolve('vazio')).toBeNull();
    expect(resolve('proprio')).toBeNull();
    expect(resolve('caminho')).toBeNull();
    expect(reads.current).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                    stock resolution through the sole member                */
/* -------------------------------------------------------------------------- */

/**
 * A produto with no variations is a family of one, and the AVAILABLE stock lives
 * on the child (#1398). A picking list someone walks the warehouse with must
 * print that number, not the parent's truthful, useless `0`.
 *
 * ⚠️ The resolution must cost nothing. Every produto on the sheet — line items
 * AND kit components — is already loaded, so no document may be read twice and
 * none may be read that was not read before. That is asserted, not assumed:
 * `reads` counts every `getDoc`.
 */
const prodFamilia = (over: Partial<Produto> = {}): Produto =>
  ({ nome: 'x', paiId: null, filhoUnicoId: null, ...over }) as Produto;

describe('buildStockResolver — a family of one reads its child', () => {
  afterEach(() => {
    reads.current = [];
    docs.current = {};
  });

  it('answers for the PARENT id with the CHILD row', async () => {
    docs.current = {
      'est-c1-dep1': { quantidade: 20, quantidadeReservada: 0, localizacao: 'A-1' },
    };
    const resolver = await buildStockResolver(
      db,
      new Map([['p1', prodFamilia({ filhoUnicoId: 'c1' })]]),
      'dep1',
    );
    // The pedido line names the parent; the sheet prints the child's stock.
    expect(resolver('p1')).toEqual({ disponivel: 20, localizacao: 'A-1' });
    // ⚠️ One read, and it is the CHILD's row — the parent's is never fetched.
    expect(reads.current).toEqual(['est-c1-dep1']);
  });

  it('resolves a KIT COMPONENT that is a family-of-one parent', async () => {
    // The harm #1398 opened on: kit components reading 0 while the stock sits
    // on their children.
    docs.current = {
      'est-comp-child-dep1': { quantidade: 14, quantidadeReservada: 0, localizacao: '' },
    };
    const resolver = await buildStockResolver(
      db,
      new Map([
        ['kit', prodFamilia({ ehKit: true })],
        ['comp', prodFamilia({ filhoUnicoId: 'comp-child' })],
      ]),
      'dep1',
    );
    expect(resolver('comp').disponivel).toBe(14);
  });

  it('leaves a produto that is not a family of one exactly as before', async () => {
    docs.current = { 'est-p1-dep1': { quantidade: 5, quantidadeReservada: 1, localizacao: 'B-2' } };
    const resolver = await buildStockResolver(db, new Map([['p1', prodFamilia()]]), 'dep1');
    expect(resolver('p1')).toEqual({ disponivel: 4, localizacao: 'B-2' });
    expect(reads.current).toEqual(['est-p1-dep1']);
  });

  // ⚠️ A CHILD carrying a stale `filhoUnicoId` must resolve to itself — the
  // `paiId` guard in `ehFamiliaDeUm`. Without it a drifted row would send the
  // picking list to some other produto entirely.
  it('does not follow a stale pointer on a child', async () => {
    docs.current = { 'est-c1-dep1': { quantidade: 7, quantidadeReservada: 0, localizacao: '' } };
    const resolver = await buildStockResolver(
      db,
      new Map([['c1', prodFamilia({ paiId: 'p1', filhoUnicoId: 'algum-outro' })]]),
      'dep1',
    );
    expect(resolver('c1').disponivel).toBe(7);
    expect(reads.current).toEqual(['est-c1-dep1']);
  });

  it('reads one document per distinct target, not per referencing produto', async () => {
    docs.current = { 'est-alvo-dep1': { quantidade: 3, quantidadeReservada: 0, localizacao: '' } };
    const resolver = await buildStockResolver(
      db,
      new Map([
        ['p1', prodFamilia({ filhoUnicoId: 'alvo' })],
        ['alvo', prodFamilia({ paiId: 'p1' })],
      ]),
      'dep1',
    );
    expect(reads.current).toEqual(['est-alvo-dep1']);
    expect(resolver('p1').disponivel).toBe(3);
    expect(resolver('alvo').disponivel).toBe(3);
  });

  it('reads nothing at all without a depósito', async () => {
    const resolver = await buildStockResolver(
      db,
      new Map([['p1', prodFamilia({ filhoUnicoId: 'c1' })]]),
      null,
    );
    expect(reads.current).toEqual([]);
    expect(resolver('p1')).toEqual({ disponivel: null, localizacao: '' });
  });
});

/**
 * ⚠️ `filhoUnicoId` records that the family has exactly ONE child. It says
 * nothing about where the units sit — `upSoleMember` moves them, but that is the
 * Mercado Livre publish path. A produto whose stock was lançado on the parent
 * and never moved still has the number there, and resolving past it printed `-`
 * for units that are on the shelf.
 */
describe('buildStockResolver — the sole member has no row at this depósito', () => {
  afterEach(() => {
    reads.current = [];
    docs.current = {};
  });

  it('falls back to the produto’s OWN row', async () => {
    docs.current = {
      'est-p1-dep1': { quantidade: 12, quantidadeReservada: 0, localizacao: 'C-3' },
    };
    const resolver = await buildStockResolver(
      db,
      new Map([['p1', prodFamilia({ filhoUnicoId: 'c1' })]]),
      'dep1',
    );
    expect(resolver('p1')).toEqual({ disponivel: 12, localizacao: 'C-3' });
    // The child is tried first; the parent's row is the second, anomalous read.
    expect(reads.current).toEqual(['est-c1-dep1', 'est-p1-dep1']);
  });

  // ⚠️ The fallback fires on ABSENCE, not on zero. When both rows exist the sole
  // member answers — the same thing the ERP does for any parent/child split, and
  // the parent's remainder is `residualEstoquePai`'s job.
  it('does NOT fall back when the sole member has a row, even a zero one', async () => {
    docs.current = {
      'est-c1-dep1': { quantidade: 0, quantidadeReservada: 0, localizacao: '' },
      'est-p1-dep1': { quantidade: 12, quantidadeReservada: 0, localizacao: 'C-3' },
    };
    const resolver = await buildStockResolver(
      db,
      new Map([['p1', prodFamilia({ filhoUnicoId: 'c1' })]]),
      'dep1',
    );
    expect(resolver('p1').disponivel).toBe(0);
    expect(reads.current).toEqual(['est-c1-dep1']);
  });

  it('costs no extra read when neither row exists', async () => {
    const resolver = await buildStockResolver(
      db,
      new Map([['p1', prodFamilia({ filhoUnicoId: 'c1' })]]),
      'dep1',
    );
    expect(resolver('p1')).toEqual({ disponivel: null, localizacao: '' });
    // Two reads: the target, then the one fallback. Never more.
    expect(reads.current).toEqual(['est-c1-dep1', 'est-p1-dep1']);
  });

  it('does not fall back for a produto that resolved to itself', async () => {
    const resolver = await buildStockResolver(db, new Map([['p1', prodFamilia()]]), 'dep1');
    expect(resolver('p1').disponivel).toBeNull();
    expect(reads.current).toEqual(['est-p1-dep1']);
  });
});
