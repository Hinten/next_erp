/**
 * What Amazon has NOW for 1 to {@link MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON} SKUs of one conta (master
 * plan step 11): the wire contract of `POST /api/marketplace/amazon/anuncios-ao-vivo`, from
 * `apps/amazon` to the listing editor of `apps/web`. The route comes in the next PR, and it has no
 * web caller yet. The body is {@link corpoAnunciosAoVivoAmazonSchema}, the 200
 * {@link respostaAnunciosAoVivoAmazonSchema}, a coded error {@link erroAnunciosAoVivoAmazonSchema}.
 * Not a collection.
 *
 * ## Read `estado` first: what an empty value means
 *
 * | `estado` | `atributos: null` | A name missing from `atributos` |
 * | --- | --- | --- |
 * | `listado` | Amazon sent none that can be read: the row cannot be edited | Amazon has no value for it |
 * | `incompleto` | the same | the submission holds no value for it |
 * | `ausente` | Amazon has no listing of this SKU | |
 * | `nao-lido` | NOT KNOWN: the edit is closed | |
 *
 * An `estado` this package does not name is read as `nao-lido`: `apps/amazon` deploys before
 * `apps/web`, so `estado` and `motivo` are plain strings here, beside their closed sets.
 *
 * ⚠️ A `nao-lido` row never reaches the form as "no live value": there that means "not on Amazon
 * yet", and every field Amazon locks after the creation would open.
 *
 * ## The other fields
 *
 * - `motivo`: only of a `nao-lido` row. `sem-caminho` and `nao-confirmado` are about that SKU; any
 *   other says why the READ stopped, not what is wrong with the SKU
 *   ({@link MOTIVO_ANUNCIOS_AO_VIVO_AMAZON}).
 * - `tipoProduto`: the FORM's product type, what the seller submitted, else the summary's, and never
 *   `PRODUCT` (Amazon's root type). On a row that was read, `null` means "not known which form",
 *   never "none". It can differ from the link doc's `productType`, which is the summary's.
 * - `status`: Amazon's words, a set: `BUYABLE` = a shopper can buy it, `DISCOVERABLE` = a shopper
 *   can see it. Without `BUYABLE` (an empty set included) it is not for sale now, which does not
 *   prove that the seller paused it.
 * - `atributos`: raw and whole, every language and store. What the SELLER sent last, not always
 *   what the shopper sees, and names outside the product type's schema are possible.
 * - `problemas`: Amazon's own issues, raw. `null` = not read, or Amazon sent no list. `[]` = none
 *   now, which does not prove a healthy listing.
 * - `relacao`: the variation family Amazon FORMED. `null` = Amazon sent nothing for our store. An
 *   empty one is not "alone": a parent whose children did not join, and a child that did not join,
 *   look the same. What the listing ASKED for is in `atributos`.
 * - `imagem`: only to show. It can be a sibling's photo for a while, so never compare or store it.
 *
 * An `ausente` or `nao-lido` row has only its `sku`, `estado` and `motivo`; `status` is empty and
 * the rest `null`. The rows are one per SKU asked: join them by `sku`, never by position.
 */
import { z } from 'zod';

import { erroContaAmazonSchema } from './contaAmazon';
import { CONTA_ID_AMAZON_REGEX } from './notificacaoAmazon';
import { amazonIssueWireSchema } from './produto/collection/amazonLink';
import { MAX_UNIDADES_SKU_VINCULO_AMAZON } from './vinculoAmazon';

/* -------------------------------------------------------------------------- */
/*                                  the body                                  */
/* -------------------------------------------------------------------------- */

/** The most SKUs of one request: one page of Amazon's listings search (a test of `apps/amazon` pins it). */
export const MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON = 20;

/**
 * The body, STRICTLY: an extra key, a 21st SKU or a SKU asked twice is refused, never dropped,
 * so "one row per SKU asked" holds. A SKU is its exact bytes: `a` and `A` are two, and a space at
 * an end is kept (an order line's link may hold one, and it must not refuse the other SKUs).
 */
export const corpoAnunciosAoVivoAmazonSchema = z
  .object({
    integracaoId: z.string().regex(CONTA_ID_AMAZON_REGEX),
    skus: z
      .array(z.string().min(1).max(MAX_UNIDADES_SKU_VINCULO_AMAZON))
      .min(1)
      .max(MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON)
      .refine((skus) => new Set(skus).size === skus.length, { message: 'há um SKU repetido' }),
  })
  .strict();
