import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { CollectionHandle } from '@delfrance/data';
import {
  produtoExtraDataSchema,
  type ImpostoProduto,
  type ImpostoCategoria,
  type ProdutoExtraData,
} from '@delfrance/schemas';
import { ObjectView, type FieldConfig } from '@delfrance/ui';
import {
  createTransactionDocuments,
  ObjectViewTransactionDocumentsProvider,
} from '@delfrance/ui/src/object/ObjectViewTransactionDocuments';

const h = vi.hoisted(() => ({
  operations: {
    current: {
      data: [{ id: 'venda', data: { nome: 'Venda', padrao: true, ativo: true } }],
      loading: false,
      fromCache: false,
      hasPendingWrites: false,
    },
  },
  taxes: {
    current: {
      data: [] as { id: string; data: Record<string, unknown> }[],
      loading: false,
      fromCache: false,
      hasPendingWrites: false,
    },
  },
  target: {
    current: {
      data: null as { id: string; data: Record<string, unknown> } | null,
      loading: false,
      fromCache: true,
      hasPendingWrites: false,
    },
  },
}));
vi.mock('@delfrance/data', async (original) => ({
  ...(await original<typeof import('@delfrance/data')>()),
  buildQuery: (base: unknown) => base,
  orderByField: () => null,
  limit: () => null,
}));
vi.mock('@delfrance/data/hooks', async (original) => ({
  ...(await original<typeof import('@delfrance/data/hooks')>()),
  useSnapshot: (ref: { kind?: string } | null) =>
    ref?.kind === 'operations' ? h.operations.current : h.taxes.current,
  useDocSnapshot: (ref: { path: string } | null) => {
    if (!ref) return { data: undefined, loading: false };
    if (ref.path === 'produtos/p1') {
      return {
        data: { id: 'p1', data: { nome: 'Produto salvo' } },
        loading: false,
        fromCache: false,
      };
    }
    return { ...h.target.current, documentPath: ref.path };
  },
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/data/operacaoCollection', () => ({
  operacaoCollection: { ref: () => ({ kind: 'operations' }) },
}));
vi.mock('@/lib/data/impostoProdutoCollection', () => ({
  impostoProdutoCollection: {
    ref: () => ({ kind: 'taxes' }),
    docRef: (_db: unknown, ctx: { produtoId: string }, id: string) => ({
      path: 'produtos/' + ctx.produtoId + '/imposto/' + id,
      id,
    }),
  },
}));
vi.mock('@/lib/data/impostoCategoriaCollection', () => ({
  impostoCategoriaCollection: {
    ref: () => ({ kind: 'taxes' }),
    docRef: (_db: unknown, ctx: { categoriaId: string }, id: string) => ({
      path: 'categorias/' + ctx.categoriaId + '/imposto/' + id,
      id,
    }),
  },
}));
vi.mock('@/lib/data/produtoExtraDataCollection', () => ({
  produtoExtraDataCollection: {
    docRef: () => ({ path: 'produtos/p1/extraData/singleton', id: 'singleton' }),
  },
}));
vi.mock('@/components/imposto', () => ({
  OperacoesComProblemas: () => null,
  ImpostoConfigEditor: ({
    value,
    onChange,
    disabled,
  }: {
    value: { cfop?: string | null };
    onChange: (next: unknown) => void;
    disabled?: boolean;
  }) => (
    <label>
      CFOP
      <input
        disabled={disabled}
        value={value.cfop ?? ''}
        onChange={(e) => onChange({ cfop: e.target.value })}
      />
    </label>
  ),
}));
import { ImpostoManager } from '@/app/(app)/produtos/_components/ImpostoManager';
import { CategoriaImpostoManager } from '@/app/(app)/categorias/_components/CategoriaImpostoManager';
import { ExtraDataManager } from '@/app/(app)/produtos/_components/ExtraDataManager';

beforeEach(() => {
  h.operations.current.fromCache = false;
  h.taxes.current = { data: [], loading: false, fromCache: false, hasPendingWrites: false };
  h.target.current = { data: null, loading: false, fromCache: true, hasPendingWrites: false };
});

