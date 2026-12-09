import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { OccEngine, type OccTransaction } from '@delfrance/data/testing';
import type { CollectionHandle } from '@delfrance/data';
import { ObjectView } from '@delfrance/ui';
import { produtoSchema } from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { PRODUTO_TRANSIENT_FIELDS, produtoObjectViewSchema } from './produtoFields';

/**
 * Saving ONE unrelated field of a produto that carries media, through the REAL
 * `ObjectView` + `saveRecord` and the schema the produto form validates with.
 *
 * `ObjectView` resolves the WHOLE form, so a stored media ref the schema refuses
 * blocks every save of that produto. The migrated corpus stores every media ref
 * as `documents/arquivos/<id>`.
 *
 * Doubled are only the I/O edges: the doc-snapshot hook and `runTransaction`.
 * Every field but `nome` is excluded from the render, never from the schema.
 */

const PATH = 'produtos/p1';
type Doc = Record<string, unknown>;

const h = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  occ: null as unknown as import('@delfrance/data/testing').OccEngine,
  patches: [] as Record<string, unknown>[],
  snap: null as unknown,
}));

vi.mock('firebase/firestore', async (importActual) => ({
  ...(await importActual<typeof import('firebase/firestore')>()),
  runTransaction: (_db: unknown, fn: (tx: OccTransaction) => Promise<unknown>) =>
    h.occ.runTransaction(fn),
}));
vi.mock('@delfrance/data/hooks', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: () => h.snap,
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

/** The converter's read: the parsed doc, or the raw one when the parse fails (`parseSoftRead`). */
function lerComoOConversor(raw: Doc): Doc {
  const r = produtoSchema.safeParse(raw);
  return (r.success ? r.data : raw) as Doc;
}

const colecao = {
  resolvePath: () => 'produtos',
  ref: () => ({}),
  docRef: () => ({
    path: PATH,
    id: 'p1',
    get: async () => ({
      exists: () => h.docs.has(PATH),
      data: () => lerComoOConversor(structuredClone(h.docs.get(PATH)!)),
      get: (campo: string) => structuredClone(h.docs.get(PATH)?.[campo]),
    }),
  }),
  converter: {},
  merge: vi.fn(),
} as unknown as CollectionHandle<typeof produtoSchema>;

const SO_O_NOME = Object.keys(produtoObjectViewSchema.shape).filter((campo) => campo !== 'nome');

/** A produto with one of each media kind, its refs spelled by `ref`. */
function produtoComMidia(ref: (id: string) => string): Doc {
  return {
    ...produtoSchema.parse({ nome: 'Camiseta', sku: 'CAM-1' }),
    fotos: [
      {
        arquivoOuterRef: ref('p1_foto'),
        arquivo200pxOuterRef: ref('p1_foto_200'),
        arquivo400pxOuterRef: ref('p1_foto_400'),
        arquivoJpegOuterRef: ref('p1_foto_jpeg'),
        grupoDeVariacoesOuterRef: null,
        variantePath: null,
      },
    ],
    videos: [{ arquivoOuterRef: ref('p1_video') }],
    anexos: [{ arquivoOuterRef: ref('p1_anexo') }],
  };
}

async function salvarComNome(doc: Doc, nome: string) {
  h.docs.set(PATH, structuredClone(doc));
  h.snap = {
    data: { id: 'p1', data: lerComoOConversor(structuredClone(doc)) },
    loading: false,
    error: undefined,
    fromCache: false,
  };
  render(
    <MantineTestProvider>
      <ObjectView
        schema={produtoObjectViewSchema}
        collection={colecao}
        db={{} as never}
        currentUserUid="u1"
        recordId="p1"
        excludedFields={SO_O_NOME}
        transientFields={PRODUTO_TRANSIENT_FIELDS}
      />
    </MantineTestProvider>,
  );
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox', { name: /^nome/i }), { target: { value: nome } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  h.docs.clear();
  h.patches.length = 0;
  h.occ = new OccEngine({
    applyWrite: (_kind, path, data) => {
      h.patches.push(structuredClone(data));
      h.docs.set(path, { ...h.docs.get(path), ...structuredClone(data) });
    },
  });
});

describe('editing a produto that carries media', () => {
  it('saves an unrelated field when every media ref is `documents/arquivos/<id>`', async () => {
    const doc = produtoComMidia((id) => `documents/arquivos/${id}`);
    await salvarComNome(doc, 'Camiseta azul');

    expect(h.patches).toHaveLength(1);
    expect(h.patches[0]).toMatchObject({ nome: 'Camiseta azul' });
    // Only `nome` was edited: the media arrays are neither rewritten nor touched.
    for (const campo of ['fotos', 'videos', 'anexos']) {
      expect(h.patches[0]).not.toHaveProperty(campo);
      expect(h.docs.get(PATH)![campo]).toEqual(doc[campo]);
    }
  });

  it('NEAR-MISS: a bare `arquivos/<id>` ref is refused — one stored form, not two', async () => {
    await salvarComNome(
      produtoComMidia((id) => `arquivos/${id}`),
      'Camiseta azul',
    );
    expect(h.patches).toEqual([]);
  });
});
