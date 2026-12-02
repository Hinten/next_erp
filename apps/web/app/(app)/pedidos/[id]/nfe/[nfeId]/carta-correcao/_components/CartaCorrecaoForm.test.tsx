import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  NFeCartaCorrecaoEmAndamentoError,
  NFeCartaCorrecaoSequenciaOcupadaError,
  NFeRejectedError,
} from '@delfrance/integrations-nfe/http-provider';
import { MantineTestProvider } from '@/lib/testing/mantine';
import {
  showCopyableNotification,
  showErrorNotification,
} from '@/lib/notifications/showErrorNotification';

const cartaCorrecaoMock = vi.fn();

vi.mock('@/lib/nfe/client', () => ({
  useNFeClient: () => ({ cartaCorrecao: cartaCorrecaoMock }),
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showErrorNotification: vi.fn(),
  showCopyableNotification: vi.fn(),
}));

import { CartaCorrecaoForm } from './CartaCorrecaoForm';

const TEXTO = 'Correcao do peso bruto informado no campo de transporte da nota';

function wrap() {
  return render(
    <MantineTestProvider>
      <CartaCorrecaoForm pedidoId="PED-1" nfeId="s1" />
    </MantineTestProvider>,
  );
}

/** Fill the textarea and submit via the form element (jsdom has no implicit submit). */
function enviar(container: HTMLElement) {
  fireEvent.change(screen.getByLabelText(/Correção/), { target: { value: TEXTO } });
  fireEvent.submit(container.querySelector('form')!);
}

const RESULTADO = {
  pedidoId: 'PED-1',
  nfeId: 's1',
  nSeqEvento: 2,
  cStat: '135',
  xMotivo: 'Evento registrado e vinculado a NF-e',
  nProt: '135260000000002',
  accepted: true,
  pending: false,
  reused: false,
  cceId: 'cce-02-0',
};

afterEach(() => {
  vi.clearAllMocks();
});

describe('CartaCorrecaoForm — #1676 outcomes', () => {
  it('a fresh registration says "registrada", with no "already registered" note', async () => {
    cartaCorrecaoMock.mockResolvedValueOnce(RESULTADO);
    const { container } = wrap();
    enviar(container);

    expect(await screen.findByText('Carta de correção registrada (cStat 135)')).toBeTruthy();
    expect(screen.queryByText(/nenhum novo evento foi enviado/)).toBeNull();
  });

  it('a reused carta says it was ALREADY registered and that nothing new was sent', async () => {
    cartaCorrecaoMock.mockResolvedValueOnce({ ...RESULTADO, reused: true });
    const { container } = wrap();
    enviar(container);

    expect(await screen.findByText('Carta de correção já registrada (cStat 135)')).toBeTruthy();
    expect(screen.getByText(/nenhum novo evento foi enviado/)).toBeTruthy();
  });

  it('a carta in flight (409) is a YELLOW notice, never the red "Falha"', async () => {
    const msg = 'Carta de correção nº 3 em envio à SEFAZ; acompanhe na lista abaixo.';
    cartaCorrecaoMock.mockRejectedValueOnce(
      new NFeCartaCorrecaoEmAndamentoError(msg, { error: msg, code: 'CCE_EM_ANDAMENTO' }),
    );
    const { container } = wrap();
    enviar(container);

    await waitFor(() => expect(showCopyableNotification).toHaveBeenCalledTimes(1));
    expect(showCopyableNotification).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'yellow', message: msg }),
    );
    expect(showErrorNotification).not.toHaveBeenCalled();
  });

  it('an occupied sequence shows the route’s EXPLANATION, not the bare "573 — xMotivo"', async () => {
    const explicacao =
      'A SEFAZ já tem uma carta de correção na sequência 1 com outro texto. Uma nova carta substitui a anterior.';
    cartaCorrecaoMock.mockRejectedValueOnce(
      new NFeCartaCorrecaoSequenciaOcupadaError(explicacao, 'Rejeicao: Duplicidade de Evento', {
        code: 'CCE_SEQUENCIA_OCUPADA',
      }),
    );
    const { container } = wrap();
    enviar(container);

    await waitFor(() => expect(showCopyableNotification).toHaveBeenCalledTimes(1));
    expect(showCopyableNotification).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'red', message: explicacao }),
    );
    expect(showErrorNotification).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: any other SEFAZ rejection keeps the red "cStat — xMotivo"', async () => {
    cartaCorrecaoMock.mockRejectedValueOnce(new NFeRejectedError('240', 'Irregularidade', {}));
    const { container } = wrap();
    enviar(container);

    await waitFor(() => expect(showErrorNotification).toHaveBeenCalledTimes(1));
    expect(showErrorNotification).toHaveBeenCalledWith(
      expect.objectContaining({ message: '240 — Irregularidade' }),
    );
    expect(showCopyableNotification).not.toHaveBeenCalled();
  });
});
