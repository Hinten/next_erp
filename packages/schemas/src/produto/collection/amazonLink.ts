import { z } from 'zod';
import { FEED_ID_REGISTRO_AMAZON_REGEX, ID_LOTE_FEED_AMAZON_REGEX } from '../../feedAmazon';
import { faixaPrecoAmazonSchema } from '../../precoAmazon';
import { contaIdFromRef, naoDocId, outerRefSchema } from '../../shared/outerRef';
import { millisSinceEpoch } from '../../shared/datetime';
import {
  bytesArmazenadosAmazon,
  fichaAmazonSchema,
  versaoFichaAmazonSchema,
} from './amazonLinkFicha';

/**
 * The Amazon doc under a produto: `produtos/{id}/prodAmazon/{docId}`.
 *
 * A LINK doc ties one produto (its sellable unit) to one seller SKU of one Amazon conta: its
 * `sku` is that SKU and `contaAmazonOuterRef` names the conta. Every backend reads it by those
 * two fields and never by the doc id: the anchor's readers {@link contaDoLinkAmazon} and
 * {@link vinculoAmazonConta}, the stock and price walks, and the `(contaAmazonOuterRef, sku)`
 * query of the order import ({@link CAMPOS_INDICE_VINCULO_AMAZON}).
 *
 * Since master plan step 11 two more kinds of doc sit beside the links, each at a fixed id: a
 * draft (`rascunho-<contaId>`) and a family doc (`familia-<contaId>`). Both have `sku: null`, so
 * no backend counts them or sends to them. `amazonLinkDocs.ts` holds their ids, the one reader
 * that tells the kinds apart, and their builders.
 *
 * This is NOT a DomainSchema and NOT in `ALL_DOMAINS`: the loose pass-through subcollection
 * domain in `subcollections.ts` (leaf `prodAmazon`) covers the Firestore rules (client reads,
 * the parent produto's permissions). This typed shape is for the code that writes and reads it.
 *
 * Stored values:
 *  - `submitStatus` / `listingStatus` hold the raw SP-API upper-case codes: `ACCEPTED` |
 *    `INVALID` | `VALID` and `BUYABLE` | `DISCOVERABLE`;
 *  - `issues` holds raw SP-API issue objects (`code`, `message`, `severity`, `attributeNames`,
 *    `categories`), typed loosely: extra keys pass through;
 *  - a 404 from `getListingsItem` resets a doc to `asin: null, retrySubmitDate: null,
 *    issues: null, submitStatus: null, listingStatus: []` (#363), so every optional field stays
 *    nullable to hold that reset.
 *
 * Step 11 adds two optional maps, absent on every link step 9 creates: `ficha`, the listing draft
 * the browser writes (`amazonLinkFicha.ts`), and `publicacao`, what the publish tasks wrote
 * ({@link publicacaoAmazonSchema}). Each has its own size cap, and a writer of either sizes the
 * whole doc against {@link MAX_BYTES_DOC_VINCULO_AMAZON}, so the stock and price outcomes always
 * keep room to grow.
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

/**
 * Of a SKU's stored outcomes of ONE flow (one entry per link doc, each read with that flow's
 * schema; `envio: null` = the field is absent or the schema refused it), the one with the latest
 * `emMs`. A `null` entry is skipped; every entry `null` ⇒ `null`.
 *
 * A tie keeps the entry of the smallest link id, in code-unit order (`<`, no locale), WHATEVER the
 * input order; two entries with the same id and the same `emMs` keep the first listed. One send
 * writes its outcome on every link doc of its SKU, so equal `emMs` is the common case: the rule
 * makes the answer independent of the order the docs were read in.
 *
 * ONE rule for every reader that asks which of a SKU's stored outcomes is current: the stock and
 * price link verdict (`apps/amazon/lib/amazon/listings/vinculoListing.ts`) calls it. Pure, no
 * clock.
 */
export function envioMaisRecenteAmazon<E extends { readonly emMs: number }>(
  entradas: readonly { readonly linkId: string; readonly envio: E | null }[],
): E | null {
  let recente: { readonly linkId: string; readonly envio: E } | null = null;
  for (const { linkId, envio } of entradas) {
    if (envio === null) continue;
    if (
      recente === null ||
      envio.emMs > recente.envio.emMs ||
      (envio.emMs === recente.envio.emMs && linkId < recente.linkId)
    ) {
      recente = { linkId, envio };
    }
  }
  return recente === null ? null : recente.envio;
}

/* -------------------------------------------------------------------------- */
/*              The publish map and the doc budget (master plan step 11)       */
/* -------------------------------------------------------------------------- */

/** The most issues one list of `publicacao` keeps. */
export const MAX_PROBLEMAS_PUBLICACAO_AMAZON = 100;
/** The most a whole `publicacao` may weigh, as Firestore sizes it (256 KiB). */
export const MAX_BYTES_PUBLICACAO_AMAZON = 262_144;

/**
 * What the stock and price outcomes (steps 12 and 13) may still grow by after a `ficha` or
 * `publicacao` write. Their writer replaces them in place, and over Firestore's 1 MiB the write
 * fails with a size error on every retry, so a `ficha` or `publicacao` write never takes this room.
 */
export const RESERVA_BYTES_RESULTADOS_VINCULO_AMAZON = 131_072;

/**
 * The most a whole doc of this collection may weigh after a `ficha` or `publicacao` write, sized
 * with `bytesDoDocumentoFirestore`: 1 MiB less {@link RESERVA_BYTES_RESULTADOS_VINCULO_AMAZON}. A
 * writer that would pass it refuses the write itself, with a reason it can show, instead of
 * meeting the server's size error.
 *
 * ⚠️ Sized against the document limit only. The anchor trigger (`onProdutoAmazonLinkChanged`, a
 * 2nd-gen function) gets each write's doc before AND after it, and the Cloud Functions quotas page
 * lists 512 KB as the most a 2nd-gen Eventarc event carries. Not measured yet: the first writer
 * of a `ficha` or a `publicacao` settles it before relying on these caps.
 */
