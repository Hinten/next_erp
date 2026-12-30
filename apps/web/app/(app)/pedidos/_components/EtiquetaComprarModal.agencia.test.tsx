import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UF_SIGLA, type AgenciaPadrao } from '@delfrance/schemas';
import { FreightServerError } from '@delfrance/integrations-freight-br/http-client';
import { MantineTestProvider } from '@/lib/testing/mantine';

/** Which drop-off agency a label is bought for — the real hook and rule, a fake backend. */

const h = vi.hoisted(() => ({
  comprar: vi.fn(),
  agencias: vi.fn(),
  servicos: vi.fn(),
  situacaoEtiqueta: vi.fn(),
  resolved: {} as { reverso: boolean; agenciasPadrao: unknown[]; payload?: unknown },
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
const client = {
  comprar: h.comprar,
  agencias: h.agencias,
  servicos: h.servicos,
  situacaoEtiqueta: h.situacaoEtiqueta,
  conta: () => Promise.resolve({ balance: { balance: 500 } }),
};
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => client }));
vi.mock('./etiquetaActions', () => ({
  resolveEtiquetaCartInput: () =>
    Promise.resolve({
      ok: true,
      intFreteId: 'INT-1',
      payload: { service: 3 },
      remetente: { estado: 'SP', cidade: 'São Paulo' },
      ...h.resolved,
    }),
}));
vi.mock('@/lib/loja-integrada/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/loja-integrada/client')>()),
  useLojaIntegradaClient: () => null,
}));

import { EtiquetaComprarModal } from './EtiquetaComprarModal';

const PADRAO: AgenciaPadrao = {
  companyId: 2,
  companyNome: 'Jadlog',
  agenciaId: 12,
  agenciaNome: 'Agência B — Rua B, 2',
  uf: UF_SIGLA.SP,
  cidade: 'São Paulo',
};
const LISTA = [
  { id: 11, name: 'Agência A' },
  { id: 12, name: 'Agência B' },
];
const AUTOMATICA = /escolhida automaticamente: é só a primeira/;

function abrir(freteInicial: unknown = null, recompra = false) {
  render(
    // The lookup's own `retry` predicate still runs; only its backoff is dropped.
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } })}
    >
      <MantineTestProvider>
        <EtiquetaComprarModal
          opened
          onClose={() => undefined}
          pedido={{ numero: 42, freteInicial } as never}
          pedidoId="PED-1"
          intFreteId="INT-1"
          needsPostedConfirm={false}
          recompra={recompra}
        />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}
const campo = () =>
  screen.findByLabelText<HTMLInputElement>('Agência de postagem', { selector: 'input' });
async function comprar(name = 'Comprar etiqueta') {
  const botao = await screen.findByRole<HTMLButtonElement>('button', { name });
  await waitFor(() => {
    expect(botao.disabled).toBe(false);
    expect(botao.getAttribute('data-loading')).toBeNull();
  });
  fireEvent.click(botao);
  await waitFor(() => expect(h.comprar).toHaveBeenCalled());
}
const enviada = () => h.comprar.mock.calls[0]![2] as { agency?: number };

beforeEach(() => {
  vi.resetAllMocks();
  h.resolved = { reverso: false, agenciasPadrao: [] };
  h.agencias.mockResolvedValue({ agencies: LISTA });
  h.servicos.mockResolvedValue({
    servicos: [
      { id: 1, name: 'PAC', company: { id: 1, name: 'Correios' } },
      { id: 3, name: '.Package', company: { id: 2, name: 'Jadlog' } },
    ],
  });
  h.comprar.mockResolvedValue({ printLabelId: 'L', printUrl: 'https://x', tracking: null });
});
afterEach(cleanup);

