import { expect, it } from 'vitest';
import { INTEGRACAO_FRETE } from '@delfrance/schemas';
import { planRastreios } from './transform';

const frete = {
  externalOptionIntegracao: INTEGRACAO_FRETE.shopee,
  codRastreio: 'First, …',
  pacotes: ['First', 'First', null, 'first'].map((codRastreio) => ({ codRastreio })),
};
it('keeps distinct package codes, patches only the lookup array and converges', () => {
  const codes = ['First', 'first'];
  expect(planRastreios(frete)).toEqual({ 'freteInicial.rastreiosPacotes': codes });
  expect(planRastreios({ ...frete, rastreiosPacotes: codes })).toBeNull();
  expect(planRastreios({ ...frete, rastreiosPacotes: ['old'] })).toEqual({
    'freteInicial.rastreiosPacotes': codes,
  });
});
it('skips untracked packages and other channels', () => {
  expect(planRastreios({ ...frete, pacotes: [{}] })).toBeNull();
  expect(planRastreios({ ...frete, externalOptionIntegracao: null })).toBeNull();
  expect(planRastreios(undefined)).toBeNull();
});
