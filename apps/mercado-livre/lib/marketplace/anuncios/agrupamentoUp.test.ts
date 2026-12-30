import { describe, expect, it, vi } from 'vitest';
import {
  MercadoLivreHttpError,
  type MercadoLivreApi,
  USER_PRODUCT_GROUPING_FLOOR,
  attrColor,
  attrSku,
  attrSkuPai,
  groupingFromFamily,
} from '@delfrance/integrations-mercado-livre';
import { mesmoValorDeAtributoMl } from '@delfrance/schemas/mercado-livre';

import {
  type DivergenciaAgrupamento,
  type MembroParaAtualizar,
  divergenciasDoMembro,
  mensagensDeDivergencia,
  mesmoValorDeEixo,
  prepararAgrupamento,
} from './agrupamentoUp';

/**
 * The 21/12/2026 pre-flight. `mesmoValorDeAtributoMl` is a FOLD — its `true`
 * lets an attribute be dropped from the PUT as "unchanged" — so it is pinned from
 * both sides: what must come out equal, and the near-misses that must not
 * (root `CLAUDE.md`, #1372: a fold that collapses a real edit loses it in silence).
 */
describe('mesmoValorDeAtributoMl', () => {
  it.each([
    ['same name', { value_name: 'Azul' }, { value_name: 'Azul' }],
    ['ML canonicalised the capitalisation', { value_name: 'azul' }, { value_name: 'Azul' }],
    [
      'surrounding / inner whitespace',
      { value_name: ' Azul  Marinho ' },
      { value_name: 'Azul Marinho' },
    ],
    [
      'same value_id, names aside',
      { value_id: '52028', value_name: 'azul' },
      { value_id: '52028', value_name: 'Azul' },
    ],
    [
      'ERP sends a name, ML holds id + that name',
      { value_name: 'M' },
      { value_id: '3189140', value_name: 'M' },
    ],
    [
      'N/A on both sides',
      { value_id: '-1', value_name: null },
      { value_id: '-1', value_name: 'N/A' },
    ],
    ['nothing on either side', { value_id: null, value_name: null }, undefined],
  ])('EQUAL pair: %s', (_l, enviado, atual) => {
    expect(mesmoValorDeAtributoMl(enviado, atual)).toBe(true);
  });

  it.each([
    ['a longer value', { value_name: 'Azul' }, { value_name: 'Azul Marinho' }],
    ['accents are NOT folded', { value_name: 'Pessego' }, { value_name: 'Pêssego' }],
    ['sizes', { value_name: 'P' }, { value_name: 'PP' }],
    ['a hyphen — on a modelo it can be the edit', { value_name: 'X 1' }, { value_name: 'X-1' }],
    ['a decimal', { value_name: '38' }, { value_name: '38,5' }],
    ['a leading zero', { value_name: '01' }, { value_name: '1' }],
    [
      'two ids read alike',
      { value_id: '52028', value_name: 'Azul' },
      { value_id: '99', value_name: 'Azul' },
    ],
    ['ML holds nothing (an ADD)', { value_name: 'Azul' }, undefined],
    ['ML holds an attribute with no value', { value_name: 'Azul' }, { value_name: null }],
    // An id on ONE side with no name on the other has nothing to compare — both
    // names folding to null must not read as "same value" (Codex, #2520).
    ['an id-only ERP value, ML holds nothing', { value_id: '52028', value_name: null }, undefined],
    ["the editor's N/A, ML holds nothing", { value_id: '-1', value_name: null }, undefined],
    [
      "the editor's N/A, ML holds the attribute with no value",
      { value_id: '-1', value_name: null },
      { value_id: null, value_name: null },
    ],
    [
      'an id-only ERP value, ML holds a name only',
      { value_id: '52028', value_name: null },
      { value_name: 'Azul' },
    ],
    [
      'a named ERP value, ML holds an id only',
      { value_name: 'Azul' },
      { value_id: '52028', value_name: null },
    ],
  ])('⚠️ NEAR-MISS stays DISTINCT: %s', (_l, enviado, atual) => {
    expect(mesmoValorDeAtributoMl(enviado, atual)).toBe(false);
  });
});

