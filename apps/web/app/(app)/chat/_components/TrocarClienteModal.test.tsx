import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { WhatsappClientHttpError } from '@/lib/whatsapp/client';
import { TrocarClienteModal } from './TrocarClienteModal';

const { api, toast } = vi.hoisted(() => ({
  api: { trocarCliente: vi.fn() },
  toast: { show: vi.fn() },
}));
vi.mock('@/lib/whatsapp/client', async (load) => ({
  ...(await load<typeof import('@/lib/whatsapp/client')>()),
  useWhatsappClient: () => api,
}));
vi.mock('@mantine/notifications', () => ({ notifications: toast }));
vi.mock('@/components/pickers/ClientePicker', () => ({
  ClientePicker: ({ onChange }: { onChange: (value: string) => void }) => (
    <>
      <button onClick={() => onChange('documents/clientes/c1')}>Escolher atual</button>
      <button onClick={() => onChange('documents/clientes/c2')}>Escolher outro</button>
    </>
  ),
}));

const onClose = vi.fn();
function modal() {
  return render(
    <MantineTestProvider>
      <TrocarClienteModal
        opened
        onClose={onClose}
        conversaId="conversa-1"
        clienteAtualId="c1"
        clienteAtualNome="+55 (11) 99999-8888"
      />
    </MantineTestProvider>,
  );
}
const confirmar = () => screen.getByRole('button', { name: 'Trocar cliente' });

beforeEach(() => {
  api.trocarCliente.mockReset();
  toast.show.mockReset();
  onClose.mockReset();
});
afterEach(cleanup);

describe('TrocarClienteModal', () => {
  it('moves the conversation to the chosen cliente and closes', async () => {
    api.trocarCliente.mockResolvedValue({ conversaId: 'conversa-1', clienteId: 'c2' });
    modal();
    expect(screen.getByText('+55 (11) 99999-8888')).toBeTruthy();
    expect(confirmar().hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByText('Escolher outro'));
    fireEvent.click(confirmar());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.trocarCliente).toHaveBeenCalledWith('conversa-1', {
      clienteAtualId: 'c1',
      novoClienteId: 'c2',
    });
    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Cliente da conversa alterado.' }),
    );
  });

  it('never offers to switch to the cliente the conversation already has', () => {
    modal();
    fireEvent.click(screen.getByText('Escolher atual'));
    expect(screen.getByText('Este já é o cliente da conversa.')).toBeTruthy();
    expect(confirmar().hasAttribute('disabled')).toBe(true);
  });

  it("shows a refusal with a link to the new cliente's own conversation", async () => {
    api.trocarCliente.mockRejectedValue(
      new WhatsappClientHttpError('O cliente escolhido já tem uma conversa.', 409, null, {
        clienteId: 'c2',
        conversaId: 'conversa-2',
      }),
    );
    modal();
    fireEvent.click(screen.getByText('Escolher outro'));
    fireEvent.click(confirmar());
    expect(await screen.findByText('O cliente escolhido já tem uma conversa.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Abrir a outra conversa' }).getAttribute('href')).toBe(
      '/chat/conversa-2',
    );
    expect(onClose).not.toHaveBeenCalled();
  });
});
