import { describe, expect, it } from 'vitest';
import { CAMPOS_PLANO, planejarPedido, produtoIdDaChaveDeItens } from './transform';

describe('produtoIdDaChaveDeItens — the legacy path-key fold', () => {
  it.each([
    ['produtos/EKUF8uirRLZC9q6Tc1tI', 'EKUF8uirRLZC9q6Tc1tI'],
    ['documents/produtos/EKUF8uirRLZC9q6Tc1tI', 'EKUF8uirRLZC9q6Tc1tI'],
  ])('folds %j to the bare id', (chave, id) => {
    expect(produtoIdDaChaveDeItens(chave)).toBe(id);
  });

  // The near-misses: every one must come back VERBATIM. A fold that reached any
  // of them would bind a line to a produto it does not name.
  it.each([
    ['a bare id', 'EKUF8uirRLZC9q6Tc1tI'],
    ['the unbound sentinel', 'NONE'],
    ['the empty sentinel', ''],
    ['an id that merely contains "produtos"', 'produtosEKUF8'],
    ['an id ending in "produtos"', 'meusprodutos'],
    ['another prefix ending in "produtos/"', 'meus-produtos/abc'],
    ['another collection', 'clientes/abc'],
    ['another collection in documents/ form', 'documents/clientes/abc'],
    ['a subcollection path under a produto', 'produtos/abc/estoques/def'],
    ['two segments after the prefix', 'produtos/a/b'],
    ['an empty id after the prefix', 'produtos/'],
    ['"documents/" + a bare id', 'documents/abc'],
    ['a leading slash', '/produtos/abc'],
    ['a case variant', 'Produtos/abc'],
  ])('leaves %s unchanged', (_label, chave) => {
    expect(produtoIdDaChaveDeItens(chave)).toBe(chave);
  });
});

/** A legacy line: Flutter never persisted the item's own `produtoUid`. */
const linha = (ordem: number, extra: Record<string, unknown> = {}) => ({
  ordem,
  sku: `S${ordem}`,
  precoDeVenda: 10,
  quantidade: 1,
  ...extra,
});

describe('planejarPedido — itens', () => {
  // The exact shape the migration rehearsal found.
  it('re-keys path keys and fills each legacy item produtoUid from its key', () => {
    const plano = planejarPedido({
      itens: {
        'produtos/deab4805': [linha(1)],
        'produtos/EKUF8uirRLZC9q6Tc1tI': [linha(2)],
      },
      itensIds: ['deab4805', 'EKUF8uirRLZC9q6Tc1tI'],
    });
    expect(plano.patch.itens).toEqual({
      deab4805: [linha(1, { produtoUid: 'deab4805' })],
      EKUF8uirRLZC9q6Tc1tI: [linha(2, { produtoUid: 'EKUF8uirRLZC9q6Tc1tI' })],
    });
    expect(plano.avisos).toEqual([]);
    expect(plano.contagem).toEqual({
      chavesNormalizadas: 2,
      chavesColapsadas: 0,
      produtoUidPreenchidos: 2,
      produtoUidNormalizados: 0,
    });
  });

  it('fills produtoUid under a bare key too — the app writes it on every item', () => {
    const plano = planejarPedido({ itens: { P: [linha(1)] } });
    expect(plano.patch.itens).toEqual({ P: [linha(1, { produtoUid: 'P' })] });
    expect(plano.contagem.chavesNormalizadas).toBe(0);
  });

  it('concatenates the lists of keys that collapse to one id, in entry order', () => {
    const plano = planejarPedido({
      itens: {
        'produtos/X': [linha(1)],
        X: [linha(2, { produtoUid: 'X' })],
        'documents/produtos/X': [linha(3)],
      },
    });
    expect(plano.patch.itens).toEqual({
      X: [
        linha(1, { produtoUid: 'X' }),
        linha(2, { produtoUid: 'X' }),
        linha(3, { produtoUid: 'X' }),
      ],
    });
    expect(plano.contagem.chavesColapsadas).toBe(2);
  });

  it('keeps the unbound buckets unbound', () => {
    const plano = planejarPedido({ itens: { NONE: [linha(1)], '': [linha(2)] } });
    expect(plano.patch).toEqual({});
  });

  it('folds a path-shaped item produtoUid', () => {
    const plano = planejarPedido({ itens: { A: [linha(1, { produtoUid: 'produtos/A' })] } });
    expect(plano.patch.itens).toEqual({ A: [linha(1, { produtoUid: 'A' })] });
    expect(plano.contagem.produtoUidNormalizados).toBe(1);
  });

  it('never overwrites an item produtoUid that names another produto — reports it', () => {
    const plano = planejarPedido({ itens: { 'produtos/A': [linha(1, { produtoUid: 'B' })] } });
    expect(plano.patch.itens).toEqual({ A: [linha(1, { produtoUid: 'B' })] });
    expect(plano.avisos).toEqual([
      expect.objectContaining({ campo: 'itens.produtos/A.0.produtoUid', valor: 'B' }),
    ]);
  });

  // Near-miss of the fold above: a PATH-shaped produtoUid that names ANOTHER
  // produto is a disagreement, not a shape to normalise — folding it to 'B'
  // would make it the reference the stock sync uses while NF-e reads 'A'.
  it('does not fold a path-shaped produtoUid that disagrees with its key', () => {
    const plano = planejarPedido({
      itens: { 'produtos/A': [linha(1, { produtoUid: 'produtos/B' })] },
    });
    expect(plano.patch.itens).toEqual({ A: [linha(1, { produtoUid: 'produtos/B' })] });
    expect(plano.contagem.produtoUidNormalizados).toBe(0);
    expect(plano.avisos).toEqual([
      expect.objectContaining({ campo: 'itens.produtos/A.0.produtoUid', valor: 'produtos/B' }),
    ]);
  });

  it('leaves a foreign-collection key alone, unfilled, and reports it', () => {
    const plano = planejarPedido({ itens: { 'clientes/Z': [linha(1)] } });
    expect(plano.patch).toEqual({});
    expect(plano.avisos.map((a) => a.campo)).toEqual(['itens.clientes/Z']);
  });

  it('reports a list or item of an unexpected type and leaves it as stored', () => {
    const plano = planejarPedido({ itens: { 'produtos/A': 'junk', B: [7] } });
    expect(plano.patch.itens).toEqual({ A: 'junk', B: [7] });
    expect(plano.avisos.map((a) => a.campo)).toEqual(['itens.produtos/A', 'itens.B.0']);
  });

  it('refuses the whole map when a collapse would have to merge a non-array', () => {
    const plano = planejarPedido({ itens: { 'produtos/A': [linha(1)], A: 'junk' } });
    expect(plano.patch).toEqual({});
    expect(plano.avisos.some((a) => a.motivo.includes('mapa inteiro'))).toBe(true);
  });

  it.each([undefined, null, [], 'x', 3])('plans nothing for itens = %j', (itens) => {
    expect(planejarPedido({ itens }).patch).toEqual({});
  });

  it('is idempotent: a planned pedido plans nothing on a second pass', () => {
    const data = {
      itens: { 'produtos/A': [linha(1)], A: [linha(2)], NONE: [linha(3)] },
      itensDevolvidos: { origem: { 'produtos/B': [linha(4)] } },
    };
    const primeiro = planejarPedido(data);
    const segundo = planejarPedido({ ...data, ...primeiro.patch });
    expect(segundo.patch).toEqual({});
  });
});

