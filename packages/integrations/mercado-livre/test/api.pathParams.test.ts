/**
 * Identifiers interpolated into a Mercado Livre request PATH.
 *
 * Two questions, each answered by its own block (and asked a second time, at
 * the end of the file, of the free-text parameters that are ENCODED instead):
 *  1. does every path-taking method REFUSE an identifier that is not one
 *     segment, before a token is read or a request is sent?
 *  2. does it still send the exact path for the identifier shapes Mercado Livre
 *     really issues? (the near-miss half — a check that refused these would be
 *     a broken client, not a safe one)
 *
 * The third question — is there a path template in `api.ts` that goes through
 * neither of the two segment helpers? — has to read source, and
 * this package has no `@types/node`. It lives in
 * `packages/config-eslint/rules/mercado-livre-path-params.test.js`.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  type MercadoLivreApi,
  type MercadoLivreApiConfig,
  createMercadoLivreApi,
} from '../src/api';
import {
  MercadoLivreError,
  MercadoLivreHttpError,
  MercadoLivrePathParamError,
} from '../src/errors';

type FetchMock = ReturnType<typeof vi.fn>;

function cfg(
  fetchMock: FetchMock,
  over: Partial<MercadoLivreApiConfig> = {},
): MercadoLivreApiConfig {
  return {
    getAccessToken: async () => 'live-token',
    fetch: fetchMock as unknown as typeof globalThis.fetch,
    retryDelayMs: () => 0,
    ...over,
  };
}

/**
 * One path parameter of one method.
 *
 * `chamar` receives the value under test in the position of that parameter and
 * a VALID value everywhere else, so a refusal can only come from the parameter
 * the row names. `id` is typed `never` because several parameters are declared
 * `number` and the refusal cases must hand them text.
 */
interface Caso {
  nome: string;
  chamar: (api: MercadoLivreApi, id: never) => Promise<unknown>;
  /** An identifier of the shape Mercado Livre issues for this parameter. */
  valido: string | number;
  /** Pathname + query the request must carry for `valido`. */
  caminho: string;
  /**
   * The parameter is OPTIONAL: `null` / `undefined` mean "not given" and pick
   * another path, so they are not refusals for this row.
   */
  opcional?: true;
}

const PNG = { data: new Uint8Array([1, 2, 3]), filename: 'foto.png', contentType: 'image/png' };

