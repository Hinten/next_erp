/**
 * Reports v2021-06-30 (`reports_2021-06-30.json`) for ONE report type, the
 * seller-fulfilled returns: `GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE`. The three
 * SP-API operations of one report and the parser of its text.
 *
 * - `createReport` — `POST /reports/2021-06-30/reports`, through the WRITE client:
 *   {@link criarRelatorioDevolucoesAmazon}. It asks Amazon to BUILD a report and
 *   changes nothing of the seller's. 0.0167 requests per second, burst 15.
 * - `getReport` — `GET /reports/2021-06-30/reports/{reportId}`: {@link lerRelatorioAmazon}.
 * - `getReportDocument` — `GET /reports/2021-06-30/documents/{reportDocumentId}`:
 *   {@link lerDocumentoRelatorioAmazon} (a pre-signed download URL, valid 5 minutes).
 *   The download itself is `baixarTextoRelatorioAmazon` (`documentosFeed.ts`).
 *
 * ## Why the report and not `listReturns`
 *
 * External Fulfillment's `listReturns` has a `reverseTrackingInfo`, but for a
 * Brazilian Easy Ship seller it answers 200 with ZERO returns, while this report
 * carries the order id and the return label's tracking code of every one (measured on
 * the production conta, 2026-12-29).
 *
 * ## The text
 *
 * Tab-delimited, one row per returned ITEM (two rows may share an order and a code).
 * The API answers ENGLISH column names, in windows-1252; Seller Central's own download
 * of the same report has them in Portuguese. {@link lerRelatorioDevolucoesAmazon} finds
 * its columns by name, never by position, and answers `null` when one it needs is not
 * there: a renamed column must be seen, not read as "no returns".
 *
 * ⚠️ The file also holds product names, values and the customer's reason. The parser
 * returns the three ids the ERP searches by, and nothing else leaves it.
 */
import { z } from 'zod';

import {
  MARKETPLACE_ID_BR,
  type RespostaSpApi,
  segmentoDeCaminho,
  type SpApiLeituraClient,
} from './client';
import { AmazonConfigError } from './errors';
import type { SpApiEscritaClient } from './escrita';

export const OPERACAO_CRIAR_RELATORIO = 'createReport';
export const OPERACAO_LER_RELATORIO = 'getReport';
export const OPERACAO_LER_DOCUMENTO_RELATORIO = 'getReportDocument';

export const CAMINHO_RELATORIOS = '/reports/2021-06-30/reports';
export const CAMINHO_DOCUMENTOS_RELATORIO = '/reports/2021-06-30/documents';

export const TIPO_RELATORIO_DEVOLUCOES = 'GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE';

/** The longest window one returns report covers. */
export const MAX_DIAS_RELATORIO_DEVOLUCOES = 60;

/** `processingStatus`. The wire stays an open string: an unknown one is the caller's to report. */
export const STATUS_RELATORIO_AMAZON = {
  naFila: 'IN_QUEUE',
  emAndamento: 'IN_PROGRESS',
  concluido: 'DONE',
  /** Cancelled, OR there was no data in the window: Amazon answers the same for both. */
  cancelado: 'CANCELLED',
  falhou: 'FATAL',
} as const;

export const relatorioCriadoSchema = z.object({ reportId: z.string().min(1) }).passthrough();
export type RelatorioCriado = z.infer<typeof relatorioCriadoSchema>;

export const relatorioAmazonSchema = z
  .object({
    processingStatus: z.string().min(1),
    /** Present once the report is `DONE`. */
    reportDocumentId: z.string().min(1).nullish(),
  })
  .passthrough();
export type RelatorioAmazon = z.infer<typeof relatorioAmazonSchema>;

export const documentoRelatorioSchema = z
  .object({ url: z.string().min(1), compressionAlgorithm: z.string().nullish() })
  .passthrough();
export type DocumentoRelatorio = z.infer<typeof documentoRelatorioSchema>;

