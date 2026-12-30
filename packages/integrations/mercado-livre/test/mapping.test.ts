import { describe, expect, it } from 'vitest';
import { ESTADO_PUBLICACAO_ML } from '@delfrance/schemas';
import {
  ML_ATTR_SKU_PAI_NOME,
  ML_PRODUTO_DERIVED_ATTRIBUTE_IDS,
  ML_PRODUTO_HERDADO_ATTRIBUTE_IDS,
  attrBrand,
  attrColor,
  attrNA,
  attrPackageDimensions,
  attrSize,
  attrSizeGridId,
  attrSizeGridRowId,
  attrSku,
  attrSkuPai,
  attrWeightKg,
  attributeToMercadoLivre,
} from '../src/mapping/attributes';
import {
  buildItemPayload,
  buildUserProductItemPayload,
  estadoFromMlStatus,
  userProductMemberAttributes,
  userProductMemberInputs,
} from '../src/mapping/itemPayload';
import {
  ML_ATTR_ITEM_CONDITION,
  USER_PRODUCT_GROUPING_FLOOR,
  groupingFromFamily,
  isGroupingAttribute,
} from '../src/mapping/userProductGrouping';
import {
  attributesFromItem,
  skuFromAttributes,
  skuPaiFromAttributes,
} from '../src/mapping/importItem';

describe('attributeToMercadoLivre', () => {
  it('emits value_name with the unit appended and keeps unit_id', () => {
    expect(attributeToMercadoLivre({ id: 'X', value_name: '55', unit_id: 'cm' })).toEqual({
      id: 'X',
      value_name: '55 cm',
      unit_id: 'cm',
    });
  });

  it('N/A (value_id -1) nulls value_name and drops the unit', () => {
    expect(attributeToMercadoLivre({ ...attrNA('GTIN'), unit_id: 'cm' })).toEqual({
      id: 'GTIN',
      value_id: '-1',
      value_name: null,
    });
  });

  it('weight and dimension factories embed the units (old wire parity)', () => {
    expect(attrWeightKg(0.5)).toEqual({ id: 'WEIGHT', name: 'Peso', value_name: '0.5 kg' });
    expect(
      attrPackageDimensions({ alturaCm: 10, larguraCm: 20, profundidadeCm: 30, pesoG: 500 }),
    ).toEqual([
      { id: 'SELLER_PACKAGE_HEIGHT', value_name: '10 cm' },
      { id: 'SELLER_PACKAGE_LENGTH', value_name: '20 cm' },
      { id: 'SELLER_PACKAGE_WIDTH', value_name: '30 cm' },
      { id: 'SELLER_PACKAGE_WEIGHT', value_name: '500 g' },
    ]);
  });

  // The axis crossing is legacy parity (`models.dart:2135`) and stays: ML
  // re-sorts the three for display and bills the volume, which a permutation
  // leaves alone. Pinned so nobody "fixes" it into a silent wire change.
  it('keeps the legacy axis crossing — LENGTH←largura, WIDTH←profundidade', () => {
    const [, length, width] = attrPackageDimensions({
      alturaCm: 1,
      larguraCm: 2,
      profundidadeCm: 3,
      pesoG: 1,
    });
    expect(length).toEqual({ id: 'SELLER_PACKAGE_LENGTH', value_name: '2 cm' });
    expect(width).toEqual({ id: 'SELLER_PACKAGE_WIDTH', value_name: '3 cm' });
  });
});

describe('ML_ATTR_SKU_PAI_NOME (#1400)', () => {
  it('is PINNED to the exact published string', () => {
    // ⚠️ This is the only assertion in the suite that would notice a rename.
    // Every other test — and all production code — goes through the constant, so
    // changing its value is invisible everywhere else.
    //
    // It must not change, because a custom attribute contributes its NAME to
    // ML's family-id hash: renaming it moves every member of every família that
    // carries it into a DIFFERENT família, which ML reports as
    // `family_id.collision` and which no later publish repairs. It is sent for
    // every new família with no flag, so this value is live on real listings.
    //
    // ⚠️ It reads as ordinary Brazilian retail phrasing because a custom
    // characteristic COULD be shown to buyers. Measured 2026-09-03 on
    // `MLB5183026663`: ML does not render it (nor `SELLER_SKU`, which rides the
    // same array) — but that is one listing in one category, so the wording
    // stays buyer-safe rather than naming the internal field it carries.
    expect(ML_ATTR_SKU_PAI_NOME).toBe('Código de referência');
  });

  it('an ID-BEARING attribute is never ours, whatever it is called', () => {
    // ⚠️ The safety property, and the inverse of what this file used to pin.
    // `skuPaiFromAttributes` matches id-LESS only, licensed by the wire
    // observation above — so a real ML attribute cannot be mistaken for the
    // characteristic even when its display name is identical.
    const foreign = {
      id: 'REFERENCE_CODE',
      name: ML_ATTR_SKU_PAI_NOME,
      value_name: 'XYZ-123',
    };
    // 1. NOT read as the parent sku.
    expect(skuPaiFromAttributes([foreign])).toBeNull();
    // 2. …and it still reaches the link doc, so it keeps being republished.
    //    Both halves used to go the other way, and the second reached SIMPLE
    //    items too — which never send this characteristic at all.
    expect(attributesFromItem([foreign])).toHaveLength(1);
    expect(attributesFromItem([foreign])[0]).toMatchObject({
      id: 'REFERENCE_CODE',
      value_name: 'XYZ-123',
    });
  });

  it('reads the real wire shape ML returned, and keeps it apart from SELLER_SKU', () => {
    // Verbatim from `GET /items/MLB5183026663` (2026-09-03) — the two carry the
    // SAME value on a família of one, so this also pins that they stay distinct
    // readings rather than one shadowing the other.
    const wire = [
      { id: null, name: ML_ATTR_SKU_PAI_NOME, value_name: 'pratocoracao123' },
      { id: 'SELLER_SKU', name: 'SKU', value_name: 'pratocoracao123' },
    ];
    expect(skuPaiFromAttributes(wire)).toBe('pratocoracao123');
    expect(skuFromAttributes(wire)).toBe('pratocoracao123');
    // Neither is stored on the link: SELLER_SKU is a DERIVED id, and the
    // characteristic is id-less so the id filter drops it.
    expect(attributesFromItem(wire)).toEqual([]);
  });
});

