/**
 * The wire contract of the Amazon listing link (master plan step 9): what the two link routes
 * of `apps/amazon` take and answer, which `apps/web` calls.
 *
 * - `POST /api/marketplace/amazon/vincular` — ONE seller SKU of a conta, typed on the conta
 *   screen ({@link corpoVinculoSkuAmazonSchema});
 * - `POST /api/marketplace/amazon/vincular-pedido` — "Vincular" on an unbound Amazon order line
 *   ({@link corpoVinculoItemPedidoAmazonSchema}): the SKU is the stored line's, never a body
 *   field, and the route re-imports that order once.
 *
 * Both answer {@link respostaVinculoAmazonSchema} on 200 and
 * {@link erroVinculoAmazonSchema} otherwise. Every coded answer means NOTHING was linked.
 *
 * Also here, because the web needs it with no read: the incidente id of an unbound Amazon line
 * ({@link idIncidenteLinhaAmazon}) and its parser
 * ({@link orderItemIdDoIncidenteLinhaAmazon}). Another channel files the same kind of incidente
 * with the same `externalId` (the line's `mktplaceId`), so only the id tells an Amazon one
 * apart.
 *
 * Not a collection: no meta, nothing to register.
 */
import { z } from 'zod';

import { erroContaAmazonSchema } from './contaAmazon';
import { CONTA_ID_AMAZON_REGEX } from './notificacaoAmazon';
import { naoDocId } from './shared/outerRef';

/* -------------------------------------------------------------------------- */
/*                                  the codes                                 */
/* -------------------------------------------------------------------------- */

/**
 * The `code` of every error envelope the two link routes answer with that is NOT already in
 * `CODIGO_ERRO_AMAZON` (the read-switch refusal reuses `AMAZON_CHAMADAS_DESLIGADAS`).
 *
 * ⚠️ A SIXTH closed set on purpose, never a widening of another: `apps/web` keeps an exhaustive
 * copy `Record` per set. Every value is unique across this set, `CODIGO_ERRO_AMAZON`,
 * `CODIGO_ERRO_NFE_AMAZON`, `CODIGO_ERRO_ETIQUETA_AMAZON`, `CODIGO_ERRO_ESTOQUE_AMAZON` and
 * `CODIGO_ERRO_PRECO_AMAZON`.
 *
 * - `AMAZON_VINCULO_CORPO_INVALIDO` — 400: the body is not the route's strict shape; `issues`
 *   names the field PATHS, never a value.
 * - `AMAZON_VINCULO_NAO_ENCONTRADO` — 404: `motivo` is a
 *   {@link MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON} slug (the conta, the produto, the pedido or its
 *   line).
 * - `AMAZON_VINCULO_RECUSADO` — 409: `motivo` is a {@link MOTIVO_RECUSA_VINCULO_AMAZON} slug;
 *   `ja-vinculado` also carries the owning unit's `produtoId`.
 * - `AMAZON_VINCULO_CONFIRMAR_PACOTE` — 409: the listing is a `PACKAGE_HIERARCHY` container and
 *   the picked unit is not a kit; nothing was created. Post again with `confirmarPacote: true`.
 * - `AMAZON_VINCULO_AMAZON_INDISPONIVEL` — 503: the live listing read was throttled, failed or
 *   timed out.
 * - `AMAZON_VINCULO_CONTA_INDISPONIVEL` — 503: the conta or its credential cannot be used.
 */
export const codigoErroVinculoAmazonSchema = z.enum([
  'AMAZON_VINCULO_CORPO_INVALIDO',
  'AMAZON_VINCULO_NAO_ENCONTRADO',
  'AMAZON_VINCULO_RECUSADO',
  'AMAZON_VINCULO_CONFIRMAR_PACOTE',
  'AMAZON_VINCULO_AMAZON_INDISPONIVEL',
  'AMAZON_VINCULO_CONTA_INDISPONIVEL',
]);
export type CodigoErroVinculoAmazon = z.infer<typeof codigoErroVinculoAmazonSchema>;

