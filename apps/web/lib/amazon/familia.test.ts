import { describe, expect, it } from 'vitest';
import {
  AMAZON_SUBMIT_STATUS,
  CLASSE_DOC_AMAZON,
  FONTE_VALOR_FICHA_AMAZON,
  FORMA_RAIZ_ERP,
  MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON,
  MOTIVO_DOC_AMAZON_ILEGIVEL,
  PAPEL_FICHA_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_AMAZON,
  VIA_ENVIO_ESTOQUE_AMAZON,
} from '@delfrance/schemas';

import {
  candidatosForaDaListaAmazon,
  destinoDoProdutoAmazon,
  enderecoFamiliaAmazon,
  lerImportadosDoDocAmazon,
  linhasDaFamiliaAmazon,
  membroProvadoAmazon,
  membroUnicoDaRaizAmazon,
  type FonteEnvioAmazon,
  type LinhaFamiliaAmazon,
  type ProdutoLidoFamiliaAmazon,
} from './familia';
import type { DocVinculoAmazon } from './vinculo';

/**
 * The member a family-of-one root names (PR 11-c1): the produto's Amazon tab reads that
 * member's links beside the root's, so a pointer that cannot name another document must name
 * nobody.
 */

/** Stored produto docs, as a read hands them over (any field may hold any value). */
type Bruto = Readonly<Record<string, unknown>>;

const RAIZ_SIMPLES: Bruto = { nome: 'Raiz', paiId: null, filhoUnicoId: 'f1' };
const RAIZ_KIT: Bruto = { nome: 'Kit', paiId: null, filhoUnicoId: 'f1', ehKit: true };

