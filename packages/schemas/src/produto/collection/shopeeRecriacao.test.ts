import { describe, expect, it } from 'vitest';

import {
  CODIGO_RECRIAR_VARIACOES_SHOPEE,
  MOTIVO_RECRIACAO_SHOPEE,
  PRECO_NA_RECRIACAO_SHOPEE,
  motivoRecriacaoShopeeSchema,
  precoNaRecriacaoShopeeSchema,
  respostaRecriarVariacoesShopeeSchema,
} from './shopeeRecriacao';

const CORPO = {
  code: CODIGO_RECRIAR_VARIACOES_SHOPEE,
  motivo: MOTIVO_RECRIACAO_SHOPEE.confirmar,
  assinatura: 'a1'.repeat(32),
  tiersAntes: ['Tamanho'],
  tiersDepois: ['Tamanho', 'Cor'],
  pausaDuranteATroca: false,
  maxQuedaPct: 50,
  variacoes: [
    {
      produtoId: 'f-1',
      antes: { nome: 'P', preco: 49.9, estoque: 10 },
      depois: { nome: 'P / Verde', preco: 49.9, estoque: 7 },
      preco: PRECO_NA_RECRIACAO_SHOPEE.livre,
    },
  ],
};

describe('respostaRecriarVariacoesShopeeSchema', () => {
  it('lê o corpo do 409, com variação nova, removida e sem limite de queda', () => {
    const variacoes = [
      {
        produtoId: 'f-2',
        antes: null,
        depois: { nome: 'M', preco: 10, estoque: 0 },
        preco: 'livre',
      },
      {
        produtoId: null,
        antes: { nome: 'G', preco: null, estoque: null },
        depois: null,
        preco: 'livre',
      },
    ];
    const corpo = { ...CORPO, maxQuedaPct: null, variacoes };
    expect(respostaRecriarVariacoesShopeeSchema.parse(CORPO)).toEqual(CORPO);
    expect(respostaRecriarVariacoesShopeeSchema.parse(corpo)).toEqual(corpo);
  });

  it('⛔ recusa outro código 409, um motivo desconhecido e um corpo sem assinatura', () => {
    const { assinatura: _, ...semAssinatura } = CORPO;
    for (const corpo of [
      { ...CORPO, code: 'SHOPEE_PUBLICACAO_EM_CURSO' },
      { ...CORPO, motivo: 'talvez' },
      semAssinatura,
    ]) {
      expect(respostaRecriarVariacoesShopeeSchema.safeParse(corpo).success).toBe(false);
    }
  });

  it('as constantes cobrem os enums', () => {
    expect(Object.values(MOTIVO_RECRIACAO_SHOPEE)).toEqual(motivoRecriacaoShopeeSchema.options);
    expect(Object.values(PRECO_NA_RECRIACAO_SHOPEE)).toEqual(precoNaRecriacaoShopeeSchema.options);
  });
});
