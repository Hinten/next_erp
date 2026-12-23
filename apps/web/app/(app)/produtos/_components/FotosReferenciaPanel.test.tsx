import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { FormProvider, useForm, useWatch } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import {
  buildFotoRefsFromArquivoId,
  type Foto,
  type FotoReferencia,
  FOTOS_REFERENCIA_POR_PAGINA,
  ORIGEM_FOTO_REFERENCIA,
} from '@delfrance/schemas';
import {
  createTransactionDocuments,
  ObjectViewTransactionDocumentsProvider,
} from '@delfrance/ui/src/object/ObjectViewTransactionDocuments';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  queries: [] as unknown[],
  thumbs: vi.fn(),
  rows: [] as unknown[],
  fromCache: false,
  podeExcluir: true,
}));

vi.mock('@delfrance/data/hooks', async (actual) => ({
  ...(await actual<typeof import('@delfrance/data/hooks')>()),
  useSnapshot: (query: { limit: number } | null) => {
    if (query) h.queries.push(query);
    return {
      data: query ? h.rows.slice(0, query.limit) : undefined,
      loading: false,
      error: undefined,
      fromCache: h.fromCache,
      hasPendingWrites: false,
    };
  },
  useDocSnapshot: () => ({ data: undefined, loading: false, error: undefined }),
}));
vi.mock('@delfrance/data', async (actual) => ({
  ...(await actual<typeof import('@delfrance/data')>()),
  buildQuery: (_ref: unknown, [, limite]: [unknown, number]) => ({ limit: limite }),
  orderByField: () => null,
  limit: (n: number) => n,
}));
vi.mock('@delfrance/storage', () => ({ arquivoCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/data/fotoReferenciaCollection', () => ({
  fotoReferenciaCollection: { ref: () => ({}), docRef: () => ({}) },
}));
vi.mock('@/lib/auth', () => ({
  usePermission: () => ({ allowed: h.podeExcluir, loading: false }),
}));
vi.mock('@/lib/produtos/fotoCapa', async (actual) => ({
  ...(await actual<typeof import('@/lib/produtos/fotoCapa')>()),
  useProdutoFotoUrl: (_db: unknown, ids: string[]) => {
    h.thumbs(ids);
    const semArquivo = ids.some((id) => id.startsWith('sumiu'));
    return {
      photo: semArquivo ? null : { id: ids[0], url: `https://cdn/${ids[0]}` },
      resolved: true,
    };
  },
}));

import { FotosReferenciaPanel } from './FotosReferenciaPanel';

const foto = (id: string): Foto => ({
  ...buildFotoRefsFromArquivoId(id),
  grupoDeVariacoesOuterRef: null,
  variantePath: null,
});
const linha = (id: string) => ({
  id,
  path: `produtos/p1/fotosReferencia/${id}`,
  data: {
    ...foto(id),
    arquivadaEm: 1_700_000_000_000_000,
    origem: ORIGEM_FOTO_REFERENCIA.mcp,
    propostaId: null,
  } satisfies FotoReferencia,
});

let documentos = createTransactionDocuments();

function Estado() {
  const values: unknown = useWatch();
  return <output data-testid="form">{JSON.stringify(values)}</output>;
}
function Tela({ fotos, disabled }: { fotos: Foto[]; disabled?: boolean }) {
  const form = useForm<{ fotos: Foto[]; variacoesUid: string[]; refs: string[] | null }>({
    defaultValues: { fotos, variacoesUid: [], refs: null },
  });
  const refs = useWatch({ control: form.control, name: 'refs' });
  return (
    <FormProvider {...form}>
      <ObjectViewTransactionDocumentsProvider value={documentos}>
        <FotosReferenciaPanel
          db={{} as Firestore}
          produtoId="p1"
          grupos={[]}
          value={refs}
          onChange={(next) => form.setValue('refs', next, { shouldDirty: true })}
          disabled={disabled}
        />
      </ObjectViewTransactionDocumentsProvider>
      <Estado />
    </FormProvider>
  );
}
const montar = (fotos: Foto[] = [], disabled = false) =>
  render(
    <MantineTestProvider>
      <Tela fotos={fotos} disabled={disabled} />
    </MantineTestProvider>,
  );