describe('ML_PRODUTO_DERIVED_ATTRIBUTE_IDS', () => {
  // The anti-drift anchor. The editor withholds exactly these ids, publish
  // strips exactly these from the write-back and import strips them off the
  // link — three surfaces that used to hold independent literals and DID
  // disagree (`PACKAGE_*` against `SELLER_PACKAGE_*`).
  it('names every id the produto-derived factories emit', () => {
    const emitted = [
      attrSku('SKU-1'),
      attrWeightKg(0.5),
      ...attrPackageDimensions({ alturaCm: 1, larguraCm: 1, profundidadeCm: 1, pesoG: 1 }),
    ].map((a) => a.id!);

    expect([...emitted].sort()).toEqual([...ML_PRODUTO_DERIVED_ATTRIBUTE_IDS].sort());
  });

  // Membership is "the produto owns it", not "a factory emits it". These four
  // come from the grupo de variações and the tabela de medidas, are withheld by
  // their own rules, and `SIZE_GRID_ID` in particular must survive on the link
  // doc — it is where the chart binding lives between publishes.
  it('excludes the variation- and size-chart-owned factories', () => {
    for (const attr of [
      attrSize('M'),
      attrColor('Preto'),
      attrSizeGridId('grid-1'),
      attrSizeGridRowId('row-1'),
    ]) {
      expect(ML_PRODUTO_DERIVED_ATTRIBUTE_IDS).not.toContain(attr.id);
    }
  });

  // The read-only spelling is a DIFFERENT ML attribute (factory packaging data
  // a seller cannot write). Folding the two lists together is the mistake this
  // set exists to prevent.
  it('carries the seller-writable spelling, never the read-only PACKAGE_* one', () => {
    for (const axis of ['HEIGHT', 'LENGTH', 'WIDTH', 'WEIGHT']) {
      expect(ML_PRODUTO_DERIVED_ATTRIBUTE_IDS).toContain(`SELLER_PACKAGE_${axis}`);
      expect(ML_PRODUTO_DERIVED_ATTRIBUTE_IDS).not.toContain(`PACKAGE_${axis}`);
    }
  });
});

describe('buildItemPayload — create (legacy seller, no variations)', () => {
  const base = {
    isUpdate: false,
    isUserProductSeller: false,
    title: 'Camiseta Básica',
    condition: 'new' as const,
    sellerCustomField: 'link-doc-1',
    categoryId: 'MLB31447',
    listingTypeId: 'gold_special',
    price: 79.9,
    availableQuantity: 12,
    pictures: [{ id: 'IMG1' }, { id: 'IMG2' }],
    attributes: [attrSku('SKU-1'), attrWeightKg(0.3)],
  };

  it('emits the full create body (buy_it_now/BRL/MLB + seller_custom_field)', () => {
    const data = buildItemPayload(base);
    expect(data).toMatchObject({
      title: 'Camiseta Básica',
      category_id: 'MLB31447',
      currency_id: 'BRL',
      condition: 'new',
      site_id: 'MLB',
      buying_mode: 'buy_it_now',
      listing_type_id: 'gold_special',
      seller_custom_field: 'link-doc-1',
      price: 79.9,
      available_quantity: 12,
      pictures: [{ id: 'IMG1' }, { id: 'IMG2' }],
    });
    expect(data.status).toBeUndefined();
    expect(data.family_name).toBeUndefined();
    expect(data.variations).toBeUndefined();
    // NOTE: `name` ('Peso') is stored on the link doc but never sent to the
    // API — the old toMercadoLivre() transform omits it.
    expect(data.attributes).toEqual([
      { id: 'SELLER_SKU', value_name: 'SKU-1' },
      { id: 'WEIGHT', value_name: '0.3 kg' },
    ]);
  });

  it('update mode drops the create-only fields and reactivates', () => {
    const data = buildItemPayload({ ...base, isUpdate: true });
    expect(data.status).toBe('active');
    expect(data.category_id).toBeUndefined();
    expect(data.currency_id).toBeUndefined();
    expect(data.site_id).toBeUndefined();
    expect(data.buying_mode).toBeUndefined();
    expect(data.seller_custom_field).toBeUndefined();
    // #799 bug 2: the item-root price is CREATE-only. Both legacy publish call
    // sites strip it on update (exportarProdutos.dart:586 legacy, :466 UP); a
    // price CHANGE is a dedicated PUT /items/{id} in precoSync, never a publish.
    expect(data.price).toBeUndefined();
    // Quantity is different — it only moves down when there ARE variations.
    expect(data.available_quantity).toBe(12);
  });
});

