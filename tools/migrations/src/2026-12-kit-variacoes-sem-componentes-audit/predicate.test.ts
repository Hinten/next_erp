import { describe, expect, it } from 'vitest';
import { familiasComProblema, lerMembro, linhasDoRelatorio } from './predicate';

const receita = { c1: { quantidade: 1 } };
const doc = (id: string, data: Record<string, unknown>) =>
  lerMembro(id, { nome: 'Kit ' + id, sku: id.toUpperCase(), ...data });
const pai = (id: string, data: Record<string, unknown> = {}) =>
  doc(id, { paiId: null, ehKit: true, componentesKit: receita, ...data });
const filho = (id: string, paiId: string, data: Record<string, unknown> = {}) =>
  doc(id, {
    paiId,
    ehKit: true,
    componentesKit: receita,
    ordem: 0,
    variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/' + id],
    ...data,
  });

describe('kits with variations missing components', () => {
  it('lists a family once, naming only what is wrong', () => {
    const [achado, ...resto] = familiasComProblema([
      filho('p', 'k'),
      filho('m', 'k', { componentesKit: null }),
      filho('g', 'k', { componentesKit: {}, ehKit: false }),
      pai('k'),
    ]);
    expect(resto).toEqual([]);
    expect(achado).toMatchObject({
      totalDeVariacoes: 3,
      paiSemComponentes: false,
      semComponentes: ['M – Kit m', 'G – Kit g'],
      semMarcaDeKit: ['G – Kit g'],
    });
  });

  it('reports a variation with a recipe whose kit flag is off', () => {
    expect(familiasComProblema([pai('k'), filho('p', 'k', { ehKit: false })])).toMatchObject([
      { semComponentes: [], semMarcaDeKit: ['P – Kit p'] },
    ]);
  });

  it('skips a complete kit, a produto that is not a kit, and the hidden sole member', () => {
    expect(
      familiasComProblema([
        pai('a'),
        filho('ap', 'a'),
        pai('b', { ehKit: false, componentesKit: null }),
        filho('bp', 'b', { ehKit: false, componentesKit: null }),
        pai('c', { filhoUnicoId: 'cu', nome: 'Simples', sku: 'S' }),
        filho('cu', 'c', {
          nome: 'Simples',
          sku: 'S',
          ordem: null,
          variacoesUid: null,
          componentesKit: null,
        }),
      ]),
    ).toEqual([]);
  });

  it('separates the kits that start blocking from those already blocked by the parent', () => {
    const achados = familiasComProblema([
      pai('a'),
      filho('ap', 'a', { componentesKit: null }),
      pai('b', { componentesKit: null }),
      filho('bp', 'b', { componentesKit: null }),
    ]);
    expect(linhasDoRelatorio(achados, 4)).toEqual([
      'produtos lidos: 4',
      'kits com variações sem componentes: 2 (2 variações)',
      '  passam a bloquear ao salvar: 1',
      '  já bloqueavam (o pai também não tem componentes): 1',
      'variações de kit com a marca «É kit» desligada: 0',
    ]);
  });

  it('reads malformed stored values as missing', () => {
    expect(lerMembro('x', { componentesKit: ['a'], ehKit: 'sim', ordem: '1', sku: 3 })).toEqual({
      id: 'x',
      nome: null,
      sku: null,
      paiId: null,
      ordem: null,
      ehKit: false,
      componentesKit: null,
      filhoUnicoId: null,
      variacoesUid: null,
      grupoDeVariacoesUid: null,
    });
  });
});
