import { describe, expect, it } from 'vitest';
import { apelidoLi, medidasDoMembroLi, medidasFaltandoLi } from './medidasLojaIntegrada';

const VAZIAS = { peso: null, altura: null, largura: null, profundidade: null };

describe('medidasDoMembroLi', () => {
  it.each([
    [10, 10],
    [10.1, 11],
    [0.9, 1],
  ])('a size of %j cm goes as %j: rounded up, at least 1', (alturaCm, altura) => {
    expect(medidasDoMembroLi({ alturaCm }, null)).toEqual({ ...VAZIAS, altura });
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, '10', null, undefined])(
    'a size of %j is no value: the parent value goes, else null',
    (alturaCm) => {
      expect(medidasDoMembroLi({ alturaCm }, null)).toEqual(VAZIAS);
      expect(medidasDoMembroLi({ alturaCm }, { alturaCm: 5 }).altura).toBe(5);
      expect(medidasDoMembroLi({ alturaCm }, { alturaCm }).altura).toBeNull();
    },
  );

  it.each([
    [0.45, 0.45],
    [0.4504, 0.45],
    [0.4506, 0.451],
    [0.0004, 0.001],
  ])('a weight of %j kg goes as %j: whole grams, never 0', (pesoBrutoKg, peso) => {
    expect(medidasDoMembroLi({ pesoBrutoKg }, null)).toEqual({ ...VAZIAS, peso });
  });

  it('each field stands alone: the own value wins, only an empty one comes from the parent', () => {
    const filho = { alturaCm: null, larguraCm: 7, pesoBrutoKg: 0.2 };
    const pai = { alturaCm: 5, larguraCm: 30, profundidadeCm: 2.5, pesoBrutoKg: 9 };
    expect(medidasDoMembroLi(filho, pai)).toEqual({
      peso: 0.2,
      altura: 5,
      largura: 7,
      profundidade: 3,
    });
  });

  it('the net weight is never sent as the gross one', () => {
    expect(medidasDoMembroLi({ pesoLiquidoKg: 1 }, { pesoLiquidoKg: 2 })).toEqual(VAZIAS);
    expect(medidasDoMembroLi({ pesoLiquidoKg: 1 }, { pesoBrutoKg: 2 }).peso).toBe(2);
  });

  it('reads own keys only', () => {
    const herdada = Object.create({ alturaCm: 10 }) as Record<string, unknown>;
    expect(medidasDoMembroLi(herdada, null)).toEqual(VAZIAS);
  });
});

describe('apelidoLi', () => {
  it.each([
    ['Calça Azul', 'calca-azul'],
    ['  Ação & Cia. 100% ', 'acao-cia-100'],
    ['Camiseta -- P/M', 'camiseta-p-m'],
    ['Tam. Nº_2', 'tam-n-2'],
  ])('%j gives %j', (nome, apelido) => {
    expect(apelidoLi(nome, 'SKU-A')).toBe(apelido);
  });

  it('a name without a plain letter or digit: the SKU, then a fixed word, never an empty slug', () => {
    expect(apelidoLi('日本', 'AB-1')).toBe('ab-1');
    expect(apelidoLi('', 'AB-1')).toBe('ab-1');
    expect(apelidoLi('!!!', '??')).toBe('produto');
    expect(apelidoLi('', '')).toBe('produto');
  });
});

describe('medidasFaltandoLi', () => {
  it('every measure present ⇒ none missing', () => {
    expect(medidasFaltandoLi({ peso: 0.2, altura: 10, largura: 12, profundidade: 14 })).toEqual([]);
  });

  it('the missing ones, in a fixed order, whatever the others hold', () => {
    expect(medidasFaltandoLi({ peso: null, altura: 10, largura: null, profundidade: 14 })).toEqual([
      'peso',
      'largura',
    ]);
    expect(medidasFaltandoLi(VAZIAS)).toEqual(['peso', 'altura', 'largura', 'profundidade']);
  });
});