describe('mesmoValorDeEixo', () => {
  it.each([
    [
      'the live refusal: ML respelled the colour and gave it an id',
      { value_name: 'Azul Marinho' },
      { value_id: '283161', value_name: 'Azul-marinho' },
    ],
    ['the final vowel', { value_name: 'Branca' }, { value_id: '52055', value_name: 'Branco' }],
    ['what the strict rule accepts', { value_name: 'azul' }, { value_name: 'Azul' }],
  ])('EQUAL pair: %s', (_l, enviado, atual) => {
    expect(mesmoValorDeEixo(enviado, atual)).toBe(true);
  });

  it.each([
    ['a longer value', { value_name: 'Azul' }, { value_name: 'Azul-marinho' }],
    ['another colour', { value_name: 'Azul Marinho' }, { value_name: 'Azul-claro' }],
    ['sizes', { value_name: 'P' }, { value_name: 'PP' }],
    ['a decimal', { value_name: '38' }, { value_name: '38,5' }],
    ['accents', { value_name: 'Pessego' }, { value_name: 'Pêssego' }],
    [
      'two ids, however alike the names',
      { value_id: '1', value_name: 'Azul Marinho' },
      { value_id: '283161', value_name: 'Azul-marinho' },
    ],
    ['ML holds nothing', { value_name: 'Azul Marinho' }, undefined],
    ['ML holds an id only', { value_name: 'Azul Marinho' }, { value_id: '283161' }],
  ])('⚠️ NEAR-MISS stays DISTINCT: %s', (_l, enviado, atual) => {
    expect(mesmoValorDeEixo(enviado, atual)).toBe(false);
  });
});

describe('divergenciasDoMembro', () => {
  const grouping = groupingFromFamily({
    attributes: [{ id: 'BRAND', hierarchy: 'PARENT_PK' }],
    child_attributes_ids: ['COLOR'],
    custom_attributes_names: ['Código de referência'],
  });
  const membro: MembroParaAtualizar = {
    produtoId: 'child-1',
    itemId: 'MLB1',
    pretendidos: [
      { id: 'BRAND', value_name: 'Del' },
      { id: 'MATERIAL', value_name: 'Algodão' },
      attrSku('SKU-1-M'),
      attrSkuPai('SKU-1'),
      attrColor('Azul'),
    ],
    eixos: [attrColor('Azul')],
  };
  const mlIgual = [
    { id: 'BRAND', name: 'Marca', value_id: '9', value_name: 'Del' },
    { id: 'MATERIAL', name: 'Material', value_name: 'Poliéster' },
    { id: 'SELLER_SKU', value_name: 'OUTRO' },
    { id: null, name: 'código de referência ', value_name: 'SKU-1' },
    { id: 'COLOR', name: 'Cor', value_name: 'Azul' },
  ];

  it('nothing diverges when ML holds every grouping value the ERP sends', () => {
    // MATERIAL and SELLER_SKU differ — but they are not grouping, so they are an
    // ordinary edit the PUT still carries, never a refusal.
    expect(divergenciasDoMembro(membro, mlIgual, grouping)).toEqual([]);
  });

  it('⚠️ the loose spelling is for AXES only — a hyphen in a marca or parent sku is an edit', () => {
    const grupo = { name: 'Estampa', value_name: 'Flor Azul' };
    const comHifen: MembroParaAtualizar = {
      ...membro,
      pretendidos: [
        { id: 'BRAND', value_name: 'Del France' },
        attrSkuPai('SKU 1'),
        attrColor('Azul Marinho'),
        grupo,
      ],
      eixos: [attrColor('Azul Marinho'), grupo],
    };
    const ml = [
      { id: 'BRAND', name: 'Marca', value_name: 'Del-France' },
      { id: null, name: 'Código de referência', value_name: 'SKU-1' },
      { id: 'COLOR', name: 'Cor', value_id: '283161', value_name: 'Azul-marinho' },
      { id: null, name: 'Estampa', value_name: 'Flor-azul' },
    ];
    expect(divergenciasDoMembro(comHifen, ml, grouping).map((d) => d.atributo)).toEqual([
      'Marca',
      'Código de referência',
    ]);
  });

  it('reports a PARENT_PK, a CHILD_PK and a custom that changed — by ML name', () => {
    const ml = [
      { id: 'BRAND', name: 'Marca', value_name: 'Outra' },
      { id: 'COLOR', name: 'Cor', value_name: 'Verde' },
      { id: null, name: 'Código de referência', value_name: 'SKU-VELHO' },
    ];
    expect(
      divergenciasDoMembro(membro, ml, grouping).map((d) => [d.atributo, d.valorMl, d.valorErp]),
    ).toEqual([
      ['Marca', 'Outra', 'Del'],
      ['Código de referência', 'SKU-VELHO', 'SKU-1'],
      ['Cor', 'Verde', 'Azul'],
    ]);
  });

  it('a custom matches ML only id-LESS — an ML attribute of the same name is not it', () => {
    const ml = [
      ...mlIgual.filter((a) => a.id != null),
      { id: 'REF', name: 'Código de referência', value_name: 'SKU-1' },
    ];
    expect(divergenciasDoMembro(membro, ml, grouping).map((d) => d.valorMl)).toEqual([null]);
  });

  it("⚠️ the editor's N/A on a grouping attribute ML lacks is an EDIT, shown as N/A", () => {
    // `attributeToMercadoLivre` turns the N/A choice into `value_id: '-1'` with no
    // name; ML holding no BRAND must not make that compare "unchanged" and be
    // stripped from the PUT in silence (Codex, #2520).
    const naMembro: MembroParaAtualizar = {
      ...membro,
      pretendidos: [{ id: 'BRAND', value_id: '-1', value_name: 'N/A' }],
    };
    const ml = mlIgual.filter((a) => a.id !== 'BRAND');
    expect(
      divergenciasDoMembro(naMembro, ml, grouping).map((d) => [d.atributo, d.valorMl, d.valorErp]),
    ).toEqual([['BRAND', null, 'N/A']]);
  });

  it('on the FLOOR, a PK the record would name is not compared — only customs and axes', () => {
    const ml = [{ id: 'BRAND', value_name: 'Outra' }, ...mlIgual.slice(1)];
    expect(divergenciasDoMembro(membro, ml, USER_PRODUCT_GROUPING_FLOOR)).toEqual([]);
  });
});