describe('membroUnicoDaRaizAmazon', () => {
  it('a plain family of one ⇒ the member', () => {
    expect(membroUnicoDaRaizAmazon('raiz', RAIZ_SIMPLES)).toBe('f1');
    // No `paiId` key at all reads as a root too.
    expect(membroUnicoDaRaizAmazon('raiz', { filhoUnicoId: 'f1' })).toBe('f1');
  });

  it('a kit family of one ⇒ the member (`ehKit` is not read)', () => {
    expect(membroUnicoDaRaizAmazon('raiz', RAIZ_KIT)).toBe('f1');
  });

  it('NEAR-MISS: a numeric filhoUnicoId ⇒ null, never a document id', () => {
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 7 })).toBeNull();
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_KIT, filhoUnicoId: 7 })).toBeNull();
  });

  it('NEAR-MISS: a pointer to the produto itself ⇒ null', () => {
    expect(membroUnicoDaRaizAmazon('f1', RAIZ_SIMPLES)).toBeNull();
    expect(membroUnicoDaRaizAmazon('f1', RAIZ_KIT)).toBeNull();
  });

  it('NEAR-MISS: a child (paiId set) that kept a stale pointer ⇒ null', () => {
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: 'raiz' })).toBeNull();
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_KIT, paiId: 'raiz' })).toBeNull();
    // A `paiId` of another type, or `''`, is still set: still a child. A helper that read either
    // as absent would name the member here.
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: 5 })).toBeNull();
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: '' })).toBeNull();
  });

  it.each([['a/b'], ['a/b/c'], [''], ['.'], ['..']])(
    'NEAR-MISS: a pointer %j that is not a document id ⇒ null',
    (filhoUnicoId) => {
      expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId })).toBeNull();
    },
  );

  it.each([
    ['null', null],
    ['absent', undefined],
    ['an array', ['f1']],
    ['an object', { id: 'f1' }],
  ])('NEAR-MISS: a pointer that is %s ⇒ null', (_caso, filhoUnicoId) => {
    expect(membroUnicoDaRaizAmazon('raiz', { paiId: null, filhoUnicoId })).toBeNull();
  });

  it('the pointer is taken exactly as stored: no trim, no case fold', () => {
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 'f1 ' })).toBe('f1 ');
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 'F1' })).toBe('F1');
    // A pointer that differs from the produto's id only by case is another id.
    expect(membroUnicoDaRaizAmazon('f1', { ...RAIZ_SIMPLES, filhoUnicoId: 'F1' })).toBe('F1');
  });

  it('contract, not a rule: no stored value in either field makes it throw', () => {
    const valores: unknown[] = [null, undefined, 0, 7, '', 'f1', 'a/b', [], {}, true];
    for (const paiId of valores) {
      for (const filhoUnicoId of valores) {
        expect(() => membroUnicoDaRaizAmazon('raiz', { paiId, filhoUnicoId })).not.toThrow();
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                    The family page (PR 11-c2): fixtures                     */
/* -------------------------------------------------------------------------- */

/** Every fixture is invented: contas conta-1 and conta-2, SKUs SKU-n, issue code TESTE-1. */
const CONTA = 'conta-1';
const REF_CONTA_1 = 'documents/integracao/conta-1';
const REF_CONTA_2 = 'integracao/conta-2';

const produto = (id: string, raw: Bruto = {}): ProdutoLidoFamiliaAmazon => ({
  id,
  raw: { nome: `Produto ${id}`, sku: `ERP-${id}`, ...raw },
});
const RAIZ = produto('raiz', { paiId: null });
const filho = (id: string, raw: Bruto = {}) => produto(id, { paiId: 'raiz', ...raw });

const link = (produtoId: string, linkId: string, campos: Bruto = {}): DocVinculoAmazon => ({
  produtoId,
  linkId,
  dados: { contaAmazonOuterRef: REF_CONTA_1, name: 'Anúncio teste', sku: 'SKU-1', ...campos },
});

const problema = (n: number) => ({
  code: `TESTE-${String(n)}`,
  message: `Mensagem de teste ${String(n)}`,
  severity: 'ERROR',
});
const problemas = (quantos: number) => Array.from({ length: quantos }, (_, i) => problema(i + 1));

const EM_MS = 1_800_000_000_000;
const ACEITO = RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito;
const RECUSADO = RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado;

/** A stored stock outcome of a patch. */
const estoque = (campos: Bruto = {}): Bruto => ({
  via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
  emMs: EM_MS,
  quantidade: 3,
  resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito,
  submissionId: 'sub-1',
  problemas: [],
  ...campos,
});

/** A stored stock outcome refused with `n` problems. */
const estoqueRecusado = (n: number, campos: Bruto = {}): Bruto =>
  estoque({ resultado: RECUSADO, problemas: problemas(n), ...campos });

/** A stored price outcome of a patch. */
const preco = (campos: Bruto = {}): Bruto => ({
  via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
  emMs: EM_MS,
  oferta: { base: 10, minimo: 9, maximo: 11 },
  resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito,
  submissionId: 'sub-2',
  problemas: [],
  ...campos,
});

const FICHA_SKU = {
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
  valores: { item_name: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado } },
};

const linhas = (
  docs: readonly DocVinculoAmazon[],
  membros: readonly ProdutoLidoFamiliaAmazon[] = [],
  raiz: ProdutoLidoFamiliaAmazon = RAIZ,
) => linhasDaFamiliaAmazon({ raiz, membros, docs, contaId: CONTA });

/** The one row of a family with no children. */
const unica = (docs: readonly DocVinculoAmazon[]): LinhaFamiliaAmazon => {
  const { linhas: todas } = linhas(docs);
  expect(todas).toHaveLength(1);
  return todas[0]!;
};

/** The stock and price outcomes of the one SKU of a family with no children. */
const fontes = (docs: readonly DocVinculoAmazon[]) => {
  const { skus } = unica(docs);
  expect(skus).toHaveLength(1);
  return skus[0]!;
};

const lida = (fonte: FonteEnvioAmazon) => {
  if (fonte.estado !== 'lida') throw new Error(`esperava uma fonte lida, veio ${fonte.estado}`);
  return fonte;
};

/* -------------------------------------------------------------------------- */
/*                              the address check                             */
/* -------------------------------------------------------------------------- */

describe('enderecoFamiliaAmazon', () => {
  it('a document id and a conta id ⇒ usable, with both ids', () => {
    expect(enderecoFamiliaAmazon('raiz', 'conta-1')).toEqual({
      ok: true,
      id: 'raiz',
      contaId: 'conta-1',
    });
    expect(enderecoFamiliaAmazon('raiz', 'A'.repeat(128)).ok).toBe(true);
  });

  it.each([['conta/1'], ['A'.repeat(129)], [''], ['conta 1'], ['conta.1']])(
    'NEAR-MISS: the conta id %j ⇒ not usable',
    (contaId) => {
      expect(enderecoFamiliaAmazon('raiz', contaId)).toEqual({ ok: false });
    },
  );

  it.each([[''], ['a/b'], ['.'], ['..']])('NEAR-MISS: the produto id %j ⇒ not usable', (id) => {
    expect(enderecoFamiliaAmazon(id, 'conta-1')).toEqual({ ok: false });
  });

  it('contract, not a rule: a value that is not a string never throws and is never usable', () => {
    for (const valor of [undefined, null, 7, ['raiz'], { id: 'raiz' }]) {
      expect(enderecoFamiliaAmazon(valor, 'conta-1')).toEqual({ ok: false });
      expect(enderecoFamiliaAmazon('raiz', valor)).toEqual({ ok: false });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                            where the page goes                             */
/* -------------------------------------------------------------------------- */

describe('destinoDoProdutoAmazon', () => {
  const PAI_RAIZ = { existe: true, doServidor: true, paiId: null };

  it('a child of a readable root ⇒ the root', () => {
    expect(destinoDoProdutoAmazon({ id: 'f1', paiId: 'raiz' }, PAI_RAIZ)).toEqual({
      tipo: 'raiz',
      raizId: 'raiz',
    });
    // A parent read from the cache that exists still names the root.
    expect(
      destinoDoProdutoAmazon({ id: 'f1', paiId: 'raiz' }, { ...PAI_RAIZ, doServidor: false }),
    ).toEqual({ tipo: 'raiz', raizId: 'raiz' });
  });

  it('NEAR-MISS: a parent with a parent of its own ⇒ the family is unreadable, no move', () => {
    expect(
      destinoDoProdutoAmazon({ id: 'f1', paiId: 'raiz' }, { ...PAI_RAIZ, paiId: 'avo' }),
    ).toEqual({ tipo: 'ilegivel' });
    // Two produtos naming each other stop after one hop.
    expect(destinoDoProdutoAmazon({ id: 'a', paiId: 'b' }, { ...PAI_RAIZ, paiId: 'a' })).toEqual({
      tipo: 'ilegivel',
    });
  });

  it.each([
    ['null', null],
    ['absent', undefined],
    ["''", ''],
    ['its own id', 'f1'],
    ['a path', 'a/b'],
    ['a number', 7],
  ])('NEAR-MISS: a paiId that is %s reads as a root ⇒ stay, no parent needed', (_c, paiId) => {
    expect(destinoDoProdutoAmazon({ id: 'f1', paiId }, null)).toEqual({ tipo: 'ficar' });
  });

  it('NEAR-MISS: a parent the cache says is missing ⇒ not checked; the server says so ⇒ absent', () => {
    expect(
      destinoDoProdutoAmazon(
        { id: 'f1', paiId: 'raiz' },
        { existe: false, doServidor: false, paiId: null },
      ),
    ).toEqual({ tipo: 'nao-conferido' });
    expect(
      destinoDoProdutoAmazon(
        { id: 'f1', paiId: 'raiz' },
        { existe: false, doServidor: true, paiId: null },
      ),
    ).toEqual({ tipo: 'pai-ausente' });
  });

  it('NEAR-MISS: a child whose parent was not read is never listed as a root', () => {
    expect(destinoDoProdutoAmazon({ id: 'f1', paiId: 'raiz' }, null)).toEqual({
      tipo: 'nao-conferido',
    });
  });

  it('a parent that points at itself reads as a root ⇒ the page moves to it', () => {
    expect(
      destinoDoProdutoAmazon({ id: 'f1', paiId: 'raiz' }, { ...PAI_RAIZ, paiId: 'raiz' }),
    ).toEqual({ tipo: 'raiz', raizId: 'raiz' });
  });
});

/* -------------------------------------------------------------------------- */
/*                     members outside the children read                      */
/* -------------------------------------------------------------------------- */

describe('candidatosForaDaListaAmazon', () => {
  const RAIZ_COM_PONTEIRO = produto('raiz', { paiId: null, filhoUnicoId: 'fora' });

  it('a sole-member pointer the children read did not return ⇒ one candidate', () => {
    expect(candidatosForaDaListaAmazon(RAIZ_COM_PONTEIRO, ['f1'], null)).toEqual(['fora']);
  });

  it('NEAR-MISS: a pointer that names a listed child ⇒ no candidate', () => {
    expect(candidatosForaDaListaAmazon(RAIZ_COM_PONTEIRO, ['fora'], null)).toEqual([]);
  });

  it('an opened produto outside the list ⇒ a candidate, after the pointer, listed once', () => {
    expect(candidatosForaDaListaAmazon(RAIZ, ['f1'], 'f9')).toEqual(['f9']);
    expect(candidatosForaDaListaAmazon(RAIZ_COM_PONTEIRO, [], 'f9')).toEqual(['fora', 'f9']);
    expect(candidatosForaDaListaAmazon(RAIZ_COM_PONTEIRO, [], 'fora')).toEqual(['fora']);
  });

  it.each([
    ['the root', 'raiz'],
    ['a listed child', 'f1'],
    ['empty', ''],
    ['a path', 'a/b'],
    ['a relative name', '..'],
  ])('NEAR-MISS: an opened produto that is %s ⇒ no candidate', (_c, produtoParam) => {
    expect(candidatosForaDaListaAmazon(RAIZ, ['f1'], produtoParam)).toEqual([]);
  });

  it('NEAR-MISS: a pointer the root cannot use (numeric, self, a path) ⇒ no candidate', () => {
    for (const filhoUnicoId of [7, 'raiz', 'a/b']) {
      expect(candidatosForaDaListaAmazon(produto('raiz', { filhoUnicoId }), [], null)).toEqual([]);
    }
  });

  it('ids are taken exactly: a listed `f1` does not cover an opened `F1` or `f1 `', () => {
    expect(candidatosForaDaListaAmazon(RAIZ, ['f1'], 'F1')).toEqual(['F1']);
    expect(candidatosForaDaListaAmazon(RAIZ, ['f1'], 'f1 ')).toEqual(['f1 ']);
  });
});

describe('membroProvadoAmazon', () => {
  it('a produto whose stored paiId is exactly the root ⇒ proven', () => {
    expect(membroProvadoAmazon('raiz', produto('fora', { paiId: 'raiz' }))).toBe(true);
    // Its own pointer, or a missing nome, does not matter: only `paiId` is read.
    expect(
      membroProvadoAmazon('raiz', { id: 'fora', raw: { paiId: 'raiz', filhoUnicoId: 'x' } }),
    ).toBe(true);
  });

  it.each([
    ["another root's id", 'outra'],
    ['absent', undefined],
    ['null', null],
    ["''", ''],
    ['the root with a space', 'raiz '],
    ['the root in upper case', 'RAIZ'],
    ['a number', 7],
    ['a list holding the root', ['raiz']],
    ['an object naming the root', { id: 'raiz' }],
  ])('NEAR-MISS: a paiId that is %s ⇒ not proven', (_c, paiId) => {
    expect(membroProvadoAmazon('raiz', { id: 'fora', raw: { nome: 'Fora', paiId } })).toBe(false);
  });

  it('NEAR-MISS: no doc ⇒ not proven', () => {
    expect(membroProvadoAmazon('raiz', null)).toBe(false);
  });

  it('NEAR-MISS: a root whose id reads as a number is proven by that text only, never by the number', () => {
    expect(membroProvadoAmazon('7', { id: 'fora', raw: { paiId: '7' } })).toBe(true);
    expect(membroProvadoAmazon('7', { id: 'fora', raw: { paiId: 7 } })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                         the rows and the issue count                       */
/* -------------------------------------------------------------------------- */

describe('linhasDaFamiliaAmazon — the rows', () => {
  it('the family lists the root and every child, each with an issue count', () => {
    const docs = [
      link('raiz', 'l1', { envioEstoqueAmazon: estoque() }),
      link('f1', 'l2', { sku: 'SKU-2', envioEstoqueAmazon: estoqueRecusado(2) }),
      link('f2', 'l3', { sku: 'SKU-3', envioPrecoAmazon: preco({ problemas: problemas(1) }) }),
    ];
    const r = linhas(docs, [filho('f1'), filho('f2')]);
    expect(r.forma).toBe(FORMA_RAIZ_ERP.familiaDeMuitas);
    expect(r.vazia).toBe(false);
    expect(r.linhas.map((l) => [l.papel, l.produtoIds, l.problemas])).toEqual([
      ['raiz', ['raiz'], 0],
      ['filho', ['f1'], 2],
      ['filho', ['f2'], 1],
    ]);
    expect(r.linhas.map((l) => l.skus.map((s) => s.sku))).toEqual([
      ['SKU-1'],
      ['SKU-2'],
      ['SKU-3'],
    ]);
  });

  it("NEAR-MISS: a child whose partition holds only another conta's link ⇒ listed, no SKU, 0", () => {
    const r = linhas(
      [link('raiz', 'l1'), link('f2', 'l2', { contaAmazonOuterRef: REF_CONTA_2 })],
      [filho('f1'), filho('f2')],
    );
    const f2 = r.linhas.find((l) => l.produtoIds[0] === 'f2')!;
    expect(f2).toMatchObject({ papel: 'filho', skus: [], docsSemSku: [], problemas: 0 });
    expect(r.linhas).toHaveLength(3);
  });

  it('a sole member with a variation taxonomy ⇒ the root row and the variation row', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'f1' });
    // A list holding any entry, even `null`, is a taxonomy: the shared rule reads only its length.
    const taxonomias = [
      { variacoesUid: ['v1'] },
      { grupoDeVariacoesUid: ['g1'] },
      { variacoesUid: [null] },
    ];
    for (const taxonomia of taxonomias) {
      const r = linhas([link('f1', 'l1')], [filho('f1', taxonomia)], raiz);
      expect(r.forma).toBe(FORMA_RAIZ_ERP.familiaDeUmaVariacao);
      expect(r.linhas.map((l) => [l.papel, l.produtoIds])).toEqual([
        ['raiz', ['raiz']],
        ['filho', ['f1']],
      ]);
    }
  });

  it('NEAR-MISS: the same member without a taxonomy ⇒ ONE merged row covering both produtos', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'f1' });
    for (const membro of [
      filho('f1'),
      filho('f1', { variacoesUid: [], grupoDeVariacoesUid: null }),
    ]) {
      const r = linhas([link('f1', 'l1')], [membro], raiz);
      expect(r.forma).toBe(FORMA_RAIZ_ERP.familiaDeUm);
      expect(r.linhas).toHaveLength(1);
      expect(r.linhas[0]).toMatchObject({ papel: 'raiz-e-membro', produtoIds: ['raiz', 'f1'] });
      expect(r.linhas[0]!.skus.map((s) => s.docs)).toEqual([[{ produtoId: 'f1', linkId: 'l1' }]]);
    }
  });

  it('a pointer to a produto outside the members ⇒ forma-ilegivel, nothing merged, no row for it', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'fora' });
    const r = linhas([link('fora', 'l9')], [filho('f1')], raiz);
    expect(r.forma).toBe(FORMA_RAIZ_ERP.formaIlegivel);
    expect(r.linhas.map((l) => [l.papel, l.produtoIds])).toEqual([
      ['raiz', ['raiz']],
      ['filho', ['f1']],
    ]);
    // The pointer's own links never reach a row.
    expect(r.linhas.flatMap((l) => l.skus)).toEqual([]);
    expect(r.vazia).toBe(true);
  });

  it('NEAR-MISS: a pointer that names the only child ⇒ that child listed once, merged', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'f1' });
    const r = linhas([], [filho('f1')], raiz);
    expect(r.linhas.map((l) => l.produtoIds)).toEqual([['raiz', 'f1']]);
  });

  it('a pointer beside two children, a pointer the root cannot use, or a root with a paiId ⇒ forma-ilegivel, unmerged', () => {
    const casos: [ProdutoLidoFamiliaAmazon, ProdutoLidoFamiliaAmazon[]][] = [
      [produto('raiz', { filhoUnicoId: 'f1' }), [filho('f1'), filho('f2')]],
      [produto('raiz', { filhoUnicoId: 7 }), [filho('f1')]],
      [produto('raiz', { filhoUnicoId: 'raiz' }), [filho('f1')]],
      [produto('raiz', { paiId: '', filhoUnicoId: 'f1' }), [filho('f1')]],
      [produto('raiz', { paiId: 5, filhoUnicoId: 'f1' }), [filho('f1')]],
      // A sole member whose taxonomy is stored as neither a list nor null.
      [produto('raiz', { filhoUnicoId: 'f1' }), [filho('f1', { variacoesUid: 'v1' })]],
      [produto('raiz', { filhoUnicoId: 'f1' }), [filho('f1', { grupoDeVariacoesUid: {} })]],
    ];
    for (const [raiz, membros] of casos) {
      const r = linhas([], membros, raiz);
      expect(r.forma).toBe(FORMA_RAIZ_ERP.formaIlegivel);
      expect(r.linhas.every((l) => l.produtoIds.length === 1)).toBe(true);
      expect(r.linhas).toHaveLength(membros.length + 1);
    }
  });

  it('NEAR-MISS: one child and no pointer ⇒ forma-ilegivel, never a merged family of one', () => {
    const r = linhas([], [filho('f1')]);
    expect(r.forma).toBe(FORMA_RAIZ_ERP.formaIlegivel);
    expect(r.linhas.map((l) => l.produtoIds)).toEqual([['raiz'], ['f1']]);
    expect(linhas([]).forma).toBe(FORMA_RAIZ_ERP.raizSimples);
  });

  it('children ordered by ordem, then nome, then id; the root first', () => {
    const r = linhas(
      [],
      [
        filho('c', { ordem: 2, nome: 'Beta' }),
        filho('b', { ordem: 2, nome: 'Alfa' }),
        filho('a', { ordem: 1, nome: 'Zeta' }),
        filho('e', { ordem: 3, nome: 'Mesmo' }),
        filho('d', { ordem: 3, nome: 'Mesmo' }),
      ],
    );
    expect(r.linhas.map((l) => l.produtoIds[0])).toEqual(['raiz', 'a', 'b', 'c', 'd', 'e']);
  });

  it('NEAR-MISS: a missing (or unreadable) ordem sorts last, whatever its nome', () => {
    const r = linhas(
      [],
      [
        filho('sem', { nome: 'Aaa' }),
        filho('texto', { nome: 'Aab', ordem: '1' }),
        filho('com', { nome: 'Zzz', ordem: 9 }),
      ],
    );
    expect(r.linhas.map((l) => [l.produtoIds[0], l.ordem])).toEqual([
      ['raiz', null],
      ['com', 9],
      ['sem', null],
      ['texto', null],
    ]);
  });

  it('a member repeated, or a self-parent root returned by its own children read, is one row', () => {
    const raiz = produto('raiz', { paiId: 'raiz' });
    const r = linhas([link('raiz', 'l1')], [raiz, filho('f1'), filho('f1')], raiz);
    expect(r.linhas.map((l) => l.produtoIds)).toEqual([['raiz'], ['f1']]);
    expect(r.linhas[0]!.skus).toHaveLength(1);
  });

  it('the unit: name and ERP SKU as stored when not blank; a kit only when ehKit is exactly true', () => {
    const r = linhas(
      [],
      [
        filho('f1', { nome: ' Nome ', sku: 'ERP-1', ehKit: true }),
        filho('f2', { nome: '   ', sku: '', ehKit: 'true' }),
        filho('f3', { nome: 7, sku: null, ehKit: 1 }),
      ],
    );
    expect(r.linhas.slice(1).map((l) => [l.nome, l.skuErp, l.ehKit])).toEqual([
      [' Nome ', 'ERP-1', true],
      [null, null, false],
      [null, null, false],
    ]);
  });

  it("a merged row is a kit when either produto is, and shows the root's name and ERP SKU", () => {
    const raiz = produto('raiz', { filhoUnicoId: 'f1', nome: 'Raiz', sku: null });
    const [linha] = linhas([], [filho('f1', { ehKit: true, sku: 'ERP-f1' })], raiz).linhas;
    expect(linha).toMatchObject({ nome: 'Raiz', skuErp: 'ERP-f1', ehKit: true, ordem: null });
  });

  it('NEAR-MISS: a merged row has no ordem, even when the root stores one', () => {
    const raiz = produto('raiz', { filhoUnicoId: 'f1', ordem: 4 });
    const [linha] = linhas([], [filho('f1', { ordem: 2 })], raiz).linhas;
    expect(linha).toMatchObject({ papel: 'raiz-e-membro', ordem: null });
  });
});

describe('linhasDaFamiliaAmazon — the conta of each doc', () => {
  it("a link of conta-1 is on conta-1's page, in either stored ref form", () => {
    const linha = unica([
      link('raiz', 'l1'),
      link('raiz', 'l2', { sku: 'SKU-2', contaAmazonOuterRef: 'integracao/conta-1' }),
    ]);
    expect(linha.skus.map((s) => s.sku)).toEqual(['SKU-1', 'SKU-2']);
  });

  it("NEAR-MISS: the same link of conta-2, and conta-2's family doc, are not on conta-1's page", () => {
    const r = linhas([
      link('raiz', 'l1', { contaAmazonOuterRef: REF_CONTA_2 }),
      {
        produtoId: 'raiz',
        linkId: 'familia-conta-2',
        dados: { contaAmazonOuterRef: REF_CONTA_2, name: 'Família', sku: null },
      },
      // Another conta id that only starts like conta-1.
      link('raiz', 'l2', { contaAmazonOuterRef: 'documents/integracao/conta-12' }),
    ]);
    expect(r.linhas[0]).toMatchObject({ skus: [], docsSemSku: [], semConta: 0, outro: 0 });
    expect(r.vazia).toBe(true);
  });

  it('a link with no readable conta ⇒ counted on the row as conta-less, and the family is not empty', () => {
    // The last two name an id that is no conta id: no page's conta can ever match them.
    const refs = [123, null, 'produtos/x', '', 'integracao/conta-1 ', 'integracao/conta 1'];
    for (const contaAmazonOuterRef of refs) {
      const r = linhas([link('raiz', 'l1', { contaAmazonOuterRef })]);
      expect(r.linhas[0]).toMatchObject({ semConta: 1, skus: [], problemas: 0 });
      expect(r.vazia).toBe(false);
    }
  });

  it('a draft of conta-1 with no ficha ⇒ listed as unreadable, with its motive', () => {
    const linha = unica([
      {
        produtoId: 'raiz',
        linkId: 'rascunho-conta-1',
        dados: { contaAmazonOuterRef: REF_CONTA_1, name: 'Rascunho', sku: null },
      },
    ]);
    expect(linha.docsSemSku).toEqual([
      {
        produtoId: 'raiz',
        linkId: 'rascunho-conta-1',
        classe: CLASSE_DOC_AMAZON.ilegivel,
        motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.semFicha,
      },
    ]);
    expect(linha.problemas).toBe(0);
  });

  it('NEAR-MISS: a valid draft of conta-1 ⇒ a draft, with no motive', () => {
    const linha = unica([
      {
        produtoId: 'raiz',
        linkId: 'rascunho-conta-1',
        dados: { contaAmazonOuterRef: REF_CONTA_1, name: 'Rascunho', sku: null, ficha: FICHA_SKU },
      },
    ]);
    expect(linha.docsSemSku).toEqual([
      {
        produtoId: 'raiz',
        linkId: 'rascunho-conta-1',
        classe: CLASSE_DOC_AMAZON.rascunho,
        motivo: null,
      },
    ]);
  });

  it("NEAR-MISS: a valid draft of conta-2 is not on conta-1's page; on conta-2's page it is listed, and the family is not empty", () => {
    const rascunho: DocVinculoAmazon = {
      produtoId: 'raiz',
      linkId: 'rascunho-conta-2',
      dados: { contaAmazonOuterRef: REF_CONTA_2, name: 'Rascunho', sku: null, ficha: FICHA_SKU },
    };
    const naConta1 = linhas([rascunho]);
    expect(naConta1.linhas[0]!.docsSemSku).toEqual([]);
    expect(naConta1.vazia).toBe(true);
    const naConta2 = linhasDaFamiliaAmazon({
      raiz: RAIZ,
      membros: [],
      docs: [rascunho],
      contaId: 'conta-2',
    });
    expect(naConta2.linhas[0]!.docsSemSku).toEqual([
      {
        produtoId: 'raiz',
        linkId: 'rascunho-conta-2',
        classe: CLASSE_DOC_AMAZON.rascunho,
        motivo: null,
      },
    ]);
    expect(naConta2.vazia).toBe(false);
  });

  it('docs with no SKU are listed by document id, whatever the read order', () => {
    const semFicha = (linkId: string): DocVinculoAmazon => ({
      produtoId: 'raiz',
      linkId,
      dados: { contaAmazonOuterRef: REF_CONTA_1, name: 'Sem ficha', sku: null },
    });
    const linha = unica([semFicha('rascunho-conta-1'), semFicha('familia-conta-1')]);
    expect(linha.docsSemSku.map((d) => d.linkId)).toEqual(['familia-conta-1', 'rascunho-conta-1']);
  });

  it('a doc at a fixed id whose suffix is no conta id ⇒ conta-less, on every page', () => {
    const r = linhas([
      { produtoId: 'raiz', linkId: 'familia-conta 1', dados: { contaAmazonOuterRef: REF_CONTA_1 } },
    ]);
    expect(r.linhas[0]).toMatchObject({ semConta: 1, docsSemSku: [] });
    expect(r.vazia).toBe(false);
  });

  it('a doc `abc` with no SKU ⇒ one doc with no recognised shape, and the family is not empty', () => {
    const r = linhas([
      { produtoId: 'raiz', linkId: 'abc', dados: { contaAmazonOuterRef: REF_CONTA_1, name: 'x' } },
    ]);
    expect(r.linhas[0]).toMatchObject({ outro: 1, skus: [], semConta: 0 });
    expect(r.vazia).toBe(false);
  });

  it('NEAR-MISS: the same doc `abc` with a SKU ⇒ a link', () => {
    const linha = unica([link('raiz', 'abc')]);
    expect(linha.outro).toBe(0);
    expect(linha.skus.map((s) => s.docs)).toEqual([[{ produtoId: 'raiz', linkId: 'abc' }]]);
  });

  it('a doc of a produto with no row is ignored', () => {
    const r = linhas([link('outro-produto', 'l1')]);
    expect(r.linhas[0]!.skus).toEqual([]);
    expect(r.vazia).toBe(true);
  });
});

describe('linhasDaFamiliaAmazon — the issue count', () => {
  it('a refused stock send with 2 stored problems ⇒ 2', () => {
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: estoqueRecusado(2) })]);
    expect(lida(sku.estoque)).toMatchObject({ resultado: RECUSADO, problemas: 2, emMs: EM_MS });
    expect(lida(sku.estoque).lista.map((p) => p.code)).toEqual(['TESTE-1', 'TESTE-2']);
    expect(sku.problemas).toBe(2);
  });

  it('NEAR-MISS: an accepted send with no problem ⇒ 0', () => {
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: estoque() })]);
    expect(lida(sku.estoque).problemas).toBe(0);
    expect(sku.problemas).toBe(0);
  });

  it('each stored problem counts 1, whatever its severity or the result', () => {
    const avisos = [
      { ...problema(1), severity: 'WARNING' },
      { ...problema(2), severity: null },
      { ...problema(3), severity: 'OUTRA' },
    ];
    const sku = fontes([
      link('raiz', 'l1', {
        envioEstoqueAmazon: estoque({
          resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceitoComAvisos,
          problemas: avisos,
        }),
      }),
    ]);
    expect(sku.problemas).toBe(3);
  });

  it('a refused send with no problem stored ⇒ 1', () => {
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: estoqueRecusado(0) })]);
    expect(lida(sku.estoque)).toMatchObject({ resultado: RECUSADO, lista: [], problemas: 1 });
  });

  it('NEAR-MISS: an uncertain patch ⇒ 0, with its state kept', () => {
    const sku = fontes([
      link('raiz', 'l1', {
        envioEstoqueAmazon: estoque({
          resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto,
          submissionId: null,
        }),
      }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({
      resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto,
      problemas: 0,
    });
    expect(sku.problemas).toBe(0);
  });

  it('an unreadable price outcome ⇒ unreadable, counts 1, and the stock outcome is still read', () => {
    const sku = fontes([
      link('raiz', 'l1', {
        envioEstoqueAmazon: estoqueRecusado(1),
        envioPrecoAmazon: { via: VIA_ENVIO_ESTOQUE_AMAZON.patch, emMs: EM_MS },
      }),
    ]);
    expect(sku.preco).toEqual({ estado: 'ilegivel', problemas: 1 });
    expect(lida(sku.estoque).problemas).toBe(1);
    expect(sku.problemas).toBe(2);
  });

  it('NEAR-MISS: a price outcome stored as null, or absent ⇒ absent, 0', () => {
    for (const campos of [{ envioPrecoAmazon: null }, {}]) {
      const sku = fontes([link('raiz', 'l1', campos)]);
      expect(sku.preco).toEqual({ estado: 'ausente', problemas: 0 });
      expect(sku.estoque).toEqual({ estado: 'ausente', problemas: 0 });
      expect(sku.problemas).toBe(0);
    }
  });

  it('a price outcome is read by the price schema: a valid price send counts its problems', () => {
    const sku = fontes([
      link('raiz', 'l1', {
        envioPrecoAmazon: preco({
          resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado,
          problemas: problemas(3),
        }),
      }),
    ]);
    expect(lida(sku.preco).problemas).toBe(3);
    // A stock outcome stored in the price field is refused by the price schema.
    const trocado = fontes([link('raiz', 'l1', { envioPrecoAmazon: estoque() })]);
    expect(trocado.preco).toEqual({ estado: 'ilegivel', problemas: 1 });
  });

  it(`a list at its cap (${String(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON)}) is marked as possibly longer`, () => {
    const sku = fontes([
      link('raiz', 'l1', {
        envioEstoqueAmazon: estoqueRecusado(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON),
      }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({ noLimite: true, problemas: 10 });
  });

  it('NEAR-MISS: a list one below the cap is not marked', () => {
    const abaixo = estoqueRecusado(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON - 1);
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: abaixo })]);
    expect(lida(sku.estoque)).toMatchObject({ noLimite: false, problemas: 9 });
  });

  it('two docs of one SKU holding the same refused send ⇒ one entry, 2 docs, counted once', () => {
    const recusado = estoqueRecusado(2);
    const linha = unica([
      link('raiz', 'l2', { envioEstoqueAmazon: recusado }),
      link('raiz', 'l1', { envioEstoqueAmazon: recusado }),
    ]);
    expect(linha.skus).toHaveLength(1);
    expect(linha.skus[0]!.docs).toEqual([
      { produtoId: 'raiz', linkId: 'l1' },
      { produtoId: 'raiz', linkId: 'l2' },
    ]);
    expect(linha.problemas).toBe(2);
  });

  it('NEAR-MISS: the same send on SKU-1 and on SKU-2 ⇒ two entries, both count', () => {
    const recusado = estoqueRecusado(2);
    const linha = unica([
      link('raiz', 'l1', { envioEstoqueAmazon: recusado }),
      link('raiz', 'l2', { sku: 'SKU-2', envioEstoqueAmazon: recusado }),
    ]);
    expect(linha.skus.map((s) => [s.sku, s.problemas])).toEqual([
      ['SKU-1', 2],
      ['SKU-2', 2],
    ]);
    expect(linha.problemas).toBe(4);
  });

  it('an older refused send and a newer accepted one on two docs of a SKU ⇒ the newer, 0', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: estoqueRecusado(1) }),
      link('raiz', 'l2', { envioEstoqueAmazon: estoque({ emMs: EM_MS + 1 }) }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({ resultado: ACEITO, emMs: EM_MS + 1, problemas: 0 });
  });

  it('NEAR-MISS: a newer refused send ⇒ 1, whichever doc is listed first', () => {
    const recusado = estoqueRecusado(1, { emMs: EM_MS + 1 });
    for (const ordem of [
      [
        link('raiz', 'l1', { envioEstoqueAmazon: estoque() }),
        link('raiz', 'l2', { envioEstoqueAmazon: recusado }),
      ],
      [
        link('raiz', 'l2', { envioEstoqueAmazon: recusado }),
        link('raiz', 'l1', { envioEstoqueAmazon: estoque() }),
      ],
    ]) {
      expect(fontes(ordem).problemas).toBe(1);
    }
  });

  it('the stock and price outcomes are picked apart: a newer price send does not hide an older stock refusal', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: estoqueRecusado(1) }),
      link('raiz', 'l2', { envioPrecoAmazon: preco({ emMs: EM_MS + 5 }) }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({ resultado: RECUSADO, emMs: EM_MS, problemas: 1 });
    expect(lida(sku.preco)).toMatchObject({ resultado: ACEITO, emMs: EM_MS + 5, problemas: 0 });
    expect(sku.problemas).toBe(1);
  });

  it('an unreadable outcome beside a readable one is a marker, not counted', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: estoque() }),
      link('raiz', 'l2', { envioEstoqueAmazon: { resultado: 'qualquer' } }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({ ilegiveisAoLado: 1, problemas: 0 });
    expect(sku.problemas).toBe(0);
  });

  it('NEAR-MISS: only unreadable outcomes ⇒ unreadable, counted once for the SKU', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: { resultado: 'qualquer' } }),
      link('raiz', 'l2', { envioEstoqueAmazon: 'texto' }),
    ]);
    expect(sku.estoque).toEqual({ estado: 'ilegivel', problemas: 1 });
  });

  it('SKU-1 on the root and on the member of a merged row ⇒ one entry, counted once', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'f1' });
    const recusado = estoqueRecusado(1);
    const r = linhas(
      [
        link('f1', 'l1', { envioEstoqueAmazon: recusado }),
        link('raiz', 'l9', { envioEstoqueAmazon: recusado }),
      ],
      [filho('f1')],
      raiz,
    );
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]!.skus.map((s) => [s.sku, s.docs])).toEqual([
      [
        'SKU-1',
        [
          { produtoId: 'raiz', linkId: 'l9' },
          { produtoId: 'f1', linkId: 'l1' },
        ],
      ],
    ]);
    expect(r.linhas[0]!.problemas).toBe(1);
  });

  it("NEAR-MISS: 'SKU-1', 'SKU-1 ' and 'sku-1' ⇒ three entries: no trim, no case fold", () => {
    const linha = unica([
      link('raiz', 'l1', { sku: 'SKU-1' }),
      link('raiz', 'l2', { sku: 'SKU-1 ' }),
      link('raiz', 'l3', { sku: 'sku-1' }),
    ]);
    expect(linha.skus.map((s) => s.sku)).toEqual(['SKU-1', 'SKU-1 ', 'sku-1']);
  });

  it('SKU entries are ordered by code unit, whatever the read order', () => {
    const linha = unica([
      link('raiz', 'l1', { sku: 'sku-1' }),
      link('raiz', 'l2', { sku: 'SKU-2' }),
      link('raiz', 'l3', { sku: 'SKU-1' }),
    ]);
    expect(linha.skus.map((s) => s.sku)).toEqual(['SKU-1', 'SKU-2', 'sku-1']);
  });

  it('a date past what a Date can hold ⇒ no date, and nothing throws', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: estoque({ emMs: 8.64e15 + 1 }) }),
    ]);
    expect(lida(sku.estoque).emMs).toBeNull();
    expect(() => new Date(8.64e15 + 1).toISOString()).toThrow(RangeError);
  });

  it('NEAR-MISS: the last instant a Date holds is kept', () => {
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: estoque({ emMs: 8.64e15 }) })]);
    expect(lida(sku.estoque).emMs).toBe(8.64e15);
  });

  it('NEAR-MISS: the first instant a Date holds (0) is kept', () => {
    const sku = fontes([link('raiz', 'l1', { envioEstoqueAmazon: estoque({ emMs: 0 }) })]);
    expect(lida(sku.estoque).emMs).toBe(0);
  });

  it('an undated outcome still ranks by its stored emMs, as the shared rule ranks it on the server', () => {
    const sku = fontes([
      link('raiz', 'l1', { envioEstoqueAmazon: estoque({ emMs: Number.MAX_SAFE_INTEGER }) }),
      link('raiz', 'l2', { envioEstoqueAmazon: estoqueRecusado(2) }),
    ]);
    expect(lida(sku.estoque)).toMatchObject({ resultado: ACEITO, emMs: null, problemas: 0 });
  });
});

