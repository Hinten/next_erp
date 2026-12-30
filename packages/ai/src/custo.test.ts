import { CONFIG_IA_MODELO_PADRAO } from '@delfrance/schemas';
import { expect, it } from 'vitest';
import { custoParaLimiteUsd, custoUsd } from './custo';
import { AI_MODELOS_FALLBACK } from './models';

const uso = { tokensEntrada: 1_000_000, tokensCache: 0, tokensSaida: 0 };

it('charges cached input at its own price, once', () => {
  expect(custoUsd('gemini-3.6-flash', uso)).toBeCloseTo(1.5);
  expect(custoUsd('gemini-3.6-flash', { ...uso, tokensCache: 1_000_000 })).toBeCloseTo(0.15);
  expect(custoUsd('gemini-3.6-flash', { ...uso, tokensSaida: 1_000_000 })).toBeCloseTo(9);
});

it('knows the models it offers, and guesses no other', () => {
  for (const { id } of AI_MODELOS_FALLBACK) expect(custoUsd(id, uso)).toBeGreaterThan(0);
  expect(custoUsd(CONFIG_IA_MODELO_PADRAO, uso)).toBeCloseTo(0.3);
  expect(custoUsd('gemini-9-flash', uso)).toBeNull();
  expect(custoUsd('toString', uso)).toBeNull();
});

it('counts an unknown model above every known one, for a limit', () => {
  expect(custoParaLimiteUsd('gemini-3.5-flash-lite', uso)).toBeCloseTo(0.3);
  expect(custoParaLimiteUsd('gemini-9-pro', uso)).toBeCloseTo(3);
});
