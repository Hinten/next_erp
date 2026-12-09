import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { PERM } from '@delfrance/auth';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { TikTokStockWorkbook } from '@/lib/tiktok-stock/workbook';
import ContaTikTokPage from '../[id]/page';

const h = vi.hoisted(() => ({
  permissoes: 0n,
  readDoc: vi.fn(),
  readStock: vi.fn(),
  readWorkbook: vi.fn(),
  saveWorkbook: vi.fn(),
  download: vi.fn(),
  db: {},
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'operador' } }),
  usePermission: (bits: bigint) => ({ allowed: (h.permissoes & bits) === bits }),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'tiktok-1' }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('../../_components/IntegracaoObjectView', () => ({ IntegracaoObjectView: () => null }));
vi.mock('../../_components/integracaoFieldOverrides', () => ({
  integracaoExcludedFields: () => [],
  integracaoFieldsCompartilhados: () => ({}),
}));
vi.mock('./TikTokCsvImport', () => ({ TikTokCsvImport: () => <h3>Importar pedidos por CSV</h3> }));
vi.mock('@/lib/data/integracaoCollection', () => ({
  integracaoCollection: { docRef: () => 'conta' },
}));
vi.mock('@/lib/data/depositoCollection', () => ({
  depositoCollection: { docRef: () => 'deposito' },
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => h.db }));
vi.mock('firebase/firestore', () => ({ getDocFromServer: h.readDoc }));
vi.mock('@/lib/tiktok-stock/stock', () => ({ lerEstoqueTikTok: h.readStock }));
vi.mock('@/lib/tiktok-stock/workbook', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tiktok-stock/workbook')>()),
  readTikTokStockWorkbook: h.readWorkbook,
  writeTikTokStockWorkbook: h.saveWorkbook,
}));
vi.mock('@/lib/download/saveBlob', () => ({ saveBlob: h.download }));

const planilha: TikTokStockWorkbook = {
  warehouse: 'Armazém TikTok de teste',
  rows: [
    {
      rowNumber: 4,
      productName: 'Produto',
      tiktokSkuId: '9000000000000000001',
      sellerSku: '0012',
      availableQuantity: 5,
      warehouseQuantity: 5,
      lockedQuantity: 0,
      warehouseLinked: true,
    },
  ],
  parts: {},
  worksheetPath: 'xl/worksheets/sheet1.xml',
};

const permissoes = PERM.integracao.read | PERM.produto.read | PERM.estoque.read;

function renderizar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <ContaTikTokPage />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

async function analisar(container: HTMLElement) {
  await screen.findByText('Depósito ERP de teste');
  const file = new File(['test'], 'estoque.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(4) });
  const input = container.querySelector('input[type="file"]');
  if (!input) throw new Error('Input da planilha ausente');
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Analisar estoque' }));
}

beforeEach(() => {
  vi.resetAllMocks();
  h.permissoes = permissoes;
  h.readDoc.mockImplementation(async (path: string) => ({
    data: () =>
      path === 'conta'
        ? { tipo: INTEGRACAO_TIPO.tiktok, ativo: true, depositoOuterRef: 'depositos/D1' }
        : { nome: 'Depósito ERP de teste', ativo: true },
  }));
  h.readWorkbook.mockReturnValue(planilha);
  h.readStock.mockResolvedValue(
    new Map([['0012', { status: 'ok', estoqueId: 'P1', quantidade: 0 }]]),
  );
  h.saveWorkbook.mockReturnValue(new Uint8Array([0, 1]));
});

describe('exportação de estoque na conta TikTok Shop', () => {
  it('requires stock read access before requesting account data or exposing the export', () => {
    h.permissoes = PERM.integracao.read | PERM.produto.read;
    renderizar();

    expect(screen.queryByRole('heading', { name: 'Exportar estoque' })).toBeNull();
    expect(h.readDoc).not.toHaveBeenCalled();
  });

  it('shows both warehouses and requires confirmation before exporting a clean workbook', async () => {
    const { container } = renderizar();
    expect(screen.getByRole('heading', { name: 'Importar pedidos por CSV' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Exportar estoque' })).toBeTruthy();
    await analisar(container);

    await screen.findByText('Armazém TikTok de teste');
    expect(h.readStock).toHaveBeenCalledWith(h.db, 'D1', ['0012']);
    const download = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Baixar planilha para o TikTok',
    });
    expect(download.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo que o depósito/ }));
    expect(download.disabled).toBe(false);
    fireEvent.click(download);
    expect(h.saveWorkbook).toHaveBeenCalledWith(planilha, new Map([[4, 0]]));
    expect(h.download).toHaveBeenCalledWith(expect.any(Blob), 'estoque_ERP.xlsx');
  });

  it('offers only the CSV report when a SKU is locked', async () => {
    const row = planilha.rows[0]!;
    h.readWorkbook.mockReturnValue({ ...planilha, rows: [{ ...row, lockedQuantity: 2 }] });
    const { container } = renderizar();
    await analisar(container);

    await screen.findByText('Estoque bloqueado no TikTok Shop');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Baixar planilha para o TikTok' })
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Baixar relatório CSV' }));
    expect(h.download).toHaveBeenCalledWith(expect.any(Blob), 'estoque_relatorio.csv');
    expect(h.saveWorkbook).not.toHaveBeenCalled();
  });

  it('offers no download when the stock server read fails', async () => {
    h.readStock.mockRejectedValue(new FirebaseError('unavailable', 'offline'));
    const { container } = renderizar();
    await analisar(container);

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Não foi possível consultar o estoque no servidor. Tente analisar a planilha novamente.',
    );
    expect(screen.queryByRole('button', { name: 'Baixar relatório CSV' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Baixar planilha para o TikTok' })).toBeNull();
  });
});
