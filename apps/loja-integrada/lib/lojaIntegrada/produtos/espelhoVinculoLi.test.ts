/**
 * A stored link field against the store's live value, as the link schema reads it. Invented values
 * only.
 */
import { describe, expect, it } from 'vitest';

import { FakeDb, asDb } from '../testing/fakeDb';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import { difereDoArmazenadoLi, espelharVinculoLi } from './espelhoVinculoLi';

type Linha = readonly [
  string,
  Record<string, unknown>,
  Parameters<typeof difereDoArmazenadoLi>[1],
  Parameters<typeof difereDoArmazenadoLi>[2],
  boolean,
];

const CATEGORIAS = ['/v1/categoria/1', '/v1/categoria/2'];

const LINHAS: readonly Linha[] = [
  ['ativo ausente lê true: igual a true', {}, 'ativo', true, false],
  ['ativo ausente lê true: difere de false', {}, 'ativo', false, true],
  ['ativo null não se lê: difere de true', { ativo: null }, 'ativo', true, true],
  ["ativo 'true' em texto não se lê: difere de true", { ativo: 'true' }, 'ativo', true, true],
  ['removido false igual a false', { removido: false }, 'removido', false, false],
  ['destaque ausente lê null: difere de false', {}, 'destaque', false, true],
  ['destaque false igual a false', { destaque: false }, 'destaque', false, false],
  ['usado true difere de false', { usado: true }, 'usado', false, true],
  ['sku ausente não se lê: difere', {}, 'sku', 'SKU-A', true],
  ['sku igual', { sku: 'SKU-A' }, 'sku', 'SKU-A', false],
  ["nome 'A' difere de 'a'", { nome: 'A' }, 'nome', 'a', true],
  [
    'marca verbatim: /v1 difere de /api/v1',
    { marca: '/v1/marca/5' },
    'marca',
    '/api/v1/marca/5',
    true,
  ],
  ['marca igual', { marca: '/api/v1/marca/5' }, 'marca', '/api/v1/marca/5', false],
  [
    'categorias na mesma ordem: iguais',
    { categorias: CATEGORIAS },
    'categorias',
    CATEGORIAS,
    false,
  ],
  [
    'categorias em outra ordem: diferem',
    { categorias: CATEGORIAS },
    'categorias',
    [...CATEGORIAS].reverse(),
    true,
  ],
  [
    'categorias a mais: diferem',
    { categorias: CATEGORIAS },
    'categorias',
    ['/v1/categoria/1'],
    true,
  ],
  [
    'uma categoria contra outra: diferem',
    { categorias: ['/v1/categoria/1'] },
    'categorias',
    ['/v1/categoria/2'],
    true,
  ],
  [
    'só a primeira de duas mudou: diferem',
    { categorias: CATEGORIAS },
    'categorias',
    ['/v1/categoria/3', '/v1/categoria/2'],
    true,
  ],
  [
    'a mesma categoria sozinha: iguais',
    { categorias: ['/v1/categoria/1'] },
    'categorias',
    ['/v1/categoria/1'],
    false,
  ],
  ['categorias ausentes leem null: diferem', {}, 'categorias', CATEGORIAS, true],
  ['categorias com um número não se leem', { categorias: [1, 2] }, 'categorias', ['1', '2'], true],
];

describe('difereDoArmazenadoLi', () => {
  it.each(LINHAS)('%s', (_titulo, armazenado, chave, vivo, difere) => {
    expect(difereDoArmazenadoLi(armazenado, chave, vivo)).toBe(difere);
  });

  it('a herdada não é guardada: um ativo false no protótipo lê true', () => {
    const armazenado = Object.create({ ativo: false }) as Record<string, unknown>;
    expect(difereDoArmazenadoLi(armazenado, 'ativo', true)).toBe(false);
  });
});

const BASE = 'produtos/prod-filho-1/produtolojaintegrada';
const DETALHE = {
  sku: 'SKU-A-1',
  nome: 'Produto 501',
  ativo: true,
  bloqueado: false,
  removido: false,
  categorias: ['/api/v1/categoria/1'],
  marca: '/api/v1/marca/1',
  destaque: true,
  usado: false,
};

