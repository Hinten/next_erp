/**
 * What an Amazon product type requires (master plan step 10): the wire contract of the two
 * read routes `apps/amazon` serves to `apps/web`, and the server-only document that keeps a
 * product type's schema between requests.
 *
 * - `GET /api/marketplace/amazon/definicao-produto` ({@link consultaDefinicaoAmazonSchema}):
 *   one product type's JSON schema for one conta and one parentage level, answered as
 *   {@link respostaDefinicaoAmazonSchema};
 * - `GET /api/marketplace/amazon/tipos-de-produto` ({@link consultaTiposAmazonSchema}): the
 *   product types Amazon suggests for a text, answered as {@link respostaTiposAmazonSchema}.
 *
 * Both answer {@link erroDefinicaoAmazonSchema} otherwise.
 *
 * The stored document ({@link definicaoAmazonGuardadaSchema}, collection `definicoesAmazon`) is
 * server-only: it is NOT in `ALL_DOMAINS`, so no rules block is generated and every client is
 * denied. It holds values of the seller (brands, shipping templates), which is why only the
 * server reads it. Its writer is `apps/amazon/lib/amazon/definicoes/armazemDefinicoes.ts`.
 *
 * The schema itself travels as an untyped JSON object: the keywords inside it are read by the
 * validator, never by this contract.
 */
import { z } from 'zod';

import { erroContaAmazonSchema } from './contaAmazon';
import { CONTA_ID_AMAZON_REGEX } from './notificacaoAmazon';
import { TIPO_PRODUTO_PRECO_AMAZON_REGEX } from './precoAmazon';

/* -------------------------------------------------------------------------- */
/*                                 the values                                 */
/* -------------------------------------------------------------------------- */

/** Whose schema is asked for (Amazon's `parentageLevel`): a standalone listing, a parent, a child. */
export const parentescoDefinicaoAmazonSchema = z.enum(['NONE', 'PARENT', 'CHILD']);
export type ParentescoDefinicaoAmazon = z.infer<typeof parentescoDefinicaoAmazonSchema>;

/** Named members of {@link parentescoDefinicaoAmazonSchema}. */
export const PARENTESCO_DEFINICAO_AMAZON = {
  nenhum: 'NONE',
  pai: 'PARENT',
  filho: 'CHILD',
} as const satisfies Record<string, ParentescoDefinicaoAmazon>;

/** The search text's bounds, in UTF-16 units, AFTER the trim. */
export const MIN_BUSCA_TIPOS_AMAZON = 2;
export const MAX_BUSCA_TIPOS_AMAZON = 200;

/* -------------------------------------------------------------------------- */
/*                                 the queries                                */
/* -------------------------------------------------------------------------- */

/**
 * The definition route's query, STRICTLY: an unknown key is refused, never ignored. A product
 * type uses the ONE grammar this package holds for it (`TIPO_PRODUTO_PRECO_AMAZON_REGEX`), never
 * a second copy; it holds no `.` and no `/`, so it is one segment of a document id.
 */
export const consultaDefinicaoAmazonSchema = z
  .object({
    integracaoId: z.string().regex(CONTA_ID_AMAZON_REGEX),
    tipo: z.string().regex(TIPO_PRODUTO_PRECO_AMAZON_REGEX),
    parentesco: parentescoDefinicaoAmazonSchema,
  })
  .strict();
export type ConsultaDefinicaoAmazon = z.infer<typeof consultaDefinicaoAmazonSchema>;

/** The search route's query, STRICTLY. The text is trimmed, then held to its bounds. */
export const consultaTiposAmazonSchema = z
  .object({
    integracaoId: z.string().regex(CONTA_ID_AMAZON_REGEX),
    busca: z.string().trim().min(MIN_BUSCA_TIPOS_AMAZON).max(MAX_BUSCA_TIPOS_AMAZON),
  })
  .strict();
export type ConsultaTiposAmazon = z.infer<typeof consultaTiposAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                 the answers                                */
/* -------------------------------------------------------------------------- */

/**
 * One of Amazon's property groups, for display: its id, its labels and the attribute names it
 * holds, in Amazon's order.
 */
export const grupoDefinicaoAmazonSchema = z.object({
  id: z.string(),
  titulo: z.string().nullable(),
  descricao: z.string().nullable(),
  atributos: z.array(z.string()),
});
export type GrupoDefinicaoAmazon = z.infer<typeof grupoDefinicaoAmazonSchema>;

/** A product type's JSON schema: an object, nothing inside it read here. */
export const esquemaDefinicaoAmazonSchema = z.record(z.string(), z.unknown());

