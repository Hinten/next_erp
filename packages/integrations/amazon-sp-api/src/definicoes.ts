/**
 * Product Type Definitions v2020-09-01 (`definitionsProductTypes_2020-09-01.json`):
 * the two reads of master plan step 10, both through the READ client.
 *
 * - `searchDefinitionsProductTypes` — `GET /definitions/2020-09-01/productTypes`:
 *   {@link buscarTiposProdutoAmazon}, the product types Amazon suggests for a
 *   text. 5 requests per second, burst 10.
 * - `getDefinitionsProductType` — `GET /definitions/2020-09-01/productTypes/{productType}`:
 *   {@link lerDefinicaoProdutoAmazon}, one product type's definition. 5 requests
 *   per second, burst 10.
 *
 * The definition answer does not hold the product type's JSON schema: it holds a
 * pre-signed LINK to it, with a checksum. The download is not an SP-API call and
 * lives in `documentoDefinicao.ts`, with no credential and no observer event.
 *
 * Written from the model and its own sandbox examples, never from a live call
 * (D11).
 *
 * ## Every query is built from NAMED keys
 *
 * - The search sends the trimmed text as `itemName`, and never `keywords`: the
 *   model says the two cannot be used together. `locale` (the display names) and
 *   `searchLocale` (the text) are both `pt_BR`.
 * - ⚠️ An empty or blank text is refused (`AmazonConfigError('definicao')`,
 *   nothing sent): a search with no text is a request for every product type.
 * - The definition sends the five fixed keys of {@link PARAMETROS_DEFINICAO}, the
 *   `sellerId` and the `parentageLevel`. The `sellerId` is required here although
 *   the model makes it optional: without it the schema has none of the seller's
 *   own values (brands, shipping templates).
 * - `parentageLevel` is always sent, from the closed {@link PARENTESCO_DEFINICAO}:
 *   Amazon then resolves the variation conditions, and answers a different
 *   schema for a parent, for a child and for a standalone listing.
 * - The product type is held to `TIPO_PRODUTO_LISTING_REGEX` (`listings.ts`), so
 *   it is one plain path segment.
 *
 * ## What is required, and what is tolerated
 *
 * - **Required**, else the client's `AmazonSchemaError`: the search's
 *   `productTypes` list (an answer without it is not "nothing found"), and the
 *   definition's `productType`, `schema.link.resource` and `schema.checksum`.
 *   The answered `productType` must also be EXACTLY the one asked for: a
 *   definition of another type would check the wrong attributes.
 * - **Tolerated**: what is only shown to a person. A display name, a version or
 *   a property group's text that is absent or unreadable is `null`, a missing or
 *   unreadable `propertyGroups` is `{}`, an unreadable group is an empty one, and
 *   a property name that is not text is dropped. A schema must not become
 *   unusable over a label.
 * - A search row whose `name` is outside `TIPO_PRODUTO_LISTING_REGEX` is dropped:
 *   its definition could not be asked for. ⚠️ A list with rows but not ONE usable
 *   row is an `AmazonSchemaError`: that is a changed format, not "nothing found".
 * - The `checksum` is an opaque string, compared for equality only, so it is kept
 *   exactly as answered: Base64 is case-sensitive. No number is read.
 * - ⚠️ Unknown keys are DROPPED, unlike the other modules of this package. The
 *   definition answer has a second pre-signed link (`metaSchema.link.resource`)
 *   that nothing reads, and a caller compares the property groups to see a change.
 *
 * ⚠️ Like every SP-API 2xx body outside the Tokens API, the definition answer
 * reaches the observer event's `corpo`, link included. The app's logger keeps no
 * value of a path it has no table for, and that is what keeps the link out of a
 * log line.
 */
import { z } from 'zod';

import { MARKETPLACE_ID_BR, type RespostaSpApi, type SpApiLeituraClient } from './client';
import { AmazonConfigError } from './errors';
import { TIPO_PRODUTO_LISTING_REGEX } from './listings';