describe('buildItemPayload — legacy variations', () => {
  const base = {
    isUpdate: false,
    isUserProductSeller: false,
    title: 'Camiseta',
    condition: 'new' as const,
    sellerCustomField: 'link-doc-1',
    categoryId: 'MLB31447',
    price: 50,
    availableQuantity: 99, // must be moved down to the variations
    pictures: [{ id: 'PARENT-IMG' }],
    attributes: [attrSku('SKU-PAI'), attrColor('Preto')], // COLOR collides with a combination
    variations: [
      {
        produtoId: 'prod-var-1',
        order: 1,
        availableQuantity: 5,
        attributeCombinations: [attrColor('Preto')],
        attributes: [attrSku('SKU-1')],
      },
      {
        mlVariationId: 987,
        produtoId: 'prod-var-2',
        order: 2,
        availableQuantity: 7,
        pictureIds: ['VAR-IMG'],
        attributeCombinations: [attrColor('Branco')],
        attributes: [attrSku('SKU-2')],
      },
    ],
  };

  it('moves quantity down, inherits parent pictures, prunes combination ids AND the parent SKU', () => {
    const data = buildItemPayload(base);
    expect(data.available_quantity).toBeUndefined();
    // #799 bug 2: a CREATE with variations carries no item-root price either
    // (models.dart:1530, guarded by the `update = id == null` misnomer).
    expect(data.price).toBeUndefined();
    // COLOR pruned as a combination id; SELLER_SKU pruned because each variation
    // carries its own and the combination prune can never reach it (#799 bug 3,
    // models.dart:1508-1515). Nothing survives at the parent here.
    expect(data.attributes).toEqual([]);

    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations).toHaveLength(2);
    expect(variations[0]).toMatchObject({
      seller_custom_field: 'prod-var-1',
      available_quantity: 5,
      price: 50,
      picture_ids: ['PARENT-IMG'], // inherited
      attribute_combinations: [{ id: 'COLOR', value_name: 'Preto' }],
      attributes: [{ id: 'SELLER_SKU', value_name: 'SKU-1' }],
    });
    // #799 bug 1: `_order` is an internal sort key the legacy deletes before
    // sending (models.dart:1394). We leaked produto.ordem into it.
    expect(variations[0]!._order).toBeUndefined();
    expect(variations[0]!.id).toBeUndefined(); // create → no ML variation id
    expect(variations[1]).toMatchObject({
      seller_custom_field: 'prod-var-2',
      picture_ids: ['VAR-IMG'], // own pictures win
    });
    expect(variations[1]!._order).toBeUndefined();
    expect(variations[1]!.id).toBeUndefined(); // id only rides on update
  });

  it('sends an id-less custom characteristic by name (#797 E8)', () => {
    // ML identifies an attribute outside its taxonomy by `name`; the old port
    // invented `{ id: 'SABOR' }`. An id-less combination also has no parent
    // attribute it could collide with, so the prune must not choke on it.
    const data = buildItemPayload({
      ...base,
      variations: [
        {
          ...base.variations[0]!,
          attributeCombinations: [{ name: 'Sabor', value_name: 'Baunilha' }],
        },
      ],
    });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations[0]!.attribute_combinations).toEqual([
      { name: 'Sabor', value_name: 'Baunilha' },
    ]);
    // the parent keeps COLOR: no combination claims that id any more
    expect(data.attributes).toEqual([{ id: 'COLOR', value_name: 'Preto' }]);
  });

  it('keeps a non-SKU parent attribute that no variation claims', () => {
    const data = buildItemPayload({
      ...base,
      attributes: [attrSku('SKU-PAI'), attrColor('Preto'), attrWeightKg(0.3)],
    });
    expect(data.attributes).toEqual([{ id: 'WEIGHT', value_name: '0.3 kg' }]);
  });

  it('sorts the emitted variations by order', () => {
    const data = buildItemPayload({
      ...base,
      variations: [
        { ...base.variations[1]!, produtoId: 'segundo', order: 9 },
        { ...base.variations[0]!, produtoId: 'primeiro', order: 3 },
      ],
    });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations.map((v) => v.seller_custom_field)).toEqual(['primeiro', 'segundo']);
  });

  it('sorts an absent order first, matching the legacy `?? 0`', () => {
    const data = buildItemPayload({
      ...base,
      variations: [
        { ...base.variations[0]!, produtoId: 'com-ordem', order: 5 },
        { ...base.variations[1]!, produtoId: 'sem-ordem', order: null },
      ],
    });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations.map((v) => v.seller_custom_field)).toEqual(['sem-ordem', 'com-ordem']);
  });

  it('an update sends no combination for a variation ML already has, only for an added one', () => {
    const data = buildItemPayload({ ...base, isUpdate: true, precoDoAnuncio: 72.5 });
    const [nova, publicada] = data.variations as Array<Record<string, unknown>>;
    expect(nova).not.toHaveProperty('id');
    expect(nova!.attribute_combinations).toEqual([{ id: 'COLOR', value_name: 'Preto' }]);
    expect(publicada!.id).toBe(987);
    expect(publicada).not.toHaveProperty('attribute_combinations');
    // Everything else still rides, and nothing is left out of the array.
    expect(publicada).toMatchObject({
      available_quantity: 7,
      picture_ids: ['VAR-IMG'],
      attributes: [{ id: 'SELLER_SKU', value_name: 'SKU-2' }],
    });
  });

  it('a combination that is not sent still prunes the overlapping parent attribute', () => {
    const data = buildItemPayload({
      ...base,
      isUpdate: true,
      attributes: [attrColor('Branco'), attrWeightKg(0.3)],
      variations: [base.variations[1]!],
    });
    expect(data.attributes).toEqual([{ id: 'WEIGHT', value_name: '0.3 kg' }]);
  });

  it('an update never reprices a variation ML already has', () => {
    const data = buildItemPayload({ ...base, isUpdate: true, precoDoAnuncio: 72.5 });
    expect(data).not.toHaveProperty('price');
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations[1]!.id).toBe(987);
    expect(variations[1]).not.toHaveProperty('price');
  });

  it("an update prices an ADDED variation at the listing's live price, never the ERP's", () => {
    const data = buildItemPayload({ ...base, isUpdate: true, precoDoAnuncio: 72.5 });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations[0]!.id).toBeUndefined(); // never published
    expect(variations[0]).toMatchObject({ price: 72.5 }); // base.price is 50
  });

  it('an update with no live price sends none, so nothing falls back to the ERP price', () => {
    const data = buildItemPayload({ ...base, isUpdate: true });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations.every((v) => !('price' in v))).toBe(true);
  });

  it('a create ignores the live price and sends the ERP one', () => {
    const data = buildItemPayload({ ...base, isUpdate: false, precoDoAnuncio: 72.5 });
    const variations = data.variations as Array<Record<string, unknown>>;
    expect(variations.map((v) => v.price)).toEqual([50, 50]);
  });
});