describe('linhasDaFamiliaAmazon — the imported fields, apart from the count', () => {
  it('an imported issue ⇒ counted as imported, and the issue count unchanged', () => {
    const sku = fontes([link('raiz', 'l1', { issues: [problema(1)] })]);
    expect(sku).toMatchObject({ importados: 1, problemas: 0 });
  });

  it('NEAR-MISS: the same issue in the stock outcome ⇒ counted as a problem, not as imported', () => {
    const sku = fontes([
      link('raiz', 'l1', {
        envioEstoqueAmazon: estoque({
          resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceitoComAvisos,
          problemas: [problema(1)],
        }),
      }),
    ]);
    expect(sku).toMatchObject({ importados: 0, problemas: 1 });
  });

  it('imported issues add up over every doc of the row, with no dedupe', () => {
    const linha = unica([
      link('raiz', 'l1', { issues: [problema(1), problema(2)] }),
      link('raiz', 'l2', { issues: [problema(1)] }),
      link('raiz', 'l3', { sku: 'SKU-2', issues: [] }),
      link('raiz', 'l4', { sku: 'SKU-3', issues: null }),
    ]);
    expect(linha.skus.map((s) => s.importados)).toEqual([3, 0, 0]);
    expect(linha).toMatchObject({ importados: 3, problemas: 0 });
  });

  it('NEAR-MISS: an imported value that is not a list still counts, never as zero', () => {
    expect(fontes([link('raiz', 'l1', { issues: 'texto' })]).importados).toBe(1);
    expect(fontes([link('raiz', 'l1', { issues: { code: 'TESTE-1' } })]).importados).toBe(1);
  });

  it('a doc with the imported submitStatus INVALID and no issue ⇒ marked', () => {
    const linha = unica([
      link('raiz', 'l1', { submitStatus: AMAZON_SUBMIT_STATUS.invalid, issues: null }),
    ]);
    expect(linha).toMatchObject({ importadoInvalido: true, importados: 0, problemas: 0 });
    expect(linha.skus[0]!.importadoInvalido).toBe(true);
  });

  it('NEAR-MISS: submitStatus ACCEPTED, VALID, absent or lower case ⇒ not marked', () => {
    for (const submitStatus of [
      AMAZON_SUBMIT_STATUS.accepted,
      AMAZON_SUBMIT_STATUS.valid,
      undefined,
      'invalid',
    ]) {
      expect(unica([link('raiz', 'l1', { submitStatus })]).importadoInvalido).toBe(false);
    }
  });
});