export type CorpoAnunciosAoVivoAmazon = z.infer<typeof corpoAnunciosAoVivoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                 the answer                                 */
/* -------------------------------------------------------------------------- */

/**
 * What the read says of one SKU:
 *
 * - `listado` — on Amazon, with a summary for our store;
 * - `incompleto` — on Amazon with NO summary for our store: a submission that failed, or one
 *   Amazon is still processing;
 * - `ausente` — Amazon answered that it has no such SKU;
 * - `nao-lido` — we do not know. Never "not on Amazon".
 */
export const estadoAnuncioAoVivoAmazonSchema = z.enum([
  'listado',
  'incompleto',
  'ausente',
  'nao-lido',
]);
export type EstadoAnuncioAoVivoAmazon = z.infer<typeof estadoAnuncioAoVivoAmazonSchema>;

/** Named members of {@link estadoAnuncioAoVivoAmazonSchema}: code names a member, never a slug. */
export const ESTADO_ANUNCIO_AO_VIVO_AMAZON = {
  listado: 'listado',
  incompleto: 'incompleto',
  ausente: 'ausente',
  naoLido: 'nao-lido',
} as const satisfies Record<string, EstadoAnuncioAoVivoAmazon>;

/** One SKU's row (module header). */
export const anuncioAoVivoAmazonSchema = z.object({
  /** The exact text asked. */
  sku: z.string(),
  estado: z.string(),
  motivo: z.string().nullable(),
  asin: z.string().nullable(),
  tipoProduto: z.string().nullable(),
  titulo: z.string().nullable(),
  status: z.array(z.string()),
  atributos: z.record(z.string(), z.unknown()).nullable(),
  problemas: z.array(amazonIssueWireSchema).nullable(),
  relacao: z
    .object({
      pais: z.array(z.string()),
      temas: z.array(z.string()),
      /** How many children. */
      filhos: z.number().int(),
    })
    .nullable(),
  imagem: z
    .object({
      url: z.string(),
      largura: z.number().nullable(),
      altura: z.number().nullable(),
    })
    .nullable(),
});
/** The row as `apps/web` reads it: an issue's missing name is `null`. */
export type AnuncioAoVivoAmazon = z.infer<typeof anuncioAoVivoAmazonSchema>;
/** The row as `apps/amazon` builds it: Amazon's issue as it came, never rebuilt and never parsed. */
export type AnuncioAoVivoAmazonEnviado = z.input<typeof anuncioAoVivoAmazonSchema>;

/** The 200. `lidoEmMs` is the clock BEFORE the first listing call. */
export const respostaAnunciosAoVivoAmazonSchema = z.object({
  lidoEmMs: z.number().int(),
  anuncios: z.array(anuncioAoVivoAmazonSchema),
});
export type RespostaAnunciosAoVivoAmazon = z.infer<typeof respostaAnunciosAoVivoAmazonSchema>;
/** As {@link AnuncioAoVivoAmazonEnviado}: what `apps/amazon` builds. */
export type RespostaAnunciosAoVivoAmazonEnviada = z.input<
  typeof respostaAnunciosAoVivoAmazonSchema
>;

/* -------------------------------------------------------------------------- */
/*                                  the codes                                 */
/* -------------------------------------------------------------------------- */

/**
 * The `code` of every error envelope the route answers that is NOT already in `CODIGO_ERRO_AMAZON`
 * (the read switch off reuses `AMAZON_CHAMADAS_DESLIGADAS`).
 *
 * ⚠️ An EIGHTH closed set on purpose, never a widening of another: `apps/web` maps each set
 * exhaustively. Every value is unique across all eight (`vinculoAmazon.test.ts`).
 *
 * - `AMAZON_AO_VIVO_CORPO_INVALIDO` — 400: not the strict body.
 * - `AMAZON_AO_VIVO_EDITOR_DESLIGADO` — 503: the editor switch is not `on`; nothing was read.
 * - `AMAZON_AO_VIVO_AMAZON_INDISPONIVEL` — 503: the read stopped, or never started, and not one
 *   SKU was read; `motivo` says why. With one SKU read, the answer is a 200 whose other rows are
 *   `nao-lido`. ⚠️ The SKUs are read in one search, so one of them can fail it for all: after
 *   `http` or `resposta-ilegivel`, ask again in smaller groups, never the same one.
 * - `AMAZON_AO_VIVO_CONTA_INDISPONIVEL` — 503: the same, because of the conta or its credential.
 */