describe('buildItemPayload — User Products seller', () => {
  it('sends family_name and NO variations array content', () => {
    // ⚠️ This pins the MAPPER, not a supported outcome. Handing this builder a
    // User-Products seller together with children collapses a whole listing
    // family into one variation-less item — which is why `publishProduto`
    // refuses that combination outright before it ever gets here (#798; see
    // `publish.test.ts` → "User-Products model resolution"). Under UP each
    // variation is its own ML item, so a family is published by calling this
    // once PER MEMBER, never once with a variations array.
    const data = buildItemPayload({
      isUpdate: false,
      isUserProductSeller: true,
      title: 'Camiseta UP',
      condition: 'new',
      sellerCustomField: 'link-doc-9',
      categoryId: 'MLB31447',
      price: 30,
      availableQuantity: 3,
      variations: [
        {
          produtoId: 'ignored',
          availableQuantity: 1,
          attributeCombinations: [attrColor('Azul')],
        },
      ],
    });
    expect(data.family_name).toBe('Camiseta UP');
    expect(data.title).toBeUndefined();
    expect(data.variations).toBeUndefined();
    expect(data.available_quantity).toBe(3);
  });

  it('an UPDATE sends NO name field — neither family_name nor title', () => {
    // The single-item half of User Products: a UP produto with no children
    // republishes through here, and `family_name` on that PUT is the
    // `ML 400 BODY_INVALID_FIELDS / The field family name is invalid` that made
    // every republish fail. `buildUserProductItemPayload` (the family half) has
    // always stripped it; this is the same rule on the same model.
    const data = buildItemPayload({
      isUpdate: true,
      isUserProductSeller: true,
      title: 'Camiseta UP',
      condition: 'new',
      sellerCustomField: 'link-doc-9',
      categoryId: 'MLB31447',
      price: 30,
      availableQuantity: 3,
      attributes: [attrSku('SKU-UP')],
      pictures: [{ id: 'IMG1' }],
    });

    expect(data.family_name).toBeUndefined();
    // Not a fallback either: ML derives the title from `family_name` + the
    // attributes, so writing one is its own bad request.
    expect(data.title).toBeUndefined();
    // ...while everything an edit exists to change still goes out.
    expect(data.status).toBe('active');
    expect(data.available_quantity).toBe(3);
    expect(data.attributes).toEqual([{ id: 'SELLER_SKU', value_name: 'SKU-UP' }]);
    expect(data.pictures).toEqual([{ id: 'IMG1' }]);
  });
});

