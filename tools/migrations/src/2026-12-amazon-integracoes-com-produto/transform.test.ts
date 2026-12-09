import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import {
  CLASSE,
  censar,
  linhaDoGate,
  linhasDasContagens,
  type Achado,
  type EntradaDoCenso,
  type ResultadoDoCenso,
} from './transform';

/**
 * The census's decisions. Each guard is tested with its NEAR-MISS: the closest input that must
 * come out the other way. The I/O, and the agreement with the real survivor read, are
 * `migrate.test.ts`.
 */

type Dados = Record<string, unknown>;
type Link = EntradaDoCenso['vinculos'][number];
type Produto = EntradaDoCenso['produtos'][number];

/** Two Amazon contas and one of another channel. */
const CONTAS = [
  { id: 'C1', tipo: INTEGRACAO_TIPO.amazon },
  { id: 'C2', tipo: INTEGRACAO_TIPO.amazon },
  { id: 'M1', tipo: INTEGRACAO_TIPO.mercadoLivre },
];

/** A link of C1 with SKU-1, its own ASIN and no parent pointer: it counts and is reached. */
function link(produto: string, doc: string, over: Dados = {}): Link {
  return {
    caminho: `produtos/${produto}/prodAmazon/${doc}`,
    dados: {
      contaAmazonOuterRef: 'documents/integracao/C1',
      sku: 'SKU-1',
      asin: `ASIN-${produto}-${doc}`,
      ...over,
    },
  };
}

/** A root that already holds C1, with an ERP SKU no link uses. */
function prod(id: string, over: Dados = {}): Produto {
  const dados = { integracoesComProduto: ['C1'], paiId: null, sku: `ERP-${id}`, nome: `N ${id}` };
  return { id, dados: { ...dados, ...over } };
}

const filho = (id: string, paiId: string, over: Dados = {}) => prod(id, { paiId, ...over });

const VAZIO = { integracoesComProduto: [] };

const rodar = (
  produtos: readonly Produto[],
  vinculos: readonly Link[],
  contas: EntradaDoCenso['contas'] = CONTAS,
): ResultadoDoCenso => censar({ contas, produtos, vinculos });

/** The plan as `produto conta titular`. */
const plano = (r: ResultadoDoCenso) =>
  r.plano.map((a) => `${a.produtoId} ${a.contaId} ${a.titularId}`);

const daClasse = (r: ResultadoDoCenso, classe: string): Achado[] =>
  r.achados.filter((a) => a.classe === classe);

/** The produtos a class names, in row order. */
const produtosDe = (r: ResultadoDoCenso, classe: string) =>
  daClasse(r, classe).map((a) => a.valor.produto);

const texto = (r: ResultadoDoCenso) => linhasDasContagens(r).join('\n');

/* -------------------------------------------------------------------------- */
/*                                  the gap                                    */
/* -------------------------------------------------------------------------- */

describe('amazon-ausente', () => {
  it('a titular whose array lacks the conta / one that already holds it', () => {
    const r = rodar(
      [prod('P1', { integracoesComProduto: ['M1'] }), prod('P2')],
      [link('P1', 'a'), link('P2', 'a', { sku: 'SKU-2' })],
    );
    expect(r.plano).toEqual([
      { produtoId: 'P1', contaId: 'C1', titularId: 'P1', armazenado: ['M1'] },
    ]);
  });

  it('a root through a linked child, bound to that child / a child under a linked root inherits nothing', () => {
    const familia = [prod('R1', VAZIO), filho('F1', 'R1'), filho('F2', 'R1', VAZIO)];
    expect(plano(rodar(familia, [link('F1', 'a')]))).toEqual(['R1 C1 F1']);
    expect(plano(rodar(familia, [link('R1', 'a')]))).toEqual(['R1 C1 R1']);
  });

  it('a produto both titular and root of linked children: ONE add, bound to itself', () => {
    // Z1 is the root, so every child's path sorts before its own.
    const produtos = [prod('Z1', VAZIO), filho('F1', 'Z1'), filho('F2', 'Z1')];
    const links = [link('F1', 'a'), link('F2', 'a'), link('Z1', 'a')];
    expect(plano(rodar(produtos, links))).toEqual(['Z1 C1 Z1']);
    // Without its own link: the first child.
    expect(plano(rodar(produtos, links.slice(0, 2)))).toEqual(['Z1 C1 F1']);
    // Its own link read first: no child replaces it.
    const antes = [prod('A1', VAZIO), filho('F1', 'A1')];
    expect(plano(rodar(antes, [link('A1', 'a'), link('F1', 'a')]))).toEqual(['A1 C1 A1']);
  });

  it('a root with no document: no gap, no throw', () => {
    const r = rodar([filho('F1', 'SUMIU')], [link('F1', 'a')]);
    expect(plano(r)).toEqual([]);
    expect(r.vinculos).toBe(1);
  });

  it.each([[undefined], [''], ['P1'], ['a/b'], ['..'], [7], [['R1']], [{ id: 'R1' }]])(
    'an odd paiId (%j) makes the produto a root and never throws',
    (paiId) => {
      const r = rodar([prod('P1', { paiId, ...VAZIO }), prod('R1', VAZIO)], [link('P1', 'a')]);
      expect(plano(r)).toEqual(['P1 C1 P1']);
    },
  );
});

