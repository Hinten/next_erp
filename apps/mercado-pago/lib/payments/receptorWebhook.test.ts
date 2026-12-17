import { describe, expect, it } from 'vitest';

import { formaDoRecurso, formatoNotificacao, topicoFeed } from './receptorWebhook';

/**
 * The pure half of the receiver: how a body is classified before the signature
 * verdict, and what the `feed` log line may carry. The behaviour (200 / 401 /
 * enqueue) is asserted through both surfaces — the App Hosting route's suite and
 * `functions/src/receiveWebhook.test.ts`.
 */
describe('formatoNotificacao', () => {
  it('webhook: type/topic plus data.id — what parseNotificationBody accepts', () => {
    expect(formatoNotificacao({ type: 'payment', data: { id: 987 } })).toBe('webhook');
    expect(formatoNotificacao({ topic: 'payment', data: { id: '987' } })).toBe('webhook');
  });

  it('feed: resource and topic with no data', () => {
    expect(
      formatoNotificacao({
        resource: 'https://api.mercadopago.com/v1/payments/987',
        topic: 'payment',
      }),
    ).toBe('feed');
  });

  it('near miss: resource AND data.id is a webhook, never a feed', () => {
    expect(
      formatoNotificacao({
        resource: 'https://api.mercadopago.com/v1/payments/987',
        topic: 'payment',
        data: { id: 987 },
      }),
    ).toBe('webhook');
  });

  it('near miss: a data key without an id is not a feed either', () => {
    expect(formatoNotificacao({ resource: '/v1/payments/987', topic: 'payment', data: {} })).toBe(
      'desconhecido',
    );
    expect(formatoNotificacao({ resource: '/v1/payments/987', topic: 'payment', data: null })).toBe(
      'desconhecido',
    );
  });

  it('desconhecido: half a feed, empty strings, non-strings, non-objects', () => {
    expect(formatoNotificacao({ resource: '/v1/payments/987' })).toBe('desconhecido');
    expect(formatoNotificacao({ topic: 'payment' })).toBe('desconhecido');
    expect(formatoNotificacao({ resource: '', topic: 'payment' })).toBe('desconhecido');
    expect(formatoNotificacao({ resource: 987, topic: 'payment' })).toBe('desconhecido');
    expect(formatoNotificacao({})).toBe('desconhecido');
    expect(formatoNotificacao(null)).toBe('desconhecido');
    expect(formatoNotificacao([{ resource: '/x', topic: 'payment' }])).toBe('desconhecido');
    expect(formatoNotificacao('payment')).toBe('desconhecido');
  });
});

describe('topicoFeed', () => {
  it('keeps the whitelisted topics verbatim', () => {
    expect(topicoFeed('payment')).toBe('payment');
    expect(topicoFeed('merchant_order')).toBe('merchant_order');
    expect(topicoFeed('chargebacks')).toBe('chargebacks');
  });

  it('logs anything else as outro — including near misses of a whitelisted topic', () => {
    expect(topicoFeed('Payment')).toBe('outro');
    expect(topicoFeed('payment ')).toBe('outro');
    expect(topicoFeed('chargeback')).toBe('outro');
    expect(topicoFeed('<script>')).toBe('outro');
    expect(topicoFeed(42)).toBe('outro');
  });
});

describe('formaDoRecurso', () => {
  it('reduces a full URL to its path shape, the id replaced by :id', () => {
    const forma = formaDoRecurso('https://api.mercadopago.com/v1/payments/987654321');
    expect(forma).toBe('/v1/payments/:id');
    expect(forma).not.toMatch(/[02-9]/); // only the version's "1" survives
  });

  it('handles a bare path, a query and a fragment', () => {
    expect(formaDoRecurso('/merchant_orders/123456?x=9#7')).toBe('/merchant_orders/:id');
    expect(formaDoRecurso('/collections/notifications/55500')).toBe(
      '/collections/notifications/:id',
    );
  });

  it('replaces alphanumeric and UUID ids too — only plain words and versions stay', () => {
    expect(formaDoRecurso('/v1/chargebacks/MLB123abc')).toBe('/v1/chargebacks/:id');
    expect(formaDoRecurso('/x/3f2b8c1e-9d4a-4b7e-8f00-1a2b3c4d5e6f')).toBe('/x/:id');
    // An all-letter id-looking segment in mixed case is not a plain word either.
    expect(formaDoRecurso('/payments/AbCdEf')).toBe('/payments/:id');
  });

  it('bounds the shape of an absurd resource', () => {
    const forma = formaDoRecurso(`/${Array.from({ length: 50 }, () => 'a').join('/')}`);
    expect(forma.split('/')).toHaveLength(1 + 8 + 1);
    expect(forma.endsWith('/…')).toBe(true);
  });

  it('an empty or host-only resource is the root shape', () => {
    expect(formaDoRecurso('https://api.mercadopago.com')).toBe('/');
    expect(formaDoRecurso('')).toBe('/');
  });
});