describe('buildUserProductItemPayload', () => {
  const member = {
    produtoId: 'child-1',
    availableQuantity: 4,
    attributeCombinations: [attrColor('Azul')],
    attributes: [attrSku('SKU-M')],
  };
  const base = {
    familyName: 'Camiseta Básica',
    condition: 'new' as const,
    categoryId: 'MLB31447',
    listingTypeId: 'gold_special',
    price: 79.9,
    attributes: [attrSku('SKU-PAI'), attrWeightKg(0.3)],
    pictures: [{ id: 'PIC-PAI' }],
    member,
    // Ignored on a create; an update without it throws (21/12/2026 — see the
    // grouping describe below).
    grouping: USER_PRODUCT_GROUPING_FLOOR,
  };

  it('a CREATE carries family_name, the create-only fields and the price', () => {
    const data = buildUserProductItemPayload({ ...base, isUpdate: false });
    expect(data).toMatchObject({
      family_name: 'Camiseta Básica',
      category_id: 'MLB31447',
      condition: 'new',
      site_id: 'MLB',
      buying_mode: 'buy_it_now',
      listing_type_id: 'gold_special',
      currency_id: 'BRL',
      price: 79.9,
      available_quantity: 4,
      // The back-reference is the CHILD produto, not the link doc — each item
      // is one variation, and that is what an import matches on.
      seller_custom_field: 'child-1',
    });
  });

  it('never emits a title or a variations array', () => {
    // Both are hard ML rejections under User Products: it computes the title
    // itself, and the model has no variations array at all.
    for (const isUpdate of [false, true]) {
      const data = buildUserProductItemPayload({ ...base, isUpdate });
      expect(data.title).toBeUndefined();
      expect(data.variations).toBeUndefined();
    }
  });

  it('an UPDATE drops family_name, the create-only fields AND the price', () => {
    const data = buildUserProductItemPayload({ ...base, isUpdate: true });
    // family_name is rejected once the family has sales, and it feeds the
    // family-id hash — carrying it could move the member to another family.
    expect(data.family_name).toBeUndefined();
    expect(data.category_id).toBeUndefined();
    expect(data.condition).toBeUndefined();
    expect(data.listing_type_id).toBeUndefined();
    // Prices belong to the manual price flow and its "baixar preços" guard.
    expect(data.price).toBeUndefined();
    // ...while the fields an edit exists to change still go.
    expect(data.available_quantity).toBe(4);
    expect(data.seller_custom_field).toBe('child-1');
  });

  it("the member's combination rides `attributes`, and its SKU beats the family's", () => {
    const data = buildUserProductItemPayload({ ...base, isUpdate: false });
    // `attribute_combinations` is a legacy-model field on the way in.
    expect(data.attribute_combinations).toBeUndefined();
    const attrs = data.attributes as Array<{ id: string; value_name: string }>;
    expect(attrs.find((a) => a.id === 'COLOR')?.value_name).toBe('Azul');
    // One SELLER_SKU, the member's — legacy `sku ?? pai.sku`.
    expect(attrs.filter((a) => a.id === 'SELLER_SKU')).toHaveLength(1);
    expect(attrs.find((a) => a.id === 'SELLER_SKU')?.value_name).toBe('SKU-M');
    // Family attributes the member does not override still ship.
    expect(attrs.find((a) => a.id === 'WEIGHT')).toBeDefined();
  });

  it('falls back to the family SKU when the member has none of its own', () => {
    const data = buildUserProductItemPayload({
      ...base,
      isUpdate: false,
      member: { ...member, attributes: [] },
    });
    const attrs = data.attributes as Array<{ id: string; value_name: string }>;
    expect(attrs.find((a) => a.id === 'SELLER_SKU')?.value_name).toBe('SKU-PAI');
  });

  it('carries the parent-sku characteristic to a CREATED member, id-less (#1400)', () => {
    // The family attribute list is what `assemblePublishInput` produces, so an
    // id-less entry there is exactly how the parent sku reaches a member.
    const attributes = [...(base.attributes ?? []), attrSkuPai('SKU-PAI')];
    const data = buildUserProductItemPayload({ ...base, attributes, isUpdate: false });
    const attrs = data.attributes as Array<Record<string, unknown>>;
    const skuPai = attrs.filter((a) => a.name === ML_ATTR_SKU_PAI_NOME);
    expect(skuPai).toHaveLength(1);
    expect(skuPai[0]).toEqual({ name: ML_ATTR_SKU_PAI_NOME, value_name: 'SKU-PAI' });
    // ⚠️ It must NOT carry an id — `SELLER_SKU` is the member's and ML allows
    // one per item. And it must not displace that one.
    expect(skuPai[0]!.id).toBeUndefined();
    expect(attrs.find((a) => a.id === 'SELLER_SKU')?.value_name).toBe('SKU-M');
  });

  it('⚠️ an UPDATE no longer carries it — a custom is a grouping attribute (21/12/2026)', () => {
    // It used to ride the update so an edited parent sku would propagate. From
    // 21/12/2026 ML refuses a custom-attribute edit on `PUT /items` (they go
    // through `PUT /user-products-families/{id}/user-products`), and the publish
    // pre-flight refuses a CHANGED value before this builder runs — so what is
    // dropped here is always the value ML already holds.
    const attributes = [...(base.attributes ?? []), attrSkuPai('SKU-PAI')];
    const data = buildUserProductItemPayload({ ...base, attributes, isUpdate: true });
    const attrs = data.attributes as Array<Record<string, unknown>>;
    expect(attrs.some((a) => a.name === ML_ATTR_SKU_PAI_NOME)).toBe(false);
    expect(attrs.find((a) => a.id === 'SELLER_SKU')?.value_name).toBe('SKU-M');
  });

  it('sends NO parent-sku characteristic when the caller passes none', () => {
    // The default, and the only state that can never split a live família.
    for (const isUpdate of [false, true]) {
      const data = buildUserProductItemPayload({ ...base, isUpdate });
      const attrs = data.attributes as Array<Record<string, unknown>>;
      expect(attrs.some((a) => a.name === ML_ATTR_SKU_PAI_NOME)).toBe(false);
    }
  });

  it('inherits the family gallery only when the member has no pictures', () => {
    expect(buildUserProductItemPayload({ ...base, isUpdate: false }).pictures).toEqual([
      { id: 'PIC-PAI' },
    ]);
    expect(
      buildUserProductItemPayload({
        ...base,
        isUpdate: false,
        member: { ...member, pictureIds: ['PIC-AZUL'] },
      }).pictures,
    ).toEqual([{ id: 'PIC-AZUL' }]);
  });
});

/**
 * 21/12/2026 (DevCenter news of 09/12/2026, reference `pt_br/preco-variacao`):
 * `PUT /items/{id}` answers an error when it edits a grouping attribute
 * ("atributo de agrupamento") on a listing created in or migrated to User
 * Products. Every member republish is such a PUT, so its body must carry none —
 * while the attributes that are NOT grouping must keep going, or the fix turns a
 * loud rejection into a silent loss of every other attribute edit.
 */