/** The report's window, ISO-8601 instants. */
export interface JanelaRelatorioDevolucoes {
  readonly desde: string;
  readonly ate: string;
}

/** `createReport` of the returns report, for the BR store, through the write client. */
export async function criarRelatorioDevolucoesAmazon(
  escritor: SpApiEscritaClient,
  janela: JanelaRelatorioDevolucoes,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<RelatorioCriado>> {
  return escritor.post({
    operacao: OPERACAO_CRIAR_RELATORIO,
    caminho: CAMINHO_RELATORIOS,
    corpo: JSON.stringify({
      reportType: TIPO_RELATORIO_DEVOLUCOES,
      marketplaceIds: [MARKETPLACE_ID_BR],
      dataStartTime: janela.desde,
      dataEndTime: janela.ate,
    }),
    schema: relatorioCriadoSchema,
    sinal,
  });
}

/** The id as one path segment, or `AmazonConfigError('caminho')` with nothing sent. */
function segmentoOuRecusa(id: string, operacao: string): string {
  const segmento = segmentoDeCaminho(id);
  if (segmento === null) {
    throw new AmazonConfigError('caminho', { operacao, refCredencial: null });
  }
  return segmento;
}

/** `getReport`, through the read client. */
export async function lerRelatorioAmazon(
  leitor: SpApiLeituraClient,
  reportId: string,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<RelatorioAmazon>> {
  return leitor.get({
    operacao: OPERACAO_LER_RELATORIO,
    caminho: `${CAMINHO_RELATORIOS}/${segmentoOuRecusa(reportId, OPERACAO_LER_RELATORIO)}`,
    schema: relatorioAmazonSchema,
    sinal,
  });
}

/** `getReportDocument`, through the read client. ⚠️ Its `url` is a bearer link. */
export async function lerDocumentoRelatorioAmazon(
  leitor: SpApiLeituraClient,
  reportDocumentId: string,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<DocumentoRelatorio>> {
  const segmento = segmentoOuRecusa(reportDocumentId, OPERACAO_LER_DOCUMENTO_RELATORIO);
  return leitor.get({
    operacao: OPERACAO_LER_DOCUMENTO_RELATORIO,
    caminho: `${CAMINHO_DOCUMENTOS_RELATORIO}/${segmento}`,
    schema: documentoRelatorioSchema,
    sinal,
  });
}

/** One row of the returns report: the ids, trimmed, `''` when the cell is blank. */
export interface LinhaDevolucaoAmazon {
  readonly orderId: string;
  /** The tracking code of the RETURN shipment, never the outbound one. */
  readonly rastreio: string;
  readonly rma: string;
}

/** Both spellings of each column: the API's, and Seller Central's Brazilian download. */
const COLUNAS = {
  orderId: ['order id', 'id do pedido'],
  rastreio: ['tracking id', 'id de rastreamento'],
  rma: ['amazon rma id', 'id do código de barras de devolução da amazon'],
} as const;

/**
 * The rows of a returns report, or `null` when the text has no order id or no tracking
 * column (module header). The RMA column is optional: without it every `rma` is `''`.
 */
export function lerRelatorioDevolucoesAmazon(texto: string): LinhaDevolucaoAmazon[] | null {
  const [cabecalho, ...linhas] = texto
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((linha) => linha.trim() !== '')
    .map((linha) =>
      linha.split('\t').map((c) =>
        c
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .trim(),
      ),
    );
  const nomes = (cabecalho ?? []).map((nome) => nome.toLowerCase());
  const indice = (aceitos: readonly string[]): number =>
    nomes.findIndex((nome) => aceitos.includes(nome));
  const iPedido = indice(COLUNAS.orderId);
  const iRastreio = indice(COLUNAS.rastreio);
  const iRma = indice(COLUNAS.rma);
  if (iPedido < 0 || iRastreio < 0) return null;
  return linhas.map((c) => ({
    orderId: c[iPedido] ?? '',
    rastreio: c[iRastreio] ?? '',
    rma: c[iRma] ?? '',
  }));
}
