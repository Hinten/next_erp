import { describe, expect, it } from 'vitest';

import {
  CLASSE,
  censar,
  contagemPorConta,
  gatePassa,
  linhaDeRecusa,
  linhaDoGate,
  produtoDoCaminhoShopee,
  produtosDosVinculos,
  recusaSemContasShopee,
  type Achado,
  type ContaLida,
  type EntradaDoCenso,
  type FilhoLido,
  type ProdutoLido,
  type ResultadoDoCenso,
  type VinculoLido,
} from './transform';

/* -------------------------------------------------------------------------- */
/*                                  Fixtures                                   */
/* -------------------------------------------------------------------------- */

/** Shopee contas S and T, a Mercado Livre M, a Loja Integrada L, and Z of another tipo. */
const CONTAS: ContaLida[] = [
  { id: 'S', tipo: 5 },
  { id: 'T', tipo: 5 },
  { id: 'M', tipo: 1 },
  { id: 'L', tipo: 3 },
  { id: 'Z', tipo: 8 },
];

const ITEM_ID = 2500139861;

/** A live listing of conta S under `produtos/<produtoId>`. */
function vinculo(
  produtoId: string,
  docId: string,
  over: Record<string, unknown> = {},
): VinculoLido {
  return {
    caminho: `produtos/${produtoId}/prodshopee/${docId}`,
    dados: {
      contaProdutoShopeeOuterRef: 'documents/integracao/S',
      item_id: ITEM_ID,
      estadoAnuncio: 'ativo',
      ...over,
    },
  };
}

const produto = (over: Partial<ProdutoLido> = {}): ProdutoLido => ({
  existe: true,
  integracoesComProduto: [],
  paiId: null,
  ...over,
});

/**
 * One corpus. `produtos` names every produto the links point at; a produto left out reads as
 * absent, the way a `getAll` miss does. `filhos` omitted ⇒ read 4 was run and found no child;
 * `null` ⇒ read 4 was not run.
 */
function entrada(over: {
  contas?: ContaLida[];
  vinculos?: VinculoLido[];
  produtos?: Record<string, ProdutoLido>;
  filhos?: Record<string, FilhoLido[]> | null;
}): EntradaDoCenso {
  const vinculos = over.vinculos ?? [];
  const produtos = new Map<string, ProdutoLido>();
  for (const id of produtosDosVinculos(vinculos)) {
    produtos.set(id, over.produtos?.[id] ?? produto({ existe: false }));
  }
  const filhos =
    over.filhos === null
      ? null
      : new Map(Object.entries(over.filhos ?? {}).map(([k, v]) => [k, v]));
  return { contas: over.contas ?? CONTAS, vinculos, produtos, filhos };
}

/**
 * A healthy witness produto: a live listing of S, and S already in the array. It keeps the gate
 * evaluated (contas and live listings above 0) and reports nothing itself.
 */
const TESTEMUNHA = {
  vinculo: vinculo('testemunha', '1'),
  produto: produto({ integracoesComProduto: ['S'] }),
};

/** The census over the witness plus `vinculos`, `produtos` and `filhos`. */
function censoCom(
  vinculos: VinculoLido[],
  produtos: Record<string, ProdutoLido>,
  filhos: Record<string, FilhoLido[]> | null = {},
): ResultadoDoCenso {
  return censar(
    entrada({
      vinculos: [TESTEMUNHA.vinculo, ...vinculos],
      produtos: { testemunha: TESTEMUNHA.produto, ...produtos },
      filhos,
    }),
  );
}

function daClasse(r: ResultadoDoCenso, classe: string): Achado[] {
  return r.achados.filter((a) => a.classe === classe);
}

/** Everything but the witness, as (class, path, conta). */
function linhas(r: ResultadoDoCenso): Array<[string, string, string | null]> {
  return r.achados.map((a) => [a.classe, a.caminho, a.contaId]);
}

/* -------------------------------------------------------------------------- */
/*                 equal pairs: every stored shape of one gap                  */
/* -------------------------------------------------------------------------- */