describe('buildUserProductItemPayload — grouping attributes (21/12/2026)', () => {
  // What `GET /user-products-families/{id}` says about this família.
  const grouping = groupingFromFamily({
    attributes: [
      { id: 'BRAND', name: 'Marca', hierarchy: 'PARENT_PK' },
      { id: 'MODEL', name: 'Modelo', hierarchy: 'PARENT_PK' },
    ],
    child_attributes_ids: ['SIZE'],
    custom_attributes_names: [ML_ATTR_SKU_PAI_NOME],
  });
  const member = {
    produtoId: 'child-1',
    availableQuantity: 4,
    // COLOR is the member's own axis, and deliberately ABSENT from the família's
    // `child_attributes_ids` above: the floor must not depend on that read.
    attributeCombinations: [attrColor('Azul'), attrSize('M'), { name: 'Sabor', value_name: 'Uva' }],
    attributes: [attrSku('SKU-M'), attrSizeGridRowId('GRID:3')],
  };
  const input = {
    familyName: 'Camiseta Básica',
    condition: 'new' as const,
    attributes: [
      attrBrand('Del'),
      { id: 'MODEL', value_name: 'Básica' },
      { id: ML_ATTR_ITEM_CONDITION, value_id: '2230284' },
      { id: 'MATERIAL', value_name: 'Algodão' },
      attrWeightKg(0.3),
      attrSkuPai('SKU-PAI'),
    ],
    member,
    grouping,
  };
  const idsOf = (data: Record<string, unknown>): Array<string | null> =>
    (data.attributes as Array<{ id?: string; name?: string }>).map((a) => a.id ?? a.name ?? null);

  it('an UPDATE sends no PARENT_PK, CHILD_PK, custom, ITEM_CONDITION or member axis', () => {
    const ids = idsOf(buildUserProductItemPayload({ ...input, isUpdate: true }));
    for (const grouped of [
      'BRAND',
      'MODEL',
      ML_ATTR_ITEM_CONDITION,
      'SIZE',
      'COLOR',
      'Sabor',
      ML_ATTR_SKU_PAI_NOME,
    ]) {
      expect(ids).not.toContain(grouped);
    }
  });

  it('⚠️ NEAR-MISS: the attributes that are NOT grouping still ride the update', () => {
    // MATERIAL / WEIGHT / SELLER_SKU / SIZE_GRID_ROW_ID are none of PARENT_PK,
    // CHILD_PK or custom — exactly the per-variant attributes ML says stay free.
    // Dropping them would silently lose every non-grouping edit.
    expect(idsOf(buildUserProductItemPayload({ ...input, isUpdate: true }))).toEqual([
      'MATERIAL',
      'WEIGHT',
      'SELLER_SKU',
      'SIZE_GRID_ROW_ID',
    ]);
  });

  it('a CREATE still carries every attribute — POST /items is not affected', () => {
    const ids = idsOf(buildUserProductItemPayload({ ...input, isUpdate: false }));
    expect(ids).toEqual(
      expect.arrayContaining(['BRAND', 'MODEL', 'COLOR', 'SIZE', 'Sabor', ML_ATTR_SKU_PAI_NOME]),
    );
  });

  it('the FLOOR alone still strips customs, ITEM_CONDITION and the member axes', () => {
    // ML gave the member no `family_id`, so there was no record to read.
    const ids = idsOf(
      buildUserProductItemPayload({
        ...input,
        grouping: USER_PRODUCT_GROUPING_FLOOR,
        isUpdate: true,
      }),
    );
    expect(ids).toEqual(['BRAND', 'MODEL', 'MATERIAL', 'WEIGHT', 'SELLER_SKU', 'SIZE_GRID_ROW_ID']);
  });

  it('an UPDATE left with only grouping attributes sends NO attributes key at all', () => {
    const data = buildUserProductItemPayload({
      ...input,
      attributes: [attrBrand('Del')],
      member: { ...member, attributes: [] },
      isUpdate: true,
    });
    expect(data).not.toHaveProperty('attributes');
    // …while the rest of the edit still goes.
    expect(data.available_quantity).toBe(4);
  });

  it('an UPDATE without a classification THROWS rather than send everything', () => {
    expect(() =>
      buildUserProductItemPayload({ ...input, grouping: undefined, isUpdate: true }),
    ).toThrow(/grouping/);
    expect(() => buildUserProductItemPayload({ ...input, grouping: null, isUpdate: true })).toThrow(
      /grouping/,
    );
  });

  it('userProductMemberAttributes is exactly what a create sends', () => {
    const created = buildUserProductItemPayload({ ...input, isUpdate: false });
    expect(userProductMemberAttributes(input).map(attributeToMercadoLivre)).toEqual(
      created.attributes,
    );
  });
});

