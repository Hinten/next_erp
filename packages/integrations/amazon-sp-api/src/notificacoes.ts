/**
 * Notifications API v1 (`notifications.json`): the four calls that SUBSCRIBE the
 * seller to push (master plan W5, §4.26 "manual, by a person"), and nothing
 * else. Their one consumer is the person-run script in `apps/amazon`
 * (`notificacoes:assinar`); no flow, task or route calls them. Written from the
 * model and the notifications survey (`.master_plans/amazon/evidence/
 * survey-b-notifications-aws.md` §1–2), never from a live call (D11).
 *
 * | helper | call | credential |
 * | --- | --- | --- |
 * | {@link listarDestinosAmazon} | `getDestinations`, `GET /notifications/v1/destinations` | GRANTLESS (`trocarCredenciaisCliente`) |
 * | {@link criarDestinoSqsAmazon} | `createDestination`, `POST /notifications/v1/destinations` | GRANTLESS |
 * | {@link lerAssinaturaAmazon} | `getSubscription`, `GET /notifications/v1/subscriptions/{type}` | the SELLER's LWA access token |
 * | {@link criarAssinaturaAmazon} | `createSubscription`, `POST /notifications/v1/subscriptions/{type}` | the SELLER's LWA access token |
 *
 * Every operation: 1 request per second, burst 5. The two reads go through the
 * READ client, the two writes through the WRITE client (`escrita.ts`); the
 * credential each client sends is the caller's choice, as for every helper.
 *
 * ## Closed inputs
 *
 * - The notification type is one of {@link TIPO_NOTIFICACAO_AMAZON}, and its
 *   payload version is READ from {@link VERSAO_PAYLOAD_NOTIFICACAO_AMAZON}, never
 *   taken from the caller: `ORDER_CHANGE` is `1.0` (the survey's table);
 *   `FEED_PROCESSING_FINISHED` is `2020-09-04`, the version its notification
 *   schema and example use (the type page's heading says `1.0`: a documented
 *   discrepancy, so the version the receiver's parser was written from wins).
 * - The SQS ARN must match {@link ARN_FILA_SQS_AMAZON_REGEX}: a standard queue
 *   (a `.fifo` name is refused: SP-API does not deliver to FIFO), the `aws`
 *   partition, a 12-digit account. Stricter than the model's `^arn:aws:sqs:\S+:\S+:\S+`.
 * - No `processingDirective` is ever sent: every `ORDER_CHANGE` is delivered
 *   (the receiver re-fetches the order whatever changed). One READ back on an
 *   existing subscription is reported by {@link assinaturaComFiltroAmazon}.
 *
 * ## What this module does NOT decide
 *
 * Whether a destination or a subscription is due, and what a 409 means, is the
 * caller's: a write here is sent once, and its outcome classifies as the write
 * client's (`escrita.ts`). A cut or failed write MAY HAVE LANDED; the caller
 * re-reads ({@link listarDestinosAmazon}, {@link lerAssinaturaAmazon}) instead of
 * repeating it.
 *
 * ## The response is TOLERANT
 *
 * `.passthrough()` everywhere, every field the caller does not decide on
 * `.nullish()`. A destination's `resource.sqs.arn` names the account that owns
 * the queue: this package never logs (the app's redactor keeps an unlisted
 * operation's excerpt to keys only).
 */
import { z } from 'zod';

import type { RespostaSpApi, SpApiLeituraClient } from './client';
import { AmazonConfigError, AmazonNotFoundError } from './errors';
import type { SpApiEscritaClient } from './escrita';

/** The notification types this package subscribes, by role. */
export const TIPO_NOTIFICACAO_AMAZON = {
  /** Order changes: the push intake (D4). */
  pedido: 'ORDER_CHANGE',
  /** A feed reached a terminal status: the feed wake-up (step 12a). */
  resultadoFeed: 'FEED_PROCESSING_FINISHED',
} as const;

export type TipoNotificacaoAmazon =
  (typeof TIPO_NOTIFICACAO_AMAZON)[keyof typeof TIPO_NOTIFICACAO_AMAZON];

/** The payload version subscribed for each type (module header, "Closed inputs"). */
export const VERSAO_PAYLOAD_NOTIFICACAO_AMAZON = {
  ORDER_CHANGE: '1.0',
  FEED_PROCESSING_FINISHED: '2020-09-04',
} as const satisfies Record<TipoNotificacaoAmazon, string>;

const TIPOS: ReadonlySet<string> = new Set<string>(Object.values(TIPO_NOTIFICACAO_AMAZON));

/** Whether `valor` is one of {@link TIPO_NOTIFICACAO_AMAZON}, exactly. */
export function ehTipoNotificacaoAmazon(valor: unknown): valor is TipoNotificacaoAmazon {
  return typeof valor === 'string' && TIPOS.has(valor);
}