/**
 * The definition route's 200. `grupos` is an ARRAY so Amazon's order survives.
 * `verificadoEmMs` is when Amazon last confirmed this schema (the clock BEFORE that request);
 * `desatualizada` is true when Amazon could not be asked now and an older copy answers.
 */
export const respostaDefinicaoAmazonSchema = z.object({
  productType: z.string(),
  displayName: z.string().nullable(),
  parentesco: parentescoDefinicaoAmazonSchema,
  versao: z.string().nullable(),
  checksum: z.string(),
  esquema: esquemaDefinicaoAmazonSchema,
  grupos: z.array(grupoDefinicaoAmazonSchema),
  verificadoEmMs: z.number().int(),
  desatualizada: z.boolean(),
});
export type RespostaDefinicaoAmazon = z.infer<typeof respostaDefinicaoAmazonSchema>;

/** The search route's 200, in Amazon's order. `nome` is Amazon's label, or the product type. */
export const respostaTiposAmazonSchema = z.object({
  tipos: z.array(z.object({ productType: z.string(), nome: z.string() })),
});
export type RespostaTiposAmazon = z.infer<typeof respostaTiposAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                  the codes                                 */
/* -------------------------------------------------------------------------- */

/**
 * The `code` of every error envelope the two routes answer that is NOT already in
 * `CODIGO_ERRO_AMAZON` (calls switched off with no stored copy reuse
 * `AMAZON_CHAMADAS_DESLIGADAS`).
 *
 * ⚠️ A SEVENTH closed set on purpose, never a widening of another: `apps/web` keeps an
 * exhaustive copy per set. Every value is unique across all seven (`vinculoAmazon.test.ts`).
 *
 * - `AMAZON_DEFINICAO_CONSULTA_INVALIDA` — 400: the query is not the route's strict shape.
 * - `AMAZON_DEFINICAO_EDITOR_DESLIGADO` — 503: the editor switch is not `on`; nothing was read.
 * - `AMAZON_DEFINICAO_TIPO_DESCONHECIDO` — 404: Amazon has no such product type.
 * - `AMAZON_DEFINICAO_AMAZON_INDISPONIVEL` — 503: Amazon could not answer now and no stored copy
 *   is recent enough, or Amazon refused the request (`motivo` `http`: never answered with a copy,
 *   and a retry gets the same refusal); `motivo` says which.
 * - `AMAZON_DEFINICAO_CONTA_INDISPONIVEL` — 503: the conta or its credential cannot be used, or
 *   Amazon refused the read (the listings role may be missing); `motivo` says which.
 */
export const codigoErroDefinicaoAmazonSchema = z.enum([
  'AMAZON_DEFINICAO_CONSULTA_INVALIDA',
  'AMAZON_DEFINICAO_EDITOR_DESLIGADO',
  'AMAZON_DEFINICAO_TIPO_DESCONHECIDO',
  'AMAZON_DEFINICAO_AMAZON_INDISPONIVEL',
  'AMAZON_DEFINICAO_CONTA_INDISPONIVEL',
]);
export type CodigoErroDefinicaoAmazon = z.infer<typeof codigoErroDefinicaoAmazonSchema>;

/** Named members of {@link codigoErroDefinicaoAmazonSchema}. */
export const CODIGO_ERRO_DEFINICAO_AMAZON = {
  CONSULTA_INVALIDA: 'AMAZON_DEFINICAO_CONSULTA_INVALIDA',
  EDITOR_DESLIGADO: 'AMAZON_DEFINICAO_EDITOR_DESLIGADO',
  TIPO_DESCONHECIDO: 'AMAZON_DEFINICAO_TIPO_DESCONHECIDO',
  AMAZON_INDISPONIVEL: 'AMAZON_DEFINICAO_AMAZON_INDISPONIVEL',
  CONTA_INDISPONIVEL: 'AMAZON_DEFINICAO_CONTA_INDISPONIVEL',
} as const satisfies Record<string, CodigoErroDefinicaoAmazon>;

/**
 * Why a 503 was answered, a closed backend slug:
 *
 * - `AMAZON_INDISPONIVEL`: `limite` (throttled), `transitorio` (a 5xx, the network, a deadline),
 *   `http` (another refusal), `resposta-ilegivel` (the answer did not read), `ocupado` (this
 *   instance already runs two schema downloads, or the definition route already builds four
 *   answers; ask again), and `esquema-<motivo>` for a failed schema
 *   download, one per motivo of the SP-API package's `AmazonDocumentoDefinicaoError`;
 * - `CONTA_INDISPONIVEL`: `conta-indisponivel` (absent, not connected, no usable credential,
 *   parked), `conta-inativa`, `auth-lwa` (the LWA exchange was refused), `auth-sp-api` (Amazon
 *   refused the read itself, after one forced refresh).
 */
