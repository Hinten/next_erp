'use client';

/**
 * `useAmazonClient()` — a memoized typed client bound to the current Firebase
 * auth state, talking to the `apps/amazon` conta routes on their own App
 * Hosting backend. `null` while logged out (the `ConnectionPanel` contract: the
 * button is disabled), and `() => user.getIdToken()` so a refreshed ID token
 * propagates.
 *
 * Eleven calls, one per route (`apps/amazon/app/api/marketplace/amazon/…`):
 *
 * | call | route | answer | deadline |
 * | --- | --- | --- | --- |
 * | `conta(id)` | `GET …/conta/[id]` | `statusContaAmazonSchema` | none |
 * | `oauthStart(id)` | `POST …/conta/[id]/oauth/start` | `respostaInicioOAuthAmazonSchema` | none |
 * | `etiqueta(pedidoId)` | `POST …/etiqueta` (step 15) | the Easy Ship label's ZPL bytes ({@link EtiquetaAmazon}) | the caller's (the label provider) |
 * | `enviarEstoque(…)` | `POST …/enviar-estoque` (step 12) | `envioEstoqueManualAmazonSchema` | {@link PRAZO_ENVIO_MANUAL_AMAZON_MS} |
 * | `enviarPrecos(…)` | `POST …/enviar-precos` (step 13) | `envioPrecoManualAmazonSchema` | {@link PRAZO_ENVIO_MANUAL_AMAZON_MS} |
 * | `atualizarPrecos(…)` | `POST …/atualizar-precos` (step 13) | `respostaInicioExecucaoPrecoAmazonSchema` (a 202) | {@link PRAZO_ENVIO_MANUAL_AMAZON_MS} |
 * | `statusAtualizacaoPrecos(…)` | `GET …/atualizar-precos/status` (step 13) | `resumoExecucaoPrecoAmazonSchema`, or `null` | {@link PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS} |
 * | `cancelarAtualizacaoPrecos(…)` | `POST …/atualizar-precos/cancelar` (step 13) | `respostaCancelamentoExecucaoPrecoAmazonSchema` | {@link PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS} |
 * | `enviarNfe(…)` | `POST …/enviar-nfe` (step 14) | `respostaEnvioNfeAmazonSchema` (a 202) | {@link PRAZO_REENVIO_NFE_AMAZON_MS}`.longo` |
 * | `vincularSku(…)` | `POST …/vincular` (step 9) | `respostaVinculoAmazonSchema` | {@link PRAZO_VINCULO_AMAZON_MS} |
 * | `vincularItemPedido(…)` | `POST …/vincular-pedido` (step 9) | `respostaVinculoAmazonSchema` | {@link PRAZO_VINCULO_AMAZON_MS} |
 *
 * Every JSON answer — the 2xx bodies AND the error envelopes — is read against
 * the ONE shared contract in `@delfrance/schemas` (`contaAmazon.ts`,
 * `estoqueAmazon.ts`, `precoAmazon.ts`, `vinculoAmazon.ts`), the modules the
 * routes build their answers with, through `lerRespostaJson`. Nothing here is
 * cast: a proxy's HTML page on a 2xx is an {@link AmazonRespostaInvalidaError},
 * never a truthy object whose `connected` reads `undefined`. The label's 200 is
 * BYTES, which no schema reaches, so `etiqueta` checks what can still go wrong
 * by hand (its own docblock).
 *
 * The conta calls carry no body: the conta id is the only input, percent-encoded
 * as the one path segment. Starting a consent is a POST because minting the
 * state is a WRITE on the backend, not because anything is sent. The label call
 * sends exactly `{ pedidoId }`, the stock push exactly
 * `{ integracaoId, produtoIds }`, the price push exactly
 * `{ integracaoId, produtoIds, baixarPreco }`, the run's start exactly
 * `{ integracaoId, baixarPreco, confirmarReducaoEmMassa }`, its cancel
 * exactly `{ integracaoId }`, the NF-e re-drive exactly `{ pedidoId }`
 * (never the route's optional `nfeId`: the route picks the note) and the two
 * links exactly `{ integracaoId, sku, produtoId, confirmarPacote }` and
 * `{ pedidoId, orderItemId, produtoId, confirmarPacote }`, each built
 * field by field (every one of those routes' bodies is strict, so a stray key
 * would be a 400). The run's status carries the conta id as its ONE query
 * parameter, percent-encoded (that query is strict too).
 *
 * ## The manual stock push
 *
 * `enviarEstoque` is the produtos table's "Enviar estoque" for one conta. The
 * route ENQUEUES one task per SKU and sends nothing itself, so its `enviado`
 * row means "on the queue". It is the one call bounded HERE: the caller's
 * signal and {@link PRAZO_ENVIO_MANUAL_AMAZON_MS} are folded into one signal,
 * and the body is read through the same interruption, so the deadline firing
 * before the answer OR during its body is an {@link AmazonTempoEsgotadoError}
 * (a subclass of {@link AmazonRedeError}), while the CALLER's abort comes back
 * as the abort itself. Its error envelope is read as `erroPrecoAmazonSchema`
 * (the conta envelope plus the limit refusal's `detalhes`, the price run's
 * `execucaoId` and a `motivo`: a SUPERSET of the stock envelope, so a stock
 * refusal parses unchanged), falling back to the plain conta envelope for a
 * body off it (a `detalhes` this build cannot parse).
 *
 * ## The manual price push and the conta's price run
 *
 * `enviarPrecos` is the produtos table's "Enviar preços" for one conta: the same
 * enqueue-only shape, the same answer envelope, the same deadline and the same
 * error reader as the stock push. `baixarPreco` is ALWAYS sent, `true` or
 * `false` (the route reads an absent one as `false`, and the dialog's choice
 * must never depend on that default).
 *
 * The conta's price run is three calls, each bounded the same way:
 * `atualizarPrecos` claims (or re-kicks) the run, with both of its flags always
 * sent; `statusAtualizacaoPrecos` reads it, and answers `null` ONLY for the
 * coded 404 `AMAZON_PRECO_EXECUCAO_NAO_ENCONTRADA` (the conta has no run) — any
 * other 404, a codeless one included, is an {@link AmazonBackendError} like
 * every other refusal; `cancelarAtualizacaoPrecos` stops it. A refusal of
 * these routes carries the envelope's `execucaoId` (the 409 of a run already in
 * progress) and `motivo` (the start's 503) on {@link AmazonBackendError}. The
 * status and the cancel do a few reads and at most one write, so they get the
 * shorter {@link PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS}.
 *
 * ## The NF-e re-drive
 *
 * `enviarNfe` is the pedido screen's "Reenviar NF-e à Amazon": the route puts
 * ONE unnamed NF-e upload task on the queue and calls nothing at Amazon, so a
 * 202 means "queued", never "sent". It is bounded like the pushes, but by the
 * `longo` tier {@link PRAZO_REENVIO_NFE_AMAZON_MS} (its docblock), and its
 * error envelope is `erroEnvioNfeAmazonSchema` (the conta envelope plus the
 * 409's `motivo`), whose codes have their own copy in `erros.ts`.
 *
 * ## The listing links
 *
 * `vincularSku` (the conta screen) and `vincularItemPedido` (an order line with
 * no produto) link ONE seller SKU to the produto the operator picked; the second
 * takes no SKU, since the route reads it from the stored line. The SKU travels
 * as typed: no trim, no case fold. `confirmarPacote` is ALWAYS sent, `true` only
 * when the caller said exactly that. Their error envelope is
 * `erroVinculoAmazonSchema` (the conta envelope plus `motivo` and, when another
 * produto already holds the SKU, its `produtoId`), with its copy in `erros.ts`.
 *
 * ## Fail closed: an `https:` page never sends to an `http:` backend
 *
 * Every channel client falls back to its `localhost` port when its
 * `NEXT_PUBLIC_*_URL` is missing from a build. Here every call carries the
 * operator's Firebase ID token in the `Authorization` header, so a production
 * build missing the variable would send it to `http://localhost:3011` in clear;
 * {@link resolverBackendAmazon} refuses that combination and the panel says the
 * backend is not configured. It deliberately keys on the PAGE's protocol rather
 * than on `NODE_ENV`: CI's e2e serves a production build over plain http with
 * no `NEXT_PUBLIC_*_URL` set, and its stubbed-backend cases must keep working.
 *
 * ⚠️ This client retries NOTHING. A start mints a single-use state, the
 * status read's retry belongs to the operator (the panel's `RetryAlert`), a
 * label call can be the call that schedules the pickup at Amazon, the stock
 * and price pushes name their tasks per REQUEST, so a second request queues
 * every SKU again, a second run start would re-kick or attach to the run
 * the first may already have claimed, and a second NF-e re-drive inside
 * Amazon's read-after-write lag most likely submits the note again (which is
 * why that call gets a `longo` budget). The two links ARE idempotent, and are
 * still never repeated here: the operator repeats them, told that it is safe.
 * Exactly ONE `fetch` per call.
 */