describe('groupingFromFamily / isGroupingAttribute', () => {
  const grouping = groupingFromFamily({
    attributes: [
      { id: 'BRAND', hierarchy: 'PARENT_PK' },
      // ⚠️ Counted as PARENT_PK even when the tag is not spelled so — see the
      // docblock: over-classifying costs an edit, under-classifying a rejection.
      { id: 'LINE', hierarchy: null },
      { id: null },
    ],
    child_attributes_ids: ['COLOR', 'SIZE', ''],
    custom_attributes_names: ['Código de referência'],
  });

  it('reads PARENT_PK from attributes[] and CHILD_PK from child_attributes_ids', () => {
    expect([...grouping.parentIds]).toEqual(['BRAND', 'LINE']);
    expect([...grouping.childIds]).toEqual(['COLOR', 'SIZE']);
    expect([...grouping.customNames]).toEqual(['Código de referência']);
  });

  it('classifies ids and every id-less custom as grouping', () => {
    for (const id of ['BRAND', 'LINE', 'COLOR', 'SIZE', ML_ATTR_ITEM_CONDITION]) {
      expect(isGroupingAttribute({ id }, grouping)).toBe(true);
    }
    // A custom the família does not list is STILL grouping: ML hashes every
    // custom's name, so the record cannot vouch for a new one.
    expect(isGroupingAttribute({ id: undefined }, grouping)).toBe(true);
    expect(isGroupingAttribute({ id: null }, grouping)).toBe(true);
    expect(isGroupingAttribute({ id: '' }, grouping)).toBe(true);
  });

  it('⚠️ NEAR-MISS: a lookalike or a lower-cased id is a different attribute', () => {
    for (const id of ['COLOR_FAMILY', 'color', 'BRAND ', 'SELLER_SKU', 'GTIN', 'MATERIAL']) {
      expect(isGroupingAttribute({ id }, grouping)).toBe(false);
    }
  });

  it('a sparse família record yields the floor, not a parse failure', () => {
    const vazio = groupingFromFamily({
      attributes: [],
      child_attributes_ids: [],
      custom_attributes_names: [],
    });
    expect(isGroupingAttribute({ id: 'BRAND' }, vazio)).toBe(false);
    expect(isGroupingAttribute({ id: ML_ATTR_ITEM_CONDITION }, vazio)).toBe(true);
  });
});

describe('userProductMemberInputs', () => {
  const input = {
    isUpdate: false,
    isUserProductSeller: true,
    title: 'Camiseta Básica',
    condition: 'new' as const,
    sellerCustomField: 'link-doc-9',
    categoryId: 'MLB31447',
    listingTypeId: 'gold_special',
    price: 50,
    attributes: [attrWeightKg(0.3)],
    pictures: [{ id: 'PIC-PAI' }],
    variations: [
      { produtoId: 'child-1', availableQuantity: 1, attributeCombinations: [attrColor('Azul')] },
      {
        produtoId: 'child-2',
        availableQuantity: 2,
        price: 65,
        attributeCombinations: [attrColor('Verde')],
      },
    ],
  };

  it('projects one input per member, sharing the listing-level fields', () => {
    const members = userProductMemberInputs(input);
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.member.produtoId)).toEqual(['child-1', 'child-2']);
    for (const m of members) {
      expect(m.familyName).toBe('Camiseta Básica');
      expect(m.categoryId).toBe('MLB31447');
      expect(m.pictures).toEqual([{ id: 'PIC-PAI' }]);
    }
  });

  it("a member's own price wins over the anchor's", () => {
    // `propagatePriceToChildren: false` — the same rule the price sync applies.
    expect(userProductMemberInputs(input).map((m) => m.price)).toEqual([50, 65]);
  });

  it('yields nothing for a produto with no variations', () => {
    expect(userProductMemberInputs({ ...input, variations: [] })).toEqual([]);
  });
});

/**
 * The `shipping` node. Every ERP-published listing landed on ML as "a combinar"
 * because no builder emitted one at all.
 *
 * ⚠️ All FOUR quadrants are asserted on purpose. The fields around this one
 * (`category_id`, `condition`, `listing_type_id`, `price`) are all create-only,
 * so "create carries it, update drops it" is the shape a reader expects here —
 * and it is exactly wrong: `shipping` rides on the PUT too, which is what makes
 * a republish self-heal a listing already sitting at "a combinar". Testing only
 * the create half would pass against a builder that silently dropped it on
 * update, i.e. against the version that fixes nothing already published.
 */