const CASOS: Caso[] = [
  {
    nome: 'getUser',
    chamar: (a, id) => a.getUser(id),
    valido: 123456789,
    caminho: '/users/123456789',
  },
  {
    nome: 'getItem',
    chamar: (a, id) => a.getItem(id),
    valido: 'MLB1234',
    caminho: '/items/MLB1234?include_attributes=all',
  },
  {
    nome: 'getLastModeration',
    chamar: (a, id) => a.getLastModeration(id),
    valido: 'MLB123-ITM',
    caminho: '/moderations/last_moderation/MLB123-ITM',
  },
  {
    nome: 'getItemsByIds',
    chamar: (a, id) => a.getItemsByIds([id]),
    valido: 'MLB1234',
    caminho: '/items/MLB1234',
  },
  {
    nome: 'getPrices',
    chamar: (a, id) => a.getPrices(id),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/prices',
  },
  {
    nome: 'getOrder',
    chamar: (a, id) => a.getOrder(id),
    valido: 2000003508897196,
    caminho: '/orders/2000003508897196',
  },
  {
    nome: 'getOrderResponse',
    chamar: (a, id) => a.getOrderResponse(id),
    valido: '2000003508897196',
    caminho: '/orders/2000003508897196',
  },
  {
    nome: 'getPack',
    chamar: (a, id) => a.getPack(id),
    valido: '2000018143664980',
    caminho: '/packs/2000018143664980',
  },
  {
    nome: 'getPayment',
    chamar: (a, id) => a.getPayment(id),
    valido: 98765432101,
    caminho: '/collections/98765432101',
  },
  {
    nome: 'getShipment',
    chamar: (a, id) => a.getShipment(id),
    valido: 43210987654,
    caminho: '/shipments/43210987654',
  },
  {
    nome: 'getShipmentCarrier',
    chamar: (a, id) => a.getShipmentCarrier(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/carrier',
  },
  {
    nome: 'getShipmentPayments',
    chamar: (a, id) => a.getShipmentPayments(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/payments',
  },
  {
    nome: 'getShipmentCosts',
    chamar: (a, id) => a.getShipmentCosts(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/costs',
  },
  {
    nome: 'getShipmentOrders',
    chamar: (a, id) => a.getShipmentOrders(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/orders',
  },
  {
    nome: 'getShipmentSla',
    chamar: (a, id) => a.getShipmentSla(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/sla',
  },
  {
    nome: 'sendShipmentInvoiceData',
    chamar: (a, id) => a.sendShipmentInvoiceData(id, '<nfeProc/>'),
    valido: '43210987654',
    caminho: '/shipments/43210987654/invoice_data?siteId=MLB',
  },
  {
    nome: 'getShipmentInvoiceData',
    chamar: (a, id) => a.getShipmentInvoiceData(id),
    valido: '43210987654',
    caminho: '/shipments/43210987654/invoice_data?siteId=MLB',
  },
  {
    nome: 'getSellerShippingSchedule (sellerId)',
    chamar: (a, id) => a.getSellerShippingSchedule(id, 'cross_docking'),
    valido: 123456789,
    caminho: '/users/123456789/shipping/schedule/cross_docking',
  },
  {
    nome: 'getSellerShippingSchedule (logisticType)',
    chamar: (a, id) => a.getSellerShippingSchedule(123456789, id),
    valido: 'xd_drop_off',
    caminho: '/users/123456789/shipping/schedule/xd_drop_off',
  },
  {
    nome: 'getFreeShippingOptions',
    chamar: (a, id) => a.getFreeShippingOptions(id, { itemId: 'MLB1234' }),
    valido: 123456789,
    caminho:
      '/users/123456789/shipping_options/free?item_id=MLB1234&verbose=true&free_shipping=true',
  },
  {
    nome: 'getOrderBillingInfo',
    chamar: (a, id) => a.getOrderBillingInfo(id),
    valido: '2000003508897196',
    caminho: '/orders/2000003508897196/billing_info',
  },
  {
    // A family key is a 19+ digit number — past `Number.MAX_SAFE_INTEGER`, so
    // it only ever travels as text.
    nome: 'getUserProductFamily',
    chamar: (a, id) => a.getUserProductFamily(id),
    valido: '9007199254740993123',
    caminho: '/sites/MLB/user-products-families/9007199254740993123',
  },
  {
    nome: 'searchItemsByUserProduct',
    chamar: (a, id) => a.searchItemsByUserProduct(id, ['MLBU123']),
    valido: 123456789,
    caminho: '/users/123456789/items/search?user_product_id=MLBU123',
  },
  {
    nome: 'getUserProductStock',
    chamar: (a, id) => a.getUserProductStock(id),
    valido: 'MLBU123',
    caminho: '/user-products/MLBU123/stock',
  },
  {
    nome: 'putUserProductSellerWarehouseStock',
    chamar: (a, id) => a.putUserProductSellerWarehouseStock(id, '7', []),
    valido: 'MLBU123',
    caminho: '/user-products/MLBU123/stock/type/seller_warehouse',
  },
  {
    nome: 'getMigrationLiveListing',
    chamar: (a, id) => a.getMigrationLiveListing(id),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/migration_live_listing',
  },
  {
    nome: 'validateUptin',
    chamar: (a, id) => a.validateUptin(id),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/user_product_listings/validate',
  },
  {
    nome: 'scanSellerItems',
    chamar: (a, id) => a.scanSellerItems(id),
    valido: 123456789,
    caminho: '/users/123456789/items/search?search_type=scan',
  },
  {
    nome: 'updateItem',
    chamar: (a, id) => a.updateItem(id, { price: 10 }),
    valido: 'MLB1234',
    caminho: '/items/MLB1234',
  },
  {
    nome: 'getItemDescription',
    chamar: (a, id) => a.getItemDescription(id),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/description',
  },
  {
    nome: 'setItemDescription (criar)',
    chamar: (a, id) => a.setItemDescription(id, 'texto'),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/description',
  },
  {
    nome: 'setItemDescription (substituir)',
    chamar: (a, id) => a.setItemDescription(id, 'texto', { replace: true }),
    valido: 'MLB1234',
    caminho: '/items/MLB1234/description?api_version=2',
  },
  {
    nome: 'getCanInvoice (itemId)',
    chamar: (a, id) => a.getCanInvoice(id),
    valido: 'MLB1234',
    caminho: '/can_invoice/items/MLB1234',
  },
  {
    nome: 'getCanInvoice (itemId, com variação)',
    chamar: (a, id) => a.getCanInvoice(id, 174390848694),
    valido: 'MLB1234',
    caminho: '/can_invoice/items/MLB1234/variations/174390848694',
  },
  {
    nome: 'getCanInvoice (variationId)',
    chamar: (a, id) => a.getCanInvoice('MLB1234', id),
    valido: 174390848694,
    caminho: '/can_invoice/items/MLB1234/variations/174390848694',
    opcional: true,
  },
  {
    nome: 'getCategory',
    chamar: (a, id) => a.getCategory(id),
    valido: 'MLB1234',
    caminho: '/categories/MLB1234',
  },
  {
    nome: 'getCategoryAttributes',
    chamar: (a, id) => a.getCategoryAttributes(id),
    valido: 'MLB1234',
    caminho: '/categories/MLB1234/attributes',
  },
  {
    nome: 'getCategoryListingTypes',
    chamar: (a, id) => a.getCategoryListingTypes(id),
    valido: 'MLB1234',
    caminho: '/categories/MLB1234/listing_types',
  },
  {
    nome: 'getDomainTechnicalSpecs',
    chamar: (a, id) => a.getDomainTechnicalSpecs(id),
    valido: 'MLB-T_SHIRTS',
    caminho: '/domains/MLB-T_SHIRTS/technical_specs',
  },
  {
    nome: 'getGridTechnicalSpecs',
    chamar: (a, id) => a.getGridTechnicalSpecs(id, []),
    valido: 'MLB-T_SHIRTS',
    caminho: '/domains/MLB-T_SHIRTS/technical_specs?section=grids',
  },
  {
    nome: 'getSizeChart',
    chamar: (a, id) => a.getSizeChart(id),
    valido: '1594439',
    caminho: '/catalog/charts/1594439',
  },
  {
    nome: 'deleteSizeChart',
    chamar: (a, id) => a.deleteSizeChart(id),
    valido: '1594439',
    caminho: '/catalog/charts/1594439',
  },
  {
    nome: 'updateSizeChartName',
    chamar: (a, id) => a.updateSizeChartName(id, { MLB: 'Guia' }),
    valido: '1594439',
    caminho: '/catalog/charts/1594439',
  },
  {
    nome: 'addSizeChartRow',
    chamar: (a, id) => a.addSizeChartRow(id, {}),
    valido: '1594439',
    caminho: '/catalog/charts/1594439/rows',
  },
  {
    nome: 'updateSizeChartRow (chartId)',
    chamar: (a, id) => a.updateSizeChartRow(id, '123:4', {}),
    valido: '123',
    caminho: '/catalog/charts/123/rows/123:4',
  },
  {
    // A row id is `<chartId>:<n>` — the reason `:` is in the accepted set.
    nome: 'updateSizeChartRow (rowId)',
    chamar: (a, id) => a.updateSizeChartRow('123', id, {}),
    valido: '123:4',
    caminho: '/catalog/charts/123/rows/123:4',
  },
  {
    // The browser sends the domain with or without its site prefix.
    nome: 'getCatalogDomain',
    chamar: (a, id) => a.getCatalogDomain(id),
    valido: 'T_SHIRTS',
    caminho: '/catalog_domains/T_SHIRTS',
  },
  {
    nome: 'deleteQuestion',
    chamar: (a, id) => a.deleteQuestion(id),
    valido: 13000000001,
    caminho: '/questions/13000000001',
  },
  {
    nome: 'blockUserFromQuestions',
    chamar: (a, id) => a.blockUserFromQuestions(id, 987654321),
    valido: 123456789,
    caminho: '/users/123456789/questions_blacklist',
  },
  {
    nome: 'getQuestion',
    chamar: (a, id) => a.getQuestion(id),
    valido: 13000000001,
    caminho: '/questions/13000000001?api_version=4',
  },
  {
    nome: 'getClaim',
    chamar: (a, id) => a.getClaim(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678',
  },
  {
    nome: 'getClaimMessages',
    chamar: (a, id) => a.getClaimMessages(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/messages',
  },
  {
    nome: 'sendClaimMessage',
    chamar: (a, id) => a.sendClaimMessage(id, { receiverRole: 'complainant', message: 'oi' }),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/actions/send-message',
  },
  {
    nome: 'uploadClaimAttachment',
    chamar: (a, id) => a.uploadClaimAttachment(id, PNG),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/attachments',
  },
  {
    nome: 'openClaimDispute',
    chamar: (a, id) => a.openClaimDispute(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/actions/open-dispute',
  },
  {
    nome: 'refundClaim',
    chamar: (a, id) => a.refundClaim(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/expected-resolutions/refund',
  },
  {
    nome: 'allowClaimReturn',
    chamar: (a, id) => a.allowClaimReturn(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/expected-resolutions/allow-return',
  },
  {
    nome: 'getClaimPartialRefundOffers',
    chamar: (a, id) => a.getClaimPartialRefundOffers(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/partial-refund/available-offers',
  },
  {
    nome: 'partialRefundClaim',
    chamar: (a, id) => a.partialRefundClaim(id, 50),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/expected-resolutions/partial-refund',
  },
  {
    nome: 'getClaimExpectedResolutions',
    chamar: (a, id) => a.getClaimExpectedResolutions(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/expected-resolutions',
  },
  {
    nome: 'getClaimReason',
    chamar: (a, id) => a.getClaimReason(id),
    valido: 'PDD9939',
    caminho: '/post-purchase/v1/claims/reasons/PDD9939',
  },
  {
    // The file name is free text and stays ENCODED; only the claim id is held
    // to the segment check.
    nome: 'downloadClaimAttachment',
    chamar: (a, id) => a.downloadClaimAttachment(id, 'foto 1.jpg'),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/attachments/foto%201.jpg/download',
  },
  {
    nome: 'getClaimAffectsReputation',
    chamar: (a, id) => a.getClaimAffectsReputation(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/affects-reputation',
  },
  {
    nome: 'getClaimReturns',
    chamar: (a, id) => a.getClaimReturns(id),
    valido: 5412345678,
    caminho: '/post-purchase/v2/claims/5412345678/returns',
  },
  {
    nome: 'getClaimReturnCost',
    chamar: (a, id) => a.getClaimReturnCost(id),
    valido: 5412345678,
    caminho: '/post-purchase/v1/claims/5412345678/charges/return-cost',
  },
];

/**
 * Values that are not one path segment. The first five are the shapes a URL
 * parser would read as structure; the rest are the degenerate ones (empty,
 * blank, a non-finite or fractional number, and a number `String()` renders in
 * exponent form).
 */
const RECUSADOS: ReadonlyArray<[string, unknown]> = [
  ['pontos e fragmento', '../users/me#'],
  ['query', 'a?b='],
  ['barra', 'a/b'],
  ['pontos codificados', '%2e%2e'],
  ['barra invertida', '..\\x'],
  ['vazio', ''],
  ['espaço', 'MLB 1234'],
  ['ponto', 'MLB.1234'],
  ['quebra de linha', 'MLB1234\n'],
  ['NaN', Number.NaN],
  ['infinito', Number.POSITIVE_INFINITY],
  ['fração', 1.5],
  ['expoente', 1e21],
  ['null', null],
  ['undefined', undefined],
  ['objeto', { toString: () => 'MLB1234' }],
];

describe('identificadores no caminho — recusa antes da requisição', () => {
  describe.each(CASOS)('$nome', ({ chamar, opcional }) => {
    const recusados = opcional ? RECUSADOS.filter(([, valor]) => valor != null) : RECUSADOS;
    it.each(recusados)('recusa %s', async (_rotulo, valor) => {
      const fetchMock = vi.fn();
      const getAccessToken = vi.fn(async () => 'live-token');
      const api = createMercadoLivreApi(cfg(fetchMock, { getAccessToken }));

      // The refusal must REJECT. A synchronous throw would escape a caller that
      // only attaches `.catch(…)` to the returned promise.
      let pendente: Promise<unknown> | undefined;
      expect(() => {
        pendente = chamar(api, valor as never);
      }).not.toThrow();

      await expect(pendente).rejects.toBeInstanceOf(MercadoLivrePathParamError);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getAccessToken).not.toHaveBeenCalled();
    });
  });

  it('nomeia o parâmetro e nunca repete o valor recusado', async () => {
    const api = createMercadoLivreApi(cfg(vi.fn()));
    const err = await api.deleteSizeChart('../users/me#').then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MercadoLivrePathParamError);
    expect(err).toBeInstanceOf(MercadoLivreError);
    expect((err as MercadoLivrePathParamError).param).toBe('chartId');
    expect((err as MercadoLivrePathParamError).message).not.toContain('users');
    expect((err as MercadoLivrePathParamError).message).not.toContain('..');
  });

  it('getItemsByIds recusa a lista inteira quando UM id é inválido, sem ler nenhum', async () => {
    const fetchMock = vi.fn();
    const api = createMercadoLivreApi(cfg(fetchMock));
    await expect(api.getItemsByIds(['a/b', 'MLB1234'])).rejects.toBeInstanceOf(
      MercadoLivrePathParamError,
    );
    // The valid sibling is never requested either: one failure ends the read.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('identificadores no caminho — os formatos reais seguem passando', () => {
  it.each(CASOS)('$nome envia $caminho', async ({ chamar, valido, caminho }) => {
    // 404 for everything: the request is all this asserts, and a 404 is an
    // answer every method maps deterministically (an HTTP error, or `null` /
    // a per-entry 404 for the readers that treat "absent" as data).
    const fetchMock: FetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: 'not found' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const api = createMercadoLivreApi(cfg(fetchMock));

    const desfecho = await chamar(api, valido as never).then(
      () => null,
      (e: unknown) => e,
    );
    expect(desfecho === null || desfecho instanceof MercadoLivreHttpError).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.origin).toBe('https://api.mercadolibre.com');
    expect(url.pathname + url.search).toBe(caminho);
    expect(url.hash).toBe('');
  });
});

/**
 * One FREE-TEXT path parameter: a SKU, a file name, a message id. Its
 * characters are not restricted — the value is percent-encoded — so the only
 * refusals are the three values encoding leaves untouched.
 */
interface CasoCodificado {
  nome: string;
  chamar: (api: MercadoLivreApi, valor: string) => Promise<unknown>;
  /** Path before the encoded value. */
  antes: string;
  /** Path + query after it. */
  depois: string;
}

const FISCAL = {} as Parameters<MercadoLivreApi['updateFiscalInformation']>[1];

const CODIFICADOS: CasoCodificado[] = [
  {
    nome: 'downloadClaimAttachment (filename)',
    chamar: (a, v) => a.downloadClaimAttachment(5412345678, v),
    antes: '/post-purchase/v1/claims/5412345678/attachments/',
    depois: '/download',
  },
  {
    nome: 'downloadPostSaleAttachment',
    chamar: (a, v) => a.downloadPostSaleAttachment(v),
    antes: '/messages/attachments/',
    depois: '?tag=post_sale&site_id=MLB',
  },
  {
    nome: 'getUserProductFamilyDetail',
    chamar: (a, v) => a.getUserProductFamilyDetail(v),
    antes: '/user-products-families/',
    depois: '',
  },
  {
    nome: 'updateFiscalInformation (sku)',
    chamar: (a, v) => a.updateFiscalInformation(v, FISCAL),
    antes: '/items/fiscal_information/',
    depois: '',
  },
  {
    nome: 'getMessage',
    chamar: (a, v) => a.getMessage(v),
    antes: '/messages/',
    depois: '?tag=post_sale&mark_as_read=false',
  },
  {
    nome: 'getPackMessages (packId)',
    chamar: (a, v) => a.getPackMessages(v, '123456789'),
    antes: '/messages/packs/',
    depois: '/sellers/123456789?tag=post_sale&mark_as_read=false',
  },
  {
    nome: 'getPackMessages (sellerId)',
    chamar: (a, v) => a.getPackMessages('2000018143664980', v),
    antes: '/messages/packs/2000018143664980/sellers/',
    depois: '?tag=post_sale&mark_as_read=false',
  },
  {
    nome: 'sendPackMessage (packId)',
    chamar: (a, v) => a.sendPackMessage(v, '123456789', { text: 'oi', toUserId: 1 }),
    antes: '/messages/packs/',
    depois: '/sellers/123456789?tag=post_sale',
  },
  {
    nome: 'sendPackMessage (sellerId)',
    chamar: (a, v) => a.sendPackMessage('2000018143664980', v, { text: 'oi', toUserId: 1 }),
    antes: '/messages/packs/2000018143664980/sellers/',
    depois: '?tag=post_sale',
  },
];

/** What encoding cannot turn into a segment — plus the non-text values. */
const SEM_SEGMENTO: ReadonlyArray<[string, unknown]> = [
  ['vazio', ''],
  ['um ponto', '.'],
  ['dois pontos', '..'],
  ['null', null],
  ['undefined', undefined],
  ['número', 5412345678],
  ['objeto', { toString: () => 'MLB1' }],
];

/**
 * The near-miss half: everything else is sent, and stays ONE segment. The
 * right column is the literal the request must carry — written out, not
 * computed, so the test does not just restate the encoder.
 */
const SEGUE_PASSANDO: ReadonlyArray<[string, string]> = [
  ['MLB1234', 'MLB1234'],
  [
    '415460047_a96d8dea-38cd-4402-938e-80a1c134fc5d.jpg',
    '415460047_a96d8dea-38cd-4402-938e-80a1c134fc5d.jpg',
  ],
  // Three dots, and a dot beside other characters, are ordinary names.
  ['...', '...'],
  ['.a', '.a'],
  ['a..b', 'a..b'],
  // A percent sign is itself encoded, so this is a name and not a dot segment.
  ['%2e%2e', '%252e%252e'],
  ['.%2e', '.%252e'],
  ['a/b', 'a%2Fb'],
  ['../x', '..%2Fx'],
  ['..\\x', '..%5Cx'],
  ['KIT/2 #A?x', 'KIT%2F2%20%23A%3Fx'],
];

describe('texto livre no caminho — recusa só o que a codificação não resolve', () => {
  describe.each(CODIFICADOS)('$nome', ({ chamar }) => {
    it.each(SEM_SEGMENTO)('recusa %s', async (_rotulo, valor) => {
      const fetchMock: FetchMock = vi.fn();
      const getAccessToken = vi.fn(async () => 'live-token');
      const api = createMercadoLivreApi(cfg(fetchMock, { getAccessToken }));

      let pendente: Promise<unknown> | undefined;
      expect(() => {
        pendente = chamar(api, valor as string);
      }).not.toThrow();

      await expect(pendente).rejects.toBeInstanceOf(MercadoLivrePathParamError);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(getAccessToken).not.toHaveBeenCalled();
    });
  });

  it('nomeia o parâmetro', async () => {
    const api = createMercadoLivreApi(cfg(vi.fn()));
    const err = await api.updateFiscalInformation('..', FISCAL).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(MercadoLivrePathParamError);
    expect((err as MercadoLivrePathParamError).param).toBe('sku');
  });
});

describe('texto livre no caminho — todo o resto segue UM segmento', () => {
  describe.each(CODIFICADOS)('$nome', ({ chamar, antes, depois }) => {
    it.each(SEGUE_PASSANDO)('envia %s como %s', async (valor, codificado) => {
      const fetchMock: FetchMock = vi.fn(
        async () =>
          new Response(JSON.stringify({ message: 'not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
      );
      const api = createMercadoLivreApi(cfg(fetchMock));

      const desfecho = await chamar(api, valor).then(
        () => null,
        (e: unknown) => e,
      );
      expect(desfecho === null || desfecho instanceof MercadoLivreHttpError).toBe(true);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const url = new URL(String(fetchMock.mock.calls[0]![0]));
      expect(url.origin).toBe('https://api.mercadolibre.com');
      expect(url.pathname + url.search).toBe(antes + codificado + depois);
      expect(url.hash).toBe('');
    });
  });
});
