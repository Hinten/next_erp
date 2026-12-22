import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi } from '@/lib/erp-mcp/console';
import { ContextPanel } from './ContextPanel';

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'operator' } }),
  usePermission: () => ({ allowed: true }),
}));

afterEach(() => vi.restoreAllMocks());

it('checks the combined character budget and saves only the selected product and revision', async () => {
  const target = { scope: 'product', id: 'p1' } as const;
  const context = {
    manual: 'Material externo',
    automatic: 'Algodão',
    paused: false,
    revision: 4,
    history: [],
  };
  vi.spyOn(consoleApi, 'context').mockResolvedValue(context);
  const save = vi
    .spyOn(consoleApi, 'saveContext')
    .mockResolvedValue({ ...context, manual: 'Material', paused: true, revision: 5 });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <ContextPanel target={target} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  const manual = await screen.findByLabelText('Suas instruções');
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Salvar contexto' });
  expect(submit.disabled).toBe(true);
  fireEvent.change(manual, { target: { value: 'x'.repeat(994) } });
  expect(screen.getByText('1001 de 1.000 caracteres')).toBeTruthy();
  expect(submit.disabled).toBe(true);
  fireEvent.change(manual, { target: { value: 'x'.repeat(993) } });
  expect(submit.disabled).toBe(false);
  fireEvent.change(manual, { target: { value: 'Material' } });
  fireEvent.click(screen.getByLabelText('Pausar atualizações do assistente'));
  fireEvent.click(submit);
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(target, 4, {
      manual: 'Material',
      automatic: 'Algodão',
      paused: true,
    }),
  );
  expect(await screen.findByText(/Versão 5/)).toBeTruthy();
});