/** Named members of {@link codigoErroVinculoAmazonSchema}: code names a member, never a slug. */
export const CODIGO_ERRO_VINCULO_AMAZON = {
  CORPO_INVALIDO: 'AMAZON_VINCULO_CORPO_INVALIDO',
  NAO_ENCONTRADO: 'AMAZON_VINCULO_NAO_ENCONTRADO',
  RECUSADO: 'AMAZON_VINCULO_RECUSADO',
  CONFIRMAR_PACOTE: 'AMAZON_VINCULO_CONFIRMAR_PACOTE',
  AMAZON_INDISPONIVEL: 'AMAZON_VINCULO_AMAZON_INDISPONIVEL',
  CONTA_INDISPONIVEL: 'AMAZON_VINCULO_CONTA_INDISPONIVEL',
} as const satisfies Record<string, CodigoErroVinculoAmazon>;

/**
 * Why a link was refused (409 `AMAZON_VINCULO_RECUSADO`), a closed backend slug:
 *
 * - the SKU's existing links: `ja-vinculado` (one live produto of ANOTHER sellable unit already
 *   holds it; the envelope's `produtoId` names that unit), `vinculo-ambiguo` (two live
 *   produtos hold it, or the lookup reached its limit);
 * - the picked unit: `unidade-com-variacoes` (a family's parent sells nothing of its own);
 * - Amazon's live listing: `nao-listado`, `pai` (a variation parent), `afn` (Amazon fulfils it);
 * - the SKU itself: `sku-ilegivel` (neither a listings search nor a listings path can carry it);
 * - the order line (`vincular-pedido` only): `pedido-nao-amazon` (the pedido is not a proved
 *   Amazon pedido of a conta), `item-ja-vinculado` (the line already names a produto),
 *   `item-sem-sku` (the line carries no seller SKU).
 */
export const motivoRecusaVinculoAmazonSchema = z.enum([
  'ja-vinculado',
  'vinculo-ambiguo',
  'unidade-com-variacoes',
  'nao-listado',
  'pai',
  'afn',
  'sku-ilegivel',
  'pedido-nao-amazon',
  'item-ja-vinculado',
  'item-sem-sku',
]);
export type MotivoRecusaVinculoAmazon = z.infer<typeof motivoRecusaVinculoAmazonSchema>;

/** Named members of {@link motivoRecusaVinculoAmazonSchema}: code names a member, never a slug. */
export const MOTIVO_RECUSA_VINCULO_AMAZON = {
  jaVinculado: 'ja-vinculado',
  vinculoAmbiguo: 'vinculo-ambiguo',
  unidadeComVariacoes: 'unidade-com-variacoes',
  naoListado: 'nao-listado',
  pai: 'pai',
  afn: 'afn',
  skuIlegivel: 'sku-ilegivel',
  pedidoNaoAmazon: 'pedido-nao-amazon',
  itemJaVinculado: 'item-ja-vinculado',
  itemSemSku: 'item-sem-sku',
} as const satisfies Record<string, MotivoRecusaVinculoAmazon>;

/** What was not found (404 `AMAZON_VINCULO_NAO_ENCONTRADO`), a closed backend slug. */
export const motivoNaoEncontradoVinculoAmazonSchema = z.enum([
  'conta',
  'produto',
  'pedido',
  'item',
]);
export type MotivoNaoEncontradoVinculoAmazon = z.infer<
  typeof motivoNaoEncontradoVinculoAmazonSchema
>;

/**
 * Named members of {@link motivoNaoEncontradoVinculoAmazonSchema}: code names a member, never a
 * slug.
 */
export const MOTIVO_NAO_ENCONTRADO_VINCULO_AMAZON = {
  conta: 'conta',
  produto: 'produto',
  pedido: 'pedido',
  item: 'item',
} as const satisfies Record<string, MotivoNaoEncontradoVinculoAmazon>;

/**
 * Every non-2xx JSON body of the two link routes: the conta routes' envelope (`code` a plain
 * string, so a code a newer backend adds still parses) plus `motivo` and, on `ja-vinculado`,
 * the owning unit's `produtoId`. Both PLAIN strings, never the closed sets above: `apps/amazon`
 * deploys before `apps/web`, so the backend is always the newer side.
 */
export const erroVinculoAmazonSchema = erroContaAmazonSchema.extend({
  motivo: z.string().nullable().optional(),
  produtoId: z.string().nullable().optional(),
});
export type ErroVinculoAmazon = z.infer<typeof erroVinculoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                 the bodies                                 */
/* -------------------------------------------------------------------------- */

