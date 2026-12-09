import { z } from 'zod';
import { FEED_ID_REGISTRO_AMAZON_REGEX } from '../../feedAmazon';
import { faixaPrecoAmazonSchema } from '../../precoAmazon';
import { contaIdFromRef, naoDocId, outerRefSchema } from '../../shared/outerRef';
import { millisSinceEpoch } from '../../shared/datetime';

/**
 * Typed write-side schema for the Amazon listing link doc —
 * `produtos/{id}/prodAmazon/{docId}` — in the EXACT old Flutter wire shape
 * (`ProdutoAmazon`, amazon `models.dart`): the migrated corpus is stored in
 * exactly this shape, so it has to be read and written that way.
 *
 * This is deliberately NOT a DomainSchema and NOT in `ALL_DOMAINS`: the loose
 * pass-through subcollection domain in `subcollections.ts` (leaf name
 * `prodAmazon` — verified against the compiled `models.odm.g.dart`, #289)
 * already covers the Firestore rules (client reads, parent produto
 * permissions); this typed shape exists for the Admin-SDK writer (the future
 * apps/amazon publish flow + notification processor, #363), which bypasses
 * rules but must not drift from the Flutter wire format.
 *
 * Wire notes (from the parity audit, #289 + #363):
 *  - `submitStatus` / `listingStatus` use the raw SP-API uppercase codes
 *    (`SUBMIT_STATUS.fromJson` / `LISTING_STATUS.fromJson`) — `ACCEPTED` |
 *    `INVALID` | `VALID` and `BUYABLE` | `DISCOVERABLE` respectively;
 *  - `issues` are raw SP-API issue objects (`code`, `message`, `severity`,
 *    `attributeNames`, `categories`, #363) — typed loosely here (extra keys
 *    pass through) since the audit didn't need the full SP-API issue schema;
 *  - on a 404 from `getListingsItem` the notification processor resets the
 *    child doc to `asin: null, retrySubmitDate: null, issues: null,
 *    submitStatus: null, listingStatus: []` (#363), so every optional field
 *    below must stay nullable to represent that reset.
 */

/** Amazon `SUBMIT_STATUS` wire codes (models.dart). */
export const amazonSubmitStatusSchema = z.enum(['ACCEPTED', 'INVALID', 'VALID']);
export type AmazonSubmitStatus = z.infer<typeof amazonSubmitStatusSchema>;

/** Named members of {@link amazonSubmitStatusSchema} — the SP-API wire codes. */
export const AMAZON_SUBMIT_STATUS = {
  accepted: 'ACCEPTED',
  invalid: 'INVALID',
  valid: 'VALID',
} as const satisfies Record<string, AmazonSubmitStatus>;

/** Amazon `LISTING_STATUS` wire codes (models.dart). */
export const amazonListingStatusSchema = z.enum(['BUYABLE', 'DISCOVERABLE']);
export type AmazonListingStatus = z.infer<typeof amazonListingStatusSchema>;

/** Named members of {@link amazonListingStatusSchema} — the SP-API wire codes. */
export const AMAZON_LISTING_STATUS = {
  buyable: 'BUYABLE',
  discoverable: 'DISCOVERABLE',
} as const satisfies Record<string, AmazonListingStatus>;

/** One raw SP-API listing issue (`code`, `message`, `severity`, ..., #363). */
export const amazonIssueWireSchema = z
  .object({
    code: z.string().nullable().default(null),
    message: z.string().nullable().default(null),
    severity: z.string().nullable().default(null),
    attributeNames: z.array(z.string()).nullable().default(null),
    categories: z.array(z.string()).nullable().default(null),
  })
  .passthrough();
export type AmazonIssueWire = z.infer<typeof amazonIssueWireSchema>;

/** How a stock outcome reached Amazon: one `patchListingsItem`, or one `JSON_LISTINGS_FEED`. */
export const viaEnvioEstoqueAmazonSchema = z.enum(['patch', 'feed']);
export type ViaEnvioEstoqueAmazon = z.infer<typeof viaEnvioEstoqueAmazonSchema>;

/** Named members of {@link viaEnvioEstoqueAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const VIA_ENVIO_ESTOQUE_AMAZON = {
  patch: 'patch',
  feed: 'feed',
} as const satisfies Record<string, ViaEnvioEstoqueAmazon>;

/**
 * What Amazon answered a stock send: `aceito`, `aceito-com-avisos`, `recusado`,
 * or `incerto` — a patch whose answer was lost (a cut connection, a 5xx),
 * written BEFORE its retry so the retry treats it as a recent send.
 */
