import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { conversaSchema } from '@delfrance/schemas';
import { WhatsappClientHttpError } from '@/lib/whatsapp/client';
import { WhatsappModelosModal } from './WhatsappModelosModal';

const h = vi.hoisted(() => ({ templates: vi.fn(), templateMessage: vi.fn(), close: vi.fn() }));
vi.mock('@/lib/whatsapp/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/whatsapp/client')>()),
  useWhatsappClient: () => h,
}));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

const conversa = conversaSchema.parse({
  nome: 'Cliente',
  origem: 'whatsapp',
  integracaoOuterRef: 'documents/integracao/wa',
  whatsappDestino: {
    tipo: 'telefone',
    valor: '5511999999999',
    identidadeId: 'contact',
    revision: 1,
  },
});
const modelo = {
  id: '1',
  nome: 'retorno',
  idioma: 'pt_BR',
  conteudo: 'Podemos continuar?',
  versao: 'v1',
};
function open(atual = conversa) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <WhatsappModelosModal conversaId="c1" conversa={conversa} atual={atual} onClose={h.close} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}
async function choose() {
  const input = await screen.findByPlaceholderText('Buscar por nome ou idioma');
  fireEvent.change(input, { target: { value: 'retorno' } });
  fireEvent.click(await screen.findByText('retorno · pt_BR'));
  expect(await screen.findByText('Podemos continuar?')).toBeTruthy();
}
beforeEach(() => {
  vi.clearAllMocks();
  h.templates.mockResolvedValue({ modelos: [modelo] });
  h.templateMessage.mockResolvedValue({ ok: true, enviado: true });
});

describe('WhatsApp model picker', () => {
  it('previews before sending, ignores a double click and submits only the selected identifier and snapshot', async () => {
    let finish!: () => void;
    h.templateMessage.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ ok: true, enviado: true });
      }),
    );
    open();
    await choose();
    expect(h.templateMessage).not.toHaveBeenCalled();
    const enviar = screen.getByRole('button', { name: 'Enviar' });
    fireEvent.click(enviar);
    fireEvent.click(enviar);
    expect(h.templateMessage).toHaveBeenCalledOnce();
    expect(h.templateMessage).toHaveBeenCalledWith('c1', {
      whatsappDestino: conversa.whatsappDestino,
      whatsappIntegracaoId: 'wa',
      modelo: { id: '1', nome: 'retorno', versao: 'v1' },
    });
    finish();
    await waitFor(() => expect(h.close).toHaveBeenCalledOnce());
  });
  it('allows reloading an unavailable or empty catalog', async () => {
    h.templates
      .mockRejectedValueOnce(new WhatsappClientHttpError('Falha ao consultar', 502, null))
      .mockResolvedValueOnce({ modelos: [] });
    open();
    expect(await screen.findByText('Falha ao consultar')).toBeTruthy();
    fireEvent.click(screen.getByText('Atualizar lista'));
    expect(await screen.findByText(/Nenhum modelo aprovado/)).toBeTruthy();
    fireEvent.click(screen.getByText('Atualizar lista'));
    await choose();
  });
  it('requires a fresh selection after rejection', async () => {
    h.templateMessage.mockRejectedValueOnce(
      new WhatsappClientHttpError('Modelo removido', 409, 'WA_MODELO_ALTERADO'),
    );
    open();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(await screen.findByText('Modelo removido')).toBeTruthy();
    fireEvent.click(screen.getByText('Atualizar lista'));
    await screen.findByPlaceholderText('Buscar por nome ou idioma');
    expect(screen.getByRole('button', { name: 'Enviar' })).toHaveProperty('disabled', true);
    expect(h.close).not.toHaveBeenCalled();
  });
  it('does not silently redirect to a changed recipient', () => {
    open({ ...conversa, whatsappDestino: { ...conversa.whatsappDestino!, revision: 2 } });
    expect(screen.getByText(/Confira a integração/)).toBeTruthy();
    expect(h.templates).not.toHaveBeenCalled();
  });
});