import { useMemo } from 'react';
import type { z } from 'zod';
import {
  CODIGO_ERRO_PRECO_AMAZON,
  type EnvioEstoqueManualAmazon,
  type EnvioPrecoManualAmazon,
  type ImportacaoManualAmazonAceita,
  type PedidoImportacaoManualAmazon,
  type RespostaImportacaoManualAmazon,
  type RespostaCancelamentoExecucaoPrecoAmazon,
  type RespostaEnvioNfeAmazon,
  type RespostaInicioExecucaoPrecoAmazon,
  type RespostaInicioOAuthAmazon,
  type RespostaVinculoAmazon,
  type ResumoExecucaoPrecoAmazon,
  type StatusContaAmazon,
  envioEstoqueManualAmazonSchema,
  envioPrecoManualAmazonSchema,
  erroContaAmazonSchema,
  erroEnvioNfeAmazonSchema,
  erroEtiquetaAmazonSchema,
  erroPrecoAmazonSchema,
  erroVinculoAmazonSchema,
  importacaoManualAmazonAceitaSchema,
  respostaCancelamentoExecucaoPrecoAmazonSchema,
  respostaEnvioNfeAmazonSchema,
  respostaInicioExecucaoPrecoAmazonSchema,
  respostaInicioOAuthAmazonSchema,
  respostaVinculoAmazonSchema,
  resumoExecucaoPrecoAmazonSchema,
  statusContaAmazonSchema,
  statusImportacaoManualAmazonSchema,
} from '@delfrance/schemas';
import { lerRespostaJson, resumirCampos } from '@delfrance/core/wire';

import { useAuth } from '@/lib/auth/useAuth';
import { filenameFromDisposition } from '@/lib/http/filenameFromDisposition';
import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  mensagemHttpAmazon,
  mensagemHttpEnvioNfeAmazon,
  mensagemHttpEtiquetaAmazon,
  mensagemHttpVinculoAmazon,
} from './erros';

/** The local dev port of `apps/amazon` (`apps/amazon/package.json`). */
export const DEFAULT_AMAZON_URL = 'http://localhost:3011';

/** Every conta route hangs off this prefix (`apps/amazon/proxy.ts` covers `/api/marketplace/*`). */
const CONTA_PATH = '/api/marketplace/amazon/conta';

export const IMPORTACAO_PEDIDO_AMAZON_PATH = '/api/marketplace/amazon/importar-pedido';

/** The Easy Ship label route (step 15, PR 15-d), under the same proxy matcher. */
export const ETIQUETA_AMAZON_PATH = '/api/marketplace/amazon/etiqueta';

/**
 * The manual stock push route (step 12, PR 12-g), under the same proxy matcher:
 * conta-scoped by its BODY, not its path.
 */
export const ENVIO_ESTOQUE_AMAZON_PATH = '/api/marketplace/amazon/enviar-estoque';

/**
 * How long the manual stock push may take, in ms, from the moment the ID token
 * is in hand.
 *
 * The route calls nothing at Amazon: its worst case is Firestore reads and one
 * batch of Cloud Tasks enqueues, and it stops STARTING enqueues 40 s after the
 * request began — a budget it sized against THIS deadline (its own header). So
 * 60 s covers that plus a cold start and the CORS preflight. ⚠️ Never below
 * about 45 s: the route's 40-s budget assumes the answer still has room to
 * arrive. A timeout means the outcome is UNKNOWN — part of the batch may be on
 * the queue — so it is never retried here.
 *
 * A SCALAR on purpose: it is not a `longo` tier (nothing here is
 * non-idempotent: a re-sent request only re-queues tasks that each recompute).
 *
 * The manual price push and the price run's START share it: the price push is
 * the stock push's twin (the same 40-s route budget), and the start does the
 * route's checks, one claim and page 0's ONE enqueue. A start's timeout is just
 * as UNKNOWN (the run may be claimed), which the run's status answers.
 */
export const PRAZO_ENVIO_MANUAL_AMAZON_MS = 60_000;

/**
 * The manual price push route (step 13, PR 13-g), under the same proxy
 * matcher: conta-scoped by its BODY, like the stock push.
 */
export const ENVIO_PRECO_AMAZON_PATH = '/api/marketplace/amazon/enviar-precos';

/** The conta's price run: its start (step 13, PR 13-g), conta-scoped by its BODY. */
export const ATUALIZACAO_PRECOS_AMAZON_PATH = '/api/marketplace/amazon/atualizar-precos';

/** The price run's status, conta-scoped by its ONE query parameter. */
export const STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH = `${ATUALIZACAO_PRECOS_AMAZON_PATH}/status`;

/** The price run's cancel, conta-scoped by its BODY. */
export const CANCELAMENTO_ATUALIZACAO_PRECOS_AMAZON_PATH = `${ATUALIZACAO_PRECOS_AMAZON_PATH}/cancelar`;

/**
 * How long the price run's STATUS read and its CANCEL may take, in ms, from the
 * moment the ID token is in hand.
 *
 * Neither enqueues nor calls Amazon: the status is a few masked reads, the
 * cancel the same reads plus the run's ONE write. 30 s covers that plus a cold
 * start and the CORS preflight. A cancel cut by it has an UNKNOWN outcome (the
 * write may have landed), which the next status read answers.
 *
 * A SCALAR on purpose, like {@link PRAZO_ENVIO_MANUAL_AMAZON_MS}: neither call
 * duplicates an effect when repeated (a second cancel answers the run's phase
 * unchanged), so no `longo` tier applies.
 */
export const PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS = 30_000;

/**
 * The NF-e re-drive route (step 14), under the same proxy matcher:
 * pedido-scoped by its BODY.
 */
export const ENVIO_NFE_AMAZON_PATH = '/api/marketplace/amazon/enviar-nfe';

