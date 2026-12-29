import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  SHOPEE_CONDITION,
  SHOPEE_HOLIDAY_MODE_TYPE,
  SHOPEE_INVOICE_ISSUER,
  SHOPEE_ITEM_IMAGE_MAX,
  SHOPEE_ITEM_PROMOTION_MAX_IDS,
  SHOPEE_ITEM_STATUS_WRITABLE,
  SHOPEE_ITEM_VIOLATION_MAX_IDS,
  SHOPEE_LOGISTICS_FEE_TYPE,
  SHOPEE_LOGISTICS_STATUS,
  SHOPEE_MODEL_MAX_PER_CALL,
  SHOPEE_MODEL_MAX_PER_ITEM,
  SHOPEE_MODEL_SKU_MAX_LENGTH,
  SHOPEE_NESTING_AMBIGUOUS_KEYS,
  SHOPEE_PACKAGE_FULFILLMENT_STATUS,
  SHOPEE_PROMOTION_STAGING,
  SHOPEE_SHOP_STATUS,
  SHOPEE_STOCK_MIN_WIRE,
  SHOPEE_TIER_MAX_LEVELS,
  SHOPEE_TIER_MAX_OPTIONS,
  SHOPEE_TRACKING_LOGISTICS_STATUS,
  SHOPEE_UNLIST_MAX_ITEMS,
  SHOPEE_UPDATE_PRICE_MAX_MODELS,
  SHOPEE_UPDATE_STOCK_MAX_MODELS,
  SHOPEE_UPLOAD_IMAGE_CONTENT_TYPES,
  SHOPEE_UPLOAD_IMAGE_FIELD,
  SHOPEE_UPLOAD_IMAGE_MAX_BYTES,
  SHOPEE_UPLOAD_IMAGE_SCENE,
  SHOPEE_UPLOAD_IMAGE_SCENE_PADRAO,
  SHOPEE_UPLOAD_IMAGE_SIGNING,
  SHOPEE_WAREHOUSE_SEM_ACESSO,
  SHOPEE_WAREHOUSE_TYPE,
  type ShopeeGenerateKitImage,
  type ShopeeKitItemWrite,
  type ShopeeLinhaDeLote,
  type ShopeeNestingAmbiguousKey,
  type ShopeeParametroDeDocumento,
  type ShopeePromocaoDeItem,
  type ShopeeResultadoDeDocumento,
  type ShopeeReturnAvailableSolutions,
  type ShopeeReturnDetail,
  type ShopeeReturnListRow,
  type ShopeeSearchPackageList,
  type ShopeeSearchPackageRow,
  type ShopeeShippingParameter,
  type ShopeeTrackingNumber,
  dataOp,
  flatOp,
  idOpacoExato,
  reservadoDaPromocao,
  shopeeAppPushConfigSchema,
  shopeeAtributoSchema,
  shopeeAttributeTreeSchema,
  shopeeAvisoDeLoteSchema,
  shopeeBrandListSchema,
  shopeeCategoriaSchema,
  shopeeCategoryListSchema,
  shopeeCategoryRecommendSchema,
  shopeeChannelListSchema,
  shopeeConfirmLostPushSchema,
  shopeeDropoffBranchSchema,
  shopeeEnvelopeSchema,
  shopeeEscrowDetailSchema,
  shopeeEscrowListSchema,
  shopeeFaixaSchema,
  shopeeGenerateKitImageSchema,
  shopeeInfoNeededSchema,
  shopeeItemBaseInfoSchema,
  shopeeItemLimitSchema,
  shopeeItemListSchema,
  shopeeItemPromotionSchema,
  shopeeItemViolationInfoSchema,
  shopeeItemWriteSchema,
  shopeeKitItemInfoSchema,
  shopeeKitItemLimitSchema,
  shopeeKitItemWriteSchema,
  shopeeLinhaDeLotePaginaSchema,
  shopeeLinhaDeLoteSchema,
  shopeeLostPushSchema,
  shopeeModelListSchema,
  shopeeModelSchema,
  shopeeOrderDetailSchema,
  shopeeOrderListSchema,
  shopeePackageDetailItemSchema,
  shopeePackageDetailRowSchema,
  shopeePackageDetailSchema,
  shopeePackageItemSchema,
  shopeeParametroDeDocumentoPaginaSchema,
  shopeeParametroDeDocumentoSchema,
  shopeePickupTimeSlotSchema,
  shopeeProfileSchema,
  shopeePromocaoDeItemSchema,
  shopeeResultadoDeDocumentoPaginaSchema,
  shopeeResultadoDeDocumentoSchema,
  shopeeReturnAvailableSolutionsSchema,
  shopeeReturnDetailBodySchema,
  shopeeReturnDetailSchema,
  shopeeReturnListRowSchema,
  shopeeReturnListSchema,
  shopeeReturnWriteSchema,
  shopeeSearchPackageListPayloadSchema,
  shopeeSearchPackageListSchema,
  shopeeSearchPackageRowSchema,
  shopeeShipOrderSchema,
  shopeeShippingParameterSchema,
  shopeeShopHolidayModePayloadSchema,
  shopeeShopHolidayModeSchema,
  shopeeShopInfoSchema,
  shopeeShopStatusSchema,
  shopeeShopsByPartnerSchema,
  shopeeSizeChartColumnSchema,
  shopeeSizeChartDetailPayloadSchema,
  shopeeSizeChartDetailSchema,
  shopeeSizeChartListPayloadSchema,
  shopeeSizeChartListRowSchema,
  shopeeSizeChartListSchema,
  shopeeSizeChartMeasurementSchema,
  shopeeSizeChartValueSchema,
  shopeeTierWriteSchema,
  shopeeTokenResponseSchema,
  shopeeTrackingNumberPayloadSchema,
  shopeeTrackingNumberSchema,
  shopeeUnlistItemSchema,
  shopeeUpdatePricePayloadSchema,
  shopeeUpdatePriceSchema,
  shopeeUpdateStockSchema,
  shopeeUploadImageSchema,
  shopeeVariationsSchema,
  shopeeWarehouseDetailSchema,
  shopeeWarehouseSchema,
  shopeeWriteAckSchema,
  wrappedOp,
} from '../src/types';
import { ShopeeConfigError } from '../src/errors';
import { assertShipOrderParams, type ShipOrderParams } from '../src/logistica';
import { SHOPEE_RETURN_SOLUTION, normalizarSolucaoDeDevolucao } from '../src/devolucoes';
import { z } from 'zod';

const SHOP_INFO = {
  error: '',
  request_id: 'req-1',
  shop_name: 'Loja de teste',
  region: 'BR',
  status: 'NORMAL',
  is_cb: false,
  auth_time: 1655714431,
  expire_time: 1687250431,
};

describe('the envelope', () => {
  it('REFUSES a body with no `error` field', () => {
    // ⚠️ The single most load-bearing assertion in this file. `error === ''` is
    // the success signal, so defaulting it would read an unknown body as a
    // successful call.
    const parsed = shopeeEnvelopeSchema.safeParse({ request_id: 'x' });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.path.join('.'))).toContain('error');
  });

  it('defaults the other three to null and keeps unknown keys', () => {
    const parsed = shopeeEnvelopeSchema.parse({ error: '', campo_novo: 42 });
    expect(parsed.request_id).toBeNull();
    expect(parsed.message).toBeNull();
    expect(parsed.warning).toBeNull();
    expect((parsed as Record<string, unknown>).campo_novo).toBe(42);
  });

  it('treats `error: ""` and `error: " "` as DIFFERENT values', () => {
    // NEAR-MISS: both parse, and only one of them means success. The equality is
    // `api.ts`'s job; this pins that the schema does not trim them together.
    expect(shopeeEnvelopeSchema.parse({ error: '' }).error).toBe('');
    expect(shopeeEnvelopeSchema.parse({ error: ' ' }).error).toBe(' ');
    expect(shopeeEnvelopeSchema.parse({ error: '' }).error).not.toBe(
      shopeeEnvelopeSchema.parse({ error: ' ' }).error,
    );
  });
});

describe('flatOp / wrappedOp', () => {
  it('flatOp puts the operation fields beside the envelope', () => {
    const schema = flatOp({ campo: z.string() });
    const parsed = schema.parse({ error: '', campo: 'v' });
    expect(parsed.campo).toBe('v');
    expect(parsed.error).toBe('');
  });

  it('wrappedOp REQUIRES the response wrapper', () => {
    const schema = wrappedOp(z.object({ campo: z.string() }));
    expect(schema.safeParse({ error: '', campo: 'v' }).success).toBe(false);
    expect(schema.parse({ error: '', response: { campo: 'v' } }).response.campo).toBe('v');
  });
});

describe('the number fields tolerate a quoted number', () => {
  it('reads a stringified shop_id as a number', () => {
    const parsed = shopeeShopsByPartnerSchema.parse({
      error: '',
      more: false,
      authed_shop_list: [{ shop_id: '14701711', auth_time: '1655714431', expire_time: 1687250431 }],
    });
    expect(parsed.authed_shop_list[0]?.shop_id).toBe(14701711);
    expect(parsed.authed_shop_list[0]?.auth_time).toBe(1655714431);
    expect(parsed.authed_shop_list[0]?.region).toBeNull();
  });

  it('still REFUSES a value that is not unambiguously one number', () => {
    // NEAR-MISS to the one above: tolerance must not become coercion. `'0x1F'`
    // and `''` are the two shapes `z.coerce.number()` would silently invent a
    // value for (31 and 0).
    for (const bad of ['0x1F', '', '1 000', 'muitos']) {
      expect(
        shopeeShopsByPartnerSchema.safeParse({
          error: '',
          more: false,
          authed_shop_list: [{ shop_id: bad, auth_time: 1, expire_time: 2 }],
        }).success,
        `shop_id ${JSON.stringify(bad)} must not parse`,
      ).toBe(false);
    }
  });

  it('reads a quoted expire_in on the token response', () => {
    const parsed = shopeeTokenResponseSchema.parse({
      error: '',
      access_token: 'at',
      refresh_token: 'rt',
      expire_in: '14400',
    });
    expect(parsed.expire_in).toBe(14400);
    expect(parsed.shop_id_list).toBeNull();
    expect(parsed.merchant_id_list).toBeNull();
  });
});

describe('the enums', () => {
  it('rejects a lowercase status', () => {
    // NEAR-MISS: Shopee sends SHOUTING constants. A case-folded match would let a
    // typo'd value through as a real state.
    expect(shopeeShopStatusSchema.safeParse('NORMAL').success).toBe(true);
    expect(shopeeShopStatusSchema.safeParse('normal').success).toBe(false);
    expect(shopeeShopStatusSchema.safeParse('Normal').success).toBe(false);
  });

  it('keeps every companion member in step with the schema options', () => {
    expect([...Object.values(SHOPEE_SHOP_STATUS)].sort()).toEqual(
      [...shopeeShopStatusSchema.options].sort(),
    );
    expect([...Object.values(SHOPEE_INVOICE_ISSUER)].sort()).toEqual(['Other', 'Shopee']);
  });

  it('fails a shop-info body whose status is unknown', () => {
    expect(shopeeShopInfoSchema.safeParse({ ...SHOP_INFO, status: 'SUSPENDED' }).success).toBe(
      false,
    );
  });
});

describe('flat vs wrapped, per operation', () => {
  it('get_shop_info is FLAT', () => {
    const parsed = shopeeShopInfoSchema.parse(SHOP_INFO);
    expect(parsed.shop_name).toBe('Loja de teste');
    expect(parsed.status).toBe(SHOPEE_SHOP_STATUS.normal);
    expect(parsed.merchant_id).toBeNull();
  });

  it('get_profile is WRAPPED', () => {
    expect(
      shopeeProfileSchema.safeParse({ error: '', shop_name: 'Loja', description: null }).success,
    ).toBe(false);
    const parsed = shopeeProfileSchema.parse({
      error: '',
      response: { shop_name: 'Loja', invoice_issuer: 'Shopee' },
    });
    expect(parsed.response.shop_name).toBe('Loja');
    expect(parsed.response.invoice_issuer).toBe(SHOPEE_INVOICE_ISSUER.shopee);
    expect(parsed.response.shop_logo).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                        The taxonomy schemas (step 10)                       */
/* -------------------------------------------------------------------------- */

const CATEGORIA = {
  category_id: 100017,
  parent_category_id: 0,
  original_category_name: 'Moda Feminina',
  display_category_name: 'Moda Feminina',
  has_children: true,
};

describe('dataOp', () => {
  it('EXIGE o invólucro `data`', () => {
    const schema = dataOp(z.object({ campo: z.string() }));
    expect(schema.safeParse({ error: '', campo: 'v' }).success).toBe(false);
    expect(schema.parse({ error: '', data: { campo: 'v' } }).data.campo).toBe('v');
  });

  it('não é intercambiável com wrappedOp em NENHUMA das duas direções', () => {
    // NEAR-MISS ao par acima: os dois invólucros carregam o mesmo payload e só o
    // nome da chave difere, que é exatamente o erro que passaria despercebido se
    // um "modo" no cliente decidisse a forma em vez do schema da operação.
    const sobData = dataOp(z.object({ campo: z.string() }));
    const sobResponse = wrappedOp(z.object({ campo: z.string() }));
    expect(sobData.safeParse({ error: '', response: { campo: 'v' } }).success).toBe(false);
    expect(sobResponse.safeParse({ error: '', data: { campo: 'v' } }).success).toBe(false);
  });
});

describe('a faixa {min,max}', () => {
  it('aceita as DUAS grafias e devolve null na que não veio', () => {
    const comLimit = shopeeFaixaSchema.parse({ min_limit: 5.5, max_limit: 10000000.0 });
    expect(comLimit.min_limit).toBe(5.5);
    expect(comLimit.min).toBeNull();

    const semLimit = shopeeFaixaSchema.parse({ min: 1, max: 2 });
    expect(semLimit.min).toBe(1);
    expect(semLimit.max_limit).toBeNull();
  });
});

describe('get_category', () => {
  it('aceita `has_children: false` e RECUSA a string "false"', () => {
    // NEAR-MISS: a string é o único sinal de folha que a Shopee dá, e `"false"`
    // é VERDADEIRO em JS — uma coerção transformaria toda folha em não-folha (ou
    // inventaria uma folha), e as duas leituras silenciosas são piores do que a
    // falha barulhenta.
    expect(shopeeCategoriaSchema.parse({ ...CATEGORIA, has_children: false }).has_children).toBe(
      false,
    );
    expect(shopeeCategoriaSchema.safeParse({ ...CATEGORIA, has_children: 'false' }).success).toBe(
      false,
    );
    expect(shopeeCategoriaSchema.safeParse({ ...CATEGORIA, has_children: 0 }).success).toBe(false);
  });

  it('mantém `parent_category_id: 0` (raiz) e preserva campos desconhecidos', () => {
    const parsed = shopeeCategoriaSchema.parse({ ...CATEGORIA, campo_novo: 'x' });
    expect(parsed.parent_category_id).toBe(0);
    expect((parsed as Record<string, unknown>).campo_novo).toBe('x');
  });
});

describe('a árvore de atributos', () => {
  const TRES_NIVEIS = {
    error: '',
    response: {
      list: [
        {
          category_id: 100017,
          warning: 'atributos parciais',
          attribute_tree: [
            {
              attribute_id: 1,
              mandatory: true,
              name: 'Material',
              attribute_value_list: [
                {
                  value_id: 10,
                  name: 'Algodão',
                  child_attribute_list: [
                    {
                      attribute_id: 2,
                      mandatory: false,
                      name: 'Composição',
                      attribute_value_list: [{ value_id: 20, name: '100%' }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };

  it('lê três níveis: atributo → valor → atributo filho → valor', () => {
    const parsed = shopeeAttributeTreeSchema.parse(TRES_NIVEIS);
    const raiz = parsed.response.list[0]?.attribute_tree[0];
    const filho = raiz?.attribute_value_list[0]?.child_attribute_list[0];
    expect(raiz?.name).toBe('Material');
    expect(filho?.attribute_id).toBe(2);
    expect(filho?.mandatory).toBe(false);
    expect(filho?.attribute_value_list[0]?.value_id).toBe(20);
    // As listas ausentes viram `[]`, nunca `undefined`.
    expect(filho?.attribute_value_list[0]?.child_attribute_list).toEqual([]);
  });

  it('guarda o `warning` de CADA categoria separado do `warning` do envelope', () => {
    const parsed = shopeeAttributeTreeSchema.parse(TRES_NIVEIS);
    expect(parsed.warning).toBeNull();
    expect(parsed.response.list[0]?.warning).toBe('atributos parciais');
  });

  it('mantém `input_type` como INTEIRO e recusa a grafia em texto', () => {
    // NEAR-MISS: `get_recommend_attribute` devolve `DROP_DOWN`/`DATE_TYPE` para a
    // mesma ideia. Compartilhar o schema faria um valor de um vocabulário chegar
    // mudo no outro.
    const ok = shopeeAtributoSchema.parse({
      attribute_id: 1,
      mandatory: true,
      attribute_info: { input_type: 3, input_validation_type: 2 },
    });
    expect(ok.attribute_info?.input_type).toBe(3);
    expect(
      shopeeAtributoSchema.safeParse({
        attribute_id: 1,
        mandatory: true,
        attribute_info: { input_type: 'FREE_TEXT_FILED' },
      }).success,
    ).toBe(false);
  });
});

describe('as marcas', () => {
  const pagina = (marca: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    error: '',
    response: {
      brand_list: [marca],
      has_next_page: false,
      ...extra,
    },
  });

  it('mantém `brand_id: 0` ("Sem marca") como um VALOR', () => {
    const parsed = shopeeBrandListSchema.parse(
      pagina({ brand_id: 0, original_brand_name: 'No Brand' }),
    );
    expect(parsed.response.brand_list[0]?.brand_id).toBe(0);
    expect(parsed.response.brand_list[0]?.display_brand_name).toBeNull();
  });

  it('lê um brand_id acima de int32 e um id entre aspas', () => {
    const parsed = shopeeBrandListSchema.parse(
      pagina({ brand_id: 2500139861, original_brand_name: 'Nike' }, { next_offset: '100' }),
    );
    expect(parsed.response.brand_list[0]?.brand_id).toBe(2500139861);
    expect(parsed.response.next_offset).toBe(100);
  });

  it('aceita AS DUAS grafias de `input_type` com que a página se contradiz', () => {
    for (const valor of ['DROP_DOWN', 'TEXT_FILED']) {
      const parsed = shopeeBrandListSchema.parse(
        pagina({ brand_id: 1, original_brand_name: 'Nike' }, { input_type: valor }),
      );
      expect(parsed.response.input_type).toBe(valor);
    }
  });
});

describe('os limites de item', () => {
  const GTIN = { gtin_validation_rule: 'Mandatory' };

  it.each([
    { caso: 'só dentro de response', dentro: GTIN, fora: undefined },
    { caso: 'só como irmão de response', dentro: undefined, fora: GTIN },
    { caso: 'nas duas posições', dentro: GTIN, fora: GTIN },
    { caso: 'em nenhuma das duas', dentro: undefined, fora: undefined },
  ])('lê `gtin_limit` $caso', ({ dentro, fora }) => {
    const parsed = shopeeItemLimitSchema.parse({
      error: '',
      response: dentro === undefined ? {} : { gtin_limit: dentro },
      ...(fora === undefined ? {} : { gtin_limit: fora }),
    });
    expect(parsed.response.gtin_limit?.gtin_validation_rule ?? null).toBe(
      dentro === undefined ? null : 'Mandatory',
    );
    expect(parsed.gtin_limit?.gtin_validation_rule ?? null).toBe(
      fora === undefined ? null : 'Mandatory',
    );
  });

  it('aceita `-1` em days_to_ship_limit e o MANTÉM distinto de 0', () => {
    // `-1` significa "esta categoria não tem pré-venda" (guia 209 §4). Um
    // `.nonnegative()` recusaria um valor documentado, e ler `-1` como ausência
    // faria a faixa virar null — o que a leitora entenderia como "sem dado".
    const parsed = shopeeItemLimitSchema.parse({
      error: '',
      response: {
        dts_limit: {
          days_to_ship_limit: { min_limit: -1, max_limit: -1 },
          non_pre_order_days_to_ship: 2,
        },
      },
    });
    expect(parsed.response.dts_limit?.days_to_ship_limit?.min_limit).toBe(-1);
    expect(parsed.response.dts_limit?.days_to_ship_limit?.min_limit).not.toBe(0);
    expect(parsed.response.dts_limit?.non_pre_order_days_to_ship).toBe(2);
  });

  it('não confunde a forma do KIT com a do item', () => {
    // O corpo é o do kit; lido pelo schema de item, TODA banda que a página do
    // kit escreve com outro nome vira null — a prova de que as duas formas não
    // são a mesma e de que reaproveitar uma pela outra devolveria silêncio.
    const CORPO_KIT = {
      error: '',
      response: {
        description_limit: { description_length_min: 10, description_length_max: 499 },
        dts_limit: { non_pre_order_days_to_ship: 2, support_pre_order: true },
        component_count_limit_of_single_model: { min_limit: 2, max_limit: 10 },
      },
    };
    const comoKit = shopeeKitItemLimitSchema.parse(CORPO_KIT);
    expect(comoKit.response.description_limit?.description_length_max).toBe(499);
    expect(comoKit.response.dts_limit?.support_pre_order).toBe(true);
    expect(comoKit.response.component_count_limit_of_single_model?.max_limit).toBe(10);

    const comoItem = shopeeItemLimitSchema.parse(CORPO_KIT);
    expect(comoItem.response.extended_description_limit).toBeNull();
    expect(comoItem.response.size_chart_limit).toBeNull();
  });
});

describe('as variações', () => {
  const comId = (id: unknown) => ({
    error: '',
    data: {
      standardise_variation_list: [
        {
          variation_id: id,
          variation_name: 'Cor',
          variation_group_list: [
            {
              variation_group_id: 1,
              variation_option_list: [{ variation_option_id: 0, variation_option_name: 'Custom' }],
            },
          ],
        },
      ],
    },
  });

  it('lê um id de 15 dígitos entre aspas', () => {
    const parsed = shopeeVariationsSchema.parse(comId('123456789012345'));
    expect(parsed.data.standardise_variation_list[0]?.variation_id).toBe(123456789012345);
  });

  it('RECUSA um id que já não cabe num inteiro seguro', () => {
    // NEAR-MISS ao teste acima: tolerar aspas não pode virar arredondar. Este
    // valor está 2 acima de MAX_SAFE_INTEGER e `Number()` o arredonda em silêncio.
    expect(shopeeVariationsSchema.safeParse(comId('9007199254740993')).success).toBe(false);
    expect(shopeeVariationsSchema.safeParse(comId('0x1F')).success).toBe(false);
  });

  it('mantém `variation_option_id: 0` (opção personalizada)', () => {
    const parsed = shopeeVariationsSchema.parse(comId(1));
    const grupo = parsed.data.standardise_variation_list[0]?.variation_group_list[0];
    expect(grupo?.variation_option_list[0]?.variation_option_id).toBe(0);
    expect(grupo?.variation_group_name).toBeNull();
  });
});

describe('o invólucro de cada operação de taxonomia', () => {
  const OPS = [
    {
      nome: 'get_category',
      schema: shopeeCategoryListSchema,
      chave: 'response',
      payload: { category_list: [] },
    },
    {
      nome: 'get_attribute_tree',
      schema: shopeeAttributeTreeSchema,
      chave: 'response',
      payload: { list: [] },
    },
    {
      nome: 'get_brand_list',
      schema: shopeeBrandListSchema,
      chave: 'response',
      payload: { brand_list: [], has_next_page: false },
    },
    {
      nome: 'get_kit_item_limit',
      schema: shopeeKitItemLimitSchema,
      chave: 'response',
      payload: {},
    },
    {
      nome: 'category_recommend',
      schema: shopeeCategoryRecommendSchema,
      chave: 'response',
      payload: { category_id: [1, 2] },
    },
    {
      nome: 'get_variations',
      schema: shopeeVariationsSchema,
      chave: 'data',
      payload: { standardise_variation_list: [] },
    },
  ] as const;

  it.each(OPS)(
    '$nome vem sob `$chave` e recusa o outro invólucro',
    ({ schema, chave, payload }) => {
      const outra = chave === 'response' ? 'data' : 'response';
      expect(schema.safeParse({ error: '', [chave]: payload }).success).toBe(true);
      expect(schema.safeParse({ error: '', [outra]: payload }).success).toBe(false);
    },
  );

  it('get_item_limit não é nenhum dos três: `response` MAIS um irmão', () => {
    expect(shopeeItemLimitSchema.safeParse({ error: '', data: {} }).success).toBe(false);
    const parsed = shopeeItemLimitSchema.parse({ error: '', response: {}, campo_novo: 1 });
    expect(parsed.gtin_limit).toBeNull();
    expect((parsed as Record<string, unknown>).campo_novo).toBe(1);
  });
});

describe('category_recommend — "sem sugestão"', () => {
  const ler = (response: unknown) =>
    shopeeCategoryRecommendSchema.safeParse({ error: '', message: '', response });

  it.each([
    ['ausente', {}],
    ['null', { category_id: null }],
  ])('category_id %s vira [] — a Shopee não achou categoria para o nome', (_rotulo, payload) => {
    const lido = ler(payload);
    expect(lido.success).toBe(true);
    expect(lido.data?.response.category_id).toEqual([]);
  });

  it('uma lista continua lida como lista, ids em texto inclusive', () => {
    expect(ler({ category_id: [1, 2] }).data?.response.category_id).toEqual([1, 2]);
    expect(ler({ category_id: ['1000734'] }).data?.response.category_id).toEqual([1000734]);
    expect(ler({ category_id: [] }).data?.response.category_id).toEqual([]);
  });

  it.each([
    ['um escalar', 1000734],
    ['um objeto', {}],
    ['um id nulo DENTRO da lista', [null]],
    ['um id que não é número', ['abc']],
  ])('NEAR-MISS: %s continua erro de schema, nunca vira []', (_rotulo, categoryId) => {
    expect(ler({ category_id: categoryId }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                     As páginas de push perdido (passo 4)                    */
/* -------------------------------------------------------------------------- */

const ENTRADA_PERDIDA = {
  shop_id: 727720655,
  code: 3,
  timestamp: 1660123127,
  data: '{"data":{"items":[],"ordersn":"220810QSK8S7BX","status":"PROCESSED","completed_scenario":"","update_time":1660123127},"shop_id":727720655,"code":3,"timestamp":1660123127}',
};

describe('a fila de mensagens perdidas', () => {
  it('push_message_list ausente ou null vira null — a fila vazia é o caso comum', () => {
    // ⚠️ Uma fila vazia é o estado SAUDÁVEL e nenhum exemplo mostra o que a
    // Shopee manda para ela. Um array obrigatório transformaria a saúde numa
    // falha de schema a cada duas horas.
    const ausente = shopeeLostPushSchema.parse({
      error: '',
      response: { has_next_page: false, last_message_id: 176610 },
    });
    expect(ausente.response.push_message_list).toBeNull();

    const nula = shopeeLostPushSchema.parse({
      error: '',
      response: { push_message_list: null, has_next_page: false, last_message_id: 176610 },
    });
    expect(nula.response.push_message_list).toBeNull();
  });

  it('lê shop_id, code, timestamp e last_message_id em STRING', () => {
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [
          { ...ENTRADA_PERDIDA, shop_id: '727720655', code: '3', timestamp: '1660123127' },
        ],
        has_next_page: false,
        last_message_id: '176610',
      },
    });
    const entrada = parsed.response.push_message_list?.[0];
    expect(entrada?.shop_id).toBe(727720655);
    expect(entrada?.code).toBe(3);
    expect(entrada?.timestamp).toBe(1660123127);
    expect(parsed.response.last_message_id).toBe(176610);
  });

  it('uma entrada sem shop_id parseia — o push de nível de parceiro não traz loja', () => {
    // A própria página: "If it's a partner level push (such as code: 1, 2, 12),
    // shop_id will not be returned." O "such as" é o que impede derivar
    // nível-de-parceiro a partir do código.
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [{ code: 12, timestamp: 1660123127, data: '{}' }],
        has_next_page: false,
        last_message_id: 1,
      },
    });
    expect(parsed.response.push_message_list?.[0]?.shop_id).toBeNull();
    expect(parsed.response.push_message_list?.[0]?.code).toBe(12);
  });

  it('`data` continua uma STRING — o pacote nunca faz JSON.parse dela', () => {
    // ⚠️ Ler a string aqui seria decidir, dentro do pacote, o que fazer quando
    // ela não é legível — e essa decisão precisa virar uma linha durável, que
    // este pacote não tem onde escrever.
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [ENTRADA_PERDIDA],
        has_next_page: true,
        last_message_id: 176610,
      },
    });
    const bruto = parsed.response.push_message_list?.[0]?.data;
    expect(typeof bruto).toBe('string');
    expect(bruto).toBe(ENTRADA_PERDIDA.data);
    expect(parsed.response.has_next_page).toBe(true);
  });

  it('UMA entrada malformada não derruba a página — as outras 99 continuam legíveis', () => {
    // ⚠️ Um array Zod falha INTEIRO (#1488) e esta fila pagina por
    // CONFIRMAÇÃO: com um elemento estrito, uma entrada ruim rejeitaria a
    // página toda e esconderia tudo que está atrás dela por três dias.
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [
          ENTRADA_PERDIDA,
          { shop_id: 727720655, code: 3, data: '{"code":3}' }, // sem timestamp
          { shop_id: 727720655, timestamp: 1660123127, data: '{"code":3}' }, // sem code
          { shop_id: 727720655, code: 3, timestamp: 1660123127 }, // sem data
          ENTRADA_PERDIDA,
        ],
        has_next_page: false,
        last_message_id: 176610,
      },
    });
    const lista = parsed.response.push_message_list ?? [];
    expect(lista).toHaveLength(5);
    expect(lista[0]?.data).toBe(ENTRADA_PERDIDA.data);
    expect(lista[4]?.data).toBe(ENTRADA_PERDIDA.data);
    expect(lista[1]?.timestamp).toBeNull();
    expect(lista[2]?.code).toBeNull();
    // `data` ausente vira o texto JSON de `undefined`, que o leitor do app
    // parseia como `null` e para numa linha terminal — nunca um silêncio.
    expect(lista[3]?.data).toBe('null');
  });

  it('a tolerância NÃO engole um valor real — a coerção do wire vem antes dela', () => {
    // NEAR-MISS do teste acima: `'0'` e `'-3'` são valores LEGÍTIMOS que
    // `wireInt()` coage; se o `.catch` estivesse no lugar do parse, os dois
    // voltariam como null e a entrada perderia o código que a identifica.
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [{ ...ENTRADA_PERDIDA, code: '0', timestamp: '-3' }],
        has_next_page: false,
        last_message_id: 1,
      },
    });
    expect(parsed.response.push_message_list?.[0]?.code).toBe(0);
    expect(parsed.response.push_message_list?.[0]?.timestamp).toBe(-3);
  });

  it('`data` que chega como OBJETO é preservada em texto, nunca descartada', () => {
    // A forma "envelope inteiro numa string" é evidenciada só pelo exemplo. Se
    // a página um dia responder o objeto, o app recebe os MESMOS bytes que
    // teria parseado — e a leitura segue normal, sem linha parada.
    const envelope = { data: { ordersn: 'SN1' }, shop_id: 727720655, code: 3, timestamp: 1 };
    const parsed = shopeeLostPushSchema.parse({
      error: '',
      response: {
        push_message_list: [{ shop_id: 727720655, code: 3, timestamp: 1, data: envelope }],
        has_next_page: false,
        last_message_id: 1,
      },
    });
    const bruto = parsed.response.push_message_list?.[0]?.data;
    expect(typeof bruto).toBe('string');
    expect(JSON.parse(String(bruto))).toEqual(envelope);
  });

  it('has_next_page é um boolean ESTRITO — a string "false" falha', () => {
    // NEAR-MISS: uma string coagida é truthy, e este é o sinal que diz se
    // sobraram mensagens atrás das 100 desta página.
    expect(
      shopeeLostPushSchema.safeParse({
        error: '',
        response: { push_message_list: [], has_next_page: 'false', last_message_id: 1 },
      }).success,
    ).toBe(false);
  });

  it('a resposta do confirm é o envelope NU — não existe objeto response', () => {
    const parsed = shopeeConfirmLostPushSchema.parse({
      error: '',
      message: '',
      warning: '',
      request_id: '668ea92da2a19f7d2e72bf98bd530c41',
    });
    expect(parsed.request_id).toBe('668ea92da2a19f7d2e72bf98bd530c41');
    expect('response' in parsed).toBe(false);
    // E um envelope sem `error` continua sendo recusado, como em toda operação.
    expect(shopeeConfirmLostPushSchema.safeParse({ request_id: 'x' }).success).toBe(false);
  });
});

describe('a configuração de push do app', () => {
  it('lê o exemplo minúsculo "suspended" sem enum nenhum', () => {
    // ⚠️ A página se contradiz: a descrição diz `Normal/Warning/Suspended` e o
    // exemplo dela mesma diz `"suspended"`. Um enum estrito jogaria fora
    // justamente a leitura que o monitor precisa registrar.
    const parsed = shopeeAppPushConfigSchema.parse({
      error: '',
      response: {
        callback_url: 'https://open.shopee.com/',
        live_push_status: 'suspended',
        suspended_time: 1577416181,
        blocked_shop_id: [10010, 20020, 30030],
        push_config_on_list: [1, 2, 3],
        push_config_off_list: [4, 5, 6],
      },
    });
    expect(parsed.response.live_push_status).toBe('suspended');
    expect(parsed.response.suspended_time).toBe(1577416181);
    expect(parsed.response.blocked_shop_id).toEqual([10010, 20020, 30030]);
  });

  it('um live_push_status que ninguém viu antes PARSEIA — quem decide é o leitor', () => {
    const parsed = shopeeAppPushConfigSchema.parse({
      error: '',
      response: { live_push_status: 'Throttled' },
    });
    expect(parsed.response.live_push_status).toBe('Throttled');
  });

  it('as listas ausentes viram null, NUNCA [] — "a Shopee não disse" não é "está vazia"', () => {
    // NEAR-MISS que importa: `[]` afirmaria que nenhum código está desligado, e
    // o monitor leria uma configuração que ninguém verificou como saudável.
    const parsed = shopeeAppPushConfigSchema.parse({ error: '', response: {} });
    expect(parsed.response.blocked_shop_id).toBeNull();
    expect(parsed.response.push_config_on_list).toBeNull();
    expect(parsed.response.push_config_off_list).toBeNull();
    expect(parsed.response.suspended_time).toBeNull();
    expect(parsed.response.callback_url).toBeNull();
    expect(parsed.response.live_push_status).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                      A listagem de pedidos (passo 4/5)                      */
/* -------------------------------------------------------------------------- */

describe('a página de get_order_list', () => {
  it('`more` é um boolean ESTRITO — "false" em string FALHA, nunca vira "drenado"', () => {
    // ⚠️ `more` é o ÚNICO sinal de término do laço: uma string coagida é truthy,
    // então o erro numa direção pagina para sempre e, na outra, trunca uma
    // janela em silêncio.
    expect(
      shopeeOrderListSchema.safeParse({
        error: '',
        response: { more: 'false', next_cursor: '', order_list: [] },
      }).success,
    ).toBe(false);
    expect(
      shopeeOrderListSchema.parse({
        error: '',
        response: { more: false, next_cursor: '', order_list: [] },
      }).response.more,
    ).toBe(false);
  });

  it('next_cursor "" e ausente são ambos aceitos', () => {
    // `""` é o sentinela de drenado da própria Shopee; ausente é o que uma
    // página pode simplesmente não mandar. Quem decide o que fazer com os dois é
    // a app — aqui os dois têm de PARSEAR.
    expect(
      shopeeOrderListSchema.parse({
        error: '',
        response: { more: false, next_cursor: '', order_list: [] },
      }).response.next_cursor,
    ).toBe('');
    expect(
      shopeeOrderListSchema.parse({ error: '', response: { more: false, order_list: [] } }).response
        .next_cursor,
    ).toBeNull();
  });

  it('tolera a linha nua {order_sn} e a linha completa, mas RECUSA um order_sn vazio', () => {
    // NEAR-MISS: a página devolve linhas nuas mesmo quando se pede
    // `response_optional_fields=order_status`, então os opcionais são nulos. Já
    // um `order_sn` em branco não é uma linha tolerável — ele é o único dado
    // desta operação, e todas as linhas em branco colapsariam numa identidade só.
    const parsed = shopeeOrderListSchema.parse({
      error: '',
      response: {
        more: true,
        next_cursor: '20',
        order_list: [
          { order_sn: '201218V2Y6E59M' },
          {
            order_sn: '2404098R48U37H',
            order_status: 'READY_TO_SHIP',
            booking_sn: '2404098R48U37H',
          },
        ],
      },
    });
    expect(parsed.response.order_list[0]?.order_status).toBeNull();
    expect(parsed.response.order_list[0]?.booking_sn).toBeNull();
    expect(parsed.response.order_list[1]?.order_status).toBe('READY_TO_SHIP');

    expect(
      shopeeOrderListSchema.safeParse({
        error: '',
        response: { more: false, next_cursor: '', order_list: [{ order_sn: '' }] },
      }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                 O detalhe do pedido e o escrow (passo 5)                    */
/* -------------------------------------------------------------------------- */

/** ⚠️ Inventado, no formato da Shopee. Nunca um pedido real. */
const ORDER_SN_DETALHE = '220810QSK8S7BX';

/** O mínimo que uma linha de `order_list` precisa ter para parsear. */
function linhaDetalhe(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { order_sn: ORDER_SN_DETALHE, order_status: 'READY_TO_SHIP', ...extra };
}

function corpoDetalhe(...linhas: Record<string, unknown>[]) {
  return { error: '', response: { order_list: linhas } };
}

describe('o detalhe do pedido (get_order_detail)', () => {
  it('um número CITADO continua parseando — uma aspa não pode custar o pedido inteiro', () => {
    // ⚠️ A forma do #1087: um serializador que cita UM campo derrubava o recurso
    // todo, e o pedido ficava preso enquanto a fila repetia a mesma chamada.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          total_amount: '31.99',
          update_time: '1788973354',
          item_list: [{ item_id: '846056136', model_quantity_purchased: '2' }],
        }),
      ),
    );
    const linha = parsed.response.order_list[0]!;
    expect(linha.total_amount).toBe(31.99);
    expect(linha.update_time).toBe(1_788_973_354);
    expect(linha.item_list?.[0]?.item_id).toBe(846_056_136);
    expect(linha.item_list?.[0]?.model_quantity_purchased).toBe(2);
  });

  it('product_location_id parseia STRING e ARRAY — e os dois chegam na MESMA resposta', () => {
    // ⚠️ Fato medido no pedido de sandbox: array no item do pedido, string no
    // item do pacote, na mesma resposta. Dobrar um no outro perde metade.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          item_list: [{ item_id: 846_056_136, product_location_id: ['SGZ'] }],
          package_list: [{ package_number: 'OFG1', item_list: [{ product_location_id: 'SGZ' }] }],
        }),
      ),
    );
    const linha = parsed.response.order_list[0]!;
    expect(linha.item_list?.[0]?.product_location_id).toEqual(['SGZ']);
    expect(linha.package_list?.[0]?.item_list?.[0]?.product_location_id).toBe('SGZ');
  });

  it('⚠️ NEAR-MISS: um product_location_id de NÚMEROS é recusado — o campo é documentado string', () => {
    expect(
      shopeeOrderDetailSchema.safeParse(
        corpoDetalhe(linhaDetalhe({ item_list: [{ item_id: 1, product_location_id: [123] }] })),
      ).success,
    ).toBe(false);
  });

  it('parcel_chargeable_weight e parcel_chargeable_weight_gram sobrevivem SEPARADOS', () => {
    // ⚠️ A tabela documenta um, o exemplo manda o outro, e a unidade do primeiro
    // não está escrita em lugar nenhum. Declarar um só e ler como sinônimo é como
    // o legado escreveu gramas num campo de KG.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          package_list: [
            { package_number: 'A', parcel_chargeable_weight_gram: 500 },
            { package_number: 'B', parcel_chargeable_weight: 500 },
          ],
        }),
      ),
    );
    const pacotes = parsed.response.order_list[0]!.package_list!;
    expect(pacotes[0]?.parcel_chargeable_weight_gram).toBe(500);
    expect(pacotes[0]?.parcel_chargeable_weight).toBeNull();
    expect(pacotes[1]?.parcel_chargeable_weight).toBe(500);
    expect(pacotes[1]?.parcel_chargeable_weight_gram).toBeNull();
  });

  it('invoice_data distingue os TRÊS: null (não-BR), {} (sem NF-e) e populado', () => {
    // ⚠️ Um `.default({})` dobraria os dois primeiros, e é a diferença entre
    // "este pedido não é do Brasil" e "este pedido ainda não tem nota".
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({ order_sn: 'A1', invoice_data: null }),
        linhaDetalhe({ order_sn: 'B2', invoice_data: {} }),
        linhaDetalhe({
          order_sn: 'C3',
          invoice_data: { number: '123', status: 'valid', access_key: '3525' },
        }),
      ),
    );
    const [naoBr, semNota, comNota] = parsed.response.order_list;
    expect(naoBr?.invoice_data).toBeNull();
    expect(semNota?.invoice_data).not.toBeNull();
    expect(semNota?.invoice_data?.number).toBeNull();
    expect(comNota?.invoice_data?.number).toBe('123');
    expect(comNota?.invoice_data?.status).toBe('valid');

    // E o campo AUSENTE cai no mesmo lugar do não-BR: null.
    expect(
      shopeeOrderDetailSchema.parse(corpoDetalhe(linhaDetalhe())).response.order_list[0]
        ?.invoice_data,
    ).toBeNull();
  });

  it('um order_status que ninguém viu antes PARSEIA — quem decide a escada é o mapeador', () => {
    // ⚠️ Um enum estrito transformaria um décimo-segundo status numa falha de
    // parse do pedido INTEIRO. A resposta certa é importar e deixar o mapeador
    // dizer "fora da escada" com um estado ENUMERADO.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(linhaDetalhe({ order_status: 'SOMETHING_NEW' })),
    );
    expect(parsed.response.order_list[0]?.order_status).toBe('SOMETHING_NEW');
  });

  it('⚠️ NEAR-MISS: um order_sn em branco derruba a página, alto', () => {
    // Ele é a pré-imagem do id determinístico do pedido: em branco, TODAS as
    // linhas colapsam num documento só, em silêncio.
    expect(
      shopeeOrderDetailSchema.safeParse(corpoDetalhe(linhaDetalhe({ order_sn: '' }))).success,
    ).toBe(false);
    // ... e um order_status ausente também, porque a escada não tem o que ler.
    expect(
      shopeeOrderDetailSchema.safeParse({
        error: '',
        response: { order_list: [{ order_sn: ORDER_SN_DETALHE }] },
      }).success,
    ).toBe(false);
  });

  it('os ZEROS da Shopee chegam como zero, nunca como null — quem decide que zero é ausência é o leitor', () => {
    // ⚠️ Medido no pedido de sandbox: `actual_shipping_fee: 0` com o comprador
    // tendo pago 1,99. Um `??` nesses campos é um bug — e o schema não pode
    // esconder o zero, senão o leitor nem tem o que decidir.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          actual_shipping_fee: 0,
          estimated_shipping_fee: 1.99,
          edt_from: 0,
          edt_to: 0,
          pickup_done_time: 0,
          order_chargeable_weight_gram: 0,
        }),
      ),
    );
    const linha = parsed.response.order_list[0]!;
    expect(linha.actual_shipping_fee).toBe(0);
    expect(linha.estimated_shipping_fee).toBe(1.99);
    expect(linha.edt_from).toBe(0);
    expect(linha.edt_to).toBe(0);
    expect(linha.pickup_done_time).toBe(0);
    expect(linha.order_chargeable_weight_gram).toBe(0);

    // NEAR-MISS: AUSENTE é null, e é uma leitura diferente de zero.
    const semNada = shopeeOrderDetailSchema.parse(corpoDetalhe(linhaDetalhe())).response
      .order_list[0]!;
    expect(semNada.actual_shipping_fee).toBeNull();
    expect(semNada.edt_to).toBeNull();
  });

  it('model_id 0 é um VALOR (item sem variação), e ausente é null — os dois não se misturam', () => {
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          item_list: [{ item_id: 1, model_id: 0 }, { item_id: 2 }],
        }),
      ),
    );
    const itens = parsed.response.order_list[0]!.item_list!;
    expect(itens[0]?.model_id).toBe(0);
    expect(itens[1]?.model_id).toBeNull();
  });

  it('`promotion_id` acima de 2^53 NÃO derruba a página — vira a MESMA string opaca das outras duas posições', () => {
    // ⚠️ O terceiro sítio do defeito que o passo 12 consertou em `get_model_list`
    // e `get_item_promotion`. `promotion_id` é uint64 desde 2026-07-31, e sob
    // `wireInt()` o `.int()` do Zod 4 responde `too_big` acima de 2^53 — o que
    // derrubava o `get_order_detail` INTEIRO, e com ele a importação do pedido
    // (tráfego real), por um campo que ela nem lê.
    const grande = JSON.parse('9007199254740993') as number;
    const corpo = corpoDetalhe(
      linhaDetalhe({
        item_list: [
          {
            item_id: 2500139861,
            model_id: 2000458802,
            model_sku: 'SKU-AZUL-M',
            model_quantity_purchased: 2,
            promotion_type: 'flash_sale',
            promotion_id: grande,
          },
        ],
      }),
    );
    const lido = shopeeOrderDetailSchema.safeParse(corpo);
    expect(lido.error?.issues.map((i) => `${i.path.join('.')}:${i.code}`) ?? []).toEqual([]);
    expect(lido.success).toBe(true);

    const item = lido.data!.response.order_list[0]!.item_list![0]!;
    // O número JÁ chegou arredondado do `JSON.parse`; nenhum preprocess desfaz
    // isso, e `idOpacoExato` é quem diz. O que importa aqui é que a linha parseia.
    expect(item.promotion_id).toBe('9007199254740992');
    expect(idOpacoExato(grande)).toBe(false);
    // ...e TODO o resto da linha continua legível.
    expect(item.item_id).toBe(2500139861);
    expect(item.model_id).toBe(2000458802);
    expect(item.model_sku).toBe('SKU-AZUL-M');
    expect(item.model_quantity_purchased).toBe(2);
    expect(item.promotion_type).toBe('flash_sale');

    // PAR com as outras duas posições: o MESMO valor cru dá a MESMA string.
    const doModelo = shopeeModelSchema.parse({ model_id: 2000458802, promotion_id: grande });
    const daPromocao = shopeePromocaoDeItemSchema.parse({
      model_id: 2000458802,
      promotion_id: grande,
    });
    expect(item.promotion_id).toBe(doModelo.promotion_id);
    expect(item.promotion_id).toBe(daPromocao.promotion_id);

    // Em forma de STRING, um uint64 atravessa com os dígitos EXATOS.
    const citado = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({ item_list: [{ item_id: 1, promotion_id: '18446744073709551615' }] }),
      ),
    );
    expect(citado.response.order_list[0]!.item_list![0]!.promotion_id).toBe('18446744073709551615');
  });

  it('PAR: um `promotion_id` pequeno como NÚMERO e CITADO dá a mesma string; ⛔ QUASE-IGUAL: a string não é dobrada como número', () => {
    const linhas = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          item_list: [
            { item_id: 1, promotion_id: 123_456_789_012_345 },
            { item_id: 2, promotion_id: '123456789012345' },
            { item_id: 3, promotion_id: '0123456789012345' },
          ],
        }),
      ),
    ).response.order_list[0]!.item_list!;
    // PAR: número e string do mesmo id são o mesmo id opaco.
    expect(linhas[0]!.promotion_id).toBe('123456789012345');
    expect(typeof linhas[0]!.promotion_id).toBe('string');
    expect(linhas[1]!.promotion_id).toBe(linhas[0]!.promotion_id);
    // ⛔ QUASE-IGUAL: o preprocess só transforma NÚMERO em dígitos; uma string
    // passa intacta. Um id opaco com zero à esquerda é OUTRO id — sob
    // `wireInt()` os dois virariam o mesmo número.
    expect(linhas[2]!.promotion_id).toBe('0123456789012345');
    expect(linhas[2]!.promotion_id).not.toBe(linhas[0]!.promotion_id);
  });

  it('`promotion_id` ausente e `null` são null; o `0` do pedido de sandbox é um VALOR (`"0"`), não ausência', () => {
    // ⚠️ O pedido de sandbox SG manda `promotion_id: 0` num item sem promoção.
    // O schema não decide que zero é "sem promoção" — quem decidiria é um
    // leitor, e hoje nenhum lê o campo. Ausente e `null` continuam `null`.
    const linhas = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          item_list: [
            { item_id: 1 },
            { item_id: 2, promotion_id: null },
            { item_id: 3, promotion_id: 0 },
          ],
        }),
      ),
    ).response.order_list[0]!.item_list!;
    expect(linhas[0]!.promotion_id).toBeNull();
    expect(linhas[1]!.promotion_id).toBeNull();
    expect(linhas[2]!.promotion_id).toBe('0');
    expect(linhas[2]!.promotion_id).not.toBeNull();
  });

  it('nenhuma das três posições de `promotion_id` no módulo é `wireInt()`', () => {
    // O backstop de fonte: o teste 21 do passo 12 fatia só a seção do passo 9, e
    // foi exatamente assim que este terceiro sítio sobreviveu ao conserto dos
    // outros dois. Aqui o escopo é o ARQUIVO inteiro, só as linhas de código.
    const codigo = semComentarios(FONTE_TYPES);
    expect(codigo).not.toContain('promotion_id: wireInt()');
    expect(
      codigo.split('\n').filter((l) => l.includes('promotion_id: shopeeIdOpaco()')),
    ).toHaveLength(3);
  });

  it('`edt` carrega o TIPO que chegou, seja ele qual for — é o que responde o registro', () => {
    // O request pede o token `edt`; a resposta traz `edt_from`/`edt_to` e nenhum
    // `edt`. Carregado como `unknown` para que o leitor logue o tipo UMA vez, sem
    // mudar schema e sem chutar forma.
    const comObjeto = shopeeOrderDetailSchema.parse(
      corpoDetalhe(linhaDetalhe({ edt: { from: 1, to: 2 } })),
    ).response.order_list[0]!;
    expect(comObjeto.edt).toEqual({ from: 1, to: 2 });

    const comLista = shopeeOrderDetailSchema.parse(corpoDetalhe(linhaDetalhe({ edt: [1, 2] })))
      .response.order_list[0]!;
    expect(comLista.edt).toEqual([1, 2]);

    expect(
      shopeeOrderDetailSchema.parse(corpoDetalhe(linhaDetalhe())).response.order_list[0]?.edt,
    ).toBeNull();
  });

  it('pending_terms é lista de string quando pedido, e null quando NÃO foi pedido', () => {
    // ⚠️ `null` = "não perguntamos" (a flag não foi enviada); `[]` = "perguntamos
    // e não há". Um `.default([])` afirmaria a segunda coisa sempre.
    const comFlag = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({ order_status: 'PENDING', pending_terms: ['SYSTEM_PENDING', 'KYC_PENDING'] }),
      ),
    ).response.order_list[0]!;
    expect(comFlag.pending_terms).toEqual(['SYSTEM_PENDING', 'KYC_PENDING']);

    expect(
      shopeeOrderDetailSchema.parse(corpoDetalhe(linhaDetalhe())).response.order_list[0]
        ?.pending_terms,
    ).toBeNull();
  });

  it('o endereço mascarado PARSEIA — julgar o valor não é papel do schema', () => {
    // As duas formas de máscara já vistas: as estrelas parciais do exemplo da
    // página (VN) e o `"****"` inteiro do pedido de sandbox. Nenhuma falha aqui;
    // quem recusa é `valorUtilizavel`, em packages/schemas.
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({
          recipient_address: {
            name: 'P******n',
            phone: '******64',
            town: '',
            district: '',
            city: '',
            state: '',
            region: 'VN',
            zipcode: '',
            full_address: 'Ấp******',
          },
        }),
        linhaDetalhe({
          order_sn: 'SG1',
          region: 'SG',
          recipient_address: { name: '****', phone: '****', region: 'SG', zipcode: '138522' },
        }),
      ),
    );
    expect(parsed.response.order_list[0]?.recipient_address?.name).toBe('P******n');
    expect(parsed.response.order_list[1]?.recipient_address?.name).toBe('****');
    // ⚠️ A region do ENDEREÇO é mascarável; a do PEDIDO é a que se lê.
    expect(parsed.response.order_list[1]?.region).toBe('SG');
  });

  it('campos que a Shopee inventar amanhã atravessam pelo passthrough, sem falhar', () => {
    const parsed = shopeeOrderDetailSchema.parse(
      corpoDetalhe(
        linhaDetalhe({ campo_novo_da_shopee: 'x', item_list: [{ item_id: 1, novo: 2 }] }),
      ),
    );
    const linha = parsed.response.order_list[0]!;
    expect((linha as Record<string, unknown>).campo_novo_da_shopee).toBe('x');
    expect((linha.item_list![0] as unknown as Record<string, unknown>).novo).toBe(2);
  });
});

describe('o escrow do pedido (get_escrow_detail)', () => {
  function corpoEscrow(income: Record<string, unknown> = {}) {
    return {
      error: '',
      response: {
        order_sn: ORDER_SN_DETALHE,
        buyer_user_name: 'comprador-inventado',
        return_order_sn_list: [],
        order_income: income,
      },
    };
  }

  it('kit_items parseia como OBJETO singular e como ARRAY — o leitor é quem normaliza', () => {
    // ⚠️ A página tipa um objeto só; um kit de vários componentes não tem forma
    // documentada. Um schema só-objeto recusaria o kit real e custaria o dinheiro
    // do pedido inteiro.
    const objeto = shopeeEscrowDetailSchema.parse(
      corpoEscrow({
        items: [
          {
            item_id: 1,
            is_kit: true,
            kit_items: { original_product_id: 800062998, total_qty: 2 },
          },
        ],
      }),
    ).response.order_income!.items![0]!;
    expect(Array.isArray(objeto.kit_items)).toBe(false);
    expect((objeto.kit_items as { original_product_id: number | null }).original_product_id).toBe(
      800_062_998,
    );

    const lista = shopeeEscrowDetailSchema.parse(
      corpoEscrow({
        items: [
          {
            item_id: 1,
            is_kit: true,
            kit_items: [
              { original_product_id: 1, original_model_id: 10 },
              { original_product_id: 2, original_model_id: 20 },
            ],
          },
        ],
      }),
    ).response.order_income!.items![0]!;
    expect(Array.isArray(lista.kit_items)).toBe(true);
    expect((lista.kit_items as { original_model_id: number | null }[])[1]?.original_model_id).toBe(
      20,
    );
  });

  it('⚠️ NEAR-MISS: um id FRACIONÁRIO em kit_items é recusado — arredondar um id inventa um valor', () => {
    // O exemplo da página manda `0.1` em TODOS os ids do kit; é o valor de
    // preenchimento dela para float, não um dado. `wireInt()` recusa alto em vez
    // de arredondar para um id que ninguém consegue recuperar.
    const resultado = shopeeEscrowDetailSchema.safeParse(
      corpoEscrow({ items: [{ item_id: 1, kit_items: { original_product_id: 0.1 } }] }),
    );
    expect(resultado.success).toBe(false);
    expect(JSON.stringify(resultado.error?.issues)).toContain('kit_items');

    // ... e o mesmo id CITADO como inteiro passa, porque a tolerância é sobre a
    // aspa, nunca sobre o valor.
    expect(
      shopeeEscrowDetailSchema.parse(
        corpoEscrow({ items: [{ item_id: 1, kit_items: { original_product_id: '800062998' } }] }),
      ).response.order_income!.items![0]!.kit_items,
    ).toEqual({
      original_product_id: 800_062_998,
      original_model_id: null,
      total_qty: null,
      original_price: null,
      proportional_price: null,
    });
  });

  it('is_kit ausente é null ("não sabemos"), nunca false', () => {
    // O campo só existe para vendedor BR local. `false` afirmaria que a linha NÃO
    // é kit numa resposta que não fala sobre kits.
    const item = shopeeEscrowDetailSchema.parse(corpoEscrow({ items: [{ item_id: 1 }] })).response
      .order_income!.items![0]!;
    expect(item.is_kit).toBeNull();
    expect(item.kit_items).toBeNull();
  });

  it('discounted_price e order_discounted_price ficam SEPARADOS', () => {
    // A página nomeia um, a lista dos "subtotais" nomeia o outro. Dobrar os dois
    // faria o que a Shopee realmente manda ler `null` para sempre.
    const income = shopeeEscrowDetailSchema.parse(
      corpoEscrow({ order_discounted_price: 100, escrow_amount: 90 }),
    ).response.order_income!;
    expect(income.order_discounted_price).toBe(100);
    expect(income.discounted_price).toBeNull();
    expect(income.escrow_amount).toBe(90);
  });

  it('buyer_user_name NÃO é dobrado com o buyer_username do detalhe', () => {
    const parsed = shopeeEscrowDetailSchema.parse(corpoEscrow());
    expect(parsed.response.buyer_user_name).toBe('comprador-inventado');
    expect('buyer_username' in parsed.response).toBe(false);
  });

  it('dinheiro NEGATIVO parseia — a própria página manda final_shipping_fee: -10', () => {
    const income = shopeeEscrowDetailSchema.parse(
      corpoEscrow({
        items: [{ item_id: 1, seller_discount: -1.5, discounted_price: 15 }],
        buyer_paid_shipping_fee: 1.99,
      }),
    ).response.order_income!;
    expect(income.items![0]?.seller_discount).toBe(-1.5);
    expect(income.buyer_paid_shipping_fee).toBe(1.99);
  });

  it('os campos que NINGUÉM declarou atravessam pelo passthrough', () => {
    // ⚠️ `commission_fee` e `service_fee` estavam AQUI enquanto eram só passageiros;
    // o passo 6 os DECLAROU (com mais dezesseis), e a asserção deles mudou de casa
    // para `describe('os campos de tarifa do escrow (passo 6)')`. O que sobra aqui
    // é o que continua sem leitor: a Shopee manda ~70 floats que ninguém nomeia.
    // (`order_adjustment` saiu daqui quando a auditoria de devolução o DECLAROU —
    // o teste abaixo.)
    const parsed = shopeeEscrowDetailSchema.parse(corpoEscrow({ withholding_tax: 2.5 }));
    const income = parsed.response.order_income as unknown as Record<string, unknown>;
    expect(income.withholding_tax).toBe(2.5);
  });

  it('auditoria de devolução: order_adjustment é DECLARADO, tolerante por linha e por lista', () => {
    // Valores de MENTIRA. Uma linha ilegível vira `null` no lugar (o leitor
    // conta), uma lista ilegível vira `null` — e nenhuma das duas derruba o
    // escrow, que é o dinheiro do pedido.
    const parsed = shopeeEscrowDetailSchema.parse(
      corpoEscrow({
        order_adjustment: [
          {
            amount: -10.1,
            adjustment_reason: 'Return Handling Fee deduction',
            date: 1_790_000_000,
          },
          'linha-quebrada',
        ],
        reverse_shipping_fee: 15.5,
        rsf_seller_protection_fee_claim_amount: '5.5',
        final_return_to_seller_shipping_fee: 0,
        total_adjustment_amount: -10.1,
      }),
    );
    const income = parsed.response.order_income;
    expect(income?.order_adjustment).toEqual([
      {
        amount: -10.1,
        adjustment_reason: 'Return Handling Fee deduction',
        date: 1_790_000_000,
        currency: null,
      },
      null,
    ]);
    expect(income?.reverse_shipping_fee).toBe(15.5);
    expect(income?.rsf_seller_protection_fee_claim_amount).toBe(5.5);
    expect(income?.final_return_to_seller_shipping_fee).toBe(0);

    const listaQuebrada = shopeeEscrowDetailSchema.parse(
      corpoEscrow({ order_adjustment: 'nao-e-lista' }),
    );
    expect(listaQuebrada.response.order_income?.order_adjustment).toBeNull();
    // QUASE-IGUAL: ausente também é `null` — nunca `[]`, que diria "nenhum ajuste".
    const ausente = shopeeEscrowDetailSchema.parse(corpoEscrow({}));
    expect(ausente.response.order_income?.order_adjustment).toBeNull();
    expect(ausente.response.order_income?.reverse_shipping_fee).toBeNull();
  });

  it('order_income ausente é null — "não veio" não é "zerado"', () => {
    const parsed = shopeeEscrowDetailSchema.parse({
      error: '',
      response: { order_sn: ORDER_SN_DETALHE },
    });
    expect(parsed.response.order_income).toBeNull();
    expect(parsed.response.return_order_sn_list).toBeNull();
  });

  it('⚠️ NEAR-MISS: um order_sn em branco na resposta do escrow derruba o parse', () => {
    expect(
      shopeeEscrowDetailSchema.safeParse({ error: '', response: { order_sn: '' } }).success,
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*         O dinheiro do escrow e a liquidação (passo 6)                       */
/* -------------------------------------------------------------------------- */

/**
 * O corpo REAL que a Shopee devolveu para o pedido do sandbox de Singapura,
 * commitado em `apps/shopee/lib/shopee/fixtures/__wire__/`.
 *
 * ⚠️ Lido do arquivo, não copiado para cá. Uma cópia dos números seria o espelho
 * que a CLAUDE.md da raiz descreve: dois lugares afirmando o mesmo fato do wire,
 * livres para divergir devagar e ficarem os dois verdes. O arquivo é a
 * autoridade; se ele mudar de lugar, este teste QUEBRA, que é o sinal certo.
 */
const CORPO_ESCROW_SG: unknown = JSON.parse(
  readFileSync(
    new URL(
      '../../../../apps/shopee/lib/shopee/fixtures/__wire__/get_escrow_detail.qty2-sg.json',
      import.meta.url,
    ),
    'utf8',
  ),
);

function rendaEscrow(income: Record<string, unknown> = {}, resto: Record<string, unknown> = {}) {
  return {
    error: '',
    response: { order_sn: ORDER_SN_DETALHE, order_income: income, ...resto },
  };
}

describe('os campos de tarifa do escrow (passo 6)', () => {
  it('16 — os 18 campos declarados leem o corpo REAL do sandbox SG: 16 valores e o par BR `net_*` em null', () => {
    const income = shopeeEscrowDetailSchema.parse(CORPO_ESCROW_SG).response.order_income!;

    // Os três da FAQ 479 — o que vira `tarifas` no pagamento.
    expect(income.commission_fee).toBe(0.65);
    expect(income.service_fee).toBe(0);
    expect(income.seller_transaction_fee).toBe(0.64);
    // O rollup e a metade dele que a Shopee também manda.
    expect(income.credit_card_transaction_fee).toBe(0.64);
    expect(income.buyer_transaction_fee).toBe(0);
    // O resto do bloco declarado.
    expect(income.escrow_amount).toBe(30.7);
    expect(income.escrow_amount_after_adjustment).toBe(30.7);
    expect(income.buyer_total_amount).toBe(31.99);
    expect(income.campaign_fee).toBe(0);
    expect(income.pix_discount).toBe(0);
    expect(income.seller_return_refund).toBe(0);
    expect(income.drc_adjustable_refund).toBe(0);
    expect(income.total_adjustment_amount).toBe(0);
    expect(income.shipping_seller_protection_fee_amount).toBe(0);
    expect(income.final_shipping_fee).toBe(0);
    expect(income.seller_order_processing_fee).toBe(0);
    expect(income.order_ams_commission_fee).toBe(0);
    expect(income.escrow_tax).toBe(0);

    // ⚠️ O par BR está AUSENTE deste corpo (é de Singapura), e ausente lê `null`
    // — "não veio", nunca "zero". Um `.default(0)` aqui faria uma tarifa líquida
    // BR não enviada parecer uma tarifa de verdade valendo nada.
    expect(income.net_commission_fee).toBeNull();
    expect(income.net_service_fee).toBeNull();
    expect(income.net_commission_fee).not.toBe(0);
  });

  it('16b — ⚠️ NEAR-MISS: `credit_card_transaction_fee` e `seller_transaction_fee` são campos SEPARADOS', () => {
    // ⚠️ No corpo SG os dois valem 0.64, porque `buyer_transaction_fee` é 0 e o
    // primeiro é definido pela página como a SOMA dos dois. Ou seja: naquele
    // corpo, trocar um pelo outro não muda nada. É por isso que a separação
    // precisa de um vetor onde eles DIFEREM.
    const income = shopeeEscrowDetailSchema.parse(
      rendaEscrow({
        seller_transaction_fee: 0.64,
        buyer_transaction_fee: 0.1,
        credit_card_transaction_fee: 0.74,
      }),
    ).response.order_income!;

    expect(income.seller_transaction_fee).toBe(0.64);
    expect(income.buyer_transaction_fee).toBe(0.1);
    expect(income.credit_card_transaction_fee).toBe(0.74);
    expect(income.credit_card_transaction_fee).not.toBe(income.seller_transaction_fee);
  });

  it('17 — `tenure_info_list` parseia nas TRÊS formas observadas, e `"N/A"` continua STRING', () => {
    // (1) A forma da página: UM objeto, `instalment_plan` string.
    const objeto = shopeeEscrowDetailSchema.parse(
      rendaEscrow({
        tenure_info_list: { payment_channel_name: 'Banco Inventado', instalment_plan: '3' },
      }),
    ).response.order_income!.tenure_info_list!;
    expect(Array.isArray(objeto)).toBe(false);
    const singular = objeto as { payment_channel_name: string | null; instalment_plan: unknown };
    expect(singular.payment_channel_name).toBe('Banco Inventado');
    // ⚠️ `z.string()` vem PRIMEIRO na união: `'3'` continua a STRING '3'.
    expect(singular.instalment_plan).toBe('3');
    expect(typeof singular.instalment_plan).toBe('string');
    expect(singular.instalment_plan).not.toBe(3);

    // (2) O anúncio 1080: ARRAY, `instalment_plan` INTEIRO.
    const lista = shopeeEscrowDetailSchema.parse(
      rendaEscrow({
        tenure_info_list: [
          { payment_channel_name: 'Banco Inventado', instalment_plan: 1 },
          { payment_channel_name: 'Outro Banco', instalment_plan: 3 },
        ],
      }),
    ).response.order_income!.tenure_info_list!;
    expect(Array.isArray(lista)).toBe(true);
    const entradas = lista as { instalment_plan: unknown }[];
    expect(entradas[0]?.instalment_plan).toBe(1);
    expect(entradas[1]?.instalment_plan).toBe(3);
    expect(typeof entradas[1]?.instalment_plan).toBe('number');

    // (3) O corpo REAL do sandbox: array de UM, `"N/A"`, sem canal.
    const real =
      shopeeEscrowDetailSchema.parse(CORPO_ESCROW_SG).response.order_income!.tenure_info_list!;
    expect(Array.isArray(real)).toBe(true);
    const doSandbox = real as { payment_channel_name: string | null; instalment_plan: unknown }[];
    expect(doSandbox).toHaveLength(1);
    // ⚠️ `"N/A"` é um VALOR, não um ausente. Quem dobra isso para 1 parcela é o
    // leitor em `apps/shopee`; o pacote registra o que chegou.
    expect(doSandbox[0]?.instalment_plan).toBe('N/A');
    expect(doSandbox[0]?.payment_channel_name).toBeNull();

    // E ausente é `null`, nunca uma lista vazia inventada.
    expect(
      shopeeEscrowDetailSchema.parse(rendaEscrow()).response.order_income!.tenure_info_list,
    ).toBeNull();
  });

  it('18 — ⚠️ `order_income.pix_discount` e `buyer_payment_info.discount_pix` NÃO são dobrados', () => {
    // Duas grafias, dois relógios: um se move até o pedido completar, o outro é
    // o instantâneo do checkout. Ler um pelo outro daria um número certo num
    // pedido calado e silenciosamente velho num pedido com reembolso.
    const parsed = shopeeEscrowDetailSchema.parse(
      rendaEscrow({ pix_discount: 5 }, { buyer_payment_info: { discount_pix: 0 } }),
    );
    expect(parsed.response.order_income!.pix_discount).toBe(5);
    expect(parsed.response.buyer_payment_info!.discount_pix).toBe(0);

    // NEAR-MISS na direção oposta: trocar os valores troca as leituras, então
    // nenhum dos dois está lendo o outro por acidente.
    const trocado = shopeeEscrowDetailSchema.parse(
      rendaEscrow({ pix_discount: 0 }, { buyer_payment_info: { discount_pix: 5 } }),
    );
    expect(trocado.response.order_income!.pix_discount).toBe(0);
    expect(trocado.response.buyer_payment_info!.discount_pix).toBe(5);

    // E o campo do outro lado não vaza para cá: `discount_pix` não existe em
    // `order_income` neste corpo, e continua indefinido em vez de virar 5.
    expect((trocado.response.order_income as unknown as Record<string, unknown>).discount_pix).toBe(
      undefined,
    );
  });

  it('19 — `buyer_payment_info` tem sete campos TIPADOS e o resto atravessa pelo passthrough', () => {
    const info = shopeeEscrowDetailSchema.parse(CORPO_ESCROW_SG).response.buyer_payment_info!;

    expect(info.is_paid_by_credit_card).toBe(false);
    expect(info.buyer_payment_method).toBe('Apple Pay');
    expect(info.buyer_total_amount).toBe(31.99);
    expect(info.initial_buyer_txn_fee).toBe(0);
    expect(info.icms_tax_amount).toBe(0);
    expect(info.iof_tax_amount).toBe(0);
    expect(info.discount_pix).toBe(0);
    // 33 chaves no corpo real; as outras 26 continuam chegando.
    expect((info as unknown as Record<string, unknown>).vat).toBe(0);
    expect((info as unknown as Record<string, unknown>).merchant_subtotal).toBe(30);

    // ⚠️ `null` num pedido não-BR: a CHAVE vem, o valor é nulo. Distinto de
    // "não veio chave nenhuma", e as duas leituras dão `null` sem inventar `{}`.
    expect(
      shopeeEscrowDetailSchema.parse(rendaEscrow({}, { buyer_payment_info: null })).response
        .buyer_payment_info,
    ).toBeNull();
    expect(shopeeEscrowDetailSchema.parse(rendaEscrow()).response.buyer_payment_info).toBeNull();
  });

  it('19b — ⚠️ NEAR-MISS: os dois `buyer_total_amount` podem DISCORDAR e cada um continua legível', () => {
    // O de `buyer_payment_info` é o instantâneo INICIAL do checkout ("not updated
    // after return/refund"); o de `order_income` se move. Dobrá-los faria um
    // pedido reembolsado ler o número errado sem nada dizer.
    const parsed = shopeeEscrowDetailSchema.parse(
      rendaEscrow(
        { buyer_total_amount: 20 },
        { buyer_payment_info: { buyer_total_amount: 31.99 } },
      ),
    );
    expect(parsed.response.order_income!.buyer_total_amount).toBe(20);
    expect(parsed.response.buyer_payment_info!.buyer_total_amount).toBe(31.99);
  });

  it('20 — números CITADOS parseiam nos dois schemas novos; um id fracionário NÃO é arredondado', () => {
    // A tolerância do #1087: um serializador que cita UM campo não pode custar o
    // dinheiro do pedido nem a semana inteira de liquidação.
    const income = shopeeEscrowDetailSchema.parse(
      rendaEscrow({ escrow_amount: '30.7', commission_fee: '0.65', escrow_tax: '0' }),
    ).response.order_income!;
    expect(income.escrow_amount).toBe(30.7);
    expect(income.commission_fee).toBe(0.65);
    expect(income.escrow_tax).toBe(0);

    const page = shopeeEscrowListSchema.parse({
      error: '',
      response: {
        more: false,
        escrow_list: [
          { order_sn: ORDER_SN_DETALHE, payout_amount: '30.7', escrow_release_time: '1651849648' },
        ],
      },
    }).response;
    expect(page.escrow_list[0]?.payout_amount).toBe(30.7);
    expect(page.escrow_list[0]?.escrow_release_time).toBe(1_651_849_648);

    // ⚠️ NEAR-MISS: a tolerância é sobre a ASPA, nunca sobre o valor. Um
    // `escrow_release_time` fracionário é recusado por `wireInt()` e a linha
    // inteira vira a sentinela `null` — arredondar um instante de liberação
    // inventaria a marca-d'água da liquidação.
    const comFracao = shopeeEscrowListSchema.parse({
      error: '',
      response: {
        more: false,
        escrow_list: [
          { order_sn: ORDER_SN_DETALHE, payout_amount: 1, escrow_release_time: '1651849648.5' },
        ],
      },
    }).response;
    expect(comFracao.escrow_list[0]).toBeNull();
  });

  it('21 — dinheiro NEGATIVO parseia: a própria página manda `final_shipping_fee: -10`', () => {
    // Nenhum limite é declarado em campo nenhum deste bloco, e é deliberado: um
    // `.min(0)` faria a página recusar o exemplo dela mesma.
    const income = shopeeEscrowDetailSchema.parse(
      rendaEscrow({ final_shipping_fee: -10, total_adjustment_amount: -2.5 }),
    ).response.order_income!;
    expect(income.final_shipping_fee).toBe(-10);
    expect(income.total_adjustment_amount).toBe(-2.5);

    // E citado também, pela mesma razão do teste 20.
    expect(
      shopeeEscrowDetailSchema.parse(rendaEscrow({ final_shipping_fee: '-10' })).response
        .order_income!.final_shipping_fee,
    ).toBe(-10);
  });
});

/* -------------------------------------------------------------------------- */
/*                   O detalhe do pacote (passo 7)                             */
/* -------------------------------------------------------------------------- */

/** ⚠️ Inventado. Nunca um package_number real. */
const PACOTE = 'OFG242672552205937';
const PACOTE_2 = 'OFG242672552205938';
const ORDER_SN_PACOTE = '220831EGF1JMXF';

/** Uma linha mínima e VÁLIDA — só as duas identidades estritas. */
function linhaPacote(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { order_sn: ORDER_SN_PACOTE, package_number: PACOTE, ...extra };
}

function corpoPacote(...linhas: unknown[]): Record<string, unknown> {
  return { error: '', request_id: 'req-pacote', response: { package_list: linhas } };
}

/**
 * Os OITO campos que esta página traz e que o schema DELIBERADAMENTE não
 * declara — sete no nível do pacote e `prescription_reject_reason` um nível
 * abaixo, no item.
 */
const CHAVES_PII_NAO_DECLARADAS = [
  'recipient_address',
  'driver_info',
  'virtual_contact_number',
  'package_query_number',
  'prescription_images',
  'pharmacist_name',
  'buyer_proof_of_collection',
  'prescription_reject_reason',
] as const;

describe('o detalhe do pacote (get_package_detail, passo 7)', () => {
  it('1 — a linha RECUSA um `order_sn` em branco e um `package_number` em branco, alto e claro', () => {
    // ⚠️ As duas são identidades: a primeira é a pré-imagem do id determinístico
    // do pedido, a segunda é por onde o chamador reconcilia. Uma em branco
    // colapsaria todas essas linhas num pacote só.
    const semPedido = shopeePackageDetailRowSchema.safeParse(linhaPacote({ order_sn: '' }));
    expect(semPedido.success).toBe(false);
    expect(semPedido.error?.issues.map((i) => i.path.join('.'))).toContain('order_sn');

    const semPacote = shopeePackageDetailRowSchema.safeParse(linhaPacote({ package_number: '' }));
    expect(semPacote.success).toBe(false);
    expect(semPacote.error?.issues.map((i) => i.path.join('.'))).toContain('package_number');

    // ÂNCORA: a MESMA linha com as duas identidades preenchidas parseia.
    expect(shopeePackageDetailRowSchema.safeParse(linhaPacote()).success).toBe(true);
  });

  it('2 — `fulfillment_status` aceita um token que ninguém viu: quem julga é a dobra, não o schema', () => {
    // ⚠️ Um décimo-segundo token inventado pela Shopee amanhã não pode derrubar
    // a leitura de remessa do pedido inteiro. O leitor dobra e registra o token
    // desconhecido; o schema só transporta.
    const linha = shopeePackageDetailRowSchema.parse(
      linhaPacote({ fulfillment_status: 'LOGISTICS_TELEPORTED' }),
    );
    expect(linha.fulfillment_status).toBe('LOGISTICS_TELEPORTED');

    // E os onze documentados continuam passando, um a um.
    for (const token of SHOPEE_PACKAGE_FULFILLMENT_STATUS) {
      expect(
        shopeePackageDetailRowSchema.parse(linhaPacote({ fulfillment_status: token }))
          .fulfillment_status,
      ).toBe(token);
    }

    // Ausente é `null`, nunca uma string vazia inventada.
    expect(shopeePackageDetailRowSchema.parse(linhaPacote()).fulfillment_status).toBeNull();
  });

  it('3 — `tracking_number: "-"` sobrevive VERBATIM: a sentinela é da app, não do schema', () => {
    // ⚠️ Normalizar aqui esconderia de um fixture capturado exatamente o fato de
    // wire que o fixture existe para registrar. Esta página manda `-` em
    // `tracking_number`, `item_sku`, `model_sku` e `virtual_contact_number`.
    const linha = shopeePackageDetailRowSchema.parse(
      linhaPacote({
        tracking_number: '-',
        item_list: [{ item_id: 2_200_149_592, item_sku: '-', model_sku: '-' }],
      }),
    );
    expect(linha.tracking_number).toBe('-');
    expect(linha.item_list?.[0]?.item_sku).toBe('-');
    expect(linha.item_list?.[0]?.model_sku).toBe('-');

    // NEAR-MISS: um número REAL com traço no meio atravessa igualzinho — nada
    // aqui olha para dentro do valor.
    expect(
      shopeePackageDetailRowSchema.parse(linhaPacote({ tracking_number: 'BR-123' }))
        .tracking_number,
    ).toBe('BR-123');
  });

  it('4 — um `update_time` CITADO parseia; `"1.5e9"` NÃO — a tolerância é sobre a aspa, nunca sobre a forma', () => {
    // A tolerância do #1087: um serializador que cita UM campo não pode custar o
    // pacote inteiro. Mas um expoente é um palpite sobre o que o provedor quis
    // dizer, e um instante inventado é pior que uma linha recusada.
    const citado = shopeePackageDetailRowSchema.parse(
      linhaPacote({ update_time: '1661950674', ship_by_date: '1662209873' }),
    );
    expect(citado.update_time).toBe(1_661_950_674);
    expect(citado.ship_by_date).toBe(1_662_209_873);

    const expoente = shopeePackageDetailRowSchema.safeParse(linhaPacote({ update_time: '1.5e9' }));
    expect(expoente.success).toBe(false);
    expect(expoente.error?.issues.map((i) => i.path.join('.'))).toContain('update_time');

    // E na LISTA, a linha com expoente vira a sentinela `null` — as outras ficam.
    const pagina = shopeePackageDetailSchema.parse(
      corpoPacote(linhaPacote({ update_time: '1.5e9' }), linhaPacote({ package_number: PACOTE_2 })),
    ).response;
    expect(pagina.package_list[0]).toBeNull();
    expect(pagina.package_list[1]?.package_number).toBe(PACOTE_2);
  });

  it('5 — o zero-fill sobrevive como `0`, nunca como `null`: quem decide que zero é ausência é o leitor', () => {
    // ⚠️ A Shopee preenche numéricos ausentes com zero, e o exemplo desta página
    // manda `tracking_number_expiration_date: 0`, `pickup_done_time: 0`,
    // `parcel_chargeable_weight_gram: 0` e `group_shipment_id: 0`. Um `??` em
    // qualquer um deles é um bug — e `logistics_channel_id: 0` como canal é um
    // canal que não existe.
    const linha = shopeePackageDetailRowSchema.parse(
      linhaPacote({
        ship_by_date: 0,
        logistics_channel_id: 0,
        pickup_done_time: 0,
        group_shipment_id: 0,
        parcel_chargeable_weight_gram: 0,
      }),
    );
    expect(linha.ship_by_date).toBe(0);
    expect(linha.logistics_channel_id).toBe(0);
    expect(linha.pickup_done_time).toBe(0);
    expect(linha.group_shipment_id).toBe(0);
    expect(linha.parcel_chargeable_weight_gram).toBe(0);

    // NEAR-MISS: AUSENTE é `null`, e os dois casos continuam distinguíveis.
    const vazia = shopeePackageDetailRowSchema.parse(linhaPacote());
    expect(vazia.ship_by_date).toBeNull();
    expect(vazia.logistics_channel_id).toBeNull();
  });

  it('6 — os três arrays têm 11 / 13 / 36 membros, e o de 13 é superconjunto ESTRITO do de 11 pelos dois valores nomeados', () => {
    expect(SHOPEE_PACKAGE_FULFILLMENT_STATUS).toHaveLength(11);
    expect(SHOPEE_LOGISTICS_STATUS).toHaveLength(13);
    expect(SHOPEE_TRACKING_LOGISTICS_STATUS).toHaveLength(36);

    // Cada um sem repetição — uma lista transcrita à mão é onde um valor duplica.
    expect(new Set(SHOPEE_PACKAGE_FULFILLMENT_STATUS).size).toBe(11);
    expect(new Set(SHOPEE_LOGISTICS_STATUS).size).toBe(13);
    expect(new Set(SHOPEE_TRACKING_LOGISTICS_STATUS).size).toBe(36);

    // ⚠️ O delta do `guide 229`, valor a valor: "Due to legacy logic, the package
    // logistics status in get_order_detail will return 2 additional values".
    const extras = SHOPEE_LOGISTICS_STATUS.filter(
      (v) => !(SHOPEE_PACKAGE_FULFILLMENT_STATUS as readonly string[]).includes(v),
    );
    expect(extras).toEqual(['LOGISTICS_PENDING_ARRANGE', 'LOGISTICS_COD_REJECTED']);
    // E nada do lado de 11 ficou de fora do de 13.
    expect(
      SHOPEE_PACKAGE_FULFILLMENT_STATUS.filter(
        (v) => !(SHOPEE_LOGISTICS_STATUS as readonly string[]).includes(v),
      ),
    ).toEqual([]);
  });

  it('7 — ⚠️ `FAILED_DELIVERED` está no array de rastreio e NÃO no de logística — as duas listas não são a mesma', () => {
    // A página do `get_tracking_info` manda "See Data Definition - LogisticsStatus"
    // para os DOIS campos chamados `logistics_status`, e o próprio exemplo dela
    // usa `FAILED_DELIVERED`, que não é membro da lista de 13. Ler um valor
    // POR EVENTO contra `LogisticsStatus` recusaria todos os 36.
    expect(SHOPEE_TRACKING_LOGISTICS_STATUS).toContain('FAILED_DELIVERED');
    expect(SHOPEE_LOGISTICS_STATUS as readonly string[]).not.toContain('FAILED_DELIVERED');

    // NEAR-MISS na direção oposta: nenhum token `LOGISTICS_*` está na lista de
    // rastreio, e os dois vocabulários não se encostam em valor nenhum.
    expect(SHOPEE_TRACKING_LOGISTICS_STATUS.filter((v) => v.startsWith('LOGISTICS_'))).toEqual([]);
    expect(
      SHOPEE_LOGISTICS_STATUS.filter((v) =>
        (SHOPEE_TRACKING_LOGISTICS_STATUS as readonly string[]).includes(v),
      ),
    ).toEqual([]);
  });

  it('8 — ⚠️ nenhuma das OITO chaves de PII é chave do `.shape`, e um corpo que as traz PARSEIA assim mesmo', () => {
    // ⚠️ As duas metades são a decisão: a ausência é o que impede um leitor de
    // alcançá-las por um TIPO, e o passthrough é o que faz um fixture capturado
    // ainda registrá-las (o `redact.ts` percorre o JSON, não o schema).
    const declaradas = Object.keys(shopeePackageDetailRowSchema.shape);
    for (const chave of CHAVES_PII_NAO_DECLARADAS) {
      expect(declaradas).not.toContain(chave);
    }
    // `prescription_reject_reason` também não é chave do ITEM.
    expect(Object.keys(shopeePackageDetailItemSchema.shape)).not.toContain(
      'prescription_reject_reason',
    );

    // ÂNCORA: o `.shape` NÃO está vazio — as que são para estar, estão.
    expect(declaradas).toContain('tracking_number');
    expect(declaradas).toContain('fulfillment_status');
    expect(declaradas).toContain('is_shipment_arranged');

    // E o corpo real da página, com todas elas, continua sendo uma linha válida.
    const linha = shopeePackageDetailRowSchema.parse(
      linhaPacote({
        recipient_address: { name: 'b***r', phone: '******78', geolocation: { latitude: -23.5 } },
        driver_info: { driver_name: '', driver_phone: '', driver_status: 'Driver is on the way' },
        virtual_contact_number: '-',
        package_query_number: 'false',
        prescription_images: ['-'],
        pharmacist_name: '-',
        buyer_proof_of_collection: ['-'],
        item_list: [{ item_id: 1, prescription_reject_reason: '-' }],
      }),
    );
    expect(linha.package_number).toBe(PACOTE);
    // Elas chegam — mas só atrás de um cast explícito, nunca por um campo tipado.
    expect((linha as unknown as Record<string, unknown>).driver_info).toBeDefined();
    expect((linha as unknown as Record<string, unknown>).virtual_contact_number).toBe('-');
  });

  it('9 — o item do pacote CONCORDA com o do pedido nas seis chaves comuns e acrescenta exatamente duas', () => {
    // ⚠️ Estendido em vez de re-declarado: as seis compartilhadas não podem
    // divergir, e as duas novas são as únicas que esta página acrescenta e que
    // uma reconciliação pacote↔linha quereria.
    const doPedido = Object.keys(shopeePackageItemSchema.shape).sort();
    const doPacote = Object.keys(shopeePackageDetailItemSchema.shape).sort();

    expect(doPedido).toHaveLength(6);
    expect(doPacote).toHaveLength(8);
    for (const chave of doPedido) expect(doPacote).toContain(chave);
    expect(doPacote.filter((c) => !doPedido.includes(c))).toEqual(['item_sku', 'model_sku']);

    // E o comportamento compartilhado é o MESMO: `product_location_id` aceita as
    // duas formas nos dois schemas (string no pacote, array no item do pedido).
    expect(
      shopeePackageDetailItemSchema.parse({ item_id: 1, product_location_id: 'BR-SP' })
        .product_location_id,
    ).toBe('BR-SP');
    expect(
      shopeePackageDetailItemSchema.parse({ item_id: 1, product_location_id: ['A', 'B'] })
        .product_location_id,
    ).toEqual(['A', 'B']);
  });

  it('10 — `wrappedOp` EXIGE `response`: o mesmo corpo debaixo de `data` falha', () => {
    // ⚠️ Os três invólucros não são intercambiáveis, e é o schema da operação
    // que decide qual — não uma flag no cliente.
    expect(shopeePackageDetailSchema.safeParse(corpoPacote(linhaPacote())).success).toBe(true);

    const sobData = shopeePackageDetailSchema.safeParse({
      error: '',
      data: { package_list: [linhaPacote()] },
    });
    expect(sobData.success).toBe(false);
    expect(sobData.error?.issues.map((i) => i.path.join('.'))).toContain('response');

    // E sem `package_list` nenhuma a página é uma lista VAZIA, não um corpo ruim.
    expect(
      shopeePackageDetailSchema.parse({ error: '', response: {} }).response.package_list,
    ).toEqual([]);
  });

  it('11 — uma chave que a Shopee inventar amanhã atravessa em TODOS os níveis', () => {
    const parsed = shopeePackageDetailSchema.parse({
      error: '',
      campo_novo_no_envelope: 1,
      response: {
        campo_novo_no_payload: 2,
        package_list: [
          linhaPacote({
            campo_novo_na_linha: 3,
            item_list: [{ item_id: 1, campo_novo_no_item: 4 }],
            status_info_tag: { tag_id: 2, timestamp: 1_662_209_873, campo_novo_na_tag: 5 },
            invoice_pending: { status: 'pending', campo_novo_na_nota: 6 },
          }),
        ],
      },
    });

    const comoRegistro = parsed as unknown as Record<string, unknown>;
    expect(comoRegistro.campo_novo_no_envelope).toBe(1);
    expect((parsed.response as unknown as Record<string, unknown>).campo_novo_no_payload).toBe(2);

    const linha = parsed.response.package_list[0]!;
    expect((linha as unknown as Record<string, unknown>).campo_novo_na_linha).toBe(3);
    expect((linha.item_list![0] as unknown as Record<string, unknown>).campo_novo_no_item).toBe(4);
    expect((linha.status_info_tag as unknown as Record<string, unknown>).campo_novo_na_tag).toBe(5);
    expect((linha.invoice_pending as unknown as Record<string, unknown>).campo_novo_na_nota).toBe(
      6,
    );

    // E o que É tipado nesses dois blocos continua sendo lido.
    expect(linha.status_info_tag?.tag_id).toBe(2);
    expect(linha.status_info_tag?.timestamp).toBe(1_662_209_873);
    expect(linha.invoice_pending?.status).toBe('pending');
    expect(linha.invoice_pending?.pending_reason).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/*                     As quatro leituras de item (passo 9)                    */
/* -------------------------------------------------------------------------- */

/**
 * ⚠️ Ids de FIXTURE. Os dois que vêm dos samples das próprias páginas públicas
 * da Shopee (`2500139861`, `2000458802`) são exemplos de documentação, não ids
 * de loja nenhuma.
 */
const ITEM_ID = 2500139861;
const MODEL_ID = 2000458802;

/** O CÓDIGO-FONTE do módulo, para as asserções que só a fonte pode fazer. */
const FONTE_TYPES = readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8');

/**
 * O trecho do passo 9 — do marcador de seção dele até o marcador do PRÓXIMO
 * passo.
 *
 * ⚠️ Ele ia até o FIM DO ARQUIVO enquanto o passo 9 era a última seção, e isso
 * era uma armadilha, não uma economia: o passo 11 declara um
 * `item_max_dimension.unit` (o limite dimensional de um canal de logística), que
 * nada tem a ver com o rename `unit → unit_price` do bloco de atacado, e a
 * asserção de fonte do passo 9 o leria como o campo obsoleto ressuscitado. Cada
 * passo fatia a SUA seção; o passo 11 tem o `SECAO_PASSO_11` logo abaixo.
 */
const SECAO_PASSO_9 = FONTE_TYPES.slice(
  FONTE_TYPES.indexOf('The item reads (step 9)'),
  FONTE_TYPES.indexOf('The listing writes (step 11)'),
);

/**
 * ⚠️ SÓ as linhas de CÓDIGO. As asserções de fonte abaixo falam de DECLARAÇÕES,
 * e os docblocks deste módulo citam de propósito o que ele NÃO declara —
 * `promotion_id`, o rename obsoleto `unit`, o `z.number()` que seria o defeito.
 * Varrer a prosa junto transformaria cada explicação numa falha.
 */
function semComentarios(trecho: string): string {
  return trecho
    .split('\n')
    .filter((linha) => !/^\s*(\/\/|\/\*|\*)/.test(linha))
    .join('\n');
}

const CODIGO_PASSO_9 = semComentarios(SECAO_PASSO_9);

function trechoEntre(de: string, ate: string): string {
  const inicio = SECAO_PASSO_9.indexOf(de);
  const fim = SECAO_PASSO_9.indexOf(ate);
  expect(inicio).toBeGreaterThan(-1);
  expect(fim).toBeGreaterThan(inicio);
  return semComentarios(SECAO_PASSO_9.slice(inicio, fim));
}

function corpoItemList(payload: Record<string, unknown> = {}) {
  return {
    error: '',
    request_id: 'req-item-list',
    response: { item: [], total_count: 19, has_next_page: false, next_offset: 0, ...payload },
  };
}

function linhaItemBase(extra: Record<string, unknown> = {}) {
  return { item_id: ITEM_ID, item_name: 'Vestido longo', ...extra };
}

function corpoItemBase(payload: Record<string, unknown> = {}, linha: Record<string, unknown> = {}) {
  return {
    error: '',
    request_id: 'req-item-base',
    response: { item_list: [linhaItemBase(linha)], ...payload },
  };
}

function corpoModelList(payload: Record<string, unknown> = {}) {
  return { error: '', request_id: 'req-model', response: { model: [], ...payload } };
}

function corpoKit(produto: Record<string, unknown> | null = {}) {
  return {
    error: '',
    request_id: 'req-kit',
    response: {
      product_info: produto === null ? null : { item_id: ITEM_ID, model_list: [], ...produto },
    },
  };
}

describe('as quatro leituras de item (passo 9)', () => {
  it('1 — get_item_list desembrulha `response` e preserva `has_next_page` intacto', () => {
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({
        item: [{ item_id: ITEM_ID, item_status: 'NORMAL', update_time: 1_608_128_470 }],
        has_next_page: true,
        next_offset: 10,
      }),
    );
    expect(paginado.response.has_next_page).toBe(true);
    expect(paginado.response.next_offset).toBe(10);
    expect(paginado.response.item[0]!.item_id).toBe(ITEM_ID);
    // O envelope segue no objeto de fora, nunca dentro do payload.
    expect('error' in paginado.response).toBe(false);
  });

  it('2 — ⛔ NEAR-MISS: `has_next_page: "false"` (STRING) derruba a página — nada coage o sinal de parada', () => {
    // ⚠️ Coagida para `true` a varredura gira para sempre; coagida para `false`
    // ela trunca o catálogo EM SILÊNCIO. Falhar é a única saída legível.
    const lido = shopeeItemListSchema.safeParse(corpoItemList({ has_next_page: 'false' }));
    expect(lido.success).toBe(false);
    expect(lido.error?.issues.map((i) => i.path.join('.'))).toContain('response.has_next_page');

    // ÂNCORA: o booleano de verdade passa — sem isto o teste passaria com um
    // schema que recusasse tudo.
    expect(shopeeItemListSchema.safeParse(corpoItemList({ has_next_page: false })).success).toBe(
      true,
    );
  });

  it('3 — uma linha SEM `tag` parseia: o campo é de 2024 e lojas antigas não o têm', () => {
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({ item: [{ item_id: ITEM_ID, item_status: 'NORMAL' }] }),
    );
    expect(paginado.response.item[0]!.tag).toBeNull();
  });

  it('4 — `tag.kit: false` continua sendo `false`, nunca vira ausência', () => {
    // ⚠️ `tag.kit` é o ÚNICO canal de descoberta de kit que existe. Dobrar
    // `false` em `null` apagaria a diferença entre "não é kit" e "não sei".
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({ item: [{ item_id: ITEM_ID, tag: { kit: false } }] }),
    );
    expect(paginado.response.item[0]!.tag?.kit).toBe(false);
    expect(paginado.response.item[0]!.tag).not.toBeNull();
  });

  it('5 — `total_count` ausente vira `null` e não quebra a página', () => {
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({ total_count: undefined, item: [{ item_id: ITEM_ID }] }),
    );
    expect(paginado.response.total_count).toBeNull();
    expect(paginado.response.item).toHaveLength(1);
  });

  it('5b — a página REAL do sandbox parseia: `next` é uma STRING vazia e `next_offset` está AUSENTE', () => {
    // ⚠️ MEDIDO 2026-09-16: com page_size 10 numa loja de 1 item a resposta
    // trouxe `has_next_page: false`, `next: ""` e NENHUM `next_offset`; com
    // page_size 1 (página CHEIA) trouxe `next_offset: 1`. `next` não está em
    // página nenhuma da documentação. As duas chaves são declaradas para que
    // nenhuma das duas formas derrube a varredura.
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({
        item: [
          {
            item_id: ITEM_ID,
            item_status: 'NORMAL',
            update_time: 1_608_128_470,
            tag: { kit: false },
          },
        ],
        total_count: 1,
        has_next_page: false,
        next: '',
        next_offset: undefined,
      }),
    );
    expect(paginado.response.next).toBe('');
    expect(paginado.response.next_offset).toBeNull();
    expect(paginado.response.has_next_page).toBe(false);

    // A página CHEIA traz o `next_offset` numérico ao lado do `next` vazio.
    const cheia = shopeeItemListSchema.parse(
      corpoItemList({ has_next_page: false, next: '', next_offset: 1 }),
    );
    expect(cheia.response.next_offset).toBe(1);
  });

  it('5c — `deboost` chega como a STRING "FALSE" no sandbox e a página NÃO cai; o booleano documentado também passa', () => {
    // ⚠️ MEDIDO 2026-09-16: um `z.boolean()` aqui recusou a página inteira
    // (`ShopeeSchemaError` em `response.item_list[].deboost`) — e com ela toda
    // importação. Ninguém lê o campo; as duas grafias sobrevivem verbatim.
    const texto = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { deboost: 'FALSE' }));
    expect(texto.response.item_list[0]!.deboost).toBe('FALSE');
    const booleano = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { deboost: true }));
    expect(booleano.response.item_list[0]!.deboost).toBe(true);
    const ausente = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, {}));
    expect(ausente.response.item_list[0]!.deboost).toBeNull();
  });

  it('5d — UMA linha ruim vira o sentinela `null` e NÃO derruba as outras 49 do lote', () => {
    // ⚠️ O precedente é `shopeePackageDetailPayloadSchema`, a outra op em LOTE
    // deste mesmo arquivo, e a condição que ele exige está satisfeita aqui: quem
    // chama reconcilia por `item_id` e já tem um veredito por item para um id sem
    // linha. Sem isso, uma listagem cujo `weight`/`gtin_code`/bloco `tax_info`
    // discorda de um tipo declarado recusa o CORPO inteiro, o dreno relança, a
    // escada queima as três tentativas e o job morre com os itens saudáveis do
    // lote nunca importados — e todo job seguinte volta a esbarrar nela.
    const lido = shopeeItemBaseInfoSchema.parse({
      error: '',
      request_id: 'req-item-base',
      response: {
        item_list: [
          linhaItemBase({ item_id: 2_500_139_861 }),
          // `weight` é `z.string()`; um número aqui é a discordância por LINHA.
          { ...linhaItemBase({ item_id: 2_500_139_862 }), weight: 10.02 },
        ],
      },
    });

    expect(lido.response.item_list).toHaveLength(2);
    expect(lido.response.item_list[0]!.item_id).toBe(2_500_139_861);
    expect(lido.response.item_list[1]).toBeNull();
  });

  it('5e — ⛔ NEAR-MISS do sentinela: ele é por ELEMENTO, nunca por campo, e a LISTA segue estrita', () => {
    // A linha ruim some INTEIRA. Ela NÃO volta meio-lida com `weight: null`, que
    // é o que um `.catch` por CAMPO faria — e aí o `item_id` sobreviveria e o
    // dreno importaria uma listagem com um peso fabricado.
    const so = shopeeItemBaseInfoSchema.parse({
      error: '',
      response: { item_list: [{ ...linhaItemBase({ item_id: 2_500_139_861 }), weight: 10.02 }] },
    });
    expect(so.response.item_list).toEqual([null]);

    // E a tolerância para no elemento: `item_list` que não é lista continua
    // recusando o corpo, porque aí não há linha nenhuma a conter.
    expect(() =>
      shopeeItemBaseInfoSchema.parse({ error: '', response: { item_list: 'nao-e-lista' } }),
    ).toThrow();
  });

  it('6 — get_item_base_info lê `tax_info` DENTRO do item (o sample da página)', () => {
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { tax_info: { ncm: '61091000', origin: '0' } }),
    );
    expect(lido.response.item_list[0]!.tax_info?.ncm).toBe('61091000');
    expect(lido.response.item_list[0]!.tax_info?.origin).toBe('0');
  });

  it('7 — get_item_base_info lê `tax_info` IRMÃO de `item_list` (a tabela da página)', () => {
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({ tax_info: { ncm: '61091000', cest: '00' } }),
    );
    expect(lido.response.tax_info?.ncm).toBe('61091000');
    // A posição do item continua existindo, vazia — as duas são declaradas.
    expect(lido.response.item_list[0]!.tax_info).toBeNull();
  });

  it('8 — ⛔ NEAR-MISS: um `tax_info` em NENHUMA das duas posições vira `null`, não erro', () => {
    // ⚠️ Declarar o campo em UM lugar só é a falha silenciosa: sob a leitura
    // errada, `tax_info` chega `null` para TODO item e o bloco fiscal some sem
    // erro nenhum em lugar nenhum.
    const lido = shopeeItemBaseInfoSchema.parse(corpoItemBase());
    expect(lido.response.tax_info).toBeNull();
    expect(lido.response.item_list[0]!.tax_info).toBeNull();
  });

  it('9 — a mesma tolerância vale para os CINCO campos ambíguos, nas duas posições', () => {
    const valores: Record<ShopeeNestingAmbiguousKey, unknown> = {
      tax_info: { ncm: '61091000' },
      description_type: 'extended',
      description_info: {
        extended_description: { field_list: [{ field_type: 'text', text: 'a' }] },
      },
      stock_info_v2: { seller_stock: [{ location_id: 'BR', stock: 7 }] },
      complaint_policy: { warranty_time: 'ONE_YEAR' },
    };

    for (const chave of SHOPEE_NESTING_AMBIGUOUS_KEYS) {
      const noItem = shopeeItemBaseInfoSchema.parse(
        corpoItemBase({}, { [chave]: valores[chave] }),
      ).response;
      expect(noItem.item_list[0]![chave]).not.toBeNull();
      expect(noItem[chave]).toBeNull();

      const naRaiz = shopeeItemBaseInfoSchema.parse(
        corpoItemBase({ [chave]: valores[chave] }),
      ).response;
      expect(naRaiz[chave]).not.toBeNull();
      expect(naRaiz.item_list[0]![chave]).toBeNull();
    }
    expect(SHOPEE_NESTING_AMBIGUOUS_KEYS).toHaveLength(5);
  });

  it('10 — `weight` chega como STRING: `"10.02"` não é coagido a número', () => {
    // ⚠️ Do lado da escrita a Shopee quer um float. `wireNumber()` aqui teria
    // SUCESSO e escondido a assimetria de quem for publicar.
    const lido = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { weight: '10.02' }));
    expect(lido.response.item_list[0]!.weight).toBe('10.02');
    expect(typeof lido.response.item_list[0]!.weight).toBe('string');
  });

  it('11 — `dimension` são inteiros em CM e um ausente vira `null`, nunca 0', () => {
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { dimension: { package_length: 11, package_width: 22 } }),
    );
    const dim = lido.response.item_list[0]!.dimension!;
    expect(dim.package_length).toBe(11);
    expect(dim.package_width).toBe(22);
    // ⚠️ Um pacote de 0 cm de altura não é a mesma afirmação que uma altura
    // nunca preenchida.
    expect(dim.package_height).toBeNull();
  });

  it('12 — `ncm: "00"` e `gtin_code: "00"` sobrevivem como strings de DOIS zeros', () => {
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { gtin_code: '00', tax_info: { ncm: '00', cest: '00' } }),
    );
    const linha = lido.response.item_list[0]!;
    expect(linha.gtin_code).toBe('00');
    expect(linha.tax_info?.ncm).toBe('00');
    expect(linha.tax_info?.cest).toBe('00');
    // ⛔ NEAR-MISS: `'0'` é outra string, e não vira a mesma coisa.
    const zeroSolto = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { gtin_code: '0' }));
    expect(zeroSolto.response.item_list[0]!.gtin_code).toBe('0');
  });

  it('13 — ⛔ NEAR-MISS: nenhum campo de `tax_info` é numérico — `origin: "0"` não vira 0', () => {
    // ⚠️ `origin`, `operation_type`, `icms_cst` e `csosn` carregam ZEROS À
    // ESQUERDA que uma leitura numérica destruiria em silêncio.
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { tax_info: { origin: '0', csosn: '0102', icms_cst: '000', pis: '1.65' } }),
    );
    const tax = lido.response.item_list[0]!.tax_info!;
    expect(tax.origin).toBe('0');
    expect(tax.origin).not.toBe(0);
    expect(tax.csosn).toBe('0102');
    expect(tax.icms_cst).toBe('000');
    expect(tax.pis).toBe('1.65');
    for (const valor of [tax.origin, tax.csosn, tax.icms_cst, tax.pis]) {
      expect(typeof valor).toBe('string');
    }
  });

  it('14 — `price_info` ausente (item COM models) parseia como `null`', () => {
    const lido = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { has_model: true }));
    expect(lido.response.item_list[0]!.has_model).toBe(true);
    expect(lido.response.item_list[0]!.price_info).toBeNull();
  });

  it('15 — `wholesales` (PLURAL) é o nome lido, e o campo interno é `unit_price`', () => {
    // ⚠️ Só o CONTÊINER muda entre leitura e escrita (`wholesales` → `wholesale`).
    // Renomear o campo interno para `unit` corromperia o valor.
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { wholesales: [{ min_count: 2, max_count: 5, unit_price: 19.9 }] }),
    );
    const faixa = lido.response.item_list[0]!.wholesales![0]!;
    expect(faixa.unit_price).toBe(19.9);
    expect(faixa.min_count).toBe(2);
    expect(faixa.max_count).toBe(5);
    // ⚠️ `\b` antes de `unit:`, senão `measure_unit:` (do bloco fiscal) casaria.
    expect(CODIGO_PASSO_9).toMatch(/unit_price:/);
    expect(CODIGO_PASSO_9).not.toMatch(/\bunit:/);
  });

  it('16 — `item_status: "SELLER_DELETE"` parseia: o enum estrito é do lado do REQUEST', () => {
    const lido = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { item_status: 'SELLER_DELETE' }),
    );
    expect(lido.response.item_list[0]!.item_status).toBe('SELLER_DELETE');
  });

  it('17 — um `item_status` que a Shopee inventar amanhã NÃO derruba a página', () => {
    // ⚠️ Esse conjunto já andou uma vez (quatro valores → seis). Um enum estrito
    // na RESPOSTA derrubaria a página inteira — e com ela a varredura inteira.
    const paginado = shopeeItemListSchema.parse(
      corpoItemList({ item: [{ item_id: ITEM_ID, item_status: 'ALGO_QUE_NAO_EXISTE_HOJE' }] }),
    );
    expect(paginado.response.item[0]!.item_status).toBe('ALGO_QUE_NAO_EXISTE_HOJE');
  });

  it('18 — get_model_list com as DUAS árvores presentes', () => {
    const lido = shopeeModelListSchema.parse(
      corpoModelList({
        tier_variation: [{ name: 'Cor', option_list: [{ option: 'Azul' }] }],
        standardise_tier_variation: [
          { variation_id: 100_043, variation_name: 'Cor', variation_option_list: [] },
        ],
        model: [{ model_id: MODEL_ID, tier_index: [0] }],
      }),
    );
    expect(lido.response.tier_variation![0]!.option_list[0]!.option).toBe('Azul');
    expect(lido.response.standardise_tier_variation![0]!.variation_id).toBe(100_043);
    expect(lido.response.model[0]!.model_id).toBe(MODEL_ID);
  });

  it('19 — get_model_list com SÓ `tier_variation`', () => {
    const lido = shopeeModelListSchema.parse(
      corpoModelList({ tier_variation: [{ name: 'Tamanho', option_list: [{ option: 'M' }] }] }),
    );
    expect(lido.response.tier_variation).toHaveLength(1);
    expect(lido.response.standardise_tier_variation).toBeNull();
  });

  it('20 — get_model_list com SÓ `standardise_tier_variation`', () => {
    const lido = shopeeModelListSchema.parse(
      corpoModelList({
        standardise_tier_variation: [
          { variation_id: 0, variation_name: 'Cor', variation_option_list: [] },
        ],
      }),
    );
    expect(lido.response.standardise_tier_variation).toHaveLength(1);
    expect(lido.response.tier_variation).toBeNull();
  });

  it('21 — get_model_list com NENHUMA das duas árvores: `model[]` ainda parseia', () => {
    // ⚠️ O legado desreferenciava `tier_variation!` enquanto o próprio
    // exportador dele chamava essa árvore de depreciada. Toda combinação tem de
    // atravessar: a identidade da opção cai de volta no NOME.
    const lido = shopeeModelListSchema.parse(
      corpoModelList({ model: [{ model_id: MODEL_ID, model_sku: 'SKU-AZUL-M' }] }),
    );
    expect(lido.response.tier_variation).toBeNull();
    expect(lido.response.standardise_tier_variation).toBeNull();
    expect(lido.response.model[0]!.model_sku).toBe('SKU-AZUL-M');
  });

  it('22 — `variation_id: 0` e `variation_option_id: 0` sobrevivem como ZERO', () => {
    // ⚠️ `0` é a SENTINELA documentada de opção CUSTOM — um valor, não uma
    // ausência — e para uma loja BR fora de Moda todo id aqui é 0.
    const lido = shopeeModelListSchema.parse(
      corpoModelList({
        standardise_tier_variation: [
          {
            variation_id: 0,
            variation_name: 'Cor',
            variation_option_list: [{ variation_option_id: 0, variation_option_name: 'Azul' }],
          },
        ],
      }),
    );
    const arvore = lido.response.standardise_tier_variation![0]!;
    expect(arvore.variation_id).toBe(0);
    expect(arvore.variation_id).not.toBeNull();
    expect(arvore.variation_option_list[0]!.variation_option_id).toBe(0);
  });

  it('23 — `promotion_id` é lido como STRING OPACA — e a página inteira sobrevive a um uint64', () => {
    // ⚠️ ESTA asserção foi INVERTIDA no passo 12, e a inversão é o conserto de um
    // defeito real, não um afrouxamento. Enquanto o campo era `wireInt()`, o
    // docblock já dizia que ele é um uint64 desde 2026-07-31 — e o código fazia
    // a coisa insegura assim mesmo. Zod 4 responde `too_big` acima de 2^53, e
    // `promotion_id` viaja DENTRO de `get_model_list`: UM id grande derrubaria a
    // página inteira (a importação do passo 9 e a reconciliação de modelos do
    // passo 11 com ela), não só o campo. Agora ele é `shopeeIdOpaco()`.
    const lido = shopeeModelListSchema.parse(
      corpoModelList({ model: [{ model_id: MODEL_ID, promotion_id: '104993304719361' }] }),
    );
    expect(lido.response.model[0]!.promotion_id).toBe('104993304719361');
    expect(typeof lido.response.model[0]!.promotion_id).toBe('string');

    // O número da amostra da própria página chega com os MESMOS dígitos.
    const comoNumero = shopeeModelListSchema.parse(
      corpoModelList({ model: [{ model_id: MODEL_ID, promotion_id: 104_993_304_719_361 }] }),
    );
    expect(comoNumero.response.model[0]!.promotion_id).toBe('104993304719361');
  });

  it('24 — `shopee_stock[].stock` como STRING e como INT dão o mesmo número', () => {
    // ⚠️ A Shopee tipa esse campo como int32 numa página e como string na outra.
    // Uma tolerância, duas páginas.
    const comoString = shopeeModelListSchema.parse(
      corpoModelList({
        model: [
          {
            model_id: MODEL_ID,
            stock_info_v2: { shopee_stock: [{ location_id: 'BR', stock: '7' }] },
          },
        ],
      }),
    ).response.model[0]!.stock_info_v2!.shopee_stock![0]!.stock;

    const comoInt = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { stock_info_v2: { shopee_stock: [{ location_id: 'BR', stock: 7 }] } }),
    ).response.item_list[0]!.stock_info_v2!.shopee_stock![0]!.stock;

    expect(comoString).toBe(7);
    expect(comoString).toBe(comoInt);
  });

  it('25 — get_kit_item_info: `category_id` ESCALAR e `category_id` ARRAY, ambos parseiam', () => {
    // ⚠️ A página declara `int64[]` e o sample dela devolve um escalar.
    expect(
      shopeeKitItemInfoSchema.parse(corpoKit({ category_id: 107_290 })).response.product_info
        ?.category_id,
    ).toBe(107_290);
    expect(
      shopeeKitItemInfoSchema.parse(corpoKit({ category_id: [107_290] })).response.product_info
        ?.category_id,
    ).toEqual([107_290]);
  });

  it('26 — get_kit_item_info: `image` (sample) e `images` (tabela) coexistem', () => {
    const lido = shopeeKitItemInfoSchema.parse(
      corpoKit({
        images: { image_id_list: ['a'], image_url_list: ['https://cf.shopee.com.br/file/a'] },
        image: { image_id_list: ['b'], image_url_list: ['https://cf.shopee.com.br/file/b'] },
      }),
    );
    expect(lido.response.product_info?.images?.image_id_list).toEqual(['a']);
    expect(lido.response.product_info?.image?.image_id_list).toEqual(['b']);
  });

  it('27 — get_kit_item_info: `model_sku: ""` (STRING) parseia apesar do int64 declarado', () => {
    // ⚠️ Um sku é identidade: ler `"001"` como o número 1 dobraria dois skus
    // diferentes num só.
    const lido = shopeeKitItemInfoSchema.parse(
      corpoKit({ model_list: [{ model_id: MODEL_ID, model_sku: '' }] }),
    );
    expect(lido.response.product_info?.model_list[0]!.model_sku).toBe('');
  });

  it('28 — get_kit_item_info: `tier_variation_list[].option_list[].image` OBJETO ou ARRAY', () => {
    const comoObjeto = shopeeKitItemInfoSchema.parse(
      corpoKit({
        tier_variation_list: [
          { name: 'Cor', option_list: [{ option: 'Azul', image: { image_id: 'a' } }] },
        ],
      }),
    );
    const comoArray = shopeeKitItemInfoSchema.parse(
      corpoKit({
        tier_variation_list: [
          { name: 'Cor', option_list: [{ option: 'Azul', image: [{ image_id: 'a' }] }] },
        ],
      }),
    );
    expect(
      comoObjeto.response.product_info?.tier_variation_list![0]!.option_list[0]!.image,
    ).toEqual({ image_id: 'a', image_url: null });
    expect(comoArray.response.product_info?.tier_variation_list![0]!.option_list[0]!.image).toEqual(
      [{ image_id: 'a', image_url: null }],
    );
  });

  it('29 — ⛔ NEAR-MISS: `product_info` ausente vira `null` — quem recusa o kit é a app, não a página', () => {
    expect(shopeeKitItemInfoSchema.parse(corpoKit(null)).response.product_info).toBeNull();
    expect(
      shopeeKitItemInfoSchema.parse({ error: '', response: {} }).response.product_info,
    ).toBeNull();
  });

  it('30 — nenhum schema novo do passo 9 declara um `z.number()` CRU', () => {
    // ⚠️ O mesmo invariante que `integration-response-numbers-tolerant.test.js`
    // guarda no repo, aplicado ao trecho deste passo: um serializador que cita
    // UM campo não pode custar o recurso inteiro (#1087).
    const cruas = CODIGO_PASSO_9.split('\n').filter((linha) => /z\.number\(\)/.test(linha));
    expect(cruas).toEqual([]);
    // ÂNCORA: o trecho realmente foi encontrado e tem números nele.
    expect(CODIGO_PASSO_9.length).toBeGreaterThan(1000);
    expect(CODIGO_PASSO_9).toContain('wireInt()');
    expect(CODIGO_PASSO_9).toContain('wireNumber()');
  });

  it('53 — ⛔ NEAR-MISS: nenhum schema novo declara `promotion_id` em get_item_base_info', () => {
    // ⚠️ Removido dessa página em 2026-04-03; sobrevive só no sample obsoleto
    // dela. Declará-lo convidaria a uma leitura de um campo que não chega mais.
    const baseInfo = trechoEntre('get_item_base_info ---', 'get_model_list ---');
    expect(baseInfo).not.toContain('promotion_id');

    // ÂNCORA, e é ela que impede o teste de passar lendo o trecho errado: o
    // `get_model_list` DECLARA o campo, porque lá ele existe.
    expect(trechoEntre('get_model_list ---', 'get_kit_item_info ---')).toContain('promotion_id');

    // E um corpo que ainda o traga atravessa pelo passthrough, sem ser tipado.
    const lido = shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { promotion_id: 123 }));
    expect((lido.response.item_list[0] as unknown as Record<string, unknown>).promotion_id).toBe(
      123,
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                  As escritas de anúncio (passo 11)                         */
/* -------------------------------------------------------------------------- */

/**
 * O trecho do passo 11 — do marcador de seção dele até o marcador do passo 12.
 *
 * ⚠️ Ele ia até o FIM DO ARQUIVO, e o passo 12 acabou de provar por que isso é
 * uma armadilha pela SEGUNDA vez — é a mesma que o `SECAO_PASSO_9` documenta.
 * Com o fim aberto, tudo que o passo 12 declarasse passaria a responder pelas
 * asserções de fonte do passo 11: um `z.number()` cru no passo 12 seria acusado
 * como defeito do 11, e — pior — um `not.toContain` do 11 passaria a proibir
 * prosa da seção seguinte. Cada passo fatia a SUA seção.
 *
 * ⚠️ O bloco `the stock bounds (step 12)` fica DENTRO deste recorte de
 * propósito: os limites de fio moram todos juntos, num bloco só, e é lá que o
 * passo 12 pôs os dele. Quem asserta sobre os limites do passo 12 usa
 * {@link SECAO_LIMITES_12}, que os recorta por nome.
 */
const SECAO_PASSO_11 = FONTE_TYPES.slice(
  FONTE_TYPES.indexOf('The listing writes (step 11)'),
  FONTE_TYPES.indexOf('The stock sync (step 12)'),
);

function trechoDoPasso11(de: string, ate: string): string {
  const inicio = SECAO_PASSO_11.indexOf(de);
  const fim = SECAO_PASSO_11.indexOf(ate);
  expect(inicio).toBeGreaterThan(-1);
  expect(fim).toBeGreaterThan(inicio);
  return semComentarios(SECAO_PASSO_11.slice(inicio, fim));
}

/**
 * A amostra de resposta da PÁGINA de `add_item`, com o `item_id` trocado pelo id
 * de fixture. Os demais ids são de CATÁLOGO (categoria, canal, atributo) e são o
 * que a página imprime.
 *
 * ⚠️ `error: '-'` é o que a página imprime. O módulo já documenta que `-` é um
 * placeholder de autoria da doc em algumas páginas e que ele parseia como a
 * string `'-'`: quem julga sucesso é o transporte, não este schema.
 */
const AMOSTRA_ADD_ITEM = {
  message: '-',
  warning: '-',
  request_id: '98eae35efff24dd0974c21a847127184',
  response: {
    description: 'description',
    weight: 1,
    pre_order: { days_to_ship: 1, is_pre_order: true },
    item_name: 'Hello Product',
    images: { image_id_list: ['-'], image_url_list: ['-'] },
    item_status: 'NORMAL',
    price_info: { current_price: 148.02, original_price: 148.02 },
    logistic_info: [
      { size_id: 0, shipping_fee: 0.1, enabled: true, logistic_id: 88014, is_free: true },
    ],
    item_id: ITEM_ID,
    attributes: [
      {
        attribute_id: 4990,
        attribute_value_list: [
          { original_value_name: 'Samsung ID', value_id: 32142, value_unit: 'kg' },
        ],
      },
    ],
    category_id: 14695,
    dimension: { package_width: 11, package_length: 11, package_height: 11 },
    condition: 'NEW',
    video_info: [
      {
        video_url: 'https://cvf.shopee.sg/file/c67b847c954fd710e0d35ef1e22378d1',
        thumbnail_url: 'https://cf.shopee.sg/file/6fc53c203151635da72151cfbad03cdf',
        duration: 15,
      },
    ],
    wholesale: [{ min_count: 1, max_count: 100, unit_price: 13.3 }],
    brand: { brand_id: 0, original_brand_name: 'nike' },
    item_dangerous: 0,
    description_info: {
      extended_description: {
        field_list: [{ field_type: '-', text: '-', image_info: { image_id: '-' } }],
      },
    },
    description_type: '-',
    complaint_policy: {
      warranty_time: 'ONE_YEAR',
      exclude_entrepreneur_warranty: true,
      complaint_address_id: 0,
      additional_information: '-',
    },
    seller_stock: [{ location_id: '-', stock: 0 }],
  },
  error: '-',
};

/** A amostra de resposta da PÁGINA de `update_item`, mesmo tratamento de ids. */
const AMOSTRA_UPDATE_ITEM = {
  message: '-',
  warning: '-',
  request_id: '326527603d034fd1b2dd6a74d70ade54',
  response: {
    description: 'Hello product product 6xnhI3ug5D2rFpH3QoJSNNOrfUSP8rw5',
    weight: 0.9,
    pre_order: { days_to_ship: 2, is_pre_order: true },
    item_name: 'Hello QdlHimD4nto0OGIQ',
    item_status: 'UNLIST',
    images: { image_id_list: ['-'], image_url_list: ['-'] },
    logistic_info: [
      {
        estimated_shipping_fee: 1.49,
        logistic_name: 'Ninja Van',
        enabled: true,
        logistic_id: 10007,
        is_free: true,
      },
    ],
    item_id: ITEM_ID,
    category_id: 34106,
    dimension: { package_width: 14, package_length: 12, package_height: 13 },
    condition: 'USED',
    brand: { brand_id: 0, original_brand_name: 'nike' },
    item_dangerous: 0,
    complaint_policy: {
      warranty_time: '-',
      exclude_entrepreneur_warranty: true,
      additional_information: '-',
    },
    description_info: {
      extended_description: {
        field_list: [{ field_type: '-', text: '-', image_info: { image_id: '-' } }],
      },
    },
    description_type: '-',
  },
  error: '-',
};

/**
 * A amostra da página de `init_tier_variation` — DOIS tiers, NOVE modelos.
 * `model_id` recebe a base do id de fixture; o resto é verbatim.
 */
const AMOSTRA_INIT_TIER = {
  error: '-',
  message: '-',
  warning: '-',
  request_id: 'req-123456',
  response: {
    tier_variation: [
      {
        name: 'Color',
        option_list: [
          { image: { image_url: 'https://cf.shopee.sg/file/img-cream' }, option: 'Cream stripe' },
          { image: { image_url: 'https://cf.shopee.sg/file/img-blue' }, option: 'Blue stripe' },
          { image: { image_url: 'https://cf.shopee.sg/file/img-mint' }, option: 'Mint stripe' },
        ],
      },
      { name: 'Size', option_list: [{ option: 'S' }, { option: 'M' }, { option: 'L' }] },
    ],
    model: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({
      tier_index: [Math.floor(i / 3), i % 3],
      model_id: MODEL_ID + i,
      model_sku: `SKU-${i}`,
      price_info: [{ original_price: 100000 }],
      seller_stock: [{ location_id: '-', stock: i }],
      weight: 1.1,
    })),
  },
};

/**
 * A amostra da página de `add_model`, VERBATIM.
 *
 * ⚠️ Ela NÃO traz `model_id` — a página imprime uma linha de modelo sem o único
 * campo que identifica o modelo. É por isso que a linha vira o sentinela `null`
 * em vez de derrubar a página.
 */
const AMOSTRA_ADD_MODEL = {
  error: '-',
  message: '-',
  warning: '-',
  request_id: '-',
  response: {
    model: [
      {
        model_sku: 'sku',
        price_info: [{ original_price: 52.4 }],
        seller_stock: [{ location_id: '-', stock: 0 }],
        weight: 1.1,
      },
    ],
  },
};

/** A amostra MISTA da página de `unlist_item` — um sucesso e uma falha. */
const AMOSTRA_UNLIST = {
  error: '',
  message: '',
  warning: '',
  request_id: '43133476d40c400897cc8c159a214034',
  response: {
    failure_list: [
      { item_id: ITEM_ID + 1, failed_reason: "Can't unlist item when item is under promotion" },
    ],
    success_list: [{ item_id: ITEM_ID, unlist: false }],
  },
};

/**
 * A amostra da página de `get_item_violation_info`, VERBATIM — e repare no que
 * ela NÃO tem: a chave `error`.
 */
const AMOSTRA_VIOLACAO = {
  message: null,
  request_id: '3cc224310e5b57eeb70a9b202ba5d341',
  response: {
    item_list: [
      {
        item_id: ITEM_ID,
        item_name: 'testing product',
        item_status: 'BANNED',
        deboost: true,
        item_status_details: [
          {
            violation_type: 'Prohibited Listing',
            violation_reason: 'License Reason',
            suggestion: 'Upload license',
            update_time: 1705054788,
            fix_deadline_time: 1705227588,
          },
        ],
        deboost_details: [
          {
            violation_type: 'Prohibited Listing',
            violation_reason: 'Wrong Category',
            suggestion: 'The item is in wrong category, please update to the suggested_category',
            suggested_category: [
              { category_id: 100005, category_name: 'Health' },
              { category_id: 107478, category_name: 'Personal Care' },
            ],
            update_time: 1704943027,
            fix_deadline_time: 1705202227,
          },
        ],
      },
    ],
  },
};

/** A amostra da página de `upload_image` — as DUAS posições no mesmo corpo. */
const AMOSTRA_UPLOAD = {
  error: '-',
  message: '-',
  warning: '-',
  request_id: '-',
  response: {
    image_info: {
      image_id: '-',
      image_url_list: [{ image_url_region: '-', image_url: '-' }],
    },
    image_info_list: [
      {
        id: 0,
        error: '-',
        message: '-',
        image_info: {
          image_id: '-',
          image_url_list: [{ image_url_region: '-', image_url: '-' }],
        },
      },
    ],
  },
};

/**
 * Três dos seis canais da amostra da página de `get_channel_list`.
 *
 * ⚠️ As duas prosas longas de `logistics_description` foram encurtadas: são
 * strings, e o conteúdo delas não é uma FORMA. Todo o resto é verbatim, incluindo
 * `seller_logistic_has_configuration: null`, `unit: 'UNKNOWN'` e o canal que
 * simplesmente NÃO traz `support_pause`.
 */
const AMOSTRA_CANAIS = {
  error: '',
  message: '',
  request_id: '686fe13cb4c852300e2bf0c5d7527021',
  response: {
    logistics_channel_list: [
      {
        block_seller_cover_shipping_fee: false,
        cod_enabled: true,
        enabled: true,
        fee_type: 'SIZE_INPUT',
        force_enable: false,
        item_max_dimension: { dimension_sum: 90, height: 30, length: 30, unit: 'cm', width: 30 },
        logistics_capability: { seller_logistics: false },
        logistics_channel_id: 40029,
        logistics_channel_name: 'Shopee Self Pick-up',
        logistics_description: 'Shopee Self Collect operating hours are from Monday to Sunday',
        mask_channel_id: 0,
        seller_logistic_has_configuration: null,
        size_list: [],
        support_cross_border: false,
        volume_limit: { item_max_volume: 0, item_min_volume: 0 },
        weight_limit: { item_max_weight: 5, item_min_weight: 0 },
        support_pause: false,
      },
      {
        block_seller_cover_shipping_fee: false,
        cod_enabled: true,
        enabled: false,
        fee_type: 'SIZE_INPUT',
        force_enable: false,
        item_max_dimension: { dimension_sum: 0, height: 0, length: 0, unit: 'UNKNOWN', width: 0 },
        logistics_capability: { seller_logistics: false },
        logistics_channel_id: 4002,
        logistics_channel_name: 'Sulit Local',
        logistics_description: '',
        mask_channel_id: 0,
        seller_logistic_has_configuration: null,
        size_list: [],
        support_cross_border: false,
        volume_limit: { item_max_volume: 0, item_min_volume: 0 },
        weight_limit: { item_max_weight: 0, item_min_weight: 0 },
        support_pause: false,
      },
      {
        block_seller_cover_shipping_fee: false,
        cod_enabled: true,
        enabled: false,
        fee_type: 'SIZE_INPUT',
        force_enable: false,
        item_max_dimension: {
          dimension_sum: 300,
          height: 150,
          length: 150,
          unit: 'cm',
          width: 150,
        },
        logistics_capability: { seller_logistics: false },
        logistics_channel_id: 40025,
        logistics_channel_name: 'Flash Express',
        logistics_description: '3pl Name: Flash Express Max Dimensions: 150 cm each side',
        mask_channel_id: 4000,
        seller_logistic_has_configuration: null,
        size_list: [],
        support_cross_border: false,
        volume_limit: { item_max_volume: 0, item_min_volume: 0 },
        weight_limit: { item_max_weight: 50, item_min_weight: 0 },
      },
    ],
  },
};

describe('as escritas de anúncio (passo 11)', () => {
  it('1 — a amostra de resposta da PÁGINA de add_item parseia, com `price_info` OBJETO', () => {
    const lido = shopeeItemWriteSchema.parse(AMOSTRA_ADD_ITEM);
    expect(lido.response.item_id).toBe(ITEM_ID);
    expect(lido.response.price_info?.original_price).toBe(148.02);
    expect(lido.response.item_status).toBe('NORMAL');
    expect(lido.response.condition).toBe('NEW');
    // A grafia do SAMPLE (`attributes`) e a da TABELA (`attribute`) são as duas
    // declaradas; a amostra traz a primeira e a segunda fica null.
    expect(lido.response.attributes?.[0]!.attribute_id).toBe(4990);
    expect(lido.response.attribute).toBeNull();
    // `images` (plural) é a grafia de escrita; a página de leitura diz `image`.
    expect(lido.response.images?.image_id_list).toEqual(['-']);
  });

  it('2 — a amostra da PÁGINA de update_item parseia com o MESMO schema', () => {
    // ⚠️ É esta asserção — e não um comentário dizendo que as duas páginas são
    // espelhos — que justifica um schema só para as duas.
    const lido = shopeeItemWriteSchema.parse(AMOSTRA_UPDATE_ITEM);
    expect(lido.response.item_id).toBe(ITEM_ID);
    expect(lido.response.item_status).toBe('UNLIST');
    // A linha de logística do update traz OUTROS dois nomes que a do add.
    expect(lido.response.logistic_info?.[0]!.estimated_shipping_fee).toBe(1.49);
    expect(lido.response.logistic_info?.[0]!.logistic_name).toBe('Ninja Van');
    // E os campos que só o add_item ecoa chegam nulos, nunca ausentes.
    expect(lido.response.price_info).toBeNull();
    expect(lido.response.seller_stock).toBeNull();
  });

  it('3 — ⛔ NEAR-MISS: `price_info` ARRAY (a forma de LEITURA) NÃO parseia no eco de escrita', () => {
    // ⚠️ Mesmo nome de campo, duas formas, uma chamada de distância. Reusar o
    // schema de leitura aqui recusaria o corpo INTEIRO do add_item; declarar a
    // forma de leitura aqui recusaria a leitura. São dois schemas de propósito.
    const comoLeitura = {
      error: '',
      request_id: 'req-eco',
      response: {
        item_id: ITEM_ID,
        price_info: [{ currency: 'BRL', original_price: 10, current_price: 9 }],
      },
    };
    const recusado = shopeeItemWriteSchema.safeParse(comoLeitura);
    expect(recusado.success).toBe(false);
    expect(recusado.error?.issues.map((i) => i.path.join('.'))).toContain('response.price_info');

    // ÂNCORA 1: o MESMO array parseia onde ele de fato mora.
    const naLeitura = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { price_info: [{ currency: 'BRL', original_price: 10 }] }),
    );
    expect(naLeitura.response.item_list[0]!.price_info?.[0]!.original_price).toBe(10);

    // ÂNCORA 2 (o caminho inverso): o `price_info` OBJETO do add_item numa linha
    // de get_item_base_info não vira dado — a linha cai no sentinela `null`.
    const inverso = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { price_info: { current_price: 1, original_price: 1 } }),
    );
    expect(inverso.response.item_list[0]).toBeNull();
  });

  it('4 — um eco de add_item SEM `item_id` falha nomeando o campo', () => {
    // ⚠️ O único campo obrigatório do eco: um add_item que respondeu sem id é
    // inutilizável — a publicação não teria o que gravar no link — e tem de
    // falhar alto em vez de gravar um link apontando para nada.
    const semId = shopeeItemWriteSchema.safeParse({ error: '', response: { item_name: 'x' } });
    expect(semId.success).toBe(false);
    expect(semId.error?.issues.map((i) => i.path.join('.'))).toContain('response.item_id');
  });

  it('5 — a amostra da PÁGINA de init_tier_variation parseia: 9 modelos e `tier_index` de INTEIROS', () => {
    const lido = shopeeTierWriteSchema.parse(AMOSTRA_INIT_TIER);
    expect(lido.response.model).toHaveLength(9);
    expect(lido.response.model.every((m) => m !== null)).toBe(true);
    expect(lido.response.model[0]!.tier_index).toEqual([0, 0]);
    expect(lido.response.model[8]!.model_id).toBe(MODEL_ID + 8);
    // A árvore DEPRECIADA de escrita ainda chega na resposta, e é lida.
    expect(lido.response.tier_variation).toHaveLength(2);
    expect(lido.response.tier_variation![0]!.option_list[0]!.option).toBe('Cream stripe');
  });

  it('6 — a amostra da PÁGINA de add_model parseia com o MESMO schema — e a linha SEM `model_id` vira `null`', () => {
    // ⚠️ A amostra da página imprime uma linha de modelo sem o único campo que
    // identifica o modelo. Sob o sentinela por elemento ela vira `null` em vez
    // de derrubar a página — e `null` é exatamente o que a releitura de
    // `get_model_list` conserta. Um `model_id: null` atravessando daqui iria
    // para `variashopee`, cujo `model_id` é obrigatório e não-nulo.
    const lido = shopeeTierWriteSchema.parse(AMOSTRA_ADD_MODEL);
    expect(lido.response.model).toEqual([null]);
    // `init_tier_variation` responde `item_id`; `add_model` não, e vira null.
    expect(lido.response.item_id).toBeNull();
    expect(lido.response.tier_variation).toBeNull();

    // ÂNCORA: a MESMA linha, com um `model_id`, chega inteira.
    const comId = shopeeTierWriteSchema.parse({
      ...AMOSTRA_ADD_MODEL,
      response: { model: [{ ...AMOSTRA_ADD_MODEL.response.model[0]!, model_id: MODEL_ID }] },
    });
    expect(comId.response.model[0]!.model_id).toBe(MODEL_ID);
    expect(comId.response.model[0]!.price_info?.[0]!.original_price).toBe(52.4);
  });

  it('7 — um modelo com `tier_index` em forma de OBJETO vira `null` e NÃO derruba a página', () => {
    // ⚠️ A tabela de resposta do init_tier_variation tipa `tier_index` como
    // `object[]`; as duas tabelas de REQUEST e o get_model_list dizem `int32[]`,
    // e a própria amostra imprime `[0,0]`. Se a doc estiver certa, o custo é UMA
    // linha — nunca a página, que chega DEPOIS de a Shopee já ter cunhado os
    // modelos.
    const lido = shopeeTierWriteSchema.parse({
      error: '',
      response: {
        model: [
          { model_id: MODEL_ID, tier_index: [{ index: 0 }, { index: 1 }], model_sku: 'a' },
          { model_id: MODEL_ID + 1, tier_index: [0, 1], model_sku: 'b' },
        ],
      },
    });
    expect(lido.response.model[0]).toBeNull();
    expect(lido.response.model[1]!.model_sku).toBe('b');
    // ⛔ NEAR-MISS: o sentinela é por ELEMENTO, nunca por CAMPO. Um corpo cujas
    // linhas são TODAS ilegíveis chega como uma lista de sentinelas — e não como
    // modelos de identidade inventada.
    const todasRuins = shopeeTierWriteSchema.parse({
      error: '',
      response: { model: [{ model_sku: 'a' }, { model_sku: 'b' }] },
    });
    expect(todasRuins.response.model).toEqual([null, null]);
  });

  it('8 — update_tier_variation, update_model, delete_model e delete_item parseiam como envelope PURO', () => {
    // As quatro páginas declaram os mesmos quatro campos de envelope e NENHUM
    // objeto `response` — verificado nas quatro tabelas e nas quatro amostras.
    for (const amostra of [
      { error: '', message: '', warning: '', request_id: 'aaaaaaa' },
      { error: '', message: '', warning: '', request_id: '558ce5454c9b461aad47aa5cd8bb1e9f' },
    ]) {
      const lido = shopeeWriteAckSchema.parse(amostra);
      expect(lido.error).toBe('');
      expect(lido.request_id).toBe(amostra.request_id);
    }
  });

  it('9 — ⛔ NEAR-MISS: o ack não INVENTA um `response`, e recusa um corpo sem `error`', () => {
    // Um corpo que um dia passe a trazer `response` atravessa pelo passthrough —
    // o ack não o rejeita e não o expõe. Quando isso acontecer com uma das
    // quatro, a edição é DAR UM SCHEMA PRÓPRIO a ela, nunca alargar este.
    const comResponse = shopeeWriteAckSchema.parse({ error: '', response: { item_id: ITEM_ID } });
    expect('response' in comResponse).toBe(true);
    expect((comResponse as unknown as Record<string, unknown>).response).toEqual({
      item_id: ITEM_ID,
    });
    // E a regra do envelope continua valendo: sem `error` não há veredicto.
    expect(shopeeWriteAckSchema.safeParse({ request_id: 'x' }).success).toBe(false);
    // ÂNCORA de fonte: é `flatOp({})`, não o schema de transporte.
    expect(trechoDoPasso11('shopeeWriteAckSchema', 'ShopeeWriteAck')).toContain('flatOp({})');
  });

  it('10 — unlist_item: a amostra MISTA da página dá 1 sucesso e 1 falha, e `unlist` é o ECO DO PEDIDO', () => {
    // ⚠️ `success_list[].unlist` devolve a FLAG ENVIADA, não o novo
    // `item_status`: a amostra da própria página responde `unlist: false` para
    // um pedido de RE-LISTAGEM bem-sucedido. Quem precisa do status relê
    // `get_item_base_info`.
    const lido = shopeeUnlistItemSchema.parse(AMOSTRA_UNLIST);
    expect(lido.response.success_list).toHaveLength(1);
    expect(lido.response.success_list[0]!.item_id).toBe(ITEM_ID);
    expect(lido.response.success_list[0]!.unlist).toBe(false);
    expect(lido.response.failure_list[0]!.failed_reason).toContain('under promotion');
  });

  it('11 — unlist_item: uma `failure_list` ausente é lista VAZIA, nunca `null`', () => {
    // ⚠️ `null` faria todo chamador escrever `?? []` — e um deles esqueceria.
    const lido = shopeeUnlistItemSchema.parse({
      error: '',
      response: { success_list: [{ item_id: ITEM_ID, unlist: true }] },
    });
    expect(lido.response.failure_list).toEqual([]);
    // E a regra vale para as DUAS listas: uma resposta em que tudo falhou não
    // traz `success_list`, e ela também chega vazia.
    expect(
      shopeeUnlistItemSchema.parse({
        error: '',
        response: { failure_list: [{ item_id: ITEM_ID, failed_reason: 'sob promoção' }] },
      }).response.success_list,
    ).toEqual([]);
    // ⛔ NEAR-MISS: uma linha SEM `item_id` é irreconciliável, então aqui a
    // recusa é da PÁGINA — não há sentinela por elemento neste schema.
    const semId = shopeeUnlistItemSchema.safeParse({
      error: '',
      response: { success_list: [{ unlist: true }] },
    });
    expect(semId.success).toBe(false);
  });

  it('12 — get_channel_list: a amostra da página parseia e `size_id` continua STRING', () => {
    const lido = shopeeChannelListSchema.parse(AMOSTRA_CANAIS);
    expect(lido.response.logistics_channel_list).toHaveLength(3);
    expect(lido.response.logistics_channel_list[0]!.logistics_channel_id).toBe(40029);
    expect(lido.response.logistics_channel_list[0]!.enabled).toBe(true);
    // `seller_logistic_has_configuration: null` e um canal que simplesmente não
    // traz `support_pause` — os dois parseiam.
    expect(lido.response.logistics_channel_list[1]!.seller_logistic_has_configuration).toBeNull();
    expect(lido.response.logistics_channel_list[2]!.support_pause).toBeNull();

    // ⚠️ Os campos de 2026 (compulsory_channel, channel_relation_rules,
    // auto_call_driver_setting) e o size_list são posteriores à amostra, então
    // vêm num segundo corpo. `size_id` é STRING aqui e `int32` no
    // `add_item.logistic_info[].size_id`: um "0" que voltasse como 0 mandaria um
    // tamanho que o vendedor não escolheu. A conversão — e a recusa — são de
    // quem monta a logística do item.
    const novos = shopeeChannelListSchema.parse({
      error: '',
      response: {
        logistics_channel_list: [
          {
            logistics_channel_id: 90021,
            fee_type: SHOPEE_LOGISTICS_FEE_TYPE.sizeSelection,
            size_list: [{ size_id: '0', name: 'Pequeno', default_price: 12.5 }],
            compulsory_channel: true,
            channel_relation_rules: [
              { related_enabled_channels: [4000], related_dependent_block_channels: [40018] },
            ],
            auto_call_driver_setting: {
              auto_call_driver_eligible: true,
              auto_call_driver_enabled: false,
              preparation_time: 10,
              preparation_time_limit: { min_preparation_time: 10, max_preparation_time: 30 },
            },
            service_type_identifier: 'instant',
            preprint: false,
          },
        ],
      },
    });
    const canal = novos.response.logistics_channel_list[0]!;
    expect(canal.size_list?.[0]!.size_id).toBe('0');
    expect(canal.size_list?.[0]!.size_id).not.toBe(0);
    expect(typeof canal.size_list?.[0]!.size_id).toBe('string');
    expect(canal.compulsory_channel).toBe(true);
    // A forma da TABELA (object[]) continua aceita — ver o teste 12b para a do fio.
    expect(Array.isArray(canal.channel_relation_rules)).toBe(true);
    const regrasDaTabela = canal.channel_relation_rules;
    expect(
      Array.isArray(regrasDaTabela) ? regrasDaTabela[0]!.related_enabled_channels : null,
    ).toEqual([4000]);
    expect(canal.auto_call_driver_setting?.preparation_time_limit?.max_preparation_time).toBe(30);
  });

  it('12b — get_channel_list: `channel_relation_rules` chega como UM OBJETO no fio, com `related_disabled_channels`', () => {
    // MEDIDO 2026-09-17 na sonda do passo 11 (sandbox SG): a página declara
    // `object[]`, o corpo vivo manda UM objeto — e com uma terceira chave que a
    // tabela não documenta. Um schema que só conhecia o array transformou os
    // DOIS canais reais no sentinela `null`, e a montagem de logística viu zero
    // canais. As duas formas são declaradas; nenhuma é dobrada na outra.
    const lido = shopeeChannelListSchema.parse({
      error: '',
      response: {
        logistics_channel_list: [
          {
            logistics_channel_id: 90021,
            enabled: true,
            fee_type: SHOPEE_LOGISTICS_FEE_TYPE.fixedDefaultPrice,
            compulsory_channel: false,
            channel_relation_rules: {
              related_enabled_channels: [],
              related_disabled_channels: [],
              related_dependent_block_channels: [40018],
            },
          },
        ],
      },
    });
    const canal = lido.response.logistics_channel_list[0];
    // ÂNCORA: o canal NÃO virou o sentinela — é exatamente isso que estava errado.
    expect(canal).not.toBeNull();
    const regras = canal!.channel_relation_rules;
    expect(Array.isArray(regras)).toBe(false);
    expect(
      regras && !Array.isArray(regras) ? regras.related_dependent_block_channels : null,
    ).toEqual([40018]);
    expect(regras && !Array.isArray(regras) ? regras.related_disabled_channels : null).toEqual([]);
  });

  it('13 — get_channel_list: NENHUM campo chamado `preferred` é declarado', () => {
    // ⚠️ Anti-ressurreição: `preferred` não existe na tabela de resposta nem na
    // amostra dessa página; ele sobrevive só num DTO legado. Declará-lo aqui
    // criaria um campo fantasma em que a montagem de logística poderia ramificar.
    const canais = trechoDoPasso11('get_channel_list ---', 'upload_image ---');
    expect(canais).not.toContain('preferred');
    // ÂNCORA: o trecho é mesmo o dos canais.
    expect(canais).toContain('logistics_channel_id: wireInt()');
    expect(canais).toContain('preprint');
  });

  it('14 — get_channel_list: um canal ilegível vira `null` e os outros sobrevivem', () => {
    // A lista é da LOJA INTEIRA: um canal ilegível não pode custar a montagem de
    // logística de toda publicação.
    const lido = shopeeChannelListSchema.parse({
      error: '',
      response: {
        logistics_channel_list: [
          { logistics_channel_name: 'sem id' },
          { logistics_channel_id: 4000, logistics_channel_name: 'Standard Local' },
        ],
      },
    });
    expect(lido.response.logistics_channel_list[0]).toBeNull();
    expect(lido.response.logistics_channel_list[1]!.logistics_channel_id).toBe(4000);
  });

  it('15 — ⚠️ get_item_violation_info: a amostra da página NÃO traz `error`, e o SCHEMA continua recusando', () => {
    // ⚠️ AS DUAS amostras dessa página (a de sucesso e a de "Partial Fail")
    // imprimem `{"message": null, "request_id": …, "response": {…}}` e mais
    // nada, enquanto a tabela de resposta declara `error` — e em 2026-09-17 o
    // sandbox respondeu exatamente a forma das amostras (register 73).
    //
    // ⚠️ O que este teste pina é o SCHEMA, e ele NÃO mudou: o envelope não tem
    // `.default('')` em `error` de propósito, porque um corpo sem `error` e sem
    // `response` não dá para julgar e não pode ser lido como sucesso em operação
    // nenhuma. Alargar o envelope aqui seria o conserto errado.
    //
    // ⚠️ Quem tolera o corpo medido é o TRANSPORTE, por operação:
    // `ShopeeCallParams.erroAusenteEhSucesso` (call.ts), ligado só no
    // `getItemViolationInfo` e só quando existe um `response`. Então a operação
    // NÃO falha mais inteira por causa da chave ausente — mas ela ainda pode
    // falhar por tudo o mais, e todo call site segue tratando um throw de
    // QUALQUER classe como "sem detalhe de violação desta vez", caindo no status
    // + deboost do get_item_base_info.
    const semError = shopeeItemViolationInfoSchema.safeParse(AMOSTRA_VIOLACAO);
    expect(semError.success).toBe(false);
    expect(semError.error?.issues.map((i) => i.path.join('.'))).toContain('error');

    // ÂNCORA: com a chave que a TABELA declara, a mesma amostra parseia inteira.
    const lido = shopeeItemViolationInfoSchema.parse({ ...AMOSTRA_VIOLACAO, error: '' });
    const linha = lido.response.item_list[0]!;
    expect(linha.item_id).toBe(ITEM_ID);
    expect(linha.item_status).toBe('BANNED');
    expect(linha.item_status_details?.[0]!.fix_deadline_time).toBe(1705227588);
    expect(linha.deboost_details?.[0]!.suggested_category?.[1]!.category_name).toBe(
      'Personal Care',
    );
  });

  it('16 — get_item_violation_info aceita `deboost` booleano E a string "FALSE"', () => {
    // A mesma tolerância do get_item_base_info, medida no sandbox em 2026-09-16:
    // um `z.boolean()` ali recusou a página inteira. Aqui NADA dobra as duas
    // grafias — quem dobra é o fold da app, e ele precisa ver as duas.
    const corpo = (deboost: unknown) => ({
      error: '',
      response: { item_list: [{ item_id: ITEM_ID, deboost }] },
    });
    expect(shopeeItemViolationInfoSchema.parse(corpo(true)).response.item_list[0]!.deboost).toBe(
      true,
    );
    expect(shopeeItemViolationInfoSchema.parse(corpo('FALSE')).response.item_list[0]!.deboost).toBe(
      'FALSE',
    );
    expect(
      shopeeItemViolationInfoSchema.parse(corpo(null)).response.item_list[0]!.deboost,
    ).toBeNull();
  });

  it('17 — get_item_violation_info aceita `deboosted_details` (a grafia da amostra do push 18) sem dobrá-la', () => {
    // ⚠️ PAIR/NEAR-MISS: os dois nomes são declarados e NENHUM é dobrado no
    // outro. Um parser que declarasse só `deboost_details` descartaria em
    // silêncio todo payload de deboost que chegasse com a outra grafia — e a
    // grafia da amostra do push é justamente a outra.
    const soGrafiaDoPush = shopeeItemViolationInfoSchema.parse({
      error: '',
      response: {
        item_list: [
          {
            item_id: ITEM_ID,
            deboosted_details: [{ violation_type: 'Spam', violation_reason: 'Wrong Category' }],
          },
        ],
      },
    });
    const linha = soGrafiaDoPush.response.item_list[0]!;
    expect(linha.deboosted_details?.[0]!.violation_reason).toBe('Wrong Category');
    // ⚠️ E ele é DECLARADO, não apenas carregado pelo passthrough: os campos que
    // o corpo não trouxe vêm `null`, que é o que só um schema declarado faz.
    // Sem esta linha, apagar a declaração passaria — o valor cru continuaria
    // acessível e a asserção acima continuaria verde.
    expect(linha.deboosted_details?.[0]!.suggestion).toBeNull();
    expect(linha.deboosted_details?.[0]!.fix_deadline_time).toBeNull();
    // NEAR-MISS: a outra grafia continua VAZIA — nada foi copiado de um nome
    // para o outro.
    expect(linha.deboost_details).toBeNull();

    // PAIR: as duas grafias no mesmo corpo chegam as duas, cada uma na sua.
    const asDuas = shopeeItemViolationInfoSchema.parse({
      error: '',
      response: {
        item_list: [
          {
            item_id: ITEM_ID,
            deboost_details: [{ violation_reason: 'A' }],
            deboosted_details: [{ violation_reason: 'B' }],
          },
        ],
      },
    });
    expect(asDuas.response.item_list[0]!.deboost_details?.[0]!.violation_reason).toBe('A');
    expect(asDuas.response.item_list[0]!.deboosted_details?.[0]!.violation_reason).toBe('B');
  });

  it('18 — get_item_violation_info: uma linha com `fail_error` chega inteira ao lado de uma linha boa', () => {
    // ⚠️ A TERCEIRA codificação de falha parcial do módulo Product: por LINHA,
    // em banda. O unlist_item usa success_list/failure_list; esta página põe a
    // falha na própria linha. Não existe parser genérico de lote, e não pode
    // existir: quem reconcilia por `item_id` é o chamador.
    const lido = shopeeItemViolationInfoSchema.parse({
      error: '',
      response: {
        item_list: [
          { item_id: ITEM_ID, item_name: 'item bom', item_status: 'BANNED' },
          {
            item_id: ITEM_ID + 1,
            fail_error: 'error_param',
            fail_message: 'Invalid request item_id',
          },
        ],
      },
    });
    expect(lido.response.item_list[0]!.item_status).toBe('BANNED');
    expect(lido.response.item_list[1]!.fail_error).toBe('error_param');
    expect(lido.response.item_list[1]!.item_status).toBeNull();

    // ⚠️ E a tolerância vai um degrau abaixo: a op é lotada em 50, então uma
    // linha ilegível vira o sentinela `null` e as outras 49 sobrevivem — o
    // precedente do get_item_base_info, cuja pré-condição vale aqui também
    // (quem chama já reconcilia por `item_id`).
    const comLinhaIlegivel = shopeeItemViolationInfoSchema.parse({
      error: '',
      response: {
        item_list: [{ item_name: 'linha sem id' }, { item_id: ITEM_ID, item_status: 'NORMAL' }],
      },
    });
    expect(comLinhaIlegivel.response.item_list[0]).toBeNull();
    expect(comLinhaIlegivel.response.item_list[1]!.item_id).toBe(ITEM_ID);
  });

  it('19 — upload_image: as DUAS posições chegam ao chamador', () => {
    // ⚠️ `image_info` é a forma de arquivo único; `image_info_list[]` é a forma
    // múltipla e carrega `error`/`message` POR ÍNDICE — um 200 pode conter uma
    // falha por arquivo. As duas viajam para quem pode registrar QUAL chegou.
    const lido = shopeeUploadImageSchema.parse(AMOSTRA_UPLOAD);
    expect(lido.response.image_info?.image_id).toBe('-');
    expect(lido.response.image_info_list?.[0]!.image_info?.image_id).toBe('-');
    expect(lido.response.image_info?.image_url_list?.[0]!.image_url_region).toBe('-');
  });

  it('20 — upload_image: um índice com `error` chega com `image_id` null e sem lançar', () => {
    // ⚠️ `image_id` é anulável mesmo sendo o único campo que alguém quer: uma
    // linha de falha por índice traz `error` e um `image_info` sem nada dentro.
    // Exigi-lo aqui recusaria o corpo; quem transforma "sem id" em falha DA FOTO
    // (mantendo as outras) é o chamador.
    const lido = shopeeUploadImageSchema.parse({
      error: '',
      response: {
        image_info_list: [
          { id: 0, error: 'error_param', message: 'image too large', image_info: {} },
          { id: 1, error: '', image_info: { image_id: 'img-ok' } },
        ],
      },
    });
    expect(lido.response.image_info_list?.[0]!.image_info?.image_id).toBeNull();
    expect(lido.response.image_info_list?.[0]!.error).toBe('error_param');
    expect(lido.response.image_info_list?.[1]!.image_info?.image_id).toBe('img-ok');
    expect(lido.response.image_info).toBeNull();
  });

  it('21 — get_item_base_info: `scheduled_publish_time` chega em SEGUNDOS e ausente vira null', () => {
    // ⚠️ É o ÚNICO campo que separa um anúncio AGENDADO de um PAUSADO: os dois
    // estão em `item_status: 'UNLIST'` e o wire não diz mais nada sobre a
    // diferença. Sem ele o braço `agendado` do fold é código morto.
    //
    // ⚠️ SEGUNDOS, como `create_time`/`update_time` desta mesma página — e ao
    // contrário de TODO carimbo de produto deste repo, que é em milissegundos. A
    // conversão é da app, nunca deste schema.
    const agendado = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { item_status: 'UNLIST', scheduled_publish_time: 1733590920 }),
    );
    expect(agendado.response.item_list[0]!.scheduled_publish_time).toBe(1733590920);
    // Segundos, não milissegundos: o valor da amostra da página é de 2024, e
    // lido como ms seria 1970.
    expect(new Date(1733590920 * 1000).getUTCFullYear()).toBe(2024);

    // Um serializador que cite o número não custa a página (a regra do #1087).
    const citado = shopeeItemBaseInfoSchema.parse(
      corpoItemBase({}, { scheduled_publish_time: '1733590920' }),
    );
    expect(citado.response.item_list[0]!.scheduled_publish_time).toBe(1733590920);

    // E uma listagem comum simplesmente não o traz.
    expect(
      shopeeItemBaseInfoSchema.parse(corpoItemBase({}, { item_status: 'NORMAL' })).response
        .item_list[0]!.scheduled_publish_time,
    ).toBeNull();
  });

  it('22 — os limites de wire do passo 11 são os que as páginas declaram, um deles MEDIDO no sandbox', () => {
    // ⚠️ TODO limite que o WIRE declara mora no PACOTE, e `apps/shopee` não
    // declara cópia local de nenhum deles: uma segunda cópia de um limite
    // documentado é como as duas divergem no dia em que a sondagem vira uma.
    expect(SHOPEE_TIER_MAX_LEVELS).toBe(2);
    expect(SHOPEE_TIER_MAX_OPTIONS).toBe(100);
    expect(SHOPEE_MODEL_MAX_PER_CALL).toBe(50);
    expect(SHOPEE_MODEL_MAX_PER_ITEM).toBe(100);
    expect(SHOPEE_MODEL_SKU_MAX_LENGTH).toBe(100);
    expect(SHOPEE_ITEM_IMAGE_MAX).toBe(9);
    expect(SHOPEE_UNLIST_MAX_ITEMS).toBe(50);
    expect(SHOPEE_ITEM_VIOLATION_MAX_IDS).toBe(50);
    expect(SHOPEE_UPLOAD_IMAGE_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(SHOPEE_UPLOAD_IMAGE_CONTENT_TYPES).toEqual(['image/jpeg', 'image/jpg', 'image/png']);
    expect(SHOPEE_UPLOAD_IMAGE_SIGNING).toBe('public');
    expect(SHOPEE_UPLOAD_IMAGE_FIELD).toBe('image');
    expect(SHOPEE_UPLOAD_IMAGE_SCENE).toEqual({ normal: 'normal', desc: 'desc' });
    expect(SHOPEE_UPLOAD_IMAGE_SCENE_PADRAO).toBe('normal');
    expect(Object.values(SHOPEE_LOGISTICS_FEE_TYPE)).toEqual([
      'SIZE_SELECTION',
      'SIZE_INPUT',
      'FIXED_DEFAULT_PRICE',
      'CUSTOM_PRICE',
    ]);
    expect(SHOPEE_CONDITION).toEqual({ new: 'NEW', used: 'USED' });

    // ⛔ NEAR-MISS: o enum de ESCRITA tem DOIS valores e não é o conjunto de
    // LEITURA. Um item pode ESTAR `BANNED` ou `SELLER_DELETE`, e nenhuma escrita
    // pode dizer isso.
    expect(Object.values(SHOPEE_ITEM_STATUS_WRITABLE)).toEqual(['NORMAL', 'UNLIST']);
    expect(Object.values(SHOPEE_ITEM_STATUS_WRITABLE)).not.toContain('BANNED');
    expect(Object.values(SHOPEE_ITEM_STATUS_WRITABLE)).not.toContain('SELLER_DELETE');

    // ⚠️ As páginas de tier trazem DUAS frases contraditórias (20 em
    // `error_tier_opt_too_many`, 50 em `error_param`) e uma página de VENDEDOR da
    // Shopee traz 100. O sandbox só MEDIU 21, em 2026-09-17. O docblock tem de
    // separar as três coisas: o que foi medido, de onde vem o 100, e que nenhuma
    // loja BR o confirmou — quem for trocar o literal precisa ler isso.
    const docTier = SECAO_PASSO_11.slice(
      SECAO_PASSO_11.indexOf('Options per tier'),
      SECAO_PASSO_11.indexOf('export const SHOPEE_TIER_MAX_OPTIONS'),
    );
    expect(docTier.length).toBeGreaterThan(200);
    expect(docTier).toContain('MEASURED');
    expect(docTier).toContain('2026-09-17');
    expect(docTier).toContain('21');
    expect(docTier).toContain('seller.shopee.com.my/edu/article/695');
    expect(docTier).toContain('Not\n * confirmed on a BR shop');
    // ⛔ QUASE-IGUAL: a antiga afirmação de que era uma escolha saiu do arquivo.
    // Sem esta linha, um docblock que dissesse as DUAS coisas passaria.
    expect(docTier).not.toContain('A CHOICE, not a doc fact');
    expect(SECAO_PASSO_11).not.toContain('A CHOICE, not a doc fact');
  });

  it('23 — nenhum schema do passo 11 declara um `z.number()` CRU', () => {
    // O mesmo invariante que `integration-response-numbers-tolerant.test.js`
    // guarda no repo, aplicado a ESTA seção: um serializador que cita UM campo
    // não pode custar o recurso inteiro (#1087).
    const codigo = semComentarios(SECAO_PASSO_11);
    expect(codigo.split('\n').filter((linha) => /z\.number\(\)/.test(linha))).toEqual([]);
    // ÂNCORA: a seção foi mesmo encontrada e tem números dentro.
    expect(codigo.length).toBeGreaterThan(1000);
    expect(codigo).toContain('wireInt()');
    expect(codigo).toContain('wireNumber()');
  });
});

/* -------------------------------------------------------------------------- */

/**
 * O trecho do passo 12 — a seção de estoque, do marcador dela até a seção das
 * devoluções (passo 17), MAIS o bloco de limites, que fica lá em cima junto com
 * os outros limites de fio.
 *
 * ⚠️ São DOIS recortes porque o passo 12 declara em dois lugares de propósito:
 * os limites moram todos no mesmo bloco (um limite solto perto do schema que o
 * usa é como se perde a conta de quais existem), e os schemas moram no fim.
 * Colá-los aqui é o que deixa uma asserção falar do passo inteiro sem varrer o
 * passo 11 junto.
 *
 * ⚠️ O recorte de estoque PARA nas devoluções. Antes ia até o fim do arquivo, e
 * o "nenhum `z.number()` cru" do teste 20 cobria o passo 17 por tabela — até a
 * união CRUA de `return_solution` (#1525 R3-1), que é deliberada e tem o seu
 * PRÓPRIO pino de fonte, com a linha nomeada (o describe "`return_solution` do
 * fio até a dobra"). Os passos 13–15b continuam aqui dentro.
 */
const SECAO_ESTOQUE_12 = FONTE_TYPES.slice(
  FONTE_TYPES.indexOf('The stock sync (step 12)'),
  FONTE_TYPES.indexOf('Returns (step 17)'),
);
const SECAO_LIMITES_12 = FONTE_TYPES.slice(
  FONTE_TYPES.indexOf('the stock bounds (step 12)'),
  FONTE_TYPES.indexOf('the envelope-only writes'),
);
const SECAO_PASSO_12 = `${SECAO_LIMITES_12}\n${SECAO_ESTOQUE_12}`;

/**
 * A amostra de resposta da PÁGINA de `update_stock`, VERBATIM.
 *
 * ⚠️ Ela imprime `"-"` em TODOS os campos do envelope, inclusive em `error`.
 * Isso é o placeholder de autoria da doc que `add_item` e `get_model_list`
 * também carregam, e o módulo não tem tolerância nenhuma para ele: `'-'` é uma
 * string NÃO-VAZIA, portanto uma FALHA para quem julga o transporte. O schema
 * só tem de entregá-la intacta.
 */
const AMOSTRA_UPDATE_STOCK = {
  error: '-',
  message: '-',
  warning: '-',
  request_id: '-',
  response: {
    failure_list: [{ model_id: 0, failed_reason: '-' }],
    success_list: [{ model_id: 0, location_id: '-', stock: 0 }],
  },
};

/**
 * A amostra da PÁGINA de `get_item_promotion`, com o `item_id` e os `model_id`
 * trocados pelos ids de fixture — a mesma troca que {@link AMOSTRA_ADD_ITEM}
 * faz. Todo o resto (o `promotion_id`, os instantes, os preços, a posição do
 * `total_reserved_stock`) é o que a página imprime.
 *
 * ⚠️ A amostra aninha `total_reserved_stock` DENTRO de `summary_info`; a tabela
 * de resposta da MESMA página o põe um nível acima. As duas posições estão
 * declaradas e `reservadoDaPromocao` é quem escolhe.
 */
const AMOSTRA_ITEM_PROMOTION = {
  error: '',
  message: '',
  warning: '',
  request_id: 'c878e05df6313b180d40ba67cac74caf',
  response: {
    success_list: [
      {
        item_id: ITEM_ID,
        promotion: [
          {
            promotion_type: 'Discount Promotions',
            promotion_id: 649305216139969,
            model_id: MODEL_ID,
            start_time: 1650609000,
            end_time: 1650616200,
            promotion_price_info: [{ promotion_price: 160 }],
            promotion_staging: 'upcoming',
            promotion_stock_info_v2: { summary_info: { total_reserved_stock: 0 } },
          },
          {
            promotion_type: 'Discount Promotions',
            promotion_id: 649305216139969,
            model_id: MODEL_ID + 1,
            start_time: 1650609000,
            end_time: 1650616200,
            promotion_price_info: [{ promotion_price: 160 }],
            promotion_staging: 'upcoming',
            promotion_stock_info_v2: { summary_info: { total_reserved_stock: 20 } },
          },
        ],
      },
    ],
  },
};

/**
 * A amostra da PÁGINA de `get_shop_holiday_mode`, VERBATIM.
 *
 * ⚠️ Ela prova o ponto que o seam do passo 12 errou: os sete campos vêm
 * ANINHADOS sob `response`, e não planos. E repare que ela imprime um `error`
 * de falha junto com um corpo completo — mais um lugar onde quem julga sucesso
 * é o transporte.
 *
 * ⚠️ `holiday_mode_description` e `debug_msg` chegam com aspas LITERAIS dentro
 * da string; é o que a página imprime e não é papel deste schema limpar.
 */
const AMOSTRA_HOLIDAY_MODE = {
  error: 'error_shop_not_exists',
  message: 'Invalid partner_id or shopid.',
  request_id: '6745b892295d750abf83a29430510400',
  response: {
    holiday_mode_on: true,
    holiday_mode_mtime: 1763435974,
    holiday_mode_type: 1,
    holiday_mode_start_time: 1770883200,
    holiday_mode_end_time: 1773305999,
    holiday_mode_description: '"Spring Festival"',
    debug_msg: '""',
  },
};

/**
 * A amostra da PÁGINA de `get_warehouse_detail`, VERBATIM — endereço e tudo.
 *
 * ⚠️ O `response` dela é um ARRAY de topo, o único do pacote, e o `error` que a
 * acompanha é `warehouse.error_not_in_whitelist`: a própria página documenta o
 * caso comum (loja sem multi-armazém) imprimindo o erro ao lado de uma lista.
 *
 * ⚠️ O endereço (`state`, `city`, `district`, `town`, `address`, `zipcode`,
 * `state_code`) é de DOCUMENTAÇÃO e fica aqui só para provar que ele atravessa
 * pelo `.passthrough()` sem que nada o declare.
 */
const AMOSTRA_WAREHOUSE = {
  request_id: '16488d76e337c606s5504f26',
  error: 'warehouse.error_not_in_whitelist',
  message: 'Your shop is not in multi-warehouse whitelist.',
  response: [
    {
      warehouse_id: 6,
      warehouse_name: 'warehouse1',
      warehouse_type: 1,
      location_id: 'IDZ',
      address_id: 118454205,
      region: 'ID',
      state: 'ACEH',
      city: 'KAB. ACEH UTARA',
      district: 'Mato Grosso',
      town: 'Av Maria H A dos Santos',
      address: 'Parque Sagrada Família',
      zipcode: '24379',
      state_code: '12345',
      holiday_mode_state: 0,
    },
  ],
};

/** Uma promoção mínima, para as asserções que só falam de UMA posição. */
function promocao(extra: Record<string, unknown> = {}): ShopeePromocaoDeItem {
  return shopeePromocaoDeItemSchema.parse({ model_id: MODEL_ID, ...extra });
}

describe('a sincronização de estoque (passo 12)', () => {
  it('1 — a amostra da PÁGINA de update_stock parseia, e `error: "-"` continua a STRING `-`', () => {
    const lido = shopeeUpdateStockSchema.parse(AMOSTRA_UPDATE_STOCK);
    // ⚠️ Nenhuma tolerância: `'-'` é não-vazio, logo é FALHA para o transporte.
    // Se este schema o traduzisse para `''`, uma escrita recusada pela Shopee
    // chegaria ao app como sucesso.
    expect(lido.error).toBe('-');
    expect(lido.error).not.toBe('');
    expect(lido.response.failure_list[0]!.model_id).toBe(0);
    expect(lido.response.failure_list[0]!.failed_reason).toBe('-');
    expect(lido.response.success_list[0]!.location_id).toBe('-');
    expect(lido.response.success_list[0]!.stock).toBe(0);
  });

  it('2 — as duas listas de update_stock chegam `[]` quando o corpo as OMITE', () => {
    // ⚠️ `.default([])` e não `.nullable()`: quem varre `failure_list` para
    // saber o que foi recusado tem de conseguir varrer sempre. Um `undefined`
    // aqui vira um `?.forEach` que não roda, e "nenhum modelo foi recusado" é
    // exatamente a metade silenciosa de uma escrita parcial.
    const lido = shopeeUpdateStockSchema.parse({ error: '', response: {} });
    expect(lido.response.failure_list).toEqual([]);
    expect(lido.response.success_list).toEqual([]);
  });

  it('3 — um `success_list` sem `location_id`/`stock` parseia com os dois em null', () => {
    // A página diz que os dois voltam "in pairs" e só "if seller stock is used
    // in the request": um eco enxuto é um SUCESSO documentado.
    const lido = shopeeUpdateStockSchema.parse({
      error: '',
      response: { success_list: [{ model_id: MODEL_ID }] },
    });
    expect(lido.response.success_list[0]!.location_id).toBeNull();
    expect(lido.response.success_list[0]!.stock).toBeNull();
    // ÂNCORA: `stock: 0` NÃO é a mesma coisa que ausente.
    const comZero = shopeeUpdateStockSchema.parse({
      error: '',
      response: { success_list: [{ model_id: MODEL_ID, stock: 0 }] },
    });
    expect(comZero.response.success_list[0]!.stock).toBe(0);
  });

  it('4 — a amostra da PÁGINA de get_item_promotion parseia, com `promotion_id` STRING', () => {
    const lido = shopeeItemPromotionSchema.parse(AMOSTRA_ITEM_PROMOTION);
    expect(lido.response.success_list).toHaveLength(1);
    expect(lido.response.success_list[0]!.item_id).toBe(ITEM_ID);
    expect(lido.response.success_list[0]!.promotion).toHaveLength(2);
    const p = lido.response.success_list[0]!.promotion[0]!;
    expect(p.promotion_id).toBe('649305216139969');
    expect(typeof p.promotion_id).toBe('string');
    expect(p.promotion_staging).toBe(SHOPEE_PROMOTION_STAGING.upcoming);
    expect(p.start_time).toBe(1650609000);
    expect(p.promotion_price_info?.[0]!.promotion_price).toBe(160);
    // `failure_list` ausente na amostra vira `[]`, nunca undefined.
    expect(lido.response.failure_list).toEqual([]);
  });

  it('5 — PAR: as DUAS posições documentadas de `total_reserved_stock` dão o MESMO número', () => {
    // ⚠️ A mesma página declara o campo em dois lugares — a amostra o aninha em
    // `summary_info`, a tabela de resposta o põe um nível acima — e os dois
    // significam a mesma coisa. `reservadoDaPromocao` é o ÚNICO leitor, e é por
    // isso que existe: sem ele, metade dos chamadores leria uma das posições e
    // acharia que a promoção não segura nada.
    const aninhado = promocao({
      promotion_stock_info_v2: { summary_info: { total_reserved_stock: 7 } },
    });
    const irmao = promocao({ promotion_stock_info_v2: { total_reserved_stock: 7 } });
    expect(reservadoDaPromocao(aninhado)).toBe(7);
    expect(reservadoDaPromocao(irmao)).toBe(7);
    expect(reservadoDaPromocao(aninhado)).toBe(reservadoDaPromocao(irmao));
  });

  it('6 — ⛔ QUASE-IGUAL: NENHUMA das duas posições ⇒ `null`, que NÃO é `0`', () => {
    // ⚠️ A direção que importa. `0` significa "a promoção não segura nada" e
    // autoriza vender tudo; `null` significa "a página não disse". Dobrar os
    // dois no mesmo valor é o único erro aqui que VENDE A MAIS.
    expect(reservadoDaPromocao(promocao())).toBeNull();
    expect(reservadoDaPromocao(promocao({ promotion_stock_info_v2: {} }))).toBeNull();
    expect(reservadoDaPromocao(promocao())).not.toBe(0);

    // ⛔ QUASE-IGUAL 2 (o `??` contra o `||`): um `0` ANINHADO é uma resposta,
    // não uma ausência, e tem de vencer o irmão. Com `||` este caso cairia para
    // o 5 e o chamador acharia que há estoque preso onde não há.
    const zeroAninhado = promocao({
      promotion_stock_info_v2: {
        summary_info: { total_reserved_stock: 0 },
        total_reserved_stock: 5,
      },
    });
    expect(reservadoDaPromocao(zeroAninhado)).toBe(0);
    expect(reservadoDaPromocao(zeroAninhado)).not.toBe(5);

    // ÂNCORA: com o aninhado NULO, o irmão é quem responde.
    const soIrmao = promocao({
      promotion_stock_info_v2: {
        summary_info: { total_reserved_stock: null },
        total_reserved_stock: 5,
      },
    });
    expect(reservadoDaPromocao(soIrmao)).toBe(5);
  });

  it('7 — um `promotion_id` uint64 em forma de STRING atravessa com os dígitos EXATOS', () => {
    const p = promocao({ promotion_id: '18446744073709551615' });
    expect(p.promotion_id).toBe('18446744073709551615');
    expect(idOpacoExato('18446744073709551615')).toBe(true);
  });

  it('8 — um `promotion_id` uint64 em forma de NÚMERO parseia (sem `too_big`) e NÃO é exato', () => {
    // ⚠️ Este é o defeito que o passo 12 consertou, e ele tem DUAS metades.
    // (a) Sob `wireInt()` a página INTEIRA caía: Zod 4 responde `too_big` acima
    // de 2^53. Agora o corpo parseia.
    const corpo = JSON.parse(
      '{"error":"","response":{"success_list":[{"item_id":1,"promotion":[{"promotion_id":9007199254740993}]}]}}',
    ) as unknown;
    const lido = shopeeItemPromotionSchema.safeParse(corpo);
    expect(lido.error?.issues.map((i) => `${i.path.join('.')}:${i.code}`) ?? []).toEqual([]);
    expect(lido.success).toBe(true);

    // (b) ...mas o valor JÁ chegou arredondado do `JSON.parse`, e nenhum
    // preprocess pode desfazer isso. Os dígitos são plausíveis e NÃO são o id.
    expect(lido.data!.response.success_list[0]!.promotion[0]!.promotion_id).toBe(
      '9007199254740992',
    );
    expect(idOpacoExato(JSON.parse('9007199254740993'))).toBe(false);
  });

  it('9 — PAR: um id SEGURO é exato como número e como string; ⛔ QUASE-IGUAL: um acima de 2^53 não', () => {
    expect(idOpacoExato(ITEM_ID)).toBe(true);
    expect(idOpacoExato(String(ITEM_ID))).toBe(true);
    // Uma string NUNCA é inexata — a Shopee a entregou com aspas, portanto
    // intacta, e `idOpacoExato` só sabe falar de números.
    expect(idOpacoExato('x')).toBe(true);
    expect(idOpacoExato(null)).toBe(true);
    // ⛔ O limite: o maior seguro passa, o seguinte não.
    expect(idOpacoExato(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(idOpacoExato(Number.MAX_SAFE_INTEGER + 2)).toBe(false);
  });

  it('10 — um modelo com `promotion_id` uint64 parseia e TODO o resto continua legível', () => {
    // ⚠️ A razão de o conserto ter valido a pena: `promotion_id` viaja dentro de
    // `shopeeModelSchema`, e sob `wireInt()` UM id grande derrubaria o modelo
    // inteiro — sku, estoque, preço — por causa de um campo que ninguém grava.
    const modelo = shopeeModelSchema.parse(
      JSON.parse(
        '{"model_id":2000458802,"model_sku":"SKU-AZUL-M","promotion_id":9007199254740993,"has_promotion":true,"weight":"0.35"}',
      ),
    );
    expect(modelo.promotion_id).toBe('9007199254740992');
    expect(modelo.model_id).toBe(2000458802);
    expect(modelo.model_sku).toBe('SKU-AZUL-M');
    expect(modelo.has_promotion).toBe(true);
    expect(modelo.weight).toBe('0.35');
  });

  it('11 — a amostra da PÁGINA de get_shop_holiday_mode parseia — e ela é EMBRULHADA', () => {
    // ⚠️ O seam do passo 12 descreveu esta operação como PLANA. A página é quem
    // manda, e a amostra dela aninha os sete campos sob `response`.
    const lido = shopeeShopHolidayModeSchema.parse(AMOSTRA_HOLIDAY_MODE);
    expect(lido.response.holiday_mode_on).toBe(true);
    expect(lido.response.holiday_mode_type).toBe(SHOPEE_HOLIDAY_MODE_TYPE.parcial);
    expect(lido.response.holiday_mode_mtime).toBe(1763435974);
    expect(lido.response.holiday_mode_start_time).toBe(1770883200);
    expect(lido.response.holiday_mode_end_time).toBe(1773305999);
    expect(lido.response.holiday_mode_description).toBe('"Spring Festival"');
    expect(lido.response.debug_msg).toBe('""');
    // A página não declara `warning`; o envelope o dá como null sem reclamar.
    expect(lido.warning).toBeNull();
  });

  it('12 — ⛔ QUASE-IGUAL: o MESMO corpo em forma PLANA (sem `response`) FALHA', () => {
    // ⚠️ Embrulhado e plano são dois corpos a uma chamada de distância, e é o
    // schema da operação que tem de saber qual é — o mesmo argumento do
    // `dataOp`. Se esta declaração estivesse errada, o feriado da loja leria
    // `null` em tudo e o portão diria "não há feriado" para sempre.
    const plano = { ...AMOSTRA_HOLIDAY_MODE.response, error: '', request_id: 'req-plano' };
    const recusado = shopeeShopHolidayModeSchema.safeParse(plano);
    expect(recusado.success).toBe(false);
    expect(recusado.error?.issues.map((i) => i.path.join('.'))).toContain('response');

    // ÂNCORA: o MESMO corpo plano parseia no schema do PAYLOAD, que é só o miolo.
    const miolo = shopeeShopHolidayModePayloadSchema.parse(AMOSTRA_HOLIDAY_MODE.response);
    expect(miolo.holiday_mode_on).toBe(true);
  });

  it('13 — `holiday_mode_type` 0 e 1 parseiam, e a constante nomeia a polaridade da PÁGINA', () => {
    // ⚠️ Os números leem ao CONTRÁRIO: o MAIOR é o estado mais brando. Uma
    // constante com a polaridade trocada é um portão que fecha a loja no
    // feriado parcial e a deixa aberta no total.
    expect(SHOPEE_HOLIDAY_MODE_TYPE.total).toBe(0);
    expect(SHOPEE_HOLIDAY_MODE_TYPE.parcial).toBe(1);
    for (const tipo of [0, 1]) {
      const lido = shopeeShopHolidayModePayloadSchema.parse({
        holiday_mode_on: true,
        holiday_mode_type: tipo,
      });
      expect(lido.holiday_mode_type).toBe(tipo);
    }
    // A citação da página fica no docblock, e é ela que prova a polaridade.
    expect(SECAO_LIMITES_12).toContain('1: Partial Holiday');
    expect(SECAO_LIMITES_12).toContain('0: Full Holiday');
  });

  it('14 — a amostra da PÁGINA de get_warehouse_detail parseia como ARRAY, `location_id` STRING', () => {
    const lido = shopeeWarehouseDetailSchema.parse(AMOSTRA_WAREHOUSE);
    expect(Array.isArray(lido.response)).toBe(true);
    expect(lido.response).toHaveLength(1);
    const w = lido.response[0]!;
    // ⚠️ `IDZ` — um código curto e opaco. Sob `wireInt()` ele não seria só
    // impreciso: não é número nenhum, e a página inteira cairia.
    expect(w.location_id).toBe('IDZ');
    expect(typeof w.location_id).toBe('string');
    expect(w.warehouse_type).toBe(SHOPEE_WAREHOUSE_TYPE.coleta);
    expect(w.holiday_mode_state).toBe(0);
    expect(w.warehouse_id).toBe(6);
    // O endereço atravessa sem que nada o declare.
    expect((w as Record<string, unknown>).zipcode).toBe('24379');
    // E o `error` que a página imprime ao lado da lista chega intacto.
    expect(lido.error).toBe(SHOPEE_WAREHOUSE_SEM_ACESSO[0]);
  });

  it('15 — ⛔ QUASE-IGUAL: o MESMO corpo sob um payload OBJETO FALHA', () => {
    // ⚠️ A única operação do pacote cujo `response` é um array de topo. Array e
    // objeto não são intercambiáveis, e quem sabe qual é tem de ser o schema.
    const comoObjeto = wrappedOp(z.object({ warehouse_list: z.array(shopeeWarehouseSchema) }));
    const recusado = comoObjeto.safeParse(AMOSTRA_WAREHOUSE);
    expect(recusado.success).toBe(false);

    // ÂNCORA (o caminho inverso): um `response` OBJETO falha no schema de array.
    const inverso = shopeeWarehouseDetailSchema.safeParse({
      error: '',
      response: { warehouse_list: [] },
    });
    expect(inverso.success).toBe(false);
    expect(inverso.error?.issues.map((i) => i.path.join('.'))).toContain('response');
  });

  it('16 — os quatro campos novos de get_shop_info default para `null` quando AUSENTES', () => {
    // ⚠️ `null` aqui é "a página não disse", jamais `false`: três deles só voltam
    // para as lojas que eles descrevem, e a amostra da página não imprime
    // nenhum. Um portão que lesse `null` como `false` decidiria sobre um fato
    // que nunca chegou.
    const lido = shopeeShopInfoSchema.parse(SHOP_INFO);
    expect(lido.is_upgraded_cbsc).toBeNull();
    expect(lido.is_mart_shop).toBeNull();
    expect(lido.is_outlet_shop).toBeNull();
    expect(lido.mart_outlet_structure_type).toBeNull();
    // ⛔ QUASE-IGUAL: nulo NÃO é falso, e o teste tem de dizer isso.
    expect(lido.is_mart_shop).not.toBe(false);
  });

  it('17 — ...e chegam quando PRESENTES, inclusive `false` e a estrutura de armazém', () => {
    const lido = shopeeShopInfoSchema.parse({
      ...SHOP_INFO,
      is_upgraded_cbsc: false,
      is_mart_shop: true,
      is_outlet_shop: false,
      mart_outlet_structure_type: 'warehouse_mart_shop',
    });
    expect(lido.is_upgraded_cbsc).toBe(false);
    expect(lido.is_upgraded_cbsc).not.toBeNull();
    expect(lido.is_mart_shop).toBe(true);
    expect(lido.is_outlet_shop).toBe(false);
    expect(lido.mart_outlet_structure_type).toBe('warehouse_mart_shop');

    // ⚠️ LOOSE de propósito: uma quinta estrutura tem de custar UMA decisão de
    // portão, nunca a leitura de loja de que toda tela de conta depende.
    const desconhecida = shopeeShopInfoSchema.parse({
      ...SHOP_INFO,
      mart_outlet_structure_type: 'estrutura_que_ainda_nao_existe',
    });
    expect(desconhecida.mart_outlet_structure_type).toBe('estrutura_que_ainda_nao_existe');
  });

  it('18 — cada limite do passo 12 está FIXADO, e cada um cita a sua página', () => {
    expect(SHOPEE_UPDATE_STOCK_MAX_MODELS).toBe(50);
    expect(SHOPEE_STOCK_MIN_WIRE).toBe(0);
    expect(SHOPEE_ITEM_PROMOTION_MAX_IDS).toBe(50);
    expect(SHOPEE_HOLIDAY_MODE_TYPE).toEqual({ total: 0, parcial: 1 });
    expect(SHOPEE_WAREHOUSE_TYPE).toEqual({ coleta: 1, retorno: 2 });
    expect(SHOPEE_PROMOTION_STAGING).toEqual({ ongoing: 'ongoing', upcoming: 'upcoming' });
    expect([...SHOPEE_WAREHOUSE_SEM_ACESSO]).toEqual([
      'warehouse.error_not_in_whitelist',
      'warehouse.error_can_not_find_warehouse',
    ]);

    // ⚠️ `SHOPEE_STOCK_MIN_WIRE` é ZERO, e zero é uma QUANTIDADE — não uma
    // ausência e não o `> 0` que todo campo com cara de id usa. Zerar um anúncio
    // é a operação normal quando a Shopee devolve estoque sozinha ao cancelar um
    // pedido (anúncio 1445 BR).
    expect(SHOPEE_STOCK_MIN_WIRE).not.toBe(1);

    // As citações de página, que são o que impede um literal de virar palpite.
    expect(SECAO_LIMITES_12).toContain('Length should be between 1 to 50.');
    expect(SECAO_LIMITES_12).toContain('can send 1 to 50 items');
    expect(SECAO_LIMITES_12).toContain('Pickup Warehouse');
    expect(SECAO_LIMITES_12).toContain('multi-warehouse');
    expect(SECAO_LIMITES_12).toContain('ongoing/upcoming');
  });

  it('19 — os três limites de modelos são declarados SEPARADAMENTE, e só o do ITEM é 100', () => {
    // ⚠️ Vêm de páginas DIFERENTES: quantos modelos cabem numa escrita de
    // estoque, quantos cabem numa escrita de MODELOS, e quantos um item pode TER.
    // Os dois primeiros valem 50 HOJE; uma constante só — ou uma definida em
    // termos da outra — faria a próxima medição mexer nas duas de uma vez, e uma
    // delas ficaria errada sem que nada falhasse. Foi o que aconteceu com os dois
    // últimos: um 50 só, e todo anúncio de 51 a 100 variações era recusado.
    expect(SHOPEE_UPDATE_STOCK_MAX_MODELS).toBe(SHOPEE_MODEL_MAX_PER_CALL);
    expect(SHOPEE_MODEL_MAX_PER_ITEM).not.toBe(SHOPEE_MODEL_MAX_PER_CALL);
    const codigo = semComentarios(FONTE_TYPES);
    expect(codigo).toContain('export const SHOPEE_UPDATE_STOCK_MAX_MODELS = 50;');
    expect(codigo).toContain('export const SHOPEE_MODEL_MAX_PER_CALL = 50;');
    expect(codigo).toContain('export const SHOPEE_MODEL_MAX_PER_ITEM = 100;');
    // ⛔ QUASE-IGUAL: nenhuma é definida em termos de outra (a declaração é um
    // literal, já conferida acima; aqui, que o nome aparece UMA vez no código).
    for (const nome of [
      'SHOPEE_UPDATE_STOCK_MAX_MODELS',
      'SHOPEE_MODEL_MAX_PER_CALL',
      'SHOPEE_MODEL_MAX_PER_ITEM',
    ]) {
      expect(codigo.split(nome)).toHaveLength(2);
    }
    // E os docblocks dizem de onde cada número vem, e que a igualdade é coincidência.
    expect(SECAO_LIMITES_12).toContain('SHOPEE_MODEL_MAX_PER_ITEM');
    expect(SECAO_LIMITES_12).toContain('SHOPEE_MODEL_MAX_PER_CALL');
    expect(SECAO_PASSO_11).toContain('SHOPEE_UPDATE_STOCK_MAX_MODELS');
    expect(SECAO_PASSO_11).toContain('this\n * is evidence and not a documented bound');
  });

  it('20 — nenhum schema do passo 12 declara um `z.number()` CRU', () => {
    // O mesmo invariante que `integration-response-numbers-tolerant.test.js`
    // guarda no repo, aplicado a ESTA seção (#1087).
    const codigo = semComentarios(SECAO_PASSO_12);
    expect(codigo.split('\n').filter((linha) => /z\.number\(\)/.test(linha))).toEqual([]);
    // ÂNCORA: a seção foi mesmo encontrada e tem números dentro.
    expect(codigo.length).toBeGreaterThan(1000);
    expect(codigo).toContain('wireInt()');
    expect(SECAO_ESTOQUE_12.length).toBeGreaterThan(1000);
    expect(SECAO_LIMITES_12.length).toBeGreaterThan(500);
  });

  it('21 — o docblock de `promotion_id` diz que o campo é uma STRING OPACA', () => {
    // ⚠️ Este arquivo já viveu o contrário: o docblock avisava do uint64 e o
    // código usava `wireInt()` assim mesmo. A asserção existe para que as duas
    // metades não possam voltar a discordar em silêncio.
    const doc = FONTE_TYPES.slice(
      FONTE_TYPES.indexOf('One model (variation) of an item.'),
      FONTE_TYPES.indexOf('export const shopeeModelSchema'),
    );
    expect(doc.length).toBeGreaterThan(200);
    expect(doc).toContain('OPAQUE STRING');
    expect(doc).toContain('uint64');
    // ⛔ QUASE-IGUAL: a afirmação antiga — que ele é lido como número — saiu.
    expect(doc).not.toContain('read as a number');
    // ⚠️ O escopo é a SEÇÃO DO PASSO 9, não o arquivo. O terceiro sítio — a
    // linha de item de `get_order_detail`, na seção de pedidos — ficou fora do
    // passo 12 por estar na importação de pedidos (tráfego real) e foi
    // consertado num follow-up dele. O backstop do ARQUIVO inteiro é o teste
    // "nenhuma das três posições de `promotion_id`…", no describe do detalhe do
    // pedido; este continua fatiando só o passo 9.
    expect(semComentarios(SECAO_PASSO_9)).not.toContain('promotion_id: wireInt()');
    expect(semComentarios(SECAO_PASSO_9)).toContain('promotion_id: shopeeIdOpaco()');
  });

  it('22 — as três posições de `location_id` são STRING, nunca número', () => {
    // ⚠️ `location_id` é o valor que amarra a escrita multi-armazém: ele sai no
    // pedido, volta no eco de `update_stock` e é listado por
    // `get_warehouse_detail`. Se UMA das três o lesse como número, as outras
    // duas comparariam contra outra coisa — e `IDZ` nem número é.
    const doWarehouse =
      shopeeWarehouseDetailSchema.parse(AMOSTRA_WAREHOUSE).response[0]!.location_id;
    const doEco = shopeeUpdateStockSchema.parse({
      error: '',
      response: { success_list: [{ model_id: MODEL_ID, location_id: 'IDZ', stock: 3 }] },
    }).response.success_list[0]!.location_id;
    expect(doWarehouse).toBe('IDZ');
    expect(doEco).toBe('IDZ');
    expect(doWarehouse).toBe(doEco);
    // ⛔ QUASE-IGUAL: um código de outra região NÃO é o mesmo lugar.
    const outro = shopeeWarehouseSchema.parse({ warehouse_id: 7, location_id: 'SGZ' });
    expect(outro.location_id).toBe('SGZ');
    expect(outro.location_id).not.toBe(doWarehouse);
  });

  it('23 — uma recusa SEM `model_id` (item sem modelos, produção BR 2026-12-16) parseia com `null`', () => {
    // A primeira reconciliação em produção: nove itens SEM modelos recusados, e
    // cada corpo falhou o `model_id` obrigatório da linha de `failure_list`. O
    // parse lançava ANTES de alguém ler a recusa — a tarefa caía e repetia a
    // mesma escrita. A chave AUSENTE é o achado de `update_price` com as listas
    // trocadas.
    const lido = shopeeUpdateStockSchema.parse({
      error: 'product.error_busi',
      response: { failure_list: [{ failed_reason: 'recusado' }], success_list: [] },
    });
    expect(lido.response.failure_list[0]!.model_id).toBeNull();
    expect(lido.response.failure_list[0]!.failed_reason).toBe('recusado');
    // `null` explícito lê igual à ausência.
    const comNull = shopeeUpdateStockSchema.parse({
      error: '',
      response: { failure_list: [{ model_id: null, failed_reason: 'x' }] },
    });
    expect(comNull.response.failure_list[0]!.model_id).toBeNull();
  });

  it('24 — ⛔ QUASE-IGUAL: `0` continua `0`, e um id NÃO-numérico (`""` inclusive) continua RECUSADO', () => {
    // Só a AUSÊNCIA (e o `null`) vira `null`. Uma linha malformada não é uma
    // chave ausente — dobrá-la para `null` esconderia uma mudança de formato.
    const zero = shopeeUpdateStockSchema.parse({
      error: '',
      response: { failure_list: [{ model_id: 0, failed_reason: 'x' }] },
    });
    expect(zero.response.failure_list[0]!.model_id).toBe(0);
    expect(zero.response.failure_list[0]!.model_id).not.toBeNull();
    for (const ruim of ['', 'abc']) {
      const r = shopeeUpdateStockSchema.safeParse({
        error: '',
        response: { failure_list: [{ model_id: ruim, failed_reason: 'x' }] },
      });
      expect(r.success, JSON.stringify(ruim)).toBe(false);
    }
    // E o lado do SUCESSO não afrouxou: um eco sem `model_id` ainda é refutado.
    const ecoSemId = shopeeUpdateStockSchema.safeParse({
      error: '',
      response: { success_list: [{ stock: 3 }] },
    });
    expect(ecoSemId.success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */

/**
 * O bloco de `update_price` na FONTE — do marcador dele até o `get_item_promotion`
 * seguinte. Ele mora DENTRO de {@link SECAO_ESTOQUE_12} (que vai até a seção
 * das devoluções), então o invariante "nenhum `z.number()` cru" do passo 12 já o cobre;
 * este recorte é o que deixa uma asserção falar SÓ do passo 13.
 */
const INICIO_PRECO_13 = FONTE_TYPES.indexOf('update_price (step 13)');
const SECAO_PRECO_13 = FONTE_TYPES.slice(
  INICIO_PRECO_13,
  FONTE_TYPES.indexOf('get_item_promotion', INICIO_PRECO_13),
);

/**
 * A FORMA da amostra de resposta da página de `update_price`, como o E1 §2.3 a
 * transcreve: `error: ""` com as DUAS listas preenchidas, `failed_reason: "fail"`
 * e uma linha de eco com `model_id: 0` (o item sem modelo). Os ids são os de
 * fixture e o preço é o `11.11` do exemplo do `guide 223 §2.1`.
 */
const AMOSTRA_UPDATE_PRICE = {
  error: '',
  message: '',
  warning: '',
  request_id: 'req-update-price',
  response: {
    failure_list: [{ model_id: MODEL_ID, failed_reason: 'fail' }],
    success_list: [{ model_id: 0, original_price: 11.11 }],
  },
};

/** Uma resposta de `update_price` com o `response` dado. */
function precoComResposta(response: Record<string, unknown>) {
  return shopeeUpdatePriceSchema.parse({ error: '', request_id: 'req-preco', response });
}

describe('update_price (passo 13)', () => {
  it('1 — a amostra da página parseia: `error: ""` COM as duas listas, cada uma lida por `model_id`', () => {
    const lido = shopeeUpdatePriceSchema.parse(AMOSTRA_UPDATE_PRICE);
    // ⚠️ A falha parcial documentada é um envelope de SUCESSO. Quem grava o
    // resultado tem de varrer as duas listas; a ausência de exceção não diz nada.
    expect(lido.error).toBe('');
    expect(lido.response.failure_list).toEqual([{ model_id: MODEL_ID, failed_reason: 'fail' }]);
    expect(lido.response.success_list).toEqual([{ model_id: 0, original_price: 11.11 }]);
    // O método devolve o ENVELOPE inteiro: o `warning` é um canal de falha parcial.
    expect(lido.warning).toBe('');
    // O tipo do eco é número-ou-nulo — nunca string, nunca inteiro obrigatório.
    const eco: number | null = lido.response.success_list[0]!.original_price;
    expect(eco).toBe(11.11);
  });

  it('2 — ⛔ QUASE-IGUAL: o MESMO corpo PLANO (sem `response`) FALHA, e um `error` não-vazio atravessa INTACTO', () => {
    // Embrulhado e plano estão a uma chamada de distância; é o schema da
    // operação que sabe qual é.
    const plano = { ...AMOSTRA_UPDATE_PRICE.response, error: '', request_id: 'req-plano' };
    const recusado = shopeeUpdatePriceSchema.safeParse(plano);
    expect(recusado.success).toBe(false);
    expect(recusado.error?.issues.map((i) => i.path.join('.'))).toContain('response');
    // ÂNCORA: o miolo sozinho parseia no schema do PAYLOAD.
    expect(
      shopeeUpdatePricePayloadSchema.parse(AMOSTRA_UPDATE_PRICE.response).success_list,
    ).toHaveLength(1);

    // Julgar sucesso é do transporte: o schema entrega um `error` de falha como
    // ele veio, sem traduzi-lo para `''`.
    const falha = shopeeUpdatePriceSchema.parse({
      ...AMOSTRA_UPDATE_PRICE,
      error: 'product.error_update_price_fail',
    });
    expect(falha.error).toBe('product.error_update_price_fail');
    expect(falha.error).not.toBe('');
  });

  it('3 — PAR: as duas listas AUSENTES leem igual a `[]`; ⛔ QUASE-IGUAL: o default é POR LISTA e não apaga a vizinha', () => {
    // ⚠️ `.default([])` e não `.nullable()` (M6): um `failure_list` ausente é
    // "nada falhou", e quem varre a lista tem de conseguir varrer sempre. Sem o
    // default, o corpo inteiro cairia; com `.nullable().default(null)`, cada
    // chamador escreveria `?? []` — e o que esquecer leria "nenhum modelo foi
    // recusado", a metade silenciosa de uma escrita parcial.
    const vazio = precoComResposta({});
    expect(vazio.response.failure_list).toEqual([]);
    expect(vazio.response.success_list).toEqual([]);
    const explicito = precoComResposta({ failure_list: [], success_list: [] });
    expect(vazio.response).toEqual(explicito.response);

    // ⛔ Só a lista AUSENTE ganha o default; a presente chega com a sua linha.
    const soSucesso = precoComResposta({
      success_list: [{ model_id: MODEL_ID, original_price: 49.9 }],
    });
    expect(soSucesso.response.failure_list).toEqual([]);
    expect(soSucesso.response.success_list).toEqual([{ model_id: MODEL_ID, original_price: 49.9 }]);
    const soFalha = precoComResposta({
      failure_list: [{ model_id: MODEL_ID, failed_reason: 'fail' }],
    });
    expect(soFalha.response.success_list).toEqual([]);
    expect(soFalha.response.failure_list).toHaveLength(1);
  });

  it('4 — PAR: `failed_reason` AUSENTE e `null` leem `null`; ⛔ QUASE-IGUAL: `""` continua `""` e o texto livre vem VERBATIM', () => {
    const ausente = precoComResposta({ failure_list: [{ model_id: MODEL_ID }] });
    const nulo = precoComResposta({ failure_list: [{ model_id: MODEL_ID, failed_reason: null }] });
    expect(ausente.response.failure_list[0]!.failed_reason).toBeNull();
    expect(nulo.response.failure_list[0]!.failed_reason).toBeNull();

    // ⛔ Uma string vazia é uma RESPOSTA (vazia), não uma ausência: o schema não
    // dobra `""` em `null`, e não apara nem normaliza o texto que o app classifica.
    const vazia = precoComResposta({ failure_list: [{ model_id: MODEL_ID, failed_reason: '' }] });
    expect(vazia.response.failure_list[0]!.failed_reason).toBe('');
    expect(vazia.response.failure_list[0]!.failed_reason).not.toBeNull();
    const texto = '  model ID not exist in sku ';
    const verbatim = precoComResposta({
      failure_list: [{ model_id: MODEL_ID, failed_reason: texto }],
    });
    expect(verbatim.response.failure_list[0]!.failed_reason).toBe(texto);
  });

  it('5 — PAR: o eco `original_price` NÚMERO 12.5 e STRING "12.5" leem 12.5; ⛔ QUASE-IGUAL: "doze", "12,5", "" e "0x1F" são RECUSADOS', () => {
    // ⚠️ M7: o eco é um FLOAT em unidades maiores (duas casas no BR e em SG).
    // Sob `wireInt()` os dois lados deste par cairiam — `12.5` não é inteiro —
    // e a resposta INTEIRA da escrita viraria um erro de schema.
    const numero = precoComResposta({
      success_list: [{ model_id: MODEL_ID, original_price: 12.5 }],
    });
    const aspas = precoComResposta({
      success_list: [{ model_id: MODEL_ID, original_price: '12.5' }],
    });
    expect(numero.response.success_list[0]!.original_price).toBe(12.5);
    expect(aspas.response.success_list[0]!.original_price).toBe(12.5);
    expect(aspas.response.success_list[0]!.original_price).toBe(
      numero.response.success_list[0]!.original_price,
    );
    // Duas casas atravessam exatas, com ou sem aspas.
    expect(
      precoComResposta({ success_list: [{ model_id: MODEL_ID, original_price: '49.99' }] }).response
        .success_list[0]!.original_price,
    ).toBe(49.99);

    // ⛔ Tolerância não é coerção: nada que não seja inequivocamente UM número
    // vira preço. `"12,5"` é o caso pt-BR — a Shopee nunca o manda, e se mandasse
    // ler 125 ou 12 seria inventar um valor.
    for (const ruim of ['doze', '12,5', '', '0x1F', '1 000']) {
      const r = shopeeUpdatePriceSchema.safeParse({
        error: '',
        response: { success_list: [{ model_id: MODEL_ID, original_price: ruim }] },
      });
      expect(r.success, `original_price ${JSON.stringify(ruim)} não pode parsear`).toBe(false);
      expect(r.error?.issues.map((i) => i.path.join('.'))).toContain(
        'response.success_list.0.original_price',
      );
    }
  });

  it('6 — PAR: o eco AUSENTE e `null` leem `null`; ⛔ QUASE-IGUAL: um eco `0` é ZERO, não ausência', () => {
    // Uma confirmação sem o número é um sucesso documentado.
    const ausente = precoComResposta({ success_list: [{ model_id: MODEL_ID }] });
    const nulo = precoComResposta({ success_list: [{ model_id: MODEL_ID, original_price: null }] });
    expect(ausente.response.success_list[0]!.original_price).toBeNull();
    expect(nulo.response.success_list[0]!.original_price).toBeNull();
    // ⛔ `0` é um número que o app compara (e recusa); lê-lo como `null` o
    // esconderia de quem verifica o eco.
    const zero = precoComResposta({ success_list: [{ model_id: MODEL_ID, original_price: 0 }] });
    expect(zero.response.success_list[0]!.original_price).toBe(0);
    expect(zero.response.success_list[0]!.original_price).not.toBeNull();
  });

  it('7 — `model_id: 0` (o item SEM modelo) parseia nas DUAS listas, e `model_id` continua INTEIRO', () => {
    // ⚠️ O próprio eco da página chaveia a linha sem modelo como `0`: um leitor
    // com checagem de positividade derrubaria a resposta do item simples.
    const lido = precoComResposta({
      failure_list: [{ model_id: 0, failed_reason: 'fail' }],
      success_list: [{ model_id: 0, original_price: 10 }],
    });
    expect(lido.response.failure_list[0]!.model_id).toBe(0);
    expect(lido.response.success_list[0]!.model_id).toBe(0);
    // Um `model_id` entre aspas é o mesmo id (a tolerância do pacote inteiro).
    expect(
      precoComResposta({ success_list: [{ model_id: String(MODEL_ID) }] }).response.success_list[0]!
        .model_id,
    ).toBe(MODEL_ID);

    // ⛔ O inverso de M7: o `model_id` NÃO ganha a tolerância de float do eco.
    // Um id fracionário não é id nenhum, e a linha não é reconciliável.
    for (const ruim of [MODEL_ID + 0.5, '2000458802.5']) {
      expect(
        shopeeUpdatePriceSchema.safeParse({
          error: '',
          response: { success_list: [{ model_id: ruim, original_price: 10 }] },
        }).success,
        `model_id ${JSON.stringify(ruim)} não pode parsear`,
      ).toBe(false);
    }
    // ⚠️ `null` saiu do laço do `success_list` com a sonda do passo 13 (B-1): lá
    // a AUSÊNCIA do `model_id` é a forma MEDIDA do eco de um item sem modelo, e o
    // teste 11 a fixa. No `failure_list` o `model_id` continua EXIGIDO — `null`,
    // fracionário ou ausente, a linha de recusa é recusada.
    for (const ruim of [MODEL_ID + 0.5, '2000458802.5', null, undefined]) {
      expect(
        shopeeUpdatePriceSchema.safeParse({
          error: '',
          response: { failure_list: [{ model_id: ruim, failed_reason: 'fail' }] },
        }).success,
        `failure_list model_id ${JSON.stringify(ruim)} não pode parsear`,
      ).toBe(false);
    }
  });

  it('8 — uma chave desconhecida SOBREVIVE no envelope, no payload e em cada linha (passthrough)', () => {
    const lido = shopeeUpdatePriceSchema.parse({
      error: '',
      campo_do_envelope: 'e',
      response: {
        campo_do_payload: 'p',
        failure_list: [{ model_id: MODEL_ID, failed_reason: 'fail', campo_da_falha: 'f' }],
        success_list: [{ model_id: 0, original_price: 11.11, currency: 'BRL' }],
      },
    });
    expect((lido as Record<string, unknown>).campo_do_envelope).toBe('e');
    expect((lido.response as Record<string, unknown>).campo_do_payload).toBe('p');
    expect((lido.response.failure_list[0] as Record<string, unknown>).campo_da_falha).toBe('f');
    expect((lido.response.success_list[0] as Record<string, unknown>).currency).toBe('BRL');
  });

  it('9 — `SHOPEE_UPDATE_PRICE_MAX_MODELS` é 50 e é declarado SEPARADAMENTE de `SHOPEE_UPDATE_STOCK_MAX_MODELS`', () => {
    // ⚠️ Os dois valem 50 HOJE e vêm de páginas DIFERENTES: um limita uma
    // escrita de preço, o outro uma de estoque. Uma constante só — ou uma
    // definida em termos da outra — faria a próxima medição mexer nas duas.
    expect(SHOPEE_UPDATE_PRICE_MAX_MODELS).toBe(50);
    expect(SHOPEE_UPDATE_PRICE_MAX_MODELS).toBe(SHOPEE_UPDATE_STOCK_MAX_MODELS);
    const codigo = semComentarios(FONTE_TYPES);
    expect(codigo).toContain('export const SHOPEE_UPDATE_PRICE_MAX_MODELS = 50;');
    // ⛔ QUASE-IGUAL: nenhuma das duas é definida em termos da outra.
    expect(codigo).not.toContain('SHOPEE_UPDATE_PRICE_MAX_MODELS = SHOPEE_UPDATE_STOCK_MAX_MODELS');
    expect(codigo).not.toContain('SHOPEE_UPDATE_STOCK_MAX_MODELS = SHOPEE_UPDATE_PRICE_MAX_MODELS');
    // E o docblock diz que a igualdade de hoje é coincidência, citando a página.
    expect(SECAO_PRECO_13).toContain('SHOPEE_UPDATE_STOCK_MAX_MODELS');
    expect(SECAO_PRECO_13).toContain('Length should be between 1 to 50.');
  });

  it('10 — o bloco mora entre o estoque e o `get_item_promotion`, e o eco é `wireNumber()` na FONTE', () => {
    // ÂNCORA: o recorte foi achado e tem corpo.
    expect(INICIO_PRECO_13).toBeGreaterThan(-1);
    expect(SECAO_PRECO_13.length).toBeGreaterThan(1000);
    expect(INICIO_PRECO_13).toBeGreaterThan(
      FONTE_TYPES.indexOf('export type ShopeeUpdateStockResponse'),
    );
    expect(INICIO_PRECO_13).toBeLessThan(
      FONTE_TYPES.indexOf('export const shopeeItemPromotionPayloadSchema'),
    );

    const codigo = semComentarios(SECAO_PRECO_13);
    expect(codigo).toContain('original_price: wireNumber().nullable().default(null)');
    // ⛔ QUASE-IGUAL (M7 na fonte): o leitor inteiro no eco é o defeito.
    expect(codigo).not.toContain('original_price: wireInt()');
    expect(codigo.split('\n').filter((linha) => /z\.number\(\)/.test(linha))).toEqual([]);
    // As citações que impedem o docblock de virar palpite.
    expect(SECAO_PRECO_13).toContain('api v2.product.update_price');
    expect(SECAO_PRECO_13).toContain('FREE TEXT');
    expect(SECAO_PRECO_13).toContain('UNVERIFIED');
  });

  it('11 — PAR: o eco de um item SEM modelo chega SEM `model_id` (sonda P4c) e lê `null`, igual a um `null` explícito; ⛔ QUASE-IGUAL: um eco COM modelo mantém o inteiro, e `0` continua `0`', () => {
    // ⚠️ B-1: a forma VIVA, medida no sandbox SG — a linha de sucesso de um item
    // sem modelo traz SÓ `original_price`, com `model_id: 0` enviado e com ele
    // omitido. Sob um `model_id` exigido a operação lançava ShopeeSchemaError
    // (`response.success_list[].model_id`) numa escrita que tinha ATERRISSADO.
    const vivo = shopeeUpdatePriceSchema.parse({
      error: '',
      message: '',
      warning: '',
      request_id: 'req-preco-vivo',
      response: { success_list: [{ original_price: 13.4 }] },
    });
    expect(vivo.response.success_list).toEqual([{ model_id: null, original_price: 13.4 }]);
    expect(vivo.response.failure_list).toEqual([]);
    // Tipado: o id do eco é `number | null` em tempo de compilação.
    const id: number | null = vivo.response.success_list[0]!.model_id;
    expect(id).toBeNull();
    // PAR: um `null` explícito lê IGUAL à ausência.
    const nulo = precoComResposta({ success_list: [{ model_id: null, original_price: 13.4 }] });
    expect(nulo.response.success_list[0]).toEqual(vivo.response.success_list[0]);

    // ⛔ QUASE-IGUAL: um eco COM modelo mantém o inteiro, e o `0` da amostra da
    // página continua ZERO — não vira ausência. Quem casa o eco do item sem
    // modelo casa pela AUSÊNCIA; aqui `0` e `null` são coisas diferentes.
    const comModelo = precoComResposta({
      success_list: [{ model_id: MODEL_ID, original_price: 13.4 }],
    });
    expect(comModelo.response.success_list[0]!.model_id).toBe(MODEL_ID);
    const zero = precoComResposta({ success_list: [{ model_id: 0, original_price: 13.4 }] });
    expect(zero.response.success_list[0]!.model_id).toBe(0);
    expect(zero.response.success_list[0]!.model_id).not.toBeNull();
    // Entre aspas é o mesmo id (a tolerância do pacote inteiro), nunca `null`.
    const aspas = precoComResposta({
      success_list: [{ model_id: String(MODEL_ID), original_price: 13.4 }],
    });
    expect(aspas.response.success_list[0]!.model_id).toBe(MODEL_ID);
  });

  it('12 — ⛔ QUASE-IGUAL: a tolerância é SÓ de AUSÊNCIA — um `model_id` NÃO numérico no eco continua RECUSADO', () => {
    // O `.nullable().default(null)` do B-1 cobre a chave que NÃO veio. Uma chave
    // que veio com lixo é outra coisa: um formato novo, e lê-lo como "item sem
    // modelo" casaria o eco com a linha errada.
    for (const ruim of ['abc', '', 'null', '0x1F', '2000458802.5', MODEL_ID + 0.5, true, {}]) {
      const r = shopeeUpdatePriceSchema.safeParse({
        error: '',
        response: { success_list: [{ model_id: ruim, original_price: 13.4 }] },
      });
      expect(r.success, `eco model_id ${JSON.stringify(ruim)} não pode parsear`).toBe(false);
      expect(r.error?.issues.map((i) => i.path.join('.'))).toContain(
        'response.success_list.0.model_id',
      );
    }
  });

  it('13 — FONTE: só o `model_id` do `success_list` é anulável; o do `failure_list` continua `wireInt()` puro, e o docblock cita a sonda', () => {
    const codigo = semComentarios(SECAO_PRECO_13);
    const inicioFalha = codigo.indexOf('failure_list:');
    const inicioSucesso = codigo.indexOf('success_list:');
    expect(inicioFalha).toBeGreaterThan(-1);
    expect(inicioSucesso).toBeGreaterThan(inicioFalha);
    const falha = codigo.slice(inicioFalha, inicioSucesso);
    const sucesso = codigo.slice(inicioSucesso);
    expect(falha).toContain('model_id: wireInt(),');
    expect(falha).not.toContain('model_id: wireInt().nullable()');
    expect(sucesso).toContain('model_id: wireInt().nullable().default(null),');
    expect(codigo.split('model_id: wireInt().nullable()').length - 1).toBe(1);
    // A citação que impede o docblock de virar palpite.
    expect(SECAO_PRECO_13).toContain('P4c');
  });
});

/* -------------------------------------------------------------------------- */
/*                       A etiqueta (passo 15)                                */
/* -------------------------------------------------------------------------- */

/** ⚠️ Ids de FIXTURE — nunca um pedido, pacote ou rastreio real. */
const ORDER_SN_ETQ = '260910KJBHUJDM';
const PACOTE_ETQ = 'OFG000000000001';
const PACOTE_ETQ_2 = 'OFG000000000002';
const RASTREIO_ETQ = 'BR000000000000T';

/**
 * A amostra de resposta da PÁGINA de `get_shipping_parameter`, VERBATIM — os
 * `address_id` 123/234 e o texto de endereço são os placeholders da própria
 * documentação.
 *
 * ⚠️ Ela oferece DOIS modos de uma vez (`dropoff: []` ao lado de `pickup`), não
 * traz `non_integrated`, imprime `"dropoff": null` e `time_slot_list: null`. É
 * a forma que prova que a página escreve `null` para lista vazia.
 */
const AMOSTRA_SHIPPING_PARAMETER = {
  error: '',
  message: '',
  response: {
    info_needed: { dropoff: [], pickup: ['address_id', 'pickup_time_id'] },
    dropoff: null,
    pickup: {
      address_list: [
        {
          address_id: 123,
          region: 'SG',
          state: '',
          city: '',
          district: '',
          town: '',
          address: '',
          zipcode: '40009',
          address_flag: ['default_address', 'pickup_address', 'return_address'],
          time_slot_list: null,
        },
        {
          address_id: 234,
          region: 'SG',
          state: '',
          city: '',
          district: '',
          town: '',
          address: 'hhh, #34',
          zipcode: 'xxx',
          address_flag: [],
          time_slot_list: null,
        },
      ],
    },
  },
  request_id: '2880a5a28510424eaa3288fd941fae2c',
};

/** A amostra da página de `get_tracking_number`, com os dois números trocados por fixtures. */
const AMOSTRA_TRACKING = {
  error: '',
  message: '',
  response: { tracking_number: RASTREIO_ETQ, first_mile_tracking_number: 'CNF000000000000' },
  request_id: '9d07076ffda5407bb7c559f0b82ed91e',
};

/**
 * A amostra da página de `get_shipping_document_parameter`, com os ids trocados
 * por fixtures (os dois `order_sn` da página viram UM só; a linha que falhou
 * continua SEM `package_number`, como na página).
 *
 * ⚠️ Um corpo de SUCESSO com `warning` em LISTA — o que o envelope estrito
 * recusa e o `avisoEmLista` do transporte existe para aceitar.
 */
const AMOSTRA_DOC_PARAMETRO = {
  error: '',
  message: '',
  response: {
    result_list: [
      {
        order_sn: ORDER_SN_ETQ,
        package_number: PACOTE_ETQ,
        suggest_shipping_document_type: 'THERMAL_AIR_WAYBILL',
        selectable_shipping_document_type: ['THERMAL_AIR_WAYBILL'],
      },
      {
        order_sn: ORDER_SN_ETQ,
        fail_error: 'logistics.order_not_exist',
        fail_message: `The order_sn ${ORDER_SN_ETQ} you provided is not exist. Please check`,
      },
    ],
  },
  warning: [{ order_sn: ORDER_SN_ETQ }],
  request_id: '8412939d0fbd48c9a548fba4b710a7f6',
};

/** A amostra de SUCESSO da página de `create_shipping_document` — `warning: null`. */
const AMOSTRA_CREATE_OK = {
  error: '',
  message: '',
  response: { result_list: [{ order_sn: ORDER_SN_ETQ }] },
  warning: null,
  request_id: '80e9644be9c077bec9f89a762e2ea120',
};

/** O exemplo de ERRO da mesma página: `common.batch_api_all_failed` COM as linhas ao lado. */
const AMOSTRA_CREATE_TODAS_FALHARAM = {
  error: 'common.batch_api_all_failed',
  message: 'Failed, please check result_list for more details.',
  response: {
    result_list: [
      {
        order_sn: ORDER_SN_ETQ,
        fail_error: 'logistics.package_can_not_print',
        fail_message: 'The package can not print now.',
      },
    ],
  },
  request_id: '3c8a0a3bcd9d767e929aca2fafe2a620',
};

/**
 * A amostra da página de `get_shipping_document_result`, com os ids trocados
 * por fixtures (três linhas viram duas: UMA pronta, UMA que falhou).
 *
 * ⚠️ `warning` em LISTA num SUCESSO, e a linha que falhou traz `fail_error` e
 * NENHUM `status` — exatamente o que a página imprime.
 */
const AMOSTRA_RESULTADO = {
  message: '',
  warning: [{ order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ_2 }],
  request_id: '2028925e9f1440a3b8f9c3f8f21dee8d',
  response: {
    result_list: [
      { status: 'READY', order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ },
      {
        fail_message:
          'The package can not print now, please create shipping document first.Detail: order_sn',
        order_sn: ORDER_SN_ETQ,
        fail_error: 'logistics.shipping_document_should_print_first',
        package_number: PACOTE_ETQ_2,
      },
    ],
  },
  error: '',
};

/** O envelope de sucesso em volta de um `response` de `get_shipping_parameter`. */
function parametroCom(response: Record<string, unknown>) {
  return shopeeShippingParameterSchema.parse({ error: '', request_id: 'req-etq', response });
}

/** Um endereço de coleta mínimo e VÁLIDO. */
function enderecoEtq(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { address_id: 123, address_flag: ['pickup_address'], time_slot_list: null, ...extra };
}

/** Um horário mínimo e VÁLIDO. */
function horarioEtq(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { date: 1700000000, time_text: '09:00-12:00', pickup_time_id: 'slot-1', ...extra };
}

describe('a etiqueta (passo 15)', () => {
  it('1 — a amostra da PÁGINA de get_shipping_parameter parseia: DOIS modos oferecidos, `dropoff: null`, nenhum horário', () => {
    const lido = shopeeShippingParameterSchema.parse(AMOSTRA_SHIPPING_PARAMETER);
    // Tipado: o que `getShippingParameter` responde é o payload DESEMBRULHADO.
    const parametro: ShopeeShippingParameter = lido.response;
    expect(parametro.info_needed).toEqual({
      dropoff: [],
      pickup: ['address_id', 'pickup_time_id'],
      non_integrated: null,
    });
    expect(parametro.dropoff).toBeNull();
    const enderecos = parametro.pickup?.address_list ?? [];
    expect(enderecos.map((e) => e?.address_id)).toEqual([123, 234]);
    expect(enderecos[0]?.address_flag).toEqual([
      'default_address',
      'pickup_address',
      'return_address',
    ]);
    expect(enderecos[1]?.address_flag).toEqual([]);
    expect(enderecos[1]?.address).toBe('hhh, #34');
    expect(enderecos.map((e) => e?.time_slot_list)).toEqual([null, null]);
    // O id que volta para o `ship_order` é um NÚMERO em tempo de compilação.
    const id: number | undefined = enderecos[0]?.address_id;
    expect(id).toBe(123);
  });

  it('2 — PAR / ⛔ QUASE-IGUAL: em `info_needed`, AUSENTE é `null` e VAZIO é `[]` — e os dois NÃO são iguais', () => {
    // ⚠️ `[]` = modo oferecido sem nada a preencher ("developer should still
    // include "dropoff" field"); `null` = modo NÃO oferecido. Um `.default([])`
    // ofereceria os três modos a todo pacote.
    const vazio = shopeeInfoNeededSchema.parse({ dropoff: [] });
    const ausente = shopeeInfoNeededSchema.parse({});
    expect(vazio.dropoff).toEqual([]);
    expect(ausente.dropoff).toBeNull();
    expect(vazio).not.toEqual(ausente);
    // PAR: um `null` explícito lê IGUAL à ausência.
    expect(shopeeInfoNeededSchema.parse({ dropoff: null })).toEqual(ausente);
    // As outras duas chaves seguem a mesma regra.
    for (const chave of ['pickup', 'non_integrated'] as const) {
      expect(shopeeInfoNeededSchema.parse({ [chave]: [] })[chave]).toEqual([]);
      expect(shopeeInfoNeededSchema.parse({})[chave]).toBeNull();
    }
    // Pela página inteira também: o invólucro não dobra nada.
    expect(parametroCom({ info_needed: { dropoff: [] } }).response.info_needed?.dropoff).toEqual(
      [],
    );
    expect(parametroCom({ info_needed: {} }).response.info_needed?.dropoff).toBeNull();
    // Sem `info_needed` nenhum, nenhum modo — e não uma página recusada.
    expect(parametroCom({}).response.info_needed).toBeNull();
  });

  it('3 — a chave `non-integrated` (com HÍFEN, da prosa da página) NÃO vira modo: viaja no passthrough e `non_integrated` fica `null`', () => {
    const lido = shopeeInfoNeededSchema.parse({ 'non-integrated': [] });
    expect(lido.non_integrated).toBeNull();
    expect((lido as Record<string, unknown>)['non-integrated']).toEqual([]);
    // ÂNCORA: a grafia com sublinhado é o modo.
    expect(shopeeInfoNeededSchema.parse({ non_integrated: [] }).non_integrated).toEqual([]);
  });

  it('4 — um `address_id` int64 INSEGURO torna AQUELA linha o sentinela `null`; a irmã sobrevive, e nenhum id arredondado é lido', () => {
    // ⚠️ Pelo TEXTO, como chega do fio: é o `JSON.parse` que arredonda o id, e
    // é por isso que o schema tem de recusá-lo em vez de devolvê-lo ao
    // `ship_order` com outros dígitos.
    const corpo: unknown = JSON.parse(
      '{"error":"","response":{"pickup":{"address_list":[' +
        '{"address_id":9007199254740993,"address_flag":["pickup_address"]},' +
        '{"address_id":234,"address_flag":["pickup_address"]}]}}}',
    );
    const lista = shopeeShippingParameterSchema.parse(corpo).response.pickup?.address_list;
    expect(lista).toHaveLength(2);
    expect(lista?.[0]).toBeNull();
    expect(lista?.[1]?.address_id).toBe(234);

    // ⛔ QUASE-IGUAL: o MAIOR inteiro seguro sobrevive exato, e um id entre
    // aspas é o mesmo id (a tolerância do pacote inteiro).
    const limite = parametroCom({
      pickup: { address_list: [enderecoEtq({ address_id: Number.MAX_SAFE_INTEGER })] },
    });
    expect(limite.response.pickup?.address_list?.[0]?.address_id).toBe(Number.MAX_SAFE_INTEGER);
    const aspas = parametroCom({ pickup: { address_list: [enderecoEtq({ address_id: '234' })] } });
    expect(aspas.response.pickup?.address_list?.[0]?.address_id).toBe(234);

    // Um endereço SEM id é o sentinela também — nunca uma linha de id `null`.
    const semId = parametroCom({
      pickup: { address_list: [enderecoEtq({ address_id: undefined }), enderecoEtq()] },
    });
    expect(semId.response.pickup?.address_list?.[0]).toBeNull();
    expect(semId.response.pickup?.address_list?.[1]?.address_id).toBe(123);
  });

  it('5 — PAR / ⛔ QUASE-IGUAL: `pickup_time_id` é OPACO — um número vira os seus dígitos, e `"012"` continua `"012"`', () => {
    const numerico = shopeePickupTimeSlotSchema.parse(horarioEtq({ pickup_time_id: 1608103685 }));
    expect(numerico.pickup_time_id).toBe('1608103685');
    // Tipado: o id que volta ao `ship_order` é uma STRING.
    const id: string = numerico.pickup_time_id;
    expect(typeof id).toBe('string');
    // PAR: o número 12 e a string "12" são o MESMO id.
    expect(
      shopeePickupTimeSlotSchema.parse(horarioEtq({ pickup_time_id: 12 })).pickup_time_id,
    ).toBe(shopeePickupTimeSlotSchema.parse(horarioEtq({ pickup_time_id: '12' })).pickup_time_id);
    // ⛔ QUASE-IGUAL: a leitura não é numérica — um zero à esquerda NÃO some.
    const zero = shopeePickupTimeSlotSchema.parse(horarioEtq({ pickup_time_id: '012' }));
    expect(zero.pickup_time_id).toBe('012');
    expect(zero.pickup_time_id).not.toBe('12');
  });

  it('6 — ⛔ QUASE-IGUAL: um `pickup_time_id` numérico INSEGURO, vazio ou ausente custa AQUELE horário (sentinela `null`), nunca o endereço', () => {
    // ⚠️ O `JSON.parse` já arredondou o número inseguro: os dígitos seriam um
    // horário plausível que a Shopee NÃO ofereceu. A regra é a do `address_id`.
    const corpo: unknown = JSON.parse(
      '{"error":"","response":{"pickup":{"address_list":[{"address_id":123,' +
        '"address_flag":["pickup_address"],"time_slot_list":[' +
        '{"pickup_time_id":9007199254740993},{"pickup_time_id":""},{"date":1700000000},' +
        '{"pickup_time_id":"slot-2","flags":["recommended"]}]}]}}}',
    );
    const endereco = shopeeShippingParameterSchema.parse(corpo).response.pickup?.address_list?.[0];
    expect(endereco?.address_id).toBe(123);
    expect(endereco?.time_slot_list).toHaveLength(4);
    expect(endereco?.time_slot_list?.slice(0, 3)).toEqual([null, null, null]);
    expect(endereco?.time_slot_list?.[3]).toEqual({
      date: null,
      time_text: null,
      pickup_time_id: 'slot-2',
      flags: ['recommended'],
    });
    // ÂNCORA: o MAIOR inteiro seguro é aceito, como dígitos exatos.
    expect(
      shopeePickupTimeSlotSchema.parse(horarioEtq({ pickup_time_id: Number.MAX_SAFE_INTEGER }))
        .pickup_time_id,
    ).toBe(String(Number.MAX_SAFE_INTEGER));
  });

  it('7 — `address_flag` e `flags` são STRINGS LIVRES e aceitam o `null` com que a página escreve lista vazia', () => {
    // ⚠️ Um `.default([])` sem `.nullable()` transformaria o `null` do fio numa
    // linha RECUSADA — o endereço sumiria da escolha sem aviso.
    const lido = parametroCom({
      pickup: {
        address_list: [
          enderecoEtq({ address_flag: null }),
          enderecoEtq({ address_id: 234, address_flag: ['pickup_address', 'flag_nova'] }),
        ],
      },
    });
    const [semFlag, comFlag] = lido.response.pickup?.address_list ?? [];
    expect(semFlag?.address_id).toBe(123);
    expect(semFlag?.address_flag).toBeNull();
    expect(comFlag?.address_flag).toEqual(['pickup_address', 'flag_nova']);
    const horario = shopeePickupTimeSlotSchema.parse(horarioEtq({ flags: null }));
    expect(horario.flags).toBeNull();
    expect(shopeePickupTimeSlotSchema.parse(horarioEtq({ flags: ['outra'] })).flags).toEqual([
      'outra',
    ]);
  });

  it('8 — dropoff: `branch_list` e `slug_list` com sentinela POR ELEMENTO, e um `branch_id` int64 inseguro custa a linha', () => {
    const corpo: unknown = JSON.parse(
      '{"error":"","response":{"info_needed":{"dropoff":["branch_id"]},"dropoff":{' +
        '"branch_list":[{"branch_id":9007199254740993},{"branch_id":77,"city":"Cidade"},"lixo"],' +
        '"slug_list":[{"slug":"s1","slug_name":"Parceiro"},7]}}}',
    );
    const dropoff = shopeeShippingParameterSchema.parse(corpo).response.dropoff;
    expect(dropoff?.branch_list?.map((b) => b?.branch_id ?? null)).toEqual([null, 77, null]);
    expect(dropoff?.branch_list?.[1]?.city).toBe('Cidade');
    expect(dropoff?.slug_list).toEqual([{ slug: 's1', slug_name: 'Parceiro' }, null]);
    // A linha sozinha RECUSA alto e claro; o sentinela é da LISTA.
    expect(shopeeDropoffBranchSchema.safeParse({ city: 'Cidade' }).success).toBe(false);
    expect(shopeeDropoffBranchSchema.parse({ branch_id: '77' }).branch_id).toBe(77);
  });

  it('9 — ship_order: o envelope NU da página parseia, o exemplo de erro também, e um corpo sem `error` é RECUSADO', () => {
    const ok = shopeeShipOrderSchema.parse({
      error: '',
      message: '',
      request_id: '3dad66f43b8447d282ae6da36626c6b7',
    });
    expect(ok.error).toBe('');
    // Julgar o sucesso é do transporte: o schema lê a falha do mesmo jeito.
    const erro = shopeeShipOrderSchema.parse({
      error: 'logistics.ship_order_need_sender_real_name',
      message: 'Parameter sender_real_name can not be null.',
      request_id: '6ea20540431c35f2a76cfbaa0c090683',
    });
    expect(erro.error).toBe('logistics.ship_order_need_sender_real_name');
    const semErro = shopeeShipOrderSchema.safeParse({ request_id: 'x' });
    expect(semErro.success).toBe(false);
    expect(semErro.error?.issues.map((i) => i.path.join('.'))).toContain('error');
  });

  it('10 — get_tracking_number: a amostra parseia, e `"-"`, `""` e ausente são TRÊS leituras diferentes, VERBATIM', () => {
    const lido = shopeeTrackingNumberSchema.parse(AMOSTRA_TRACKING);
    const rastreio: ShopeeTrackingNumber = lido.response;
    expect(rastreio).toEqual({
      tracking_number: RASTREIO_ETQ,
      plp_number: null,
      first_mile_tracking_number: 'CNF000000000000',
      last_mile_tracking_number: null,
      hint: null,
      pickup_code: null,
    });
    // ⚠️ Normalizar é do app, numa função só; aqui o fio chega como veio.
    const traco = shopeeTrackingNumberPayloadSchema.parse({ tracking_number: '-' });
    const vazio = shopeeTrackingNumberPayloadSchema.parse({ tracking_number: '' });
    const ausente = shopeeTrackingNumberPayloadSchema.parse({});
    expect(traco.tracking_number).toBe('-');
    expect(vazio.tracking_number).toBe('');
    expect(ausente.tracking_number).toBeNull();
    expect(traco.tracking_number).not.toBe(vazio.tracking_number);
    expect(vazio.tracking_number).not.toBe(ausente.tracking_number);
    // `hint` explica um número vazio e é carregado.
    const comDica = shopeeTrackingNumberPayloadSchema.parse({ tracking_number: '', hint: 'CVS' });
    expect(comDica.hint).toBe('CVS');
  });

  it('11 — get_shipping_document_parameter: a amostra da página, com `warning` em LISTA, parseia; ⛔ o envelope ESTRITO continua recusando o mesmo corpo', () => {
    const lido = shopeeParametroDeDocumentoPaginaSchema.parse(AMOSTRA_DOC_PARAMETRO);
    expect(lido.warning).toEqual([{ order_sn: ORDER_SN_ETQ, package_number: null }]);
    const linhas: readonly (ShopeeParametroDeDocumento | null)[] = lido.response.result_list;
    expect(linhas).toEqual([
      {
        order_sn: ORDER_SN_ETQ,
        package_number: PACOTE_ETQ,
        suggest_shipping_document_type: 'THERMAL_AIR_WAYBILL',
        selectable_shipping_document_type: ['THERMAL_AIR_WAYBILL'],
        fail_error: null,
        fail_message: null,
      },
      {
        order_sn: ORDER_SN_ETQ,
        // A linha que falhou não traz pacote — por isso ele NÃO é estrito.
        package_number: null,
        suggest_shipping_document_type: null,
        selectable_shipping_document_type: null,
        fail_error: 'logistics.order_not_exist',
        fail_message: `The order_sn ${ORDER_SN_ETQ} you provided is not exist. Please check`,
      },
    ]);
    // ⛔ QUASE-IGUAL: a tolerância NÃO mora em `types.ts` — o envelope estrito
    // recusa a lista, e só o `avisoEmLista` do transporte a aceita no estágio 1.
    const estrito = shopeeEnvelopeSchema.safeParse(AMOSTRA_DOC_PARAMETRO);
    expect(estrito.success).toBe(false);
    expect(estrito.error?.issues.map((i) => i.path.join('.'))).toContain('warning');
  });

  it('12 — create_shipping_document: o SUCESSO (`warning: null`) e o `batch_api_all_failed` passam pelo MESMO schema; `warning` em string também', () => {
    const ok = shopeeLinhaDeLotePaginaSchema.parse(AMOSTRA_CREATE_OK);
    expect(ok.warning).toBeNull();
    const linhas: readonly (ShopeeLinhaDeLote | null)[] = ok.response.result_list;
    expect(linhas).toEqual([
      { order_sn: ORDER_SN_ETQ, package_number: null, fail_error: null, fail_message: null },
    ]);
    // A releitura do `payloadNoErro`: o corpo de falha traz as linhas.
    const todas = shopeeLinhaDeLotePaginaSchema.parse(AMOSTRA_CREATE_TODAS_FALHARAM);
    expect(todas.error).toBe('common.batch_api_all_failed');
    expect(todas.response.result_list).toEqual([
      {
        order_sn: ORDER_SN_ETQ,
        package_number: null,
        fail_error: 'logistics.package_can_not_print',
        fail_message: 'The package can not print now.',
      },
    ]);
    // A outra metade da união: o `warning` em string de todas as outras páginas.
    expect(
      shopeeLinhaDeLotePaginaSchema.parse({ ...AMOSTRA_CREATE_OK, warning: 'aviso' }).warning,
    ).toBe('aviso');
    // O `.extend` do `warning` não derrubou o passthrough: chave nova é carregada.
    const novo = shopeeLinhaDeLotePaginaSchema.parse({ ...AMOSTRA_CREATE_OK, campo_novo: 1 });
    expect((novo as Record<string, unknown>).campo_novo).toBe(1);
  });

  it('13 — get_shipping_document_result: a amostra parseia; `status` é STRING LIVRE e a linha que falhou não tem nenhum', () => {
    const lido = shopeeResultadoDeDocumentoPaginaSchema.parse(AMOSTRA_RESULTADO);
    expect(lido.warning).toEqual([{ order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ_2 }]);
    const [pronta, falhou] = lido.response.result_list;
    expect(pronta).toEqual({
      order_sn: ORDER_SN_ETQ,
      package_number: PACOTE_ETQ,
      status: 'READY',
      fail_error: null,
      fail_message: null,
    });
    expect(falhou?.status).toBeNull();
    expect(falhou?.fail_error).toBe('logistics.shipping_document_should_print_first');
    // Um status que a página não lista é CARREGADO, nunca recusado.
    const desconhecido: ShopeeResultadoDeDocumento = shopeeResultadoDeDocumentoSchema.parse({
      order_sn: ORDER_SN_ETQ,
      package_number: PACOTE_ETQ,
      status: 'QUEUED',
    });
    const status: string | null = desconhecido.status;
    expect(status).toBe('QUEUED');
    // E o exemplo de ERRO da página passa pelo mesmo schema.
    const todas = shopeeResultadoDeDocumentoPaginaSchema.parse({
      error: 'common.batch_api_all_failed',
      message: 'Failed, please check result_list for more details.',
      response: {
        result_list: [
          {
            order_sn: ORDER_SN_ETQ,
            fail_error: 'logistics.order_not_exist',
            fail_message: `The order_sn ${ORDER_SN_ETQ} is not exist.`,
          },
        ],
      },
      request_id: '550d98e83b6434346337dffc11e6f4e5',
    });
    expect(todas.response.result_list[0]?.fail_error).toBe('logistics.order_not_exist');
  });

  it('14 — ⛔ QUASE-IGUAL: `fail_error` chega VERBATIM — `" "` NÃO é `""`, e nenhum dos dois é `null`', () => {
    // ⚠️ O veredito da linha é `fail_error` NÃO-VAZIO, exato: um `" "` aparado
    // aqui viraria "sucesso" antes de o leitor poder julgá-lo.
    for (const schema of [
      shopeeLinhaDeLoteSchema,
      shopeeParametroDeDocumentoSchema,
      shopeeResultadoDeDocumentoSchema,
    ]) {
      const espaco = schema.parse({ order_sn: ORDER_SN_ETQ, fail_error: ' ' });
      const vazio = schema.parse({ order_sn: ORDER_SN_ETQ, fail_error: '' });
      const ausente = schema.parse({ order_sn: ORDER_SN_ETQ });
      expect(espaco.fail_error).toBe(' ');
      expect(vazio.fail_error).toBe('');
      expect(espaco.fail_error).not.toBe(vazio.fail_error);
      expect(ausente.fail_error).toBeNull();
    }
  });

  it('15 — uma linha sem `order_sn` (ou com ele em branco) é o sentinela `null` da página; as irmãs sobrevivem, e FALTAR linha é válido', () => {
    const pagina = shopeeResultadoDeDocumentoPaginaSchema.parse({
      error: '',
      response: {
        result_list: [
          { order_sn: '', status: 'READY' },
          { status: 'READY', package_number: PACOTE_ETQ },
          { order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ_2, status: 'READY' },
          'lixo',
        ],
      },
    });
    const linhas = pagina.response.result_list;
    expect(linhas).toHaveLength(4);
    expect([linhas[0], linhas[1], linhas[3]]).toEqual([null, null, null]);
    expect(linhas[2]?.package_number).toBe(PACOTE_ETQ_2);
    // A linha sozinha RECUSA alto e claro — o sentinela é da página.
    const semPedido = shopeeLinhaDeLoteSchema.safeParse({ order_sn: '' });
    expect(semPedido.success).toBe(false);
    expect(semPedido.error?.issues.map((i) => i.path.join('.'))).toContain('order_sn');
    // Sem `result_list`: zero linhas, não uma página recusada.
    expect(
      shopeeLinhaDeLotePaginaSchema.parse({ error: '', response: {} }).response.result_list,
    ).toEqual([]);
  });

  it('16 — um aviso ilegível na LISTA `warning` custa AQUELE aviso, nunca a página', () => {
    const pagina = shopeeLinhaDeLotePaginaSchema.parse({
      ...AMOSTRA_CREATE_OK,
      warning: [{ order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ }, 42, { order_sn: 7 }],
    });
    expect(pagina.warning).toEqual([
      { order_sn: ORDER_SN_ETQ, package_number: PACOTE_ETQ },
      null,
      null,
    ]);
    // O elemento sozinho: as duas chaves são opcionais e anuláveis.
    expect(shopeeAvisoDeLoteSchema.parse({})).toEqual({ order_sn: null, package_number: null });
  });

  it('17 — as três linhas compartilham as QUATRO chaves de identidade e falha: `Parametro` e `Resultado` ESTENDEM `LinhaDeLote`', () => {
    const comuns = ['fail_error', 'fail_message', 'order_sn', 'package_number'];
    expect(Object.keys(shopeeLinhaDeLoteSchema.shape).sort()).toEqual(comuns);
    expect(Object.keys(shopeeParametroDeDocumentoSchema.shape).sort()).toEqual(
      [...comuns, 'selectable_shipping_document_type', 'suggest_shipping_document_type'].sort(),
    );
    expect(Object.keys(shopeeResultadoDeDocumentoSchema.shape).sort()).toEqual(
      [...comuns, 'status'].sort(),
    );
  });

  it('18 — os tipos de documento são STRINGS LIVRES: um tipo que a página não lista é carregado, nunca recusado', () => {
    const linha = shopeeParametroDeDocumentoSchema.parse({
      order_sn: ORDER_SN_ETQ,
      package_number: PACOTE_ETQ,
      suggest_shipping_document_type: 'TIPO_NOVO',
      selectable_shipping_document_type: ['TIPO_NOVO', 'THERMAL_UNPACKAGED_LABEL'],
    });
    expect(linha.suggest_shipping_document_type).toBe('TIPO_NOVO');
    expect(linha.selectable_shipping_document_type).toEqual([
      'TIPO_NOVO',
      'THERMAL_UNPACKAGED_LABEL',
    ]);
  });

  // Review 3a of step 15b, Q1-F1: a value this read accepted and the ship guard
  // refused came back from `shipOrder` as a `ShopeeConfigError` — OUR
  // misconfiguration class — so the automatic arrange rethrew it and the
  // delivery looped to `failed` with no aviso, on Shopee's own data.
  it('19 — ⛔ QUASE-IGUAL: `address_id`/`branch_id` 0 ou negativo e `pickup_time_id` EM BRANCO custam AQUELA linha; o menor positivo e o id acolchoado sobrevivem', () => {
    const coleta = parametroCom({
      pickup: {
        address_list: [
          enderecoEtq({ address_id: 0 }),
          enderecoEtq({ address_id: -5 }),
          enderecoEtq({ address_id: '0' }),
          enderecoEtq({ address_id: 1 }),
        ],
      },
    });
    expect(coleta.response.pickup?.address_list?.map((e) => e?.address_id ?? null)).toEqual([
      null,
      null,
      null,
      1,
    ]);

    const postagem = parametroCom({
      info_needed: { dropoff: ['branch_id'] },
      dropoff: { branch_list: [{ branch_id: 0 }, { branch_id: -31 }, { branch_id: 1 }] },
    });
    expect(postagem.response.dropoff?.branch_list?.map((b) => b?.branch_id ?? null)).toEqual([
      null,
      null,
      1,
    ]);
    // A linha sozinha RECUSA alto e claro; o sentinela é da LISTA.
    expect(shopeeDropoffBranchSchema.safeParse({ branch_id: 0 }).success).toBe(false);

    const endereco = parametroCom({
      pickup: {
        address_list: [
          enderecoEtq({
            time_slot_list: [
              horarioEtq({ pickup_time_id: '  ' }),
              horarioEtq({ pickup_time_id: '\t' }),
              horarioEtq({ pickup_time_id: ' slot-1 ' }),
              horarioEtq({ pickup_time_id: 0 }),
            ],
          }),
        ],
      },
    }).response.pickup?.address_list?.[0];
    // O horário em branco custa o HORÁRIO, nunca o endereço.
    expect(endereco?.address_id).toBe(123);
    expect(endereco?.time_slot_list?.map((h) => h?.pickup_time_id ?? null)).toEqual([
      null,
      null,
      // ⛔ QUASE-IGUAL: acolchoado NÃO é em branco — e é carregado byte a byte, nunca aparado.
      ' slot-1 ',
      // ⛔ QUASE-IGUAL: o id do horário é OPACO — um zero é um id; só os ids NUMÉRICOS recusam 0.
      '0',
    ]);
  });

  it('20 — a leitura e o guarda do `ship_order` recusam os MESMOS valores: o que a leitura aceita o guarda aceita, VERBATIM', () => {
    /** O guarda aceita este corpo? `ShopeeConfigError` ⇒ não; qualquer outra coisa sobe. */
    function guardaAceita(p: ShipOrderParams): boolean {
      try {
        assertShipOrderParams(p);
        return true;
      } catch (err) {
        if (err instanceof ShopeeConfigError) return false;
        throw err;
      }
    }
    const veredictos = new Set<boolean>();

    const idsNumericos = [1, 2001, Number.MAX_SAFE_INTEGER, 0, -0, -1, -5, 1.5, 2 ** 53];
    for (const id of idsNumericos) {
      const endereco =
        parametroCom({ pickup: { address_list: [enderecoEtq({ address_id: id })] } }).response
          .pickup?.address_list?.[0] ?? null;
      const aceito = guardaAceita({
        orderSn: ORDER_SN_ETQ,
        modo: 'pickup',
        pickup: { addressId: id },
      });
      expect({ id, lido: endereco !== null }).toEqual({ id, lido: aceito });
      if (endereco !== null) expect(endereco.address_id).toBe(id);
      veredictos.add(aceito);

      const agencia =
        parametroCom({ dropoff: { branch_list: [{ branch_id: id }] } }).response.dropoff
          ?.branch_list?.[0] ?? null;
      expect({ id, lido: agencia !== null }).toEqual({
        id,
        lido: guardaAceita({ orderSn: ORDER_SN_ETQ, modo: 'dropoff', dropoff: { branchId: id } }),
      });
      if (agencia !== null) expect(agencia.branch_id).toBe(id);
    }

    const idsDeHorario = ['slot-1', ' slot-1 ', '012', '0', '', ' ', '  ', '\t', '\n \t'];
    for (const id of idsDeHorario) {
      const horario =
        parametroCom({
          pickup: {
            address_list: [enderecoEtq({ time_slot_list: [horarioEtq({ pickup_time_id: id })] })],
          },
        }).response.pickup?.address_list?.[0]?.time_slot_list?.[0] ?? null;
      const aceito = guardaAceita({
        orderSn: ORDER_SN_ETQ,
        modo: 'pickup',
        pickup: { addressId: 123, pickupTimeId: id },
      });
      expect({ id, lido: horario !== null }).toEqual({ id, lido: aceito });
      if (horario !== null) expect(horario.pickup_time_id).toBe(id);
      veredictos.add(aceito);
    }

    // A tabela tem os DOIS lados — senão o teste não prova nada.
    expect([...veredictos].sort()).toEqual([false, true]);
  });
});

// Review 1 of step 15, R4-4: this API prints `null` for an empty list, so a
// success page whose `result_list` is `null` is "no rows" — never a 502.
describe('as três páginas de documento — `result_list: null` é uma lista vazia', () => {
  it.each([
    ['get_shipping_document_parameter', shopeeParametroDeDocumentoPaginaSchema],
    ['create_shipping_document', shopeeLinhaDeLotePaginaSchema],
    ['get_shipping_document_result', shopeeResultadoDeDocumentoPaginaSchema],
  ] as const)('PAR — %s: `null`, ausente e `[]` leem igual: `[]`', (_op, schema) => {
    for (const response of [{ result_list: null }, {}, { result_list: [] }]) {
      const lido = schema.safeParse({ error: '', warning: null, response });
      expect(lido.success).toBe(true);
      expect(lido.data?.response.result_list).toEqual([]);
    }
  });

  it.each([
    ['get_shipping_document_parameter', shopeeParametroDeDocumentoPaginaSchema],
    ['create_shipping_document', shopeeLinhaDeLotePaginaSchema],
    ['get_shipping_document_result', shopeeResultadoDeDocumentoPaginaSchema],
  ] as const)(
    'QUASE-MISS — %s: um `result_list` que não é lista (texto, objeto) continua recusado',
    (_op, schema) => {
      for (const result_list of ['nada', { order_sn: ORDER_SN_ETQ }, 0]) {
        const lido = schema.safeParse({ error: '', warning: null, response: { result_list } });
        expect(lido.success).toBe(false);
      }
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                  A busca de pacotes (passo 15b)                            */
/* -------------------------------------------------------------------------- */

/** Uma linha mínima e VÁLIDA de `search_package_list` — ids de FIXTURE. */
function linhaBusca(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    order_sn: ORDER_SN_ETQ,
    package_number: PACOTE_ETQ,
    logistics_channel_id: 90011,
    is_shipment_arranged: false,
    ...extra,
  };
}

/** A mesma linha SEM a chave dada — ausente, não `undefined` nem `null`. */
function linhaBuscaSem(chave: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(linhaBusca()).filter(([k]) => k !== chave));
}

/** Uma página drenada com UMA linha, salvo o que `response` sobrescrever. */
function corpoBusca(response: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    error: '',
    message: '',
    response: {
      packages_list: [linhaBusca()],
      pagination: { total_count: 1, more: false, next_cursor: '' },
      ...response,
    },
  };
}

/** A página lida, sem a `pagination` (ausente, não `null`). */
function corpoBuscaSemPaginacao(): Record<string, unknown> {
  return { error: '', message: '', response: { packages_list: [linhaBusca()] } };
}

/**
 * UMA linha lida PELA PÁGINA — é na página que mora a sentinela `null`, então
 * ler a linha pelo schema da linha sozinho não diria o que o chamador recebe.
 */
function lerLinhaBusca(linha: unknown): ShopeeSearchPackageRow | null {
  const lista = shopeeSearchPackageListSchema.parse(corpoBusca({ packages_list: [linha] })).response
    .packages_list;
  expect(lista).toHaveLength(1);
  return lista[0] ?? null;
}

describe('a busca de pacotes (search_package_list, passo 15b)', () => {
  it('1 — a linha declara EXATAMENTE quatro chaves, e a página só `packages_list` + `pagination`: NENHUM `sort`', () => {
    // ⚠️ `product_location_id` e `sorting_group` ficam FORA de propósito: nada os
    // lê, e o mesmo nome é array no item do `get_order_detail`. O `sort` da
    // resposta fica fora porque a doc diz `is_asc` e o fio SG ecoa `ascending`
    // — e ninguém lê o eco.
    expect(Object.keys(shopeeSearchPackageRowSchema.shape).sort()).toEqual([
      'is_shipment_arranged',
      'logistics_channel_id',
      'order_sn',
      'package_number',
    ]);
    expect(Object.keys(shopeeSearchPackageListPayloadSchema.shape).sort()).toEqual([
      'packages_list',
      'pagination',
    ]);
    // …e o que não é declarado ATRAVESSA pelo `.passthrough()`, verbatim.
    expect(
      lerLinhaBusca(linhaBusca({ product_location_id: 'SGZ', sorting_group: '' })),
    ).toMatchObject({ product_location_id: 'SGZ', sorting_group: '' });
  });

  it('2 — PAR / ⛔ QUASE-IGUAL: `logistics_channel_id` lê o número CITADO (`"90011"` ≡ 90011) e nada além disso', () => {
    // O par que TEM de sair igual: a tolerância do #1087.
    const citado = lerLinhaBusca(linhaBusca({ logistics_channel_id: '90011' }));
    const numero = lerLinhaBusca(linhaBusca({ logistics_channel_id: 90011 }));
    expect(citado?.logistics_channel_id).toBe(90011);
    expect(citado?.logistics_channel_id).toBe(numero?.logistics_channel_id);

    // ⛔ QUASE-IGUAL: um canal VIZINHO continua outro canal — a dobra lê a aspa,
    // nunca o valor.
    expect(lerLinhaBusca(linhaBusca({ logistics_channel_id: '9001' }))?.logistics_channel_id).toBe(
      9001,
    );

    // O que não é um inteiro vira `null` — um canal DESCONHECIDO — e custa o
    // CAMPO, nunca a linha: o chamador reconfere o canal na linha do detalhe.
    for (const ilegivel of ['90011a', '9.0011e4', '90 011', 90011.5, true, null, {}]) {
      const linha = lerLinhaBusca(linhaBusca({ logistics_channel_id: ilegivel }));
      expect(linha, JSON.stringify(ilegivel)).not.toBeNull();
      expect(linha?.logistics_channel_id, JSON.stringify(ilegivel)).toBeNull();
      expect(linha?.package_number).toBe(PACOTE_ETQ);
    }
    const ausente = lerLinhaBusca(linhaBuscaSem('logistics_channel_id'));
    expect(ausente).not.toBeNull();
    expect(ausente?.logistics_channel_id).toBeNull();
  });

  it('3 — `is_shipment_arranged` é booleano ESTRITO: só `true` lê arranjado; texto, número e ausência leem `null`', () => {
    // ⚠️ O mutante 76 (metade do schema): um `"false"` COERCIDO é uma string
    // não vazia — `true` — e a varredura pularia um pacote que ninguém
    // arranjou. `null` é o que o chamador lê como NÃO arranjado.
    expect(lerLinhaBusca(linhaBusca({ is_shipment_arranged: true }))?.is_shipment_arranged).toBe(
      true,
    );
    expect(lerLinhaBusca(linhaBusca({ is_shipment_arranged: false }))?.is_shipment_arranged).toBe(
      false,
    );
    for (const ilegivel of ['false', 'true', 1, 0, null]) {
      const linha = lerLinhaBusca(linhaBusca({ is_shipment_arranged: ilegivel }));
      expect(linha, JSON.stringify(ilegivel)).not.toBeNull();
      expect(linha?.is_shipment_arranged, JSON.stringify(ilegivel)).toBeNull();
    }
    expect(lerLinhaBusca(linhaBuscaSem('is_shipment_arranged'))?.is_shipment_arranged).toBeNull();
  });

  it('4 — uma identidade ilegível derruba a LINHA inteira (sentinela `null`), a página sobrevive e a perda é CONTÁVEL', () => {
    // ⚠️ O mutante 96: um catch POR CAMPO em `order_sn` fabricaria uma linha com
    // identidade NULA — e a varredura derivaria um id de pedido de `null`. A
    // sentinela é por ELEMENTO, e é `null`, que nenhuma linha real pode ser.
    const pagina = shopeeSearchPackageListSchema.parse(
      corpoBusca({
        packages_list: [
          linhaBusca({ order_sn: '' }),
          linhaBusca({ package_number: '' }),
          linhaBuscaSem('order_sn'),
          linhaBuscaSem('package_number'),
          linhaBusca({ order_sn: 260910 }),
          'lixo',
          linhaBusca({ package_number: PACOTE_ETQ_2 }),
        ],
      }),
    ).response;
    expect(pagina.packages_list).toHaveLength(7);
    expect(pagina.packages_list.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    // A contagem que o chamador faz — o único diagnóstico que um `.catch` custa.
    expect(pagina.packages_list.filter((linha) => linha === null)).toHaveLength(6);
    expect(pagina.packages_list[6]?.package_number).toBe(PACOTE_ETQ_2);
    expect(pagina.packages_list[6]?.order_sn).toBe(ORDER_SN_ETQ);

    // ⛔ QUASE-IGUAL: os DOIS campos que NÃO são identidade, ilegíveis juntos,
    // custam só os campos — a linha fica, com as identidades intactas.
    const soCampos = lerLinhaBusca(
      linhaBusca({ logistics_channel_id: 'x', is_shipment_arranged: 'x' }),
    );
    expect(soCampos).toEqual({
      order_sn: ORDER_SN_ETQ,
      package_number: PACOTE_ETQ,
      logistics_channel_id: null,
      is_shipment_arranged: null,
    });
  });

  it('5 — `pagination` AUSENTE ou `null` lê `null` e a página parseia: tolerar custa nada', () => {
    // ⚠️ O mutante 97: uma `pagination` estrita recusaria a página inteira —
    // e a página VAZIA é o caso comum de uma varredura a cada 5 minutos. Todo
    // corpo observado no SG a traz; a tolerância fica mesmo assim.
    const ausente = shopeeSearchPackageListSchema.parse(corpoBuscaSemPaginacao()).response;
    expect(ausente.pagination).toBeNull();
    expect(ausente.packages_list).toHaveLength(1);

    const nula = shopeeSearchPackageListSchema.parse(corpoBusca({ pagination: null })).response;
    expect(nula.pagination).toBeNull();

    // ⛔ QUASE-IGUAL: PRESENTE ela é lida, e não vira `null` por engano.
    const presente = shopeeSearchPackageListSchema.parse(corpoBusca()).response;
    expect(presente.pagination).toEqual({ total_count: 1, more: false, next_cursor: '' });
  });

  it('6 — `more` é ESTRITO: `"false"`, `"true"`, 0, 1, `null` e AUSENTE recusam a página inteira', () => {
    // ⚠️ O mutante 90. `more` é o ÚNICO terminador do laço: um `"false"`
    // coercido para `true` gira a varredura até o teto de páginas; para `false`,
    // trunca em silêncio. Recusar a página é a falha alta — e o precedente é o
    // `get_order_list` deste mesmo módulo.
    for (const more of ['false', 'true', 0, 1, null]) {
      const lido = shopeeSearchPackageListSchema.safeParse(
        corpoBusca({ pagination: { total_count: 1, more, next_cursor: '' } }),
      );
      expect(lido.success, JSON.stringify(more)).toBe(false);
      expect(lido.error?.issues.map((i) => i.path.join('.'))).toContain('response.pagination.more');
    }
    const semMore = shopeeSearchPackageListSchema.safeParse(
      corpoBusca({ pagination: { total_count: 1, next_cursor: '' } }),
    );
    expect(semMore.success).toBe(false);

    // PAR: os dois booleanos de verdade passam, e passam DISTINTOS.
    const fim = shopeeSearchPackageListSchema.parse(corpoBusca()).response.pagination;
    const continua = shopeeSearchPackageListSchema.parse(
      corpoBusca({ pagination: { total_count: 320, more: true, next_cursor: '1789405354,1' } }),
    ).response.pagination;
    expect(fim?.more).toBe(false);
    expect(continua?.more).toBe(true);
  });

  it('7 — `next_cursor` volta VERBATIM; `""` continua `""` e AUSENTE é `null` — os dois não se confundem', () => {
    // O cursor é OPACO (a doc mostra um composto `"<segundos>,<id>"`): nada o
    // interpreta. E o `""` do fio quando `more` é false é um VALOR, que só
    // `more` — nunca o cursor — transforma em "acabou".
    const composto = shopeeSearchPackageListSchema.parse(
      corpoBusca({ pagination: { total_count: 2, more: true, next_cursor: '1789405354,1' } }),
    ).response.pagination;
    expect(composto?.next_cursor).toBe('1789405354,1');

    const vazio = shopeeSearchPackageListSchema.parse(corpoBusca()).response.pagination;
    expect(vazio?.next_cursor).toBe('');

    const ausente = shopeeSearchPackageListSchema.parse(
      corpoBusca({ pagination: { total_count: 0, more: false } }),
    ).response.pagination;
    expect(ausente?.next_cursor).toBeNull();
    expect(ausente?.next_cursor).not.toBe(vazio?.next_cursor);
  });

  it('8 — `packages_list` vazio e ausente leem `[]`; um `total_count` ilegível vira `null` sem custar a página', () => {
    const vazia = shopeeSearchPackageListSchema.parse(corpoBusca({ packages_list: [] })).response;
    expect(vazia.packages_list).toEqual([]);
    const semLista = shopeeSearchPackageListSchema.parse({
      error: '',
      message: '',
      response: { pagination: { total_count: 0, more: false, next_cursor: '' } },
    }).response;
    expect(semLista.packages_list).toEqual([]);

    // `total_count` é diagnóstico: CITADO lê, ilegível ou acima do int seguro
    // vira `null` — e a página inteira continua lida.
    for (const [total, esperado] of [
      ['320', 320],
      ['muitos', null],
      [2 ** 63, null],
      [null, null],
    ] as const) {
      const pagina = shopeeSearchPackageListSchema.parse(
        corpoBusca({ pagination: { total_count: total, more: false, next_cursor: '' } }),
      ).response;
      expect(pagina.pagination?.total_count, String(total)).toBe(esperado);
      expect(pagina.packages_list).toHaveLength(1);
    }
  });

  it('9 — o `sort` da resposta NÃO é lido: o eco da doc (`is_asc`), o do fio SG (`ascending`) e até um lixo parseiam iguais', () => {
    for (const sort of [
      { sort_type: 1, is_asc: false },
      { sort_type: 1, ascending: true },
      'lixo',
    ]) {
      const lido = shopeeSearchPackageListSchema.safeParse(corpoBusca({ sort }));
      expect(lido.success, JSON.stringify(sort)).toBe(true);
      expect(lido.data?.response.packages_list).toHaveLength(1);
    }
  });

  it('10 — `mesage` (a grafia da TABELA) no lugar de `message` ainda parseia: só `error` decide', () => {
    const lido = shopeeSearchPackageListSchema.parse({
      error: '',
      mesage: '',
      response: { packages_list: [], pagination: { total_count: 0, more: false, next_cursor: '' } },
    });
    expect(lido.message).toBeNull();
    expect(lido.response.packages_list).toEqual([]);
  });

  it('11 — TIPADO: a lista é `(linha | null)[]` e a `pagination` é anulável — o chamador é obrigado a tratar os dois', () => {
    const pagina: ShopeeSearchPackageList =
      shopeeSearchPackageListSchema.parse(corpoBusca()).response;
    const linhas: readonly (ShopeeSearchPackageRow | null)[] = pagina.packages_list;
    expect(linhas).toHaveLength(1);
    // @ts-expect-error — `pagination` é anulável: ler `more` exige estreitar antes.
    expect(pagina.pagination.more).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                        As devoluções (passo 17, #1525)                     */
/* -------------------------------------------------------------------------- */

/** Ids de fixture — o `return_sn` ALFANUMÉRICO é o formato das amostras da doc. */
const DEV_RETURN_SN = '260910ABCDE0001';
const DEV_RETURN_SN_DIGITOS = '2609100000000001';
const DEV_ORDER_SN = '260910KJBHUJDM';
/** O código da etiqueta de devolução — do PACOTE, não do comprador: o app o lê. */
const DEV_RASTREIO_REVERSO = 'RASTREIO-REVERSO-DE-TESTE';
/** 2026-09-10T00:00:00Z, em SEGUNDOS. */
const DEV_T0 = 1_788_998_400;
const DEV_DIA = 86_400;

/**
 * Os valores de COMPRADOR dos corpos de exemplo — SINTÉTICOS, cada um único,
 * para que a varredura por VALOR (T-PII-2) prove que nenhum sobrevive nem sob
 * outra chave. Os corpos têm a FORMA das amostras da doc (`api
 * v2.returns.get_return_detail` / `get_return_list`), nunca os seus valores.
 */
const COMPRADOR = {
  foto: 'https://exemplo.invalid/foto-do-comprador.jpg',
  miniaturaDoVideo: 'https://exemplo.invalid/miniatura-do-comprador.jpg',
  video: 'https://exemplo.invalid/video-do-comprador.mp4',
  textoLivre: 'texto livre do comprador',
  textoDaDisputa: 'texto da disputa de teste',
  usuario: 'usuario-comprador-de-teste',
  email: '********te@exemplo.invalid',
  retrato: 'https://exemplo.invalid/retrato-do-comprador.jpg',
  nomeDoItem: 'nome do item de teste',
  fotoDoItem: 'https://exemplo.invalid/foto-do-item.jpg',
  endereco: 'Rua Ficticia de Teste, 0',
  nome: 'Nome Ficticio De Teste',
  telefone: '5500000000000',
  bairro: 'Bairro Ficticio',
  cidade: 'Cidade Ficticia',
  cep: '00000-000',
  contatoVirtual: '0900000000',
  consultaDePacote: '99990000',
  criadorDaOferta: 'criador-da-oferta-de-teste',
} as const;

/** As chaves de comprador (e as não lidas) que NÃO podem existir na saída de um parse de devolução. */
const CHAVES_PROIBIDAS = [
  'user',
  'username',
  'email',
  'portrait',
  'return_pickup_address',
  'address',
  'phone',
  'zipcode',
  'image',
  'images',
  'buyer_videos',
  'video_url',
  'thumbnail_url',
  'text_reason',
  'dispute_text_reason',
  'virtual_contact_number',
  'package_query_number',
  'latest_offer_creator',
  'name',
  'item',
  'activity',
  'dispute_reason',
  'needs_logistics',
  'follow_up_action_list',
  'return_address',
  'reverse_logistic_channel_name',
  'reverse_logistic_status',
] as const;

/** Toda chave de todo objeto, em qualquer profundidade. */
function todasAsChaves(v: unknown, acc: Set<string> = new Set()): Set<string> {
  if (Array.isArray(v)) {
    for (const x of v) todasAsChaves(x, acc);
  } else if (typeof v === 'object' && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      acc.add(k);
      todasAsChaves(x, acc);
    }
  }
  return acc;
}

/** O que a carga do detalhe e a linha da lista COMPARTILHAM — a lista de permitidos. */
const CAMPOS_COMUNS_DA_DEVOLUCAO = [
  'return_sn',
  'order_sn',
  'status',
  'update_time',
  'create_time',
  'reason',
  'reassessed_request_reason',
  'return_solution',
  'refund_amount',
  'amount_before_discount',
  'currency',
  'due_date',
  'return_ship_due_date',
  'return_seller_due_date',
  'return_refund_type',
  'return_refund_request_type',
  'validation_type',
  'is_seller_arrange',
  'tracking_number',
];

/** Um corpo de `get_return_detail` com a FORMA da amostra da doc — `extra` entra em `response`. */
function corpoDetalheDevolucao(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    request_id: 'req-devolucao-1',
    error: '-',
    message: '-',
    response: {
      image: [COMPRADOR.foto],
      buyer_videos: [{ thumbnail_url: COMPRADOR.miniaturaDoVideo, video_url: COMPRADOR.video }],
      reason: 'NOT_RECEIPT',
      text_reason: COMPRADOR.textoLivre,
      reassessed_request_reason: 'NONE',
      return_sn: DEV_RETURN_SN,
      refund_amount: 13.97,
      currency: 'BRL',
      create_time: DEV_T0,
      update_time: DEV_T0 + 3_600,
      status: 'REQUESTED',
      due_date: DEV_T0 + 2 * DEV_DIA,
      tracking_number: DEV_RASTREIO_REVERSO,
      // ⚠️ O exemplo da doc imprime um NÚMERO nu num campo que a tabela tipa
      // `string[]` — não declarado aqui, então não custa nada.
      dispute_reason: 2,
      dispute_text_reason: COMPRADOR.textoDaDisputa,
      needs_logistics: false,
      amount_before_discount: 13.99,
      user: { username: COMPRADOR.usuario, email: COMPRADOR.email, portrait: COMPRADOR.retrato },
      item: [
        {
          model_id: 2000458802,
          name: COMPRADOR.nomeDoItem,
          images: [COMPRADOR.fotoDoItem],
          amount: 1,
          item_price: 10,
          is_add_on_deal: false,
          is_main_item: false,
          add_on_deal_id: 0,
          item_id: 2500139861,
          item_sku: 'SKU-DE-TESTE',
          variation_sku: 'VARIACAO-DE-TESTE',
          refund_amount: 12.34,
        },
      ],
      order_sn: DEV_ORDER_SN,
      return_ship_due_date: DEV_T0 + 7 * DEV_DIA,
      return_seller_due_date: DEV_T0 + 3 * DEV_DIA,
      activity: [
        {
          activity_id: 123456789,
          activity_type: 'BUNDLE',
          original_price: '12.34',
          discounted_price: '12.34',
          items: [
            {
              item_id: 2500139861,
              variation_id: 2000458802,
              quantity_purchased: 2,
              original_price: '12.34',
            },
          ],
          refund_amount: 12.34,
        },
      ],
      seller_proof: {
        seller_proof_status: 'PENDING',
        seller_evidence_deadline: DEV_T0 + 4 * DEV_DIA,
      },
      seller_compensation: {
        seller_compensation_status: 'PENDING_REQUEST',
        seller_compensation_due_date: DEV_T0 + 5 * DEV_DIA,
        compensation_amount: 100,
        compensation_amount_list: { compensation_type: 'TIPO-DE-TESTE', compensation_amount: 1 },
      },
      negotiation: {
        negotiation_status: 'PENDING_RESPOND',
        latest_solution: 'RETURN_REFUND',
        latest_offer_amount: 12.34,
        latest_offer_creator: COMPRADOR.criadorDaOferta,
        counter_limit: 0,
        offer_due_date: DEV_T0 + 6 * DEV_DIA,
      },
      logistics_status: 'LOGISTICS_REQUEST_CREATED',
      // A grafia da AMOSTRA (sem `s`) — a da tabela está ausente neste corpo.
      reverse_logistic_status: 'LOGISTICS_PICKUP_DONE',
      return_pickup_address: {
        address: COMPRADOR.endereco,
        name: COMPRADOR.nome,
        phone: COMPRADOR.telefone,
        town: COMPRADOR.bairro,
        district: COMPRADOR.bairro,
        city: COMPRADOR.cidade,
        state: 'Estado Ficticio',
        region: 'BR',
        zipcode: COMPRADOR.cep,
      },
      virtual_contact_number: COMPRADOR.contatoVirtual,
      package_query_number: COMPRADOR.consultaDePacote,
      return_address: { whs_id: 'ARMAZEM-DE-TESTE' },
      return_refund_type: 'RRBOC',
      return_solution: 0,
      is_seller_arrange: true,
      is_shipping_proof_mandatory: true,
      has_uploaded_shipping_proof: false,
      is_reverse_logistics_channel_integrated: false,
      reverse_logistic_channel_name: 'canal-reverso-de-teste',
      return_refund_request_type: 0,
      validation_type: 'seller_validation',
      is_arrived_at_warehouse: 3,
      follow_up_action_list: [
        {
          item_id: 2500139861,
          model_id: 2000458802,
          qty: 2,
          current_status: 2,
          related_order_sn_list: [],
          resell_failed_next_step: '',
        },
      ],
      ...extra,
    },
  };
}

/** O que o parse do corpo acima DEVE devolver em `response` — campo a campo, nada a mais. */
const DETALHE_DEVOLUCAO_ESPERADO: ShopeeReturnDetail = {
  return_sn: DEV_RETURN_SN,
  order_sn: DEV_ORDER_SN,
  status: 'REQUESTED',
  update_time: DEV_T0 + 3_600,
  create_time: DEV_T0,
  reason: 'NOT_RECEIPT',
  reassessed_request_reason: 'NONE',
  return_solution: 0,
  refund_amount: 13.97,
  amount_before_discount: 13.99,
  currency: 'BRL',
  due_date: DEV_T0 + 2 * DEV_DIA,
  return_ship_due_date: DEV_T0 + 7 * DEV_DIA,
  return_seller_due_date: DEV_T0 + 3 * DEV_DIA,
  return_refund_type: 'RRBOC',
  return_refund_request_type: 0,
  validation_type: 'seller_validation',
  is_seller_arrange: true,
  tracking_number: DEV_RASTREIO_REVERSO,
  logistics_status: 'LOGISTICS_REQUEST_CREATED',
  reverse_logistics_status: 'LOGISTICS_PICKUP_DONE',
  seller_proof: { seller_proof_status: 'PENDING', seller_evidence_deadline: DEV_T0 + 4 * DEV_DIA },
  seller_compensation: {
    seller_compensation_status: 'PENDING_REQUEST',
    seller_compensation_due_date: DEV_T0 + 5 * DEV_DIA,
    compensation_amount: 100,
    // The return audit's field: the page's sample prints ONE object where its
    // table says a list, and both parse (only the two declared keys survive).
    compensation_amount_list: { compensation_type: 'TIPO-DE-TESTE', compensation_amount: 1 },
  },
  negotiation: {
    negotiation_status: 'PENDING_RESPOND',
    latest_solution: 'RETURN_REFUND',
    latest_offer_amount: 12.34,
    counter_limit: 0,
    offer_due_date: DEV_T0 + 6 * DEV_DIA,
  },
  // The audit's BR-only fields: ABSENT from the doc body, so `null` — never a
  // guessed default.
  shipping_fee_responsibility: null,
  shipping_fee_responsibility_reason: null,
  is_refund_amount_adjusted: null,
  is_partial_quantity_return: null,
};

/** Uma linha de `get_return_list` com a FORMA da amostra da doc. */
function linhaDaListaDeDevolucoes(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    image: [COMPRADOR.foto],
    reason: 'PHYSICAL_DMG',
    text_reason: COMPRADOR.textoLivre,
    return_sn: DEV_RETURN_SN,
    refund_amount: 1409,
    currency: 'BRL',
    create_time: DEV_T0,
    update_time: DEV_T0 + 600,
    status: 'CANCELLED',
    due_date: DEV_T0 + DEV_DIA,
    tracking_number: DEV_RASTREIO_REVERSO,
    dispute_reason: ['UNKNOWN'],
    dispute_text_reason: [COMPRADOR.textoDaDisputa],
    needs_logistics: true,
    amount_before_discount: 1409,
    user: { username: COMPRADOR.usuario, email: COMPRADOR.email, portrait: COMPRADOR.retrato },
    item: [
      {
        model_id: 0,
        name: COMPRADOR.nomeDoItem,
        images: [COMPRADOR.fotoDoItem],
        amount: 1,
        item_price: 1409.9,
        item_id: 2500139861,
        item_sku: 'SKU-DE-TESTE',
        variation_sku: 'VARIACAO-DE-TESTE',
      },
    ],
    order_sn: DEV_ORDER_SN,
    return_ship_due_date: DEV_T0 + 2 * DEV_DIA,
    return_seller_due_date: DEV_T0 + 2 * DEV_DIA,
    negotiation_status: 'PENDING_RESPOND',
    seller_proof_status: 'PENDING',
    seller_compensation_status: 'PENDING_REQUEST',
    return_refund_type: 'RRAOC',
    return_solution: 0,
    is_seller_arrange: false,
    is_shipping_proof_mandatory: false,
    return_refund_request_type: 0,
    validation_type: 'seller_validation',
    is_arrived_at_warehouse: 3,
    follow_up_action_list: [
      { item_id: 2500139861, model_id: 2000458802, qty: 2, current_status: 2 },
    ],
    ...extra,
  };
}

const LINHA_DEVOLUCAO_ESPERADA: ShopeeReturnListRow = {
  return_sn: DEV_RETURN_SN,
  order_sn: DEV_ORDER_SN,
  status: 'CANCELLED',
  update_time: DEV_T0 + 600,
  create_time: DEV_T0,
  reason: 'PHYSICAL_DMG',
  reassessed_request_reason: null,
  return_solution: 0,
  refund_amount: 1409,
  amount_before_discount: 1409,
  currency: 'BRL',
  due_date: DEV_T0 + DEV_DIA,
  return_ship_due_date: DEV_T0 + 2 * DEV_DIA,
  return_seller_due_date: DEV_T0 + 2 * DEV_DIA,
  return_refund_type: 'RRAOC',
  return_refund_request_type: 0,
  validation_type: 'seller_validation',
  is_seller_arrange: false,
  negotiation_status: 'PENDING_RESPOND',
  tracking_number: DEV_RASTREIO_REVERSO,
  seller_proof_status: 'PENDING',
  seller_compensation_status: 'PENDING_REQUEST',
};

function corpoListaDeDevolucoes(
  linhas: readonly unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    request_id: 'req-lista-1',
    error: '-',
    message: '-',
    response: { more: true, return: linhas, ...extra },
  };
}

/** A carga do detalhe, ou falha o teste com os caminhos do Zod. */
function cargaDoDetalhe(corpo: unknown): ShopeeReturnDetail {
  return shopeeReturnDetailSchema.parse(corpo).response;
}

describe('as devoluções — o detalhe (get_return_detail, passo 17)', () => {
  it.each([
    [123456789012, '123456789012'],
    ['007', '007'],
    ['-', '-'],
    ['', ''],
    [null, null],
    [undefined, null],
    [12.5, null],
    [9007199254740993, null],
    [true, null],
    [{ codigo: 'X' }, null],
  ])('`tracking_number` %j lê %j e nunca recusa a devolução', (cru, esperado) => {
    expect(cargaDoDetalhe(corpoDetalheDevolucao({ tracking_number: cru })).tracking_number).toBe(
      esperado,
    );
  });

  it('T-PII-1 — nenhuma chave de COMPRADOR sobrevive ao parse (varredura recursiva de chaves)', () => {
    const chaves = todasAsChaves(cargaDoDetalhe(corpoDetalheDevolucao()));
    for (const proibida of CHAVES_PROIBIDAS) {
      expect(chaves.has(proibida), proibida).toBe(false);
    }
  });

  it('T-PII-2 — nenhum VALOR de comprador sobrevive, sob chave nenhuma', () => {
    const saida = JSON.stringify(shopeeReturnDetailSchema.parse(corpoDetalheDevolucao()));
    for (const [rotulo, valor] of Object.entries(COMPRADOR)) {
      expect(saida.includes(valor), rotulo).toBe(false);
    }
  });

  it('T-PII-3 — padrão-NEGAR: uma chave NÃO declarada (raiz e cada sub-objeto) é descartada, não carregada', () => {
    const intruso = { buyer_cpf_id: 'CPF-FICTICIO-DE-TESTE', user2: { email: COMPRADOR.email } };
    const corpo = corpoDetalheDevolucao({
      ...intruso,
      seller_proof: { seller_proof_status: 'PENDING', seller_evidence_deadline: 1, ...intruso },
      seller_compensation: { seller_compensation_status: 'PENDING_REQUEST', ...intruso },
      negotiation: { negotiation_status: 'PENDING_RESPOND', ...intruso },
    });
    const carga = cargaDoDetalhe(corpo);
    const chaves = todasAsChaves(carga);
    expect(chaves.has('buyer_cpf_id')).toBe(false);
    expect(chaves.has('user2')).toBe(false);
    expect(JSON.stringify(carga)).not.toContain('CPF-FICTICIO-DE-TESTE');
    // Os sub-objetos foram LIDOS (não viraram `null`) — só perderam o intruso.
    expect(carga.seller_proof?.seller_proof_status).toBe('PENDING');
    expect(carga.negotiation?.negotiation_status).toBe('PENDING_RESPOND');
  });

  it('T-PII-5 — quase-erro: TUDO o que está na lista de permitidos sobrevive, com o seu valor', () => {
    // Mata o corte largo demais (um sub-objeto inteiro descartado "por
    // segurança"): a saída é EXATAMENTE a lista de permitidos, nada a menos.
    expect(cargaDoDetalhe(corpoDetalheDevolucao())).toStrictEqual(DETALHE_DEVOLUCAO_ESPERADO);
  });

  it('a lista de permitidos é EXATA — as chaves declaradas, e só elas', () => {
    expect(Object.keys(shopeeReturnListRowSchema.shape).sort()).toEqual(
      [
        ...CAMPOS_COMUNS_DA_DEVOLUCAO,
        'negotiation_status',
        'seller_proof_status',
        'seller_compensation_status',
      ].sort(),
    );
    expect(Object.keys(shopeeReturnDetailBodySchema.out.shape).sort()).toEqual(
      [
        ...CAMPOS_COMUNS_DA_DEVOLUCAO,
        'logistics_status',
        'reverse_logistics_status',
        'seller_proof',
        'seller_compensation',
        'negotiation',
        // The return audit's BR-only fields.
        'shipping_fee_responsibility',
        'shipping_fee_responsibility_reason',
        'is_refund_amount_adjusted',
        'is_partial_quantity_return',
      ].sort(),
    );
  });

  it('auditoria de devolução: os campos BR-only são lidos quando vêm e TOLERADOS quando quebram', () => {
    const lido = cargaDoDetalhe(
      corpoDetalheDevolucao({
        shipping_fee_responsibility: 'Seller',
        shipping_fee_responsibility_reason: '4',
        is_refund_amount_adjusted: true,
        is_partial_quantity_return: false,
        seller_compensation: {
          seller_compensation_status: 'COMPENSATION_APPROVED',
          compensation_amount_list: [{ compensation_type: 'TIPO-A', compensation_amount: '2.5' }],
        },
      }),
    );
    expect(lido.shipping_fee_responsibility).toBe('Seller');
    expect(lido.shipping_fee_responsibility_reason).toBe(4);
    expect(lido.is_refund_amount_adjusted).toBe(true);
    expect(lido.is_partial_quantity_return).toBe(false);
    expect(lido.seller_compensation?.compensation_amount_list).toEqual([
      { compensation_type: 'TIPO-A', compensation_amount: 2.5 },
    ]);

    // QUASE-FALHA: valores quebrados custam o CAMPO, nunca a devolução.
    const quebrado = cargaDoDetalhe(
      corpoDetalheDevolucao({
        shipping_fee_responsibility_reason: { codigo: 1 },
        seller_compensation: {
          seller_compensation_status: 'PENDING_REQUEST',
          compensation_amount_list: 'nao-e-lista',
        },
      }),
    );
    expect(quebrado.shipping_fee_responsibility_reason).toBeNull();
    expect(quebrado.seller_compensation?.seller_compensation_status).toBe('PENDING_REQUEST');
    expect(quebrado.seller_compensation?.compensation_amount_list).toBeNull();
  });

  it('auditoria de devolução: a FORMA do fio BR — responsabilidade MAIÚSCULA e motivo como TEXTO', () => {
    // The BR wire sends `'SHOPEE'` (the page says `Shopee`) and the reason as a
    // string token (the page says int32). Both are kept verbatim — before, the
    // int-only schema silently read the token as `null`.
    const lido = cargaDoDetalhe(
      corpoDetalheDevolucao({
        status: 'ACCEPTED',
        shipping_fee_responsibility: 'SHOPEE',
        shipping_fee_responsibility_reason: 'SHIPPING_FEE_RESPONSIBILITY_REASON_1',
        is_refund_amount_adjusted: false,
        is_partial_quantity_return: false,
        seller_compensation: {
          seller_compensation_status: '',
          seller_compensation_due_date: null,
          compensation_amount: 0,
          compensation_amount_list: [],
        },
      }),
    );
    expect(lido.shipping_fee_responsibility).toBe('SHOPEE');
    expect(lido.shipping_fee_responsibility_reason).toBe('SHIPPING_FEE_RESPONSIBILITY_REASON_1');
    expect(lido.is_partial_quantity_return).toBe(false);
    expect(lido.seller_compensation?.compensation_amount_list).toEqual([]);
    // QUASE-FALHA: a JSON int stays an int — never stringified — and a
    // non-int token is never coerced into a number.
    expect(
      cargaDoDetalhe(corpoDetalheDevolucao({ shipping_fee_responsibility_reason: 3 }))
        .shipping_fee_responsibility_reason,
    ).toBe(3);
    expect(
      cargaDoDetalhe(corpoDetalheDevolucao({ shipping_fee_responsibility_reason: 'MOTIVO_7' }))
        .shipping_fee_responsibility_reason,
    ).toBe('MOTIVO_7');
  });

  it.each(['return_sn', 'order_sn', 'status', 'update_time'])(
    'os QUATRO obrigatórios: sem `%s` o detalhe FALHA inteiro, nomeando o campo',
    (campo) => {
      const corpo = corpoDetalheDevolucao();
      delete (corpo.response as Record<string, unknown>)[campo];
      const lido = shopeeReturnDetailSchema.safeParse(corpo);
      expect(lido.success).toBe(false);
      expect(lido.error?.issues.map((i) => i.path.join('.'))).toContain(`response.${campo}`);
    },
  );

  it('`update_time` é a MARCA D’ÁGUA: `null` falha, nunca vira `null`; citado é lido como número', () => {
    // ⚠️ Um detalhe sem relógio não pode ser ordenado contra outro: falha
    // ALTO (`ShopeeSchemaError`) em vez de ser gravado sem guarda.
    expect(
      shopeeReturnDetailSchema.safeParse(corpoDetalheDevolucao({ update_time: null })).success,
    ).toBe(false);
    expect(cargaDoDetalhe(corpoDetalheDevolucao({ update_time: String(DEV_T0) })).update_time).toBe(
      DEV_T0,
    );
  });

  it('`status` é texto LIVRE: os sete documentados e um OITAVO parseiam verbatim; vazio falha', () => {
    for (const status of [
      'REQUESTED',
      'ACCEPTED',
      'CANCELLED',
      'JUDGING',
      'CLOSED',
      'PROCESSING',
      'SELLER_DISPUTE',
      'UM_STATUS_NOVO',
    ]) {
      expect(cargaDoDetalhe(corpoDetalheDevolucao({ status })).status).toBe(status);
    }
    expect(shopeeReturnDetailSchema.safeParse(corpoDetalheDevolucao({ status: '' })).success).toBe(
      false,
    );
  });

  it('`return_sn`: o ALFANUMÉRICO passa; um NÚMERO JSON vira os seus dígitos; vazio falha', () => {
    expect(cargaDoDetalhe(corpoDetalheDevolucao()).return_sn).toBe(DEV_RETURN_SN);
    expect(
      cargaDoDetalhe(corpoDetalheDevolucao({ return_sn: Number(DEV_RETURN_SN_DIGITOS) })).return_sn,
    ).toBe(DEV_RETURN_SN_DIGITOS);
    expect(
      shopeeReturnDetailSchema.safeParse(corpoDetalheDevolucao({ return_sn: '' })).success,
    ).toBe(false);
  });

  it('as duas grafias da logística reversa: a da AMOSTRA é lida; a da TABELA vence quando ambas vêm', () => {
    // A base SEM nenhuma das duas grafias; `extra` diz quais vêm.
    const ler = (extra: Record<string, unknown>) => {
      const corpo = corpoDetalheDevolucao();
      const resposta = corpo.response as Record<string, unknown>;
      delete resposta.reverse_logistic_status;
      return cargaDoDetalhe({ ...corpo, response: { ...resposta, ...extra } });
    };
    // Só a da amostra (sem `s`) — copiada para a da tabela.
    expect(ler({ reverse_logistic_status: 'SEM_S' }).reverse_logistics_status).toBe('SEM_S');
    // As duas — a da tabela vence.
    expect(
      ler({ reverse_logistic_status: 'SEM_S', reverse_logistics_status: 'COM_S' })
        .reverse_logistics_status,
    ).toBe('COM_S');
    // Só a da tabela.
    expect(ler({ reverse_logistics_status: 'COM_S' }).reverse_logistics_status).toBe('COM_S');
    // ⚠️ A cópia acontece só quando a da tabela está AUSENTE: um `null` dela
    // continua `null` — é um valor, não uma ausência.
    expect(
      ler({ reverse_logistic_status: 'SEM_S', reverse_logistics_status: null })
        .reverse_logistics_status,
    ).toBeNull();
    // Nenhuma — `null`.
    expect(ler({}).reverse_logistics_status).toBeNull();
    // E a chave de origem nunca sobrevive.
    expect(
      todasAsChaves(ler({ reverse_logistic_status: 'SEM_S' })).has('reverse_logistic_status'),
    ).toBe(false);
  });

  it('um sub-objeto À DERIVA vira `null` e não custa o detalhe — os irmãos continuam lidos', () => {
    for (const [campo, deriva] of [
      ['seller_compensation', 'lixo'],
      ['seller_compensation', { compensation_amount: 'não é número' }],
      ['seller_proof', { seller_evidence_deadline: 'amanhã' }],
      ['seller_proof', 42],
      ['negotiation', []],
      ['negotiation', { counter_limit: 1, latest_offer_amount: { valor: 1 } }],
    ] as const) {
      const carga = cargaDoDetalhe(corpoDetalheDevolucao({ [campo]: deriva }));
      expect(carga[campo], `${campo}: ${JSON.stringify(deriva)}`).toBeNull();
      expect(carga.update_time).toBe(DEV_T0 + 3_600);
      expect(carga.status).toBe('REQUESTED');
    }
    // `counter_limit` ilegível custa só o CAMPO (pega por campo), não a negociação.
    const negociacao = cargaDoDetalhe(
      corpoDetalheDevolucao({ negotiation: { negotiation_status: 'X', counter_limit: 'muitos' } }),
    ).negotiation;
    expect(negociacao?.negotiation_status).toBe('X');
    expect(negociacao?.counter_limit).toBeNull();
  });

  it('um sub-objeto AUSENTE lê `null`', () => {
    const corpo = corpoDetalheDevolucao();
    const resposta = corpo.response as Record<string, unknown>;
    delete resposta.seller_proof;
    delete resposta.seller_compensation;
    delete resposta.negotiation;
    const carga = cargaDoDetalhe(corpo);
    expect(carga.seller_proof).toBeNull();
    expect(carga.seller_compensation).toBeNull();
    expect(carga.negotiation).toBeNull();
  });

  it('`return_solution` é CRU: o int e a string passam VERBATIM — o int CITADO continua STRING; o resto vira `null`', () => {
    const ler = (return_solution: unknown) =>
      cargaDoDetalhe(corpoDetalheDevolucao({ return_solution })).return_solution;
    expect(ler(0)).toBe(0);
    expect(ler(1)).toBe(1);
    // ⚠️ #1525 R3-1: NÃO `wireInt()`, que apara e converte. O citado chega como
    // a Shopee o mandou, e quem decide o que ele quer dizer é a dobra
    // (`normalizarSolucaoDeDevolucao`) — o describe "do fio até a dobra".
    expect(ler('1')).toBe('1');
    expect(ler(' 0')).toBe(' 0');
    expect(ler('01')).toBe('01');
    expect(ler('REFUND')).toBe('REFUND');
    // Nem int nem string: `null`, nunca uma devolução recusada.
    expect(ler(1.5)).toBeNull();
    expect(ler({})).toBeNull();
    expect(ler(null)).toBeNull();
    const corpo = corpoDetalheDevolucao();
    delete (corpo.response as Record<string, unknown>).return_solution;
    expect(cargaDoDetalhe(corpo).return_solution).toBeNull();
  });

  it('as DUAS grafias de solução do mesmo detalhe (int no topo, string na negociação) leem igual pelo leitor único', () => {
    const carga = cargaDoDetalhe(corpoDetalheDevolucao());
    expect(normalizarSolucaoDeDevolucao(carga.return_solution)).toBe(
      SHOPEE_RETURN_SOLUTION.devolucaoEReembolso,
    );
    expect(normalizarSolucaoDeDevolucao(carga.negotiation?.latest_solution)).toBe(
      SHOPEE_RETURN_SOLUTION.devolucaoEReembolso,
    );
  });

  it('um ZERO preenchido pela Shopee é mantido VERBATIM (o app lê `> 0` como presente); dinheiro citado é lido', () => {
    const carga = cargaDoDetalhe(
      corpoDetalheDevolucao({ due_date: 0, return_ship_due_date: 0, refund_amount: '13.97' }),
    );
    expect(carga.due_date).toBe(0);
    expect(carga.return_ship_due_date).toBe(0);
    expect(carga.refund_amount).toBe(13.97);
  });

  it('o que NÃO é declarado não custa o detalhe em nenhuma das suas formas (`dispute_reason` número, string, lista, lixo)', () => {
    for (const dispute_reason of [2, 'UNKNOWN', ['UNKNOWN', 3], { x: 1 }]) {
      const lido = shopeeReturnDetailSchema.safeParse(corpoDetalheDevolucao({ dispute_reason }));
      expect(lido.success, JSON.stringify(dispute_reason)).toBe(true);
      expect(todasAsChaves(lido.data).has('dispute_reason')).toBe(false);
    }
  });

  it('o invólucro: o `error` `"-"` da amostra parseia como o TEXTO `"-"` — quem o lê como sucesso é o transporte', () => {
    const lido = shopeeReturnDetailSchema.parse(corpoDetalheDevolucao());
    expect(lido.error).toBe('-');
    expect(lido.request_id).toBe('req-devolucao-1');
    expect(lido.warning).toBeNull();
  });

  it('TIPADO: a carga não tem `user` — e `update_time` é `number`, nunca anulável', () => {
    const carga: ShopeeReturnDetail = cargaDoDetalhe(corpoDetalheDevolucao());
    const relogio: number = carga.update_time;
    expect(relogio).toBe(DEV_T0 + 3_600);
    // @ts-expect-error — `user` NÃO está na lista de permitidos.
    expect(carga.user).toBeUndefined();
  });
});

describe('as devoluções — a lista (get_return_list, passo 17)', () => {
  it.each([
    [123456789012, '123456789012'],
    ['007', '007'],
    ['-', '-'],
    ['', ''],
    [null, null],
    [undefined, null],
    [12.5, null],
    [9007199254740993, null],
    [true, null],
    [{ codigo: 'X' }, null],
  ])('`tracking_number` %j lê %j e nunca recusa a devolução', (cru, esperado) => {
    expect(
      shopeeReturnListRowSchema.parse(linhaDaListaDeDevolucoes({ tracking_number: cru }))
        .tracking_number,
    ).toBe(esperado);
  });

  it('T-PII-4 — a linha da lista: nenhuma chave nem valor de comprador sobrevive; o permitido sobrevive EXATO', () => {
    const pagina = shopeeReturnListSchema.parse(
      corpoListaDeDevolucoes([linhaDaListaDeDevolucoes({ buyer_cpf_id: 'CPF-FICTICIO-DE-TESTE' })]),
    ).response;
    const chaves = todasAsChaves(pagina);
    for (const proibida of [...CHAVES_PROIBIDAS, 'buyer_cpf_id']) {
      expect(chaves.has(proibida), proibida).toBe(false);
    }
    const texto = JSON.stringify(pagina);
    for (const [rotulo, valor] of Object.entries(COMPRADOR)) {
      expect(texto.includes(valor), rotulo).toBe(false);
    }
    expect(texto).not.toContain('CPF-FICTICIO-DE-TESTE');
    expect(pagina.return).toStrictEqual([LINHA_DEVOLUCAO_ESPERADA]);
    expect(pagina.more).toBe(true);
  });

  it('a página também DESCARTA uma chave desconhecida ao lado de `more`/`return`', () => {
    const pagina = shopeeReturnListSchema.parse(
      corpoListaDeDevolucoes([], { total_comprador: COMPRADOR.email }),
    ).response;
    expect(Object.keys(pagina).sort()).toEqual(['more', 'return']);
  });

  it.each(['return_sn', 'order_sn', 'status', 'update_time'])(
    'uma linha sem `%s` vira a sentinela `null` — as irmãs sobrevivem e a PÁGINA não falha',
    (campo) => {
      const quebrada = linhaDaListaDeDevolucoes();
      delete quebrada[campo];
      const pagina = shopeeReturnListSchema.parse(
        corpoListaDeDevolucoes([
          linhaDaListaDeDevolucoes({ return_sn: DEV_RETURN_SN_DIGITOS }),
          quebrada,
          linhaDaListaDeDevolucoes(),
        ]),
      ).response;
      expect(pagina.return).toHaveLength(3);
      expect(pagina.return[0]?.return_sn).toBe(DEV_RETURN_SN_DIGITOS);
      expect(pagina.return[1]).toBeNull();
      expect(pagina.return[2]?.return_sn).toBe(DEV_RETURN_SN);
    },
  );

  it('`more` é OBRIGATÓRIO e ESTRITO — o único terminador do laço; `return` ausente lê `[]`', () => {
    const semMore = { request_id: 'r', error: '-', message: '-', response: { return: [] } };
    expect(shopeeReturnListSchema.safeParse(semMore).success).toBe(false);
    expect(
      shopeeReturnListSchema.safeParse(corpoListaDeDevolucoes([], { more: 'false' })).success,
    ).toBe(false);
    const semLinhas = shopeeReturnListSchema.parse({
      error: '-',
      response: { more: false },
    }).response;
    expect(semLinhas.return).toEqual([]);
    expect(semLinhas.more).toBe(false);
  });

  it('TIPADO: a lista é `(linha | null)[]` — o chamador é obrigado a tratar a sentinela', () => {
    const linhas: readonly (ShopeeReturnListRow | null)[] = shopeeReturnListSchema.parse(
      corpoListaDeDevolucoes([linhaDaListaDeDevolucoes()]),
    ).response.return;
    // @ts-expect-error — a linha pode ser `null`: ler `status` exige estreitar antes.
    expect(linhas[0].status).toBe('CANCELLED');
  });
});

/**
 * A dobra COMPOSTA — o schema e o leitor juntos, o caminho que a importação
 * faz (#1525 R3-1). O teste do leitor ISOLADO (`devolucoes.test.ts`) não vê o
 * que o schema já dobrou antes dele: com `wireInt()` no schema, `' 0'` chegava
 * ao leitor como `0` e `'01'` como `1`, e a devolução era gravada e mostrada
 * com uma solução que a Shopee nunca imprimiu. As duas metades, pelos DOIS
 * schemas de leitura: o par que DEVE sair igual, e o quase-igual que DEVE
 * continuar distinto (`null`).
 */
describe('as devoluções — `return_solution` do fio até a dobra (schema → leitor)', () => {
  const pelaLista = (return_solution: unknown) =>
    shopeeReturnListSchema.parse(
      corpoListaDeDevolucoes([linhaDaListaDeDevolucoes({ return_solution })]),
    ).response.return[0]?.return_solution;
  const peloDetalhe = (return_solution: unknown) =>
    cargaDoDetalhe(corpoDetalheDevolucao({ return_solution })).return_solution;

  it.each([
    [0, SHOPEE_RETURN_SOLUTION.devolucaoEReembolso],
    ['0', SHOPEE_RETURN_SOLUTION.devolucaoEReembolso],
    ['RETURN_REFUND', SHOPEE_RETURN_SOLUTION.devolucaoEReembolso],
    [1, SHOPEE_RETURN_SOLUTION.soReembolso],
    ['1', SHOPEE_RETURN_SOLUTION.soReembolso],
    ['REFUND', SHOPEE_RETURN_SOLUTION.soReembolso],
  ] as const)('IGUAL: %j lê %s pela lista E pelo detalhe', (bruto, esperado) => {
    expect(normalizarSolucaoDeDevolucao(pelaLista(bruto))).toBe(esperado);
    expect(normalizarSolucaoDeDevolucao(peloDetalhe(bruto))).toBe(esperado);
  });

  it.each([' 0', '0 ', '01', '0.0', '-0', '1.0', '+1', ' 1', '2', 2, -1, 1.5, 'refund'])(
    '⛔ QUASE-IGUAL: %j não é solução nenhuma — `null` pela lista E pelo detalhe, nunca a mais próxima',
    (bruto) => {
      expect(normalizarSolucaoDeDevolucao(pelaLista(bruto))).toBeNull();
      expect(normalizarSolucaoDeDevolucao(peloDetalhe(bruto))).toBeNull();
      // A LINHA sobrevive: um `return_solution` ilegível custa o campo, nunca a devolução.
      expect(cargaDoDetalhe(corpoDetalheDevolucao({ return_solution: bruto })).status).toBe(
        'REQUESTED',
      );
    },
  );

  it('FONTE — a seção do passo 17 tem UM número cru, e é este: a união CRUA de `return_solution`', () => {
    // ⚠️ O par do `integration-response-numbers-tolerant.test.js` (que pula toda
    // linha `z.union([`) e do teste 20 do passo 12 (cujo recorte agora PARA
    // aqui): a exceção é UMA linha, nomeada — não um buraco por onde um
    // `z.number()` novo do passo 17 passaria calado.
    const inicio = FONTE_TYPES.indexOf('Returns (step 17)');
    const codigo = semComentarios(FONTE_TYPES.slice(inicio));
    expect(
      codigo
        .split('\n')
        .filter((linha) => /z\.number\(\)/.test(linha))
        .map((linha) => linha.trim()),
    ).toEqual(['return_solution: z.union([z.number().int(), z.string()]).nullable().catch(null),']);
    // ÂNCORA: a seção foi achada, tem corpo e tem números tolerantes dentro.
    expect(inicio).toBeGreaterThan(-1);
    expect(codigo.length).toBeGreaterThan(1000);
    expect(codigo).toContain('wireInt()');
  });
});

describe('as devoluções — soluções disponíveis e as escritas (passo 17)', () => {
  const SOLUCOES = {
    request_id: 'req-solucoes-1',
    error: ' ',
    message: ' ',
    response: {
      return_sn: DEV_RETURN_SN,
      offer_return_refund: {
        eligibility: true,
        refund_amount_adjustable: true,
        max_refund_amount: 15.0,
        min_refund_amount: 5.0,
      },
      offer_refund: {
        eligibility: true,
        refund_amount_adjustable: true,
        max_refund_amount: 10.0,
        min_refund_amount: 5.0,
      },
    },
  };

  it('a amostra de `get_available_solutions` parseia com os quatro campos de cada solução', () => {
    const lido: ShopeeReturnAvailableSolutions =
      shopeeReturnAvailableSolutionsSchema.parse(SOLUCOES).response;
    expect(lido.return_sn).toBe(DEV_RETURN_SN);
    expect(lido.offer_return_refund).toEqual({
      eligibility: true,
      refund_amount_adjustable: true,
      max_refund_amount: 15,
      min_refund_amount: 5,
    });
    expect(lido.offer_refund?.max_refund_amount).toBe(10);
  });

  it('uma solução À DERIVA vira `null` (não ofertável) e a irmã continua lida; min/max ausentes leem `null`', () => {
    const lido = shopeeReturnAvailableSolutionsSchema.parse({
      ...SOLUCOES,
      response: {
        ...SOLUCOES.response,
        offer_refund: 'lixo',
        offer_return_refund: { eligibility: true, refund_amount_adjustable: false },
      },
    }).response;
    expect(lido.offer_refund).toBeNull();
    expect(lido.offer_return_refund?.eligibility).toBe(true);
    expect(lido.offer_return_refund?.max_refund_amount).toBeNull();
    expect(lido.offer_return_refund?.min_refund_amount).toBeNull();
  });

  it('`.passthrough()` aqui, de propósito: esta página não traz comprador, e o padrão do módulo vale', () => {
    const lido = shopeeReturnAvailableSolutionsSchema.parse({
      ...SOLUCOES,
      response: { ...SOLUCOES.response, campo_novo: 1 },
    }).response;
    expect((lido as Record<string, unknown>).campo_novo).toBe(1);
  });

  it('a escrita: a amostra (`error: " "`, `response.return_sn`) parseia; o eco NÃO é obrigatório', () => {
    const lido = shopeeReturnWriteSchema.parse({
      request_id: 'req-escrita-1',
      error: ' ',
      message: ' ',
      response: { return_sn: DEV_RETURN_SN },
    });
    expect(lido.error).toBe(' ');
    expect(lido.response.return_sn).toBe(DEV_RETURN_SN);
    expect(lido.response.msg).toBeNull();
    expect(
      shopeeReturnWriteSchema.parse({ error: ' ', response: {} }).response.return_sn,
    ).toBeNull();
  });

  it('a escrita SEM `response` FALHA — é a metade "response presente" do alias `" "`', () => {
    // ⚠️ Um `{error: " "}` sem `response` passa o estágio 1 com o alias e
    // MORRE aqui, no estágio 2, como `ShopeeSchemaError` — nunca um sucesso.
    for (const corpo of [
      { error: ' ', message: ' ' },
      { error: ' ', message: ' ', response: null },
      { error: ' ', message: ' ', response: 'ok' },
    ]) {
      const lido = shopeeReturnWriteSchema.safeParse(corpo);
      expect(lido.success, JSON.stringify(corpo)).toBe(false);
      expect(lido.error?.issues.map((i) => i.path.join('.'))).toContain('response');
    }
    // E o mesmo vale para as duas leituras com alias.
    expect(shopeeReturnDetailSchema.safeParse({ error: '-', message: '-' }).success).toBe(false);
    expect(shopeeReturnListSchema.safeParse({ error: '-', message: '-' }).success).toBe(false);
    expect(shopeeReturnAvailableSolutionsSchema.safeParse({ error: ' ' }).success).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                    As tabelas de medidas (passo 18)                         */
/* -------------------------------------------------------------------------- */

/**
 * Um corpo de `apps/shopee/lib/shopee/fixtures/__wire__/` — as amostras da doc,
 * verbatim menos `request_id`. ⚠️ Lido do ARQUIVO, nunca copiado para cá (o
 * mesmo motivo de {@link CORPO_ESCROW_SG}): o arquivo é a autoridade, e se ele
 * mudar de lugar este teste QUEBRA.
 */
function corpoDoFio(arquivo: string): unknown {
  return JSON.parse(
    readFileSync(
      new URL(`../../../../apps/shopee/lib/shopee/fixtures/__wire__/${arquivo}`, import.meta.url),
      'utf8',
    ),
  );
}

/** A página da LISTA como o schema a lê, a partir de um `response` inline. */
function listaLida(response: Record<string, unknown>) {
  return shopeeSizeChartListSchema.parse({ error: '', message: '', response }).response;
}

/** Os ids lidos de UMA linha por valor bruto (`null` = a sentinela da linha). */
function idDaLinha(bruto: unknown): number | null {
  const linha = listaLida({ size_chart_list: [{ size_chart_id: bruto }] }).size_chart_list?.[0];
  return linha === null || linha === undefined ? null : linha.size_chart_id;
}

describe('as tabelas de medidas — a lista (get_size_chart_list, passo 18)', () => {
  it('T1 — a amostra da doc lê três ids NÚMEROS na ordem da Shopee, `total_count` 3 e `next_cursor` `""`', () => {
    const pagina = shopeeSizeChartListSchema.parse(
      corpoDoFio('get_size_chart_list.doc.json'),
    ).response;
    expect(pagina.size_chart_list?.map((l) => l?.size_chart_id)).toStrictEqual([
      700024641, 700024613, 700024605,
    ]);
    // M27 — o id é um NÚMERO, nunca um texto opaco.
    for (const linha of pagina.size_chart_list ?? []) {
      expect(typeof linha?.size_chart_id).toBe('number');
    }
    expect(pagina.total_count).toBe(3);
    expect(pagina.next_cursor).toBe('');
  });

  it('T2 — PAR que dobra: o corpo como a TABELA de parâmetros o tipa (ids e `total_count` em texto) lê os MESMOS números', () => {
    // Variante feita à mão — NÃO é evidência: a tabela da página diz `string`, a amostra manda números.
    const comoTexto = listaLida({
      next_cursor: '',
      size_chart_list: [
        { size_chart_id: '700024641' },
        { size_chart_id: '700024613' },
        { size_chart_id: '700024605' },
      ],
      total_count: '3',
    });
    const comoNumero = shopeeSizeChartListSchema.parse(
      corpoDoFio('get_size_chart_list.doc.json'),
    ).response;
    expect(comoTexto).toStrictEqual(comoNumero);
  });

  it('T3/M25 — o ESCOPO da dobra: o vizinho ±1 fica distinto; `0` (a sentinela de DESANEXAR), negativos, inseguros e não numéricos viram a sentinela da LINHA', () => {
    // Distinto, sem arredondar.
    expect(idDaLinha('700024642')).toBe(700024642);
    expect(idDaLinha(700024640)).toBe(700024640);
    for (const bruto of [0, '0', -1, '-1', 1.5, '1.5', '7e8', '0x1F', '1,5', '', '  ', true, {}]) {
      expect(idDaLinha(bruto), JSON.stringify(bruto)).toBeNull();
    }
    // Inseguro: o TEXTO e o NÚMERO (que o `JSON.parse` já arredondou) — nunca um id inventado.
    expect(idDaLinha('9007199254740993')).toBeNull();
    const cru = '{"error":"","response":{"size_chart_list":[{"size_chart_id":9007199254740993}]}}';
    expect(shopeeSizeChartListSchema.parse(JSON.parse(cru)).response.size_chart_list).toStrictEqual(
      [null],
    );
    // ⚠️ Fixado como DOBRADO, e é o escopo documentado do `wireInt()`: são
    // representações do MESMO inteiro, não vizinhos.
    for (const bruto of [' 700024641 ', '+700024641', '700024641.0']) {
      expect(idDaLinha(bruto), bruto).toBe(700024641);
    }
  });

  it('T4/M26 — uma linha ruim nunca custa as vizinhas: a sentinela fica na POSIÇÃO', () => {
    const pagina = listaLida({
      size_chart_list: [
        { size_chart_id: 1 },
        { size_chart_id: 'x' },
        'linha-que-nao-e-objeto',
        null,
        {},
        { size_chart_id: 3, outro_campo: 'passa' },
      ],
    });
    expect(pagina.size_chart_list?.map((l) => (l === null ? null : l.size_chart_id))).toStrictEqual(
      [1, null, null, null, null, 3],
    );
    // `.passthrough()`: uma chave nova da Shopee não falha e é carregada.
    expect(pagina.size_chart_list?.[5]).toMatchObject({ outro_campo: 'passa' });
  });

  it('T5 — `size_chart_list` ausente/nulo lê `null`; `total_count` ilegível ou ausente lê `null` e a página PASSA', () => {
    expect(listaLida({}).size_chart_list).toBeNull();
    expect(listaLida({ size_chart_list: null }).size_chart_list).toBeNull();
    expect(listaLida({ size_chart_list: [] }).size_chart_list).toStrictEqual([]);
    expect(listaLida({ total_count: 'abc' }).total_count).toBeNull();
    expect(listaLida({ total_count: 1.5 }).total_count).toBeNull();
    expect(listaLida({}).total_count).toBeNull();
    // Mas a LISTA em si tem de ser uma lista: um objeto no lugar falha a página.
    expect(
      shopeeSizeChartListSchema.safeParse({ error: '', response: { size_chart_list: 'x' } })
        .success,
    ).toBe(false);
  });

  it('T6/M41 — `next_cursor` é TEXTO verbatim; um número SEGURO lê os seus dígitos; um número INSEGURO (ou fracionário) FALHA a página', () => {
    expect(listaLida({ next_cursor: '' }).next_cursor).toBe('');
    expect(listaLida({ next_cursor: ' a+b/c= 1 ' }).next_cursor).toBe(' a+b/c= 1 ');
    expect(listaLida({ next_cursor: 1683255510 }).next_cursor).toBe('1683255510');
    // Ausente / `null` NÃO são `""` — o leitor os lê `sem-cursor` (registro 249).
    expect(listaLida({}).next_cursor).toBeNull();
    expect(listaLida({ next_cursor: null }).next_cursor).toBeNull();

    const cru = '{"error":"","response":{"next_cursor":9007199254740993}}';
    expect(shopeeSizeChartListSchema.safeParse(JSON.parse(cru)).success).toBe(false);
    for (const ruim of [1.5, true, { c: 1 }]) {
      expect(
        shopeeSizeChartListSchema.safeParse({ error: '', response: { next_cursor: ruim } }).success,
        JSON.stringify(ruim),
      ).toBe(false);
    }
  });

  it('as chaves declaradas — exatamente as da página (sem nome na lista; o resto passa por `.passthrough()`)', () => {
    expect(Object.keys(shopeeSizeChartListRowSchema.shape)).toStrictEqual(['size_chart_id']);
    expect(Object.keys(shopeeSizeChartListPayloadSchema.shape).sort()).toStrictEqual([
      'next_cursor',
      'size_chart_list',
      'total_count',
    ]);
  });
});

describe('as tabelas de medidas — o detalhe (get_size_chart_detail, passo 18)', () => {
  it('T7 — a amostra da doc: 3 colunas × 3 células, os TRÊS `input_type` verbatim, `unit: "cm"` na coluna de LISTA, o nome e o eco', () => {
    const detalhe = shopeeSizeChartDetailSchema.parse(
      corpoDoFio('get_size_chart_detail.doc.json'),
    ).response;
    expect(detalhe.size_chart_id).toBe(700024639);
    expect(detalhe.size_chart_name).toBe('testtestt');
    const colunas = detalhe.size_chart_table?.column_list ?? [];
    expect(colunas).toHaveLength(3);
    expect(colunas.map((c) => c?.measurement?.input_type)).toStrictEqual([
      'Input Single Number',
      'Input Range Number',
      'Single Dropdown',
    ]);
    expect(colunas.map((c) => c?.measurement_value_list?.length)).toStrictEqual([3, 3, 3]);
    // ⚠️ A unidade também vem na coluna de LISTA — um render que a cole em toda célula imprime "01s cm".
    expect(colunas[2]?.measurement?.unit).toBe('cm');
    expect(colunas[2]?.measurement_value_list?.map((v) => v?.option)).toStrictEqual([
      '01s',
      '01m',
      '01l',
    ]);
    expect(colunas[0]?.measurement_value_list?.map((v) => v?.value)).toStrictEqual([1, 2, 3]);
    expect(colunas[1]?.measurement_value_list?.[2]).toMatchObject({
      min_value: 14,
      max_value: 16,
      option: null,
      value: null,
    });
  });

  it('T8/M40 — uma célula ilegível vira `null` NA POSIÇÃO e as irmãs ficam; uma coluna ilegível idem; um 4º `input_type` PASSA (M39)', () => {
    // Variante feita à mão — NÃO é evidência.
    const detalhe = shopeeSizeChartDetailPayloadSchema.parse({
      size_chart_id: 700024639,
      size_chart_table: {
        column_list: [
          {
            measurement: { display_name: 'Busto', input_type: 'Input Multi Number', unit: 'cm' },
            measurement_value_list: [{ value: 1 }, { value: 'abc' }, null, 'x', { value: '3' }],
          },
          'coluna-que-nao-e-objeto',
          null,
          { measurement: null, measurement_value_list: null },
        ],
      },
    });
    const colunas = detalhe.size_chart_table?.column_list ?? [];
    expect(colunas).toHaveLength(4);
    expect(colunas[0]?.measurement?.input_type).toBe('Input Multi Number');
    expect(
      colunas[0]?.measurement_value_list?.map((v) => (v === null ? null : v.value)),
    ).toStrictEqual([1, null, null, null, 3]);
    expect(colunas[1]).toBeNull();
    expect(colunas[2]).toBeNull();
    expect(colunas[3]).toStrictEqual({ measurement: null, measurement_value_list: null });
    // Ausentes viram `null` — as quatro chaves da célula sempre presentes.
    expect(colunas[0]?.measurement_value_list?.[0]).toStrictEqual({
      option: null,
      value: 1,
      min_value: null,
      max_value: null,
    });
  });

  it('T8/M19 — `option` é VERBATIM (nunca aparado) e o zero-fill da Shopee chega INTACTO (a projeção escolhe pelo tipo, não pela forma)', () => {
    const celula = shopeeSizeChartValueSchema.parse({ option: ' M', value: 0 });
    expect(celula).toStrictEqual({ option: ' M', value: 0, min_value: null, max_value: null });
    // Números como texto (a `wireNumber()`): o par que dobra e o vizinho distinto.
    expect(shopeeSizeChartValueSchema.parse({ value: '50.5' }).value).toBe(50.5);
    expect(shopeeSizeChartValueSchema.parse({ value: '50.6' }).value).toBe(50.6);
  });

  it('T9 — o ECO `size_chart_id` é diagnóstico: ilegível lê `null` e a página PASSA; em texto, dobra', () => {
    for (const eco of ['abc', 1.5, true, {}]) {
      const lido = shopeeSizeChartDetailPayloadSchema.parse({ size_chart_id: eco });
      expect(lido.size_chart_id, JSON.stringify(eco)).toBeNull();
    }
    expect(
      shopeeSizeChartDetailPayloadSchema.parse({ size_chart_id: '700024639' }).size_chart_id,
    ).toBe(700024639);
    expect(shopeeSizeChartDetailPayloadSchema.parse({}).size_chart_id).toBeNull();
  });

  it('a tabela ausente / nula / sem colunas lê `null` — e a PROJEÇÃO (`@delfrance/schemas`) é quem diz `sem-colunas`', () => {
    expect(shopeeSizeChartDetailPayloadSchema.parse({}).size_chart_table).toBeNull();
    expect(
      shopeeSizeChartDetailPayloadSchema.parse({ size_chart_table: null }).size_chart_table,
    ).toBeNull();
    expect(
      shopeeSizeChartDetailPayloadSchema.parse({ size_chart_table: {} }).size_chart_table,
    ).toStrictEqual({ column_list: null });
  });

  it('as chaves declaradas — `input_type` é TEXTO cru (nunca `z.enum`), e não há `language` nem chave de imagem em lugar nenhum', () => {
    expect(Object.keys(shopeeSizeChartValueSchema.shape).sort()).toStrictEqual([
      'max_value',
      'min_value',
      'option',
      'value',
    ]);
    expect(Object.keys(shopeeSizeChartMeasurementSchema.shape).sort()).toStrictEqual([
      'display_name',
      'input_type',
      'unit',
    ]);
    expect(Object.keys(shopeeSizeChartColumnSchema.shape).sort()).toStrictEqual([
      'measurement',
      'measurement_value_list',
    ]);
    expect(Object.keys(shopeeSizeChartDetailPayloadSchema.shape).sort()).toStrictEqual([
      'size_chart_id',
      'size_chart_name',
      'size_chart_table',
    ]);
    // M39: qualquer texto passa.
    for (const t of ['Single Dropdown', 'Input Multi Number', '', 'single dropdown']) {
      expect(shopeeSizeChartMeasurementSchema.parse({ input_type: t }).input_type).toBe(t);
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                  Os kits nativos — leitura e escrita (passo 19)             */
/* -------------------------------------------------------------------------- */

/**
 * ⚠️ Ids de FIXTURE, reatribuídos POR PAPEL (a captura da sonda os achatou em
 * `1000001`): o kit e o modelo do kit; o componente A (com variações) e o seu
 * modelo; o componente B (SEM variações) e o id de modelo OCULTO que a leitura
 * do kit devolve para ele. Nenhum é id de loja real.
 */
const KIT_ITEM_ID = 2500139870;
const KIT_MODEL_ID = 2000458820;
const COMPONENTE_A_ITEM_ID = 2500139871;
const COMPONENTE_A_MODEL_ID = 2000458821;
const COMPONENTE_B_ITEM_ID = 2500139872;
const COMPONENTE_B_MODELO_OCULTO = 2000458829;

/**
 * A forma de `get_kit_item_info` que o sandbox SG devolveu logo depois de criar
 * um kit (sonda do passo 19), recortada nos campos que o passo 19 lê, com os
 * ids trocados pelos de papel e a URL da imagem redigida.
 */
function corpoKitCriado(produto: Record<string, unknown> = {}) {
  return {
    error: '',
    message: '',
    warning: '',
    response: {
      product_info: {
        item_id: KIT_ITEM_ID,
        item_status: 'NORMAL',
        item_sku: 'SONDA-KIT',
        image: {
          image_id_list: ['sg-11134201-kit-capa'],
          image_url_list: ['https://example.invalid/file/redacted'],
          image_ratio: '1:1',
        },
        long_image: { image_ratio: '3:4' },
        model_list: [
          {
            model_id: KIT_MODEL_ID,
            model_sku: 'SONDA-KIT-M1',
            original_price: 45,
            tier_index: [0],
            component_list: [
              {
                component_item_id: COMPONENTE_A_ITEM_ID,
                component_model_id: COMPONENTE_A_MODEL_ID,
                quantity: 2,
                main_component: true,
                component_model_name: 'White,02',
                component_item_or_model_sku: 'A-SKU',
              },
              {
                component_item_id: COMPONENTE_B_ITEM_ID,
                component_model_id: COMPONENTE_B_MODELO_OCULTO,
                quantity: 1,
                main_component: false,
                component_model_name: '',
                component_item_or_model_sku: '',
              },
            ],
          },
        ],
        tier_variation_list: [{ name: 'Kit', option_list: [{ option: 'Kit um' }] }],
        description_type: 'normal',
        sync_setting: { auto_sync_dts: true },
        ...produto,
      },
    },
  };
}

function lerKitCriado(produto: Record<string, unknown> = {}) {
  const lido = shopeeKitItemInfoSchema.parse(corpoKitCriado(produto)).response.product_info;
  expect(lido).not.toBeNull();
  return lido!;
}

describe('o kit nativo — leitura (get_kit_item_info, passo 19)', () => {
  it('M40 — `long_image` (SINGULAR, como o fio manda) é DECLARADO: `image_ratio` lido, os campos ausentes viram `null`', () => {
    const lido = lerKitCriado();
    expect(lido.long_image?.image_ratio).toBe('3:4');
    // ⚠️ Só uma chave DECLARADA ganha os defaults do schema da imagem: pelo
    // passthrough a chave crua chegaria, mas sem `image_id_list: null`.
    expect(lido.long_image?.image_id_list).toBeNull();
    expect(lido.long_image?.image_url_list).toBeNull();
  });

  it('M40 — ⛔ QUASE-MISS: um corpo SEM `long_image` lê `null` (nunca `undefined`), e a grafia da tabela (`long_images`) é OUTRO campo', () => {
    // A chave AUSENTE de verdade, como num corpo JSON que não a traz.
    const semLongImage: Record<string, unknown> = { ...corpoKitCriado().response.product_info };
    delete semLongImage.long_image;
    expect('long_image' in semLongImage).toBe(false);
    const lido = shopeeKitItemInfoSchema.parse({
      error: '',
      response: { product_info: semLongImage },
    }).response.product_info!;
    expect(lido.long_image).toBeNull();
    expect(lido.long_images).toBeNull();

    // As duas grafias são lidas cada uma no SEU campo — nenhuma é copiada para
    // a outra.
    const soTabela = lerKitCriado({ long_image: undefined, long_images: { image_ratio: '3:4' } });
    expect(soTabela.long_images?.image_ratio).toBe('3:4');
    expect(soTabela.long_image).toBeNull();
  });

  it('`sync_setting` — `{auto_sync_dts: true}` lido; ausente ⇒ `null`; `false` continua `false`; chave nova atravessa', () => {
    expect(lerKitCriado().sync_setting).toEqual({ auto_sync_dts: true });
    expect(lerKitCriado({ sync_setting: undefined }).sync_setting).toBeNull();
    expect(lerKitCriado({ sync_setting: null }).sync_setting).toBeNull();
    // ⛔ QUASE-MISS: `false` é um VALOR, não uma ausência.
    expect(lerKitCriado({ sync_setting: { auto_sync_dts: false } }).sync_setting).toEqual({
      auto_sync_dts: false,
    });
    expect(lerKitCriado({ sync_setting: {} }).sync_setting).toEqual({ auto_sync_dts: null });
    const comChaveNova = lerKitCriado({
      sync_setting: { auto_sync_dts: true, campo_novo: 1 },
    }).sync_setting as unknown as Record<string, unknown>;
    expect(comChaveNova.campo_novo).toBe(1);
  });

  it('o id de modelo OCULTO de um componente sem variações é lido VERBATIM — não-zero, com nome e sku `""`', () => {
    // ⚠️ O fato de fio que o passo 19 mediu: o componente B não tem variações e
    // mesmo assim a leitura do kit devolve um `component_model_id` NÃO-ZERO. O
    // schema não o zera nem o anula — quem decide ligá-lo ou ignorá-lo é o
    // resolvedor do app.
    const [a, b] = lerKitCriado().model_list[0]!.component_list;
    expect(b!.component_item_id).toBe(COMPONENTE_B_ITEM_ID);
    expect(b!.component_model_id).toBe(COMPONENTE_B_MODELO_OCULTO);
    expect(b!.component_model_id).not.toBe(0);
    expect(b!.component_model_name).toBe('');
    expect(b!.component_item_or_model_sku).toBe('');
    // ⛔ QUASE-MISS: o componente A (com variações) lê o SEU modelo, e os dois
    // ids nunca se confundem.
    expect(a!.component_model_id).toBe(COMPONENTE_A_MODEL_ID);
    expect(a!.component_model_id).not.toBe(b!.component_model_id);
    expect(a!.main_component).toBe(true);
    expect(b!.main_component).toBe(false);
  });

  it('FONTE — a regra de estoque de kit MEDIDA substituiu o "Nothing in this repo may infer one"', () => {
    expect(FONTE_TYPES).not.toContain('Nothing in this repo may infer one');
    const doc = FONTE_TYPES.slice(
      FONTE_TYPES.indexOf('`get_kit_item_info.response.product_info` — ONE kit item.'),
      FONTE_TYPES.indexOf('export const shopeeKitItemSchema'),
    );
    // ÂNCORA: o recorte é o docblock do schema do kit.
    expect(doc.length).toBeGreaterThan(200);
    expect(doc).toContain('get_model_list');
    expect(doc).toContain('SELLER_DELETE');
  });
});

describe('o kit nativo — escrita (passo 19)', () => {
  it('add_kit_item: a resposta medida (`response` com `item_id` SÓ) parseia, com o envelope inteiro', () => {
    const lido: ShopeeKitItemWrite = shopeeKitItemWriteSchema.parse({
      error: '',
      message: '',
      warning: '',
      request_id: 'req-add-kit',
      response: { item_id: KIT_ITEM_ID },
    });
    expect(lido.response.item_id).toBe(KIT_ITEM_ID);
    expect(lido.request_id).toBe('req-add-kit');
    // Um `item_id` entre aspas é o mesmo número (o fio de inteiros tolerante).
    expect(
      shopeeKitItemWriteSchema.parse({ error: '', response: { item_id: String(KIT_ITEM_ID) } })
        .response.item_id,
    ).toBe(KIT_ITEM_ID);
    // Um aviso num SUCESSO fica no envelope devolvido.
    expect(
      shopeeKitItemWriteSchema.parse({
        error: '',
        warning: 'aviso',
        response: { item_id: KIT_ITEM_ID },
      }).warning,
    ).toBe('aviso');
  });

  it('add_kit_item: ⛔ QUASE-MISS — sem `item_id` legível NÃO parseia ("criado, id desconhecido" é falha de schema, nunca um link com id nulo)', () => {
    for (const corpo of [
      { error: '', response: {} },
      { error: '', response: { item_id: null } },
      { error: '', response: { item_id: '0x1F' } },
      { error: '', message: '', warning: '' },
    ]) {
      expect(shopeeKitItemWriteSchema.safeParse(corpo).success, JSON.stringify(corpo)).toBe(false);
    }
  });

  it('add_kit_item: um schema PRÓPRIO — não é o eco de `add_item`/`update_item`, e não inventa os campos dele', () => {
    expect(shopeeKitItemWriteSchema).not.toBe(shopeeItemWriteSchema);
    const resposta = shopeeKitItemWriteSchema.parse({
      error: '',
      response: { item_id: KIT_ITEM_ID },
    }).response as unknown as Record<string, unknown>;
    expect(Object.keys(resposta)).toEqual(['item_id']);
    // ⛔ QUASE-IGUAL: o eco do item, para o MESMO corpo, preenche os defaults dele.
    const eco = shopeeItemWriteSchema.parse({ error: '', response: { item_id: KIT_ITEM_ID } })
      .response as unknown as Record<string, unknown>;
    expect(eco.item_status).toBeNull();
    expect('item_status' in resposta).toBe(false);
  });

  it('generate_kit_image: `response.kit_image` lido; sem ele, nulo ou número ⇒ NÃO parseia', () => {
    const lido: ShopeeGenerateKitImage = shopeeGenerateKitImageSchema.parse({
      error: '',
      response: { kit_image: 'sg-11134201-kit-imagem' },
    });
    expect(lido.response.kit_image).toBe('sg-11134201-kit-imagem');
    expect(lido.warning).toBeNull();
    for (const resposta of [{}, { kit_image: null }, { kit_image: 123 }]) {
      expect(
        shopeeGenerateKitImageSchema.safeParse({ error: '', response: resposta }).success,
        JSON.stringify(resposta),
      ).toBe(false);
    }
    expect(shopeeGenerateKitImageSchema.safeParse({ error: '' }).success).toBe(false);
  });

  it('update_kit_item: o ack medido (envelope PURO) parseia pelo `shopeeWriteAckSchema` — e um `response: {}` com `debug_message` também', () => {
    // As quatro chamadas da sonda (preço, só um modelo, anexar, quantidade)
    // responderam este mesmo corpo — inclusive a de QUANTIDADE, que a Shopee
    // ignorou em silêncio. O ack prova que a chamada chegou, nunca a receita.
    const ack = shopeeWriteAckSchema.parse({ error: '', message: '', warning: '' });
    expect(ack.error).toBe('');
    expect(ack.request_id).toBeNull();
    const comResponseVazio = shopeeWriteAckSchema.parse({
      error: '',
      message: '',
      warning: '',
      response: {},
      debug_message: '',
    }) as unknown as Record<string, unknown>;
    expect(comResponseVazio.response).toEqual({});
    expect(comResponseVazio.debug_message).toBe('');
  });

  it('FONTE — `SHOPEE_ITEM_IMAGE_MAX` (9) diz que NÃO é o teto de um kit e nomeia `SHOPEE_KIT_IMAGE_MAX`', () => {
    expect(SHOPEE_ITEM_IMAGE_MAX).toBe(9);
    const doc = FONTE_TYPES.slice(
      FONTE_TYPES.indexOf('`upload_image`: "image number should be less than 9"'),
      FONTE_TYPES.indexOf('export const SHOPEE_ITEM_IMAGE_MAX'),
    );
    expect(doc.length).toBeGreaterThan(100);
    expect(doc).toContain('SHOPEE_KIT_IMAGE_MAX');
  });
});
