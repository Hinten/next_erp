import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminClientHttpError } from '@/lib/admin/users';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { UsuarioCreateForm, type CreateUserValues } from './UsuarioCreateForm';

vi.mock('./CargoMultiSelect', () => ({ CargoMultiSelect: () => null }));

it('shows a duplicate email under its field and submits the corrected address with the same form values', async () => {
  const message = 'Este e-mail já está em uso. Informe outro e-mail.';
  const submit = vi
    .fn<(values: CreateUserValues) => Promise<void>>()
    .mockRejectedValueOnce(
      new AdminClientHttpError(message, 409, 'auth/email-already-exists', 'op'),
    )
    .mockResolvedValueOnce(undefined);
  render(
    <MantineTestProvider>
      <UsuarioCreateForm onSubmit={submit} callerIsSuperUser={false} />
    </MantineTestProvider>,
  );

  const name = screen.getByRole('textbox', { name: 'Nome' });
  const email = screen.getByRole('textbox', { name: 'E-mail' });
  const password = screen.getByLabelText(/^Senha provisória/);
  const create = screen.getByRole('button', { name: 'Criar usuário' });
  fireEvent.change(name, { target: { value: 'Pessoa' } });
  fireEvent.change(email, { target: { value: 'taken@example.test' } });
  fireEvent.change(password, { target: { value: 'example-password' } });
  fireEvent.click(create);

  const error = await screen.findByText(message);
  expect(email.getAttribute('aria-describedby')).toBe(error.id);
  expect(document.activeElement).toBe(email);
  expect(email).toHaveProperty('value', 'taken@example.test');

  fireEvent.change(email, { target: { value: 'available@example.test' } });
  fireEvent.click(create);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit).toHaveBeenLastCalledWith({
    nome: 'Pessoa',
    email: 'available@example.test',
    senha: 'example-password',
    cargos: [],
    colaborador: false,
    isSuperUser: false,
  });
  await waitFor(() => expect(screen.queryByText(message)).toBeNull());
});
