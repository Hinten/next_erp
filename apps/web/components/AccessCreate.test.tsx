import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SUPERUSER_MASK, usuarioSchema } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const m = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useTenant: vi.fn(),
  snapshot: vi.fn(),
  createUser: vi.fn(),
}));
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: m.useAuth }));
vi.mock('@/lib/auth/useTenant', () => ({ useTenant: m.useTenant }));
vi.mock('@/lib/auth', async () => ({
  ...(await import('@/lib/auth/useIsSuperUser')),
  useAuth: m.useAuth,
  useTenant: m.useTenant,
}));
vi.mock('@delfrance/data/hooks', () => ({ useDocSnapshot: m.snapshot }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/usuarioCollection', () => ({
  usuarioCollection: {
    docRef: (_db: unknown, _context: unknown, uid: string) => ({ path: `usuarios/${uid}` }),
  },
}));
vi.mock('@/lib/admin/users', () => ({ createUser: m.createUser }));
vi.mock('@/lib/admin/access', () => ({ saveCargo: vi.fn() }));
vi.mock('@/app/(app)/configuracoes/cargos/_components/CargoForm', () => ({
  CargoForm: () => null,
}));
vi.mock('@/app/(app)/configuracoes/usuarios/_components/CargoMultiSelect', () => ({
  CargoMultiSelect: () => null,
}));
vi.mock('./AccessOperationPanel', () => ({
  useAccessOperationMemory: () => ({ operationId: null, remember: vi.fn() }),
  AccessOperationPanel: () => null,
}));

import NovoUsuarioPage from '@/app/(app)/configuracoes/usuarios/novo/page';

const checkbox = { name: 'Superusuário (acesso total)' };

function profileSnapshot(isSuperUser: boolean, fromCache = false, uid = 'actor') {
  return {
    data: { id: uid, data: usuarioSchema.parse({ nome: 'Admin', isSuperUser }) },
    documentPath: `usuarios/${uid}`,
    fromCache,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.useAuth.mockReturnValue({ user: { uid: 'actor' } });
  m.useTenant.mockReturnValue({ claims: { uid: 'actor', permissions: SUPERUSER_MASK.toString() } });
});

it('offers superuser creation only after confirming the signed-in superuser profile', () => {
  m.snapshot.mockReturnValue(profileSnapshot(false));
  const { rerender } = render(<NovoUsuarioPage />, { wrapper: MantineTestProvider });
  expect(screen.queryByRole('checkbox', checkbox)).toBeNull();

  m.snapshot.mockReturnValue(profileSnapshot(true, true));
  rerender(<NovoUsuarioPage />);
  expect(screen.queryByRole('checkbox', checkbox)).toBeNull();

  m.snapshot.mockReturnValue(profileSnapshot(true, false, 'previous-actor'));
  rerender(<NovoUsuarioPage />);
  expect(screen.queryByRole('checkbox', checkbox)).toBeNull();

  m.snapshot.mockReturnValue(profileSnapshot(true));
  rerender(<NovoUsuarioPage />);
  expect(screen.getByRole('checkbox', checkbox)).toBeTruthy();

  m.useAuth.mockReturnValue({ user: { uid: 'next-actor' } });
  rerender(<NovoUsuarioPage />);
  expect(screen.queryByRole('checkbox', checkbox)).toBeNull();
});

it('requires review if superuser access is lost after selecting it', async () => {
  m.snapshot.mockReturnValue(profileSnapshot(true));
  const { rerender } = render(<NovoUsuarioPage />, { wrapper: MantineTestProvider });
  fireEvent.change(screen.getByRole('textbox', { name: 'Nome' }), {
    target: { value: 'Nova pessoa' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'E-mail' }), {
    target: { value: 'user@example.test' },
  });
  fireEvent.change(screen.getByLabelText(/^Senha provisória/), {
    target: { value: 'temporary123' },
  });
  fireEvent.click(screen.getByRole('checkbox', checkbox));

  m.snapshot.mockReturnValue(profileSnapshot(false));
  rerender(<NovoUsuarioPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Criar usuário' }));
  expect(
    await screen.findByText(
      'Sua permissão de superusuário mudou. Revise o cadastro e tente novamente.',
    ),
  ).toBeTruthy();
  expect(m.createUser).not.toHaveBeenCalled();

  m.createUser.mockResolvedValue({ operationId: 'op' });
  fireEvent.click(screen.getByRole('button', { name: 'Criar usuário' }));
  await waitFor(() =>
    expect(m.createUser).toHaveBeenCalledWith(expect.objectContaining({ isSuperUser: false })),
  );
});