/** The models' `operationId`s: each call's label on the observer's event. */
export const OPERACAO_LER_DESTINOS = 'getDestinations';
export const OPERACAO_CRIAR_DESTINO = 'createDestination';
export const OPERACAO_LER_ASSINATURA = 'getSubscription';
export const OPERACAO_CRIAR_ASSINATURA = 'createSubscription';

/** The two collections' paths. A subscription's path adds the type as ONE segment. */
export const CAMINHO_DESTINOS = '/notifications/v1/destinations';
export const CAMINHO_ASSINATURAS = '/notifications/v1/subscriptions';

/**
 * A standard SQS queue's ARN in the `aws` partition: region, 12-digit account,
 * queue name of 1–80 letters, digits, `-` and `_` (so never a `.fifo` name).
 */
export const ARN_FILA_SQS_AMAZON_REGEX =
  /^arn:aws:sqs:[a-z]{2}(?:-[a-z]+)+-[0-9]:[0-9]{12}:[A-Za-z0-9_-]{1,80}$/;

/** A destination name: the model's 1–256, held to visible ASCII. */
const NOME_DESTINO = /^[\x21-\x7E]{1,256}$/;

/** A destination id as it travels in a body: visible ASCII, 1–256. */
const ID_DESTINO = /^[\x21-\x7E]{1,256}$/;

/** Whether `valor` is an SQS ARN this package will register (module header). */
export function arnFilaSqsAmazonValido(valor: unknown): valor is string {
  return typeof valor === 'string' && ARN_FILA_SQS_AMAZON_REGEX.test(valor);
}

