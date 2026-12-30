import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DocumentReference } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi, type Proposal } from '@/lib/erp-mcp/console';
import { AdminClientHttpError } from '@/lib/firebase/callable';
import { Review } from './Review';

const mocks = vi.hoisted(() => ({ arquivos: {} as Record<string, object>, save: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u' } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/download/saveBlob', () => ({ saveBlob: mocks.save }));
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: (_db: unknown, _params: unknown, id: string) => ({ id }) },
}));
vi.mock('@delfrance/data/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: (ref: DocumentReference | null) => {
    const data = ref && mocks.arquivos[ref.id];
    return { data: data ? { id: ref.id, data } : null, loading: false, error: undefined };
  },
}));

const product = 'cffc2294a17830a88e70e3674ec093535ab78d256abd505f84da1639c066993a';
const [old, next] = [product + '_05dc039bc387', product + '_4492e54dfe6a'];
const uploadId = 'f502f95a-1005-4149-9a8d-59cee0fbde51';
const name = '2258768943771 - Arte DTF A4 - SpotBranco.pdf';
const replace: Proposal = {
  id: '139de732-f7e6-445a-a934-c1a38a370f86',
  status: 'review',
  revision: 1,
  createdAt: 1,
  updatedAt: 2,
  tool: 'organizar_midia',
  input: { id: product, tipo: 'anexo', uploadIds: [uploadId], remover: [0] },
  preview: {
    nome: 'Camiseta Juvenil',
    id: product,
    tipo: 'anexo',
    antes: [{ indice: 0, arquivoId: old, nome: null }],
    depois: [{ indice: 0, arquivoId: next, nome: null }],
    removidos: [0],
    novos: [{ uploadId, nome: name, tamanho: 49119, tipo: 'application/pdf' }],
    uploadIds: [uploadId],
  },
  confirmations: [],
  warnings: [],
  blocked: [],
  links: ['/produtos/' + product + '/editar'],
};
const mount = (proposal: Proposal) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <Review proposal={proposal} onResult={vi.fn()} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
// Same origin: jsdom gives a frame at a `blob:` address an opaque one, which has no localStorage.
const BLOB_URL = window.location.origin + '/arquivo';
const files = () => screen.getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  mocks.arquivos = {
    [old]: { url: 'https://arquivos.example.test/velho', contentType: 'application/pdf' },
  };
  URL.createObjectURL = vi.fn(() => BLOB_URL);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('a proposal that replaces an attachment', () => {
  it('says in words what leaves and what enters, and shows no file id or position list', () => {
    const file = vi.spyOn(consoleApi, 'file');
    const { container } = mount(replace);
    expect(screen.getByText('O anexo atual será substituído por um novo.')).toBeTruthy();
    expect(files()).toEqual([
      'SaiAnexo 1PDFO arquivo será excluído definitivamente.Abrir',
      'Entra' + name + 'PDF · 48 KBAbrir',
    ]);
    expect(screen.getByRole('link', { name: 'Abrir Anexo 1' }).getAttribute('href')).toBe(
      'https://arquivos.example.test/velho',
    );
    expect(screen.queryByText('Itens removidos')).toBeNull();
    // The ids stay only in the raw data, which mounts when it is opened.
    expect(container.textContent).not.toContain(product);
    expect(file).not.toHaveBeenCalled();
  });
  it('opens the new file before approval, offers the download and frees it on close', async () => {
    const blob = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
    const file = vi.spyOn(consoleApi, 'file').mockResolvedValue(blob);
    mount(replace);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir ' + name }));
    const dialog = screen.getByRole('dialog');
    expect((await within(dialog).findByTitle(name)).getAttribute('src')).toBe(BLOB_URL);
    expect(file).toHaveBeenCalledExactlyOnceWith(uploadId);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Baixar' }));
    expect(mocks.save).toHaveBeenCalledWith(blob, name);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith(BLOB_URL));
  });
  it('shows why the new file could not be opened', async () => {
    vi.spyOn(consoleApi, 'file').mockRejectedValue(
      new AdminClientHttpError('Arquivo ausente ou expirado.', 409, 'MCP_REVIEW'),
    );
    mount(replace);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir ' + name }));
    expect(await screen.findByText('Arquivo ausente ou expirado.')).toBeTruthy();
  });
  it('reads the catalogue once applied, with the name kept there', () => {
    mocks.arquivos = {
      [next]: { url: 'https://arquivos.example.test/novo', originalFilename: name },
    };
    mount({ ...replace, status: 'applied' });
    expect(screen.getByText('O anexo atual foi substituído por um novo.')).toBeTruthy();
    expect(screen.getByText('Arquivo indisponível')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir ' + name }).getAttribute('href')).toBe(
      'https://arquivos.example.test/novo',
    );
  });
  it.each(['rejected', 'withdrawn'] as const)(
    'does not say a %s proposal will delete the file',
    (status) => {
      mount({ ...replace, status });
      expect(screen.getByText('O anexo atual seria substituído por um novo.')).toBeTruthy();
      expect(files()[0]).toBe('SaiAnexo 1PDFO arquivo seria excluído definitivamente.Abrir');
    },
  );
  it.each(['draft', 'changes', 'conflict'] as const)(
    'still warns of the deletion while a %s proposal is open',
    (status) => {
      mount({ ...replace, status });
      expect(files()[0]).toContain('O arquivo será excluído definitivamente.');
    },
  );
  it('opens a file of a new product only until it is applied: the staged copy expires', () => {
    const created: Proposal = {
      ...replace,
      tool: 'propor_produto',
      input: { nome: 'Camiseta Juvenil', anexos: [{ uploadId }] },
      preview: { produtoId: product, antes: null, depois: {}, anexos: replace.preview.novos },
    };
    const { unmount } = mount({ ...created, status: 'review' });
    expect(screen.getByRole('button', { name: 'Abrir ' + name })).toBeTruthy();
    unmount();
    mount({ ...created, status: 'applied' });
    expect(screen.getByText(name)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Abrir ' + name })).toBeNull();
  });
  it('does not link to an address that is not http', () => {
    mocks.arquivos = { [old]: { url: 'javascript:alert(1)' } };
    mount(replace);
    expect(screen.queryByRole('link', { name: 'Abrir Anexo 1' })).toBeNull();
  });
});