/** A seller SKU's most UTF-16 units on the conta screen: the stock task's own bound. */
export const MAX_UNIDADES_SKU_VINCULO_AMAZON = 80;

/** An ERP pedido DOCUMENT id: 64 lowercase hexadecimal characters. */
export const PEDIDO_ID_VINCULO_AMAZON_REGEX = /^[0-9a-f]{64}$/;

/** A string that can name one Firestore document (no `/`, not empty, not `.` or `..`). */
function idDeDocumento() {
  return z.string().refine((v) => !naoDocId(v), { message: 'não é um id de documento' });
}

/**
 * The seller SKU the conta screen sends: 1 to {@link MAX_UNIDADES_SKU_VINCULO_AMAZON} UTF-16
 * units, EXACT bytes (never trimmed, never case-folded: a seller SKU is the seller's own
 * identifier), and no whitespace at either end, so a pasted `' X'` is refused rather than
 * stored as another listing's SKU. An inner space is allowed (such a SKU is read with
 * `getListingsItem` alone).
 *
 * The order-line route takes no SKU: it links the stored line's exact bytes, whitespace at the
 * ends included, so such a line stays linkable.
 */
export const skuVinculoAmazonSchema = z
  .string()
  .min(1)
  .max(MAX_UNIDADES_SKU_VINCULO_AMAZON)
  .refine((sku) => !/^\s|\s$/.test(sku), {
    message: 'o SKU não pode começar nem terminar com espaço',
  });

/**
 * The conta screen's body, STRICTLY (an extra key is refused, never ignored): the conta, the
 * SKU, the produto the operator picked, and `confirmarPacote` (the second request after an
 * `AMAZON_VINCULO_CONFIRMAR_PACOTE` answer; absent, `null` or `false` = not confirmed).
 */
export const corpoVinculoSkuAmazonSchema = z
  .object({
    integracaoId: z.string().regex(CONTA_ID_AMAZON_REGEX),
    sku: skuVinculoAmazonSchema,
    produtoId: idDeDocumento(),
    confirmarPacote: z.boolean().nullable().optional(),
  })
  .strict();
export type CorpoVinculoSkuAmazon = z.infer<typeof corpoVinculoSkuAmazonSchema>;

/**
 * The order line's body, STRICTLY: the ERP pedido document id, the line's `orderItemId` (its
 * stored `mktplaceId`), the produto the operator picked and `confirmarPacote`. There is NO `sku`
 * key: a body carrying one is refused.
 */
export const corpoVinculoItemPedidoAmazonSchema = z
  .object({
    pedidoId: z.string().regex(PEDIDO_ID_VINCULO_AMAZON_REGEX),
    orderItemId: idDeDocumento(),
    produtoId: idDeDocumento(),
    confirmarPacote: z.boolean().nullable().optional(),
  })
  .strict();
export type CorpoVinculoItemPedidoAmazon = z.infer<typeof corpoVinculoItemPedidoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                                 the answer                                 */
/* -------------------------------------------------------------------------- */

/** Whether this request created the link (`criado`) or found it already there (`existente`). */
export const resultadoVinculoAmazonSchema = z.enum(['criado', 'existente']);
export type ResultadoVinculoAmazon = z.infer<typeof resultadoVinculoAmazonSchema>;

/** Named members of {@link resultadoVinculoAmazonSchema}: code names a member, never a slug. */
export const RESULTADO_VINCULO_AMAZON = {
  criado: 'criado',
  existente: 'existente',
} as const satisfies Record<string, ResultadoVinculoAmazon>;

/**
 * The SKU's stock task, as the link left it:
 *
 * - `enfileirado` — one per-SKU stock patch task is on the queue;
 * - `nao-tentado` — the queue valve is closed: nothing was enqueued;
 * - `nao-enfileirado` — the enqueue failed for now (the daily reconcile still reaches the SKU);
 * - `pulado` — no stock task can carry this SKU;
 * - `ja-coberto` — the link already existed and was not made by these routes: the stock sync
 *   already reaches it.
 */
