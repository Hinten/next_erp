/**
 * The saved result of a Loja Integrada price send: the key, the STRICT question and the non-strict
 * answer of the route that reads it.
 */
import { describe, expect, it } from 'vitest';
import * as barrel from './index';
import {
  MAX_CHAVES_RESULTADO_PRECO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  chaveResultadoPrecoLiSchema,
  corpoResultadosPrecoLiSchema,
  respostaResultadosPrecoLiSchema,
  situacaoResultadoPrecoLiSchema,
} from './resultadoPrecoLojaIntegrada';

const HEX = '0123456789abcdef'.repeat(4);
const CHAVE = `preco-${HEX}`;

it('is exported by the barrel, and the named situations are the enum’s', () => {
  expect(barrel.chaveResultadoPrecoLiSchema).toBe(chaveResultadoPrecoLiSchema);
  expect(Object.values(SITUACAO_RESULTADO_PRECO_LI)).toEqual(
    situacaoResultadoPrecoLiSchema.options,
  );
});

describe('the key', () => {
  it('is a price task’s id, whole', () => {
    expect(chaveResultadoPrecoLiSchema.safeParse(CHAVE).success).toBe(true);
  });
  it.each([
    HEX,
    `estoque-${HEX}`,
    `preco-${HEX.slice(1)}`,
    `${CHAVE}0`,
    `preco-${HEX.toUpperCase()}`,
    `${CHAVE}\n`,
    `../${CHAVE}`,
  ])('⚠️ NEAR-MISS: %j is not', (chave) => {
    expect(chaveResultadoPrecoLiSchema.safeParse(chave).success).toBe(false);
  });
});

it('the question holds 1 to 30 keys and nothing else', () => {
  const cabe = Array.from({ length: MAX_CHAVES_RESULTADO_PRECO_LI }, () => CHAVE);
  const aceita = (corpo: unknown) => corpoResultadosPrecoLiSchema.safeParse(corpo).success;
  expect(aceita({ chaves: cabe })).toBe(true);
  expect(aceita({ chaves: [...cabe, CHAVE] })).toBe(false);
  expect(aceita({ chaves: [] })).toBe(false);
  expect(aceita({ chaves: [CHAVE], contaId: 'C1' })).toBe(false);
});

it('the answer lets a newer backend add fields and motivos', () => {
  const linha = {
    chave: CHAVE,
    situacao: SITUACAO_RESULTADO_PRECO_LI.enviado,
    motivo: 'um-motivo-de-amanha',
    mensagem: 'x',
    precoAnterior: null,
    preco: 10.5,
  };
  expect(
    respostaResultadosPrecoLiSchema.parse({ resultados: [{ ...linha, novo: 1 }], outro: 2 }),
  ).toEqual({ resultados: [linha] });
});