export const resultadoEnvioEstoqueAmazonSchema = z.enum([
  'aceito',
  'recusado',
  'aceito-com-avisos',
  'incerto',
]);
export type ResultadoEnvioEstoqueAmazon = z.infer<typeof resultadoEnvioEstoqueAmazonSchema>;

/** Named members of {@link resultadoEnvioEstoqueAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const RESULTADO_ENVIO_ESTOQUE_AMAZON = {
  aceito: 'aceito',
  recusado: 'recusado',
  aceitoComAvisos: 'aceito-com-avisos',
  incerto: 'incerto',
} as const satisfies Record<string, ResultadoEnvioEstoqueAmazon>;

/** The most issues one stock outcome keeps (the rest are only counted, in the log). */
export const MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON = 10;

/** A non-negative SAFE integer. */
function inteiroSeguro() {
  return z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
}

/**
 * The value field of one flow's stored outcome: its name, its schema (never
 * nullable: the factory adds the `null` a feed stores) and the two pt-BR
 * coherence messages, so each flow's refusals name its own field.
 */
export interface ValorDoEnvioGuardadoListingAmazon<C extends string, V extends z.ZodType> {
  /** The field's name: what a patch sent (`quantidade`, `oferta`). */
  readonly campo: C;
  /** What a patch sent, as stored. */
  readonly schema: V;
  /** The refusal of a feed outcome that carries the value. */
  readonly mensagemNoFeed: string;
  /** The refusal of a patch outcome without it. */
  readonly mensagemSemValorNoPatch: string;
}

/** The fields every flow's stored outcome shares, as its coherence check reads them. */
interface CamposComunsEnvioGuardadoListingAmazon {
  readonly via: ViaEnvioEstoqueAmazon;
  readonly resultado: ResultadoEnvioEstoqueAmazon;
  readonly submissionId: string | null;
  readonly feedId: string | null;
  readonly problemas: readonly unknown[];
}

/**
 * THE ONE factory of a listings flow's last outcome on a link doc (Amazon steps
 * 12 and 13) — a field of its own per flow, apart from the legacy `issues`, so
 * the stock and price flows and their sources (the patch answer, a feed report,
 * the read-back) never overwrite each other. Every flow's outcome is:
 *
 *  - `via` — one `patchListingsItem`, or one `JSON_LISTINGS_FEED`;
 *  - `emMs` — OUR submission instant, in ms (a patch: right before the PATCH; a
 *    feed: right before `createFeed`). It is the field's watermark: a writer
 *    replaces a stored outcome only with a STRICTLY newer `emMs` (equal keeps
 *    the stored), so a feed report arriving hours later never overwrites a
 *    later patch's outcome;
 *  - the flow's VALUE field (`valor.campo`) — what a PATCH carried; `null` for a
 *    feed, whose values live only inside its never-stored document;
 *  - `resultado` — what Amazon answered;
 *  - `submissionId` — Amazon's id of a patch submission (null when its answer
 *    carried none, and always for `incerto`); `feedId` — the feed's (a feed
 *    only);
 *  - `problemas` — Amazon's issues for this SKU, at most
 *    {@link MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON}.
 *
 * The coherence between `via`, the value, `resultado` and the ids is checked
 * here, on the nested object, so the link schema itself carries no top-level
 * refinement. The `via`/`resultado` vocabularies are the stock flow's, shared
 * by every flow under their first names.
 */