export const estoqueVinculoAmazonSchema = z.enum([
  'enfileirado',
  'nao-tentado',
  'nao-enfileirado',
  'pulado',
  'ja-coberto',
]);
export type EstoqueVinculoAmazon = z.infer<typeof estoqueVinculoAmazonSchema>;

/** Named members of {@link estoqueVinculoAmazonSchema}: code names a member, never a slug. */
export const ESTOQUE_VINCULO_AMAZON = {
  enfileirado: 'enfileirado',
  naoTentado: 'nao-tentado',
  naoEnfileirado: 'nao-enfileirado',
  pulado: 'pulado',
  jaCoberto: 'ja-coberto',
} as const satisfies Record<string, EstoqueVinculoAmazon>;

/**
 * The order's re-import (`vincular-pedido` only; `null` on the conta screen):
 *
 * - `enfileirada` — one re-import of the order is on the reads queue;
 * - `adiada` — the enqueue failed and was recorded for the reprocess sweep;
 * - `congelado` — an operator has edited the pedido, so its lines are kept as stored: the SKU is
 *   linked, the order is not re-imported, and the line stays unbound.
 */
export const reimportacaoVinculoAmazonSchema = z.enum(['enfileirada', 'adiada', 'congelado']);
export type ReimportacaoVinculoAmazon = z.infer<typeof reimportacaoVinculoAmazonSchema>;

/** Named members of {@link reimportacaoVinculoAmazonSchema}: code names a member, never a slug. */
export const REIMPORTACAO_VINCULO_AMAZON = {
  enfileirada: 'enfileirada',
  adiada: 'adiada',
  congelado: 'congelado',
} as const satisfies Record<string, ReimportacaoVinculoAmazon>;

/**
 * What both routes answer on 200, built by name:
 *
 * - `vinculo` — the link's outcome;
 * - `produtoId` — the sellable unit that holds the link. It may differ from the produto picked:
 *   a family-of-one root stands for its member, a kit's sole member for its kit (a link that
 *   already sits under that member keeps it);
 * - `asin` — on `criado`, and on an `existente` met by the create itself, the ASIN of Amazon's
 *   live BR read; on an `existente` found before any Amazon call, the stored link's ASIN;
 *   `null` when there is none;
 * - `estoque` — the stock task; `reimportacao` — the re-import.
 */
export const respostaVinculoAmazonSchema = z.object({
  vinculo: resultadoVinculoAmazonSchema,
  produtoId: idDeDocumento(),
  asin: z.string().nullable(),
  estoque: estoqueVinculoAmazonSchema,
  reimportacao: reimportacaoVinculoAmazonSchema.nullable(),
});
export type RespostaVinculoAmazon = z.infer<typeof respostaVinculoAmazonSchema>;

/* -------------------------------------------------------------------------- */
/*                         the unbound line's incidente                       */
/* -------------------------------------------------------------------------- */

/** The id prefix of the incidente the Amazon order import files for an unbound line. */
const PREFIXO_INCIDENTE_LINHA_AMAZON = 'amz-prod-';

/**
 * The incidente id of an unbound Amazon order line: `amz-prod-<orderItemId>`. The order import
 * files it (`.create()` on this deterministic id); the web reads it back with
 * {@link orderItemIdDoIncidenteLinhaAmazon}.
 */
export function idIncidenteLinhaAmazon(orderItemId: string): string {
  return `${PREFIXO_INCIDENTE_LINHA_AMAZON}${orderItemId}`;
}

/**
 * The `orderItemId` an incidente id names when it is an unbound Amazon line's
 * ({@link idIncidenteLinhaAmazon}), else `null`. Pure and total: the prefix is matched EXACTLY
 * (no trim, no case fold) and the rest must be a document id, so another channel's line
 * incidente (`ml-prod-…`), another Amazon incidente (`amz-cliente-…`) and a bare prefix all
 * answer `null`.
 */
export function orderItemIdDoIncidenteLinhaAmazon(id: string): string | null {
  if (!id.startsWith(PREFIXO_INCIDENTE_LINHA_AMAZON)) return null;
  const orderItemId = id.slice(PREFIXO_INCIDENTE_LINHA_AMAZON.length);
  return naoDocId(orderItemId) ? null : orderItemId;
}