describe('EtiquetaComprarModal — the drop-off agency', () => {
  it('buys for the integration default and says where to post, with no warning', async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
    expect(screen.getByText('Agência padrão da integração.')).toBeDefined();
    expect(screen.queryByText(AUTOMATICA)).toBeNull();
    await comprar();
    expect(enviada().agency).toBe(12);
    expect((await screen.findByText(/Poste em:/)).textContent).toContain('Agência B');
  });

  it("the operator's pick wins over the default", async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
    fireEvent.click(await campo());
    fireEvent.click(await screen.findByRole('option', { name: 'Agência A' }));
    await comprar();
    expect(enviada().agency).toBe(11);
  });

  it("near-miss: another carrier's default is not used — first of the list, with the warning", async () => {
    h.resolved.agenciasPadrao = [{ ...PADRAO, companyId: 9 }];
    abrir();
    expect(await screen.findByText(AUTOMATICA)).toBeDefined();
    await comprar();
    expect(enviada().agency).toBe(11);
  });

  it('lists the default of another city and buys for it', async () => {
    h.resolved.agenciasPadrao = [{ ...PADRAO, agenciaId: 50, cidade: 'Osasco' }];
    h.agencias.mockImplementation((_id: string, p: { city: string }) =>
      Promise.resolve({
        agencies: p.city === 'Osasco' ? [{ id: 50, name: 'Agência Osasco' }] : LISTA,
      }),
    );
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência Osasco'));
    await comprar();
    expect(enviada().agency).toBe(50);
  });

  it('warns when the default is gone and does not send it', async () => {
    h.resolved.agenciasPadrao = [{ ...PADRAO, agenciaId: 99 }];
    abrir();
    expect(await screen.findByText(/não aparece mais na lista/)).toBeDefined();
    await comprar();
    expect(enviada().agency).toBe(11);
  });

  it('a failed lookup still buys for the default, under its saved name', async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    h.agencias.mockRejectedValue(new FreightServerError('fora do ar', 502, null));
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência B — Rua B, 2'));
    await comprar();
    expect(enviada().agency).toBe(12);
  });

  it('a failed lookup with no default warns, and leaves the choice to the server', async () => {
    h.agencias.mockRejectedValue(new FreightServerError('fora do ar', 502, null));
    abrir();
    expect(await screen.findByText(/Não foi possível consultar as agências/)).toBeDefined();
    await comprar();
    expect(enviada()).not.toHaveProperty('agency');
  });

  const MANTEM = /vale a escolhida quando foi criada/;

  it('a pedido that already holds a label offers no agency and sends none', async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    abrir({ printLabelId: 'L', externalOptionData: { agency: 11 } });
    expect(await screen.findByText(MANTEM)).toBeDefined();
    await comprar();
    await screen.findByText(/Etiqueta comprada com sucesso/);
    expect(enviada()).not.toHaveProperty('agency');
    expect(h.agencias).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Agência de postagem')).toBeNull();
    expect(screen.getByText(MANTEM)).toBeDefined();
    expect(screen.queryByText(/Poste em:/)).toBeNull();
  });

  it('believes the server when it resumed a label this screen did not know of', async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    h.comprar.mockResolvedValue({
      printLabelId: 'L',
      printUrl: 'https://x',
      tracking: null,
      retomada: true,
    });
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
    await comprar();
    expect(await screen.findByText(MANTEM)).toBeDefined();
    expect(screen.queryByText(/Poste em:/)).toBeNull();
  });

  it('near-miss: a retry the server bought FRESH does say where to post', async () => {
    h.resolved.agenciasPadrao = [PADRAO];
    h.comprar.mockRejectedValueOnce(new FreightServerError('recusou', 502, null));
    h.comprar.mockResolvedValue({
      printLabelId: 'L',
      printUrl: 'https://x',
      tracking: null,
      retomada: false,
    });
    abrir();
    await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
    await comprar();
    await comprar();
    expect((await screen.findByText(/Poste em:/)).textContent).toContain('Agência B');
  });

  describe('buying over the label the pedido holds', () => {
    // The old label was bought for agency 11, and the payload starts with it.
    const ANTIGA = { printLabelId: 'old', externalOptionData: { agency: 11 } };
    const situacao = (s: string) =>
      h.situacaoEtiqueta.mockResolvedValue({
        printLabelId: 'old',
        situacao: s,
        tracking: null,
        impedimento: null,
      });
    const confirmar = async () =>
      fireEvent.click(await screen.findByLabelText('Confirmo a compra de uma nova etiqueta'));
    beforeEach(() => {
      h.resolved.payload = { service: 3, agency: 11 };
      situacao('cancelada');
    });

    it('⭐ a replacement is a NEW label: default agency offered, sent and shown', async () => {
      h.resolved.agenciasPadrao = [PADRAO];
      abrir(ANTIGA, true);
      await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
      expect(screen.queryByText(MANTEM)).toBeNull();
      await confirmar();
      await comprar('Comprar nova etiqueta');
      expect(enviada().agency).toBe(12);
      expect((await screen.findByText(/Poste em:/)).textContent).toContain('Agência B');
    });

    it("the operator's pick goes out on a replacement", async () => {
      h.resolved.agenciasPadrao = [PADRAO];
      abrir(ANTIGA, true);
      await waitFor(async () => expect((await campo()).value).toBe('Agência B'));
      fireEvent.click(await campo());
      fireEvent.click(await screen.findByRole('option', { name: 'Agência A' }));
      await confirmar();
      await comprar('Comprar nova etiqueta');
      expect(enviada().agency).toBe(11);
    });

    it("⚠️ an unreadable list never sends the OLD label's agency unseen", async () => {
      h.agencias.mockRejectedValue(new FreightServerError('fora do ar', 502, null));
      abrir(ANTIGA, true);
      expect(await screen.findByText(/ela será escolhida automaticamente/)).toBeDefined();
      await confirmar();
      await comprar('Comprar nova etiqueta');
      expect(enviada().agency).toBeUndefined();
    });

    it('NEAR-MISS: an unpaid label is resumed — no picker, no lookup, its own agency', async () => {
      situacao('nao-paga');
      h.resolved.agenciasPadrao = [PADRAO];
      abrir(ANTIGA, true);
      expect(await screen.findByText(MANTEM)).toBeDefined();
      await comprar('Continuar compra');
      expect(enviada().agency).not.toBe(12);
      expect(h.agencias).not.toHaveBeenCalled();
      await screen.findByText(/Etiqueta comprada com sucesso/);
      expect(screen.queryByText(/Poste em:/)).toBeNull();
    });
  });

  it('asks for the service list only when there is a default to match', async () => {
    abrir();
    await campo();
    expect(h.servicos).not.toHaveBeenCalled();
  });
});