/**
 * How long the NF-e re-drive may take, in ms, from the moment the ID token is
 * in hand — the `{ longo }` shape the #1094 ceiling guard reads
 * (`packages/config-eslint/rules/http-client-timeout-ceiling.test.js`).
 *
 * A `longo` tier, unlike {@link PRAZO_ENVIO_MANUAL_AMAZON_MS}, because this call
 * is NOT idempotent: its one effect is an UNNAMED enqueue, and a second unnamed
 * enqueue inside Amazon's read-after-write lag most likely submits the NF-e
 * again. The route sets no deadline of its own on that enqueue, and the platform
 * keeps running a request its client left, so a client that gave up while the
 * route still ran would free a second re-drive over a live enqueue. So the
 * client waits past the backend's ceiling (App Hosting's 300-s default;
 * `apps/amazon/apphosting.yaml` pins none) plus the guard's 60-s margin. A
 * slow but successful 202 then reads as a 202, not as an unknown outcome; in
 * the common case the route answers in seconds.
 *
 * The pedido screen's hold after a click is derived from this value
 * (`lib/amazon/reenvioNfe.ts`): raising it raises the hold too.
 */
export const PRAZO_REENVIO_NFE_AMAZON_MS = { longo: 360_000 } as const;

/** The conta screen's link route (step 9), under the same proxy matcher. */
export const VINCULO_SKU_AMAZON_PATH = '/api/marketplace/amazon/vincular';

/** The order line's link route (step 9): pedido-scoped by its BODY. */
export const VINCULO_ITEM_PEDIDO_AMAZON_PATH = '/api/marketplace/amazon/vincular-pedido';

/**
 * How long a link may take, in ms, from the moment the ID token is in hand. The
 * route reads the live listing inside the request, 140 s at Amazon in the worst
 * case; the rest covers its Firestore and Cloud Tasks calls, a cold start and
 * the CORS preflight.
 *
 * A SCALAR, not a `longo` tier: a timeout leaves the outcome unknown, but
 * repeating the call is safe (the link sits at a deterministic id).
 */
export const PRAZO_VINCULO_AMAZON_MS = 180_000;

/** What `vincularSku` sends, and how it can be cancelled. */
export interface PedidoVinculoSkuAmazon {
  /** The Amazon conta (an `integracao` document id). */
  readonly integracaoId: string;
  /** The seller SKU, its EXACT bytes (`skuVinculoAmazonSchema` is the field's rule). */
  readonly sku: string;
  /** The produto the operator picked. */
  readonly produtoId: string;
  /** `true` only on the second request, after an `AMAZON_VINCULO_CONFIRMAR_PACOTE` answer. */
  readonly confirmarPacote?: boolean;
  /** The caller's cancel. */
  readonly signal?: AbortSignal;
}

/** What `vincularItemPedido` sends, and how it can be cancelled. No SKU: the stored line has it. */
export interface PedidoVinculoItemPedidoAmazon {
  /** The ERP pedido DOCUMENT id, never the Amazon order number. */
  readonly pedidoId: string;
  /** The line's Amazon `orderItemId` (its stored `mktplaceId`). */
  readonly orderItemId: string;
  /** The produto the operator picked. */
  readonly produtoId: string;
  /** As {@link PedidoVinculoSkuAmazon.confirmarPacote}. */
  readonly confirmarPacote?: boolean;
  /** The caller's cancel. */
  readonly signal?: AbortSignal;
}

/** What `enviarNfe` sends, and how it can be cancelled. */
export interface PedidoEnvioNfeAmazon {
  /** The ERP pedido DOCUMENT id (the id in the pedido page's URL), never the Amazon order number. */
  readonly pedidoId: string;
  /** The caller's cancel. The pedido screen passes none (the docblock above says why). */
  readonly signal?: AbortSignal;
}

/** What `enviarEstoque` sends, and how it can be cancelled. */
export interface PedidoEnvioEstoqueAmazon {
  /** The Amazon conta (an `integracao` document id). */
  readonly integracaoId: string;
  /** The selected produto document ids (the route answers 1–50 distinct ones). */
  readonly produtoIds: readonly string[];
  /** The caller's cancel (the dialog's "Cancelar"). */
  readonly signal?: AbortSignal;
}

/** What `enviarPrecos` sends, and how it can be cancelled. */
export interface PedidoEnvioPrecoAmazon {
  /** The Amazon conta (an `integracao` document id). */
  readonly integracaoId: string;
  /** The selected produto document ids (the route answers 1–50 distinct ones). */
  readonly produtoIds: readonly string[];
  /** Allow a task to LOWER a listing's price. Always sent, `true` or `false`. */
  readonly baixarPreco: boolean;
  /** The caller's cancel (the dialog's "Cancelar"). */
  readonly signal?: AbortSignal;
}

/** What `atualizarPrecos` sends: the conta and the run's two flags, both always sent. */
export interface PedidoAtualizacaoPrecosAmazon {
  /** The Amazon conta (an `integracao` document id). */
  readonly integracaoId: string;
  /** Allow the run to LOWER prices. */
  readonly baixarPreco: boolean;
  /** Send even when the run's decreases trip the mass-decrease stop. */
  readonly confirmarReducaoEmMassa: boolean;
  /** The caller's cancel. */
  readonly signal?: AbortSignal;
}

/** What the price run's status and cancel send: the conta alone. */
export interface PedidoExecucaoPrecoAmazon {
  /** The Amazon conta (an `integracao` document id). */
  readonly integracaoId: string;
  /** The caller's cancel (a query's own signal, an unmount). */
  readonly signal?: AbortSignal;
}

/**
 * The label's name when the browser cannot read the route's
 * `Content-Disposition` (a backend whose proxy does not expose it).
 */
export const NOME_ETIQUETA_AMAZON_PADRAO = 'amazon-etiqueta.zpl';

/** The ONE type the label route answers its label with: the ZPL as plain text. */
export const TIPO_ETIQUETA_AMAZON = 'text/plain';

/** One Easy Ship label, as the label route answered it. */
export interface EtiquetaAmazon {
  /** The route's bytes, untouched — never decoded to text and back. */
  readonly bytes: Blob;
  /** The route's file name (`amazon-<orderId>.zpl`), else {@link NOME_ETIQUETA_AMAZON_PADRAO}. */
  readonly nomeArquivo: string;
  /**
   * The answer's `Content-Type` AS RECEIVED, a parameter a proxy appended
   * included. Its essence is always {@link TIPO_ETIQUETA_AMAZON} (anything else
   * is refused); it is for a log or a check, never for a consumer that compares
   * it with `==`.
   */
  readonly tipo: string;
}

/**
 * The slice of the backend this app calls — `ConnectionPanel`'s
 * `OAuthContaClient`, plus the label, the manual stock and price pushes, the
 * conta's price run, the NF-e re-drive and the two listing links.
 */
