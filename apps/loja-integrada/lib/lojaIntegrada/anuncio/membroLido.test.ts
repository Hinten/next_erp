/**
 * The store's variation ids under a main product, as the listing steps read them. Invented values
 * only.
 */
import { describe, expect, it } from 'vitest';
import type { ProdutoCompletoDetalheLi } from '@delfrance/integrations-loja-integrada';

import { uriProdutoLi } from '../testing/produtosLi';
import { idsDosFilhosLi } from './membroLido';

describe('idsDosFilhosLi', () => {
  it.each([
    ['a variation the store lists twice ⇒ its id once, ascending', [502, 501, 502], [501, 502]],
    ['neighbour: two ids stay two, ascending', [502, 501], [501, 502]],
  ])('%s', (_t, ids, esperado) => {
    const d = { filhos: ids.map((id) => uriProdutoLi(id)) } as unknown as ProdutoCompletoDetalheLi;
    expect(idsDosFilhosLi(d)).toEqual(esperado);
  });
});
