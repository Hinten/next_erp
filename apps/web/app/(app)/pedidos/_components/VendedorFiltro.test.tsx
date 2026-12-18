import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { ColumnFilterValue } from '@delfrance/ui';
import { useVendedorPreset } from './VendedorFiltro';

const call = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: { uid: 'me' } }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFunctions: () => ({}) }));
vi.mock('firebase/functions', () => ({ httpsCallable: () => call }));

function Harness({ initial }: { initial?: string }) {
  const preset = useVendedorPreset();
  const [value, onChange] = useState<ColumnFilterValue | undefined>(
    initial ? { op: 'eq', value: initial } : undefined,
  );
  return (
    <>
      {preset.renderToolbar?.({ value, onChange })}
      {value && (
        <>
          <span>{preset.formatValue(value.value)}</span>
          <output>{JSON.stringify(preset.resolve(value))}</output>
        </>
      )}
    </>
  );
}

function mount(initial?: string) {
  render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <Harness initial={initial} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  return () => fireEvent.click(screen.getByRole('button', { name: 'Vendedor' }));
}
beforeEach(() => {
  call.mockReset();
});
describe('Vendedor', () => {
  it('rejects malformed URL presets instead of widening the order query', () => {
    call.mockResolvedValue({ data: [] });
    mount('invalid:other');
    expect(screen.getByRole('status').textContent).toContain('O filtro de vendedor é inválido');
  });

  it('loads on demand, distinguishes namesakes and clears the exact selection', async () => {
    call.mockResolvedValue({
      data: [
        { uid: 'first', nome: 'Alice' },
        { uid: 'second', nome: 'Alice' },
      ],
    });
    const open = mount();
    expect(call).not.toHaveBeenCalled();
    open();
    const search = screen.getByPlaceholderText('Buscar vendedor...');
    fireEvent.change(search, { target: { value: 'zzz' } });
    await screen.findByText('Nenhum vendedor encontrado');
    fireEvent.change(search, { target: { value: 'ALI' } });
    fireEvent.click(screen.getByText('· second'));
    expect(screen.getByRole('status').textContent).toContain(
      '["documents/usuarios/second","usuarios/second"]',
    );
    open();
    fireEvent.click(screen.getByText('Limpar vendedor'));
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('keeps restored filters through failure, retries and supports self selection', async () => {
    call
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ data: [{ uid: 'old', nome: 'Beatriz' }] });
    const open = mount('old');
    open();
    fireEvent.click(await screen.findByText('Tentar novamente'));
    expect(screen.getByRole('status').textContent).toContain('usuarios/old');
    await screen.findAllByText('Beatriz');
    fireEvent.click(screen.getByText('Meus pedidos'));
    expect(screen.getByRole('status').textContent).toContain('usuarios/me');
  });
});