export function envioGuardadoListingAmazonSchema<C extends string, V extends z.ZodType>(
  valor: ValorDoEnvioGuardadoListingAmazon<C, V>,
) {
  const campoDoValor = { [valor.campo]: valor.schema.nullable() } as {
    [K in C]: z.ZodNullable<V>;
  };
  return z
    .object({
      via: viaEnvioEstoqueAmazonSchema,
      /** ms — our submission instant: the watermark (above). */
      emMs: inteiroSeguro(),
      ...campoDoValor,
      resultado: resultadoEnvioEstoqueAmazonSchema,
      submissionId: z.string().min(1).nullable().default(null),
      /** The feed record's own grammar: a feed outcome names a feed the record can name. */
      feedId: z.string().regex(FEED_ID_REGISTRO_AMAZON_REGEX).nullable().default(null),
      problemas: z
        .array(amazonIssueWireSchema)
        .max(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON)
        .default(() => []),
    })
    .superRefine((saida, ctx) => {
      // The output's type is generic in the value field's name, which the
      // compiler cannot index: the coherence reads the shared fields by name.
      const envio = saida as unknown as CamposComunsEnvioGuardadoListingAmazon;
      const recusar = (path: string, message: string) => {
        ctx.addIssue({ code: 'custom', path: [path], message });
      };
      const valorEnviado: unknown = Reflect.get(envio, valor.campo);
      if (envio.via === VIA_ENVIO_ESTOQUE_AMAZON.feed) {
        if (valorEnviado !== null) recusar(valor.campo, valor.mensagemNoFeed);
        if (envio.feedId === null) recusar('feedId', 'um resultado de feed precisa do feedId');
        if (envio.submissionId !== null) recusar('submissionId', 'um feed não tem submissionId');
        if (envio.resultado === RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto) {
          recusar('resultado', 'só um patch pode ficar incerto');
        }
        return;
      }
      if (valorEnviado === null) recusar(valor.campo, valor.mensagemSemValorNoPatch);
      if (envio.feedId !== null) recusar('feedId', 'um patch não tem feedId');
      if (envio.resultado === RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto) {
        if (envio.submissionId !== null) {
          recusar('submissionId', 'um patch incerto não tem resposta');
        }
        if (envio.problemas.length > 0) recusar('problemas', 'um patch incerto não tem resposta');
      }
    });
}

/**
 * The last stock outcome of ONE link doc (Amazon step 12), built by
 * {@link envioGuardadoListingAmazonSchema}: its value is `quantidade`, the
 * quantity a PATCH carried.
 */
export const envioEstoqueAmazonSchema = envioGuardadoListingAmazonSchema({
  campo: 'quantidade',
  schema: inteiroSeguro(),
  mensagemNoFeed: 'um feed não guarda quantidade',
  mensagemSemValorNoPatch: 'um patch guarda a quantidade enviada',
});
export type EnvioEstoqueAmazon = z.infer<typeof envioEstoqueAmazonSchema>;

/**
 * The last price outcome of ONE link doc (Amazon step 13), built by
 * {@link envioGuardadoListingAmazonSchema}: its value is `oferta`, the faixa a
 * PATCH sent (`{ base, minimo, maximo }`, `../../precoAmazon.ts`). An
 * `incerto` patch is the record a price task writes BEFORE its PATCH, so a
 * PATCH whose answer is lost still reads as a recent send.
 */
export const envioPrecoAmazonSchema = envioGuardadoListingAmazonSchema({
  campo: 'oferta',
  schema: faixaPrecoAmazonSchema,
  mensagemNoFeed: 'um feed não guarda oferta',
  mensagemSemValorNoPatch: 'um patch guarda a oferta enviada',
});
export type EnvioPrecoAmazon = z.infer<typeof envioPrecoAmazonSchema>;

/** `produtos/{id}/prodAmazon/{docId}` — the Amazon listing link doc. */
export const produtoAmazonLinkSchema = z
  .object({
    // Required account link — the `(contaAmazonOuterRef, sku)` lookup key of
    // the #363 notification processors (legacy required ctor param).
    contaAmazonOuterRef: outerRefSchema,
    name: z.string().min(1),
    sku: z.string().min(1),
    asin: z.string().nullable().default(null),
    marketplaceIds: z.array(z.string()).default(['A2Q3Y263D00KWC']),
    productType: z.string().nullable().default(null),
    productTypeVersion: z.string().nullable().default(null),
    // Raw SP-API attributes JSON — pass-through, not fully enumerated by the audit.
    productDataJson: z.record(z.string(), z.unknown()).nullable().default(null),
    productDataAllFields: z.array(z.string()).nullable().default(null),
    submitStatus: amazonSubmitStatusSchema.nullable().default(null),
    listingStatus: z.array(amazonListingStatusSchema).nullable().default(null),
    issues: z.array(amazonIssueWireSchema).nullable().default(null),
    retrySubmitDate: millisSinceEpoch().nullable().default(null),
    // The last stock outcome (Amazon step 12); null on every link it never reached.
    envioEstoqueAmazon: envioEstoqueAmazonSchema.nullable().default(null),
    // The last price outcome (Amazon step 13); null on every link it never reached.
    envioPrecoAmazon: envioPrecoAmazonSchema.nullable().default(null),
  })
  .passthrough();
export type ProdutoAmazonLink = z.infer<typeof produtoAmazonLinkSchema>;

