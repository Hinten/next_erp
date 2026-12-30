import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { EfeitoProblemaAnuncio, SituacaoProblemaAnuncio } from '@delfrance/schemas';

type Linha = { situacao: SituacaoProblemaAnuncio; efeito: EfeitoProblemaAnuncio };
type Condicao = [campo: keyof Linha, op: string, valor: unknown];
const h = vi.hoisted(() => ({ linhas: [] as unknown[] }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  where: (...condicao: unknown[]) => condicao,
  query: (_ref: unknown, ...condicoes: unknown[]) => condicoes,
  getCountFromServer: (condicoes: Condicao[]) => {
    const count = (h.linhas as Linha[]).filter((linha) =>
      condicoes.every(([campo, op, valor]) => op === '==' && linha[campo] === valor),
    ).length;
    return Promise.resolve({ data: () => ({ count }) });
  },
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/problemaAnuncioCollection', () => ({
  problemaAnuncioCollection: { ref: vi.fn() },
}));
import { useContagemProblemas } from './useContagemProblemas';

it('counts the open rows of the effects the page opens on, and no other', async () => {
  h.linhas = [
    { situacao: 'aberto', efeito: 'parado' },
    { situacao: 'aberto', efeito: 'penalizado' },
    { situacao: 'aberto', efeito: 'penalizado' },
    { situacao: 'aberto', efeito: 'removido' },
    { situacao: 'aberto', efeito: 'erro' },
    { situacao: 'ignorado', efeito: 'parado' },
    { situacao: 'resolvido', efeito: 'penalizado' },
  ];
  const client = new QueryClient();
  const { result } = renderHook(() => useContagemProblemas(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  expect(result.current).toBeNull();
  await waitFor(() => expect(result.current).toBe(3));
});
