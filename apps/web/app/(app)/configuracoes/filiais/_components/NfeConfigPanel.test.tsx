import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createNFeHttpClient } from '@delfrance/integrations-nfe/http-provider';
import { withNFeRetry } from '@/lib/nfe/withNFeRetry';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { StatusRow } from './NfeConfigPanel';

const { useNFeClient } = vi.hoisted(() => ({ useNFeClient: vi.fn() }));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient }));

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ['normal', 'a SEFAZ'],
  ['svc', 'o SVC'],
] as const)(
  'clears stale %s status, stops loading after 15 seconds and allows a manual retry',
  async (target, service) => {
    vi.useFakeTimers();
    const ok = () =>
      Response.json({
        target,
        authorizer: target === 'svc' ? 'svc-an' : 'sefaz',
        cStat: '107',
        xMotivo: 'Serviço em Operação',
        dhRecbto: null,
        tMed: null,
        category: 'servico-em-operacao',
      });
    const fetch = vi
      .fn(async () => ok())
      .mockImplementationOnce(async () => ok())
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    useNFeClient.mockReturnValue(
      withNFeRetry(
        createNFeHttpClient({
          baseUrl: 'http://localhost:3004',
          getAuthToken: async () => 'token',
          fetch,
        }),
      ),
    );
    render(
      <MantineTestProvider>
        <StatusRow filialId="F-1" target={target} label={service} />
      </MantineTestProvider>,
    );
    const button = screen.getByRole('button', { name: 'Verificar' });
    const advance = async (ms: number) => {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    };
    fireEvent.click(button);
    await advance(0);
    expect(screen.getByText('cStat 107')).toBeTruthy();
    fireEvent.click(button);
    await advance(14_999);
    expect(screen.queryByText('cStat 107')).toBeNull();
    expect(button.hasAttribute('disabled')).toBe(true);
    await advance(1);
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('alert').textContent).toBe(
      `Tempo limite excedido ao consultar ${service}. Tente novamente.`,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    fireEvent.click(button);
    await advance(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('cStat 107')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(3);
  },
);