describe('buildItemPayload / buildUserProductItemPayload — shipping mode', () => {
  const legacyBase = {
    isUpdate: false,
    isUserProductSeller: false,
    title: 'Camiseta Básica',
    condition: 'new' as const,
    sellerCustomField: 'link-doc-1',
    categoryId: 'MLB31447',
    listingTypeId: 'gold_special',
    price: 79.9,
    availableQuantity: 12,
    pictures: [{ id: 'IMG1' }],
    attributes: [attrSku('SKU-1')],
  };
  const upBase = {
    familyName: 'Camiseta Básica',
    condition: 'new' as const,
    categoryId: 'MLB31447',
    listingTypeId: 'gold_special',
    price: 79.9,
    attributes: [attrSku('SKU-PAI')],
    pictures: [{ id: 'PIC-PAI' }],
    member: {
      produtoId: 'child-1',
      availableQuantity: 4,
      attributeCombinations: [attrColor('Azul')],
    },
    grouping: USER_PRODUCT_GROUPING_FLOOR,
  };

  it.each([false, true])('legacy builder sends it — isUpdate=%s', (isUpdate) => {
    const data = buildItemPayload({ ...legacyBase, isUpdate, shippingMode: 'me2' });
    expect(data.shipping).toEqual({ mode: 'me2' });
  });

  it.each([false, true])('User-Products builder sends it — isUpdate=%s', (isUpdate) => {
    const data = buildUserProductItemPayload({ ...upBase, isUpdate, shippingMode: 'me2' });
    expect(data.shipping).toEqual({ mode: 'me2' });
  });

  // `not_specified` is a REAL choice, not the absence of one: it forces "a
  // combinar" over an account default that would otherwise have applied.
  it('passes the mode through verbatim, not just me2', () => {
    expect(buildItemPayload({ ...legacyBase, shippingMode: 'me1' }).shipping).toEqual({
      mode: 'me1',
    });
    expect(buildItemPayload({ ...legacyBase, shippingMode: 'not_specified' }).shipping).toEqual({
      mode: 'not_specified',
    });
  });

  // ⚠️ `not.toHaveProperty`, never `toBeUndefined()` — the latter also passes
  // for `{ shipping: undefined }`, and a key present-but-undefined is what
  // reaches ML as an explicit null and overwrites the account default.
  it.each([
    ['null', null],
    ['undefined', undefined],
  ])('emits NO shipping key when the mode is %s', (_label, mode) => {
    expect(buildItemPayload({ ...legacyBase, shippingMode: mode })).not.toHaveProperty('shipping');
    expect(
      buildUserProductItemPayload({ ...upBase, isUpdate: false, shippingMode: mode }),
    ).not.toHaveProperty('shipping');
  });

  it('omitting the field entirely is byte-identical to before it existed', () => {
    expect(buildItemPayload(legacyBase)).not.toHaveProperty('shipping');
    expect(buildUserProductItemPayload({ ...upBase, isUpdate: false })).not.toHaveProperty(
      'shipping',
    );
  });

  // Pinned SEPARATELY from the builder above, because this projection is the
  // only thing that puts a shipping node on a User-Products FAMILY: every member
  // is built from it. Assert on the projection itself so a dropped forward fails
  // here even if the member builder is fine.
  it('userProductMemberInputs forwards the mode to every member', () => {
    const members = userProductMemberInputs({
      ...legacyBase,
      isUserProductSeller: true,
      shippingMode: 'me2',
      variations: [
        { produtoId: 'child-1', availableQuantity: 1, attributeCombinations: [attrColor('Azul')] },
        { produtoId: 'child-2', availableQuantity: 2, attributeCombinations: [attrColor('Verde')] },
      ],
    });
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.shippingMode)).toEqual(['me2', 'me2']);
  });
});

describe('estadoFromMlStatus', () => {
  it('maps the ML statuses to the old short-code estados', () => {
    expect(estadoFromMlStatus('active', null)).toBe(ESTADO_PUBLICACAO_ML.publicado);
    expect(estadoFromMlStatus('paused', ['out_of_stock'])).toBe(ESTADO_PUBLICACAO_ML.pausado);
    expect(estadoFromMlStatus('closed', null)).toBe(ESTADO_PUBLICACAO_ML.cancelado);
    expect(estadoFromMlStatus('under_review', null)).toBe(ESTADO_PUBLICACAO_ML.emRevisao);
    expect(estadoFromMlStatus('weird_new_status', null)).toBe(ESTADO_PUBLICACAO_ML.erro);
    expect(estadoFromMlStatus(null, null)).toBe(ESTADO_PUBLICACAO_ML.erro);
  });

  it('maps under_review + forbidden to the terminal removal state (#1226)', () => {
    expect(estadoFromMlStatus('under_review', ['forbidden'])).toBe(
      ESTADO_PUBLICACAO_ML.removidoPorModeracao,
    );
  });

  /**
   * ⚠️ The near-miss, and the reason the removal arm sits ABOVE the coarse
   * `under_review` case rather than beside it: every OTHER review sub_status
   * must still land on `emRevisao`, because those listings are savable and
   * `linkHasLiveListing` has to keep them in both ML sweeps.
   */
  it('leaves every other under_review sub_status on emRevisao', () => {
    for (const sub of ['waiting_for_patch', 'held', 'pending_documentation', 'suspended']) {
      expect(estadoFromMlStatus('under_review', [sub])).toBe(ESTADO_PUBLICACAO_ML.emRevisao);
    }
    // `forbidden` under a status ML has settled is not a removal either.
    expect(estadoFromMlStatus('paused', ['forbidden'])).toBe(ESTADO_PUBLICACAO_ML.pausado);
    expect(estadoFromMlStatus('active', ['forbidden'])).toBe(ESTADO_PUBLICACAO_ML.publicado);
  });
});

describe('ML_PRODUTO_HERDADO_ATTRIBUTE_IDS', () => {
  it('names exactly what attrBrand emits', () => {
    expect(ML_PRODUTO_HERDADO_ATTRIBUTE_IDS).toEqual([attrBrand('Hering').id]);
  });

  it('emits a bare value_name, inventing no value_id', () => {
    // An enumerated ML brand carries a `value_id` naming ML's own record. This
    // factory cannot know one, which is why publish must never rebuild a STORED
    // BRAND through it — only append one the produto decided.
    expect(attrBrand('Hering')).toEqual({ id: 'BRAND', value_name: 'Hering' });
  });

  // ⚠️ THE point of the split, asserted on the literal so it cannot pass
  // vacuously against an emptied list. The two share only "withhold it from the
  // editor": a DERIVED id's stored copy is a stale duplicate and is pruned
  // everywhere, while a HERDADO id's stored copy is the fallback publish reads
  // when the produto has no Marca. Merging them deletes every brand ever typed.
  it('is disjoint from the derived ids', () => {
    expect(ML_PRODUTO_HERDADO_ATTRIBUTE_IDS).toContain('BRAND');
    expect(ML_PRODUTO_DERIVED_ATTRIBUTE_IDS).not.toContain('BRAND');
    for (const id of ML_PRODUTO_HERDADO_ATTRIBUTE_IDS) {
      expect(ML_PRODUTO_DERIVED_ATTRIBUTE_IDS).not.toContain(id);
    }
  });
});
