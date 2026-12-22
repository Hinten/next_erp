import { describe, expect, it } from 'vitest';
import {
  apelidoLi,
  ehKitLi,
  medidasDoMembroLi,
  medidasFaltandoLi,
  produtosAMedirLi,
} from './medidasLojaIntegrada';
import type { DimensoesEfetivas } from './produto/pureLogic/dimensoesKit';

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

describe('medidasDoMembroLi, a kit (#2358): computed from its components, never its stored copy', () => {
  const RECEITA = {
    'comp-a': { quantidade: 1, limitarEstoque: true, timestamp: null },
    'comp-b': { quantidade: 2, limitarEstoque: true, timestamp: null },
  };
  /** A kit's stored copy is WRONG on every field. */
  const ERRADAS = { pesoBrutoKg: 9, alturaCm: 99, larguraCm: 99, profundidadeCm: 99 };
  const kit = { ehKit: true, componentesKit: RECEITA, ...ERRADAS };
  const calculado = (d: Partial<Record<string, number | null>> = {}): DimensoesEfetivas => ({
    origem: 'kit',
    dimensoes: {
      pesoBrutoKg: 0.4506,
      pesoLiquidoKg: 0.4,
      alturaCm: 10.1,
      larguraCm: 12,
      profundidadeCm: 14,
      ...d,
    },
  });
  const PAI = { alturaCm: 5, larguraCm: 30, profundidadeCm: 2.5, pesoBrutoKg: 7 };

  it('sends the COMPUTED values, rounded as any measure, whatever the kit stores', () => {
    expect(medidasDoMembroLi(kit, null, { proprias: calculado(), doPai: null })).toEqual({
      peso: 0.451,
      altura: 11,
      largura: 12,
      profundidade: 14,
    });
  });

  it('a variation with a recipe is a kit without `ehKit`', () => {
    const variacao = { paiId: 'prod-pai', componentesKit: RECEITA, ...ERRADAS };
    expect(ehKitLi(variacao)).toBe(true);
    expect(medidasDoMembroLi(variacao, PAI, { proprias: calculado(), doPai: null }).peso).toBe(
      0.451,
    );
  });

  it("a kit never takes the parent's values: a box it cannot derive stays empty", () => {
    const semCaixa = calculado({ alturaCm: null, larguraCm: null, profundidadeCm: null });
    expect(medidasDoMembroLi(kit, PAI, { proprias: semCaixa, doPai: null })).toEqual({
      ...VAZIAS,
      peso: 0.451,
    });
  });

  it.each([
    ['not computed', null],
    ['refused', { origem: 'recusado', motivo: 'ciclo', ids: ['k', 'k'] }],
    ['computed as no kit (another read)', { origem: 'proprio', dimensoes: ERRADAS }],
  ] as const)(
    'a kit %s reads NO value: never its stored copy, never the parent',
    (_c, proprias) => {
      expect(
        medidasDoMembroLi(kit, PAI, {
          proprias: proprias as DimensoesEfetivas | null,
          doPai: null,
        }),
      ).toEqual(VAZIAS);
      expect(medidasDoMembroLi(kit, PAI)).toEqual(VAZIAS);
    },
  );

  it('near-miss: the same document with no recipe (or `ehKit: false` on a root) reads its stored values', () => {
    const naoKit = { ...kit, ehKit: false };
    expect(ehKitLi(naoKit)).toBe(false);
    const naLoja = { peso: 9, altura: 99, largura: 99, profundidade: 99 };
    expect(medidasDoMembroLi(naoKit, null, { proprias: calculado(), doPai: null })).toEqual(naLoja);
    // A kit with no component is a normal produto (decision 4): its stored values, the parent's.
    const vazio = { ehKit: true, componentesKit: {}, pesoBrutoKg: 9 };
    expect(ehKitLi(vazio)).toBe(false);
    expect(medidasDoMembroLi(vazio, PAI, { proprias: calculado(), doPai: null })).toEqual({
      peso: 9,
      altura: 5,
      largura: 30,
      profundidade: 3,
    });
  });

  it('a variation that is no kit still falls back to the main product, its COMPUTED values when that one is a kit', () => {
    const filho = { paiId: 'prod-pai', larguraCm: 7 };
    const paiKit = { ...PAI, ehKit: true, componentesKit: RECEITA };
    expect(medidasDoMembroLi(filho, paiKit, { proprias: null, doPai: calculado() })).toEqual({
      peso: 0.451,
      altura: 11,
      largura: 7,
      profundidade: 14,
    });
    // Not computed: the kit main product lends nothing, though it stores every value.
    expect(medidasDoMembroLi(filho, paiKit)).toEqual({ ...VAZIAS, largura: 7 });
    // The near-miss: a main product that is no kit lends its stored values, as always.
    expect(medidasDoMembroLi(filho, PAI, { proprias: null, doPai: calculado() })).toEqual({
      peso: 7,
      altura: 5,
      largura: 7,
      profundidade: 3,
    });
  });
});

describe('produtosAMedirLi', () => {
  const RECEITA = {
    'comp-a': { quantidade: 1, limitarEstoque: true, timestamp: null },
    lixo: { quantidade: 'x' },
    'comp-b': { quantidade: 2, limitarEstoque: true, timestamp: null },
  };
  const kit = { ehKit: true, componentesKit: RECEITA };
  const dimensoes = {
    pesoBrutoKg: 1,
    pesoLiquidoKg: 1,
    alturaCm: 1,
    larguraCm: 1,
    profundidadeCm: 1,
  };

  it('a computed kit with its whole box ⇒ nothing to measure', () => {
    expect(produtosAMedirLi(kit, { origem: 'kit', dimensoes })).toEqual([]);
  });

  it('a box it cannot derive ⇒ its valid components, in order', () => {
    const semCaixa = { ...dimensoes, larguraCm: null };
    expect(produtosAMedirLi(kit, { origem: 'kit', dimensoes: semCaixa })).toEqual([
      'comp-a',
      'comp-b',
    ]);
  });

  it('a refusal ⇒ the ids it names, each once', () => {
    const r = { origem: 'recusado', motivo: 'ciclo', ids: ['k1', 'k2', 'k1'] } as const;
    expect(produtosAMedirLi(kit, { ...r, ids: [...r.ids] })).toEqual(['k1', 'k2']);
  });

  it('no kit, or a kit not computed ⇒ none (the member names itself)', () => {
    const semCaixa = { ...dimensoes, alturaCm: null };
    expect(
      produtosAMedirLi({ ...kit, ehKit: false }, { origem: 'kit', dimensoes: semCaixa }),
    ).toEqual([]);
    expect(produtosAMedirLi(kit, null)).toEqual([]);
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