/** The model's `operationId`s, each call's label on the observer's event. */
export const OPERACAO_BUSCAR_TIPOS_PRODUTO = 'searchDefinitionsProductTypes';
export const OPERACAO_LER_DEFINICAO_PRODUTO = 'getDefinitionsProductType';

/** The product types path (the search); a definition appends the product type. */
export const CAMINHO_TIPOS_PRODUTO = '/definitions/2020-09-01/productTypes';

/** The locale of the labels Amazon answers, and of the text a search sends. */
export const LOCALIDADE_DEFINICOES = 'pt_BR';

/**
 * What EVERY definition read asks for: the live version of the full listing
 * requirements, in Brazil, with `pt_BR` labels. ⚠️ A caller that stores a
 * definition builds its key from these values, never from a copy of them: another
 * value here is another schema.
 */
export const PARAMETROS_DEFINICAO = {
  marketplaceIds: MARKETPLACE_ID_BR,
  productTypeVersion: 'LATEST',
  requirements: 'LISTING',
  requirementsEnforced: 'ENFORCED',
  locale: LOCALIDADE_DEFINICOES,
} as const satisfies Record<string, string>;

/** Whose schema a definition read asks for (`parentageLevel`). */
export const PARENTESCO_DEFINICAO = {
  /** A listing with no variation. */
  nenhum: 'NONE',
  /** The parent of a variation family. */
  pai: 'PARENT',
  /** A child of a variation family. */
  filho: 'CHILD',
} as const satisfies Record<string, string>;

/** One `parentageLevel` this module sends: a closed set, from the constant above. */
export type ParentescoDefinicao = (typeof PARENTESCO_DEFINICAO)[keyof typeof PARENTESCO_DEFINICAO];

const PARENTESCOS: readonly string[] = Object.values(PARENTESCO_DEFINICAO);

/* -------------------------------------------------------------------------- */
/*                                 The schemas                                */
/* -------------------------------------------------------------------------- */

/** A text that is only shown to a person: absent or not a text is `null`. */
const textoDeExibicao = () => z.string().nullable().catch(null);

/** One search row (`ProductType`), only what is read. */
const tipoProdutoAmazonSchema = z.object({
  name: z.string().regex(TIPO_PRODUTO_LISTING_REGEX),
  displayName: textoDeExibicao(),
});

export type TipoProdutoAmazon = z.infer<typeof tipoProdutoAmazonSchema>;

/**
 * `ProductTypeList`: the rows in Amazon's order, without those that have no usable
 * `name`. Rows of which none is usable are refused (module header).
 */
export const buscaTiposProdutoAmazonSchema = z.object({
  productTypes: z.array(z.unknown()).transform((linhas, ctx) => {
    const tipos = linhas.flatMap((linha): TipoProdutoAmazon[] => {
      const lida = tipoProdutoAmazonSchema.safeParse(linha);
      return lida.success ? [lida.data] : [];
    });
    if (linhas.length > 0 && tipos.length === 0) {
      ctx.addIssue({ code: 'custom', message: 'nenhuma linha utilizável' });
    }
    return tipos;
  }),
});

export type BuscaTiposProdutoAmazon = z.infer<typeof buscaTiposProdutoAmazonSchema>;

/** One `PropertyGroup`: Amazon's own grouping of the schema's properties, for display. */
const grupoPropriedadesAmazonSchema = z.object({
  title: textoDeExibicao(),
  description: textoDeExibicao(),
  propertyNames: z
    .array(z.unknown())
    .transform((nomes) => nomes.filter((nome) => typeof nome === 'string'))
    .catch(() => []),
});

export type GrupoPropriedadesAmazon = z.infer<typeof grupoPropriedadesAmazonSchema>;

/**
 * `ProductTypeDefinition` (module header). ⚠️ `schema.link.resource` is a bearer
 * link to a document with the seller's own values: download it at once, never
 * store it, log it or hand it to a browser.
 */
export const definicaoProdutoAmazonSchema = z.object({
  productType: z.string(),
  schema: z.object({
    link: z.object({ resource: z.string().min(1) }),
    checksum: z.string().min(1),
  }),
  displayName: textoDeExibicao(),
  productTypeVersion: z.object({ version: z.string() }).nullable().catch(null),
  propertyGroups: z
    .record(
      z.string(),
      grupoPropriedadesAmazonSchema.catch(() => ({
        title: null,
        description: null,
        propertyNames: [],
      })),
    )
    .catch(() => ({})),
});