/**
 * The fields of the Amazon order import's link query, IN INDEX ORDER — the ONE
 * spelling of them (Amazon step 5). The query builds its `.where()` calls from
 * this tuple, and `produtoAmazon.indexes.test.ts` pins the
 * `prodAmazon (contaAmazonOuterRef ASC, sku ASC)` collection-group index in
 * `firestore.indexes.json` against it, so the query and its index cannot name
 * different fields.
 *
 * The query is `contaAmazonOuterRef in <the conta's ref forms>` and
 * `sku == <the order line's seller SKU>`, over EVERY produto's `prodAmazon`
 * subcollection. On this Enterprise database a query with no matching index
 * does not fail: it scans every link doc and bills the data scanned, so the
 * index is declared with the query's first reader. DEPLOYING it is
 * migration-window work, and agents never run it.
 *
 * Typed against the schema's own keys, so a renamed schema field breaks the
 * build here rather than leaving the index pointing at a field no doc has.
 */
export const CAMPOS_INDICE_VINCULO_AMAZON = [
  'contaAmazonOuterRef',
  'sku',
] as const satisfies ReadonlyArray<keyof typeof produtoAmazonLinkSchema.shape>;

/* -------------------------------------------------------------------------- */
/*        The integracoesComProduto anchor's readers (Amazon step 9b)          */
/* -------------------------------------------------------------------------- */

/**
 * The two pure readers the `integracoesComProduto` anchor decides with (Amazon
 * step 9b): the trigger's payload plan
 * (`apps/amazon/lib/amazon/ancora/integracoesComProdutoAmazon.ts`), the
 * survivor reads and the anchor census
 * (`tools/migrations/src/2026-12-amazon-integracoes-com-produto/`) read this
 * one copy, always as a pair. They live beside the schema because a pure
 * reader of a stored link is a schema rule, and the census, which cannot
 * import an app, needs the identical answer. The family rule
 * {@link raizDoTitularAmazon} sits with them for the same reason.
 *
 * Counts = the backends' own reach (`skusDaConta`): no status field gates a
 * send (`vinculoListing.ts`), and status fields move on write-backs, so
 * reading one would put every write-back on a read path. The conta reader
 * folds more ref forms than the backends' exact pair; that is over-inclusion,
 * the visible direction. The doc id is never read.
 */

/**
 * The integração doc id a stored `prodAmazon` link belongs to, or `null`: the
 * anchor's CONTA reader, `contaIdFromRef` over `contaAmazonOuterRef` and no
 * other field.
 *
 * ⚠️ **The FIELD is the decision.** Mercado Livre's `contaOuterRef` and the
 * `int_frete` back-ref `contaAmazonContaFreteAmazonOuterRef` are one
 * identifier away and compile. Read here, either answers `null` for every
 * Amazon link, so both sides of the anchor plan's comparison are `null`, the
 * zero-cost fast path swallows every write and the trigger does nothing,
 * silently.
 *
 * Total and non-throwing over a raw document, because `contaIdFromRef` is.
 *
 * Equal (⇒ `'C1'`): `'documents/integracao/C1'` ≡ `'integracao/C1'`. Equal as
 * over-inclusion (the backends' exact pair refuses them): a leading, trailing
 * or doubled slash, and a nested `'produtos/P/integracao/C1'`. Distinct:
 * `'documents/integracao/c1'` ⇒ `'c1'` and `'documents/Integracao/C1'` ⇒
 * `null` (no case fold); `'integracao/C1 '` ⇒ `'C1 '` and a leading space ⇒
 * `null` (no trim); another collection's ref, a bare id, `''`, `null`, a
 * number and a doc carrying ONLY another channel's conta field ⇒ `null`. The
 * fold scope is `contaIdFromRef`'s exactly, which the suite pins.
 */
export function contaDoLinkAmazon(link: Record<string, unknown>): string | null {
  return contaIdFromRef(link.contaAmazonOuterRef);
}

/**
 * The anchor's COUNTS predicate: does this stored link keep its conta in the
 * produto's `integracoesComProduto`? Yes when it is a plain object whose `sku`
 * is a non-empty string, which is exactly the SKU test of `skusDaConta` (a
 * `sku` of one space reaches the backends, so it counts here). No status field
 * is read: `asin`, `listingStatus`, `submitStatus`, `issues`,
 * `marketplaceIds` and the step-12/13 outcomes move no membership. The conta
 * is not read either: {@link contaDoLinkAmazon} reads it from the same doc.
 *
 * Total and non-throwing: anything that is not a plain object counts nothing.
 *
 * Equal (counts): `{ sku: 'X' }`, the same with `asin: null`, with every
 * status field null or empty, with `submitStatus: 'INVALID'`, and
 * `{ sku: ' ' }`. Distinct (does not count): `{ sku: '' }`, no `sku`,
 * `{ sku: null }`, `{ sku: 123 }`, `{ sku: ['X'] }`.
 */
