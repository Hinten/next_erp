import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  auditoriaDevolucaoInicial,
  type Pedido,
} from '@delfrance/schemas';
import type { AuditoriasLocalizadas, RecusaAuditoria } from '@delfrance/data/pedido';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  concedidas: { value: 0n },
  localizar: vi.fn(),
  conferir: vi.fn(),
  erro: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('@delfrance/data/pedido', () => ({ localizarAuditoriasDevolucao: h.localizar }));
vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: (exigidas: bigint) => ({
    allowed: (h.concedidas.value & exigidas) === exigidas,
    loading: false,
  }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/pedidos/clientPort', () => ({ createClientPedidoPort: () => ({}) }));
vi.mock('@/lib/notifications/showErrorNotification', () => ({ showErrorNotification: h.erro }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));
vi.mock('@/lib/devolucao/auditoriaMarketplace', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/devolucao/auditoriaMarketplace')>()),
  useAuditoriaMarketplace: () => ({ conferir: h.conferir, ciente: vi.fn() }),
}));

const { mensagemDaRecusa, useAuditarDevolucaoAction } = await import('./useAuditarDevolucaoAction');
const { AuditarDevolucaoButton } = await import('./AuditarDevolucaoButton');

const TODAS = PERM.pedido.read | PERM.pedido.write | PERM.integracao.read | PERM.fiscal.read;

/** Mock ids only — no real store data. */
function candidata(n: number) {
  return {
    entradaId: `dev-${n}`,
    pedidoOrigemId: 'venda-1',
    entradaNumero: `DEV-${n}`,
    origemNumero: 'VENDA-1',
    alvo: {
      situacao: 'agendada' as const,
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      integracaoId: 'conta-1',
      pedidoOrigemId: 'venda-1',
      entradaId: `dev-${n}`,
    },
  };
}
function recusada(n: number, recusa: RecusaAuditoria) {
  const { alvo: _alvo, ...par } = candidata(n);
  return { ...par, recusa };
}
function localizadas(over: Partial<AuditoriasLocalizadas>): AuditoriasLocalizadas {
  return { candidatas: [], recusadas: [], recusa: null, ...over };
}

let pendente: Promise<void> | void;
function Harness() {
  const { action, element } = useAuditarDevolucaoAction();
  return (
    <MantineTestProvider>
      {element}
      {action && (
        <button
          type="button"
          onClick={() => {
            pendente = action.run([{ id: 'venda-1', path: 'pedidos/venda-1', data: {} as Pedido }]);
          }}
        >
          {action.label}
        </button>
      )}
    </MantineTestProvider>
  );
}
async function clicar() {
  fireEvent.click(screen.getByText('Auditar devolução'));
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  h.concedidas.value = TODAS;
  pendente = undefined;
  h.conferir.mockResolvedValue(
    auditoriaDevolucaoInicial({
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      entradaId: 'dev-1',
      integracaoId: 'conta-1',
      criadaEmUs: 1_800_000_000_000_000,
    }),
  );
});

describe('useAuditarDevolucaoAction', () => {
  it('one devolução: checks it straight away, from fresh docs', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1)] }));
    render(<Harness />);
    await clicar();
    expect(h.localizar).toHaveBeenCalledWith(expect.anything(), 'venda-1');
    expect(h.conferir).toHaveBeenCalledWith(candidata(1).alvo);
    expect(
      await screen.findByText(/^Próxima conferência automática: a partir de \d{2}\/\d{2}$/),
    ).toBeTruthy();
  });

  it('several: asks first, then checks only the chosen one', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1), candidata(2)] }));
    render(<Harness />);
    await clicar();
    expect(h.conferir).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Devolução DEV-2 · Venda VENDA-1' }));
    await act(async () => {});
    expect(h.conferir.mock.calls).toEqual([[candidata(2).alvo]]);
  });

  it('several, then "Voltar": checks nothing', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1), candidata(2)] }));
    render(<Harness />);
    await clicar();
    fireEvent.click(await screen.findByRole('button', { name: 'Voltar' }));
    await act(async () => {
      await pendente;
    });
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it('one can and one cannot: shows why the other is left out', async () => {
    h.localizar.mockResolvedValue(
      localizadas({
        candidatas: [candidata(1)],
        recusadas: [recusada(2, { motivo: 'operacaoSemAuditoria', operacaoNome: 'Antiga' })],
      }),
    );
    render(<Harness />);
    await clicar();
    expect(await screen.findByText(/DEV-2.*na operação “Antiga”/)).toBeTruthy();
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it.each([
    localizadas({ recusa: { motivo: 'semDevolucao' } }),
    localizadas({ recusadas: [recusada(1, { motivo: 'semDevolucao' })] }),
  ])('nothing to audit: says why and calls no backend', async (r) => {
    h.localizar.mockResolvedValue(r);
    render(<Harness />);
    await clicar();
    expect(h.erro).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Este pedido não tem devolução vinculada.' }),
    );
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it('a second click while the first is still reading starts nothing', async () => {
    h.localizar.mockReturnValue(new Promise(() => {}));
    render(<Harness />);
    await clicar();
    await clicar();
    expect(h.localizar).toHaveBeenCalledTimes(1);
  });

  it('a Firestore failure is shown, and the action works again after it', async () => {
    h.localizar.mockRejectedValue(new FirebaseError('permission-denied', 'sem acesso'));
    render(<Harness />);
    await clicar();
    expect(h.erro).toHaveBeenCalledWith(expect.objectContaining({ message: 'sem acesso' }));
    await clicar();
    expect(h.localizar).toHaveBeenCalledTimes(2);
  });

  it('rethrows an unexpected error', async () => {
    h.localizar.mockRejectedValue(new TypeError('bug'));
    render(<Harness />);
    fireEvent.click(screen.getByText('Auditar devolução'));
    await expect(pendente).rejects.toBeInstanceOf(TypeError);
    expect(h.erro).not.toHaveBeenCalled();
  });

  // The route needs only pedido write, but the browser also reads the origin's
  // integração and the devolução's operação: without them it could only fail.
  it.each([
    ['pedido write', PERM.pedido.write],
    ['integração read', PERM.integracao.read],
    ['fiscal read', PERM.fiscal.read],
  ])('is absent without %s, in the list and in the tab', (_nome, falta) => {
    h.concedidas.value = TODAS & ~falta;
    render(<Harness />);
    render(
      <MantineTestProvider>
        <AuditarDevolucaoButton pedidoId="venda-1" />
      </MantineTestProvider>,
    );
    expect(screen.queryByText('Auditar devolução')).toBeNull();
  });
});

describe('AuditarDevolucaoButton', () => {
  it('audits its own pedido', async () => {
    h.localizar.mockResolvedValue(localizadas({ candidatas: [candidata(1)] }));
    render(
      <MantineTestProvider>
        <AuditarDevolucaoButton pedidoId="venda-1" />
      </MantineTestProvider>,
    );
    await clicar();
    expect(h.localizar).toHaveBeenCalledWith(expect.anything(), 'venda-1');
    expect(h.conferir).toHaveBeenCalledWith(candidata(1).alvo);
  });
});

describe('mensagemDaRecusa', () => {
  it('names the operação whose switch is off', () => {
    expect(mensagemDaRecusa({ motivo: 'operacaoSemAuditoria', operacaoNome: 'Dev ML' })).toBe(
      'Ative “Auditar devolução no marketplace” na operação “Dev ML” e tente de novo.',
    );
  });
});
