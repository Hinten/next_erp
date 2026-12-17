/**
 * Melhor Envio API surface used by F4 (quote + account). Port of the
 * relevant `MelhorEnviosApi` methods (`calcularFretePacote`,
 * `listarInformacoesUsuario`, `saldoUsuario`). Every request carries
 * `Accept` / `Authorization` / `User-Agent` — the legacy omitted
 * `User-Agent` on GETs, but ME documents it as required.
 *
 * Token handling is delegated: `getAccessToken` is called per request
 * (it runs `getOrRefreshAccessToken` upstream), so a 60s-skew refresh is
 * transparent. A 401 bubbles as `MelhorEnvioHttpError` for the caller to
 * decide on.
 *
 * Every call is bounded by its `PRAZO_ME_MS` deadline (#1679): a stall throws
 * `MelhorEnvioTimeoutError`, any other transport failure `MelhorEnvioNetworkError`.
 */
import { ensureCartAgency } from './agency';
import { abrirPrazo, camposInvalidos } from '@delfrance/core/wire';

import { MelhorEnvioHttpError, MelhorEnvioSchemaError, MelhorEnvioValidationError } from './errors';
import { type OperacaoMelhorEnvio, PRAZO_ME_MS } from './prazos';
import { erroDeTransporteMe } from './transporte';
import {
  type Agency,
  type Balance,
  type CalculateRequest,
  type CalculateResponse,
  type CartInsertRequest,
  type CartItem,
  type Me,
  type Order,
  type PrintResponse,
  type ShipmentService,
  agenciesResponseSchema,
  balanceSchema,
  calculateResponseSchema,
  cartItemSchema,
  meSchema,
  opaqueResponseSchema,
  orderSchema,
  printResponseSchema,
  shipmentServicesResponseSchema,
  shipmentServicesStrictResponseSchema,
  validationErrorSchema,
} from './types';
import type { ReverseCart } from './incidente';
import { z } from 'zod';

export interface MelhorEnvioApiConfig {
  /** From `melhorEnvioBaseUrl(sandbox)`. */
  readonly baseUrl: string;
  /** Returns a fresh bearer access token (runs getOrRefresh upstream). */
  readonly getAccessToken: () => Promise<string>;
  /** Required by ME — app name + contact email. */
  readonly userAgent: string;
  readonly fetchImpl?: typeof globalThis.fetch;
}

export interface MelhorEnvioApi {
  addReverse(req: ReverseCart): Promise<CartItem>;
  dace(id: string): Promise<{ url: string }>;
  /** `POST /api/v2/me/shipment/calculate` — freight quote. */
  calculate(req: CalculateRequest): Promise<CalculateResponse>;
  /** `GET /api/v2/me` — account info. */
  getMe(): Promise<Me>;
  /** `GET /api/v2/me/balance` — wallet balance. */
  getBalance(): Promise<Balance>;
  /**
   * `GET /api/v2/me/shipment/services` — carrier services + their company.
   *
   * By default a 2xx body that is not a list reads as `[]`, which is what
   * `ensureCartAgency` needs (no carrier found → no agency added).
   * `{ estrito: true }` refuses such a body with `MelhorEnvioSchemaError`
   * instead — for a caller that shows the list, where `[]` would claim the
   * account has no services.
   */
  listServices(opcoes?: { readonly estrito?: boolean }): Promise<ShipmentService[]>;
  /** `GET /api/v2/me/shipment/agencies` — a carrier's drop-off agencies. */
  listAgencies(params: {
    company: number | null;
    country: string;
    state: string;
    /** Omit for a state-wide list (the picker's no-agency-in-city fallback). */
    city?: string;
  }): Promise<Agency[]>;
  /**
   * `POST /api/v2/me/cart` — insert a freight item, returns the label/order.
   * Auto-resolves the drop-off `agency` for carriers that need one (Jadlog)
   * when the caller hasn't set it; see `ensureCartAgency`.
   */
  addToCart(req: CartInsertRequest): Promise<CartItem>;
  /**
   * `DELETE /api/v2/me/cart/{id}` — drop an UNPAID item from the cart (204).
   * For a buy that inserted an item and then refused to pay it: left behind,
   * the item waits in the account's cart, where "pay all" would buy it.
   */
  removeFromCart(id: string): Promise<unknown>;
  /** `GET /api/v2/me/orders/{id}` — current state of a label/order. */
  getOrder(id: string): Promise<Order>;
  /** `POST /api/v2/me/shipment/checkout` — buy labels (spends wallet balance). */
  checkout(orderIds: readonly string[]): Promise<unknown>;
  /** `POST /api/v2/me/shipment/generate` — generate the bought labels. */
  generate(orderIds: readonly string[]): Promise<unknown>;
  /** `POST /api/v2/me/shipment/print` — printable label URL `{ url }`. */
  print(orderIds: readonly string[]): Promise<PrintResponse>;
  /** `POST /api/v2/me/shipment/tracking` — tracking info, keyed by order id. */
  tracking(orderIds: readonly string[]): Promise<unknown>;
}