export interface AmazonClient {
  /** The conta's connection status (`PERM.integracao.read`). Never a token or a seller id. */
  conta(contaId: string): Promise<StatusContaAmazon>;
  /**
   * Mint the single-use state and get the Seller Central consent URL
   * (`PERM.integracao.write`). The caller navigates to it.
   */
  oauthStart(contaId: string): Promise<RespostaInicioOAuthAmazon>;
  /**
   * The Easy Ship label of ONE pedido (`PERM.frete.read`; a first schedule also
   * needs `PERM.pedido.write` or `PERM.frete.write`), by the ERP pedido DOCUMENT id. The route asks
   * Amazon inside the request: for an order not scheduled yet the same call
   * schedules the pickup. `signal` aborts it; once it aborted, the call rejects
   * with what the transport rejected with (normally the abort itself), never
   * relabelled a network error.
   */
  etiqueta(pedidoId: string, opts?: { readonly signal?: AbortSignal }): Promise<EtiquetaAmazon>;
  /**
   * Queue the CURRENT stock of the selected produtos for one conta
   * (`PERM.integracao.write`): one row per (family anchor, SKU of the conta),
   * plus the selected ids that produced none. The route only ENQUEUES, so an
   * `enviado` row means its task is on the queue. Sends exactly
   * `{ integracaoId, produtoIds }`. Bounded by {@link PRAZO_ENVIO_MANUAL_AMAZON_MS}
   * (then {@link AmazonTempoEsgotadoError}); once `signal` aborted, the call
   * rejects with what the transport rejected with (normally the abort itself).
   * A non-2xx is an {@link AmazonBackendError} carrying the envelope's code and
   * the backend's own sentence.
   */
  enviarEstoque(pedido: PedidoEnvioEstoqueAmazon): Promise<EnvioEstoqueManualAmazon>;
  /**
   * Queue the CURRENT price of the selected produtos for one conta
   * (`PERM.integracao.write`): the stock push's twin, answered in the same
   * envelope (no price in it: the task computes the price when it runs). Sends
   * exactly `{ integracaoId, produtoIds, baixarPreco }`, the flag always.
   * Bounded by {@link PRAZO_ENVIO_MANUAL_AMAZON_MS}; failures as
   * {@link AmazonClient.enviarEstoque}'s.
   */
  enviarPrecos(pedido: PedidoEnvioPrecoAmazon): Promise<EnvioPrecoManualAmazon>;
  /**
   * Start the conta's price run (`PERM.integracao.write`): 202
   * `{ execucaoId, retomada }` — a run this request claimed, or a stalled live
   * one re-kicked under its STORED flags (`retomada: true`). Sends exactly
   * `{ integracaoId, baixarPreco, confirmarReducaoEmMassa }`, both flags always.
   * A run already in progress is a 409 {@link AmazonBackendError} carrying its
   * `execucaoId`; a work that could not be queued is a 503 carrying a `motivo`.
   * Bounded by {@link PRAZO_ENVIO_MANUAL_AMAZON_MS}.
   */
  atualizarPrecos(
    pedido: PedidoAtualizacaoPrecosAmazon,
  ): Promise<RespostaInicioExecucaoPrecoAmazon>;
  /**
   * The conta's price run as it stands (`PERM.integracao.write`), or `null`
   * when the conta has none — ONLY for the coded 404
   * `AMAZON_PRECO_EXECUCAO_NAO_ENCONTRADA`; any other 404 (a codeless one, an
   * unknown conta) rejects like every other refusal. Bounded by
   * {@link PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS}.
   */
  statusAtualizacaoPrecos(
    pedido: PedidoExecucaoPrecoAmazon,
  ): Promise<ResumoExecucaoPrecoAmazon | null>;
  /**
   * Cancel the conta's price run (`PERM.integracao.write`): `{ execucaoId, fase }`,
   * `fase` being `cancelada`, or the phase of a run it did not cancel, answered
   * unchanged — an ended run with nothing in flight, or a run claimed after the
   * one the first read found (any phase, another `execucaoId`). Sends exactly
   * `{ integracaoId }`, so the answer's `execucaoId` is what says WHICH run it
   * acted on. Bounded by {@link PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS}.
   */
  cancelarAtualizacaoPrecos(
    pedido: PedidoExecucaoPrecoAmazon,
  ): Promise<RespostaCancelamentoExecucaoPrecoAmazon>;
  /**
   * Put ONE pedido's approved sale NF-e back on the NF-e upload queue
   * (`PERM.pedido.write`): 202 `{ enfileirado: true, pedidoId, nfeId }`, `nfeId`
   * being the note the route chose. Queued is not sent: the task decides
   * everything Amazon-side and reports through the pedido's NF-e aviso. Sends
   * exactly `{ pedidoId }`. ONE `fetch`, never repeated (a second re-drive
   * inside Amazon's lag most likely submits the note again). Bounded by
   * {@link PRAZO_REENVIO_NFE_AMAZON_MS}`.longo` (then
   * {@link AmazonTempoEsgotadoError}); once `signal` aborted, the call rejects
   * with what the transport rejected with (normally the abort itself). A non-2xx
   * is an {@link AmazonBackendError} carrying the envelope's code, `issues` and
   * `motivo` (the 409's slug) and the backend's own sentence; a codeless one gets
   * the re-drive's own status sentence.
   */
  enviarNfe(pedido: PedidoEnvioNfeAmazon): Promise<RespostaEnvioNfeAmazon>;
  importarPedidoManual(pedido: PedidoImportacaoManualAmazon): Promise<ImportacaoManualAmazonAceita>;
  statusImportacaoPedidoManual(
    solicitacaoId: string,
    signal?: AbortSignal,
  ): Promise<RespostaImportacaoManualAmazon>;
  /**
   * Link ONE seller SKU of a conta to a produto
   * (`PERM.produto.write | PERM.integracao.write`, both). The answer's
   * `produtoId` is the sellable unit that holds the link, which may not be the
   * produto picked; `reimportacao` is `null`. Sends exactly
   * `{ integracaoId, sku, produtoId, confirmarPacote }`, the flag always.
   * Idempotent on the route (a repeat answers `existente`), and still ONE
   * `fetch`. Bounded by {@link PRAZO_VINCULO_AMAZON_MS}; a timeout and an abort
   * as {@link AmazonClient.enviarNfe}'s. A non-2xx is an
   * {@link AmazonBackendError} carrying the envelope's `motivo` and `produtoId`.
   */
  vincularSku(pedido: PedidoVinculoSkuAmazon): Promise<RespostaVinculoAmazon>;
  /**
   * Link the stored SKU of an order line that has no produto, then queue the
   * order's re-import (`PERM.produto.write | PERM.pedido.write`, both); the
   * answer's `reimportacao` says what became of it. Sends exactly
   * `{ pedidoId, orderItemId, produtoId, confirmarPacote }`, the flag always.
   * Everything else as {@link AmazonClient.vincularSku}.
   */
  vincularItemPedido(pedido: PedidoVinculoItemPedidoAmazon): Promise<RespostaVinculoAmazon>;
}

function logarCorpoNaoJson(path: string, status: number, corpo: string): void {
  console.error(`[amazon] resposta não-JSON em ${path} (HTTP ${String(status)})`, corpo);
}

/** What a log line may carry of a body that was not JSON: its head, or a marker. */
function corpoParaLog(texto: string): string {
  return texto.length === 0 ? '(corpo vazio)' : texto.slice(0, 500);
}

/**
 * Read a response BODY, turning a socket that drops MID-BODY into a network
 * error: a bare `TypeError` there would sail past every `instanceof` in the
 * panel and in the label provider.
 *
 * ⚠️ Wrapping only `fetch` is not enough: the headers can arrive and the socket
 * still drop while the body streams, and `text()` / `blob()` then reject with a
 * bare `TypeError`.
 *
 * Once the CALLER's signal aborted, whatever the read rejects with rethrows
 * untouched (normally the abort itself): the caller tells its own deadline
 * apart from a transport failure by that signal. Any error that is not a
 * `TypeError` is not a transport failure and rethrows too.
 */
async function lerCorpo<T>(ler: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  try {
    return await ler();
  } catch (err) {
    if (signal?.aborted === true) throw err;
    if (err instanceof TypeError) throw new AmazonRedeError(err);
    throw err;
  }
}

/** Who aborted a BOUNDED call, read when a transport step rejects. */
interface Interrupcao {
  /** Our own deadline fired. */
  readonly estourou: () => boolean;
  /** The caller's signal aborted (and our deadline had not fired first). */
  readonly cancelada: () => boolean;
}