/** One `Destination`, tolerant. */
const destinoNotificacaoSchema = z
  .object({
    name: z.string().nullish(),
    destinationId: z.string().min(1),
    resource: z
      .object({
        sqs: z.object({ arn: z.string().nullish() }).passthrough().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

export type DestinoNotificacaoAmazon = z.infer<typeof destinoNotificacaoSchema>;

/** `GetDestinationsResponse`: `payload` is the list (absent reads as empty). */
export const destinosNotificacaoAmazonSchema = z
  .object({ payload: z.array(destinoNotificacaoSchema).nullish() })
  .passthrough();

/** `CreateDestinationResponse`: a 2xx without its destination is a schema failure. */
export const destinoCriadoAmazonSchema = z
  .object({ payload: destinoNotificacaoSchema })
  .passthrough();

/**
 * One `Subscription`, tolerant; its three required fields required. Its
 * optional `processingDirective` is READ, never sent, and kept exactly as
 * Amazon answered it: only its presence is decided on
 * ({@link assinaturaComFiltroAmazon}).
 */
const assinaturaNotificacaoSchema = z
  .object({
    subscriptionId: z.string().min(1),
    payloadVersion: z.string().min(1),
    destinationId: z.string().min(1),
    processingDirective: z.unknown().nullish(),
  })
  .passthrough();

export type AssinaturaNotificacaoAmazon = z.infer<typeof assinaturaNotificacaoSchema>;

/**
 * Whether a subscription carries a `processingDirective`: any value other than
 * absent or `null`. A directive is a filter (an `eventFilter`, e.g.
 * `orderChangeTypes: ['BuyerRequestedChange']`, or a CEL `filterExpression`), so
 * the subscription delivers only PART of its type's events. This package never
 * sends one (module header), so a subscription that has one was made elsewhere,
 * and the caller must not count it as "every event is pushed".
 *
 * Deliberately coarse: ANY directive counts, even `{}` or a filter that happens
 * to list every change type. Whether a filter is equivalent to "everything" is a
 * person's reading, not this package's.
 */
export function assinaturaComFiltroAmazon(a: AssinaturaNotificacaoAmazon): boolean {
  return a.processingDirective !== undefined && a.processingDirective !== null;
}

/** `GetSubscriptionResponse` / `CreateSubscriptionResponse`: the subscription in `payload`. */
export const assinaturaNotificacaoAmazonSchema = z
  .object({ payload: assinaturaNotificacaoSchema })
  .passthrough();

function exigirTipo(tipo: unknown, operacao: string): TipoNotificacaoAmazon {
  if (!ehTipoNotificacaoAmazon(tipo)) {
    throw new AmazonConfigError('notificacao', { operacao, refCredencial: null });
  }
  return tipo;
}

/**
 * `getDestinations`, through the READ client built with a GRANTLESS token. Every
 * destination of the APPLICATION (not of a seller). Every failure is the
 * client's own class.
 */
export async function listarDestinosAmazon(
  leitor: SpApiLeituraClient,
  sinal?: AbortSignal,
): Promise<readonly DestinoNotificacaoAmazon[]> {
  const r = await leitor.get({
    operacao: OPERACAO_LER_DESTINOS,
    caminho: CAMINHO_DESTINOS,
    schema: destinosNotificacaoAmazonSchema,
    sinal,
  });
  return r.dados.payload ?? [];
}

/**
 * Every destination whose `resource.sqs.arn` EQUALS `arnFila` (no trim, no
 * fold), in Amazon's order. Pure. More than one is the caller's to refuse.
 */
export function destinosDaFilaAmazon(
  destinos: readonly DestinoNotificacaoAmazon[],
  arnFila: string,
): readonly DestinoNotificacaoAmazon[] {
  return destinos.filter((d) => d.resource?.sqs?.arn === arnFila);
}

export interface EntradaDestinoSqsAmazon {
  /** The destination's name: 1–256 visible ASCII. */
  readonly nome: string;
  /** The queue: {@link ARN_FILA_SQS_AMAZON_REGEX}. */
  readonly arnFila: string;
}

/**
 * `createDestination` for ONE SQS queue, through the WRITE client built with a
 * GRANTLESS token. The body is exactly `{ name, resourceSpecification: { sqs: {
 * arn } } }`, built from the two checked fields. Sent once (module header).
 */
export async function criarDestinoSqsAmazon(
  escritor: SpApiEscritaClient,
  entrada: EntradaDestinoSqsAmazon,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<z.infer<typeof destinoCriadoAmazonSchema>>> {
  const operacao = OPERACAO_CRIAR_DESTINO;
  const { nome, arnFila } = entrada;
  if (typeof nome !== 'string' || !NOME_DESTINO.test(nome) || !arnFilaSqsAmazonValido(arnFila)) {
    throw new AmazonConfigError('notificacao', { operacao, refCredencial: null });
  }
  const corpo = JSON.stringify({ name: nome, resourceSpecification: { sqs: { arn: arnFila } } });
  return escritor.post({
    operacao,
    caminho: CAMINHO_DESTINOS,
    corpo,
    schema: destinoCriadoAmazonSchema,
    sinal,
  });
}

/**
 * `getSubscription` of `tipo` at its subscribed payload version, through the
 * READ client built with the SELLER's access token. A 404 is "no such
 * subscription": `null`. Everything else is the client's error.
 */
export async function lerAssinaturaAmazon(
  leitor: SpApiLeituraClient,
  tipo: TipoNotificacaoAmazon,
  sinal?: AbortSignal,
): Promise<AssinaturaNotificacaoAmazon | null> {
  const operacao = OPERACAO_LER_ASSINATURA;
  const t = exigirTipo(tipo, operacao);
  try {
    const r = await leitor.get({
      operacao,
      caminho: `${CAMINHO_ASSINATURAS}/${t}`,
      query: { payloadVersion: VERSAO_PAYLOAD_NOTIFICACAO_AMAZON[t] },
      schema: assinaturaNotificacaoAmazonSchema,
      sinal,
    });
    return r.dados.payload;
  } catch (err) {
    if (err instanceof AmazonNotFoundError) return null;
    throw err;
  }
}

export interface EntradaAssinaturaAmazon {
  readonly tipo: TipoNotificacaoAmazon;
  /** The destination to deliver to: an id `listarDestinosAmazon` or `criarDestinoSqsAmazon` answered. */
  readonly destinationId: string;
}

/**
 * `createSubscription` of `tipo`, through the WRITE client built with the
 * SELLER's access token. The body is exactly `{ payloadVersion, destinationId }`,
 * the version read from the table, never the caller's. Sent once (module
 * header); a 409 is the client's `AmazonHttpError`, for the caller to re-read.
 */
export async function criarAssinaturaAmazon(
  escritor: SpApiEscritaClient,
  entrada: EntradaAssinaturaAmazon,
  sinal?: AbortSignal,
): Promise<RespostaSpApi<z.infer<typeof assinaturaNotificacaoAmazonSchema>>> {
  const operacao = OPERACAO_CRIAR_ASSINATURA;
  const t = exigirTipo(entrada.tipo, operacao);
  const { destinationId } = entrada;
  if (typeof destinationId !== 'string' || !ID_DESTINO.test(destinationId)) {
    throw new AmazonConfigError('notificacao', { operacao, refCredencial: null });
  }
  const corpo = JSON.stringify({
    payloadVersion: VERSAO_PAYLOAD_NOTIFICACAO_AMAZON[t],
    destinationId,
  });
  return escritor.post({
    operacao,
    caminho: `${CAMINHO_ASSINATURAS}/${t}`,
    corpo,
    schema: assinaturaNotificacaoAmazonSchema,
    sinal,
  });
}
