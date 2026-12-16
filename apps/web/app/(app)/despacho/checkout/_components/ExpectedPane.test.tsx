import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { rem } from '@mantine/core';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  buildFotoRefsFromArquivoId,
  type EngineProduto,
  type ExpectedItem,
} from '@delfrance/schemas';
import { ProdutoFotoCell } from '@/components/ProdutoFotoCell';

const { getDocMock } = vi.hoisted(() => ({ getDocMock: vi.fn() }));

vi.mock('firebase/firestore', () => ({ getDoc: getDocMock }));
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (path: string | null) => ({
    loading: false,
    data:
      path && path !== 'arquivos/missing'
        ? { data: { url: `https://example.test/${path}.jpg` } }
        : undefined,
  }),
}));
vi.mock('@/lib/data/grupoDeVariacoesCollection', () => ({
  grupoDeVariacoesCollection: {
    docRef: (_db: Firestore, _ctx: object, id: string) => `grupoDeVariacoes/${id}`,
  },
}));
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: (_db: Firestore, _ctx: object, id: string) => `arquivos/${id}` },
}));
vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: { docRef: (_db: Firestore, _ctx: object, id: string) => `produtos/${id}` },
}));

vi.mock('@/components/virtual-rows/useVirtualRows', () => ({
  useVirtualRows: (count: number, _scrollRef: unknown, estimateSize: number) => ({
    rows: Array.from({ length: count }, (_, index) => ({
      index,
      start: index * estimateSize,
      size: estimateSize,
    })),
    totalSize: count * estimateSize,
  }),
}));

import { ExpectedPane, flattenExpected } from './ExpectedPane';

const db = {} as Firestore;
const cover = (id: string, variantePath: string | null = null) => ({
  ...buildFotoRefsFromArquivoId(id),
  variantePath,
  grupoDeVariacoesOuterRef: null,
});

function mockDocs(docs: Record<string, unknown>) {
  getDocMock.mockImplementation((path: string) => Promise.resolve({ data: () => docs[path] }));
}

function renderWithPhotos(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MantineTestProvider>{children}</MantineTestProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => getDocMock.mockReset());

function nonKit(pos: number, concluido: boolean): ExpectedItem {
  return {
    key: `exp-${pos}`,
    pos,
    produtoUid: `p${pos}`,
    nomeDeVenda: `Item ${pos}`,
    sku: `SKU-${pos}`,
    quantidade: 1,
    ehKit: false,
    componentes: null,
    launched: concluido ? 1 : 0,
    concluido,
    error: null,
  };
}

function kit(pos: number): ExpectedItem {
  return {
    key: `exp-${pos}`,
    pos,
    produtoUid: `k${pos}`,
    nomeDeVenda: `Kit ${pos}`,
    sku: `KIT-${pos}`,
    quantidade: 1,
    ehKit: true,
    componentes: [
      { produtoId: 'c1', requiredPerKit: 1, requiredTotal: 1, launchedDirect: 0 },
      { produtoId: 'c2', requiredPerKit: 2, requiredTotal: 2, launchedDirect: 0 },
    ],
    launched: 0,
    concluido: false,
    error: null,
  };
}

describe('flattenExpected', () => {
  it('drops concluded items', () => {
    const rows = flattenExpected([nonKit(0, true), nonKit(1, false)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.item.pos).toBe(1);
  });

  it('flattens a kit into a parent row + one row per component', () => {
    const rows = flattenExpected([kit(0)]);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 1]);
    expect(rows[1]).toMatchObject({ depth: 1, component: { produtoId: 'c1' } });
    expect(rows[2]).toMatchObject({ depth: 1, component: { produtoId: 'c2' } });
  });
});