async function espelhar(detalhe: Record<string, unknown>, pai = false) {
  const db = new FakeDb();
  seedLinkFilho(db, 'prod-filho-1', 'link-501', 'conta-1', 501);
  const r = await espelharVinculoLi(
    asDb(db),
    { contaId: 'conta-1', produtoId: 'prod-filho-1', idLi: 501, pai },
    detalhe as Parameters<typeof espelharVinculoLi>[2],
  );
  return { db, r, escrito: db.escritasEm(`${BASE}/link-501`)[0]?.dados ?? null };
}

describe('espelharVinculoLi', () => {
  it('uma variação: só sku e nome mudam; nada da ficha, nem os iguais', async () => {
    const { r, escrito } = await espelhar(DETALHE);
    expect(escrito).toEqual({ sku: 'SKU-A-1', nome: 'Produto 501' });
    expect(r).toEqual({ gravados: 1, perdidos: [] });
  });

  it('o principal: também categorias, marca, destaque e usado, verbatim', async () => {
    const { escrito } = await espelhar(DETALHE, true);
    expect(escrito).toEqual({
      sku: 'SKU-A-1',
      nome: 'Produto 501',
      categorias: ['/api/v1/categoria/1'],
      marca: '/api/v1/marca/1',
      destaque: true,
      usado: false,
    });
  });

  it.each([
    ['ausente', {}],
    ['null', { sku: null, nome: null, removido: null, categorias: null, marca: null, usado: null }],
    ['número', { sku: 5, nome: 5, removido: 0, categorias: 5, marca: 5, usado: 0 }],
    ['vazio', { sku: '', nome: '', categorias: [], marca: '' }],
    ['lista com um número', { categorias: ['/api/v1/categoria/1', 1] }],
  ])('um valor vivo %s não escreve nada', async (_t, detalhe) => {
    const { r, escrito } = await espelhar(detalhe, true);
    expect(escrito).toBeNull();
    expect(r).toEqual({ gravados: 0, perdidos: [] });
  });

  it.each([
    ['ativo false sobre um ausente (que lê true)', {}, { ativo: false }, { ativo: false }],
    ['bloqueado false sobre um true guardado', { bloqueado: true }, {}, { bloqueado: false }],
    ['vizinho: ativo true sobre um ausente, nada', {}, {}, null],
  ])('um booleano que a loja mostra: %s', async (_t, guardado, vivo, escrito) => {
    const db = new FakeDb();
    seedLinkFilho(db, 'prod-filho-1', 'link-501', 'conta-1', 501, {
      sku: 'SKU-A-1',
      nome: 'Produto 501',
      ...guardado,
    });
    await espelharVinculoLi(
      asDb(db),
      { contaId: 'conta-1', produtoId: 'prod-filho-1', idLi: 501, pai: false },
      {
        sku: 'SKU-A-1',
        nome: 'Produto 501',
        ativo: true,
        bloqueado: false,
        ...vivo,
      } as Parameters<typeof espelharVinculoLi>[2],
    );
    expect(db.escritasEm(`${BASE}/link-501`)[0]?.dados ?? null).toEqual(escrito);
  });

  it('dois documentos do mesmo id na conta: os dois; outra conta e id em texto: nenhum', async () => {
    const db = new FakeDb();
    seedLinkFilho(db, 'prod-filho-1', 'link-501', 'conta-1', 501);
    seedLinkFilho(db, 'prod-filho-1', 'link-501-b', 'conta-1', 501);
    seedLinkFilho(db, 'prod-filho-1', 'link-outra', 'conta-2', 501);
    seedLinkFilho(db, 'prod-filho-1', 'link-texto', 'conta-1', '501');
    seedLinkFilho(db, 'prod-filho-1', 'link-502', 'conta-1', 502);
    const r = await espelharVinculoLi(
      asDb(db),
      { contaId: 'conta-1', produtoId: 'prod-filho-1', idLi: 501, pai: false },
      DETALHE as Parameters<typeof espelharVinculoLi>[2],
    );
    expect(r).toEqual({ gravados: 2, perdidos: [] });
    const escritos = ['link-501', 'link-501-b', 'link-outra', 'link-texto', 'link-502'].map(
      (id) => db.escritasEm(`${BASE}/${id}`).length,
    );
    expect(escritos).toEqual([1, 1, 0, 0, 0]);
  });
});
