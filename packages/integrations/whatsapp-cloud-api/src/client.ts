/**
 * Thin typed client for the WhatsApp Cloud API — the transport for this
 * repo's WhatsApp channel, consumed server-side from `apps/whatsapp`:
 * `dispatchOutbound` sends through it (driven by the `sendOutbound`
 * `onDocumentCreated` trigger and the `reprocessStaleOutbound` sweep),
 * `lib/whatsapp/media.ts` resolves and downloads inbound media with it,
 * and the health probe plus the `/registro` and `/verificacao` routes
 * drive the number's registration state. It is a REQUIRED dependency of
 * the live path, not an optional migration-era alternative.
 *
 * Media URL resolution (`getMediaData`) and download (`downloadMedia`)
 * land with #527 for the inbound pipeline (caching received media);
 * outbound media send (`sendMedia`, image/video/audio/document by LINK)
 * lands with #529 for the operator-reply pipeline.
 */

import { staticTemplate, templatePage, type StaticTemplate } from './templates';
import {
  mediaMetadataSchema,
  phoneNumberStatusSchema,
  subscribedAppsResponseSchema,
  type MediaMetadata,
  type PhoneNumberStatus,
  type SubscribedApp,
} from './types';

export const GRAPH_BASE = 'https://graph.facebook.com';
/** Default Graph API version, overridable via `WhatsAppClientConfig.graphApiVersion`. */
export const DEFAULT_GRAPH_API_VERSION = 'v23.0';

/** Cap the Graph error payload carried on a {@link WhatsAppHttpError} (snippet only). */
const ERROR_BODY_MAX = 500;

function snippet(body: string): string {
  return body.length > ERROR_BODY_MAX ? `${body.slice(0, ERROR_BODY_MAX)}…` : body;
}

/**
 * A non-2xx (or unusable-2xx) Graph API response. Carries the HTTP `status` and a
 * `body` snippet of the Graph error payload for diagnosis — the RESPONSE body
 * only, never the request (which holds the bearer token). Terminal from the
 * caller's perspective (bad request / auth / permanent Graph error): the #529
 * outbound disposition maps it to `estadoEnvio = erro`.
 */
export class WhatsAppHttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(operation: string, status: number, body: string) {
    const trimmed = snippet(body);
    super(`WhatsApp ${operation} failed (${status}): ${trimmed}`);
    this.name = 'WhatsAppHttpError';
    this.status = status;
    this.body = trimmed;
  }
}

/**
 * `messages[0].id` out of a Cloud API send response, or null.
 *
 * ⚠️ Replaces `(await res.json()) as { messages?: Array<{ id: string }> }` at
 * all three send sites. The cast asserted a shape Meta never promised: an `id`
 * arriving as a NUMBER satisfied nothing at runtime and was returned as the
 * `wamid` we persist on the mensagem doc and later reconcile against inbound
 * status webhooks — where it could never match.
 *
 * Returning null lands on the guard the callers ALREADY have
 * (`WhatsAppHttpError(..., 'response missing messages[0].id')`), so a provider
 * shape change surfaces as the error that endpoint already knows how to raise
 * rather than as a new one nobody narrows on.
 */
function primeiroMessageId(json: unknown): string | null {
  if (json === null || typeof json !== 'object') return null;
  const messages: unknown = (json as { messages?: unknown }).messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const first: unknown = messages[0];
  if (first === null || typeof first !== 'object') return null;
  const id: unknown = (first as { id?: unknown }).id;
  return typeof id === 'string' && id !== '' ? id : null;
}

/**
 * A transport-level failure reaching the Graph API — the `fetch` itself rejected
 * (DNS / connection reset / timeout), so no HTTP response was received. Transient:
 * the #529 outbound disposition RETHROWS so Eventarc retries.
 */
