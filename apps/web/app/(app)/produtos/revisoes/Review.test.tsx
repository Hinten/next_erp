import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { buildFotoRefsFromArquivoId } from '@delfrance/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi, type Proposal } from '@/lib/erp-mcp/console';
import { Review } from './Review';

const mocks = vi.hoisted(() => ({
  token: vi.fn(),
  sync: vi.fn(),
  credential: vi.fn(),
  reauth: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: {
      uid: 'u',
      email: 'review@example.test',
      getIdTokenResult: mocks.token,
      getIdToken: mocks.refresh,
    },
  }),
  usePermission: () => ({ allowed: true }),
}));
vi.mock('firebase/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/auth')>()),
  EmailAuthProvider: { credential: mocks.credential },
  reauthenticateWithCredential: mocks.reauth,
}));
vi.mock('@/lib/mercado-livre/client', () => ({
  useMercadoLivreClient: () => ({ sizeChartSync: mocks.sync }),
}));

const id = 'c8802d3f-0a92-4a2f-9430-73e1284efdb1';
const base: Proposal = {
  id,
  status: 'review',
  revision: 8,
  createdAt: 1,
  updatedAt: 2,
  input: { nome: 'Camisa' },
  preview: { antes: { nome: 'Antiga' }, depois: { nome: 'Camisa' } },
  confirmations: ['Conferi a composição do kit.'],
  warnings: ['Verifique o fornecedor.'],
  links: ['javascript:void(0)', '/produtos/abc/editar'],
  blocked: [],
  tool: 'propor_alteracao_produto',
};
const onResult = vi.fn();
function mount(proposal: Proposal) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <Review proposal={proposal} onResult={onResult} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.token.mockResolvedValue({ claims: { auth_time: Math.floor(Date.now() / 1000) } });
});
afterEach(() => vi.restoreAllMocks());

