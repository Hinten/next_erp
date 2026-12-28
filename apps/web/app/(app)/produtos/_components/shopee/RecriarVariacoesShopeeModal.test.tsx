import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  CODIGO_RECRIAR_VARIACOES_SHOPEE,
  MOTIVO_RECRIACAO_SHOPEE,
  PRECO_NA_RECRIACAO_SHOPEE,
  type RespostaRecriarVariacoesShopee,
} from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';

import {
  FRASE_RECRIACAO_MUDOU_SHOPEE,
  FRASE_RECRIACAO_PAUSA_SHOPEE,
  RecriarVariacoesShopeeModal,
  type RecriacaoPendenteShopee,
} from './RecriarVariacoesShopeeModal';

type Variacao = RespostaRecriarVariacoesShopee['variacoes'][number];

const variacao = (over: Partial<Variacao> = {}): Variacao => ({
  produtoId: 'f-1',
  antes: { nome: 'P', preco: 50, estoque: 10 },
  depois: { nome: 'P / Verde', preco: 50, estoque: 0 },
  preco: PRECO_NA_RECRIACAO_SHOPEE.livre,
  ...over,
});

function montar(
  over: Partial<RespostaRecriarVariacoesShopee> = {},
  props: { bloqueado?: boolean } = {},
) {
  const onConfirmar = vi.fn();
  const pendente: RecriacaoPendenteShopee = {
    contaId: 'int-1',
    linkDocId: 'L-1',
    resumo: {
      code: CODIGO_RECRIAR_VARIACOES_SHOPEE,
      motivo: MOTIVO_RECRIACAO_SHOPEE.confirmar,
      assinatura: 'a1'.repeat(32),
      tiersAntes: ['Tamanho'],
      tiersDepois: ['Tamanho', 'Cor'],
      pausaDuranteATroca: false,
      maxQuedaPct: 50,
      variacoes: [variacao()],
      ...over,
    },
  };
  const arvore = (p: RecriacaoPendenteShopee | null) => (
    <MantineTestProvider>
      <RecriarVariacoesShopeeModal
        pendente={p}
        bloqueado={props.bloqueado ?? false}
        onConfirmar={onConfirmar}
        onFechar={vi.fn()}
      />
    </MantineTestProvider>
  );
  const { rerender } = render(arvore(pendente));
  return { onConfirmar, pendente, mostrar: (p: typeof pendente | null) => rerender(arvore(p)) };
}

const confirmar = () => screen.getByRole('button', { name: 'Recriar variações' });
const permitir = () => screen.queryByRole('checkbox', { name: 'Permitir baixar preços' });
/** The cells of each row, with `Intl`'s no-break spaces made plain. */
const linhas = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((l) => [...l.querySelectorAll('td')].map((c) => c.textContent?.replace(/\s/g, ' ')));

describe('RecriarVariacoesShopeeModal', () => {
  it('shows each variation now → after; one value when nothing changes, `?` for one Shopee did not send', () => {
    montar({
      variacoes: [
        variacao(),
        variacao({
          produtoId: 'f-2',
          antes: { nome: 'M', preco: 45, estoque: null },
          depois: { nome: 'M / Verde', preco: 50, estoque: 1 },
        }),
        variacao({ produtoId: 'f-3', antes: null }),
        variacao({ produtoId: null, depois: null }),
      ],
    });
    expect(linhas()).toEqual([
      ['P', 'P / Verde', 'R$ 50,00', '10 → 0'],
      ['M', 'M / Verde', 'R$ 45,00 → R$ 50,00', '? → 1'],
      ['Nova', 'P / Verde', 'R$ 50,00', '0'],
      ['P', 'Sai do anúncio', 'R$ 50,00', '10'],
    ]);
    expect(screen.getByText('Tamanho e Cor')).toBeDefined();
  });

  it('nothing goes down ⇒ no tick, and the confirm says so', () => {
    const { onConfirmar } = montar();
    expect(permitir()).toBeNull();
    fireEvent.click(confirmar());
    expect(onConfirmar).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('a price that goes down waits for «Permitir baixar preços», which starts off on EVERY opening', () => {
    const { onConfirmar, pendente, mostrar } = montar({
      variacoes: [variacao({ preco: PRECO_NA_RECRIACAO_SHOPEE.autorizar })],
    });
    expect(confirmar().hasAttribute('disabled')).toBe(true);
    fireEvent.click(permitir()!);
    mostrar(null);
    mostrar(pendente);
    expect((permitir() as HTMLInputElement).checked).toBe(false);
    fireEvent.click(permitir()!);
    fireEvent.click(confirmar());
    expect(onConfirmar).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('a price past the limit has no way through — even beside one the tick would allow', () => {
    montar({
      variacoes: [
        variacao({ preco: PRECO_NA_RECRIACAO_SHOPEE.autorizar }),
        variacao({
          produtoId: 'f-2',
          antes: { nome: 'M', preco: 50, estoque: 1 },
          depois: { nome: 'M / Verde', preco: 20, estoque: 1 },
          preco: PRECO_NA_RECRIACAO_SHOPEE.bloqueado,
        }),
      ],
    });
    expect(permitir()).toBeNull();
    expect(confirmar().hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/queda máxima de 50 %/)).toBeDefined();
  });

  it('a blocked RISE is not explained with the limit on drops — even beside an allowed drop', () => {
    montar({
      variacoes: [
        variacao({
          antes: { nome: 'P', preco: 50, estoque: 1 },
          depois: { nome: 'P / Verde', preco: 200, estoque: 1 },
          preco: PRECO_NA_RECRIACAO_SHOPEE.bloqueado,
        }),
        variacao({
          produtoId: 'f-2',
          antes: { nome: 'M', preco: 50, estoque: 1 },
          depois: { nome: 'M / Verde', preco: 45, estoque: 1 },
          preco: PRECO_NA_RECRIACAO_SHOPEE.autorizar,
        }),
      ],
    });
    expect(screen.getByText(/muda mais do que o limite de segurança permite\./)).toBeDefined();
    expect(screen.queryByText(/queda máxima/)).toBeNull();
    expect(confirmar().hasAttribute('disabled')).toBe(true);
  });

  it('says when the listing is paused meanwhile, and when it is asking AGAIN — NEAR-MISS: neither on a plain first ask', () => {
    const { pendente, mostrar } = montar();
    expect(screen.queryByText(FRASE_RECRIACAO_PAUSA_SHOPEE)).toBeNull();
    expect(screen.queryByText(FRASE_RECRIACAO_MUDOU_SHOPEE)).toBeNull();
    const resumo = {
      ...pendente.resumo,
      pausaDuranteATroca: true,
      motivo: MOTIVO_RECRIACAO_SHOPEE.mudou,
    };
    mostrar({ ...pendente, resumo });
    expect(screen.getByText(FRASE_RECRIACAO_PAUSA_SHOPEE)).toBeDefined();
    expect(screen.getByText(FRASE_RECRIACAO_MUDOU_SHOPEE)).toBeDefined();
  });

  it('`bloqueado` holds the confirm', () => {
    montar({}, { bloqueado: true });
    expect(confirmar().hasAttribute('disabled')).toBe(true);
  });
});
