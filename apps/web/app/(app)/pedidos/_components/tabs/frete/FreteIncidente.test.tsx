// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { incidenteSchema, TIPO_INCIDENTE, TIPO_RESOLUCAO } from '@delfrance/schemas';
import {
  FreightPrecoCarrinhoError,
  type PedidoFreteIncidente,
} from '@delfrance/integrations-freight-br/http-client';
import { FreteIncidente } from './FreteIncidente';

const client = vi.hoisted(() => ({ incidente: vi.fn(), conta: vi.fn(), agencias: vi.fn() }));
const intFrete = vi.hoisted(() => ({ ler: vi.fn() }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: intFrete.ler,
}));
vi.mock('@/lib/data/intFreteCollection', () => ({
  intFreteCollection: { docRef: (_db: unknown, _p: unknown, id: string) => id },
}));
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => client }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('./IntegracaoFreteSelect', () => ({
  IntegracaoFreteSelect: ({ onChange }: { onChange: (id: string) => void }) => (
    <button type="button" onClick={() => onChange('me')}>
      Conta ME
    </button>
  ),
}));
afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  client.conta.mockResolvedValue({ balance: { balance: 40 } });
  client.agencias.mockResolvedValue({ agencies: [] });
  const remetente = {
    nome: 'Ana',
    endereco: 'Rua Um, 2',
    cidade: 'Porto Alegre',
    uf: 'RS',
    cep: '90123456',
  };
  client.incidente.mockImplementation(async (req: PedidoFreteIncidente) => {
    switch (req.acao) {
      case 'preparar':
        return {
          tipo: 'preparo',
          resumo: {
            versao: 'v',
            remetente,
            destinatario: { ...remetente, nome: 'Loja', endereco: 'Rua Dois, 3' },
            itens: [{ nome: 'Camisa', quantidade: 2, unitario: 25 }],
            volumes: [{ height: 10, width: 15, length: 20, weight: 1 }],
            email: 'a@example.org',
            telefone: '51988887777',
          },
        };
      case 'cotar':
        return { tipo: 'cotacao', opcoes: [{ id: 1, name: 'PAC', price: 20 }] };
      case 'dace':
      case 'imprimir':
        return { tipo: 'documento', url: 'https://example.com/frete' };
      case 'comprar':
      case 'consultar':
      case 'retomar':
        return { tipo: 'situacao', id: 'x', gerado: true, codigo: '123' };
    }
  });
});
function montar(resolucao: unknown, disabled = false) {
  render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <FreteIncidente
          pedidoId="p"
          incidenteId="i"
          disabled={disabled}
          incidente={incidenteSchema.parse({ tipo: TIPO_INCIDENTE.devolucao, resolucao })}
        />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}