describe('lerImportadosDoDocAmazon', () => {
  const ISSUE = {
    code: 'TESTE-1',
    message: 'Mensagem de teste 1',
    severity: 'ERROR',
    attributeNames: ['item_name'],
  };

  it('a readable entry keeps its code, message, severity and attribute names', () => {
    const lido = lerImportadosDoDocAmazon({ issues: [ISSUE] });
    expect(lido.issues).toEqual([{ legivel: true, issue: { ...ISSUE, categories: null } }]);
  });

  it('NEAR-MISS: an entry the issue schema refuses stays an entry, marked unreadable', () => {
    const entradas = ['texto', null, { ...ISSUE, code: 7 }, { ...ISSUE, attributeNames: 'x' }];
    const lido = lerImportadosDoDocAmazon({ issues: [ISSUE, ...entradas] });
    expect(lido.issues).toHaveLength(5);
    expect(lido.issues.slice(1)).toEqual(entradas.map((valor) => ({ legivel: false, valor })));
  });

  it('an object the schema parses but that holds no issue field is unreadable, kept as stored', () => {
    const entradas = [
      {},
      { codigo: 'TESTE-1', mensagem: 'texto do problema' },
      { code: null, message: null, severity: null, attributeNames: [], categories: ['x'] },
    ];
    const lido = lerImportadosDoDocAmazon({ issues: entradas });
    expect(lido.issues).toEqual(entradas.map((valor) => ({ legivel: false, valor })));
  });

  it('NEAR-MISS: any one of code, message, severity or an attribute name makes it readable', () => {
    for (const campo of [
      { code: 'TESTE-1' },
      { message: 'texto' },
      { severity: 'ERROR' },
      { attributeNames: ['item_name'] },
    ]) {
      expect(lerImportadosDoDocAmazon({ issues: [campo] }).issues[0]?.legivel).toBe(true);
    }
  });

  it('a stored value that is not a list is one entry, read the same way', () => {
    expect(lerImportadosDoDocAmazon({ issues: 'texto' }).issues).toEqual([
      { legivel: false, valor: 'texto' },
    ]);
    expect(lerImportadosDoDocAmazon({ issues: { code: 'TESTE-1' } }).issues).toEqual([
      {
        legivel: true,
        issue: {
          code: 'TESTE-1',
          message: null,
          severity: null,
          attributeNames: null,
          categories: null,
        },
      },
    ]);
  });

  it('NEAR-MISS: issues absent, null or [] ⇒ no entry', () => {
    for (const campos of [{}, { issues: null }, { issues: [] }]) {
      expect(lerImportadosDoDocAmazon(campos).issues).toEqual([]);
    }
  });

  it('submitStatus and listingStatus come back as stored, whatever their shape', () => {
    for (const [submitStatus, listingStatus] of [
      [AMAZON_SUBMIT_STATUS.accepted, ['BUYABLE']],
      ['invalid', []],
      [5, 'BUYABLE'],
      [{ status: AMAZON_SUBMIT_STATUS.invalid }, { 0: 'BUYABLE' }],
    ] as const) {
      expect(lerImportadosDoDocAmazon({ submitStatus, listingStatus })).toMatchObject({
        submitStatus,
        listingStatus,
        invalido: false,
        presente: true,
      });
    }
  });

  it('INVALID exactly ⇒ invalido', () => {
    expect(lerImportadosDoDocAmazon({ submitStatus: AMAZON_SUBMIT_STATUS.invalid })).toMatchObject({
      invalido: true,
      presente: true,
      issues: [],
    });
  });

  it('a doc that stores any of the three fields carries them, even an empty list', () => {
    for (const campos of [{ issues: [] }, { listingStatus: [] }, { submitStatus: '' }]) {
      expect(lerImportadosDoDocAmazon(campos).presente).toBe(true);
    }
  });

  it('NEAR-MISS: all three absent or null ⇒ carries none', () => {
    for (const campos of [
      {},
      { issues: null, submitStatus: null, listingStatus: null },
      { sku: 'SKU-1', name: 'Anúncio teste' },
    ]) {
      expect(lerImportadosDoDocAmazon(campos)).toMatchObject({ presente: false, issues: [] });
    }
  });

  it('contract, not a rule: no stored value in the three fields makes it throw', () => {
    const valores: unknown[] = [undefined, null, 0, '', 'x', [], [null], {}, [{}], true, [[ISSUE]]];
    for (const issues of valores) {
      for (const submitStatus of valores) {
        expect(() =>
          lerImportadosDoDocAmazon({ issues, submitStatus, listingStatus: submitStatus }),
        ).not.toThrow();
      }
    }
  });
});