export function createMelhorEnvioApi(config: MelhorEnvioApiConfig): MelhorEnvioApi {
  const fetchImpl = config.fetchImpl ?? globalThis.fetch;

  async function request<T>(
    operacao: OperacaoMelhorEnvio,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    // Outside the deadline: the token refresh has its own (`PRAZO_ME_TOKEN_MS`),
    // and this window measures the ME call, not the token lifecycle.
    const token = await config.getAccessToken();
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': config.userAgent,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    const timeoutMs = PRAZO_ME_MS[operacao];
    const prazo = abrirPrazo(timeoutMs);
    init.signal = prazo.signal;

    // ⚠️ The body read is INSIDE the window and the mapping: Melhor Envio
    // sending its headers and then stalling would otherwise hang past the
    // deadline, and a mid-body abort would escape as a raw DOMException that no
    // `isMelhorEnvioError` guard recognises (an unhandled 500).
    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(`${config.baseUrl}${path}`, init);
      text = await res.text();
    } catch (err) {
      throw erroDeTransporteMe(err, prazo, operacao, timeoutMs, `${method} ${path}`);
    } finally {
      // Always: the timer is not `unref`'d, so a forgotten one holds the
      // process's event loop for the whole window.
      prazo.liberar();
    }

    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        if (err instanceof SyntaxError) parsed = { raw: text };
        else throw err;
      }
    }

    if (res.ok) {
      // ⚠️ `safeParse`, not `parse`. A raw `ZodError` is not a `MelhorEnvioError`,
      // so it escaped every `isMelhorEnvioError(err)` route guard and turned a
      // malformed 200 into an unhandled 500 — the caller got a generic server
      // error naming nothing. `oauth.ts` already fixed exactly this and left a
      // comment saying why; the API client never got the same treatment.
      const result = schema.safeParse(parsed);
      if (!result.success) {
        // `parsed` is deliberately NOT attached: a response body can carry
        // account data, and this message reaches the browser. Field PATHS only.
        // `camposInvalidos`, not a local `new Set(...)`: this de-duplicates
        // AFTER collapsing array indices and caps the list. `calculate` and
        // `listAgencies` return ARRAYS, so one bad column across 20 quote
        // options otherwise reads `0.name, 1.name, … 19.name` instead of
        // `[].name` — in a message `melhorEnvioErrorResponse` sends onward.
        const campos = camposInvalidos(result.error.issues);
        throw new MelhorEnvioSchemaError(
          `Resposta do Melhor Envio em formato inesperado. Campos inválidos: ${campos.join(', ')}.`,
          result.error.issues,
        );
      }
      return result.data;
    }

    if (res.status === 422) {
      const v = validationErrorSchema.safeParse(parsed);
      const message = v.success ? (v.data.message ?? 'Dados inválidos.') : 'Dados inválidos.';
      const errors = v.success ? (v.data.errors ?? {}) : {};
      throw new MelhorEnvioValidationError(message, errors, parsed);
    }

    // Surface a SHORT, safe hint from the ME response body — for non-422 errors
    // (e.g. an opaque 500 on cart insert) it's often the only clue. Extract a
    // known string field (`message`/`error`/`raw`) rather than stringifying the
    // whole object — the thrown message reaches the browser, so this avoids
    // leaking unnecessary data / huge HTML bodies. Full body stays on `err.body`.
    const pickHint = (o: unknown): string | null => {
      if (typeof o === 'string') return o;
      if (o != null && typeof o === 'object') {
        const r = o as { message?: unknown; error?: unknown; raw?: unknown };
        for (const v of [r.message, r.error, r.raw]) if (typeof v === 'string') return v;
      }
      return null;
    };
    const hint = pickHint(parsed);
    const detail = hint ? ` — ${hint.slice(0, 300)}${hint.length > 300 ? '…' : ''}` : '';
    throw new MelhorEnvioHttpError(
      `Melhor Envio ${method} ${path}: HTTP ${res.status}${detail}`,
      res.status,
      parsed,
      operacao,
    );
  }

  // One call and one deadline either way; only the reading of the body differs.
  const listServices = (opcoes?: { readonly estrito?: boolean }): Promise<ShipmentService[]> =>
    request<ShipmentService[]>(
      'listServices',
      'GET',
      '/api/v2/me/shipment/services',
      opcoes?.estrito === true
        ? shipmentServicesStrictResponseSchema
        : shipmentServicesResponseSchema,
    );

  const listAgencies = (params: {
    company: number | null;
    country: string;
    state: string;
    city?: string;
  }): Promise<Agency[]> => {
    const q = new URLSearchParams({
      country: params.country,
      state: params.state,
    });
    if (params.city != null) q.set('city', params.city);
    if (params.company != null) q.set('company', String(params.company));
    return request<Agency[]>(
      'listAgencies',
      'GET',
      `/api/v2/me/shipment/agencies?${q.toString()}`,
      agenciesResponseSchema,
    );
  };

  return {
    calculate: (req) =>
      request<CalculateResponse>(
        'calculate',
        'POST',
        '/api/v2/me/shipment/calculate',
        calculateResponseSchema,
        req,
      ),
    getMe: () => request<Me>('getMe', 'GET', '/api/v2/me', meSchema),
    getBalance: () => request<Balance>('getBalance', 'GET', '/api/v2/me/balance', balanceSchema),
    listServices,
    listAgencies,
    addToCart: async (req) => {
      // The agency lookups run under their OWN deadlines; `addToCart`'s covers
      // only the cart POST.
      const withAgency = await ensureCartAgency({ listServices, listAgencies }, req);
      return request<CartItem>('addToCart', 'POST', '/api/v2/me/cart', cartItemSchema, withAgency);
    },
    addReverse: (body) =>
      request('addReverse', 'POST', '/api/v2/me/cart/reverse', cartItemSchema, body),
    removeFromCart: (id) =>
      request<unknown>(
        'removeFromCart',
        'DELETE',
        `/api/v2/me/cart/${encodeURIComponent(id)}`,
        opaqueResponseSchema,
      ),
    dace: (id) =>
      request(
        'dace',
        'GET',
        '/api/v2/me/imprimir/dace/pdf/' + encodeURIComponent(id),
        z.union([
          z.object({ url: z.url() }),
          z.object({ link: z.url() }).transform(({ link }) => ({ url: link })),
          z.url().transform((url) => ({ url })),
        ]),
      ),
    getOrder: (id) =>
      request<Order>('getOrder', 'GET', `/api/v2/me/orders/${encodeURIComponent(id)}`, orderSchema),
    checkout: (orderIds) =>
      request<unknown>('checkout', 'POST', '/api/v2/me/shipment/checkout', opaqueResponseSchema, {
        orders: [...orderIds],
      }),
    generate: (orderIds) =>
      request<unknown>('generate', 'POST', '/api/v2/me/shipment/generate', opaqueResponseSchema, {
        orders: [...orderIds],
      }),
    print: (orderIds) =>
      request<PrintResponse>('print', 'POST', '/api/v2/me/shipment/print', printResponseSchema, {
        orders: [...orderIds],
      }),
    tracking: (orderIds) =>
      request<unknown>('tracking', 'POST', '/api/v2/me/shipment/tracking', opaqueResponseSchema, {
        orders: [...orderIds],
      }),
  };
}
