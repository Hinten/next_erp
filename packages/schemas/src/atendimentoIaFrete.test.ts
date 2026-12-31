import { expect, it } from 'vitest';
import { faltaParaCotarFrete } from './atendimentoIaFrete';
import { INTEGRACAO_FRETE } from './shared/frete';

const conta = {
  tipo: INTEGRACAO_FRETE.melhorEnvios,
  ativo: true,
  faixaCep: null,
  enderecoDeOrigem: { cep: '01310100' },
};
const faixa = { cepInicial: '01000000', cepFinal: '01999999', custo: 1, valor: 2, prazo: 1 };

it('says what an integration still needs', () => {
  expect(faltaParaCotarFrete(conta)).toBeNull();
  expect(faltaParaCotarFrete({ ...conta, ativo: false })).toBe('inativa');
  expect(faltaParaCotarFrete({ ...conta, enderecoDeOrigem: null })).toBe('sem endereço de origem');
  const motoboy = { ...conta, tipo: INTEGRACAO_FRETE.motoboy, enderecoDeOrigem: null };
  expect(faltaParaCotarFrete(motoboy)).toBe('sem faixas de CEP');
  expect(faltaParaCotarFrete({ ...motoboy, faixaCep: [faixa] })).toBeNull();
  expect(
    faltaParaCotarFrete({
      ...conta,
      tipo: INTEGRACAO_FRETE.retiradaNaLoja,
      enderecoDeOrigem: null,
    }),
  ).toBeNull();
});

it('refuses the kinds whose price a person types, and those of a marketplace', () => {
  for (const tipo of [INTEGRACAO_FRETE.outros, INTEGRACAO_FRETE.fob, INTEGRACAO_FRETE.mercadoLivre])
    expect(faltaParaCotarFrete({ ...conta, tipo })).toBe('tipo não aceito');
});
