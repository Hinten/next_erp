/**
 * A stored link field against the store's live value, as the link schema reads it. Invented values
 * only.
 */
import { describe, expect, it } from 'vitest';

import { difereDoArmazenadoLi } from './espelhoVinculoLi';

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