describe('mensagensDeDivergencia', () => {
  const d = (
    itemId: string,
    over: Partial<DivergenciaAgrupamento> = {},
  ): DivergenciaAgrupamento => ({
    produtoId: `p-${itemId}`,
    itemId,
    atributo: 'Marca',
    valorMl: 'Del',
    valorErp: 'Del France',
    ...over,
  });

  it('one line per distinct change, naming its listings, after the explanation', () => {
    const [cabecalho, ...linhas] = mensagensDeDivergencia([
      d('MLB1'),
      d('MLB2'),
      d('MLB1', { atributo: 'Cor', valorMl: null, valorErp: 'Azul' }),
    ]);
    expect(cabecalho).toMatch(/21\/12\/2026/);
    expect(cabecalho).toMatch(/Nenhum anúncio foi alterado/);
    expect(linhas).toEqual([
      'Marca: no Mercado Livre "Del", no ERP "Del France" (MLB1, MLB2)',
      'Cor: no Mercado Livre (sem valor), no ERP "Azul" (MLB1)',
    ]);
  });

  it('caps the listing ids per line', () => {
    const muitos = Array.from({ length: 8 }, (_, i) => d(`MLB${i + 1}`));
    expect(mensagensDeDivergencia(muitos)[1]).toBe(
      'Marca: no Mercado Livre "Del", no ERP "Del France" (MLB1, MLB2, MLB3, MLB4, MLB5 e mais 3)',
    );
  });
});

