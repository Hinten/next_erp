import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  buildFotoRefsFromArquivoId,
  incidenteSchema,
  itemDoPedidoSchema,
  type Pedido,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { PedidoSingleRowDetails } from './PedidoSingleRowDetails';

const { getDoc, snapshot } = vi.hoisted(() => ({ getDoc: vi.fn(), snapshot: vi.fn() }));
vi.mock('firebase/firestore', () => ({ getDoc }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@delfrance/data/hooks', () => ({ useSnapshot: snapshot }));
vi.mock('@/lib/data/incidenteCollection', () => ({
  incidenteCollection: { ref: (_db: unknown, { pedidoId }: { pedidoId: string }) => pedidoId },
}));
vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: { docRef: (_db: unknown, _ctx: object, id: string) => `produtos/${id}` },
}));
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: (_db: unknown, _ctx: object, id: string) => `arquivos/${id}` },
}));

function show(itens: Pedido['itens'] = {}, observacoesInternas: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <PedidoSingleRowDetails pedidoId="p1" pedido={{ itens, observacoesInternas }} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

const item = itemDoPedidoSchema.parse({
  nomeDeVenda: 'Peça',
  quantidade: 1.5,
  precoDeVenda: 12,
  descontoUnitario: 2,
});

describe('PedidoSingleRowDetails', () => {
  beforeEach(() => {
    snapshot.mockReset().mockReturnValue({ data: [] });
    getDoc.mockReset();
  });

  it('orders lines, shares product and photo lookups across legacy references and preserves sale prices', async () => {
    const docs: Record<string, unknown> = {
      'produtos/p2': { nome: 'Camisa', sku: 'AZ-01', fotos: [buildFotoRefsFromArquivoId('capa')] },
      'arquivos/capa_200': { url: 'https://example.test/capa.jpg' },
    };
    getDoc.mockImplementation((path: string) => Promise.resolve({ data: () => docs[path] }));
    show(
      {
        p2: [
          { ...item, ordem: 3, produtoUid: 'produtos/p2' },
          { ...item, ordem: 1 },
        ],
        NONE: [{ ...item, ordem: 2, sku: 'EXTERNO' }],
      },
      'Conferir tamanho\nEnviar hoje',
    );
    const fotos = await screen.findAllByRole('img', { name: 'Camisa' });
    expect(fotos).toHaveLength(2);
    expect(fotos[0]?.getAttribute('src')).toBe('https://example.test/capa.jpg');
    expect(getDoc.mock.calls).toEqual([['produtos/p2'], ['arquivos/capa_200']]);
    const rows = screen.getAllByRole('article');
    const first = within(rows[0]!);
    expect(first.getByRole('link', { name: 'Camisa' }).getAttribute('href')).toBe(
      '/produtos/p2/editar',
    );
    expect(first.getByText('SKU AZ-01')).toBeTruthy();
    expect(first.getByText('1,5')).toBeTruthy();
    expect(first.getByText(/R\$\s*10,00/)).toBeTruthy();
    expect(first.getByText(/R\$\s*15,00/)).toBeTruthy();
    expect(within(rows[1]!).getByText('SKU EXTERNO')).toBeTruthy();
    expect(within(rows[1]!).getByRole('img', { name: 'Sem foto' })).toBeTruthy();
    expect(screen.getByText(/Conferir tamanho/).textContent).toBe('Conferir tamanho\nEnviar hoje');
    expect(screen.queryByText('Incidentes e reclamações')).toBeNull();
  });

  it('retains the sale details when product and incident reads fail', async () => {
    snapshot.mockReturnValue({ error: new Error('denied') });
    getDoc.mockRejectedValue(new Error('denied'));
    show({ p2: [item] }, '  ');
    expect(await screen.findByText(/Não foi possível carregar o produto/)).toBeTruthy();
    expect(screen.getByText('Peça')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Sem foto' })).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/Não foi possível carregar os incidentes/)).toBeTruthy();
    expect(screen.queryByText('Observações internas')).toBeNull();
  });

  it('sorts incidents oldest first with undated ones last and keeps the marketplace status distinct from a local resolution', () => {
    const resolucao = { tipo: 1, data: 1_740_000_000_000_000, valor: 9.5 };
    snapshot.mockReturnValue({
      data: [
        { id: 'unknown', data: incidenteSchema.parse({ tipo: 'o' }) },
        {
          id: 'later',
          data: incidenteSchema.parse({ timestamp: 1_730_000_000_000_000, tipo: 't', resolucao }),
        },
        {
          id: 'first',
          data: incidenteSchema.parse({
            timestamp: 1_700_000_000_000_000,
            origem: 2,
            tipo: 'mediations',
            motivoDoIncidente: 'Atraso',
            comentarios: 'Verificar envio',
            claimStatus: 'opened',
            claimStage: 'dispute',
            resolucao,
          }),
        },
      ],
    });
    show();
    expect(snapshot).toHaveBeenCalledWith('p1');
    const rows = screen.getAllByRole('article');
    expect(rows[0]?.textContent).toContain('Pedido Mercado Livre');
    expect(rows[0]?.textContent).toContain('2023');
    expect(rows[0]?.textContent).toContain('Aberta');
    expect(rows[0]?.textContent).toContain('Mediação do Mercado Livre');
    expect(rows[0]?.textContent).toContain('Motivo: Atraso');
    expect(rows[0]?.textContent).toContain('Verificar envio');
    expect(rows[1]?.textContent).toContain('Resolvido');
    expect(rows[1]?.textContent).toMatch(/Enviado outro item.*2025.*R\$\s*9,50/);
    expect(rows[2]?.textContent).toContain('Sem data');
    expect(rows[2]?.textContent).toContain('Em aberto');
  });
});
