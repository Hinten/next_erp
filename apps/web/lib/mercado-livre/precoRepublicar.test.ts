import { describe, expect, it } from 'vitest';

import {
  avisoEnvioPrecos,
  avisoPrecoNaoEnviado,
  descreverReducao,
  precoErpDaLinha,
  reducoesRetidas,
  type FamiliaParaPreco,
} from './precoRepublicar';
import type { MercadoLivreEnvioPrecoListing } from './wire';

/** `Intl` separates "R$" and the amount with a no-break space. */
const plano = (s: string | undefined) => (s ?? '').replace(/\u00a0/g, ' ');

function linha(over: Partial<MercadoLivreEnvioPrecoListing> = {}): MercadoLivreEnvioPrecoListing {
  return {
    produtoId: 'pai',
    produtoNome: null,
    variacaoProdutoId: null,
    anuncioId: 'MLB1',
    linkDocId: 'link-1',
    outcome: 'pulado',
    motivo: 'PRECO_ANTIGO_IGUAL',
    mensagem: 'O anúncio já está com este preço.',
    preco: null,
    precoAnterior: null,
    variacoes: null,
    ...over,
  };
}
const retida = (over: Partial<MercadoLivreEnvioPrecoListing> = {}) =>
  linha({ motivo: 'PRECO_ANTIGO_MAIOR', mensagem: 'Marque a opção', precoAnterior: 200, ...over });

function envio(
  listings: MercadoLivreEnvioPrecoListing[],
  resumo: Partial<Record<'enviados' | 'pulados' | 'falhas' | 'naoTentados', number>> = {},
) {
  return {
    listings,
    produtosSemEnvio: [],
    resumo: { enviados: 0, pulados: 0, falhas: 0, naoTentados: 0, ...resumo },
  };
}

describe('reducoesRetidas', () => {
  it('keeps the held decreases and nothing else', () => {
    const outras = [linha(), linha({ motivo: 'VARIACAO_SUSPEITA' }), linha({ motivo: null })];
    expect(reducoesRetidas([...outras, retida({ anuncioId: 'MLB9' })])).toEqual([
      retida({ anuncioId: 'MLB9' }),
    ]);
  });
});

describe('avisoPrecoNaoEnviado', () => {
  it('names both prices when both are known', () => {
    expect(plano(avisoPrecoNaoEnviado({ precoErp: 189, precoRegistrado: 149.22 }))).toBe(
      'O preço não foi enviado: ERP R$ 189,00, anúncio R$ 149,22 (último registrado). ' +
        'Para enviar, use “Republicar e atualizar preços”.',
    );
  });

  it.each([
    { precoErp: null, precoRegistrado: 149.22 },
    { precoErp: 189, precoRegistrado: null },
  ])('shows no amount when one is missing: %j', (args) => {
    expect(avisoPrecoNaoEnviado(args)).toBe(
      'O preço não foi enviado. Para enviar, use “Republicar e atualizar preços”.',
    );
  });
});

describe('precoErpDaLinha', () => {
  const familia = (propaga: unknown): FamiliaParaPreco => ({
    produtoId: 'pai',
    precos: { normal: { valor: 100 } },
    propagatePriceToChildren: propaga,
    filhos: [{ id: 'filho', precos: { normal: { valor: 80 } } }],
  });

  it('prices a listing as the parent', () => {
    expect(precoErpDaLinha(linha(), familia(false), 'normal')).toBe(100);
  });

  it('prices a variation as ITSELF only when the parent does not propagate', () => {
    const variacao = linha({ variacaoProdutoId: 'filho' });
    expect(precoErpDaLinha(variacao, familia(false), 'normal')).toBe(80);
    expect(precoErpDaLinha(variacao, familia(true), 'normal')).toBe(100);
  });

  it('answers null instead of guessing', () => {
    expect(
      precoErpDaLinha(linha({ variacaoProdutoId: 'outro' }), familia(true), 'normal'),
    ).toBeNull();
    expect(precoErpDaLinha(linha({ produtoId: 'outro' }), familia(true), 'normal')).toBeNull();
    expect(precoErpDaLinha(linha(), familia(true), null)).toBeNull();
  });
});

describe('descreverReducao', () => {
  it('says "de X para Y" for a real cut', () => {
    expect(plano(descreverReducao(200, 150))).toBe('de R$ 200,00 para R$ 150,00');
  });

  it('never calls a rise a cut: only a VARIATION is above the new price', () => {
    expect(plano(descreverReducao(100, 110))).toBe(
      'para R$ 110,00, abaixo do preço atual de uma das variações',
    );
  });

  it('still explains itself when the ERP price is not known here', () => {
    expect(plano(descreverReducao(200, null))).toBe(
      'de R$ 200,00 para o preço do ERP, que é menor',
    );
    expect(descreverReducao(null, null)).toBe('o preço do ERP é menor que o do anúncio');
  });
});

describe('avisoEnvioPrecos', () => {
  it('stays silent when every listing waits for the question', () => {
    expect(avisoEnvioPrecos(envio([retida()], { pulados: 1 }), false)).toBeNull();
  });

  it('reports what went out and what is still waiting', () => {
    const r = envio([linha({ motivo: null, outcome: 'enviado' }), retida()], {
      enviados: 1,
      pulados: 1,
    });
    expect(avisoEnvioPrecos(r, false)).toEqual({
      color: 'green',
      title: 'Preços atualizados',
      message: '1 de 2 anúncio(s). 1 com redução aguardando sua confirmação.',
    });
  });

  it('gives the reason when a confirmed decrease was refused', () => {
    const r = envio(
      [linha({ motivo: 'VARIACAO_SUSPEITA', mensagem: 'Redução acima do limite.' })],
      {
        pulados: 1,
      },
    );
    expect(avisoEnvioPrecos(r, true)).toEqual({
      color: 'yellow',
      title: 'Nenhum preço enviado',
      message: 'Redução acima do limite.',
    });
  });

  it('a failure is never silent, even next to a held decrease', () => {
    const r = envio([retida(), linha({ outcome: 'falha', motivo: 'X', mensagem: 'Falhou.' })], {
      pulados: 1,
      falhas: 1,
    });
    expect(avisoEnvioPrecos(r, false)?.message).toBe('1 com falha. Falhou.');
  });

  it('an empty answer still says something', () => {
    expect(avisoEnvioPrecos(envio([]), false)?.message).toBe(
      'Nenhum anúncio elegível para atualização de preço.',
    );
  });
});
