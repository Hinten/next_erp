/**
 * `AmazonJobsPanel` — which conta cards the `/canais/amazon` rail shows: the
 * selected contas, then the remembered ones; the close button only on a
 * remembered conta that is not selected; the collapsed rail's count. The card
 * is stubbed (it has its own test); what is asserted is what the panel hands it.
 * The ids are obviously fake.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import type { AtualizacaoPrecosAmazonProps } from './AtualizacaoPrecosAmazon';
import type { AtualizarPrecosAmazonActionState } from './useAtualizarPrecosAmazonAction';

vi.mock('./AtualizacaoPrecosAmazon', () => ({
  AtualizacaoPrecosAmazon: ({ conta, pedidoInicio, onDispensar }: AtualizacaoPrecosAmazonProps) => (
    <div data-testid="cartao">
      {`${conta.id}|${conta.nome}|pedido:${pedidoInicio?.seq ?? '-'}`}
      {onDispensar !== undefined && (
        <button type="button" onClick={onDispensar}>
          {`Fechar ${conta.id}`}
        </button>
      )}
    </div>
  ),
}));

const { AmazonJobsPanel } = await import('./AmazonJobsPanel');

const A = { id: 'conta-a', nome: 'Conta A' };
const B = { id: 'conta-b', nome: 'Conta B' };
const C = { id: 'conta-c', nome: 'Conta C' };

function estado(over: Partial<AtualizarPrecosAmazonActionState> = {}) {
  return {
    pedidoInicio: null,
    lembradas: [],
    informarBloqueio: vi.fn(),
    acompanhar: vi.fn(),
    dispensar: vi.fn(),
    ...over,
  } satisfies AtualizarPrecosAmazonActionState;
}

function renderPainel(props: {
  collapsed?: boolean;
  selecionadas?: readonly { id: string; nome: string }[];
  precos: AtualizarPrecosAmazonActionState;
}) {
  return render(
    <MantineTestProvider>
      <AmazonJobsPanel
        collapsed={props.collapsed ?? false}
        selecionadas={props.selecionadas ?? []}
        precos={props.precos}
      />
    </MantineTestProvider>,
  );
}

const cartoes = () => screen.queryAllByTestId('cartao').map((c) => c.textContent);

describe('AmazonJobsPanel', () => {
  it('renders nothing with no selection and nothing remembered', () => {
    renderPainel({ precos: estado() });
    expect(screen.queryByRole('region', { name: 'Jobs em andamento' })).toBeNull();
    expect(cartoes()).toEqual([]);
  });

  it('⭐ one card per selected conta, then the remembered ones not selected, each once', () => {
    renderPainel({
      selecionadas: [B, A],
      precos: estado({ lembradas: [C, A], pedidoInicio: { contaId: 'conta-b', seq: 4 } }),
    });
    expect(screen.getByRole('region', { name: 'Jobs em andamento' })).not.toBeNull();
    // Every card gets the rail's latest request; each card decides if it is its own.
    expect(cartoes()).toEqual([
      'conta-b|Conta B|pedido:4',
      'conta-a|Conta A|pedido:4',
      'conta-c|Conta C|pedido:4Fechar conta-c',
    ]);
  });

  it('⭐ only a remembered conta that is NOT selected can be closed, and closing forgets it', () => {
    const precos = estado({ lembradas: [A, C] });
    renderPainel({ selecionadas: [A], precos });
    expect(screen.queryByRole('button', { name: 'Fechar conta-a' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar conta-c' }));
    expect(precos.dispensar).toHaveBeenCalledWith('conta-c');
  });

  it('a remembered conta keeps its card with no selection at all', () => {
    renderPainel({ precos: estado({ lembradas: [A] }) });
    expect(cartoes()).toEqual(['conta-a|Conta A|pedido:-Fechar conta-a']);
  });

  it('the collapsed rail shows only the count', () => {
    renderPainel({ collapsed: true, selecionadas: [A], precos: estado({ lembradas: [B] }) });
    expect(screen.getByLabelText('2 job(s) em andamento').textContent).toBe('2');
    expect(cartoes()).toEqual([]);
  });

  it('⚠️ NEAR MISS — the collapsed rail with nothing to count shows nothing', () => {
    renderPainel({ collapsed: true, precos: estado() });
    expect(screen.queryByLabelText(/job\(s\) em andamento/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Jobs em andamento' })).toBeNull();
    expect(cartoes()).toEqual([]);
  });
});