export class WhatsAppNetworkError extends Error {
  readonly operation: string;
  constructor(operation: string, cause: unknown) {
    super(
      `WhatsApp ${operation} network error: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
    this.name = 'WhatsAppNetworkError';
    this.operation = operation;
  }
}

export interface WhatsAppClientConfig {
  /**
   * Phone number ID assigned to the WhatsApp Business Account. Found
   * in Meta Business Manager → WhatsApp → API Setup.
   */
  phoneNumberId: string;
  /**
   * Long-lived access token (or short-lived during dev). Treat as a
   * secret; never expose to client bundles.
   */
  accessToken: string;
  /**
   * Override fetch (mostly for tests). Defaults to global fetch.
   */
  fetch?: typeof fetch;
  /**
   * API version (e.g. "v21.0"). Defaults to the latest stable at
   * package release time.
   */
  graphApiVersion?: string;
}

/** Meta gives phone `to` precedence over BSUID `recipient`; never send both. */
export type WhatsAppRecipient =
  | { to: string; recipient?: never }
  | { recipient: string; to?: never };

export class WhatsAppRecipientError extends Error {
  constructor() {
    super('Informe exatamente um destinatário WhatsApp: telefone ou BSUID.');
    this.name = 'WhatsAppRecipientError';
  }
}

function recipientFields(input: WhatsAppRecipient): Record<string, string> {
  if (input.to !== undefined) {
    if (input.recipient !== undefined || typeof input.to !== 'string' || input.to.trim() === '') {
      throw new WhatsAppRecipientError();
    }
    return { to: input.to };
  }
  if (typeof input.recipient !== 'string' || input.recipient.trim() === '') {
    throw new WhatsAppRecipientError();
  }
  return { recipient: input.recipient };
}

export type SendTextInput = WhatsAppRecipient & {
  text: string;
  /**
   * If set, marks `text` as a reply to the given inbound message ID.
   */
  replyTo?: string;
};

/** Outbound media message sent by LINK (a publicly-fetchable URL). */
export type SendMediaInput = WhatsAppRecipient & {
  /**
   * WhatsApp media kind. The Graph API nests the media object under a key
   * equal to this value (`image`/`video`/`audio`/`document`).
   */
  type: 'image' | 'video' | 'audio' | 'document';
  /**
   * Publicly fetchable media URL — the cached `Arquivo` download URL. Meta
   * downloads it server-side, so it must be reachable without the account's
   * bearer token (unlike the inbound lookaside URLs in {@link downloadMedia}).
   */
  link: string;
  /**
   * Caption shown under the media. Honored by WhatsApp for image/video/
   * document only (ignored for audio) — callers omit it for audio.
   */
  caption?: string;
  /** If set, marks this as a reply to the given inbound message ID. */
  replyTo?: string;
};

/**
 * Outbound TEMPLATE message — a pre-approved Meta message template, the only
 * shape allowed to RE-OPEN a conversation outside the 24-hour customer-service
 * window. Ported from legacy `WhatsAppMessage.createTemplateMessage`
 * (`.old/.../api_v23/message.dart:125`) + `enviarMensagemPadraoWhatsapp`
 * (`.old/lib/whatsapp/providers/provider.dart:150-161`).
 */
export type SendTemplateInput = WhatsAppRecipient & {
  /** The approved template's name (e.g. `reabertura_conversa`). */
  templateName: string;
  /**
   * The template's language/locale code (Graph `language.code`). Defaults to
   * `pt_BR` — the only locale the legacy `reabertura_conversa` template uses.
   */
  languageCode?: string;
};

export interface SendResult {
  messageId: string;
}

/** {@link WhatsAppClient.requestVerificationCode} input. */
export interface RequestVerificationCodeInput {
  /** How Meta delivers the 6-digit code to the number. */
  codeMethod: 'SMS' | 'VOICE';
  /** BCP-47-ish language for the delivered message. Defaults to `pt_BR`. */
  language?: string;
}

/** {@link WhatsAppClient.verifyCode} input. */
export interface VerifyCodeInput {
  /** The 6-digit code the operator received via SMS/VOICE. */
  code: string;
}

/** {@link WhatsAppClient.register} input. */
export interface RegisterInput {
  /** The 6-digit two-step registration PIN. NEVER surfaced in error text. */
  pin: string;
}

/** Result of {@link WhatsAppClient.downloadMedia}. */
export interface MediaDownload {
  /** Raw bytes of the downloaded media. */
  data: Uint8Array;
  /** `content-type` response header, if the API sent one. */
  contentType: string | null;
}

export class WhatsAppClient {
  constructor(private readonly cfg: WhatsAppClientConfig) {}

  private get fetcher(): typeof fetch {
    return this.cfg.fetch ?? fetch;
  }

  private get version(): string {
    return this.cfg.graphApiVersion ?? DEFAULT_GRAPH_API_VERSION;
  }

  /**
   * Perform the Graph call, converting a transport-level rejection (the `fetch`
   * never produced a response) into a {@link WhatsAppNetworkError}. A non-2xx
   * response is still a resolved `Response` — callers turn that into a
   * {@link WhatsAppHttpError}.
   */
  private async doFetch(operation: string, input: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.fetcher(input, init);
    } catch (err) {
      throw new WhatsAppNetworkError(operation, err);
    }
  }

  async sendText(input: SendTextInput): Promise<SendResult> {
    const body: Record<string, unknown> = {
      messaging_product: 'whatsapp',
      ...recipientFields(input),
      type: 'text',
      text: { body: input.text, preview_url: false },
    };
    if (input.replyTo) {
      body.context = { message_id: input.replyTo };
    }
    const res = await this.doFetch(
      'sendText',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('sendText', res.status, text);
    }
    const id = primeiroMessageId((await res.json()) as unknown);
    if (!id) {
      throw new WhatsAppHttpError('sendText', res.status, 'response missing messages[0].id');
    }
    return { messageId: id };
  }

  /**
   * Send an outbound media message by LINK — the Cloud API downloads the URL
   * server-side (the cached `Arquivo` download URL). Mirrors {@link sendText}'s
   * shape and error handling: nests the media object (`{ link, caption? }`)
   * under a key equal to `input.type`. Ported from legacy
   * `WhatsAppMessage.createMessageBySenderId` + `MediaContent`
   * (`.old/.../api_v23/message.dart`), which posts `{ link, caption }` too.
   */
  async sendMedia(input: SendMediaInput): Promise<SendResult> {
    const media: Record<string, unknown> = { link: input.link };
    if (input.caption) media.caption = input.caption;
    const body: Record<string, unknown> = {
      messaging_product: 'whatsapp',
      ...recipientFields(input),
      type: input.type,
      [input.type]: media,
    };
    if (input.replyTo) {
      body.context = { message_id: input.replyTo };
    }
    const res = await this.doFetch(
      'sendMedia',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('sendMedia', res.status, text);
    }
    const id = primeiroMessageId((await res.json()) as unknown);
    if (!id) {
      throw new WhatsAppHttpError('sendMedia', res.status, 'response missing messages[0].id');
    }
    return { messageId: id };
  }

  /**
   * Send an outbound TEMPLATE message — the only message shape allowed to
   * re-open a conversation past the 24h customer-service window. Mirrors
   * {@link sendText}'s POST + error handling; the body carries `recipient_type:
   * 'individual'` and a `template: { name, language: { code } }` block. Ported
   * byte-for-byte from legacy `enviarMensagemPadraoWhatsapp`
   * (`.old/lib/whatsapp/providers/provider.dart:150-161`) and
   * `WhatsAppMessage.createTemplateMessage`
   * (`.old/.../api_v23/message.dart:125`). Returns the wamid Meta assigns so the
   * caller can re-anchor the mensagem doc for the #527 status pipeline.
   */
  async sendTemplate(input: SendTemplateInput): Promise<SendResult> {
    const body: Record<string, unknown> = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...recipientFields(input),
      type: 'template',
      template: {
        name: input.templateName,
        language: { code: input.languageCode ?? 'pt_BR' },
      },
    };
    const res = await this.doFetch(
      'sendTemplate',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('sendTemplate', res.status, text);
    }
    const id = primeiroMessageId((await res.json()) as unknown);
    if (!id) {
      throw new WhatsAppHttpError('sendTemplate', res.status, 'response missing messages[0].id');
    }
    return { messageId: id };
  }

  /**
   * Resolve a media id (from an inbound message's `image`/`video`/`audio`/
   * `document`/`sticker` field) to a short-lived download URL plus
   * metadata. Mirrors legacy `getMediaData`
   * (`.old/.../whatsapp_cloud_api/lib/src/api_v23/api.dart:279`).
   *
   * The returned `url` is a "lookaside" URL: it is NOT publicly
   * fetchable and expires quickly — pass it to {@link downloadMedia}
   * (with the same access token) right away rather than persisting it.
   */
  async getMediaData(mediaId: string): Promise<MediaMetadata> {
    const res = await this.doFetch('getMediaData', `${GRAPH_BASE}/${this.version}/${mediaId}`, {
      headers: {
        authorization: `Bearer ${this.cfg.accessToken}`,
        'content-type': 'application/json',
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('getMediaData', res.status, text);
    }
    const json = await res.json();
    return mediaMetadataSchema.parse(json);
  }

  /**
   * Download media bytes from the lookaside URL returned by
   * {@link getMediaData}. Mirrors legacy `downloadMedia`
   * (`.old/.../whatsapp_cloud_api/lib/src/api_v23/api.dart:288`): despite
   * being a Meta CDN URL, it requires the same `Authorization: Bearer`
   * header as the Graph API — it is not a public URL.
   */
  async downloadMedia(mediaUrl: string): Promise<MediaDownload> {
    const res = await this.doFetch('downloadMedia', mediaUrl, {
      headers: {
        authorization: `Bearer ${this.cfg.accessToken}`,
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('downloadMedia', res.status, text);
    }
    const buffer = await res.arrayBuffer();
    return {
      data: new Uint8Array(buffer),
      contentType: res.headers.get('content-type'),
    };
  }

  /**
   * Mark an inbound message as read. WhatsApp shows the blue ticks once
   * this is acknowledged.
   */
  async markRead(messageId: string): Promise<void> {
    const res = await this.doFetch(
      'markRead',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.cfg.accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: messageId,
        }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('markRead', res.status, text);
    }
  }

  private authJsonHeaders(): Record<string, string> {
    return {
      authorization: `Bearer ${this.cfg.accessToken}`,
      'content-type': 'application/json',
    };
  }

  /**
   * Request a 6-digit verification code for the number (PIN/SMS registration,
   * step 1). `POST /{phoneNumberId}/request_code { code_method, language }`.
   * Ported from legacy `requestCodeForNumber`
   * (`.old/.../api_v23/api.dart:188`). Reference:
   * https://developers.facebook.com/docs/whatsapp/cloud-api/reference/phone-numbers#verify
   */
  async requestVerificationCode(input: RequestVerificationCodeInput): Promise<void> {
    const res = await this.doFetch(
      'requestVerificationCode',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/request_code`,
      {
        method: 'POST',
        headers: this.authJsonHeaders(),
        body: JSON.stringify({
          code_method: input.codeMethod,
          language: input.language ?? 'pt_BR',
        }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('requestVerificationCode', res.status, text);
    }
  }

  /**
   * Verify the 6-digit code (step 2). `POST /{phoneNumberId}/verify_code
   * { code }`. Ported from legacy `verifyCodeForNumber`
   * (`.old/.../api_v23/api.dart:207`), which treats `success == true` as the
   * pass signal — a 2xx body lacking it is still a failure (throws).
   */
  async verifyCode(input: VerifyCodeInput): Promise<void> {
    const res = await this.doFetch(
      'verifyCode',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/verify_code`,
      {
        method: 'POST',
        headers: this.authJsonHeaders(),
        body: JSON.stringify({ code: input.code }),
      },
    );
    const text = await res.text();
    if (!res.ok) {
      throw new WhatsAppHttpError('verifyCode', res.status, text);
    }
    if (!isSuccessBody(text)) {
      throw new WhatsAppHttpError('verifyCode', res.status, text);
    }
  }

  /**
   * Register the number with its two-step PIN. `POST /{phoneNumberId}/register
   * { messaging_product: 'whatsapp', pin }`. Ported from legacy `register` /
   * `registrarPin` (`.old/.../api_v23/api.dart:222`,
   * `.old/lib/whatsapp/providers/provider.dart:322`), which treats
   * `success == true` as the pass signal.
   *
   * SECURITY: {@link WhatsAppHttpError} carries ONLY the RESPONSE body (never
   * the request), so the `pin` — a request field — is never exposed in an error
   * message or snippet, and {@link WhatsAppNetworkError} carries only the
   * transport-failure cause. The pin is never logged here either.
   */
  async register(input: RegisterInput): Promise<void> {
    const res = await this.doFetch(
      'register',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/register`,
      {
        method: 'POST',
        headers: this.authJsonHeaders(),
        body: JSON.stringify({ messaging_product: 'whatsapp', pin: input.pin }),
      },
    );
    const text = await res.text();
    if (!res.ok) {
      throw new WhatsAppHttpError('register', res.status, text);
    }
    if (!isSuccessBody(text)) {
      throw new WhatsAppHttpError('register', res.status, text);
    }
  }

  /**
   * Deregister the number (undo {@link register}). `POST
   * /{phoneNumberId}/deregister` (no body). Ported from legacy `deregister`
   * (`.old/.../api_v23/api.dart:244`).
   */
  async deregister(): Promise<void> {
    const res = await this.doFetch(
      'deregister',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}/deregister`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${this.cfg.accessToken}` },
      },
    );
    const text = await res.text();
    if (!res.ok) {
      throw new WhatsAppHttpError('deregister', res.status, text);
    }
    // Same pass signal as verifyCode/register (and legacy): a 2xx body must
    // carry `success: true`.
    if (!isSuccessBody(text)) {
      throw new WhatsAppHttpError('deregister', res.status, text);
    }
  }

  /**
   * Read the phone-number node's health fields (status / quality_rating /
   * code_verification_status / display_phone_number / verified_name /
   * throughput) for the account-health surface. `GET /{phoneNumberId}?fields=…`.
   * Ported from legacy `getPhoneStatus` (`.old/.../api_v23/api.dart:439`),
   * widened to the full field set. Tolerant parse: unknown enum values pass
   * through as plain strings.
   */
  async getPhoneNumberStatus(): Promise<PhoneNumberStatus> {
    const fields =
      'status,quality_rating,code_verification_status,display_phone_number,verified_name,throughput';
    const res = await this.doFetch(
      'getPhoneNumberStatus',
      `${GRAPH_BASE}/${this.version}/${this.cfg.phoneNumberId}?fields=${fields}`,
      { headers: { authorization: `Bearer ${this.cfg.accessToken}` } },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('getPhoneNumberStatus', res.status, text);
    }
    return phoneNumberStatusSchema.parse(await res.json());
  }

  /**
   * List the apps subscribed to the WhatsApp Business Account's webhooks —
   * the "is the webhook wired up?" health probe. `GET
   * /{wabaId}/subscribed_apps`. Ported from legacy `verifySubscription`
   * (`.old/.../api_v23/api.dart:397`). Note the arg is the WABA id (NOT the
   * phone number id). Tolerant parse of `{ data: [...] }` — a missing `data`
   * degrades to `[]`.
   */
  async getSubscribedApps(wabaId: string): Promise<SubscribedApp[]> {
    const res = await this.doFetch(
      'getSubscribedApps',
      `${GRAPH_BASE}/${this.version}/${wabaId}/subscribed_apps`,
      { headers: { authorization: `Bearer ${this.cfg.accessToken}` } },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new WhatsAppHttpError('getSubscribedApps', res.status, text);
    }
    const parsed = subscribedAppsResponseSchema.parse(await res.json());
    return parsed.data ?? [];
  }

  /** Never follow paging.next with credentials. Rebuild each request at the same WABA. */
  async listStaticTemplates(wabaId: string, name?: string): Promise<StaticTemplate[]> {
    const operation = 'listStaticTemplates';
    const url = new URL(
      `${GRAPH_BASE}/${this.version}/${encodeURIComponent(wabaId)}/message_templates`,
    );
    url.searchParams.set('fields', 'id,name,language,status,components');
    url.searchParams.set('status', '["APPROVED"]');
    if (name) url.searchParams.set('name', name);
    const seen = new Set<string>();
    const result = new Map<string, StaticTemplate>();
    for (;;) {
      const res = await this.doFetch(operation, url.href, {
        headers: { authorization: `Bearer ${this.cfg.accessToken}` },
        cache: 'no-store',
      });
      if (!res.ok) throw new WhatsAppHttpError(operation, res.status, await res.text());
      let raw: unknown;
      try {
        raw = await res.json();
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        throw new WhatsAppHttpError(operation, res.status, 'Invalid template response');
      }
      const page = templatePage.safeParse(raw);
      if (!page.success)
        throw new WhatsAppHttpError(operation, res.status, 'Invalid template page');
      for (const entry of page.data.data) {
        const eligible = staticTemplate(entry);
        if (eligible) result.set(eligible.id, eligible);
      }
      const paging = page.data.paging;
      if (!paging?.next) return [...result.values()];
      const after = paging.cursors?.after;
      if (!after || seen.has(after))
        throw new WhatsAppHttpError(operation, res.status, 'Invalid template cursor');
      seen.add(after);
      url.searchParams.set('after', after);
    }
  }
}

/**
 * Whether a Graph response body carries `success: true` (the pass signal for
 * verify_code / register). A non-JSON body counts as failure, not a throw.
 */
function isSuccessBody(text: string): boolean {
  try {
    return (JSON.parse(text) as { success?: unknown }).success === true;
  } catch (err) {
    if (err instanceof SyntaxError) return false;
    throw err;
  }
}