export type DefinicaoProdutoAmazon = z.infer<typeof definicaoProdutoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                 The helpers                                */
/* -------------------------------------------------------------------------- */

/** The text as given, or `AmazonConfigError('definicao')` when it is empty or blank. */
function exigirTexto(valor: unknown, operacao: string): string {
  if (typeof valor !== 'string' || valor.trim() === '') {
    throw new AmazonConfigError('definicao', { operacao, refCredencial: null });
  }
  return valor;
}

/** What one `searchDefinitionsProductTypes` sends. */
export interface EntradaBuscaTiposProduto {
  /** A product's title, or any text a person typed. Sent trimmed; never empty. */
  readonly busca: string;
}

/**
 * `searchDefinitionsProductTypes` of ONE text, through the read client: the
 * product types Amazon suggests for it, in Amazon's order. An empty or blank
 * text is `AmazonConfigError('definicao')`, before anything is read or sent.
 */
export async function buscarTiposProdutoAmazon(
  leitor: SpApiLeituraClient,
  entrada: EntradaBuscaTiposProduto,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<BuscaTiposProdutoAmazon>> {
  const operacao = OPERACAO_BUSCAR_TIPOS_PRODUTO;
  const itemName = exigirTexto(entrada.busca, operacao).trim();
  return leitor.get({
    operacao,
    caminho: CAMINHO_TIPOS_PRODUTO,
    query: {
      marketplaceIds: MARKETPLACE_ID_BR,
      locale: LOCALIDADE_DEFINICOES,
      searchLocale: LOCALIDADE_DEFINICOES,
      itemName,
    },
    schema: buscaTiposProdutoAmazonSchema,
    sinal,
  });
}

/** What one `getDefinitionsProductType` reads. */
export interface EntradaDefinicaoProduto {
  /** The product type, under `TIPO_PRODUTO_LISTING_REGEX` (`listings.ts`). */
  readonly tipoProduto: string;
  /** Whose schema to ask for, from {@link PARENTESCO_DEFINICAO}. */
  readonly parentesco: ParentescoDefinicao;
  /** The seller whose own values fill the schema; never empty. */
  readonly sellerId: string;
}

/**
 * `getDefinitionsProductType` of ONE product type, through the read client: the
 * {@link PARAMETROS_DEFINICAO}, for one seller and one parentage level. Checked
 * before anything is read or sent: the product type
 * (`AmazonConfigError('tipo-produto')`), then the `sellerId` (`'definicao'`); a
 * `parentesco` outside {@link PARENTESCO_DEFINICAO} is a wiring bug, a
 * `TypeError`. An answer for another product type is the client's
 * `AmazonSchemaError`.
 */
export async function lerDefinicaoProdutoAmazon(
  leitor: SpApiLeituraClient,
  entrada: EntradaDefinicaoProduto,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<DefinicaoProdutoAmazon>> {
  const operacao = OPERACAO_LER_DEFINICAO_PRODUTO;
  const { tipoProduto, parentesco } = entrada;
  if (typeof tipoProduto !== 'string' || !TIPO_PRODUTO_LISTING_REGEX.test(tipoProduto)) {
    throw new AmazonConfigError('tipo-produto', { operacao, refCredencial: null });
  }
  const sellerId = exigirTexto(entrada.sellerId, operacao);
  if (!PARENTESCOS.includes(parentesco)) {
    throw new TypeError('definicoes: parentesco desconhecido; nada foi enviado.');
  }
  return leitor.get({
    operacao,
    caminho: `${CAMINHO_TIPOS_PRODUTO}/${tipoProduto}`,
    query: { ...PARAMETROS_DEFINICAO, sellerId, parentageLevel: parentesco },
    schema: definicaoProdutoAmazonSchema.refine((d) => d.productType === tipoProduto, {
      path: ['productType'],
    }),
    sinal,
  });
}