for (const kind of ['product', 'category'] as const) {
  describe(kind + ' tax baseline seeding', () => {
    function Host() {
      const [product, setProduct] = useState<ImpostoProduto[] | null>(null);
      const [category, setCategory] = useState<ImpostoCategoria[] | null>(null);
      return kind === 'product' ? (
        <ImpostoManager produtoId="p1" db={{} as never} value={product} onChange={setProduct} />
      ) : (
        <CategoriaImpostoManager
          categoriaId="c1"
          db={{} as never}
          value={category}
          onChange={setCategory}
        />
      );
    }
    const path = kind === 'product' ? 'produtos/p1/imposto/venda' : 'categorias/c1/imposto/venda';
    function tree(documents: ReturnType<typeof createTransactionDocuments>) {
      return (
        <MantineTestProvider>
          <ObjectViewTransactionDocumentsProvider value={documents}>
            <Host />
          </ObjectViewTransactionDocumentsProvider>
        </MantineTestProvider>
      );
    }
    it('keeps an omitted row disabled until a direct server snapshot confirms absence', async () => {
      const documents = createTransactionDocuments();
      const view = render(tree(documents));
      expect((screen.getByLabelText('CFOP') as HTMLInputElement).disabled).toBe(true);
      expect(documents.getBaseline(path)).toBeUndefined();
      h.target.current.fromCache = false;
      await act(async () => {
        view.rerender(tree(documents));
      });
      expect(documents.getBaseline(path)).toBeNull();
      expect((screen.getByLabelText('CFOP') as HTMLInputElement).disabled).toBe(false);
      fireEvent.change(screen.getByLabelText('CFOP'), { target: { value: '5102' } });
      h.target.current.data = { id: 'venda', data: { cfop: '6102' } };
      await act(async () => {
        view.rerender(tree(documents));
      });
      expect((screen.getByLabelText('CFOP') as HTMLInputElement).value).toBe('5102');
      expect(documents.getBaseline(path)).toBeNull();
    });
    it('loads a real document omitted from the bounded query before enabling edits', async () => {
      const documents = createTransactionDocuments();
      const view = render(tree(documents));
      h.target.current = {
        data: { id: 'venda', data: { cfop: '6102' } },
        loading: false,
        fromCache: false,
        hasPendingWrites: false,
      };
      await act(async () => {
        view.rerender(tree(documents));
      });
      expect((screen.getByLabelText('CFOP') as HTMLInputElement).value).toBe('6102');
      expect(documents.getBaseline(path)).toEqual({ cfop: '6102' });
    });
  });
}

describe('extraData baseline seeding', () => {
  function Host() {
    const [value, setValue] = useState<ProdutoExtraData | null>(null);
    return <ExtraDataManager produtoId="p1" db={{} as never} value={value} onChange={setValue} />;
  }
  const path = 'produtos/p1/extraData/singleton';
  function tree(documents: ReturnType<typeof createTransactionDocuments>) {
    return (
      <MantineTestProvider>
        <ObjectViewTransactionDocumentsProvider value={documents}>
          <Host />
        </ObjectViewTransactionDocumentsProvider>
      </MantineTestProvider>
    );
  }
  it('does not seed from cache or pending writes, then freezes the displayed server version', async () => {
    const documents = createTransactionDocuments();
    h.target.current.loading = true;
    const view = render(tree(documents));
    expect(screen.getByRole('status').textContent).toBe('Carregando descrição…');
    expect(screen.queryByLabelText('Descrição')).toBeNull();

    h.target.current.loading = false;
    h.target.current.data = { id: 'singleton', data: { descricao: 'Cached' } };
    view.rerender(tree(documents));
    expect(screen.getByRole('status').textContent).toBe('Carregando descrição…');
    expect(documents.getBaseline(path)).toBeUndefined();

    h.target.current = {
      data: { id: 'singleton', data: { descricao: 'Server' } },
      loading: false,
      fromCache: false,
      hasPendingWrites: true,
    };
    await act(async () => {
      view.rerender(tree(documents));
    });
    expect(screen.getByRole('status').textContent).toBe('Carregando descrição…');
    expect(documents.getBaseline(path)).toBeUndefined();
    h.target.current.hasPendingWrites = false;
    await act(async () => {
      view.rerender(tree(documents));
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByLabelText('Descrição') as HTMLTextAreaElement).value).toBe('Server');
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Local' } });

    h.target.current.loading = true;
    view.rerender(tree(documents));
    expect(screen.queryByRole('status')).toBeNull();
    expect((screen.getByLabelText('Descrição') as HTMLTextAreaElement).value).toBe('Local');

    h.target.current.loading = false;
    h.target.current.data = { id: 'singleton', data: { descricao: 'Remote' } };
    await act(async () => {
      view.rerender(tree(documents));
    });
    expect((screen.getByLabelText('Descrição') as HTMLTextAreaElement).value).toBe('Local');
    expect(documents.getBaseline(path)).toEqual({ descricao: 'Server' });
  });

  it('shows an editable blank description after the server confirms the document is absent', () => {
    const documents = createTransactionDocuments();
    const view = render(tree(documents));
    expect(screen.getByRole('status').textContent).toBe('Carregando descrição…');

    h.target.current.fromCache = false;
    view.rerender(tree(documents));

    const description = screen.getByLabelText<HTMLTextAreaElement>('Descrição');
    expect(screen.queryByRole('status')).toBeNull();
    expect(description.value).toBe('');
    expect(description.disabled).toBe(false);
    expect(documents.getBaseline(path)).toBeNull();
  });
});

