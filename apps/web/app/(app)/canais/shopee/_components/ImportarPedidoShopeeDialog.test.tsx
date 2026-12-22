import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  SHOPEE_PEDIDO_NAO_ENCONTRADO,
  STATUS_IMPORTACAO_PEDIDO_SHOPEE,
  type RespostaImportarPedidoShopee,
} from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { shopeeClientFalso } from '@/lib/testing/shopeeClientFalso';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  type ShopeeClient,
} from '@/lib/shopee/client';
import { ImportarPedidoShopeeDialog } from './ImportarPedidoShopeeDialog';

const h = vi.hoisted(() => ({
  importarPedido: vi.fn<ShopeeClient['importarPedido']>(),
}));

vi.mock('@/lib/shopee/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shopee/client')>()),
  useShopeeClient: () => shopeeClientFalso({ importarPedido: h.importarPedido }),
}));

const CONTA = { id: 'conta-a', nome: 'Loja A' };
const ORDER_SN = '260910KjBHUJDM';
const RESULTADO = { pedidoId: 'pedido-a', status: STATUS_IMPORTACAO_PEDIDO_SHOPEE.criado };
const RESULTADO_INCERTO =
  'Não foi possível confirmar o resultado da importação. Tente o mesmo número novamente.';
const PEDIDO_NAO_ENCONTRADO = 'Pedido não encontrado na loja Shopee selecionada.';

function renderDialog() {
  const onClose = vi.fn();
  render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <ImportarPedidoShopeeDialog conta={CONTA} onClose={onClose} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  return {
    onClose,
    numero: screen.getByRole<HTMLInputElement>('textbox', { name: 'Número do pedido' }),
    importar: screen.getByRole<HTMLButtonElement>('button', { name: 'Importar pedido' }),
  };
}

beforeEach(() => {
  h.importarPedido.mockReset();
});

describe('ImportarPedidoShopeeDialog', () => {
  it('requires one order number and submits it for the selected account', async () => {
    h.importarPedido.mockResolvedValue(RESULTADO);
    const { numero, importar } = renderDialog();
    expect(screen.getByText(CONTA.nome)).toBeTruthy();
    expect(importar.disabled).toBe(true);

    fireEvent.change(numero, { target: { value: 'A,B' } });
    expect(screen.getByText('Informe um único número.')).toBeTruthy();
    expect(importar.disabled).toBe(true);
    expect(h.importarPedido).not.toHaveBeenCalled();

    fireEvent.change(numero, { target: { value: ` ${ORDER_SN} ` } });
    fireEvent.click(importar);
    expect(await screen.findByText('Pedido importado com sucesso.')).toBeTruthy();
    expect(h.importarPedido).toHaveBeenCalledExactlyOnceWith({
      integracaoId: CONTA.id,
      orderSn: ORDER_SN,
    });
  });

  it('prevents a second submission and keeps the dialog open until the request settles', async () => {
    let concluir!: (resultado: RespostaImportarPedidoShopee) => void;
    const pendente = new Promise<RespostaImportarPedidoShopee>((resolve) => {
      concluir = resolve;
    });
    h.importarPedido.mockReturnValue(pendente);
    const { numero, importar, onClose } = renderDialog();
    fireEvent.change(numero, { target: { value: ORDER_SN } });
    const form = importar.closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(numero.disabled).toBe(true));
    expect(h.importarPedido).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.keyDown(numero, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    concluir(RESULTADO);
    expect(await screen.findByText('Pedido importado com sucesso.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    [STATUS_IMPORTACAO_PEDIDO_SHOPEE.atualizado, 'Pedido atualizado com sucesso.'],
    [STATUS_IMPORTACAO_PEDIDO_SHOPEE.semAlteracoes, 'O pedido já estava atualizado.'],
  ] as const)('shows the outcome %s', async (status, mensagem) => {
    h.importarPedido.mockResolvedValue({ ...RESULTADO, status });
    const { numero, importar } = renderDialog();
    fireEvent.change(numero, { target: { value: ORDER_SN } });
    fireEvent.click(importar);
    expect(await screen.findByText(mensagem)).toBeTruthy();
  });

  it.each([
    [new ShopeeClientHttpError('Gateway timeout', 504, null), RESULTADO_INCERTO],
    [new ShopeeClientNetworkError('Connection lost', new TypeError()), RESULTADO_INCERTO],
    [
      new ShopeeClientHttpError(PEDIDO_NAO_ENCONTRADO, 404, SHOPEE_PEDIDO_NAO_ENCONTRADO),
      PEDIDO_NAO_ENCONTRADO,
    ],
  ] as const)('keeps the entered number and offers a retry after %s', async (err, mensagem) => {
    h.importarPedido.mockRejectedValueOnce(err).mockResolvedValueOnce(RESULTADO);
    const { numero, importar } = renderDialog();
    fireEvent.change(numero, { target: { value: ORDER_SN } });
    fireEvent.click(importar);
    expect(await screen.findByText(mensagem)).toBeTruthy();
    expect(numero.value).toBe(ORDER_SN);
    expect(h.importarPedido).toHaveBeenCalledTimes(1);

    fireEvent.click(importar);
    expect(await screen.findByText('Pedido importado com sucesso.')).toBeTruthy();
    expect(h.importarPedido).toHaveBeenCalledTimes(2);
    expect(h.importarPedido).toHaveBeenLastCalledWith({
      integracaoId: CONTA.id,
      orderSn: ORDER_SN,
    });
  });
});