describe('prepararAgrupamento', () => {
  const membro = (itemId: string): MembroParaAtualizar => ({
    produtoId: `p-${itemId}`,
    itemId,
    pretendidos: [attrColor('Azul')],
    eixos: [attrColor('Azul')],
  });
  const FAMILIA = { attributes: [], child_attributes_ids: ['COLOR'], custom_attributes_names: [] };

  function api(
    familyIds: Record<string, string | null>,
    shape: { attributes?: unknown[]; attribute_combinations?: unknown[] } = {
      attributes: [{ id: 'COLOR', value_name: 'Azul' }],
    },
  ) {
    const mocks = {
      getItem: vi.fn(async (id: string) => ({
        id,
        family_id: familyIds[id] ?? null,
        ...shape,
      })),
      getUserProductFamilyDetail: vi.fn(async (_familyId: string) => FAMILIA),
    };
    return { api: mocks as unknown as MercadoLivreApi, mocks };
  }

  it('reads each família ONCE, and hands every member its classification', async () => {
    const { api: a, mocks } = api({ MLB1: '77', MLB2: '77', MLB3: '88' });

    const out = await prepararAgrupamento(a, [membro('MLB1'), membro('MLB2'), membro('MLB3')]);

    expect(mocks.getUserProductFamilyDetail.mock.calls.map((c) => c[0])).toEqual(['77', '88']);
    expect([...out.porItem.keys()]).toEqual(['MLB1', 'MLB2', 'MLB3']);
    expect(out.porItem.get('MLB1')?.childIds.has('COLOR')).toBe(true);
    expect(out.divergencias).toEqual([]);
  });

  it('⚠️ an axis ML holds only in the ROOT attribute_combinations is unchanged, not absent', async () => {
    // The User-Products shape the importer reads (`mapUpMemberToImport`): the
    // variation identity at the item root, nothing about it in `attributes`.
    const { api: a } = api(
      { MLB1: '77' },
      {
        attributes: [{ id: 'SELLER_SKU', value_name: 'SKU-1-AZ' }],
        attribute_combinations: [{ id: 'COLOR', name: 'Cor', value_name: 'Azul' }],
      },
    );
    const out = await prepararAgrupamento(a, [membro('MLB1')]);
    expect(out.divergencias).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a changed axis held only in attribute_combinations is still refused', async () => {
    const { api: a } = api(
      { MLB1: '77' },
      {
        attributes: [],
        attribute_combinations: [{ id: 'COLOR', name: 'Cor', value_name: 'Verde' }],
      },
    );
    const out = await prepararAgrupamento(a, [membro('MLB1')]);
    expect(out.divergencias.map((d) => [d.atributo, d.valorMl, d.valorErp])).toEqual([
      ['Cor', 'Verde', 'Azul'],
    ]);
  });

  it('an axis in BOTH arrays is judged against the combination — the variation identity', async () => {
    const { api: a } = api(
      { MLB1: '77' },
      {
        attributes: [{ id: 'COLOR', value_name: 'Verde' }],
        attribute_combinations: [{ id: 'COLOR', name: 'Cor', value_name: 'Azul' }],
      },
    );
    const out = await prepararAgrupamento(a, [membro('MLB1')]);
    expect(out.divergencias).toEqual([]);
  });

  it('a member with no family_id gets the FLOOR, without a família read', async () => {
    const { api: a, mocks } = api({ MLB1: null });
    const out = await prepararAgrupamento(a, [membro('MLB1')]);
    expect(mocks.getUserProductFamilyDetail).not.toHaveBeenCalled();
    expect(out.porItem.get('MLB1')).toBe(USER_PRODUCT_GROUPING_FLOOR);
  });

  it('a failed read PROPAGATES — it is not "no grouping"', async () => {
    const { api: a, mocks } = api({ MLB1: '77' });
    mocks.getUserProductFamilyDetail.mockRejectedValueOnce(
      new MercadoLivreHttpError('ML 500', 500, null),
    );
    await expect(prepararAgrupamento(a, [membro('MLB1')])).rejects.toBeInstanceOf(
      MercadoLivreHttpError,
    );
  });

  it('no member to update ⇒ no ML call at all', async () => {
    const { api: a, mocks } = api({});
    const out = await prepararAgrupamento(a, []);
    expect(mocks.getItem).not.toHaveBeenCalled();
    expect(out.divergencias).toEqual([]);
  });
});