describe("linhasDaFamiliaAmazon — the row's imported docs", () => {
  /** The counter the row shows, recounted from the list it shows. */
  const doBloco = (linha: LinhaFamiliaAmazon) => ({
    importados: linha.docsImportados.reduce((soma, doc) => soma + doc.issues.length, 0),
    importadoInvalido: linha.docsImportados.some((doc) => doc.invalido),
  });

  it('the docs of this conta that store an imported field are listed in row order, with their SKU', () => {
    const raiz = produto('raiz', { paiId: null, filhoUnicoId: 'f1' });
    const r = linhas(
      [
        link('f1', 'l1', { issues: [problema(1)] }),
        link('raiz', 'l9', { sku: 'SKU-2', listingStatus: [] }),
        link('raiz', 'l2', { submitStatus: AMAZON_SUBMIT_STATUS.accepted, issues: [] }),
      ],
      [filho('f1')],
      raiz,
    );
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]!.docsImportados.map((d) => [d.produtoId, d.linkId, d.sku])).toEqual([
      ['raiz', 'l2', 'SKU-1'],
      ['raiz', 'l9', 'SKU-2'],
      ['f1', 'l1', 'SKU-1'],
    ]);
  });

  it('NEAR-MISS: a doc with no imported field, and a doc of another conta, are not listed', () => {
    const linha = unica([
      link('raiz', 'l1'),
      link('raiz', 'l2', { issues: null, submitStatus: null, listingStatus: null }),
      link('raiz', 'l3', { contaAmazonOuterRef: REF_CONTA_2, issues: [problema(1)] }),
    ]);
    expect(linha.docsImportados).toEqual([]);
    expect(linha).toMatchObject({ importados: 0, importadoInvalido: false });
  });

  it('the counter is the entries of the listed docs, unreadable ones included', () => {
    const linha = unica([
      link('raiz', 'l1', { issues: [problema(1), 'texto'] }),
      link('raiz', 'l2', { issues: 'texto' }),
      link('raiz', 'l3', {
        sku: 'SKU-2',
        issues: [null],
        submitStatus: AMAZON_SUBMIT_STATUS.invalid,
      }),
    ]);
    expect(linha.importados).toBe(4);
    expect(linha.docsImportados.map((d) => d.issues.map((i) => i.legivel))).toEqual([
      [true, false],
      [false],
      [false],
    ]);
    expect(doBloco(linha)).toEqual({ importados: 4, importadoInvalido: true });
  });

  it('the counter and the list agree on every stored shape, and with the per-SKU counts', () => {
    const formas: Bruto[] = [
      {},
      { issues: null },
      { issues: [] },
      { issues: [problema(1)] },
      { issues: [problema(1), 7, null] },
      { issues: 'texto' },
      { issues: { code: 'TESTE-1' } },
      { submitStatus: AMAZON_SUBMIT_STATUS.invalid },
      { submitStatus: 'invalid', listingStatus: [] },
      { listingStatus: 'BUYABLE' },
    ];
    for (const a of formas) {
      for (const b of formas) {
        const linha = unica([link('raiz', 'l1', a), link('raiz', 'l2', { ...b, sku: 'SKU-2' })]);
        expect(doBloco(linha)).toEqual({
          importados: linha.importados,
          importadoInvalido: linha.importadoInvalido,
        });
        expect(linha.skus.reduce((soma, s) => soma + s.importados, 0)).toBe(linha.importados);
        expect(linha.skus.some((s) => s.importadoInvalido)).toBe(linha.importadoInvalido);
      }
    }
  });
});
