import { describe, expect, it } from 'vitest';
import { classificarPagamento } from './predicate';

const VISTOS = new Set(['p1', 'p2']);

describe('classificarPagamento — the per-pedido walk scope, re-imposed on a collection group', () => {
  it('accepts both names under a root pedido the walk saw', () => {
    expect(classificarPagamento('pedidos/p1/pagamento/x', 'pagamento', VISTOS)).toBe('pedido');
    expect(classificarPagamento('pedidos/p2/pagamentos/y', 'pagamentos', VISTOS)).toBe('pedido');
  });

  it('near-miss: the same shape under ANOTHER root collection stays out', () => {
    // The group reaches clientes/{id}/pagamentos too; the old walk never did.
    expect(classificarPagamento('clientes/p1/pagamentos/y', 'pagamentos', VISTOS)).toBe('fora');
  });

  it('near-miss: a NESTED pedidos collection stays out (parent.parent.parent.id would accept it)', () => {
    expect(classificarPagamento('empresas/e1/pedidos/p1/pagamentos/y', 'pagamentos', VISTOS)).toBe(
      'fora',
    );
  });

  it('near-miss: a deeper collection with the same id under a pagamento stays out', () => {
    expect(classificarPagamento('pedidos/p1/pagamentos/y/pagamentos/z', 'pagamentos', VISTOS)).toBe(
      'fora',
    );
  });

  it('near-miss: the OTHER name is not this walk (singular vs plural stay distinct)', () => {
    expect(classificarPagamento('pedidos/p1/pagamentos/y', 'pagamento', VISTOS)).toBe('fora');
    expect(classificarPagamento('pedidos/p1/pagamento/x', 'pagamentos', VISTOS)).toBe('fora');
  });

  it('a pagamento whose pedido the walk did not see is an orphan — never converted', () => {
    expect(classificarPagamento('pedidos/p9/pagamentos/y', 'pagamentos', VISTOS)).toBe('orfao');
  });

  it('near-miss: a pedido id that is a prefix of a seen one is still an orphan (exact id match)', () => {
    expect(classificarPagamento('pedidos/p/pagamentos/y', 'pagamentos', VISTOS)).toBe('orfao');
    expect(classificarPagamento('pedidos/p10/pagamentos/y', 'pagamentos', VISTOS)).toBe('orfao');
  });
});
