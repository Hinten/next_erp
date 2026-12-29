import { describe, expect, it } from 'vitest';

import { MigrationArgError } from '../runner';
import {
  idCriadoPeloImport,
  idsCitados,
  lerAlvos,
  recusasDe,
  type DuplicadaLida,
  type FilhoLido,
} from './transform';

const PAI = 'pai-1';
const MODELO = 2000458802;
const ID = idCriadoPeloImport(PAI, MODELO);
const uid = (grupo: string, v: string) => `documents/grupoDeVariacoes/${grupo}/variacoes/${v}`;
const P = uid('tam', 'p');
const VERDE = uid('cor', 'verde');

const FICAM: FilhoLido[] = [
  { id: 'orig-p', variacoesUid: [P, VERDE] },
  { id: 'orig-m', variacoesUid: [uid('tam', 'm'), VERDE] },
];

function recusas(
  parcial: Partial<DuplicadaLida> = {},
  outros: Partial<Parameters<typeof recusasDe>[0]> = {},
) {
  return recusasDe({
    paiId: PAI,
    filhoUnicoId: null,
    ficam: FICAM,
    emPedidos: new Set(),
    duplicada: {
      id: ID,
      variacoesUid: [P],
      vinculos: [{ modelId: MODELO, anuncioRef: `documents/produtos/${PAI}/prodshopee/l1` }],
      reservas: [0],
      subcolecoes: ['estoques', 'variashopee', 'historicoDeModificacoes'],
      emKit: false,
      ...parcial,
    },
    ...outros,
  });
}

describe('lerAlvos', () => {
  it('reads one parent and its duplicates', () => {
    expect(lerAlvos(['pai=a', 'duplicada=b', 'duplicada=c'])).toEqual({
      paiId: 'a',
      duplicadas: ['b', 'c'],
    });
  });

  it.each([
    [[]],
    [['pai=a']],
    [['duplicada=b']],
    [['pai=a', 'pai=z', 'duplicada=b']],
    [['pai=a', 'duplicada=a']],
    [['pai=a', 'duplicada=b', 'duplicada=b']],
    [['pai=a', 'duplicada=']],
    [['pai=a', 'duplicada=x/y']],
    [['pai=a', 'filho=b']],
    [['a', 'b']],
  ])('refuses %j', (targets) => {
    expect(() => lerAlvos(targets)).toThrow(MigrationArgError);
  });
});

describe('recusasDe', () => {
  it('lets the duplicate go: same size, and only the original has the colour', () => {
    expect(recusas()).toEqual([]);
  });

  it("the id rule is the importer's, digest pinned", () => {
    // Same preimage as `idProdutoFilhoShopee`: `<parent>|<model_id>`.
    expect(idCriadoPeloImport('pai', 7)).toBe(
      '52fabd0b977905266c21c293a3d6fce987521842793f9036ef1077216dfc8dd9',
    );
  });

  it('each guard refuses on its own', () => {
    const anuncio = `documents/produtos/${PAI}/prodshopee/l1`;
    expect(recusas({}, { filhoUnicoId: ID })).toEqual(['pai-aponta-para-ela']);
    expect(recusas({}, { ficam: FICAM.slice(0, 1) })).toEqual(['pai-aponta-para-ela']);
    expect(recusas({ vinculos: [] })).toEqual(['sem-vinculo-shopee-unico']);
    expect(
      recusas({
        vinculos: [
          { modelId: MODELO, anuncioRef: anuncio },
          { modelId: MODELO, anuncioRef: anuncio },
        ],
      }),
    ).toEqual(['sem-vinculo-shopee-unico']);
    expect(
      recusas({ vinculos: [{ modelId: MODELO, anuncioRef: 'produtos/outro/prodshopee/l1' }] }),
    ).toEqual(['vinculo-de-outro-anuncio']);
    expect(recusas({ vinculos: [{ modelId: MODELO + 1, anuncioRef: anuncio }] })).toEqual([
      'nao-criada-pelo-import',
    ]);
    expect(recusas({ subcolecoes: ['variashopee', 'variacaoMercadoLivre'] })).toEqual([
      'outro-canal',
    ]);
    expect(recusas({ emKit: true })).toEqual(['em-kit']);
    expect(recusas({}, { emPedidos: new Set([ID]) })).toEqual(['em-pedido']);
  });

  it.each([1, -1, null, undefined, '0'])('a reservation of %j refuses', (reservada) => {
    expect(recusas({ reservas: [0, reservada] })).toEqual(['estoque-reservado']);
  });

  it('⛔ a REAL variation the import created is never a duplicate', () => {
    // No other variation covers its size.
    expect(recusas({ variacoesUid: [uid('tam', 'gg')] })).toEqual(['sem-variacao-original']);
    // The same options as another one: which is the original cannot be told.
    expect(recusas({ variacoesUid: [P, VERDE] })).toEqual(['sem-variacao-original']);
    // Two colours cover the size.
    expect(
      recusas({}, { ficam: [...FICAM, { id: 'x', variacoesUid: [P, uid('cor', 'azul')] }] }),
    ).toEqual(['sem-variacao-original']);
    expect(recusas({ variacoesUid: [] })).toEqual(['sem-variacao-original']);
  });
});

describe('idsCitados', () => {
  it('finds an id as a key, a value and inside a path, at any depth', () => {
    expect([...idsCitados({ itens: { [ID]: [] } }, [ID])]).toEqual([ID]);
    expect([...idsCitados({ a: [{ b: ID }] }, [ID])]).toEqual([ID]);
    expect([...idsCitados({ ref: `documents/produtos/${ID}` }, [ID, 'zz'])]).toEqual([ID]);
  });

  it('ignores the rest, and does not walk into class instances', () => {
    const circular: Record<string, unknown> = Object.create({ classe: true }) as never;
    circular.eu = circular;
    expect(idsCitados({ a: null, n: 3, itens: { NONE: [{ x: 'y' }] }, circular }, [ID]).size).toBe(
      0,
    );
  });
});