export function vinculoAmazonConta(link: unknown): boolean {
  if (typeof link !== 'object' || link === null || Array.isArray(link)) return false;
  const sku = (link as Record<string, unknown>).sku;
  return typeof sku === 'string' && sku !== '';
}

/**
 * The root a holder's links also count for, or `null` when the holder IS a
 * root: its `paiId` when that is a string, a document id and not its own id.
 * One hop, never more. It is `sondasDoProduto`'s grammar
 * (`apps/amazon/lib/amazon/listings/sondasVinculos.ts`); the anchor binding's
 * suite pins the two against each other.
 *
 * Total and non-throwing. Distinct (a root): an absent, `null` or empty
 * `paiId`, the produto's own id, a path, `.` or `..`, a non-string.
 */
export function raizDoTitularAmazon(
  produtoId: string,
  titular: { readonly paiId: unknown },
): string | null {
  const paiId = titular.paiId;
  return typeof paiId === 'string' && !naoDocId(paiId) && paiId !== produtoId ? paiId : null;
}

/**
 * The fields `contaDoLinkAmazon` and `vinculoAmazonConta` read, and nothing
 * else: the projection of the anchor's survivor reads, so a link partition
 * listed through `.select(...)` decides exactly as the whole doc would. Typed
 * against the schema's own keys.
 */
export const CAMPOS_VINCULO_ANCORA_AMAZON = [
  'contaAmazonOuterRef',
  'sku',
] as const satisfies ReadonlyArray<keyof typeof produtoAmazonLinkSchema.shape>;

/* -------------------------------------------------------------------------- */
/*                    A link's parent pointer (Amazon step 9)                  */
/* -------------------------------------------------------------------------- */

/**
 * A link's parent pointer (`produtoAmazonPaiOuterRef`), read by
 * {@link ponteiroPaiDoVinculoAmazon}: no pointer, an unreadable one, or the path of the link
 * doc it names.
 */
export type PonteiroPaiVinculoAmazon =
  | { readonly tipo: 'ausente' }
  | { readonly tipo: 'ilegivel' }
  | {
      readonly tipo: 'caminho';
      /** The bare path `produtos/<produtoId>/prodAmazon/<linkId>`: one key for both forms. */
      readonly caminho: string;
      readonly produtoId: string;
      readonly linkId: string;
    };

/** A pointer's path, in either stored form. */
const CAMINHO_PAI = /^(?:documents\/)?produtos\/([^/]+)\/prodAmazon\/([^/]+)$/;

const AUSENTE: PonteiroPaiVinculoAmazon = { tipo: 'ausente' };
const ILEGIVEL: PonteiroPaiVinculoAmazon = { tipo: 'ilegivel' };

/**
 * A link's `produtoAmazonPaiOuterRef`, read: `null` or no value is NO pointer; a string in
 * either stored form (`documents/produtos/<id>/prodAmazon/<id>` or
 * `produtos/<id>/prodAmazon/<id>`, exact: no trim, no case fold) is its bare path; anything
 * else is unreadable. ONE reader for every surface that checks a pointer: the backends' link
 * verdict (`apps/amazon`, which refuses a pointer it cannot check) and the produto screen's
 * unlink, which refuses to delete a link another link's pointer names. The field is not
 * declared on {@link produtoAmazonLinkSchema} (it passes through), and new links never carry
 * one.
 *
 * Total and non-throwing. Equal (one path): both stored forms of the same pointer. Distinct
 * (unreadable): a leading or trailing `/`, `prodAmazonX` for the subcollection, a missing
 * segment, `documents/` alone, a segment that is not a document id (`.`, `..`), a non-string.
 */
export function ponteiroPaiDoVinculoAmazon(valor: unknown): PonteiroPaiVinculoAmazon {
  if (valor === null || valor === undefined) return AUSENTE;
  if (typeof valor !== 'string') return ILEGIVEL;
  const m = CAMINHO_PAI.exec(valor);
  const produtoId = m?.[1];
  const linkId = m?.[2];
  if (produtoId === undefined || linkId === undefined) return ILEGIVEL;
  if (naoDocId(produtoId) || naoDocId(linkId)) return ILEGIVEL;
  return {
    tipo: 'caminho',
    caminho: `produtos/${produtoId}/prodAmazon/${linkId}`,
    produtoId,
    linkId,
  };
}
