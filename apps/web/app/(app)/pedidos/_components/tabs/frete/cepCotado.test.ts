import { describe, expect, it } from 'vitest';
import { INTEGRACAO_FRETE } from '@delfrance/schemas';
import { cepCotadoDivergente, lembrarCepCotado } from './cepCotado';

const A = '01310100';
const B = '20040002';
const ME = { id: '1', escolhidaEm: 100 };

describe('lembrarCepCotado', () => {
  it('ties the CEP in use to the chosen option', () => {
    expect(lembrarCepCotado(null, A, ME)).toEqual({ cep: A, opcao: ME });
  });

  it('keeps the quoted CEP across a second change', () => {
    const cotado = lembrarCepCotado(null, A, ME);
    expect(lembrarCepCotado(cotado, B, ME)).toBe(cotado);
    // Clearing the address first leaves no CEP to read.
    expect(lembrarCepCotado(cotado, null, ME)).toBe(cotado);
  });

  it('starts over once another option, or the same one again, was chosen', () => {
    const cotado = lembrarCepCotado(null, A, ME);
    expect(lembrarCepCotado(cotado, B, { ...ME, escolhidaEm: 200 })?.cep).toBe(B);
    expect(lembrarCepCotado(cotado, B, { id: '2', escolhidaEm: 100 })?.cep).toBe(B);
  });

  it('remembers nothing without an option or a known CEP', () => {
    expect(lembrarCepCotado(null, A, { id: null, escolhidaEm: null })).toBeNull();
    expect(lembrarCepCotado(null, null, ME)).toBeNull();
  });
});

describe('cepCotadoDivergente', () => {
  const cotado = { cep: A, opcao: ME };
  const { melhorEnvios, motoboy, retiradaNaLoja } = INTEGRACAO_FRETE;

  it('reports the quoted CEP while the same option meets another CEP', () => {
    expect(cepCotadoDivergente(cotado, B, ME, melhorEnvios)).toBe(A);
  });

  it('clears on a new quote, on the original CEP and while the CEP is unknown', () => {
    expect(cepCotadoDivergente(cotado, B, { ...ME, escolhidaEm: 200 }, melhorEnvios)).toBeNull();
    expect(cepCotadoDivergente(cotado, A, ME, melhorEnvios)).toBeNull();
    expect(cepCotadoDivergente(cotado, null, ME, melhorEnvios)).toBeNull();
  });

  it('ignores a tipo whose price does not depend on the CEP', () => {
    expect(cepCotadoDivergente(cotado, B, ME, retiradaNaLoja)).toBeNull();
    expect(cepCotadoDivergente(cotado, B, ME, undefined)).toBeNull();
  });

  it('accepts a motoboy faixa that also covers the new CEP, and only that one', () => {
    const faixa = { id: '01000000 - 01999999 - 15.0 - 20.0 - 1', escolhidaEm: null };
    const daFaixa = { cep: A, opcao: faixa };
    expect(cepCotadoDivergente(daFaixa, '01999999', faixa, motoboy)).toBeNull();
    expect(cepCotadoDivergente(daFaixa, '02000000', faixa, motoboy)).toBe(A);
  });
});