describe('planejarPedido — itensDevolvidos', () => {
  it('folds the INNER produto keys and fills produtoUid, keeping the origin key', () => {
    const plano = planejarPedido({
      itensDevolvidos: {
        pedidoOrigem: { 'produtos/A': [linha(1)] },
        NONE: { B: [linha(2)] },
      },
    });
    expect(plano.patch.itensDevolvidos).toEqual({
      pedidoOrigem: { A: [linha(1, { produtoUid: 'A' })] },
      NONE: { B: [linha(2, { produtoUid: 'B' })] },
    });
  });

  it('never folds an outer key, even one shaped like a produto path', () => {
    const plano = planejarPedido({ itensDevolvidos: { 'produtos/P': { A: [linha(1)] } } });
    expect(Object.keys(plano.patch.itensDevolvidos ?? {})).toEqual(['produtos/P']);
  });

  it('plans nothing for a null itensDevolvidos', () => {
    expect(planejarPedido({ itensDevolvidos: null }).patch).toEqual({});
  });
});

describe('planejarPedido — itensIds is reported, never written', () => {
  it('stays silent when itensIds matches the folded keys (sentinels ignored)', () => {
    const plano = planejarPedido({
      itens: { 'produtos/A': [linha(1)], NONE: [linha(2)] },
      itensIds: ['A', 'NONE'],
    });
    expect(plano.avisos).toEqual([]);
  });

  it('reports a disagreement and does not touch itensIds', () => {
    const plano = planejarPedido({ itens: { 'produtos/A': [linha(1)] }, itensIds: ['Z'] });
    expect(plano.patch).not.toHaveProperty('itensIds');
    expect(plano.avisos).toEqual([expect.objectContaining({ campo: 'itensIds', valor: ['Z'] })]);
  });
});

describe('CAMPOS_PLANO — the walk projection', () => {
  it('names every field planejarPedido reads, and nothing else', () => {
    const lidos = new Set<string>();
    const espiao = new Proxy(
      {
        itens: { 'produtos/A': [linha(1)] },
        itensDevolvidos: { o: { 'produtos/B': [linha(2)] } },
        itensIds: ['A'],
      } as Record<string, unknown>,
      {
        get(alvo, chave) {
          if (typeof chave === 'string') lidos.add(chave);
          return alvo[chave as string];
        },
      },
    );
    planejarPedido(espiao);
    expect([...lidos].sort()).toEqual([...CAMPOS_PLANO].sort());
  });
});
