import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AuditoriaDevolucao } from '@delfrance/schemas';
import { useDevolucoesDaVenda } from './useDevolucoesDaVenda';

const h = vi.hoisted(() => ({ ler: vi.fn() }));
vi.mock('@delfrance/data/pedido', () => ({ lerDevolucoesDaVenda: h.ler }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/pedidos/clientPort', () => ({ createClientPedidoPort: () => 'porta' }));

const auditoria = (entradaId: string) => ({ entradaId }) as AuditoriaDevolucao;
const A = auditoria('dev-a');
const B = auditoria('dev-b');
const C = auditoria('dev-c');

function montar(listadas: number, auditorias: readonly AuditoriaDevolucao[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useDevolucoesDaVenda('venda-1', listadas, auditorias), { wrapper });
}

beforeEach(() => {
  h.ler.mockReset();
});

describe('useDevolucoesDaVenda', () => {
  it('leaves out the cancelled devolução and its audit', async () => {
    h.ler.mockResolvedValue({ quantas: 1, canceladas: new Set(['dev-a']) });
    const auditorias = [B, A];
    const { result } = montar(2, auditorias);
    // Until it answers, the cautious side: everything counts.
    expect(result.current('dev-b')).toEqual({ devolucoes: 2, auditorias });
    await waitFor(() =>
      expect(result.current('dev-b')).toEqual({ devolucoes: 1, auditorias: [B] }),
    );
    expect(h.ler).toHaveBeenCalledExactlyOnceWith('porta', 'venda-1', ['dev-a', 'dev-b']);
  });

  it('two CANCELLED ones still see each other: both panels show amounts', async () => {
    h.ler.mockResolvedValue({ quantas: 1, canceladas: new Set(['dev-a', 'dev-c']) });
    const auditorias = [A, B, C];
    const { result } = montar(3, auditorias);
    await waitFor(() => expect(result.current('dev-b').auditorias).toEqual([B]));
    expect(result.current('dev-a')).toEqual({ devolucoes: 2, auditorias });
    expect(result.current('dev-c')).toEqual({ devolucoes: 2, auditorias });
  });

  it('NEAR MISS: with none cancelled, every audit stays', async () => {
    h.ler.mockResolvedValue({ quantas: 3, canceladas: new Set() });
    const auditorias = [A, B];
    const { result } = montar(2, auditorias);
    await waitFor(() => expect(result.current('dev-a')).toEqual({ devolucoes: 3, auditorias }));
  });

  it('keeps counting everything when the read fails', async () => {
    h.ler.mockRejectedValue(new Error('offline'));
    const auditorias = [A, B];
    const { result } = montar(2, auditorias);
    await waitFor(() => expect(h.ler).toHaveBeenCalled());
    await waitFor(() => expect(result.current('dev-a')).toEqual({ devolucoes: 2, auditorias }));
  });

  it.each<[string, number, AuditoriaDevolucao[]]>([
    ['no audit', 3, []],
    ['the only devolução', 1, [A]],
  ])('reads nothing with %s', (_nome, listadas, auditorias) => {
    expect(montar(listadas, auditorias).result.current('dev-a')).toEqual({
      devolucoes: listadas,
      auditorias,
    });
    expect(h.ler).not.toHaveBeenCalled();
  });
});
