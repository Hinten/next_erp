import { expect, it } from 'vitest';
import type { MapaParaDimensoes, ProdutoParaDimensoes } from './dimensoesKit';
import { volumeConhecido } from './volumeConhecido';

const semCaixa = { alturaCm: null, larguraCm: null, profundidadeCm: null };
const produto = (p: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes => ({
  pesoBrutoKg: 0.4,
  pesoLiquidoKg: null,
  alturaCm: 4,
  larguraCm: 20,
  profundidadeCm: 25,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...p,
});
const kit = (...ids: string[]) =>
  produto({
    // What a kit has stored counts for nothing.
    pesoBrutoKg: 99,
    ehKit: true,
    componentesKit: Object.fromEntries(
      ids.map((id) => [id, { quantidade: 2 }]),
    ) as ProdutoParaDimensoes['componentesKit'],
  });
/** A variation of a kit before "Gerar Variações": all it has is its parent's. */
const semReceita = produto({ pesoBrutoKg: null, ...semCaixa, paiId: 'pai' });
const calcular = (mapa: MapaParaDimensoes, quantidade = 2) =>
  volumeConhecido([{ produtoUid: 'a', quantidade }], mapa);

it('weighs what is on file, the parent included', () => {
  expect(calcular({ a: produto() })?.pesoBruto).toBeCloseTo(0.8);
  const filho = produto({ pesoBrutoKg: 0, ...semCaixa, paiId: 'pai' });
  const comPai = calcular({ a: filho, pai: produto() });
  expect(comPai?.pesoBruto).toBeCloseTo(0.8);
  expect(comPai?.dimensoes).toEqual(calcular({ a: produto() })?.dimensoes);
});

it('weighs a kit by its components', () => {
  const mapa = { a: kit('b', 'c'), b: produto(), c: produto({ pesoBrutoKg: 0.1 }) };
  expect(calcular(mapa, 1)?.pesoBruto).toBeCloseTo(1);
  expect(calcular({ a: kit('k'), k: kit('b'), b: produto() }, 1)?.pesoBruto).toBeCloseTo(1.6);
  const doPai = calcular({ a: semReceita, pai: kit('b', 'c'), b: produto(), c: produto() }, 1);
  expect(doPai?.pesoBruto).toBeCloseTo(1.6);
});

it.each<[string, MapaParaDimensoes]>([
  ['a product that does not exist', { a: null }],
  ['a product nobody read', {}],
  ['no weight', { a: produto({ pesoBrutoKg: null }) }],
  ['weight zero', { a: produto({ pesoBrutoKg: 0, pesoLiquidoKg: 0.3 }) }],
  [
    'a parent with no weight either',
    { a: produto({ pesoBrutoKg: null, paiId: 'p' }), p: produto({ pesoBrutoKg: null }) },
  ],
  ['one side missing', { a: produto({ alturaCm: null }) }],
  [
    'a component with no weight, which a kit takes as 0.3 kg',
    { a: kit('b', 'c'), b: produto(), c: produto({ pesoBrutoKg: null }) },
  ],
  [
    'a component with no box, beside one that has it',
    { a: kit('b', 'c'), b: produto(), c: produto(semCaixa) },
  ],
  [
    'the same, one kit further down',
    { a: kit('k'), k: kit('b', 'c'), b: produto(), c: produto(semCaixa) },
  ],
  [
    'a variation with no recipe, of a kit with a component with no box',
    { a: semReceita, pai: kit('b', 'c'), b: produto(), c: produto(semCaixa) },
  ],
  [
    'that variation as a component',
    { a: kit('v'), v: semReceita, pai: kit('b', 'c'), b: produto(), c: produto(semCaixa) },
  ],
  ['a component that does not exist', { a: kit('b', 'c'), b: produto(), c: null }],
  ['a kit inside itself', { a: kit('k'), k: kit('a') }],
])('does not guess: %s', (_, mapa) => expect(calcular(mapa)).toBeNull());

it('does not let one measured item hide another that is not', () => {
  const itens = [
    { produtoUid: 'a', quantidade: 1 },
    { produtoUid: 'b', quantidade: 1 },
  ];
  expect(volumeConhecido(itens, { a: produto(), b: produto() })).not.toBeNull();
  expect(volumeConhecido(itens, { a: produto(), b: produto({ alturaCm: 0 }) })).toBeNull();
});

it('gives up on more than one package can carry', () => {
  expect(calcular({ a: produto() }, 20)).not.toBeNull();
  expect(calcular({ a: produto() }, 1_000)).toBeNull();
  // Long, and dearer for that, but it does travel.
  expect(calcular({ a: produto({ profundidadeCm: 70 }) }, 1)).not.toBeNull();
  expect(volumeConhecido([], {})).toBeNull();
});