export const codigoErroAnunciosAoVivoAmazonSchema = z.enum([
  'AMAZON_AO_VIVO_CORPO_INVALIDO',
  'AMAZON_AO_VIVO_EDITOR_DESLIGADO',
  'AMAZON_AO_VIVO_AMAZON_INDISPONIVEL',
  'AMAZON_AO_VIVO_CONTA_INDISPONIVEL',
]);
export type CodigoErroAnunciosAoVivoAmazon = z.infer<typeof codigoErroAnunciosAoVivoAmazonSchema>;

/** Named members of {@link codigoErroAnunciosAoVivoAmazonSchema}. */
export const CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON = {
  CORPO_INVALIDO: 'AMAZON_AO_VIVO_CORPO_INVALIDO',
  EDITOR_DESLIGADO: 'AMAZON_AO_VIVO_EDITOR_DESLIGADO',
  AMAZON_INDISPONIVEL: 'AMAZON_AO_VIVO_AMAZON_INDISPONIVEL',
  CONTA_INDISPONIVEL: 'AMAZON_AO_VIVO_CONTA_INDISPONIVEL',
} as const satisfies Record<string, CodigoErroAnunciosAoVivoAmazon>;

/**
 * Why something was not read, a closed backend slug: a 503's `motivo`, or a `nao-lido` row's.
 *
 * - of both, `AMAZON_INDISPONIVEL`: `limite` (throttled), `transitorio` (a 5xx, the network, a
 *   call's own time limit), `http` (another refusal), `resposta-ilegivel` (the answer did not
 *   read), `prazo` (the time of the whole read ran out);
 * - of both, `CONTA_INDISPONIVEL`: `conta-indisponivel` (absent, not connected, no usable
 *   credential, parked), `conta-inativa`, `auth-lwa` (the LWA exchange was refused), `auth-sp-api`
 *   (Amazon refused the read itself, after one forced refresh);
 * - of a 503 alone, `AMAZON_INDISPONIVEL`: `ocupado` (other reads are in front of this one: ask
 *   again);
 * - of a row alone, where asking again does not help: `sem-caminho` (Amazon's API cannot carry
 *   this SKU) and `nao-confirmado` (the search did not find it, and it cannot be asked alone).
 *   The shared reader also says `nao-confirmado` past a cap on its single reads, where asking again
 *   would help; so the route sets no cap, and a SKU left for lack of time says `prazo`.
 */
export const motivoAnunciosAoVivoAmazonSchema = z.enum([
  'limite',
  'transitorio',
  'http',
  'resposta-ilegivel',
  'prazo',
  'ocupado',
  'conta-indisponivel',
  'conta-inativa',
  'auth-lwa',
  'auth-sp-api',
  'sem-caminho',
  'nao-confirmado',
]);
export type MotivoAnunciosAoVivoAmazon = z.infer<typeof motivoAnunciosAoVivoAmazonSchema>;

/** Named members of {@link motivoAnunciosAoVivoAmazonSchema}. */
export const MOTIVO_ANUNCIOS_AO_VIVO_AMAZON = {
  limite: 'limite',
  transitorio: 'transitorio',
  http: 'http',
  respostaIlegivel: 'resposta-ilegivel',
  prazo: 'prazo',
  ocupado: 'ocupado',
  contaIndisponivel: 'conta-indisponivel',
  contaInativa: 'conta-inativa',
  authLwa: 'auth-lwa',
  authSpApi: 'auth-sp-api',
  semCaminho: 'sem-caminho',
  naoConfirmado: 'nao-confirmado',
} as const satisfies Record<string, MotivoAnunciosAoVivoAmazon>;

/**
 * A coded error body of the route: the conta routes' envelope plus `motivo`, a plain string. The
 * codeless 401 and 403 of `verifyCaller`, and a proxy's body, do NOT parse: read those by HTTP
 * status ({@link erroContaAmazonSchema}).
 */
export const erroAnunciosAoVivoAmazonSchema = erroContaAmazonSchema.extend({
  motivo: z.string().nullable().optional(),
});
export type ErroAnunciosAoVivoAmazon = z.infer<typeof erroAnunciosAoVivoAmazonSchema>;