const abrir = () => fireEvent.click(screen.getByRole('button', { name: /Fotos de referência/ }));
const form = () =>
  JSON.parse(screen.getByTestId('form').textContent) as { fotos: Foto[]; refs: string[] | null };

beforeEach(() => {
  h.queries.length = 0;
  h.thumbs.mockClear();
  documentos = createTransactionDocuments();
  h.rows = [linha('a')];
  h.fromCache = false;
  h.podeExcluir = true;
});

describe('FotosReferenciaPanel', () => {
  it('reads nothing until it is opened, and stops listening when closed', () => {
    montar();
    expect(h.queries).toEqual([]);
    expect(h.thumbs).not.toHaveBeenCalled();
    abrir();
    expect(h.queries.length).toBeGreaterThan(0);
    expect(screen.getByAltText('Foto de referência').getAttribute('loading')).toBe('lazy');
    const lidas = h.queries.length;
    abrir();
    expect(screen.queryByAltText('Foto de referência')).toBeNull();
    expect(h.queries).toHaveLength(lidas);
  });

  it('shows one page at a time', () => {
    h.rows = Array.from({ length: FOTOS_REFERENCIA_POR_PAGINA + 2 }, (_, i) => linha(`f${i}`));
    montar();
    abrir();
    expect(screen.getAllByAltText('Foto de referência')).toHaveLength(FOTOS_REFERENCIA_POR_PAGINA);
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect(screen.getAllByAltText('Foto de referência')).toHaveLength(h.rows.length);
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
  });

  it('restores into the form gallery, without the reference fields, and offers it once', () => {
    montar([foto('b')]);
    abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Restaurar' }));
    expect(form().fotos).toEqual([foto('b'), foto('a')]);
    expect(screen.getByText('Na galeria')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Restaurar' })).toBeNull();
  });

  it('does not restore a photo whose file is gone', () => {
    h.rows = [linha('sumiu')];
    montar();
    abrir();
    expect(screen.getByText('Foto indisponível')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Restaurar' }).disabled).toBe(
      true,
    );
  });

  it('stages a deletion against the version on screen, and undoes it', () => {
    montar();
    abrir();
    fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    expect(form().refs).toEqual(['a']);
    expect(documentos.getBaseline(linha('a').path)).toEqual(linha('a').data);
    const card = within(screen.getByRole('group', { name: 'Foto de referência 1' }));
    expect(card.getByText('Será excluída')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Desfazer exclusão' }));
    expect(form().refs).toBeNull();
  });

  it('stages a photo archived again against its new version, not the one staged before', () => {
    const { path, data } = linha('a');
    const deNovo = (arquivadaEm: number) => ({ ...linha('a'), data: { ...data, arquivadaEm } });
    const tela = montar();
    const mostrar = (row: ReturnType<typeof linha>) => {
      h.rows = [row];
      tela.rerender(
        <MantineTestProvider>
          <Tela fotos={[]} />
        </MantineTestProvider>,
      );
    };
    const excluir = () => fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    const desfazer = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Desfazer exclusão' }));
    abrir();

    // Staged, undone, archived again elsewhere: the old version would raise a false conflict.
    excluir();
    desfazer();
    const segunda = deNovo(data.arquivadaEm + 1);
    mostrar(segunda);
    excluir();
    expect(documentos.getBaseline(path)).toEqual(segunda.data);
    desfazer();

    // Deleted by a save that kept the editor open, then archived again: with the
    // save's `null` baseline the new deletion would be dropped as "already gone".
    act(() => documentos.rebase(path, null));
    const terceira = deNovo(data.arquivadaEm + 2);
    mostrar(terceira);
    excluir();
    expect(documentos.getBaseline(path)).toEqual(terceira.data);
  });

  it('stages no deletion from a cache copy, without the permission, or on a read-only screen', () => {
    h.fromCache = true;
    const cache = montar();
    abrir();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Excluir' }).disabled).toBe(true);
    cache.unmount();

    h.fromCache = false;
    h.podeExcluir = false;
    const semPermissao = montar();
    abrir();
    expect(screen.queryByRole('button', { name: 'Excluir' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Restaurar' })).toBeTruthy();
    semPermissao.unmount();

    h.podeExcluir = true;
    montar([], true);
    abrir();
    expect(screen.queryByRole('button', { name: 'Excluir' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restaurar' })).toBeNull();
  });
});
