/**
 * "Atualizar preços na loja" through the REAL conta page: what the component's
 * own test cannot show is that the PAGE mounts it with a key per conta. Next
 * reuses the page across a param-only navigation, so without that key the dialog
 * opened on conta A, its ticked option and its late answer would all sit on
 * conta B's page.
 *
 * Real: the page and the action. Replaced: the price registry's verdict (the
 * channel's caps still say no), the client, the route's params, and everything
 * else the page mounts.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { RespostaAtualizacaoPrecoLi } from '@delfrance/schemas';

import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

const CONTA_A = 'conta-falsa-a';
const CONTA_B = 'conta-falsa-b';
const TITULO = 'Atualizar preços na loja';
const BAIXAR = 'Permitir baixar preços';

const h = vi.hoisted(() => ({
  contaId: '',
  backend: null as unknown as import('@/lib/loja-integrada/client').EstadoBackendLojaIntegrada,
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: h.contaId }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/lib/auth', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth')>()),
  useAuth: () => ({ user: { uid: 'u1' } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => h.backend,
}));
vi.mock('@/lib/marketplace/preco/registry', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/preco/registry')>()),
  suportePrecoDoCanal: () => ({ suportado: true }),
}));
vi.mock('@delfrance/ui', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/ui')>()),
  ObjectView: ({ recordId }: { recordId: string }) => <div data-testid="conta">{recordId}</div>,
}));
vi.mock('@/app/(app)/canais/loja-integrada/_components/useFreteDaContaLi', () => ({
  intFreteIdDe: () => null,
  useFreteDaContaLi: () => ({ estado: 'ausente' }),
}));
vi.mock('@/app/(app)/canais/loja-integrada/_components/ContaLojaIntegradaPanel', () => ({
  ContaLojaIntegradaPanel: () => null,
}));
vi.mock('@/app/(app)/canais/loja-integrada/_components/ImportacoesDaContaLi', () => ({
  ImportacoesDaContaLi: () => null,
}));
vi.mock('@/app/(app)/canais/_components/RecalcularPrecosCanalAction', () => ({
  RecalcularPrecosCanalAction: () => null,
}));

const { default: ContaLojaIntegradaPage } = await import('./page');

const arvore = () => (
  <MantineTestProvider>
    <ContaLojaIntegradaPage />
  </MantineTestProvider>
);
const abrir = () => fireEvent.click(screen.getByRole('button', { name: TITULO }));
const confirmar = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Atualizar preços' });
const opcaoBaixar = () => screen.getByRole<HTMLInputElement>('checkbox', { name: BAIXAR });

beforeEach(() => {
  h.contaId = CONTA_A;
});

it('⭐ conta A to conta B with a request in flight: closed, A’s answer never shown, B asks for itself', async () => {
  const respostas = new Map<string, (r: RespostaAtualizacaoPrecoLi) => void>();
  const atualizarPrecos = vi.fn(
    (integracaoId: string, _corpo: { permitirBaixar?: boolean }) =>
      new Promise<RespostaAtualizacaoPrecoLi>((resolver) => respostas.set(integracaoId, resolver)),
  );
  h.backend = { client: lojaIntegradaClientFalso({ atualizarPrecos }), indisponivel: null };
  const frase = (id: string) => `Frase do backend para ${id}.`;
  const responder = (id: string) =>
    act(async () => {
      respostas.get(id)!({
        execucaoId: 'estoque-reconcile-preco-falsa',
        modo: 'on',
        permitirBaixar: false,
        chamadas: true,
        mensagem: frase(id),
      });
      await Promise.resolve();
    });

  const view = render(arvore());
  expect(screen.getByText(/^Recalcular altera só os preços do ERP\./)).toBeTruthy();
  abrir();
  fireEvent.click(opcaoBaixar());
  fireEvent.click(confirmar());
  expect(screen.queryByRole('dialog', { name: TITULO })).not.toBeNull();

  h.contaId = CONTA_B;
  view.rerender(arvore());
  expect(screen.getByTestId('conta').textContent).toBe(CONTA_B);
  expect(screen.queryByRole('dialog', { name: TITULO })).toBeNull();

  await responder(CONTA_A);
  expect(screen.queryByText(frase(CONTA_A))).toBeNull();

  abrir();
  expect(screen.queryByText(frase(CONTA_A))).toBeNull();
  fireEvent.click(confirmar());
  await responder(CONTA_B);
  expect(screen.getByRole('status').textContent).toBe(frase(CONTA_B));
  expect(atualizarPrecos.mock.calls).toEqual([
    [CONTA_A, { permitirBaixar: true }],
    [CONTA_B, { permitirBaixar: false }],
  ]);
});