describe('equal pairs: every stored shape of one gap reports shopee-ausente', () => {
  const casos: Array<[string, Record<string, unknown>, Partial<ProdutoLido>]> = [
    ['the array absent', {}, { integracoesComProduto: undefined }],
    ['the array null', {}, { integracoesComProduto: null }],
    ['the array empty', {}, { integracoesComProduto: [] }],
    ['the array holding another conta', {}, { integracoesComProduto: ['T', 'M'] }],
    ['the ref in the bare form', { contaProdutoShopeeOuterRef: 'integracao/S' }, {}],
    ['the ref with a leading slash', { contaProdutoShopeeOuterRef: '/documents/integracao/S' }, {}],
    ['estadoAnuncio null (never folded)', { estadoAnuncio: null }, {}],
    ['estadoAnuncio absent', { estadoAnuncio: undefined }, {}],
    ['a paused listing', { estadoAnuncio: 'pausado' }, {}],
    ['a banned listing', { estadoAnuncio: 'banido' }, {}],
  ];

  it.each(casos)('%s ⇒ shopee-ausente, and S in the add plan', (_nome, link, prod) => {
    const r = censoCom([vinculo('p', '9', link)], { p: produto(prod) });
    expect(linhas(r)).toEqual([[CLASSE.shopeeAusente, 'produtos/p', 'S']]);
    expect(r.plano).toEqual([{ produtoId: 'p', contaId: 'S' }]);
    expect(r.gate.ausente).toBe(1);
    expect(gatePassa(r.gate)).toBe(false);
  });

  it('the shopee-ausente row carries the stored value it was judged against', () => {
    const r = censoCom([vinculo('p', '9')], { p: produto({ integracoesComProduto: ['T'] }) });
    expect(daClasse(r, CLASSE.shopeeAusente)[0]).toMatchObject({
      campo: 'integracoesComProduto',
      valor: ['T'],
    });
  });

  it('two live listings of S on one produto are ONE gap', () => {
    const r = censoCom([vinculo('p', '9'), vinculo('p', '8', { item_id: 7 })], { p: produto() });
    expect(r.plano).toEqual([{ produtoId: 'p', contaId: 'S' }]);
    expect(r.gate.ausente).toBe(1);
    expect(r.gate.anunciosVivos).toBe(3);
  });

  it('a produto missing two contas is two gaps, sorted by conta', () => {
    const r = censoCom(
      [vinculo('p', '9', { contaProdutoShopeeOuterRef: 'integracao/T' }), vinculo('p', '8')],
      { p: produto() },
    );
    expect(r.plano).toEqual([
      { produtoId: 'p', contaId: 'S' },
      { produtoId: 'p', contaId: 'T' },
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                near misses                                  */
/* -------------------------------------------------------------------------- */

describe('near misses', () => {
  it.each([
    ['removed', { estadoAnuncio: 'removido' }],
    ['a draft (item_id null)', { item_id: null }],
    ['item_id 0', { item_id: 0 }],
    ['item_id negative', { item_id: -1 }],
    ["item_id as text '2500139861'", { item_id: '2500139861' }],
  ])('a listing that is %s is not live ⇒ no finding, no plan', (_caso, over) => {
    const r = censoCom([vinculo('p', '9', over)], { p: produto() });
    expect(linhas(r)).toEqual([]);
    expect(r.plano).toEqual([]);
    // Only the witness is judged.
    expect(r.gate.anunciosVivos).toBe(1);
  });

  it('an array already holding S ⇒ no finding', () => {
    const r = censoCom([vinculo('p', '9')], { p: produto({ integracoesComProduto: ['T', 'S'] }) });
    expect(linhas(r)).toEqual([]);
  });

  it("⚠️ NEAR-MISS: an array holding 'integracao/S' does not hold S ⇒ shopee-ausente AND entrada-em-forma-de-caminho", () => {
    const r = censoCom([vinculo('p', '9')], {
      p: produto({ integracoesComProduto: ['integracao/S'] }),
    });
    expect(linhas(r)).toEqual([
      [CLASSE.entradaEmFormaDeCaminho, 'produtos/p', 'S'],
      [CLASSE.shopeeAusente, 'produtos/p', 'S'],
    ]);
    expect(r.plano).toEqual([{ produtoId: 'p', contaId: 'S' }]);
  });

  it("the canonical path form 'documents/integracao/S' is a path-shaped entry too", () => {
    const r = censoCom([vinculo('p', '9')], {
      p: produto({ integracoesComProduto: ['S', 'documents/integracao/S'] }),
    });
    expect(linhas(r)).toEqual([[CLASSE.entradaEmFormaDeCaminho, 'produtos/p', 'S']]);
    expect(r.plano).toEqual([]);
  });

  it.each([[' S'], ['S '], ['s']])(
    "an array holding '%s' does not hold S ⇒ shopee-ausente",
    (x) => {
      const r = censoCom([vinculo('p', '9')], { p: produto({ integracoesComProduto: [x] }) });
      expect(linhas(r)).toEqual([[CLASSE.shopeeAusente, 'produtos/p', 'S']]);
    },
  );

  it('a live listing of a conta whose doc is gone ⇒ shopee-conta-inexistente, never shopee-ausente', () => {
    const r = censoCom([vinculo('p', '9', { contaProdutoShopeeOuterRef: 'integracao/GONE' })], {
      p: produto(),
    });
    expect(linhas(r)).toEqual([[CLASSE.shopeeContaInexistente, 'produtos/p/prodshopee/9', 'GONE']]);
    expect(r.plano).toEqual([]);
    expect(r.gate.contaInexistente).toBe(1);
  });

  it.each([['M'], ['L'], ['Z']])(
    'a live listing naming the %s conta (another tipo) ⇒ shopee-conta-de-outro-tipo, never added',
    (conta) => {
      const r = censoCom(
        [vinculo('p', '9', { contaProdutoShopeeOuterRef: `documents/integracao/${conta}` })],
        { p: produto() },
      );
      expect(linhas(r)).toEqual([
        [CLASSE.shopeeContaDeOutroTipo, 'produtos/p/prodshopee/9', conta],
      ]);
      expect(r.plano).toEqual([]);
    },
  );

  it("a conta whose tipo is stored as the TEXT '5' is not a Shopee conta", () => {
    const r = censar(
      entrada({
        contas: [...CONTAS, { id: 'X', tipo: '5' }],
        vinculos: [
          TESTEMUNHA.vinculo,
          vinculo('p', '9', { contaProdutoShopeeOuterRef: 'integracao/X' }),
        ],
        produtos: { testemunha: TESTEMUNHA.produto, p: produto() },
      }),
    );
    expect(daClasse(r, CLASSE.shopeeContaDeOutroTipo).map((a) => a.contaId)).toEqual(['X']);
    expect(r.plano).toEqual([]);
  });

  it.each([
    ['a ref to another collection', { contaProdutoShopeeOuterRef: 'documents/categorias/S' }],
    ['the ref inside an array', { contaProdutoShopeeOuterRef: ['documents/integracao/S'] }],
    ['no conta ref at all', { contaProdutoShopeeOuterRef: undefined }],
    [
      'only the Mercado Livre conta field',
      { contaProdutoShopeeOuterRef: undefined, contaOuterRef: 'documents/integracao/S' },
    ],
  ])('⚠️ NEAR-MISS: %s ⇒ shopee-conta-ilegivel, never shopee-ausente', (_caso, over) => {
    const r = censoCom([vinculo('p', '9', over)], { p: produto() });
    expect(linhas(r)).toEqual([[CLASSE.shopeeContaIlegivel, 'produtos/p/prodshopee/9', null]]);
    expect(r.plano).toEqual([]);
  });

  it('an orphan link (its produto doc is gone) ⇒ shopee-produto-ausente, nothing else', () => {
    const r = censoCom([vinculo('orfao', '9')], {});
    expect(linhas(r)).toEqual([[CLASSE.shopeeProdutoAusente, 'produtos/orfao/prodshopee/9', 'S']]);
    expect(r.plano).toEqual([]);
    expect(r.gate.produtos).toBe(1);
  });

  it('a removed listing on a produto whose doc is gone is still an orphan row (every link is placed)', () => {
    const r = censoCom([vinculo('orfao', '9', { estadoAnuncio: 'removido' })], {});
    expect(linhas(r)).toEqual([[CLASSE.shopeeProdutoAusente, 'produtos/orfao/prodshopee/9', 'S']]);
  });
});

/* -------------------------------------------------------------------------- */
/*                           the stored field's shape                          */
/* -------------------------------------------------------------------------- */

describe('shopee-campo-invalido', () => {
  it.each([[{ invalido: true }], ['S'], [7], [true]])(
    'a field stored as %j ⇒ shopee-campo-invalido, gated, never planned (a union would overwrite it)',
    (valor) => {
      const r = censoCom([vinculo('p', '9')], { p: produto({ integracoesComProduto: valor }) });
      expect(linhas(r)).toEqual([[CLASSE.shopeeCampoInvalido, 'produtos/p', 'S']]);
      expect(r.plano).toEqual([]);
      expect(r.gate.campoInvalido).toBe(1);
      expect(gatePassa(r.gate)).toBe(false);
      expect(daClasse(r, CLASSE.shopeeCampoInvalido)[0]!.valor).toEqual(valor);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                         the safety rule: the plan                           */
/* -------------------------------------------------------------------------- */

describe('the safety rule: the add plan only ever holds Shopee contas', () => {
  it('every other class stays out of the plan and gates nothing', () => {
    const r = censoCom(
      [
        vinculo('a', '1', { contaProdutoShopeeOuterRef: 'integracao/GONE' }),
        vinculo('b', '1', { contaProdutoShopeeOuterRef: 'integracao/M' }),
        vinculo('c', '1', { contaProdutoShopeeOuterRef: 'documents/categorias/S' }),
        vinculo('orfao', '1'),
        vinculo('d', '1', { estadoAnuncio: 'removido' }),
      ],
      {
        a: produto(),
        b: produto(),
        c: produto(),
        d: produto({ integracoesComProduto: ['integracao/T'] }),
      },
    );
    expect(r.plano).toEqual([]);
    expect(r.gate.ausente).toBe(0);
    expect(r.gate.campoInvalido).toBe(0);
    expect(gatePassa(r.gate)).toBe(true);
    expect(new Set(r.achados.map((a) => a.classe))).toEqual(
      new Set([
        CLASSE.shopeeContaInexistente,
        CLASSE.shopeeContaDeOutroTipo,
        CLASSE.shopeeContaIlegivel,
        CLASSE.shopeeProdutoAusente,
        CLASSE.entradaEmFormaDeCaminho,
      ]),
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                                  families                                   */
/* -------------------------------------------------------------------------- */

describe('shopee-vinculo-em-filho', () => {
  it('a live listing on a produto with a paiId ⇒ reported, AND still added (the trigger’s rule)', () => {
    const r = censoCom([vinculo('filho', '9')], { filho: produto({ paiId: 'raiz' }) });
    expect(linhas(r)).toEqual([
      [CLASSE.shopeeAusente, 'produtos/filho', 'S'],
      [CLASSE.shopeeVinculoEmFilho, 'produtos/filho', 'S'],
    ]);
    expect(daClasse(r, CLASSE.shopeeVinculoEmFilho)[0]!.valor).toEqual({ raiz: 'raiz' });
    expect(r.plano).toEqual([{ produtoId: 'filho', contaId: 'S' }]);
  });

  it('a child that already lists S is still reported: the sweeps never select it', () => {
    const r = censoCom([vinculo('filho', '9')], {
      filho: produto({ paiId: 'raiz', integracoesComProduto: ['S'] }),
    });
    expect(linhas(r)).toEqual([[CLASSE.shopeeVinculoEmFilho, 'produtos/filho', 'S']]);
    expect(r.plano).toEqual([]);
  });

  it.each([[null], [undefined], [''], [7], ['filho']])(
    'a paiId of %j is no parent ⇒ not reported',
    (paiId) => {
      const r = censoCom([vinculo('filho', '9')], {
        filho: produto({ paiId, integracoesComProduto: ['S'] }),
      });
      expect(linhas(r)).toEqual([]);
    },
  );
});

describe('shopee-filho-sem-conta (read 4)', () => {
  it('a child of a root with a live listing of S, its array lacking S ⇒ reported on the child', () => {
    const r = censoCom(
      [vinculo('raiz', '9')],
      { raiz: produto({ integracoesComProduto: ['S'] }) },
      {
        raiz: [
          { id: 'f1', integracoesComProduto: [] },
          { id: 'f2', integracoesComProduto: ['S'] },
        ],
      },
    );
    expect(linhas(r)).toEqual([[CLASSE.shopeeFilhoSemConta, 'produtos/f1', 'S']]);
    expect(daClasse(r, CLASSE.shopeeFilhoSemConta)[0]!.valor).toEqual({
      raiz: 'raiz',
      integracoesComProduto: [],
    });
    // Report only: never planned, never gated.
    expect(r.plano).toEqual([]);
    expect(gatePassa(r.gate)).toBe(true);
  });

  it('the roots read 4 reads: existing ROOTS holding a live listing of a Shopee conta, sorted', () => {
    const r = censoCom(
      [
        vinculo('r2', '1'),
        vinculo('r1', '1'),
        vinculo('morto', '1', { estadoAnuncio: 'removido' }),
        vinculo('outro', '1', { contaProdutoShopeeOuterRef: 'integracao/M' }),
        vinculo('filho', '1'),
        vinculo('orfao', '1'),
      ],
      {
        r1: produto(),
        r2: produto(),
        morto: produto(),
        outro: produto(),
        filho: produto({ paiId: 'r1' }),
      },
    );
    expect(r.raizesComAnuncioVivo).toEqual(['r1', 'r2', 'testemunha']);
  });

  it('a child holding its own live listing of S is judged by its own rows, not as filho-sem-conta', () => {
    const r = censoCom(
      [vinculo('raiz', '9'), vinculo('f1', '8')],
      { raiz: produto({ integracoesComProduto: ['S'] }), f1: produto({ paiId: 'raiz' }) },
      { raiz: [{ id: 'f1', integracoesComProduto: [] }] },
    );
    expect(daClasse(r, CLASSE.shopeeFilhoSemConta)).toEqual([]);
    expect(daClasse(r, CLASSE.shopeeAusente).map((a) => a.caminho)).toEqual(['produtos/f1']);
  });

  it('only the root’s LIVE contas are expected on a child', () => {
    const r = censoCom(
      [
        vinculo('raiz', '9'),
        vinculo('raiz', '8', {
          contaProdutoShopeeOuterRef: 'integracao/T',
          estadoAnuncio: 'removido',
        }),
      ],
      { raiz: produto({ integracoesComProduto: ['S'] }) },
      { raiz: [{ id: 'f1', integracoesComProduto: ['S'] }] },
    );
    expect(linhas(r)).toEqual([]);
  });

  it('⚠️ read 4 not run (filhos null) ⇒ the class is not evaluated, and nothing else changes', () => {
    const vinculos = [vinculo('raiz', '9'), vinculo('p', '1')];
    const produtos = { raiz: produto({ integracoesComProduto: ['S'] }), p: produto() };
    const comFilhos = censoCom(vinculos, produtos, {
      raiz: [{ id: 'f1', integracoesComProduto: [] }],
    });
    const semFilhos = censoCom(vinculos, produtos, null);
    expect(daClasse(comFilhos, CLASSE.shopeeFilhoSemConta)).toHaveLength(1);
    expect(daClasse(semFilhos, CLASSE.shopeeFilhoSemConta)).toEqual([]);
    // The gate, the plan and every other row are decided without read 4.
    expect(semFilhos.gate).toEqual(comFilhos.gate);
    expect(semFilhos.plano).toEqual(comFilhos.plano);
    expect(semFilhos.raizesComAnuncioVivo).toEqual(comFilhos.raizesComAnuncioVivo);
    expect(semFilhos.achados).toEqual(
      comFilhos.achados.filter((a) => a.classe !== CLASSE.shopeeFilhoSemConta),
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the paths                                   */
/* -------------------------------------------------------------------------- */

describe('the path parser', () => {
  it('produtos/X/prodshopee/Y reads as X', () => {
    expect(produtoDoCaminhoShopee('produtos/X/prodshopee/Y')).toBe('X');
  });

  it.each([
    ['produtos/X/variashopee/Y'],
    ['produtos/X/prodshopee'],
    ['outra/X/prodshopee/Y'],
    ['produtos/X/sub/Z/prodshopee/Y'],
    ['produtos//prodshopee/Y'],
  ])('%s reads as no produto', (caminho) => {
    expect(produtoDoCaminhoShopee(caminho)).toBeNull();
  });

  it('an unexpected path ⇒ shopee-caminho-inesperado, and its produto is never point-read', () => {
    const v: VinculoLido = { ...vinculo('x', '1'), caminho: 'produtos/X/sub/Z/prodshopee/Y' };
    expect(produtosDosVinculos([v])).toEqual([]);
    const r = censoCom([v], {});
    expect(linhas(r)).toEqual([
      [CLASSE.shopeeCaminhoInesperado, 'produtos/X/sub/Z/prodshopee/Y', 'S'],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the refusals                                */
/* -------------------------------------------------------------------------- */

describe('the refusals: NAO-AVALIADO, never 0 0', () => {
  it('zero Shopee contas ⇒ sem-contas-shopee', () => {
    const contas = CONTAS.filter((c) => c.tipo !== 5);
    expect(recusaSemContasShopee(contas)).toBe('sem-contas-shopee');
    const r = censar(
      entrada({ contas, vinculos: [vinculo('p', '1')], produtos: { p: produto() } }),
    );
    expect(r.gate.recusa).toBe('sem-contas-shopee');
    expect(gatePassa(r.gate)).toBe(false);
    expect(linhaDoGate(r.gate)).toBe(
      'GATE shopee: NAO-AVALIADO sem-contas-shopee contas-shopee=0 anuncios-vivos=0',
    );
  });

  it("a conta of tipo '5' (text) alone is still zero Shopee contas", () => {
    expect(recusaSemContasShopee([{ id: 'X', tipo: '5' }])).toBe('sem-contas-shopee');
  });

  it.each([
    ['no link at all', [] as VinculoLido[], {}],
    ['only removed listings', [vinculo('p', '1', { estadoAnuncio: 'removido' })], { p: produto() }],
    ['only orphans', [vinculo('orfao', '1')], {}],
    [
      'only listings of a conta that is gone',
      [vinculo('p', '1', { contaProdutoShopeeOuterRef: 'integracao/GONE' })],
      { p: produto() },
    ],
  ])('%s ⇒ sem-anuncios-vivos', (_caso, vinculos, produtos) => {
    const r = censar(entrada({ vinculos, produtos }));
    expect(r.gate.recusa).toBe('sem-anuncios-vivos');
    expect(gatePassa(r.gate)).toBe(false);
    expect(linhaDoGate(r.gate)).toMatch(/^GATE shopee: NAO-AVALIADO sem-anuncios-vivos /);
  });

  it('the refusal before the walk prints no listing count', () => {
    expect(linhaDeRecusa('sem-contas-shopee', 0, null)).toBe(
      'GATE shopee: NAO-AVALIADO sem-contas-shopee contas-shopee=0',
    );
  });

  it('an evaluated 0 0 ⇒ PASSA; a gap ⇒ BLOQUEIA', () => {
    expect(linhaDoGate(censoCom([], {}).gate)).toBe(
      'GATE shopee: ausente=0 campo-invalido=0 contas-shopee=2 anuncios-vivos=1 produtos=1 => PASSA',
    );
    expect(linhaDoGate(censoCom([vinculo('p', '1')], { p: produto() }).gate)).toBe(
      'GATE shopee: ausente=1 campo-invalido=0 contas-shopee=2 anuncios-vivos=2 produtos=2 => BLOQUEIA',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                         idempotence and determinism                         */
/* -------------------------------------------------------------------------- */

describe('idempotence and determinism', () => {
  /** A corpus with gaps of every applied kind, plus report-only noise. */
  function corpus(): EntradaDoCenso {
    return entrada({
      vinculos: [
        TESTEMUNHA.vinculo,
        vinculo('p1', '1'),
        vinculo('p1', '2', { contaProdutoShopeeOuterRef: 'integracao/T', item_id: 11 }),
        vinculo('p2', '3', { contaProdutoShopeeOuterRef: '/documents/integracao/S' }),
        vinculo('p3', '4', { estadoAnuncio: null }),
        vinculo('p4', '5', { estadoAnuncio: 'removido' }),
        vinculo('p5', '6', { contaProdutoShopeeOuterRef: 'documents/integracao/M' }),
        vinculo('filho', '7'),
        vinculo('orfao', '8'),
      ],
      produtos: {
        testemunha: TESTEMUNHA.produto,
        p1: produto({ integracoesComProduto: undefined }),
        p2: produto({ integracoesComProduto: null }),
        p3: produto({ integracoesComProduto: ['integracao/S', 'M'] }),
        p4: produto(),
        p5: produto(),
        filho: produto({ paiId: 'p4' }),
      },
      filhos: { p1: [{ id: 'p1f', integracoesComProduto: ['T'] }] },
    });
  }

  /** The produtos as an apply would leave them: the stored array ∪ the planned contas. */
  function aplicarPlano(e: EntradaDoCenso, r: ResultadoDoCenso): EntradaDoCenso {
    const produtos = new Map(e.produtos);
    for (const { produtoId, contaId } of r.plano) {
      const p = produtos.get(produtoId)!;
      const atual = Array.isArray(p.integracoesComProduto)
        ? (p.integracoesComProduto as unknown[])
        : [];
      if (!atual.includes(contaId)) {
        produtos.set(produtoId, { ...p, integracoesComProduto: [...atual, contaId] });
      }
    }
    return { ...e, produtos };
  }

  it('the transform over its own output reports zero gated rows', () => {
    const primeira = censar(corpus());
    expect(primeira.plano).toEqual([
      { produtoId: 'filho', contaId: 'S' },
      { produtoId: 'p1', contaId: 'S' },
      { produtoId: 'p1', contaId: 'T' },
      { produtoId: 'p2', contaId: 'S' },
      { produtoId: 'p3', contaId: 'S' },
    ]);
    const segunda = censar(aplicarPlano(corpus(), primeira));
    expect(segunda.plano).toEqual([]);
    expect(
      segunda.achados.filter(
        (a) => a.classe === CLASSE.shopeeAusente || a.classe === CLASSE.shopeeCampoInvalido,
      ),
    ).toEqual([]);
    expect(gatePassa(segunda.gate)).toBe(true);
    // The judged population did not shrink: the same contas, the same live listings.
    expect(segunda.gate.contasShopee).toBe(primeira.gate.contasShopee);
    expect(segunda.gate.anunciosVivos).toBe(primeira.gate.anunciosVivos);
    // Report-only findings are not the apply's to fix.
    expect(daClasse(segunda, CLASSE.shopeeContaDeOutroTipo)).toHaveLength(1);
    expect(daClasse(segunda, CLASSE.entradaEmFormaDeCaminho)).toHaveLength(1);
    expect(daClasse(segunda, CLASSE.shopeeVinculoEmFilho)).toHaveLength(1);
    expect(daClasse(segunda, CLASSE.shopeeFilhoSemConta)).toHaveLength(1);
  });

  it('shuffled input gives byte-identical output', () => {
    const base = corpus();
    const embaralhar = <T>(xs: readonly T[]): T[] => {
      const out = [...xs].reverse();
      return [...out.slice(3), ...out.slice(0, 3)];
    };
    const embaralhado: EntradaDoCenso = {
      contas: embaralhar(base.contas),
      vinculos: embaralhar(base.vinculos),
      produtos: new Map(embaralhar([...base.produtos.entries()])),
      filhos: new Map(embaralhar([...base.filhos!.entries()])),
    };
    expect(JSON.stringify(censar(embaralhado))).toBe(JSON.stringify(censar(base)));
  });

  it('findings come sorted by path, then conta, then class', () => {
    const r = censar(corpus());
    const chaves = r.achados.map((a) => [a.caminho, a.contaId ?? '', a.classe] as const);
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    expect(chaves).toEqual(
      [...chaves].sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]) || cmp(a[2], b[2])),
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                                 the summary                                 */
/* -------------------------------------------------------------------------- */

describe('the summary', () => {
  it('every Shopee conta is listed with its live listings, zero included', () => {
    const r = censoCom([vinculo('p', '9')], { p: produto() });
    expect(r.anunciosVivosPorConta).toEqual([
      ['S', 2],
      ['T', 0],
    ]);
  });

  it('counts per (channel, conta, class)', () => {
    const r = censoCom([vinculo('p', '9'), vinculo('q', '9'), vinculo('q', '8', { item_id: 3 })], {
      p: produto(),
      q: produto({ integracoesComProduto: { invalido: true } }),
    });
    expect(contagemPorConta(r.achados)).toEqual([
      { canal: 'shopee', contaId: 'S', classe: CLASSE.shopeeAusente, n: 1 },
      { canal: 'shopee', contaId: 'S', classe: CLASSE.shopeeCampoInvalido, n: 1 },
    ]);
  });
});