/**
 * The deadline and the caller's signal folded into ONE signal for `fetch`, plus
 * who fired it. `encerrar()` must run however the call ends: it clears the timer
 * and unhooks the caller's signal.
 */
function controlarChamada(
  prazoMs: number,
  sinal: AbortSignal | undefined,
): {
  readonly sinal: AbortSignal;
  readonly interrupcao: Interrupcao;
  readonly encerrar: () => void;
} {
  const controle = new AbortController();
  let estourou = false;
  const repassar = () => controle.abort(sinal?.reason);
  if (sinal?.aborted === true) repassar();
  else sinal?.addEventListener('abort', repassar, { once: true });
  const prazo = setTimeout(() => {
    estourou = true;
    controle.abort();
  }, prazoMs);
  return {
    sinal: controle.signal,
    interrupcao: {
      estourou: () => estourou,
      cancelada: () => !estourou && sinal?.aborted === true,
    },
    encerrar: () => {
      clearTimeout(prazo);
      sinal?.removeEventListener('abort', repassar);
    },
  };
}

/**
 * Read a BOUNDED call's body, knowing who may have aborted it.
 *
 * ⚠️ Not {@link lerCorpo}: an abort rejects the body read too, with the abort
 * itself (an `AbortError`, not a `TypeError`), and `lerCorpo` knows only the
 * caller's signal — our deadline firing mid-body would escape as a raw
 * `AbortError` no ladder recognises. Here it becomes the
 * {@link AmazonTempoEsgotadoError} the caller narrows on; the caller's own
 * abort comes back untouched; a socket dropping mid-body is a network error.
 */
async function lerCorpoInterrompivel(res: Response, interrupcao: Interrupcao): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    if (interrupcao.estourou()) throw new AmazonTempoEsgotadoError(err);
    if (interrupcao.cancelada()) throw err;
    if (err instanceof TypeError) throw new AmazonRedeError(err);
    throw err;
  }
}

/** A non-2xx body, read as the shared error envelope. */
function erroHttp(path: string, status: number, texto: string): AmazonBackendError {
  const leitura = lerRespostaJson(texto, erroContaAmazonSchema);
  if (leitura.ok) {
    const env = leitura.data;
    return new AmazonBackendError(env.error, status, env.code, env.issues ?? []);
  }
  // Not our envelope: `verifyCaller`'s codeless 401/403 (`{ error }` only), or a
  // request that never reached a conta route (a proxy page, a platform
  // timeout). A non-JSON body stays on the console and NEVER in `err.message`.
  if (leitura.motivo === 'nao-json') logarCorpoNaoJson(path, status, corpoParaLog(leitura.texto));
  return new AmazonBackendError(mensagemHttpAmazon(status), status, null);
}

/**
 * A non-2xx body of the LABEL route, read as ITS envelope
 * (`erroEtiquetaAmazonSchema`): the conta routes' envelope plus `motivo`, which
 * `erroContaAmazonSchema` would strip. A body that is not the envelope gets the
 * label call's own status sentence, never the conta routes'.
 */
function erroHttpEtiqueta(status: number, texto: string): AmazonBackendError {
  const leitura = lerRespostaJson(texto, erroEtiquetaAmazonSchema);
  if (leitura.ok) {
    const env = leitura.data;
    return new AmazonBackendError(
      env.error,
      status,
      env.code,
      env.issues ?? [],
      env.motivo ?? null,
    );
  }
  if (leitura.motivo === 'nao-json') {
    logarCorpoNaoJson(ETIQUETA_AMAZON_PATH, status, corpoParaLog(leitura.texto));
  }
  return new AmazonBackendError(mensagemHttpEtiquetaAmazon(status), status, null);
}

/**
 * A non-2xx body of a BOUNDED call — the manual stock and price pushes and the
 * price run's start, status and cancel — read as `erroPrecoAmazonSchema`: the
 * conta routes' envelope plus the limit refusal's `detalhes` (the stock push's
 * own envelope, `erroEnvioEstoqueManualAmazonSchema`), plus the price run's
 * `execucaoId` (a 409) and a `motivo` slug (a 503). A SUPERSET of the stock
 * envelope, so a stock refusal parses exactly as before; its two extra fields
 * are simply absent there, and land as `null`. The message is the backend's own
 * sentence, and its meaning is the code's: a manual push's flow codes say that
 * nothing was queued (and, for the limit, name the counts), while the run's say
 * their own — a 409 names a run in progress, and a 503 `motivo` says whether
 * nothing was claimed (`fila-desligada`) or the outcome is unknown
 * (`enfileiramento-incerto`).
 *
 * ⚠️ Anything that fails it falls back to {@link erroHttp}, the plain conta
 * envelope: this app never reads `detalhes`, so a variant this build cannot
 * parse (a `unidade` a newer backend adds) must not cost the code and the
 * sentence — the limit refusal would otherwise turn from `nao-tentado` into a
 * codeless `falha`. A body that is no envelope at all gets the conta routes'
 * status sentence there, and a non-JSON one is logged there.
 */
function erroHttpEnvioManual(path: string, status: number, texto: string): AmazonBackendError {
  const leitura = lerRespostaJson(texto, erroPrecoAmazonSchema);
  if (leitura.ok) {
    const env = leitura.data;
    return new AmazonBackendError(
      env.error,
      status,
      env.code,
      env.issues ?? [],
      env.motivo ?? null,
      env.execucaoId ?? null,
    );
  }
  return erroHttp(path, status, texto);
}

/**
 * A non-2xx body of the NF-e RE-DRIVE route, read as ITS envelope
 * (`erroEnvioNfeAmazonSchema`): the conta routes' envelope plus the 409's
 * `motivo`, which `erroContaAmazonSchema` would strip. A body that is not the
 * envelope gets the re-drive's own status sentence
 * ({@link mensagemHttpEnvioNfeAmazon}), never the conta routes' (whose 403
 * names another permission and whose 5xx invites a retry); a non-JSON body is
 * logged and never reaches the message.
 */
function erroHttpEnvioNfe(status: number, texto: string): AmazonBackendError {
  const leitura = lerRespostaJson(texto, erroEnvioNfeAmazonSchema);
  if (leitura.ok) {
    const env = leitura.data;
    return new AmazonBackendError(
      env.error,
      status,
      env.code,
      env.issues ?? [],
      env.motivo ?? null,
    );
  }
  if (leitura.motivo === 'nao-json') {
    logarCorpoNaoJson(ENVIO_NFE_AMAZON_PATH, status, corpoParaLog(leitura.texto));
  }
  return new AmazonBackendError(mensagemHttpEnvioNfeAmazon(status), status, null);
}

/**
 * A non-2xx body of a LINK route, read as ITS envelope
 * (`erroVinculoAmazonSchema`): the conta routes' envelope plus `motivo` and
 * `produtoId`, which `erroContaAmazonSchema` would strip. A body that is not the
 * envelope gets the link's own status sentence.
 */
function erroHttpVinculo(path: string, status: number, texto: string): AmazonBackendError {
  const leitura = lerRespostaJson(texto, erroVinculoAmazonSchema);
  if (leitura.ok) {
    const env = leitura.data;
    return new AmazonBackendError(
      env.error,
      status,
      env.code,
      env.issues ?? [],
      env.motivo ?? null,
      null,
      env.produtoId ?? null,
    );
  }
  if (leitura.motivo === 'nao-json') logarCorpoNaoJson(path, status, corpoParaLog(leitura.texto));
  return new AmazonBackendError(mensagemHttpVinculoAmazon(status), status, null);
}