describe('amazon-campo-invalido', () => {
  it.each([[null], [undefined], [[]]])('%j accepts the add', (integracoesComProduto) => {
    const r = rodar([prod('P1', { integracoesComProduto })], [link('P1', 'a')]);
    expect(plano(r)).toEqual(['P1 C1 P1']);
    expect(r.achados).toEqual([]);
  });

  it.each([
    [{ C1: true }, '{"C1":true}'],
    ['C1', '"C1"'],
    [0, '0'],
  ])('%j is reported once with its stored value, never planned', (integracoesComProduto, json) => {
    const r = rodar(
      [prod('P1', { integracoesComProduto })],
      [link('P1', 'a'), link('P1', 'b', { contaAmazonOuterRef: 'integracao/C2', sku: 'SKU-2' })],
    );
    expect(r.plano).toEqual([]);
    expect(r.achados).toEqual([
      {
        classe: 'amazon-campo-invalido',
        caminho: 'produtos/P1',
        valor: {
          conta: null,
          sku: '',
          produto: 'P1',
          nome: 'N P1',
          skuErp: 'ERP-P1',
          donos: 0,
          apontado: '',
          detalhe: json,
        },
      },
    ]);
    expect(texto(r)).toContain('amazon-campo-invalido conta=- linhas=1 skus=0');
    expect(linhaDoGate(r)).toMatch(/ausente=0 campo-invalido=1 .*=> BLOQUEIA$/);
  });

  it('NEAR-MISS: the same field on a produto with no counting link in reach', () => {
    const r = rodar(
      [prod('P1'), prod('P2', { integracoesComProduto: { C1: true } })],
      [link('P1', 'a')],
    );
    expect(r.achados).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                         the array's entries, the contas                     */
/* -------------------------------------------------------------------------- */

describe('the stored entries', () => {
  it('an entry that is not exactly the id does not hold the conta, and is counted once', () => {
    const r = rodar(
      [
        prod('P1', { integracoesComProduto: ['integracao/C1', ' C1', 'M1'] }),
        prod('P2', { integracoesComProduto: ['C1', 'APAGADA', 'APAGADA', 7] }),
      ],
      [link('P1', 'a'), link('P2', 'a', { sku: 'SKU-2' })],
    );
    expect(plano(r)).toEqual(['P1 C1 P1']);
    // M1 exists (another channel's conta), so it is no line here.
    expect([...r.ancoraSemConta]).toEqual([
      ['"integracao/C1"', 1],
      ['" C1"', 1],
      ['"APAGADA"', 1],
      ['7', 1],
    ]);
    expect(texto(r)).toContain('amazon ancora-sem-conta entrada="integracao/C1" produtos=1');
  });

  it('sobrando: a stale conta on a root and on a child / a root anchored only by its child', () => {
    const r = rodar(
      [
        prod('R1'), // its child F1 is linked: not stale
        filho('F1', 'R1'),
        filho('F2', 'R1'), // the family's conta is not this child's: stale
        prod('P1', { integracoesComProduto: ['C1', 'C1', 'M1'] }), // nothing linked: stale once
        prod('P2', { integracoesComProduto: ['C1', 'C2'] }), // linked with C1 only: C2 is stale
      ],
      [link('F1', 'a'), link('P2', 'a', { sku: 'SKU-2' })],
    );
    expect(r.porConta.get('C1')!.sobrando).toBe(2);
    expect(r.porConta.get('C2')!.sobrando).toBe(1);
    expect(r.achados).toEqual([]);
  });
});

describe('conta-invalida', () => {
  it('another tipo, a missing conta and an unreadable ref are counted by id and motive, never planned', () => {
    const r = rodar(
      [prod('P1', VAZIO)],
      [
        link('P1', 'a', { contaAmazonOuterRef: 'integracao/M1' }),
        link('P1', 'b', { contaAmazonOuterRef: 'integracao/X9' }),
        link('P1', 'c', { contaAmazonOuterRef: 'integracao/X9' }),
        link('P1', 'd', { contaAmazonOuterRef: 'C1' }),
        // Another channel's field holds a good ref: it is not read.
        link('P1', 'e', { contaAmazonOuterRef: undefined, contaOuterRef: 'integracao/C1' }),
      ],
    );
    expect(r.plano).toEqual([]);
    expect(r.vinculos).toBe(0);
    expect(linhasDasContagens(r).filter((l) => l.includes('conta-invalida'))).toEqual([
      'amazon conta-invalida id=- motivo=ilegivel vinculos=2',
      'amazon conta-invalida id=M1 motivo=outro-tipo vinculos=1',
      'amazon conta-invalida id=X9 motivo=inexistente vinculos=2',
    ]);
  });

  it('NEAR-MISS: an inactive Amazon conta counts', () => {
    const inativa = { id: 'C1', tipo: INTEGRACAO_TIPO.amazon, ativo: false };
    const r = rodar([prod('P1', VAZIO)], [link('P1', 'a')], [inativa]);
    expect(plano(r)).toEqual(['P1 C1 P1']);
  });
});

describe('ref-fora-do-par', () => {
  it('a ref the backends do not query anchors the produto, and does nothing else', () => {
    const fora = link('P1', 'a', { contaAmazonOuterRef: '/documents/integracao/C1' });
    const r = rodar([prod('P1'), prod('P2')], [fora, link('P2', 'a')]);
    expect(r.plano).toEqual([]);
    // It counts, so P1's C1 is not stale. It is no owner, so P2 has no several-owners row.
    expect(r.porConta.get('C1')).toMatchObject({ vinculos: 2, refForaDoPar: 1, sobrando: 0 });
    expect(r.achados).toEqual([]);

    const so = rodar([prod('P1', VAZIO)], [fora]);
    expect(plano(so)).toEqual(['P1 C1 P1']);
    // It is a counting link, so the gate judges this corpus and does not refuse it.
    expect(so.vinculos).toBe(1);
    expect(so.porConta.get('C1')!.skus).toEqual([]);
  });

  it('NEAR-MISS: both stored forms are reached', () => {
    const r = rodar(
      [prod('P1')],
      [link('P1', 'a'), link('P1', 'b', { contaAmazonOuterRef: 'integracao/C1', sku: 'SKU-2' })],
    );
    expect(r.porConta.get('C1')).toMatchObject({ refForaDoPar: 0, skus: ['SKU-1', 'SKU-2'] });
  });
});

/* -------------------------------------------------------------------------- */
/*                               the owners of a SKU                           */
/* -------------------------------------------------------------------------- */

describe('amazon-sku-com-varios-donos', () => {
  it('two owners: one row each, naming the other', () => {
    const r = rodar([prod('P1'), prod('P2')], [link('P1', 'a'), link('P1', 'b'), link('P2', 'a')]);
    const comum = { conta: 'C1', sku: 'SKU-1', donos: 2, apontado: '' };
    expect(r.achados).toEqual([
      {
        classe: 'amazon-sku-com-varios-donos',
        caminho: 'produtos/P1/prodAmazon/a',
        valor: { ...comum, produto: 'P1', nome: 'N P1', skuErp: 'ERP-P1', detalhe: 'P2' },
      },
      {
        classe: 'amazon-sku-com-varios-donos',
        caminho: 'produtos/P2/prodAmazon/a',
        valor: { ...comum, produto: 'P2', nome: 'N P2', skuErp: 'ERP-P2', detalhe: 'P1' },
      },
    ]);
    expect(texto(r)).toContain('amazon-sku-com-varios-donos conta=C1 linhas=2 skus=1');
    // A report row never gates.
    expect(linhaDoGate(r)).toMatch(/ausente=0 campo-invalido=0 .*=> PASSA$/);
  });

  it.each<[string, Link[]]>([
    ['two docs under ONE produto', [link('P1', 'a'), link('P1', 'b')]],
    ['ABC and abc', [link('P1', 'a', { sku: 'ABC' }), link('P2', 'a', { sku: 'abc' })]],
    ['a trailing space', [link('P1', 'a', { sku: 'ABC' }), link('P2', 'a', { sku: 'ABC ' })]],
    [
      'one SKU in two contas',
      [link('P1', 'a'), link('P2', 'a', { contaAmazonOuterRef: 'integracao/C2' })],
    ],
    ['a second owner with no document', [link('P1', 'a'), link('SUMIU', 'a')]],
  ])('NEAR-MISS: %s', (_caso, links) => {
    expect(rodar([prod('P1'), prod('P2')], links).achados).toEqual([]);
  });

  it('a family copy is not counted twice / a fourth, unrelated owner is a real conflict', () => {
    const pai = { produtoAmazonPaiOuterRef: 'documents/produtos/R1/prodAmazon/a' };
    const produtos = [prod('R1'), filho('F1', 'R1'), filho('F2', 'R1'), prod('P9')];
    const familia = [link('R1', 'a'), link('F1', 'a', pai), link('F2', 'a', pai)];

    expect(
      rodar(produtos, familia).achados.map((a) => [a.classe, a.valor.produto, a.valor.donos]),
    ).toEqual([
      ['amazon-vinculo-igual-ao-pai-sku', 'F1', 3],
      ['amazon-vinculo-igual-ao-pai-sku', 'F2', 3],
    ]);

    // In path order, whatever the class. The members' pointers show on the root's row.
    const comOutro = rodar(produtos, [...familia, link('P9', 'a')]);
    expect(
      comOutro.achados.map(({ classe, valor: v }) => [classe, v.produto, v.apontado, v.detalhe]),
    ).toEqual([
      ['amazon-vinculo-igual-ao-pai-sku', 'F1', '', 'produtos/R1/prodAmazon/a'],
      ['amazon-vinculo-igual-ao-pai-sku', 'F2', '', 'produtos/R1/prodAmazon/a'],
      ['amazon-sku-com-varios-donos', 'P9', '', 'R1'],
      ['amazon-sku-com-varios-donos', 'R1', 'F1, F2', 'P9'],
    ]);
  });

  it('a family copy leaves the class for that owner, conta and SKU / its other links stay', () => {
    const C2 = { contaAmazonOuterRef: 'integracao/C2' };
    const r = rodar(
      [prod('R1'), filho('F1', 'R1'), prod('P9')],
      [
        link('R1', 'a'),
        link('F1', '0'), // the same SKU with no pointer: the OWNER is out, not one doc
        link('F1', 'a', { produtoAmazonPaiOuterRef: 'produtos/R1/prodAmazon/a' }),
        link('F1', 'b', { sku: 'SKU-2' }),
        link('F1', 'c', { sku: 'sku-2' }),
        link('F1', 'd', C2),
        link('P9', 'b', { sku: 'SKU-2' }),
        link('P9', 'c', { sku: 'sku-2' }),
        link('P9', 'd', C2),
      ],
    );
    const doc = (caminho: string) => caminho.replace(/^produtos\/|prodAmazon\//g, '');
    expect(daClasse(r, CLASSE.variosDonos).map((a) => doc(a.caminho))).toEqual([
      'F1/b',
      'F1/c',
      'F1/d',
      'P9/b',
      'P9/c',
      'P9/d',
    ]);
    expect(texto(r)).toContain('amazon-sku-com-varios-donos conta=C1 linhas=4 skus=2');
    expect(texto(r)).toContain('amazon-sku-com-varios-donos conta=C2 linhas=2 skus=1');
  });

  it('NEAR-MISS: an owner with only its parent’s ASIN still conflicts over the SKU', () => {
    const r = rodar(
      [prod('R1'), filho('F1', 'R1'), prod('P9')],
      [
        link('R1', 'a', { sku: 'SKU-PAI', asin: 'ASIN-1' }),
        link('F1', 'a', { asin: 'ASIN-1', produtoAmazonPaiOuterRef: 'produtos/R1/prodAmazon/a' }),
        link('P9', 'a'),
      ],
    );
    expect(produtosDe(r, CLASSE.igualAoPaiAsin)).toEqual(['F1']);
    expect(produtosDe(r, CLASSE.variosDonos)).toEqual(['F1', 'P9']);
  });
});

/* -------------------------------------------------------------------------- */
/*                               the parent pointer                            */
/* -------------------------------------------------------------------------- */

describe('the parent pointer', () => {
  const PAI = 'produtos/R1/prodAmazon/a';
  /** R1's link, and F1's pointing at it. */
  const par = (pai: Dados, doFilho: Dados) =>
    rodar(
      [prod('R1'), filho('F1', 'R1')],
      [link('R1', 'a', pai), link('F1', 'a', { produtoAmazonPaiOuterRef: PAI, ...doFilho })],
    );

  it('equal by SKU, by ASIN only, and a self-pointer', () => {
    expect(par({}, {}).achados).toMatchObject([
      {
        classe: 'amazon-vinculo-igual-ao-pai-sku',
        caminho: 'produtos/F1/prodAmazon/a',
        valor: { produto: 'F1', donos: 2, detalhe: PAI },
      },
    ]);
    expect(par({ sku: 'SKU-PAI', asin: 'ASIN-1' }, { asin: 'ASIN-1' }).achados).toMatchObject([
      { classe: 'amazon-vinculo-igual-ao-pai-asin', valor: { donos: 1, detalhe: PAI } },
    ]);
    const proprio = rodar([prod('R1')], [link('R1', 'a', { produtoAmazonPaiOuterRef: PAI })]);
    expect(proprio.achados).toMatchObject([
      { classe: 'amazon-vinculo-igual-ao-pai-sku', valor: { donos: 1, apontado: '' } },
    ]);
  });

  it.each<[string, Dados, Dados]>([
    ['both ASINs null', { asin: null }, { asin: null }],
    ['both ASINs empty', { asin: '' }, { asin: '' }],
    ['another SKU and ASIN', { asin: 'ASIN-1' }, { asin: 'ASIN-2' }],
    ['ASINs that differ in case', { asin: 'ASIN-1' }, { asin: 'asin-1' }],
    ['SKUs that differ in case', { sku: 'sku-1' }, {}],
    ['SKUs that differ in a space', { sku: 'SKU-1 ' }, {}],
  ])('NEAR-MISS: %s', (_caso, pai, doFilho) => {
    expect(par({ sku: 'SKU-PAI', ...pai }, doFilho).achados).toEqual([]);
  });

  it('unreadable, and readable but naming no walked doc', () => {
    const r = rodar(
      [prod('P1')],
      [
        link('P1', 'a', { produtoAmazonPaiOuterRef: `/${PAI}` }),
        link('P1', 'b', { produtoAmazonPaiOuterRef: { id: 'R1' } }),
        link('P1', 'c', { produtoAmazonPaiOuterRef: `documents/${PAI}` }),
      ],
    );
    expect(r.achados.map((a) => [a.classe, a.valor.detalhe])).toEqual([
      ['amazon-ponteiro-ilegivel', `/${PAI}`],
      ['amazon-ponteiro-ilegivel', '{"id":"R1"}'],
      ['amazon-ponteiro-sumido', `documents/${PAI}`],
    ]);
  });

  it.each<[string, unknown, Dados]>([
    ['no pointer', undefined, {}],
    ['a null pointer', null, {}],
    ['the form without documents/', PAI, {}],
    ['a target with no SKU: it exists', PAI, { sku: null }],
    ['a target of a conta that does not exist', PAI, { contaAmazonOuterRef: 'integracao/X9' }],
  ])('NEAR-MISS: %s', (_caso, produtoAmazonPaiOuterRef, pai) => {
    // The target sits under another produto, with another SKU and ASIN.
    const r = rodar(
      [prod('R1'), prod('P1')],
      [link('R1', 'a', { sku: 'SKU-R', ...pai }), link('P1', 'a', { produtoAmazonPaiOuterRef })],
    );
    expect(r.achados).toEqual([]);
  });

  it('apontado names the pointing produtos of other families / never the doc’s own produto', () => {
    const aponta = { produtoAmazonPaiOuterRef: PAI };
    const r = rodar(
      ['R1', 'P2', 'P3', 'P4', 'P5'].map((id) => prod(id)),
      [
        link('R1', 'a', aponta), // a self-pointer, so R1's doc has a row
        link('P3', 'a', { sku: 'SKU-3', ...aponta }),
        link('P2', 'a', { sku: 'SKU-2', ...aponta }),
        // Links that do not count: an unlink breaks nothing for them.
        link('P4', 'a', { sku: null, ...aponta }),
        link('P5', 'a', { contaAmazonOuterRef: 'integracao/X9', ...aponta }),
      ],
    );
    expect(r.achados.map((a) => [a.caminho, a.classe, a.valor.apontado])).toEqual([
      [PAI, 'amazon-vinculo-igual-ao-pai-sku', 'P2, P3'],
    ]);
  });

  it('apontado covers every doc the owner holds for the conta + SKU / not its other links', () => {
    const aponta = (produto: string, doc: string) =>
      link(produto, 'a', {
        sku: `SKU-${produto}`,
        produtoAmazonPaiOuterRef: `produtos/P1/prodAmazon/${doc}`,
      });
    const r = rodar(
      ['P1', 'P2', 'P7', 'P8', 'P9', 'Q1'].map((id) => prod(id)),
      [
        link('P1', 'a'), // Q1 points at this one
        link('P1', 'b'), // the row names doc `a`; P9 points at this one
        link('P1', 'c', { sku: 'SKU-C' }),
        link('P1', 'd', { contaAmazonOuterRef: 'integracao/C2' }),
        link('P2', 'a'),
        aponta('Q1', 'a'),
        aponta('P9', 'b'),
        aponta('P8', 'c'),
        aponta('P7', 'd'),
      ],
    );
    expect(r.achados.map((a) => [a.classe, a.caminho, a.valor.apontado])).toEqual([
      ['amazon-sku-com-varios-donos', 'produtos/P1/prodAmazon/a', 'P9, Q1'],
      ['amazon-sku-com-varios-donos', 'produtos/P2/prodAmazon/a', ''],
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/*                             the ERP's own SKUs                              */
/* -------------------------------------------------------------------------- */

describe('amazon-variacao-com-sku-do-pai', () => {
  it('in a family of two, the variation whose own SKU is the root’s linked one', () => {
    const r = rodar(
      [prod('R1'), filho('F1', 'R1', { sku: 'SKU-1' }), filho('F2', 'R1')],
      [link('R1', 'a'), link('R1', 'b')],
    );
    expect(r.achados).toMatchObject([
      {
        classe: 'amazon-variacao-com-sku-do-pai',
        caminho: 'produtos/R1/prodAmazon/a',
        valor: { produto: 'F1', nome: 'N F1', skuErp: 'SKU-1', donos: 1, detalhe: 'R1' },
      },
    ]);
  });

  it('two variations with it: one row each', () => {
    const igual = { sku: 'SKU-1' };
    const r = rodar(
      [prod('R1'), filho('F2', 'R1', igual), filho('F1', 'R1', igual)],
      [link('R1', 'a')],
    );
    expect(produtosDe(r, CLASSE.variacaoComSkuDoPai)).toEqual(['F1', 'F2']);
  });

  it('the variation is a second owner too: the row and the root’s count stay', () => {
    const r = rodar(
      [prod('R1'), filho('F1', 'R1', { sku: 'SKU-1' }), filho('F2', 'R1')],
      [link('R1', 'a'), link('F1', 'a', { produtoAmazonPaiOuterRef: 'produtos/R1/prodAmazon/a' })],
    );
    expect(r.achados.map((a) => [a.classe, a.valor.produto, a.valor.donos])).toEqual([
      ['amazon-vinculo-igual-ao-pai-sku', 'F1', 2],
      ['amazon-variacao-com-sku-do-pai', 'F1', 2],
    ]);
    expect(texto(r)).toContain('raizes-com-variacoes=1 ');
  });

  it.each<[string, Produto[], Link[]]>([
    ['the only child', [prod('R1'), filho('F1', 'R1', { sku: 'SKU-1' })], [link('R1', 'a')]],
    [
      'a child whose SKU is only its own link’s',
      [prod('R1'), filho('F1', 'R1', { sku: 'SKU-1' }), filho('F2', 'R1')],
      [link('R1', 'a', { sku: 'SKU-PAI' }), link('F1', 'a')],
    ],
    [
      'SKUs that differ in case or in a space',
      [prod('R1'), filho('F1', 'R1', { sku: 'sku-1' }), filho('F2', 'R1', { sku: 'SKU-1 ' })],
      [link('R1', 'a')],
    ],
  ])('NEAR-MISS: %s', (_caso, produtos, links) => {
    expect(rodar(produtos, links).achados).toEqual([]);
  });
});

describe('amazon-sku-repetido-no-erp', () => {
  it('the link’s SKU is also the SKU of a produto of another family', () => {
    const igual = { sku: 'SKU-1' };
    const r = rodar(
      [prod('R1'), filho('F1', 'R1', igual), filho('F8', 'R8', igual), prod('P9', igual)],
      [link('F1', 'a')],
    );
    expect(r.achados).toMatchObject([
      { classe: 'amazon-sku-repetido-no-erp', valor: { produto: 'F1', detalhe: 'F8, P9' } },
    ]);
  });

  it('NEAR-MISS: SKUs that differ in case or in a space', () => {
    const r = rodar(
      [prod('P1'), prod('P8', { sku: 'sku-1' }), prod('P9', { sku: 'SKU-1 ' })],
      [link('P1', 'a')],
    );
    expect(r.achados).toEqual([]);
  });

  it('NEAR-MISS: the same SKU inside one family', () => {
    const r = rodar(
      [prod('R1', { sku: 'SKU-1' }), filho('F1', 'R1', { sku: 'SKU-1' })],
      [link('F1', 'a')],
    );
    expect(r.achados).toEqual([]);
  });

  it('NEAR-MISS: two owners (another class), and an owner that is a root with two children', () => {
    const outro = prod('P9', { sku: 'SKU-1' });
    const doisDonos = rodar([prod('P1'), prod('P2'), outro], [link('P1', 'a'), link('P2', 'a')]);
    expect(doisDonos.achados.map((a) => a.classe)).toEqual([
      CLASSE.variosDonos,
      CLASSE.variosDonos,
    ]);

    const familia = [prod('R1'), filho('F1', 'R1'), outro];
    expect(rodar([...familia, filho('F2', 'R1')], [link('R1', 'a')]).achados).toEqual([]);
    // With one child the root sells, so the row is back.
    expect(produtosDe(rodar(familia, [link('R1', 'a')]), CLASSE.skuRepetidoNoErp)).toEqual(['R1']);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the counts                                 */
/* -------------------------------------------------------------------------- */

describe('amazon-sem-produto', () => {
  it('no document and no live owner: a row and the count', () => {
    const r = rodar([prod('P1')], [link('P1', 'a', { sku: 'SKU-9' }), link('SUMIU', 'a')]);
    expect(r.semProduto).toBe(1);
    expect(r.achados).toMatchObject([
      {
        classe: 'amazon-sem-produto',
        caminho: 'produtos/SUMIU/prodAmazon/a',
        valor: { produto: 'SUMIU', nome: '', skuErp: '', donos: 0 },
      },
    ]);
  });

  it.each<[string, Link]>([
    ['a live produto holds the SKU', link('SUMIU', 'a')],
    ['a bad conta', link('SUMIU', 'a', { sku: 'S', contaAmazonOuterRef: 'integracao/X9' })],
    [
      'a ref outside the pair',
      link('SUMIU', 'a', { sku: 'S', contaAmazonOuterRef: '/integracao/C1' }),
    ],
    ['a root-level path', { ...link('P1', 'a', { sku: 'S' }), caminho: 'prodAmazon/a' }],
  ])('NEAR-MISS, the count only: %s', (_caso, orfao) => {
    const r = rodar([prod('P1')], [link('P1', 'a'), orfao]);
    expect(r).toMatchObject({ semProduto: 1, vinculos: 1, achados: [] });
    expect([...r.contaInvalida]).toEqual([]);
  });
});

describe('the per-conta counts', () => {
  it('sem-situacao needs the EMPTY array, not null / sem-asin takes absent, null and empty', () => {
    const r = rodar(
      [prod('P1')],
      [
        link('P1', 'a', { sku: 'S-A', asin: null, listingStatus: [] }), // the one sem-situacao
        link('P1', 'b', { sku: 'S-B', asin: null, listingStatus: null }),
        link('P1', 'c', { sku: 'S-C', asin: '', listingStatus: [] }),
        link('P1', 'd', { sku: 'S-D', asin: undefined, listingStatus: [], issues: [] }),
        link('P1', 'e', { sku: 'S-E', asin: null, listingStatus: [], submitStatus: 'VALID' }),
        link('P1', 'f', { sku: 'S-F', asin: null, listingStatus: ['BUYABLE'] }),
        link('P1', 'g', { sku: 'S-G', listingStatus: [] }), // it has an ASIN
      ],
    );
    expect(r.porConta.get('C1')).toMatchObject({ semSituacao: 1, semAsin: 6 });
    expect(r.achados).toEqual([]);
  });

  it('sem-sku is a count and nothing else', () => {
    const semSku = ['', null, undefined, 123].map((sku, i) => link('P1', `s${i}`, { sku }));
    const r = rodar([prod('P1', VAZIO), prod('P2')], [link('P2', 'a'), ...semSku]);
    expect(r).toMatchObject({ semSku: 4, vinculos: 1, plano: [], achados: [] });
  });

  it('a root with two children is counted once with two links / a root with one child is not', () => {
    const r = rodar(
      [prod('R1'), filho('F1', 'R1'), filho('F2', 'R1'), prod('R2'), filho('F3', 'R2')],
      [link('R1', 'a'), link('R1', 'b', { sku: 'SKU-2' }), link('R2', 'a', { sku: 'SKU-3' })],
    );
    expect(texto(r)).toContain('raizes-com-variacoes=1 ');
    expect(r.achados).toEqual([]);
  });

  it('NEAR-MISS: a child that two produtos name as their parent is no root', () => {
    const r = rodar(
      [prod('R1'), filho('F1', 'R1'), filho('N1', 'F1'), filho('N2', 'F1')],
      [link('F1', 'a')],
    );
    expect(r.porConta.get('C1')!.raizesComVariacoes.size).toBe(0);
  });

  it('the linked SKUs: one entry per SKU and not per owner, exact, in code unit order', () => {
    const r = rodar(
      [prod('P1'), prod('P2')],
      [
        link('P1', 'a', { sku: 'b' }),
        link('P1', 'b', { sku: 'a' }),
        link('P1', 'c', { sku: 'B' }),
        link('P2', 'a', { sku: 'B' }),
      ],
    );
    expect(r.porConta.get('C1')!.skus).toEqual(['B', 'a', 'b']);
  });
});

/* -------------------------------------------------------------------------- */
/*                            the lines and the order                          */
/* -------------------------------------------------------------------------- */

describe('the output', () => {
  it('a shuffled input gives the same rows, plan and lines', () => {
    const velho = { integracoesComProduto: ['X9', 'X8'] };
    const produtos = [
      prod('R1', velho),
      filho('F1', 'R1', { sku: 'SKU-1' }),
      filho('F2', 'R1', velho),
      prod('P9', { sku: 'SKU-2', integracoesComProduto: 'C1' }),
      prod('P8', { sku: 'SKU-2' }),
    ];
    const pai = { produtoAmazonPaiOuterRef: 'produtos/F2/prodAmazon/a' };
    const links = [
      link('F1', 'a', pai),
      link('F2', 'a', { contaAmazonOuterRef: 'integracao/C2' }),
      link('F2', 'b'),
      link('F1', 'b', { sku: 'SKU-2', produtoAmazonPaiOuterRef: 'x' }),
      link('P9', 'a', { sku: 'SKU-9', ...pai }),
      link('P8', 'a', { sku: 'SKU-9' }),
      link('P8', 'b', { contaAmazonOuterRef: 'integracao/X9' }),
      link('P8', 'c', { contaAmazonOuterRef: 'integracao/X9' }),
      link('SUMIU', 'a', { sku: 'SKU-7' }),
    ];
    const foto = (r: ResultadoDoCenso) => ({
      plano: r.plano,
      achados: r.achados,
      linhas: [...linhasDasContagens(r), linhaDoGate(r)],
    });
    const base = foto(rodar(produtos, links));
    // Two children are linked with C1: the root's titular is the first one, in every order.
    expect(base.plano.map((a) => `${a.produtoId} ${a.contaId} ${a.titularId}`)).toEqual([
      'F2 C1 F2',
      'F2 C2 F2',
      'R1 C1 F1',
      'R1 C2 F2',
    ]);
    // Every block sorted. The gate counts adds and links, not produtos and conta ids.
    expect(base.linhas).toEqual([
      'amazon-ausente conta=C1 linhas=2 skus=0',
      'amazon-ausente conta=C2 linhas=2 skus=0',
      'amazon-campo-invalido conta=- linhas=1 skus=0',
      'amazon-ponteiro-ilegivel conta=C1 linhas=1 skus=1',
      'amazon-sem-produto conta=C1 linhas=1 skus=1',
      'amazon-sku-com-varios-donos conta=C1 linhas=2 skus=1',
      'amazon-sku-repetido-no-erp conta=C1 linhas=1 skus=1',
      'amazon-vinculo-igual-ao-pai-sku conta=C1 linhas=1 skus=1',
      'amazon conta=C1 skus-vinculados=3 vinculos=5 raizes-com-variacoes=0 sem-asin=0 sem-situacao=0 ref-fora-do-par=0 sobrando=0',
      'amazon conta=C2 skus-vinculados=1 vinculos=1 raizes-com-variacoes=0 sem-asin=0 sem-situacao=0 ref-fora-do-par=0 sobrando=0',
      'amazon conta-invalida id=X9 motivo=inexistente vinculos=2',
      'amazon ancora-sem-conta entrada="X8" produtos=2',
      'amazon ancora-sem-conta entrada="X9" produtos=2',
      'amazon sem-sku=0',
      'GATE amazon: ausente=4 campo-invalido=1 contas-amazon=2 vinculos=6 sem-produto=1 conta-invalida=2 => BLOQUEIA',
    ]);
    for (let i = 1; i < links.length; i += 1) {
      const girar = <T>(xs: readonly T[]) => [...xs.slice(i), ...xs.slice(0, i)].reverse();
      expect(foto(rodar(girar(produtos), girar(links), girar(CONTAS)))).toEqual(base);
    }
  });

  it('every line, exactly: a blocked gate, then the same corpus healed', () => {
    const links = [
      link('P1', 'a'),
      link('P1', 'b', { sku: 'SKU-2', asin: null }),
      link('P2', 'a', { contaAmazonOuterRef: 'integracao/X9' }),
      link('SUMIU', 'a'),
    ];
    const doente = rodar([prod('P1', VAZIO), prod('P2')], links);
    expect([...linhasDasContagens(doente), linhaDoGate(doente)]).toEqual([
      'amazon-ausente conta=C1 linhas=1 skus=0',
      'amazon conta=C1 skus-vinculados=2 vinculos=2 raizes-com-variacoes=0 sem-asin=1 sem-situacao=0 ref-fora-do-par=0 sobrando=1',
      'amazon conta=C2 skus-vinculados=0 vinculos=0 raizes-com-variacoes=0 sem-asin=0 sem-situacao=0 ref-fora-do-par=0 sobrando=0',
      'amazon conta-invalida id=X9 motivo=inexistente vinculos=1',
      'amazon sem-sku=0',
      'GATE amazon: ausente=1 campo-invalido=0 contas-amazon=2 vinculos=2 sem-produto=1 conta-invalida=1 => BLOQUEIA',
    ]);
    expect(linhaDoGate(rodar([prod('P1'), prod('P2')], links))).toBe(
      'GATE amazon: ausente=0 campo-invalido=0 contas-amazon=2 vinculos=2 sem-produto=1 conta-invalida=1 => PASSA',
    );
  });

  it('a refusal prints no figure and never passes', () => {
    const semContas = rodar([prod('P1')], [link('P1', 'a')], [CONTAS[2]!]);
    expect(linhaDoGate(semContas)).toBe('GATE amazon: NAO-AVALIADO sem-contas-amazon');
    const semVinculos = rodar([prod('P1')], [link('SUMIU', 'a')]);
    expect(linhaDoGate(semVinculos)).toBe('GATE amazon: NAO-AVALIADO sem-vinculos');
  });
});
