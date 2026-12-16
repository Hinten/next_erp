// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { incidenteSchema, TIPO_INCIDENTE, TIPO_RESOLUCAO } from '@delfrance/schemas';
import type { PedidoFreteIncidente } from '@delfrance/integrations-freight-br/http-client';
import { FreteIncidente } from './FreteIncidente';

const client = vi.hoisted(() => ({ incidente: vi.fn(), conta: vi.fn(), agencias: vi.fn() }));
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