/** A `Content-Type`'s MIME essence — lower-cased, parameters dropped. */
function essenciaDoTipo(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

/**
 * Whether a `Content-Type` is the label route's label: its ESSENCE exactly
 * {@link TIPO_ETIQUETA_AMAZON}, so `text/plain; charset=utf-8` (a parameter a
 * proxy may append) passes and `text/plainx`, `text/html` or an absent header
 * do not.
 */
export function ehTipoEtiquetaAmazon(contentType: string | null): contentType is string {
  return contentType !== null && essenciaDoTipo(contentType) === TIPO_ETIQUETA_AMAZON;
}

/** How many leading bytes the markup sniff reads. */
const CABECA_DO_SNIFF_BYTES = 512;

/** Space, tab, line feed and carriage return: what may precede a ZPL's first command. */
const BRANCOS: ReadonlySet<number> = new Set([0x20, 0x09, 0x0a, 0x0d]);

/** `<` (an HTML page) and `{` (a JSON body): never the first byte of a label. */
const INICIOS_DE_MARCACAO: ReadonlySet<number> = new Set([0x3c, 0x7b]);

/** The first byte of `bytes` that is not blank, or `null` when its head is empty or all blank. */
async function primeiroByteVisivel(bytes: Blob): Promise<number | null> {
  const cabeca = new Uint8Array(await bytes.slice(0, CABECA_DO_SNIFF_BYTES).arrayBuffer());
  for (const byte of cabeca) if (!BRANCOS.has(byte)) return byte;
  return null;
}

/** The sentence of a 200 the label call refuses: what happened, and the way out. */
function etiquetaRecusada(status: number, oQue: string): AmazonRespostaInvalidaError {
  return new AmazonRespostaInvalidaError(
    `O backend da Amazon respondeu HTTP ${String(status)} ${oQue} — o pedido não chegou à rota ` +
      'esperada, ou o backend e esta tela estão em versões diferentes. Imprima a etiqueta pela ' +
      'Seller Central e avise o suporte.',
    status,
    [],
  );
}

/** What a bounded call sends: a JSON body (POST), or nothing (GET). */
type EnvioComPrazo =
  | { readonly method: 'POST'; readonly corpo: Readonly<Record<string, unknown>> }
  | { readonly method: 'GET' };

/** A 2xx body read against its schema, or the one error each failure earns. */
function lerCorpoJson<S extends z.ZodType>(
  path: string,
  status: number,
  texto: string,
  schema: S,
): z.infer<S> {
  const leitura = lerRespostaJson(texto, schema);
  if (leitura.ok) return leitura.data;

  if (leitura.motivo !== 'formato') {
    // EMPTY and NON-JSON share this branch: neither is version skew — in both
    // the request failed to reach a route that answers JSON, so neither may
    // tell the operator to deploy anything.
    logarCorpoNaoJson(
      path,
      status,
      leitura.motivo === 'nao-json' ? corpoParaLog(leitura.texto) : '(corpo vazio)',
    );
    throw new AmazonRespostaInvalidaError(
      `O backend da Amazon respondeu HTTP ${String(status)} sem um corpo JSON — o pedido não ` +
        'chegou à rota esperada. Atualize a página e, se continuar, avise o suporte.',
      status,
      [],
    );
  }

  throw new AmazonRespostaInvalidaError(
    'O backend da Amazon respondeu num formato que este aplicativo não reconhece. Campos ' +
      `inválidos: ${resumirCampos(leitura.campos)}. Normalmente isso significa que o backend e ` +
      'esta tela estão em versões diferentes — faça o deploy de `apps/amazon` e recarregue a página.',
    status,
    leitura.campos,
  );
}

/** The schemes a consent URL may use. Anything else (`javascript:`, `data:`) is never navigated to. */
const PROTOCOLOS_DE_CONSENTIMENTO: ReadonlySet<string> = new Set(['https:', 'http:']);

/** A URL's scheme (`'https:'`), or `''` when the WHATWG parser refuses it. */
function protocoloDe(url: string): string {
  try {
    return new URL(url).protocol;
  } catch (err) {
    // The WHATWG URL parser throws exactly a TypeError on an unparseable input.
    if (err instanceof TypeError) return '';
    throw err;
  }
}

/**
 * The start answer, one step past the schema: `z.string().url()` admits any
 * scheme a WHATWG parser accepts, `javascript:` included, and the panel hands
 * this string straight to `window.location.assign`. The consent URL is always
 * an `https:` Seller Central page; `http:` stays allowed for a stubbed local
 * path (the e2e). A schema-valid answer with another scheme is a 2xx this app
 * refuses to act on — the same class as a wrong shape.
 */
function exigirUrlNavegavel(
  path: string,
  status: number,
  resposta: RespostaInicioOAuthAmazon,
): RespostaInicioOAuthAmazon {
  if (PROTOCOLOS_DE_CONSENTIMENTO.has(protocoloDe(resposta.authorizeUrl))) return resposta;
  console.error(`[amazon] authorizeUrl com esquema recusado em ${path}`);
  throw new AmazonRespostaInvalidaError(
    'O backend da Amazon devolveu um endereço de consentimento que não é http(s); a navegação ' +
      'foi recusada. Avise o suporte.',
    status,
    ['authorizeUrl'],
  );
}

/**
 * The client for the `apps/amazon` routes this app calls (the header's table).
 *
 * @param baseUrl the backend's origin (a trailing `/` is dropped).
 * @param obterIdToken the operator's Firebase ID token, read per call.
 * @param fetchImpl the transport; the global `fetch` unless a test injects one.
 */
export function criarClienteAmazon(
  baseUrl: string,
  obterIdToken: () => Promise<string>,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): AmazonClient {
  const base = baseUrl.replace(/\/$/, '');

  /**
   * One JSON round trip.
   *
   * ⚠️ `obterIdToken()` stays OUTSIDE the try: a token failure is a
   * `FirebaseError`, not a transport failure, and relabelling it a network
   * error would send the operator to check a connection that is fine.
   */
  async function chamar(method: 'GET' | 'POST', path: string): Promise<Response> {
    const idToken = await obterIdToken();
    try {
      return await fetchImpl(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
      });
    } catch (err) {
      // `cause` keeps the transport's own error for a debugger; the message is
      // fixed (see the class).
      throw new AmazonRedeError(err);
    }
  }

  async function ler<S extends z.ZodType>(
    method: 'GET' | 'POST',
    path: string,
    schema: S,
  ): Promise<{ readonly status: number; readonly corpo: z.infer<S> }> {
    const res = await chamar(method, path);
    const texto = await lerCorpo(() => res.text());
    if (!res.ok) throw erroHttp(path, res.status, texto);
    return { status: res.status, corpo: lerCorpoJson(path, res.status, texto, schema) };
  }

  /**
   * The label call: 200 = the label's bytes; anything else fails.
   *
   * ⚠️ The 200 is the one success path a schema cannot reach — the body is
   * bytes — so what can still go wrong is checked by hand, and each check
   * throws {@link AmazonRespostaInvalidaError}, NEVER a `Blob` a printer would
   * be fed: a 2xx other than 200; a type whose essence is not
   * {@link TIPO_ETIQUETA_AMAZON} (a proxy's HTML, a JSON body); an empty or
   * blank body; a body whose first visible byte is `<` or `{` (markup served
   * as text). The bytes are read with `blob()`, never `text()`: a decode and
   * re-encode would rewrite every byte that is not valid UTF-8.
   *
   * Nothing of a refused 200's BODY is logged: a refused type logs its essence,
   * a markup body its byte count, never a byte of it (a label's text carries a
   * buyer's name and address).
   *
   * Once the caller's `signal` aborted, the call rejects with what the transport
   * rejected with — normally the abort ITSELF — in flight and during the body
   * read alike; any other transport failure is {@link AmazonRedeError}; a
   * non-2xx is {@link AmazonBackendError} carrying the envelope's `motivo`.
   */
  async function etiqueta(
    pedidoId: string,
    opts: { readonly signal?: AbortSignal } = {},
  ): Promise<EtiquetaAmazon> {
    const { signal } = opts;
    const idToken = await obterIdToken();
    let res: Response;
    try {
      res = await fetchImpl(`${base}${ETIQUETA_AMAZON_PATH}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pedidoId }),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (err) {
      if (signal?.aborted === true) throw err;
      throw new AmazonRedeError(err);
    }

    if (!res.ok) throw erroHttpEtiqueta(res.status, await lerCorpo(() => res.text(), signal));
    if (res.status !== 200) throw etiquetaRecusada(res.status, 'em vez da etiqueta');

    const tipo = res.headers.get('content-type');
    if (!ehTipoEtiquetaAmazon(tipo)) {
      const recebido = tipo === null ? 'ausente' : essenciaDoTipo(tipo).slice(0, 80);
      console.error(`[amazon] etiqueta com tipo recusado em ${ETIQUETA_AMAZON_PATH}`, recebido);
      throw etiquetaRecusada(res.status, `sem uma etiqueta ZPL (tipo ${recebido})`);
    }

    const bytes = await lerCorpo(() => res.blob(), signal);
    // An empty body has no visible byte either: one check refuses both.
    const primeiro = await primeiroByteVisivel(bytes);
    if (primeiro === null) {
      throw etiquetaRecusada(res.status, 'sem a etiqueta (corpo vazio ou em branco)');
    }
    if (INICIOS_DE_MARCACAO.has(primeiro)) {
      console.error(`[amazon] etiqueta com marcação em ${ETIQUETA_AMAZON_PATH}`, bytes.size);
      throw etiquetaRecusada(res.status, 'com uma página ou um JSON em vez da etiqueta ZPL');
    }

    return {
      bytes,
      nomeArquivo:
        filenameFromDisposition(res.headers.get('content-disposition')) ??
        NOME_ETIQUETA_AMAZON_PADRAO,
      tipo,
    };
  }

  /**
   * One BOUNDED round trip (the manual pushes, the price run, the NF-e re-drive
   * and the links): ONE `fetch`, never repeated, and its body read as text
   * through the same interruption.
   * A JSON POST sends `{ Authorization, Content-Type }` and the body; a GET
   * sends `{ Authorization, Accept }` and none.
   *
   * Kept apart from {@link chamar} on purpose: the conta calls send no body and
   * no signal, and their headers are pinned as they are.
   *
   * ⚠️ The deadline starts AFTER the ID token, so a slow session refresh never
   * eats it — and never turns into a "tempo esgotado". `obterIdToken()` stays
   * outside every try, as in {@link chamar}.
   *
   * Outcomes: our deadline (before the answer or during its body) ⇒
   * {@link AmazonTempoEsgotadoError}; the caller's abort ⇒ rethrown untouched;
   * any other transport failure ⇒ {@link AmazonRedeError}; otherwise the
   * answer's status and body text, for the caller to read.
   *
   * @param urlPath the path the request goes to, its query included.
   */
  async function chamarComPrazo(
    urlPath: string,
    envio: EnvioComPrazo,
    prazoMs: number,
    sinal: AbortSignal | undefined,
  ): Promise<{ readonly status: number; readonly ok: boolean; readonly texto: string }> {
    const idToken = await obterIdToken();
    const controle = controlarChamada(prazoMs, sinal);
    const { interrupcao } = controle;
    try {
      let res: Response;
      try {
        res = await fetchImpl(
          `${base}${urlPath}`,
          envio.method === 'POST'
            ? {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${idToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify(envio.corpo),
                signal: controle.sinal,
              }
            : {
                method: 'GET',
                headers: { Authorization: `Bearer ${idToken}`, Accept: 'application/json' },
                signal: controle.sinal,
              },
        );
      } catch (err) {
        if (interrupcao.estourou()) throw new AmazonTempoEsgotadoError(err);
        if (interrupcao.cancelada()) throw err;
        // `cause` keeps the transport's own error; the message is fixed.
        throw new AmazonRedeError(err);
      }
      const texto = await lerCorpoInterrompivel(res, interrupcao);
      return { status: res.status, ok: res.ok, texto };
    } finally {
      controle.encerrar();
    }
  }

  /**
   * One BOUNDED JSON POST through {@link chamarComPrazo}: a non-2xx ⇒
   * {@link erroHttpEnvioManual}; a 2xx off `schema` ⇒
   * {@link AmazonRespostaInvalidaError}.
   */
  async function postarComPrazo<S extends z.ZodType>(
    path: string,
    corpo: Readonly<Record<string, unknown>>,
    schema: S,
    prazoMs: number,
    sinal: AbortSignal | undefined,
  ): Promise<z.infer<S>> {
    const { status, ok, texto } = await chamarComPrazo(
      path,
      { method: 'POST', corpo },
      prazoMs,
      sinal,
    );
    if (!ok) throw erroHttpEnvioManual(path, status, texto);
    return lerCorpoJson(path, status, texto, schema);
  }

  /**
   * The price run's status: one BOUNDED GET with the conta as its ONE query
   * parameter, percent-encoded (the route's query is strict: one parameter,
   * given once).
   *
   * ⚠️ `null` ONLY for the coded 404 `AMAZON_PRECO_EXECUCAO_NAO_ENCONTRADA` —
   * the conta has no run. A codeless 404 (a backend that predates the route, a
   * proxy page) or the conta's own 404 is a refusal like any other: reading
   * those as "no run" would show an empty card over a conta whose run nobody
   * can see.
   */
  async function statusAtualizacaoPrecos({
    integracaoId,
    signal,
  }: PedidoExecucaoPrecoAmazon): Promise<ResumoExecucaoPrecoAmazon | null> {
    const path = STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH;
    const { status, ok, texto } = await chamarComPrazo(
      `${path}?integracaoId=${encodeURIComponent(integracaoId)}`,
      { method: 'GET' },
      PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS,
      signal,
    );
    if (!ok) {
      // Errors and logs name the route itself, without its query.
      const err = erroHttpEnvioManual(path, status, texto);
      if (err.status === 404 && err.codigo === CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA) {
        return null;
      }
      throw err;
    }
    return lerCorpoJson(path, status, texto, resumoExecucaoPrecoAmazonSchema);
  }

  /**
   * The NF-e re-drive: one BOUNDED POST of exactly `{ pedidoId }`, under the
   * `longo` budget. Its refusals are read by {@link erroHttpEnvioNfe} (the
   * route's own envelope, `motivo` kept), never by the pushes' reader.
   */
  async function enviarNfe({
    pedidoId,
    signal,
  }: PedidoEnvioNfeAmazon): Promise<RespostaEnvioNfeAmazon> {
    const path = ENVIO_NFE_AMAZON_PATH;
    const { status, ok, texto } = await chamarComPrazo(
      path,
      { method: 'POST', corpo: { pedidoId } },
      PRAZO_REENVIO_NFE_AMAZON_MS.longo,
      signal,
    );
    if (!ok) throw erroHttpEnvioNfe(status, texto);
    return lerCorpoJson(path, status, texto, respostaEnvioNfeAmazonSchema);
  }

  /** One link: a BOUNDED POST whose refusals {@link erroHttpVinculo} reads. */
  async function vincular(
    path: string,
    corpo: Readonly<Record<string, unknown>>,
    sinal: AbortSignal | undefined,
  ): Promise<RespostaVinculoAmazon> {
    const { status, ok, texto } = await chamarComPrazo(
      path,
      { method: 'POST', corpo },
      PRAZO_VINCULO_AMAZON_MS,
      sinal,
    );
    if (!ok) throw erroHttpVinculo(path, status, texto);
    return lerCorpoJson(path, status, texto, respostaVinculoAmazonSchema);
  }

  const caminhoDaConta = (contaId: string) => `${CONTA_PATH}/${encodeURIComponent(contaId)}`;

  return {
    conta: async (contaId) =>
      (await ler('GET', caminhoDaConta(contaId), statusContaAmazonSchema)).corpo,
    oauthStart: async (contaId) => {
      const path = `${caminhoDaConta(contaId)}/oauth/start`;
      const { status, corpo } = await ler('POST', path, respostaInicioOAuthAmazonSchema);
      return exigirUrlNavegavel(path, status, corpo);
    },
    etiqueta,
    // Every body below is built FIELD BY FIELD from the names its strict route
    // reads: a key the caller's object also carries (a dialog's
    // `reenviarComErro` or `incluirNaoPublicados`) never reaches it.
    enviarEstoque: ({ integracaoId, produtoIds, signal }) =>
      postarComPrazo(
        ENVIO_ESTOQUE_AMAZON_PATH,
        { integracaoId, produtoIds: [...produtoIds] },
        envioEstoqueManualAmazonSchema,
        PRAZO_ENVIO_MANUAL_AMAZON_MS,
        signal,
      ),
    enviarPrecos: ({ integracaoId, produtoIds, baixarPreco, signal }) =>
      postarComPrazo(
        ENVIO_PRECO_AMAZON_PATH,
        { integracaoId, produtoIds: [...produtoIds], baixarPreco },
        envioPrecoManualAmazonSchema,
        PRAZO_ENVIO_MANUAL_AMAZON_MS,
        signal,
      ),
    atualizarPrecos: ({ integracaoId, baixarPreco, confirmarReducaoEmMassa, signal }) =>
      postarComPrazo(
        ATUALIZACAO_PRECOS_AMAZON_PATH,
        { integracaoId, baixarPreco, confirmarReducaoEmMassa },
        respostaInicioExecucaoPrecoAmazonSchema,
        PRAZO_ENVIO_MANUAL_AMAZON_MS,
        signal,
      ),
    statusAtualizacaoPrecos,
    cancelarAtualizacaoPrecos: ({ integracaoId, signal }) =>
      postarComPrazo(
        CANCELAMENTO_ATUALIZACAO_PRECOS_AMAZON_PATH,
        { integracaoId },
        respostaCancelamentoExecucaoPrecoAmazonSchema,
        PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS,
        signal,
      ),
    enviarNfe,
    importarPedidoManual: async ({ integracaoId, amazonOrderId, solicitacaoId }) => {
      const path = IMPORTACAO_PEDIDO_AMAZON_PATH;
      const { status, ok, texto } = await chamarComPrazo(
        path,
        { method: 'POST', corpo: { integracaoId, amazonOrderId, solicitacaoId } },
        30_000,
        undefined,
      );
      if (!ok) throw erroHttp(path, status, texto);
      return lerCorpoJson(path, status, texto, importacaoManualAmazonAceitaSchema);
    },
    statusImportacaoPedidoManual: async (solicitacaoId, signal) => {
      const path = `${IMPORTACAO_PEDIDO_AMAZON_PATH}/status`;
      const { status, ok, texto } = await chamarComPrazo(
        `${path}?solicitacaoId=${encodeURIComponent(solicitacaoId)}`,
        { method: 'GET' },
        15_000,
        signal,
      );
      if (!ok) throw erroHttp(path, status, texto);
      return lerCorpoJson(path, status, texto, statusImportacaoManualAmazonSchema);
    },
    vincularSku: ({ integracaoId, sku, produtoId, confirmarPacote, signal }) =>
      vincular(
        VINCULO_SKU_AMAZON_PATH,
        { integracaoId, sku, produtoId, confirmarPacote: confirmarPacote === true },
        signal,
      ),
    vincularItemPedido: ({ pedidoId, orderItemId, produtoId, confirmarPacote, signal }) =>
      vincular(
        VINCULO_ITEM_PEDIDO_AMAZON_PATH,
        { pedidoId, orderItemId, produtoId, confirmarPacote: confirmarPacote === true },
        signal,
      ),
  };
}

/** Why there is no client although someone is logged in. */
export type MotivoBackendAmazonIndisponivel =
  /** The page is `https:` and the backend URL is plain `http:` — the ID token would travel in clear. */
  | 'inseguro'
  /** `NEXT_PUBLIC_AMAZON_URL` is not an `http(s)` URL at all. */
  | 'url-invalida';

export type BackendAmazon =
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly motivo: MotivoBackendAmazonIndisponivel };

/**
 * Which backend URL this page may talk to, or why none.
 *
 * - an unset (or blank) variable falls back to {@link DEFAULT_AMAZON_URL}, like
 *   every channel client;
 * - an `https:` page and an `http:` backend is REFUSED (`inseguro`);
 * - an `http:` page may talk to either (local dev, and CI's e2e build).
 *
 * Pure: the page protocol is a parameter, so the rule is testable without a
 * browser.
 */
export function resolverBackendAmazon(
  protocoloDaPagina: string,
  urlConfigurada: string | undefined,
): BackendAmazon {
  const baseUrl =
    urlConfigurada === undefined || urlConfigurada.trim() === ''
      ? DEFAULT_AMAZON_URL
      : urlConfigurada.trim();
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch (err) {
    // The WHATWG URL parser throws exactly a TypeError on an unparseable input.
    if (err instanceof TypeError) return { ok: false, motivo: 'url-invalida' };
    throw err;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, motivo: 'url-invalida' };
  }
  if (protocoloDaPagina === 'https:' && url.protocol === 'http:') {
    return { ok: false, motivo: 'inseguro' };
  }
  return { ok: true, baseUrl };
}

export interface EstadoBackendAmazon {
  /** The client, or `null` while logged out or when the backend is unusable. */
  readonly client: AmazonClient | null;
  /** Set only when someone IS logged in and still there is no client. */
  readonly indisponivel: MotivoBackendAmazonIndisponivel | null;
}

/**
 * The client plus the reason it is missing — what the panel renders from, so it
 * can tell "still signing in" (no reason) from "this build cannot talk to the
 * backend safely" (a reason, and an Alert).
 *
 * `window` is read only once a user exists, which never happens during the
 * server render of this client component.
 */
export function useBackendAmazon(): EstadoBackendAmazon {
  const { user } = useAuth();
  return useMemo(() => {
    if (!user) return { client: null, indisponivel: null };
    const backend = resolverBackendAmazon(
      window.location.protocol,
      process.env.NEXT_PUBLIC_AMAZON_URL,
    );
    if (!backend.ok) return { client: null, indisponivel: backend.motivo };
    return {
      client: criarClienteAmazon(backend.baseUrl, () => user.getIdToken()),
      indisponivel: null,
    };
  }, [user]);
}

/** {@link useBackendAmazon}'s client alone: `null` while logged out or when unusable. */
export function useAmazonClient(): AmazonClient | null {
  return useBackendAmazon().client;
}
