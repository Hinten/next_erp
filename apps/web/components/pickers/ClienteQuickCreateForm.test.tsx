import { FirebaseError } from 'firebase/app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { Cliente } from '@delfrance/schemas';
import { WhatsappClientHttpError } from '@/lib/whatsapp/client';
import { ClienteQuickCreateForm } from './ClienteQuickCreateModal';

const { save, duplicates } = vi.hoisted(() => ({ save: vi.fn(), duplicates: vi.fn() }));
vi.mock('@delfrance/ui', async (load) => ({
  ...(await load<typeof import('@delfrance/ui')>()),
  saveRecord: (...args: unknown[]) => save(...args),
}));
const { find, resolve, notify } = vi.hoisted(() => ({
  find: vi.fn(),
  resolve: vi.fn(),
  notify: vi.fn(),
}));
vi.mock('@mantine/notifications', () => ({ notifications: { show: notify } }));
vi.mock('@/lib/clientes/resolveCnpj', () => ({ resolveCnpj: resolve }));
vi.mock('@/lib/clientes/dedup', () => ({
  findClientesByDocumento: find,
  checkClienteDuplicates: (...args: unknown[]) => duplicates(...args),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'operator' } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('@/lib/clientes/useDefaultFilialId', () => ({ useDefaultFilialId: () => undefined }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show(onCreate: (cliente: Cliente) => Promise<{ id: string }>) {
  duplicates.mockResolvedValue({
    blocking: [],
    similarNome: [],
    telefoneMatches: [],
    emailMatches: [],
  });
  const resolved = vi.fn();
  render(
    <MantineTestProvider>
      <ClienteQuickCreateForm
        initialValues={{ nome: 'Maria', telefone: '14155552671' }}
        onCreate={onCreate}
        onResolved={resolved}
        onCancel={() => undefined}
      />
    </MantineTestProvider>,
  );
  return resolved;
}

describe('atomic cliente quick create', () => {
  it('submits one normalized cliente to the backend seam without a local pre-create', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'canonical-cliente' });
    const resolved = show(create);
    expect(screen.getByLabelText('Telefone principal')).toHaveProperty('value', '+14155552671');
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar telefone' }));
    fireEvent.change(screen.getByLabelText('Telefone adicional 1'), {
      target: { value: '11999998888' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await waitFor(() => expect(create).toHaveBeenCalledOnce());
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        nome: 'Maria',
        telefone: '14155552671',
        telefonesAdicionais: ['5511999998888'],
      }),
    );
    expect(save).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(resolved).toHaveBeenCalledWith({
        id: 'canonical-cliente',
        nome: 'Maria',
        endereco: null,
      }),
    );
  });
  it('retains the typed principal and extra when the atomic backend rejects a competing decision', async () => {
    const create = vi
      .fn()
      .mockRejectedValue(
        new WhatsappClientHttpError('Outro operador vinculou este contato.', 409, 'WA_CONFLICT'),
      );
    const resolved = show(create);
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar telefone' }));
    fireEvent.change(screen.getByLabelText('Telefone adicional 1'), {
      target: { value: '21999998888' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Criar' }));
    await screen.findByText('Outro operador vinculou este contato.');
    expect(screen.getByLabelText('Telefone adicional 1')).toHaveProperty('value', '21999998888');
    expect(screen.getByLabelText('Telefone principal')).toHaveProperty('value', '+14155552671');
    expect(save).not.toHaveBeenCalled();
    expect(resolved).not.toHaveBeenCalled();
  });
});

describe('customer document lookup', () => {
  function search(value: string) {
    const resolved = show(vi.fn());
    fireEvent.change(screen.getByLabelText('CPF / CNPJ'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar por CPF ou CNPJ' }));
    return resolved;
  }

  it.each(['52998224725', '11222333000181'])(
    'offers existing %s without a public request',
    async (value) => {
      find.mockResolvedValueOnce([{ id: 'old', nome: 'Ana', cpf_cnpj: value }]);
      const resolved = search(value);
      fireEvent.click(await screen.findByRole('button', { name: 'Usar cliente existente' }));
      expect(resolved).toHaveBeenCalledWith({ id: 'old', nome: 'Ana', endereco: null });
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it('allows manual registration of a new CPF', async () => {
    find.mockResolvedValueOnce([]);
    search('529.982.247-25');
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('CPF não encontrado') }),
      ),
    );
    expect(find).toHaveBeenCalledWith(expect.anything(), '52998224725');
    expect(resolve).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^Nome/)).toHaveProperty('value', 'Maria');
  });

  it('enriches an unmatched company', async () => {
    find.mockResolvedValueOnce([]);
    resolve.mockResolvedValueOnce({
      ok: true,
      data: { nome: 'Empresa', ie: '123', endereco: {}, sefazNote: null },
    });
    search('11222333000181');
    await screen.findByText('Endereço encontrado');
    expect(screen.getByLabelText(/^Nome/)).toHaveProperty('value', 'Empresa');
    expect(screen.getByLabelText('Inscrição estadual')).toHaveProperty('value', '123');
  });

  it('does not send invalid documents or treat failures as misses', async () => {
    search('52998224726');
    expect(find).not.toHaveBeenCalled();
    find.mockRejectedValueOnce(new FirebaseError('unavailable', 'offline'));
    fireEvent.change(screen.getByLabelText('CPF / CNPJ'), { target: { value: '11222333000181' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar por CPF ou CNPJ' }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('Não foi possível') }),
      ),
    );
    expect(resolve).not.toHaveBeenCalled();
  });

  it('discards a pending lookup on edit', async () => {
    let finish!: (value: unknown[]) => void;
    const pending = new Promise<unknown[]>((done) => {
      finish = done;
    });
    find.mockReturnValueOnce(pending);
    search('11222333000181');
    fireEvent.change(screen.getByLabelText('CPF / CNPJ'), { target: { value: '52998224725' } });
    await act(async () => {
      finish([]);
      await pending;
    });
    expect(resolve).not.toHaveBeenCalled();
  });
});
