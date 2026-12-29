import { describe, expect, it } from 'vitest';

import {
  compararEixos,
  mesmaCombinacaoSemEixos,
  umaCombinacaoContemAOutra,
} from './eixosDeVariacao';

const uid = (grupo: string, variante: string) =>
  `documents/grupoDeVariacoes/${grupo}/variacoes/${variante}`;
const P = uid('tam', 'p');
const M = uid('tam', 'm');
const VERDE = uid('cor', 'verde');
const AZUL = uid('cor', 'azul');

/** Os eixos dispensados, ou o tipo do veredito quando não há dispensa. */
function eixos(anuncio: string[][], familia: string[][]): string[] | string {
  const r = compararEixos(anuncio, familia);
  return r.tipo === 'dispensa' ? [...r.eixos].sort() : r.tipo;
}

describe('compararEixos — PARES IGUAIS (o eixo de UMA opção cai)', () => {
  it('a cor única só no ERP é dispensada', () => {
    expect(
      eixos(
        [[P], [M]],
        [
          [P, VERDE],
          [M, VERDE],
        ],
      ),
    ).toEqual(['cor']);
  });

  it('a cor única só na Shopee é dispensada (o sentido contrário)', () => {
    expect(
      eixos(
        [
          [P, VERDE],
          [M, VERDE],
        ],
        [[P], [M]],
      ),
    ).toEqual(['cor']);
  });

  it('dois eixos de uma opção, os dois do MESMO lado, caem juntos', () => {
    const lisa = uid('estampa', 'lisa');
    expect(eixos([[P], [M]], [[P, VERDE, lisa]])).toEqual(['cor', 'estampa']);
  });

  it('os mesmos eixos ⇒ `iguais`, mesmo com opções diferentes', () => {
    expect(eixos([[P, VERDE]], [[M, AZUL]])).toBe('iguais');
  });

  it('a grafia legada do uid (sem `documents/`) é o mesmo eixo', () => {
    expect(eixos([['grupoDeVariacoes/tam/variacoes/p']], [[P]])).toBe('iguais');
  });
});

describe('compararEixos — ⛔ NEAR-MISSES (o eixo NÃO cai)', () => {
  it('duas cores no lado que tem o eixo: não dá para saber qual é', () => {
    expect(
      eixos(
        [[P]],
        [
          [P, VERDE],
          [P, AZUL],
        ],
      ),
    ).toBe('incompativeis');
    expect(
      eixos(
        [
          [P, VERDE],
          [P, AZUL],
        ],
        [[P]],
      ),
    ).toBe('incompativeis');
  });

  it('cada lado com um eixo que o outro não tem, mesmo de UMA opção', () => {
    // Pode ser a mesma cor cadastrada em dois grupos — ou duas cores diferentes.
    const outraCor = uid('cor-2', 'azul');
    expect(eixos([[P, outraCor]], [[P, VERDE]])).toBe('incompativeis');
  });

  it('nenhum eixo em comum', () => {
    expect(eixos([[P]], [[VERDE]])).toBe('incompativeis');
    expect(eixos([[P]], [])).toBe('incompativeis');
  });

  it('um uid ilegível não prova nada', () => {
    expect(eixos([['p']], [[P]])).toBe('incompativeis');
    expect(eixos([[P]], [['p']])).toBe('incompativeis');
  });
});

describe('umaCombinacaoContemAOutra', () => {
  it('PAR: a mesma combinação com uma opção faltando, nos dois sentidos e nas duas grafias', () => {
    expect(umaCombinacaoContemAOutra([M], [VERDE, M])).toBe(true);
    expect(umaCombinacaoContemAOutra([M, VERDE], [M])).toBe(true);
    expect(umaCombinacaoContemAOutra(['grupoDeVariacoes/tam/variacoes/m'], [M, VERDE])).toBe(true);
  });

  it('⛔ NEAR-MISSES: outra opção, combinações iguais e uma vazia', () => {
    expect(umaCombinacaoContemAOutra([P], [M, VERDE])).toBe(false);
    expect(umaCombinacaoContemAOutra([M, VERDE], [M, VERDE])).toBe(false);
    expect(umaCombinacaoContemAOutra([], [M, VERDE])).toBe(false);
  });
});

describe('mesmaCombinacaoSemEixos', () => {
  const semCor = new Set(['cor']);

  it('PAR: iguais sem a cor, nos dois sentidos', () => {
    expect(mesmaCombinacaoSemEixos([P], [VERDE, P], semCor)).toBe(true);
    expect(mesmaCombinacaoSemEixos([VERDE, P], [P], semCor)).toBe(true);
  });

  it('⛔ NEAR-MISS: outro tamanho continua outro', () => {
    expect(mesmaCombinacaoSemEixos([P], [M, VERDE], semCor)).toBe(false);
  });

  it('⛔ NEAR-MISS: um eixo que NÃO foi dispensado continua comparado', () => {
    expect(mesmaCombinacaoSemEixos([P], [P, VERDE], new Set())).toBe(false);
  });

  it('⛔ NEAR-MISS: nada sobrando dos dois lados não é uma igualdade', () => {
    expect(mesmaCombinacaoSemEixos([AZUL], [VERDE], semCor)).toBe(false);
  });
});
