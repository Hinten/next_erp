import { afterEach, describe, expect, it, vi } from 'vitest';

import { criarClienteSpApi, type OpcoesClienteSpApi } from '../src/client';
import { AmazonConfigError, AmazonSchemaError } from '../src/errors';
import { criarClienteEscritaSpApi } from '../src/escrita';
import {
  criarRelatorioDevolucoesAmazon,
  lerDocumentoRelatorioAmazon,
  lerRelatorioAmazon,
  lerRelatorioDevolucoesAmazon,
} from '../src/relatorios';
import {
  ACCESS_TOKEN,
  falha,
  json,
  mockFetch,
  requisicao,
  USER_AGENT,
  verificarFormaDasRequisicoesSpApi,
} from './_helpers/mockFetch';

afterEach(verificarFormaDasRequisicoesSpApi);

const opcoes = (fetch: typeof globalThis.fetch): OpcoesClienteSpApi => ({
  obterCredencial: vi.fn(() => ({ accessToken: ACCESS_TOKEN, ref: 'ref-A' })),
  userAgent: USER_AGENT,
  fetch,
});

const HOST = 'https://sellingpartnerapi-na.amazon.com';

describe('the three operations', () => {
  it('★ createReport: the returns report of the BR store, over exactly the window given', async () => {
    const f = mockFetch(() => json({ reportId: '900001' }, 202));
    const r = await criarRelatorioDevolucoesAmazon(criarClienteEscritaSpApi(opcoes(f)), {
      desde: '2027-01-01T00:00:00.000Z',
      ate: '2027-01-15T00:00:00.000Z',
    });
    expect(r.dados.reportId).toBe('900001');
    const { url, init } = requisicao(f);
    expect(String(url)).toBe(`${HOST}/reports/2021-06-30/reports`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      reportType: 'GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE',
      marketplaceIds: ['A2Q3Y263D00KWC'],
      dataStartTime: '2027-01-01T00:00:00.000Z',
      dataEndTime: '2027-01-15T00:00:00.000Z',
    });
  });

  it('getReport and getReportDocument: one GET each, on the id', async () => {
    const f1 = mockFetch(() => json({ processingStatus: 'DONE', reportDocumentId: 'doc-1' }));
    const r = await lerRelatorioAmazon(criarClienteSpApi(opcoes(f1)), '900001');
    expect(r.dados).toMatchObject({ processingStatus: 'DONE', reportDocumentId: 'doc-1' });
    expect(String(requisicao(f1).url)).toBe(`${HOST}/reports/2021-06-30/reports/900001`);

    const f2 = mockFetch(() => json({ url: 'https://x.s3.amazonaws.com/a' }));
    await lerDocumentoRelatorioAmazon(criarClienteSpApi(opcoes(f2)), 'amzn1.spdoc.1.4.na.x');
    expect(String(requisicao(f2).url)).toBe(
      `${HOST}/reports/2021-06-30/documents/amzn1.spdoc.1.4.na.x`,
    );
  });

  it('an id that is not one path segment is refused before anything is sent', async () => {
    const f = mockFetch(() => json({}));
    const c = criarClienteSpApi(opcoes(f));
    for (const id of ['', '../x', 'a/b']) {
      expect(await falha(lerRelatorioAmazon(c, id)), id).toBeInstanceOf(AmazonConfigError);
      expect(await falha(lerDocumentoRelatorioAmazon(c, id)), id).toBeInstanceOf(AmazonConfigError);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('an answer without the status is a schema error, never a cast', async () => {
    const f = mockFetch(() => json({ reportId: '900001' }));
    expect(await falha(lerRelatorioAmazon(criarClienteSpApi(opcoes(f)), '900001'))).toBeInstanceOf(
      AmazonSchemaError,
    );
  });
});

describe('lerRelatorioDevolucoesAmazon', () => {
  const INGLES = 'Order ID\tOrder date\tAmazon RMA ID\tReturn carrier\tTracking ID\tItem Name';
  const LINHA = '700-0000001-0000001\t01-Jan-2027\tDTESTE000001\tCORREIOS\tXX000000001BR\tCamisa';
  const ESPERADA = {
    orderId: '700-0000001-0000001',
    rastreio: 'XX000000001BR',
    rma: 'DTESTE000001',
  };

  it('★ reads the three ids by column NAME, and nothing else of the row', () => {
    expect(lerRelatorioDevolucoesAmazon(`${INGLES}\n${LINHA}\n`)).toEqual([ESPERADA]);
    // The same cells in another order.
    expect(
      lerRelatorioDevolucoesAmazon(
        'Tracking ID\tAmazon RMA ID\tOrder ID\nXX000000001BR\tDTESTE000001\t700-0000001-0000001',
      ),
    ).toEqual([ESPERADA]);
  });

  it('accepts a BOM, CRLF, quoted cells, blank lines and the Portuguese names', () => {
    expect(
      lerRelatorioDevolucoesAmazon(
        '\uFEFFID do pedido\tID do código de barras de devolução da Amazon\tID de rastreamento\r\n' +
          '"700-0000001-0000001"\t DTESTE000001 \t"XX000000001BR"\r\n\r\n',
      ),
    ).toEqual([ESPERADA]);
  });

  it('a short row reads its missing cells as blank', () => {
    expect(lerRelatorioDevolucoesAmazon(`${INGLES}\n700-0000001-0000001`)).toEqual([
      { orderId: '700-0000001-0000001', rastreio: '', rma: '' },
    ]);
  });

  it('★ NEAR-MISS: a look-alike column is not the tracking column, and a header alone is zero rows', () => {
    for (const cabecalho of [
      'Order ID\tMerchant RMA ID\tReturn carrier',
      'Order ID\tOutbound Tracking ID',
      'Order Item ID\tTracking ID',
      '',
      '<html>erro</html>',
    ]) {
      expect(lerRelatorioDevolucoesAmazon(`${cabecalho}\na\tb`), cabecalho).toBeNull();
    }
    expect(lerRelatorioDevolucoesAmazon(INGLES)).toEqual([]);
    // Without the RMA column the rows still read.
    expect(lerRelatorioDevolucoesAmazon('Order ID\tTracking ID\nA\tB')).toEqual([
      { orderId: 'A', rastreio: 'B', rma: '' },
    ]);
  });
});
