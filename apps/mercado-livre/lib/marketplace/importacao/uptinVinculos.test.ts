import { describe, expect, it } from 'vitest';
import {
  UPTIN_DESTINATION_TAG,
  UPTIN_PENDING_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { toOuterRef } from '@delfrance/schemas';
import {
  agruparPorFamilia,
  destinoUptinConfirmado,
  familiaEmOutroAnuncio,
  fonteDuplicada,
  idDocFamiliaUptin,
  indexarVariacoesDeOrigem,
  mapearVariacoesExatas,
  membroIncompativel,
  mensagemUptin,
  montarReciboUptinConcluido,
  montarVinculoFamiliaUptin,
  montarVinculoMembroUptin,
  ownedLegacy,
  parseUptinReplacements,
  produtosConsistentes,
  variationId,
  vendedorConfere,
} from './uptinVinculos';

const conta = 'conta';

describe('variationId', () => {
  it('normalises numeric and decimal-string ids to the same string', () => {
    expect(variationId(111)).toBe('111');
    expect(variationId('111')).toBe('111');
  });

  it('keeps near-misses distinct: no zero, no padding, no sign, no fraction', () => {
    for (const bad of [0, -1, 1.5, '0', '0111', '+111', '11a', '', null, undefined]) {
      expect(variationId(bad)).toBeNull();
    }
    expect(variationId('0111')).not.toBe(variationId('111'));
  });
});

describe('ownedLegacy', () => {
  const raw = { id: 'MLB1', contaOuterRef: 'integracao/conta' };

  it('accepts the conta in either stored ref form', () => {
    expect(ownedLegacy(raw, conta, 'MLB1')).toBe(true);
    expect(
      ownedLegacy({ ...raw, contaOuterRef: toOuterRef('integracao/conta') }, conta, 'MLB1'),
    ).toBe(true);
  });

  it('refuses another item, a User-Products link and another conta', () => {
    expect(ownedLegacy(raw, conta, 'MLB2')).toBe(false);
    expect(ownedLegacy({ ...raw, isUserProductModel: true }, conta, 'MLB1')).toBe(false);
    expect(ownedLegacy({ ...raw, contaOuterRef: 'integracao/outra' }, conta, 'MLB1')).toBe(false);
    expect(ownedLegacy(undefined, conta, 'MLB1')).toBe(false);
  });
});

describe('vendedorConfere', () => {
  const item = { id: 'MLB1', seller_id: 42 } as MlItem;
  it('requires the same item and seller, and a known seller', () => {
    expect(vendedorConfere(item, 'MLB1', 42)).toBe(true);
    expect(vendedorConfere(item, 'MLB2', 42)).toBe(false);
    expect(vendedorConfere(item, 'MLB1', 7)).toBe(false);
    expect(vendedorConfere(item, 'MLB1', null)).toBe(false);
  });
});

describe('the exact mapping', () => {
  const link = (docId: string, produtoId: string | null, data: Record<string, unknown>) => ({
    docId,
    produtoId,
    data,
  });

  it('maps each expected id to its one link', () => {
    const byId = indexarVariacoesDeOrigem(
      [link('a', 'left', { id: 111 }), link('b', 'right', { id: '222' })],
      conta,
    );
    expect(mapearVariacoesExatas(['111', '222'], byId)).toEqual({
      ok: true,
      mapped: [
        { id: '111', produtoId: 'left', linkDocId: 'a' },
        { id: '222', produtoId: 'right', linkDocId: 'b' },
      ],
    });
  });

  it('ignores links that cannot testify: members, other contas, no produto, no numeric id', () => {
    const byId = indexarVariacoesDeOrigem(
      [
        link('m', 'left', { id: 111, itemId: 'MLB9' }),
        link('o', 'left', { id: 111, contaOuterRef: 'integracao/outra' }),
        link('n', null, { id: 111 }),
        link('x', 'left', { id: 'abc' }),
      ],
      conta,
    );
    expect(byId.size).toBe(0);
  });

  it('accepts a legacy link with no conta at all', () => {
    const byId = indexarVariacoesDeOrigem([link('a', 'left', { id: 111 })], conta);
    expect(byId.get('111')).toHaveLength(1);
  });

  it('refuses an empty or duplicated expectation', () => {
    expect(mapearVariacoesExatas([], new Map())).toEqual({
      ok: false,
      recusa: { codigo: 'lista-de-origem-invalida' },
    });
    expect(mapearVariacoesExatas(['1', '1'], new Map())).toMatchObject({ ok: false });
  });

  it('refuses a variation with zero or with two candidate links', () => {
    const byId = indexarVariacoesDeOrigem(
      [link('a', 'left', { id: 111 }), link('b', 'other', { id: 111 })],
      conta,
    );
    expect(mapearVariacoesExatas(['111'], byId)).toEqual({
      ok: false,
      recusa: { codigo: 'variacao-sem-vinculo-unico', variacao: '111' },
    });
    expect(mapearVariacoesExatas(['222'], byId)).toEqual({
      ok: false,
      recusa: { codigo: 'variacao-sem-vinculo-unico', variacao: '222' },
    });
  });

  it('refuses two variations on one ERP produto', () => {
    const byId = indexarVariacoesDeOrigem(
      [link('a', 'left', { id: 111 }), link('b', 'left', { id: 222 })],
      conta,
    );
    expect(mapearVariacoesExatas(['111', '222'], byId)).toEqual({
      ok: false,
      recusa: { codigo: 'variacoes-no-mesmo-produto' },
    });
  });
});

describe('fonteDuplicada / produtosConsistentes', () => {
  it('only another path of THIS conta counts as a duplicate source', () => {
    const path = 'produtos/a/produtoMercadoLivre/x';
    expect(fonteDuplicada([{ path, contaOuterRef: 'integracao/conta' }], path, conta)).toBe(false);
    expect(
      fonteDuplicada(
        [{ path: 'produtos/b/produtoMercadoLivre/y', contaOuterRef: 'integracao/outra' }],
        path,
        conta,
      ),
    ).toBe(false);
    expect(
      fonteDuplicada(
        [{ path: 'produtos/b/produtoMercadoLivre/y', contaOuterRef: 'integracao/conta' }],
        path,
        conta,
      ),
    ).toBe(true);
  });

  it('requires a root parent that every child names', () => {
    expect(produtosConsistentes({ exists: true, paiId: null }, [{ paiId: 'base' }], 'base')).toBe(
      true,
    );
    expect(produtosConsistentes({ exists: false, paiId: null }, [], 'base')).toBe(false);
    expect(produtosConsistentes({ exists: true, paiId: 'x' }, [], 'base')).toBe(false);
    expect(produtosConsistentes({ exists: true, paiId: null }, [{ paiId: 'x' }], 'base')).toBe(
      false,
    );
    expect(produtosConsistentes({ exists: true, paiId: null }, [undefined], 'base')).toBe(false);
  });
});

describe('parseUptinReplacements', () => {
  const report = (newItems: Array<Record<string, unknown>>) => ({ new_items: newItems });

  it('maps old variation ids to new item ids', () => {
    const parsed = parseUptinReplacements(
      report([
        { variation_id: 111, new_item_id: 'MLB201' },
        { variation_id: '222', new_item_id: 'MLB202' },
      ]),
      'MLB100',
    );
    expect(parsed).toEqual({
      ok: true,
      replacements: new Map([
        ['111', 'MLB201'],
        ['222', 'MLB202'],
      ]),
      newIds: ['MLB201', 'MLB202'],
    });
  });

  it.each([
    ['a non-MLB destination', [{ variation_id: 1, new_item_id: 'X1' }]],
    ['a numeric destination', [{ variation_id: 1, new_item_id: 201 }]],
    ['the source itself', [{ variation_id: 1, new_item_id: 'MLB100' }]],
    [
      'a repeated old id',
      [
        { variation_id: 1, new_item_id: 'MLB1' },
        { variation_id: '1', new_item_id: 'MLB2' },
      ],
    ],
    [
      'a repeated new id',
      [
        { variation_id: 1, new_item_id: 'MLB1' },
        { variation_id: 2, new_item_id: 'MLB1' },
      ],
    ],
  ])('refuses %s', (_name, rows) => {
    expect(parseUptinReplacements(report(rows), 'MLB100')).toEqual({
      ok: false,
      recusa: { codigo: 'substituicoes-invalidas' },
    });
  });

  it('refuses an empty report as not ready, not as malformed', () => {
    expect(parseUptinReplacements(report([]), 'MLB100')).toEqual({
      ok: false,
      recusa: { codigo: 'sem-substituicoes' },
    });
  });
});

describe('destinoUptinConfirmado', () => {
  const ok: MlItem = {
    id: 'MLB201',
    seller_id: 42,
    family_id: '9000',
    family_name: 'Família',
    user_product_id: 'UP1',
    status: 'active',
    tags: [UPTIN_DESTINATION_TAG],
  };

  it('accepts a finished destination, with or without a family id', () => {
    expect(destinoUptinConfirmado(ok, 42)).toBeNull();
    expect(destinoUptinConfirmado({ ...ok, family_id: null }, 42)).toBeNull();
  });

  it('names the seller first, then the unconfirmed family', () => {
    expect(destinoUptinConfirmado(ok, 7)).toEqual({ codigo: 'vendedor-diferente' });
    for (const bad of [
      { family_name: null },
      { user_product_id: null },
      { status: null },
      { tags: [] },
      { tags: [UPTIN_DESTINATION_TAG, UPTIN_PENDING_TAG] },
      { family_id: 'abc' },
    ]) {
      expect(destinoUptinConfirmado({ ...ok, ...bad } as MlItem, 42)).toEqual({
        codigo: 'destino-nao-confirmado',
        itemId: 'MLB201',
      });
    }
  });
});

describe('agruparPorFamilia', () => {
  it('groups by family_id and falls back to the member id', () => {
    const items = new Map<string, MlItem>([
      ['MLB1', { id: 'MLB1', family_id: '9' }],
      ['MLB2', { id: 'MLB2', family_id: 9 }],
      ['MLB3', { id: 'MLB3', family_id: null }],
    ]);
    const families = agruparPorFamilia(
      [
        { id: '1', produtoId: 'a', linkDocId: 'la' },
        { id: '2', produtoId: 'b', linkDocId: 'lb' },
        { id: '3', produtoId: 'c', linkDocId: 'lc' },
      ],
      new Map([
        ['1', 'MLB1'],
        ['2', 'MLB2'],
        ['3', 'MLB3'],
      ]),
      items,
    );
    expect([...families.keys()]).toEqual(['9', 'MLB3']);
    expect(families.get('9')!.map(({ row }) => row.produtoId)).toEqual(['a', 'b']);
  });
});

describe('link decisions', () => {
  it('a family link is adoptable only alone, under the produto, as User Products', () => {
    expect(familiaEmOutroAnuncio([], 'base')).toBe(false);
    expect(familiaEmOutroAnuncio([{ produtoId: 'base', isUserProductModel: true }], 'base')).toBe(
      false,
    );
    expect(familiaEmOutroAnuncio([{ produtoId: 'other', isUserProductModel: true }], 'base')).toBe(
      true,
    );
    expect(familiaEmOutroAnuncio([{ produtoId: 'base', isUserProductModel: false }], 'base')).toBe(
      true,
    );
    expect(
      familiaEmOutroAnuncio(
        [
          { produtoId: 'base', isUserProductModel: true },
          { produtoId: 'base', isUserProductModel: true },
        ],
        'base',
      ),
    ).toBe(true);
  });

  it('a member link is adoptable only inside the family it joins, on its own child', () => {
    const fam = 'produtos/base/produtoMercadoLivre/f';
    const memberPath = 'produtos/left/variacaoMercadoLivre/m';
    const base = {
      existingPaths: new Set([memberPath]),
      allMembers: [{ path: memberPath, produtoId: 'left' }],
      produtoId: 'left',
      integracaoId: conta,
    };
    const match = { path: memberPath, produtoId: 'left', contaOuterRef: 'integracao/conta' };
    expect(membroIncompativel({ ...base, matches: [match] })).toBe(false);
    expect(membroIncompativel({ ...base, matches: [], allMembers: [] })).toBe(false);
    expect(membroIncompativel({ ...base, matches: [match, match] })).toBe(true);
    expect(membroIncompativel({ ...base, matches: [{ ...match, produtoId: 'right' }] })).toBe(true);
    expect(
      membroIncompativel({ ...base, matches: [{ ...match, contaOuterRef: 'integracao/outra' }] }),
    ).toBe(true);
    expect(membroIncompativel({ ...base, existingPaths: new Set([fam]), matches: [match] })).toBe(
      true,
    );
    // The child already holds ANOTHER member of the family.
    expect(
      membroIncompativel({
        ...base,
        matches: [],
        allMembers: [{ path: 'produtos/left/variacaoMercadoLivre/outro', produtoId: 'left' }],
      }),
    ).toBe(true);
  });
});

describe('link builders', () => {
  const member: MlItem = {
    id: 'MLB201',
    user_product_id: 'UP1',
    status: 'active',
    category_id: 'MLB1000',
    attributes: [{ id: 'SELLER_SKU', value_name: 'sku-novo' }],
    attribute_combinations: [{ id: 'COLOR', value_name: 'Azul' }],
  };

  it('a member link keeps operator fields and takes the provider identity on top', () => {
    const data = montarVinculoMembroUptin({
      old: { id: 111, sku: 'sku-velho', nota: 'do operador', estado: 'E' },
      existente: undefined,
      member,
      integracaoId: conta,
      parentPath: 'produtos/base/produtoMercadoLivre/f',
      produtoId: 'left',
      moderacoes: undefined,
    });
    expect(data).toMatchObject({
      nota: 'do operador',
      id: null,
      itemId: 'MLB201',
      userProductId: 'UP1',
      sku: 'sku-novo',
      produtoMercadoLivreOuterRef: toOuterRef('produtos/base/produtoMercadoLivre/f'),
      produtoVariacaoOuterRef: toOuterRef('produtos/left'),
      estado: null,
      moderacoes: null,
    });
  });

  it('an existing member link wins over the old variation link it replaces', () => {
    // Fields neither the provider nor the identity overwrites: the existing
    // member's value is the newer truth, the old link's only a fallback.
    const data = montarVinculoMembroUptin({
      old: { nota: 'do-antigo', dadosFiscaisEstado: 'erro', soNoAntigo: 1 },
      existente: { nota: 'do-membro', dadosFiscaisEstado: 'ok' },
      member,
      integracaoId: conta,
      parentPath: 'produtos/base/produtoMercadoLivre/f',
      produtoId: 'left',
      moderacoes: undefined,
    });
    expect(data).toMatchObject({ nota: 'do-membro', dadosFiscaisEstado: 'ok', soNoAntigo: 1 });
  });

  it('an existing family link wins over the source link it replaces', () => {
    const built = montarVinculoFamiliaUptin({
      raw: { descricao: 'da-origem', crossdocking: 2, soNaOrigem: true },
      existente: { descricao: 'da-familia', crossdocking: 5 },
      integracaoId: conta,
      familyId: '9000',
      familyName: 'Família',
      facts: [{ status: 'active' }],
      dividida: false,
      now: 5,
    });
    expect(built.ok && built.data).toMatchObject({
      descricao: 'da-familia',
      crossdocking: 5,
      soNaOrigem: true,
    });
  });

  it('a family link folds its members and refuses when the fold cannot conclude', () => {
    const facts = [{ status: 'active' }, { status: 'paused' }];
    const built = montarVinculoFamiliaUptin({
      raw: { id: 'MLB100', descricao: 'Texto', category_id: 'MLB999' },
      existente: undefined,
      integracaoId: conta,
      familyId: '9000',
      familyName: 'Família',
      facts,
      dividida: true,
      now: 5,
    });
    expect(built).toMatchObject({
      ok: true,
      data: {
        descricao: 'Texto',
        id: '9000',
        title: 'Família',
        isUserProductModel: true,
        uptinSomenteMembros: true,
        status: 'active',
        ultimaModificacao: 5,
      },
    });
    const nada = montarVinculoFamiliaUptin({
      raw: {},
      existente: undefined,
      integracaoId: conta,
      familyId: '9000',
      familyName: 'Família',
      facts: [],
      dividida: false,
      now: 5,
    });
    expect(nada).toEqual({ ok: false, recusa: { codigo: 'familia-sem-estado', familyId: '9000' } });
  });

  it('the receipt is completed and keeps an existing claim', () => {
    expect(
      montarReciboUptinConcluido({
        produtoId: 'base',
        linkDocId: 'old',
        sellerUserId: 42,
        claim: { attempt: 'a1', claimedAt: 3 },
        now: 9,
      }),
    ).toMatchObject({ attempt: 'a1', claimedAt: 3, completed: true, dispatching: true });
    expect(
      montarReciboUptinConcluido({
        produtoId: 'base',
        linkDocId: 'old',
        sellerUserId: 42,
        claim: null,
        now: 9,
      }),
    ).toMatchObject({ attempt: '', claimedAt: 9, completed: true, variations: [] });
  });

  it('names the family link doc like the handler', () => {
    expect(idDocFamiliaUptin('9000')).toBe('1000000000000000009000');
  });

  it('every refusal has operator text', () => {
    expect(mensagemUptin({ codigo: 'conflito-membro', itemId: 'MLB1' })).toBe(
      'Conflito no vínculo da variação MLB1.',
    );
  });
});