describe('catalog review', () => {
  it('gates approval by every impact and a separate human confirmation on the reviewed revision', async () => {
    const call = vi
      .spyOn(consoleApi, 'review')
      .mockResolvedValue({ ...base, status: 'applied', revision: 9 });
    mount(base);
    expect(screen.getByText('Antiga')).toBeTruthy();
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      '/produtos/abc/editar',
    ]);
    expect(button('Aprovar versão 8').disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Conferi a composição do kit.'));
    fireEvent.click(button('Aprovar versão 8'));
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(button('Confirmar aprovação'));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'applied' })),
    );
    expect(call).toHaveBeenCalledWith(base, 'approve', base.confirmations, undefined);
    expect(mocks.reauth).not.toHaveBeenCalled();
  });
  it('requires recent authentication and never sends the password to the callable', async () => {
    mocks.token.mockResolvedValue({ claims: { auth_time: 0 } });
    const call = vi.spyOn(consoleApi, 'review').mockResolvedValue({ ...base, status: 'applied' });
    mount({ ...base, confirmations: [] });
    fireEvent.click(button('Aprovar versão 8'));
    fireEvent.click(button('Confirmar aprovação'));
    const password = await screen.findByLabelText('Senha do ERP');
    expect(call).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'example-test-password' } });
    fireEvent.click(button('Confirmar aprovação'));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    expect(mocks.credential).toHaveBeenCalledWith('review@example.test', 'example-test-password');
    expect(mocks.refresh).toHaveBeenCalledWith(true);
    expect(JSON.stringify(call.mock.calls)).not.toContain('example-test-password');
  });
  it('allows a corrected preview without applying the blocked version', async () => {
    const edit = vi.spyOn(consoleApi, 'edit').mockResolvedValue({ ...base, revision: 9 });
    const review = vi.spyOn(consoleApi, 'review');
    const input = {
      produtoId: 'p1',
      alteracoes: { nome: 'Camisa', extraData: { marca: 'Marca antiga', keyWords: ['camisa'] } },
    };
    const proposal = { ...base, input, blocked: ['Confirme a marca.'], confirmations: [] };
    mount(proposal);
    expect(button('Aprovar versão 8').disabled).toBe(true);
    fireEvent.click(button('Editar proposta'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome' }), {
      target: { value: 'Camisa azul' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Marca' }), {
      target: { value: 'Marca nova' },
    });
    fireEvent.click(button('Gerar nova prévia'));
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(proposal, {
        produtoId: 'p1',
        alteracoes: {
          nome: 'Camisa azul',
          extraData: { marca: 'Marca nova', keyWords: ['camisa'] },
        },
      }),
    );
    expect(review).not.toHaveBeenCalled();
  });
  it('shows the source image and grid, sends only after the second confirmation and identifies a rejected cell', async () => {
    const uploadId = '59be6a0b-6cd5-400a-a4de-542f072034e8';
    vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: '/9j/' });
    const chart = {
      nome: 'Guia de calças',
      domain_id: 'MLB-PANTS',
      rows: [{ varianteUid: 'P', attributes: [{ id: 'LARGO', value_name: '58 cm' }] }],
    };
    const send = {
      operationId: id,
      integracaoId: 'conta',
      tabMediId: 't1',
      chartIndex: 0,
      chart,
      reviewedSellerId: 7,
      reviewedBaseline: null,
    };
    const proposal: Proposal = {
      ...base,
      tool: 'preparar_envio_tabela_ml',
      status: 'sending',
      preview: { depois: chart, uploadId },
      send,
    };
    const ack = vi
      .spyOn(consoleApi, 'sent')
      .mockResolvedValue({ ...proposal, status: 'validation' });
    mocks.sync.mockResolvedValue({
      status: 'validation',
      operationId: id,
      chartIndex: 0,
      validationErrors: [{ message: 'Medida inválida', attributeIds: ['LARGO'], rowIndex: 0 }],
    });
    mount(proposal);
    expect(screen.getByText('58 cm')).toBeTruthy();
    expect(await screen.findByRole('img')).toBeTruthy();
    fireEvent.click(button('Enviar guia ao Mercado Livre'));
    expect(mocks.sync).not.toHaveBeenCalled();
    fireEvent.click(button('Enviar agora'));
    await waitFor(() =>
      expect(ack).toHaveBeenCalledWith(proposal, 'validation', 'Linha 1 · LARGO · Medida inválida'),
    );
    expect(mocks.sync).toHaveBeenCalledWith(send);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  });
  it('does not offer approval for changes that have not been resubmitted', () => {
    mount({ ...base, status: 'changes', confirmations: [] });
    expect(button('Aprovar versão 8').disabled).toBe(true);
  });
  it('recovers an uncertain operation from the ERP without repeating the ML send', async () => {
    const proposal: Proposal = {
      ...base,
      tool: 'preparar_envio_tabela_ml',
      status: 'unconfirmed',
      preview: { tabMediId: 't1' },
    };
    const ack = vi.spyOn(consoleApi, 'sent').mockResolvedValue({ ...proposal, status: 'applied' });
    mount(proposal);
    expect(screen.queryByRole('button', { name: 'Enviar guia ao Mercado Livre' })).toBeNull();
    fireEvent.click(button('Consultar recibo sem reenviar'));
    await waitFor(() => expect(ack).toHaveBeenCalledWith(proposal, 'unconfirmed', undefined));
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  it('pairs private thumbnails with the proposed order instead of the upload order', async () => {
    const first = { ...buildFotoRefsFromArquivoId('one'), variantePath: null };
    const second = { ...buildFotoRefsFromArquivoId('two'), variantePath: null };
    vi.spyOn(consoleApi, 'photo').mockImplementation(async (id) => ({
      base64: id === 'one' ? 'AAAA' : 'BBBB',
    }));
    mount({
      ...base,
      tool: 'organizar_fotos',
      preview: {
        before: [],
        after: [second, first],
        uploadIds: ['one', 'two'],
        fotosNovas: [
          { ...first, uploadId: 'one' },
          { ...second, uploadId: 'two' },
        ],
      },
    });
    await waitFor(() =>
      expect(screen.getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual([
        'data:image/jpeg;base64,BBBB',
        'data:image/jpeg;base64,AAAA',
      ]),
    );
  });
});