export const MAX_BYTES_DOC_VINCULO_AMAZON = 1_048_576 - RESERVA_BYTES_RESULTADOS_VINCULO_AMAZON;

/**
 * One send of a listing: the send lock below and the send's claim row name it with the same five
 * states. The moves between states belong to the publish run, not to this file.
 */
export const estadoEnvioAnuncioAmazonSchema = z.enum([
  'reservado',
  'enviando',
  'incerto',
  'aceito',
  'concluido',
]);
export type EstadoEnvioAnuncioAmazon = z.infer<typeof estadoEnvioAnuncioAmazonSchema>;

/** Named members of {@link estadoEnvioAnuncioAmazonSchema}: see `delfrance/prefer-schema-enum`. */
export const ESTADO_ENVIO_ANUNCIO_AMAZON = {
  reservado: 'reservado',
  enviando: 'enviando',
  incerto: 'incerto',
  aceito: 'aceito',
  concluido: 'concluido',
} as const satisfies Record<string, EstadoEnvioAnuncioAmazon>;

const problemasPublicacaoAmazonSchema = z
  .array(amazonIssueWireSchema)
  .max(MAX_PROBLEMAS_PUBLICACAO_AMAZON)
  .default(() => []);

/** The last preview: when it ran, which ficha version it read, Amazon's issues. */
export const previaPublicacaoAmazonSchema = z
  .object({
    quandoMs: inteiroSeguro(),
    versao: versaoFichaAmazonSchema,
    problemas: problemasPublicacaoAmazonSchema,
    // What the preview computed (price, package, photos): its shape comes with the preview task.
    calculados: z.object({}).passthrough().nullable().default(null),
  })
  .passthrough();

/**
 * The send lock, as the screen sees it. `emMs` is when the lock was TAKEN; a state change never
 * moves it, so the lock's age is read from it. `submissionId` is set only once Amazon answered
 * (`aceito` or `concluido`), and may be `null` there too: an accepted answer can carry none.
 */
export const envioPublicacaoAmazonSchema = z
  .object({
    estado: estadoEnvioAnuncioAmazonSchema,
    execucaoId: z.string().regex(ID_LOTE_FEED_AMAZON_REGEX),
    versao: versaoFichaAmazonSchema,
    emMs: inteiroSeguro(),
    // No length bound of its own, as the stock outcome's: the map's cap holds it.
    submissionId: z.string().min(1).nullable().default(null),
  })
  .passthrough()
  .refine(
    (e) =>
      e.submissionId === null ||
      e.estado === ESTADO_ENVIO_ANUNCIO_AMAZON.aceito ||
      e.estado === ESTADO_ENVIO_ANUNCIO_AMAZON.concluido,
    { path: ['submissionId'], message: 'só um envio com resposta guarda o submissionId' },
  );

/** A pause the ERP set. `endAt` is the exact text sent as `purchasable_offer.end_at`. */
export const pausaPublicacaoAmazonSchema = z
  .object({ porErp: z.boolean(), emMs: inteiroSeguro(), endAt: z.string().min(1).max(64) })
  .passthrough();

/**
 * `publicacao`: what the publish tasks of `apps/amazon` wrote on a doc of this collection. Only
 * that server code writes it, after validating it, so a reader reads it whole
 * (`lerPublicacaoAmazon`). Unknown keys pass through. At most
 * {@link MAX_BYTES_PUBLICACAO_AMAZON} as Firestore sizes it (`bytesArmazenadosAmazon`).
 */
export const publicacaoAmazonSchema = z
  .object({
    versaoEnviada: versaoFichaAmazonSchema.nullable().default(null),
    previa: previaPublicacaoAmazonSchema.nullable().default(null),
    envio: envioPublicacaoAmazonSchema.nullable().default(null),
    problemas: problemasPublicacaoAmazonSchema,
    verificadoEmMs: inteiroSeguro().nullable().default(null),
    pausa: pausaPublicacaoAmazonSchema.nullable().default(null),
  })
  .passthrough()
  .superRefine((p, ctx) => {
    if (bytesArmazenadosAmazon(p) > MAX_BYTES_PUBLICACAO_AMAZON) {
      ctx.addIssue({ code: 'custom', message: 'publicacao acima de 256 KiB' });
    }
  });
export type PublicacaoAmazon = z.infer<typeof publicacaoAmazonSchema>;

/**
 * `produtos/{id}/prodAmazon/{docId}`: a link, a draft or a family doc (header). No refinement on
 * the object itself: `parseMergePatch` calls `.partial()`, which throws on a refined object, and
 * the stock and price outcome writes go through it.
 */
export const produtoAmazonLinkSchema = z
  .object({
    // Required account link — the `(contaAmazonOuterRef, sku)` lookup key of
    // the #363 notification processors (legacy required ctor param).
    contaAmazonOuterRef: outerRefSchema,
    name: z.string().min(1),
    // null: a draft or a family doc, which no flow counts or sends to.
    sku: z.string().min(1).nullable().default(null),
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
    // Step 11: the listing draft (the browser writes it). Absent on every link step 9 creates.
    ficha: fichaAmazonSchema.nullable().optional(),
    // Step 11: what the publish tasks of apps/amazon wrote. Absent likewise.
    publicacao: publicacaoAmazonSchema.nullable().optional(),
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
