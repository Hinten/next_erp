/**
 * `AmazonJobsPanel` + `AmazonJobsCards` — which conta cards the `/canais/amazon`
 * rail shows: the selected contas, then the remembered ones; the close button
 * only on a remembered conta that is not selected; the collapsed rail's count;
 * and that a card's own state survives collapsing the rail. The card is stubbed
 * (it has its own test) with a click counter standing in for its local state;
 * what is asserted is what the panel hands it and how long it lives. The ids are
 * obviously fake.
 */
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import type { AtualizacaoPrecosAmazonProps } from './AtualizacaoPrecosAmazon';
import type { AtualizarPrecosAmazonActionState } from './useAtualizarPrecosAmazonAction';

vi.mock('./AtualizacaoPrecosAmazon', () => ({
  AtualizacaoPrecosAmazon: function CartaoFalso({
    conta,
    pedidoInicio,
    onDispensar,
  }: AtualizacaoPrecosAmazonProps) {
    const [cliques, setCliques] = useState(0);
    return (
      <div data-testid="cartao">
        <span data-testid="rotulo">{`${conta.id}|${conta.nome}|pedido:${pedidoInicio?.seq ?? '-'}`}</span>
        <button type="button" onClick={() => setCliques((n) => n + 1)}>
          {`Contar ${conta.id}: ${cliques}`}
        </button>
        {onDispensar !== undefined && (
          <button type="button" onClick={onDispensar}>
            {`Fechar ${conta.id}`}
          </button>
        )}
      </div>
    );
  },
}));

const { AmazonJobsCards, AmazonJobsPanel, useContentorDoTrilho } =
  await import('./AmazonJobsPanel');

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

interface PaginaProps {
  readonly colapsado?: boolean;
  readonly selecionadas?: readonly ContaRef[];
  readonly precos: AtualizarPrecosAmazonActionState;
}

/**
 * The page's shape: the rail's part inside a stand-in for `ActionSidePanel`,
 * the cards beside it. Like the real rail, the stand-in puts its `extra` at a
 * DIFFERENT spot of its tree in each state, so the rail's part remounts on
 * every toggle — which is exactly what the cards must not do.
 */
function Pagina({ colapsado: inicial = false, selecionadas = [], precos }: PaginaProps) {
  const contentor = useContentorDoTrilho();
  const [colapsado, setColapsado] = useState(inicial);
  const painel = (
    <AmazonJobsPanel
      collapsed={colapsado}
      selecionadas={selecionadas}
      precos={precos}
      contentor={contentor}
    />
  );
  return (
    <>
      <button type="button" onClick={() => setColapsado((c) => !c)}>
        Alternar trilho
      </button>
      {colapsado ? (
        <aside aria-label="Ações">
          <span />
          {painel}
        </aside>
      ) : (
        <aside aria-label="Ações">
          <div>
            <p>Ações</p>
            {painel}
          </div>
        </aside>
      )}
      <AmazonJobsCards selecionadas={selecionadas} precos={precos} contentor={contentor} />
    </>
  );
}

const pagina = (props: PaginaProps) => (
  <MantineTestProvider>
    <Pagina {...props} />
  </MantineTestProvider>
);

const rotulos = () => screen.queryAllByTestId('rotulo').map((c) => c.textContent);
const alternar = () => fireEvent.click(screen.getByRole('button', { name: 'Alternar trilho' }));

describe('AmazonJobsPanel', () => {
  it('renders nothing with no selection and nothing remembered', () => {
    render(pagina({ precos: estado() }));
    expect(screen.queryByRole('region', { name: 'Jobs em andamento' })).toBeNull();
    expect(rotulos()).toEqual([]);
  });

  it('⭐ one card per selected conta, then the remembered ones not selected, each once', () => {
    render(
      pagina({
        selecionadas: [B, A],
        precos: estado({ lembradas: [C, A], pedidoInicio: { contaId: 'conta-b', seq: 4 } }),
      }),
    );
    const regiao = screen.getByRole('region', { name: 'Jobs em andamento' });
    // Shown INSIDE the rail, though mounted outside it.
    expect(screen.getByRole('complementary', { name: 'Ações' }).contains(regiao)).toBe(true);
    // Every card gets the rail's latest request; each card decides if it is its own.
    expect(rotulos()).toEqual([
      'conta-b|Conta B|pedido:4',
      'conta-a|Conta A|pedido:4',
      'conta-c|Conta C|pedido:4',
    ]);
  });

  it('⭐ only a remembered conta that is NOT selected can be closed, and closing forgets it', () => {
    const precos = estado({ lembradas: [A, C] });
    render(pagina({ selecionadas: [A], precos }));
    expect(screen.queryByRole('button', { name: 'Fechar conta-a' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar conta-c' }));
    expect(precos.dispensar).toHaveBeenCalledWith('conta-c');
  });

  it('a remembered conta keeps its card with no selection at all', () => {
    render(pagina({ precos: estado({ lembradas: [A] }) }));
    expect(rotulos()).toEqual(['conta-a|Conta A|pedido:-']);
    expect(screen.getByRole('button', { name: 'Fechar conta-a' })).toBeDefined();
  });

  it('the collapsed rail shows only the count', () => {
    render(pagina({ colapsado: true, selecionadas: [A], precos: estado({ lembradas: [B] }) }));
    expect(screen.getByLabelText('2 job(s) em andamento').textContent).toBe('2');
    expect(screen.queryByRole('region', { name: 'Jobs em andamento' })).toBeNull();
    expect(rotulos()).toEqual([]);
  });

  it('⚠️ NEAR MISS — the collapsed rail with nothing to count shows nothing', () => {
    render(pagina({ colapsado: true, precos: estado() }));
    expect(screen.queryByLabelText(/job\(s\) em andamento/)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Jobs em andamento' })).toBeNull();
    expect(rotulos()).toEqual([]);
  });

  it('⭐ a card keeps its own state across collapsing and expanding the rail', () => {
    render(pagina({ selecionadas: [A], precos: estado() }));
    fireEvent.click(screen.getByRole('button', { name: 'Contar conta-a: 0' }));
    expect(screen.getByRole('button', { name: 'Contar conta-a: 1' })).toBeDefined();

    alternar();
    expect(screen.getByLabelText('1 job(s) em andamento')).toBeDefined();
    expect(screen.queryByTestId('cartao')).toBeNull();

    alternar();
    // The same card, not a fresh one: its count is still there.
    expect(screen.getByRole('button', { name: 'Contar conta-a: 1' })).toBeDefined();
    expect(screen.queryByLabelText(/job\(s\) em andamento/)).toBeNull();
  });

  it('⚠️ NEAR MISS — a conta that leaves the rail drops its card, and comes back fresh', () => {
    const precos = estado();
    const { rerender } = render(pagina({ selecionadas: [A], precos }));
    fireEvent.click(screen.getByRole('button', { name: 'Contar conta-a: 0' }));

    rerender(pagina({ selecionadas: [], precos }));
    expect(screen.queryByTestId('cartao')).toBeNull();

    rerender(pagina({ selecionadas: [A], precos }));
    expect(screen.getByRole('button', { name: 'Contar conta-a: 0' })).toBeDefined();
  });
});