describe('ExpectedPane', () => {
  const produto = (id: string): EngineProduto => ({
    id,
    nome: `Produto ${id}`,
    sku: `SKU-${id}`,
    ehKit: false,
    componentesKit: null,
    fotos: null,
  });

  function renderPane(
    expected: ExpectedItem[],
    overrides: Record<string, Partial<EngineProduto>> = {},
    onRestoreFocus?: () => void,
  ) {
    const produtos = new Map(
      ['p0', 'p1', 'k0', 'k1', 'c1', 'c2'].map((id) => [
        id,
        { ...produto(id), nome: id.startsWith('k') ? null : `Produto ${id}`, ...overrides[id] },
      ]),
    );
    return renderWithPhotos(
      <ExpectedPane
        db={db}
        expected={expected}
        produtos={produtos}
        onRestoreFocus={onRestoreFocus}
      />,
    );
  }

  it('shows ordered variations below the SKU and shares reads with kit components', async () => {
    const color = 'grupoDeVariacoes/cores/variacoes/azul';
    const size = 'grupoDeVariacoes/tamanhos/variacoes/4';
    mockDocs({
      'grupoDeVariacoes/cores': {
        nome: 'Cor',
        ordem: 2,
        variacoes: [{ id: 'azul', nome: 'Azul' }],
      },
      'grupoDeVariacoes/tamanhos': {
        nome: 'Tamanho',
        ordem: 1,
        variacoes: [{ id: '4', nome: '04' }],
      },
    });
    renderPane([nonKit(0, false), kit(1)], {
      p0: { variacoesUid: [color, size] },
      c1: { variacoesUid: [color, 'grupoDeVariacoes/tamanhos/variacoes/unknown'] },
    });

    const line = await screen.findByText('Tamanho: 04, Cor: Azul');
    expect(line.previousElementSibling).toBe(screen.getByText('SKU-0'));
    expect((await screen.findByText('Cor: Azul')).previousElementSibling).toBe(
      screen.getByText('SKU-c1'),
    );
    expect(getDocMock).toHaveBeenCalledTimes(2);
  });

  it('wraps long values without a SKU and omits unresolved or absent variations', async () => {
    const value = 'Azul'.repeat(50);
    mockDocs({
      'grupoDeVariacoes/cores': { nome: 'Cor', ordem: 1, variacoes: [{ id: 'azul', nome: value }] },
    });
    renderPane([{ ...nonKit(0, false), sku: null }, nonKit(1, false), kit(2)], {
      p0: { variacoesUid: ['grupoDeVariacoes/cores/variacoes/azul'] },
      p1: { variacoesUid: ['invalid', 'grupoDeVariacoes/missing/variacoes/x'] },
    });

    const line = await screen.findByText(`Cor: ${value}`);
    expect(line.style.overflowWrap).toBe('anywhere');
    expect(screen.getByText('SKU-1').nextElementSibling).toBeNull();
    expect(screen.getByText('SKU-c2').nextElementSibling).toBeNull();
    expect(getDocMock).toHaveBeenCalledTimes(2);
  });

  it('renders kit component rows and hides completed items', () => {
    const { container } = renderPane([nonKit(0, true), kit(1)]);
    const text = container.textContent ?? '';
    expect(text).not.toContain('Item 0'); // completed → hidden
    expect(text).toContain('Kit 1');
    expect(text).toContain('Produto c1'); // component row
    expect(text).toContain('Produto c2');
  });

  it('shows the all-done message when nothing remains', () => {
    const { container } = renderPane([nonKit(0, true)]);
    expect(container.textContent).toContain('Todos os produtos já foram lançados');
  });

  it('shows the parent cover for a kit, a matching parent photo for its component, and a placeholder for a family without photos', async () => {
    const white = 'grupoDeVariacoes/CORES/variacoes/branco';
    const blue = 'grupoDeVariacoes/CORES/variacoes/azul';
    mockDocs({
      'produtos/family': { fotos: [cover('family'), cover('blue', blue), cover('white', white)] },
      'produtos/empty-family': { fotos: [] },
      'arquivos/family_200': { url: 'https://example.test/family.jpg' },
      'arquivos/white_200': { url: 'https://example.test/white.jpg' },
    });

    renderPane([kit(0)], {
      k0: { nome: 'Produto kit', paiId: 'family' },
      c1: { paiId: 'family', variacoesUid: [white] },
      c2: { paiId: 'empty-family' },
    });

    const kitImage = await screen.findByRole('img', { name: 'Produto kit' });
    const componentImage = await screen.findByRole('img', { name: 'Produto c1' });
    const placeholder = await screen.findByRole('img', { name: 'Sem foto' });

    expect(kitImage.getAttribute('src')).toBe('https://example.test/family.jpg');
    expect(kitImage.style.width).toBe(rem(93));
    expect(kitImage.style.height).toBe(rem(93));
    expect(componentImage.getAttribute('src')).toBe('https://example.test/white.jpg');
    expect(componentImage.style.width).toBe(rem(78));
    expect(componentImage.style.height).toBe(rem(78));
    expect(placeholder.style.width).toBe(rem(78));
    expect(placeholder.style.height).toBe(rem(78));
    expect(placeholder.closest('button')).toBeNull();
    fireEvent.click(kitImage);
    expect(screen.getByAltText('Foto 1').getAttribute('src')).toBe(
      'https://example.test/arquivos/family.jpg',
    );
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(componentImage);
    expect(screen.getByAltText('Foto 1').getAttribute('src')).toBe(
      'https://example.test/arquivos/white.jpg',
    );
    expect(getDocMock.mock.calls.filter(([path]) => path === 'produtos/family')).toHaveLength(1);
    expect(getDocMock).not.toHaveBeenCalledWith('arquivos/blue_200');
  });

  it('opens a single original and restores scanner focus on Escape', async () => {
    mockDocs({ 'arquivos/own_200': { url: 'https://example.test/thumb.jpg' } });
    const scanner = document.createElement('input');
    document.body.append(scanner);
    try {
      renderPane([nonKit(0, false)], { p0: { fotos: [cover('own')] } }, () => scanner.focus());
      const button = await screen.findByRole('button', { name: 'Ampliar foto de Produto p0' });
      button.focus();
      fireEvent.click(button);
      expect(screen.getByAltText('Foto 1').getAttribute('src')).toBe(
        'https://example.test/arquivos/own.jpg',
      );
      expect(screen.queryByRole('button', { name: 'Próxima foto' })).toBeNull();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(scanner));
    } finally {
      scanner.remove();
    }
  });

  it('shows the unavailable state if only the thumbnail exists', async () => {
    mockDocs({ 'arquivos/missing_200': { url: 'https://example.test/thumb.jpg' } });
    renderPane([nonKit(0, false)], { p0: { fotos: [cover('missing')] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ampliar foto de Produto p0' }));
    expect(screen.getByRole('img', { name: 'Foto indisponível' })).toBeTruthy();
  });

  it('uses the variant’s own cover and skips missing thumbnails', async () => {
    mockDocs({
      'arquivos/own_400': { url: ' ' },
      'arquivos/own': { url: 'https://example.test/own.jpg' },
    });
    renderWithPhotos(
      <ProdutoFotoCell
        db={db}
        produto={{ fotos: [cover('own')], paiId: 'family' }}
        alt="Produto"
      />,
    );

    const image = await screen.findByRole('img', { name: 'Produto' });
    expect(image.getAttribute('src')).toBe('https://example.test/own.jpg');
    expect(image.style.width).toBe(rem(40));
    expect(image.closest('button')).toBeNull();
    expect(getDocMock.mock.calls).toEqual([
      ['arquivos/own_200'],
      ['arquivos/own_400'],
      ['arquivos/own'],
    ]);
  });

  it('tries the next size when the image fails to load and shows a placeholder when all fail', async () => {
    mockDocs({
      'arquivos/own_200': { url: 'https://example.test/200.jpg' },
      'arquivos/own_400': { url: 'https://example.test/400.jpg' },
      'arquivos/own': { url: 'https://example.test/original.jpg' },
    });
    renderWithPhotos(<ProdutoFotoCell db={db} produto={{ fotos: [cover('own')] }} alt="Produto" />);

    for (const filename of ['200.jpg', '400.jpg', 'original.jpg']) {
      const src = `https://example.test/${filename}`;
      const image = await waitFor(() => {
        const current = screen.getByRole('img', { name: 'Produto' });
        expect(current.getAttribute('src')).toBe(src);
        return current;
      });
      fireEvent.error(image);
    }

    expect(await screen.findByRole('img', { name: 'Sem foto' })).toBeTruthy();
    expect(getDocMock.mock.calls).toEqual([
      ['arquivos/own_200'],
      ['arquivos/own_400'],
      ['arquivos/own'],
    ]);
  });
});