export const motivoErroDefinicaoAmazonSchema = z.enum([
  'limite',
  'transitorio',
  'http',
  'resposta-ilegivel',
  'ocupado',
  'esquema-url-invalida',
  'esquema-expirado',
  'esquema-http',
  'esquema-grande-demais',
  'esquema-rede',
  'esquema-prazo',
  'esquema-json-invalido',
  'conta-indisponivel',
  'conta-inativa',
  'auth-lwa',
  'auth-sp-api',
]);
export type MotivoErroDefinicaoAmazon = z.infer<typeof motivoErroDefinicaoAmazonSchema>;

/** Named members of {@link motivoErroDefinicaoAmazonSchema}. */
export const MOTIVO_ERRO_DEFINICAO_AMAZON = {
  limite: 'limite',
  transitorio: 'transitorio',
  http: 'http',
  respostaIlegivel: 'resposta-ilegivel',
  ocupado: 'ocupado',
  esquemaUrlInvalida: 'esquema-url-invalida',
  esquemaExpirado: 'esquema-expirado',
  esquemaHttp: 'esquema-http',
  esquemaGrandeDemais: 'esquema-grande-demais',
  esquemaRede: 'esquema-rede',
  esquemaPrazo: 'esquema-prazo',
  esquemaJsonInvalido: 'esquema-json-invalido',
  contaIndisponivel: 'conta-indisponivel',
  contaInativa: 'conta-inativa',
  authLwa: 'auth-lwa',
  authSpApi: 'auth-sp-api',
} as const satisfies Record<string, MotivoErroDefinicaoAmazon>;

/**
 * Every non-2xx JSON body of the two routes: the conta routes' envelope plus `motivo`, a PLAIN
 * string, never the closed set above: `apps/amazon` deploys before `apps/web`, so the backend is
 * always the newer side (as `erroVinculoAmazonSchema`).
 */
export const erroDefinicaoAmazonSchema = erroContaAmazonSchema.extend({
  motivo: z.string().nullable().optional(),
});
export type ErroDefinicaoAmazon = z.infer<typeof erroDefinicaoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                              the stored document                           */
/* -------------------------------------------------------------------------- */

/**
 * The id of one stored schema: `<parentesco>.<productType>.<contaId>`. Neither of the first two
 * holds a `.`, so the id is unambiguous; a PARENT and a CHILD of one type are two documents, and
 * so are two contas of one type (each schema holds its seller's own values).
 */
export function idDefinicaoAmazon(
  parentesco: ParentescoDefinicaoAmazon,
  productType: string,
  contaId: string,
): string {
  return `${parentesco}.${productType}.${contaId}`;
}

/**
 * One stored schema, `definicoesAmazon/{id}` ({@link idDefinicaoAmazon}). Read by id only: no
 * index, no TTL.
 *
 * - `parametros` — the fixed request values the schema was read with, joined by `|` (built from
 *   the SP-API package's constants, never retyped). Another value reads as absent, so changing
 *   a constant needs no migration.
 * - `conteudo` — gzip of the compact JSON `{ esquema, grupos }`. `checksum` is Amazon's for the
 *   schema inside it, and the two are always written together.
 * - `bytesRecebidos` — the schema as downloaded; `bytesGuardados` — `conteudo`'s length.
 * - `buscadoEmMs` — when `conteudo` was downloaded; `verificadoEmMs` — the clock BEFORE the
 *   latest definition request that confirmed `checksum`.
 *
 * An unknown key is dropped on read, never refused.
 */
export const definicaoAmazonGuardadaSchema = z.object({
  contaId: z.string().regex(CONTA_ID_AMAZON_REGEX),
  productType: z.string().regex(TIPO_PRODUTO_PRECO_AMAZON_REGEX),
  parentesco: parentescoDefinicaoAmazonSchema,
  parametros: z.string().min(1),
  checksum: z.string().min(1),
  versao: z.string().nullable(),
  displayName: z.string().nullable(),
  conteudo: z.instanceof(Uint8Array),
  bytesRecebidos: z.number().int().nonnegative(),
  bytesGuardados: z.number().int().nonnegative(),
  buscadoEmMs: z.number().int(),
  verificadoEmMs: z.number().int(),
});
export type DefinicaoAmazonGuardada = z.infer<typeof definicaoAmazonGuardadaSchema>;

/** What `conteudo` holds once inflated and parsed. */
export const conteudoDefinicaoAmazonSchema = z.object({
  esquema: esquemaDefinicaoAmazonSchema,
  grupos: z.array(grupoDefinicaoAmazonSchema),
});
export type ConteudoDefinicaoAmazon = z.infer<typeof conteudoDefinicaoAmazonSchema>;