const tipo = TIPO_RESOLUCAO.etiquetaDeDevolucao;
it('only offers return actions, requires confirmation and invalidates the quote on edits', async () => {
  montar({ tipo });
  expect(screen.queryByText('Nova etiqueta de envio')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Código de devolução' }));
  fireEvent.click(screen.getByText('Conta ME'));
  await screen.findByText('Rua Um, 2');
  async function cotar() {
    fireEvent.click(screen.getByText('Cotar frete'));
    fireEvent.click(
      await screen.findByLabelText('Transportadora e serviço', { selector: 'input' }),
    );
    fireEvent.click(await screen.findByRole('option', { name: /PAC/ }));
  }
  await cotar();
  const compra = () => screen.getByRole('button', { name: /Comprar código/ }) as HTMLButtonElement;
  expect(compra().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  expect(compra().disabled).toBe(false);
  fireEvent.change(screen.getByLabelText(/Quantidade de Camisa/), { target: { value: '1' } });
  expect(screen.queryByRole('button', { name: /Comprar código/ })).toBeNull();
  await cotar();
  expect(compra().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(compra());
  await waitFor(() =>
    expect(client.incidente).toHaveBeenCalledWith(
      expect.objectContaining({
        acao: 'comprar',
        operacao: 'codigo',
        confirmacao: 'codigo',
        dados: expect.objectContaining({ itens: [{ linha: 0, quantidade: 1 }] }),
      }),
    ),
  );
});
/** Open the return-label modal, pick the account, wait for the review. */
async function abrirDevolucao() {
  montar({ tipo });
  fireEvent.click(screen.getByRole('button', { name: 'Etiqueta de devolução' }));
  fireEvent.click(screen.getByText('Conta ME'));
  await screen.findByText('Rua Um, 2');
}
async function cotarPac() {
  fireEvent.click(screen.getByText('Cotar frete'));
  fireEvent.click(await screen.findByLabelText('Transportadora e serviço', { selector: 'input' }));
  fireEvent.click(await screen.findByRole('option', { name: /PAC/ }));
  // A return looks up drop-off agencies first; the confirmation waits for it.
  await waitFor(() => expect(screen.queryByText('Buscando agências de postagem…')).toBeNull());
}
const compras = () =>
  client.incidente.mock.calls
    .map(([req]) => req as PedidoFreteIncidente)
    .filter((req) => req.acao === 'comprar');

it('shows a loader while the freight data loads after picking the account', async () => {
  let liberar!: () => void;
  const preparoPendente = new Promise<void>((resolve) => (liberar = resolve));
  const padrao = client.incidente.getMockImplementation()!;
  client.incidente.mockImplementation(async (req: PedidoFreteIncidente) => {
    if (req.acao === 'preparar') await preparoPendente;
    return padrao(req);
  });
  montar({ tipo });
  fireEvent.click(screen.getByRole('button', { name: 'Etiqueta de devolução' }));
  expect(screen.queryByText('Carregando dados do frete…')).toBeNull();
  fireEvent.click(screen.getByText('Conta ME'));
  expect(await screen.findByText('Carregando dados do frete…')).toBeDefined();
  liberar();
  await screen.findByText('Rua Um, 2');
  expect(screen.queryByText('Carregando dados do frete…')).toBeNull();
});
it('shows a spinner for the balance until Melhor Envio answers, and "Indisponível" only after a failure', async () => {
  let falhar!: (e: Error) => void;
  client.conta.mockImplementationOnce(
    () => new Promise((_, reject: (e: Error) => void) => (falhar = reject)),
  );
  montar({ tipo });
  fireEvent.click(screen.getByRole('button', { name: 'Etiqueta de devolução' }));
  fireEvent.click(screen.getByText('Conta ME'));
  expect(await screen.findByText('carregando…')).toBeDefined();
  expect(screen.queryByText('Indisponível')).toBeNull();
  falhar(new Error('sem saldo'));
  expect(await screen.findByText('Indisponível')).toBeDefined();
  expect(screen.queryByText('carregando…')).toBeNull();
});
it('near-miss: a balance that loads shows the value, never the spinner', async () => {
  await abrirDevolucao();
  expect(await screen.findByText(/R\$\s40,00/)).toBeDefined();
  expect(screen.queryByText('carregando…')).toBeNull();
});
it('scrolls the modal to the freight options once per new quote', async () => {
  // Mantine's own Combobox scrolls its options too: count only calls on an
  // element holding the picker, judged at call time (a re-quote remounts it).
  let rolagens = 0;
  const rolar = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
    this: Element,
  ) {
    if (
      this instanceof HTMLElement &&
      within(this).queryByLabelText('Transportadora e serviço', { selector: 'input' })
    )
      rolagens += 1;
  });
  const paraOpcoes = () => rolagens;
  try {
    await abrirDevolucao();
    await cotarPac();
    expect(paraOpcoes()).toBe(1);
    expect(rolar).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    // Picking a service is not a new quote.
    fireEvent.click(screen.getByLabelText('Transportadora e serviço', { selector: 'input' }));
    fireEvent.click(await screen.findByRole('option', { name: /PAC/ }));
    expect(paraOpcoes()).toBe(1);
    await cotarPac();
    expect(paraOpcoes()).toBe(2);
  } finally {
    rolar.mockRestore();
  }
});
it('offers to buy at the cart price when Melhor Envio charges more than the quote', async () => {
  await abrirDevolucao();
  await cotarPac();
  const mensagem =
    'O Melhor Envio cobra R$ 23,50 no carrinho; a cotação confirmada era R$ 20,00. Nada foi pago.';
  client.incidente.mockRejectedValueOnce(
    new FreightPrecoCarrinhoError(
      mensagem,
      { precoCarrinho: 23.5, precoCotado: 20, seguroCarrinho: 50 },
      {},
    ),
  );
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(
    screen.getByRole('button', { name: /Comprar etiqueta de devolução · R\$\s20,00/ }),
  );
  expect(await screen.findByText(mensagem)).toBeDefined();
  expect(screen.getByText(/Para comprar por R\$\s23,50, confirme de novo/)).toBeDefined();
  const comprar = screen.getByRole('button', {
    name: /Comprar etiqueta de devolução · R\$\s23,50/,
  }) as HTMLButtonElement;
  // The higher price needs its own confirmation.
  expect(comprar.disabled).toBe(true);
  let liberar!: () => void;
  const padrao = client.incidente.getMockImplementation()!;
  client.incidente.mockImplementationOnce(async (req: PedidoFreteIncidente) => {
    await new Promise<void>((resolve) => (liberar = resolve));
    return padrao(req);
  });
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(comprar);
  await waitFor(() => expect(compras()).toHaveLength(2));
  // While the retry runs, the offer keeps saying what it is about.
  expect(screen.getByText(mensagem)).toBeDefined();
  liberar();
  // The quote stays the quote; the dearer cart is accepted at exactly its price.
  expect(compras().map((r) => (r.acao === 'comprar' ? [r.preco, r.precoAceito] : null))).toEqual([
    [20, undefined],
    [20, 23.5],
  ]);
});
it('near-miss: picking another drop-off agency drops the accepted cart price', async () => {
  client.agencias.mockResolvedValue({
    agencies: [
      { id: 7, name: 'Agência Centro' },
      { id: 8, name: 'Agência Norte' },
    ],
  });
  await abrirDevolucao();
  await cotarPac();
  client.incidente.mockRejectedValueOnce(
    new FreightPrecoCarrinhoError(
      'caro',
      { precoCarrinho: 23.5, precoCotado: 20, seguroCarrinho: null },
      {},
    ),
  );
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(screen.getByRole('button', { name: /· R\$\s20,00/ }));
  await screen.findByText(/Para comprar por R\$\s23,50/);
  fireEvent.click(screen.getByLabelText('Agência de postagem', { selector: 'input' }));
  fireEvent.click(await screen.findByRole('option', { name: /Agência Norte/ }));
  expect(screen.queryByText(/Para comprar por/)).toBeNull();
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(
    screen.getByRole('button', { name: /Comprar etiqueta de devolução · R\$\s20,00/ }),
  );
  await waitFor(() => expect(compras()).toHaveLength(2));
  expect(compras()[1]).toMatchObject({ agencia: 8, preco: 20 });
  expect(compras()[1]).not.toHaveProperty('precoAceito');
});
/** Two agencies, the default being the SECOND, on a Jadlog quote. */
function comAgenciaPadrao() {
  client.agencias.mockResolvedValue({
    agencies: [
      { id: 7, name: 'Agência Centro' },
      { id: 8, name: 'Agência Norte' },
    ],
  });
  intFrete.ler.mockResolvedValue({
    data: () => ({
      agenciasPadrao: [
        {
          companyId: 2,
          companyNome: 'Jadlog',
          agenciaId: 8,
          agenciaNome: 'Agência Norte',
          uf: 'RS',
          cidade: 'Porto Alegre',
        },
      ],
    }),
  });
  const original = client.incidente.getMockImplementation()!;
  client.incidente.mockImplementation(async (req: PedidoFreteIncidente) =>
    req.acao === 'cotar'
      ? {
          tipo: 'cotacao',
          opcoes: [{ id: 3, name: 'PAC', price: 20, company: { id: 2, name: 'Jadlog' } }],
        }
      : original(req),
  );
}
it('a new shipment to the customer opens with the integration default agency', async () => {
  comAgenciaPadrao();
  render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <FreteIncidente
          pedidoId="p"
          incidenteId="i"
          incidente={incidenteSchema.parse({
            tipo: TIPO_INCIDENTE.outros,
            resolucao: { tipo: TIPO_RESOLUCAO.enviadoOutroItem },
          })}
        />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Nova etiqueta de envio' }));
  fireEvent.click(screen.getByText('Conta ME'));
  await screen.findByText('Rua Um, 2');
  fireEvent.click(screen.getByLabelText(/permite declaração de conteúdo/));
  await cotarPac();
  expect(await screen.findByText('Agência padrão da integração.')).toBeDefined();
  fireEvent.click(screen.getByLabelText(/Confirmo que a loja/));
  fireEvent.click(screen.getByRole('button', { name: /Comprar novo envio ao cliente/ }));
  await waitFor(() => expect(compras()).toHaveLength(1));
  expect(compras()[0]).toMatchObject({ agencia: 8 });
});
it('near-miss: a RETURN ignores the default — the customer posts it, not the store', async () => {
  comAgenciaPadrao();
  await abrirDevolucao();
  await cotarPac();
  expect(await screen.findByText(/Confira com o cliente onde ele vai postar/)).toBeDefined();
  expect(intFrete.ler).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(screen.getByRole('button', { name: /Comprar etiqueta de devolução ·/ }));
  await waitFor(() => expect(compras()).toHaveLength(1));
  expect(compras()[0]).toMatchObject({ agencia: 7 });
});
it('near-miss: a re-quote drops the accepted cart price', async () => {
  await abrirDevolucao();
  await cotarPac();
  client.incidente.mockRejectedValueOnce(
    new FreightPrecoCarrinhoError(
      'caro',
      { precoCarrinho: 23.5, precoCotado: 20, seguroCarrinho: null },
      {},
    ),
  );
  fireEvent.click(screen.getByLabelText(/Confirmo que o cliente/));
  fireEvent.click(screen.getByRole('button', { name: /· R\$\s20,00/ }));
  await screen.findByText(/Para comprar por R\$\s23,50/);
  await cotarPac();
  expect(screen.queryByText(/Para comprar por/)).toBeNull();
  expect(
    screen.getByRole('button', { name: /Comprar etiqueta de devolução · R\$\s20,00/ }),
  ).toBeDefined();
});
it('keeps an insured value of R$ 1 editable and sends a cleared field as R$ 1', async () => {
  await abrirDevolucao();
  const seguro = screen.getByLabelText(/Valor segurado/);
  expect(screen.getByText(/Soma dos itens: R\$\s50,00 · mínimo R\$\s1,00/)).toBeDefined();
  fireEvent.change(seguro, { target: { value: '' } });
  fireEvent.blur(seguro);
  fireEvent.click(screen.getByText('Cotar frete'));
  await waitFor(() =>
    expect(client.incidente).toHaveBeenCalledWith(
      expect.objectContaining({ acao: 'cotar', dados: expect.objectContaining({ seguro: 1 }) }),
    ),
  );
});
it('blocks purchase while edits are unsaved', () => {
  montar({ tipo }, true);
  expect(
    (screen.getByRole('button', { name: 'Etiqueta de devolução' }) as HTMLButtonElement).disabled,
  ).toBe(true);
});
it('offers the code and DACE without printing a label after reload', () => {
  montar({
    tipo,
    frete: {
      estado: 'aguardandoPostagem',
      ehReverso: true,
      operacaoIncidente: 'codigo',
      printLabelId: 'x',
      codigoDevolucao: 'ABC',
    },
  });
  expect(screen.getByText('ABC')).toBeDefined();
  expect(screen.getByText('Copiar código de devolução')).toBeDefined();
  expect(screen.getByText('Baixar declaração (PDF)')).toBeDefined();
  expect(screen.queryByText('Reimprimir etiqueta')).toBeNull();
});

it.each(['imprimir', 'dace'])(
  'opens %s for the stored shipment only, with a fallback for popup blockers',
  async (acao) => {
    const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      montar({
        tipo,
        frete: {
          estado: 'aguardandoPostagem',
          ehReverso: true,
          operacaoIncidente: 'devolucao',
          printLabelId: 'x',
        },
      });
      const url = 'https://example.com/frete';
      client.incidente.mockResolvedValueOnce({ tipo: 'documento', url });
      fireEvent.click(
        screen.getByText(acao === 'dace' ? 'Baixar declaração (PDF)' : 'Reimprimir etiqueta'),
      );
      const link = await screen.findByRole('link');
      expect(link.getAttribute('href')).toBe(url);
      expect(abrir).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer');
      expect(client.incidente).toHaveBeenCalledWith({ acao, pedidoId: 'p', incidenteId: 'i' });
    } finally {
      abrir.mockRestore();
    }
  },
);
it('copies the generated code to the clipboard', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    montar({
      tipo,
      frete: {
        estado: 'aguardandoPostagem',
        operacaoIncidente: 'codigo',
        codigoDevolucao: 'RET-1',
        printLabelId: 'x',
        ehReverso: true,
      },
    });
    fireEvent.click(screen.getByText('Copiar código de devolução'));
    await screen.findByText('Copiado');
    expect(writeText).toHaveBeenCalledWith('RET-1');
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