describe('product description navigation guard', () => {
  const schema = z.object({
    nome: z.string().describe('Nome'),
    extraData: produtoExtraDataSchema.nullable().default(null),
  });
  const collection: CollectionHandle<typeof schema> = {
    resolvePath: () => 'produtos',
    ref: () => ({}) as never,
    docRef: () => ({ path: 'produtos/p1' }) as never,
    converter: {} as never,
    merge: () => Promise.resolve(),
  };
  const db = {} as never;
  const fields: Record<string, FieldConfig> = {
    nome: { section: 'Dados' },
    extraData: {
      section: 'Descrição',
      renderInput: ({ value, onChange }) => (
        <ExtraDataManager
          produtoId="p1"
          db={db}
          value={(value as ProdutoExtraData | null) ?? null}
          onChange={onChange}
        />
      ),
    },
  };

  afterEach(() => vi.restoreAllMocks());

  function renderEditor() {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const navigate = vi.fn();
    const tree = () => (
      <MantineTestProvider>
        <ObjectView
          db={db}
          schema={schema}
          collection={collection}
          recordId="p1"
          currentUserUid="u1"
          sections={['Dados', 'Descrição']}
          transientFields={['extraData']}
          fields={fields}
        />
        <Link
          href="/produtos"
          onClick={(event) => {
            event.preventDefault();
            navigate();
          }}
        >
          Cancelar
        </Link>
      </MantineTestProvider>
    );
    const view = render(tree());
    return {
      confirm,
      navigate,
      openDescription(data: Record<string, unknown> | null) {
        fireEvent.click(screen.getByRole('tab', { name: 'Descrição' }));
        h.target.current = {
          data: data ? { id: 'singleton', data } : null,
          loading: false,
          fromCache: false,
          hasPendingWrites: false,
        };
        view.rerender(tree());
        return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Descrição', exact: true });
      },
      cancel: () => fireEvent.click(screen.getByRole('link', { name: 'Cancelar' })),
    };
  }

  it('warns only while the saved description has been edited', () => {
    const editor = renderEditor();
    const description = editor.openDescription({ descricao: 'Descrição salva' });
    expect(description.value).toBe('Descrição salva');

    editor.cancel();
    expect(editor.confirm).not.toHaveBeenCalled();
    expect(editor.navigate).toHaveBeenCalledTimes(1);

    fireEvent.change(description, { target: { value: 'Descrição alterada' } });
    editor.cancel();
    expect(editor.confirm).toHaveBeenCalledTimes(1);
    expect(editor.navigate).toHaveBeenCalledTimes(1);

    fireEvent.change(description, { target: { value: 'Descrição salva' } });
    editor.cancel();
    expect(editor.confirm).toHaveBeenCalledTimes(1);
    expect(editor.navigate).toHaveBeenCalledTimes(2);
  });

  it('allows navigation after the server confirms there is no description', () => {
    const editor = renderEditor();
    expect(editor.openDescription(null).value).toBe('');

    editor.cancel();
    expect(editor.confirm).not.toHaveBeenCalled();
    expect(editor.navigate).toHaveBeenCalledOnce();
  });

  it('preserves another field’s edit and warning when the description loads', () => {
    const editor = renderEditor();
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome' }), {
      target: { value: 'Nome alterado' },
    });
    expect(editor.openDescription({ descricao: 'Descrição salva' }).value).toBe('Descrição salva');

    editor.cancel();
    expect(editor.confirm).toHaveBeenCalledOnce();
    expect(editor.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Dados' }));
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Nome' }).value).toBe(
      'Nome alterado',
    );
  });
});
