import { beforeEach, describe, expect, it, vi } from 'vitest';

import { comprarEtiqueta } from '../../src/melhor-envio/comprarEtiqueta';
import type {
  ComprarEtiquetaApi,
  ComprarEtiquetaStep,
} from '../../src/melhor-envio/comprarEtiqueta';
import {
  MelhorEnvioEtiquetaNaoSubstituivelError,
  MelhorEnvioHttpError,
  MelhorEnvioLabelTerminalError,
  MelhorEnvioTimeoutError,
} from '../../src/melhor-envio/errors';
import type { Order } from '../../src/melhor-envio/types';

/** A fake order; pass the lifecycle timestamps the test cares about. */
function order(partial: Partial<Order> = {}): Order {
  return { id: 'label-1', tracking: 'ME123BR', ...partial };
}

/** Shared call-order log so we can assert the anti-loss anchor ordering. */
let log: string[];

function makeApi(over: Partial<ComprarEtiquetaApi> = {}): ComprarEtiquetaApi {
  return {
    addToCart: vi.fn(async () => {
      log.push('addToCart');
      return { id: 'new-label' };
    }),
    getOrder: vi.fn(async () => {
      log.push('getOrder');
      return order();
    }),
    checkout: vi.fn(async () => {
      log.push('checkout');
      return {};
    }),
    generate: vi.fn(async () => {
      log.push('generate');
      return {};
    }),
    print: vi.fn(async () => {
      log.push('print');
      return { url: 'https://sandbox.melhorenvio.com.br/imprimir/abc' };
    }),
    ...over,
  };
}

function deps(api: ComprarEtiquetaApi, printLabelId: string | null) {
  const persistPrintLabelId = vi.fn(async (_id: string) => {
    log.push('persist');
  });
  const steps: ComprarEtiquetaStep[] = [];
  return {
    api,
    printLabelId,
    persistPrintLabelId,
    buildCartPayload: vi.fn(() => ({ service: 3 })),
    onProgress: (s: ComprarEtiquetaStep) => steps.push(s),
    steps,
  };
}

beforeEach(() => {
  log = [];
});

describe('comprarEtiqueta', () => {
  it('fresh buy: cart → persist (before checkout) → checkout → generate → print', async () => {
    const api = makeApi();
    const d = deps(api, null);

    const result = await comprarEtiqueta(d);

    expect(d.buildCartPayload).toHaveBeenCalledTimes(1);
    expect(d.persistPrintLabelId).toHaveBeenCalledWith('new-label');
    expect(result.printLabelId).toBe('new-label');
    expect(result.printUrl).toBe('https://sandbox.melhorenvio.com.br/imprimir/abc');
    expect(result.tracking).toBe('ME123BR');

    // Anti-loss anchor: persistence happens BEFORE checkout spends balance.
    expect(log.indexOf('persist')).toBeLessThan(log.indexOf('checkout'));
    expect(log).toEqual(['addToCart', 'persist', 'checkout', 'generate', 'print', 'getOrder']);
  });

  it('resume after paid: skips cart + checkout, still generates and prints', async () => {
    const api = makeApi({
      getOrder: vi
        .fn()
        // initial fetch: already paid, not generated
        .mockResolvedValueOnce(order({ paid_at: '2026-06-17 10:00:00', generated_at: null }))
        // finalize fetch
        .mockResolvedValueOnce(order({ tracking: 'ME999BR' })),
    });
    const d = deps(api, 'existing-label');

    const result = await comprarEtiqueta(d);

    expect(api.addToCart).not.toHaveBeenCalled();
    expect(d.persistPrintLabelId).not.toHaveBeenCalled();
    expect(api.checkout).not.toHaveBeenCalled();
    expect(api.generate).toHaveBeenCalledWith(['existing-label']);
    expect(result.printLabelId).toBe('existing-label');
    expect(result.tracking).toBe('ME999BR');
  });

  it('resume after generated: skips both checkout and generate', async () => {
    const api = makeApi({
      getOrder: vi
        .fn()
        .mockResolvedValueOnce(
          order({ paid_at: '2026-06-17 10:00:00', generated_at: '2026-06-17 10:05:00' }),
        )
        .mockResolvedValueOnce(order()),
    });
    const d = deps(api, 'existing-label');

    await comprarEtiqueta(d);

    expect(api.checkout).not.toHaveBeenCalled();
    expect(api.generate).not.toHaveBeenCalled();
    expect(api.print).toHaveBeenCalledWith(['existing-label']);
  });

  it('throws a terminal error for a canceled label and does not re-buy', async () => {
    const api = makeApi({
      getOrder: vi.fn(async () => order({ canceled_at: '2026-06-17 09:00:00' })),
    });
    const promise = comprarEtiqueta(deps(api, 'existing-label'));

    await expect(promise).rejects.toBeInstanceOf(MelhorEnvioLabelTerminalError);
    await expect(promise).rejects.toHaveProperty('reason', 'canceled');
    expect(api.checkout).not.toHaveBeenCalled();
    expect(api.addToCart).not.toHaveBeenCalled();
  });

  it('a cart-insert timeout writes NO anchor — the next buy starts fresh, nothing was paid (#1679)', async () => {
    const timeout = new MelhorEnvioTimeoutError('cart', {
      operacao: 'addToCart',
      timeoutMs: 30_000,
    });
    const api = makeApi({
      addToCart: vi.fn(async () => {
        log.push('addToCart');
        throw timeout;
      }),
    });
    const d = deps(api, null);

    await expect(comprarEtiqueta(d)).rejects.toBe(timeout);
    expect(d.persistPrintLabelId).not.toHaveBeenCalled();
    expect(api.checkout).not.toHaveBeenCalled();
    expect(log).toEqual(['addToCart']);
  });

  it('a checkout timeout lands AFTER the anchor, so a sequential re-buy resumes (#1679)', async () => {
    const timeout = new MelhorEnvioTimeoutError('pay', { operacao: 'checkout', timeoutMs: 60_000 });
    const api = makeApi({
      checkout: vi.fn(async () => {
        log.push('checkout');
        throw timeout;
      }),
    });
    const d = deps(api, null);

    await expect(comprarEtiqueta(d)).rejects.toBe(timeout);
    expect(d.persistPrintLabelId).toHaveBeenCalledWith('new-label');
    expect(log).toEqual(['addToCart', 'persist', 'checkout']);
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('the paired resume: a label ME reports as paid is never checked out again', async () => {
    const api = makeApi({
      getOrder: vi
        .fn()
        .mockResolvedValueOnce(order({ paid_at: '2026-10-06 10:00:00', generated_at: null }))
        .mockResolvedValueOnce(order()),
    });
    await comprarEtiqueta(deps(api, 'new-label'));
    expect(api.checkout).not.toHaveBeenCalled();
    expect(api.addToCart).not.toHaveBeenCalled();
  });

  it('throws a terminal error for a suspended label', async () => {
    const api = makeApi({
      getOrder: vi.fn(async () => order({ suspended_at: '2026-06-17 09:00:00' })),
    });
    const d = deps(api, 'existing-label');

    await expect(comprarEtiqueta(d)).rejects.toMatchObject({ reason: 'suspended' });
  });
});

describe('comprarEtiqueta — replacing a dead label', () => {
  const substituindo = (api: ComprarEtiquetaApi) => ({
    ...deps(api, 'old-label'),
    substituir: true,
    onSubstituicao: vi.fn(),
  });

  it.each([
    ['canceled_at', order({ id: 'old-label', canceled_at: '2026-12-20 10:00:00' })],
    ['status canceled', order({ id: 'old-label', status: 'canceled' })],
    ['status expired', order({ id: 'old-label', status: 'expired' })],
  ])('%s: reads the old label, then buys a new one and pays only for it', async (_r, antiga) => {
    const api = makeApi();
    vi.mocked(api.getOrder).mockImplementationOnce(async () => {
      log.push('getOrder');
      return antiga;
    });
    const d = substituindo(api);
    const result = await comprarEtiqueta(d);

    expect(log).toEqual([
      'getOrder',
      'addToCart',
      'persist',
      'checkout',
      'generate',
      'print',
      'getOrder',
    ]);
    expect(api.getOrder).toHaveBeenNthCalledWith(1, 'old-label');
    expect(d.onSubstituicao).toHaveBeenCalledWith(antiga);
    expect(d.persistPrintLabelId).toHaveBeenCalledWith('new-label');
    expect(api.checkout).toHaveBeenCalledTimes(1);
    expect(api.checkout).toHaveBeenCalledWith(['new-label']);
    expect(result.printLabelId).toBe('new-label');
  });

  // The old label was paid and generated in every real case: those stamps must
  // not make the NEW label skip its own checkout.
  it('the old paid_at / generated_at never carry over to the new label', async () => {
    const api = makeApi();
    vi.mocked(api.getOrder).mockResolvedValueOnce(
      order({
        id: 'old-label',
        paid_at: '2026-12-01 10:00:00',
        generated_at: '2026-12-01 10:01:00',
        canceled_at: '2026-12-20 10:00:00',
      }),
    );
    await comprarEtiqueta(substituindo(api));
    expect(api.checkout).toHaveBeenCalledWith(['new-label']);
    expect(api.generate).toHaveBeenCalledWith(['new-label']);
  });

  it.each([
    ['a live label', { paid_at: 'x', generated_at: 'x', status: 'released' }, 'ativa'],
    ['an unpaid label', { status: 'pending' }, 'nao-paga'],
    ['a suspended label', { suspended_at: 'x' }, 'suspensa'],
    [
      'only expired_at filled',
      { expired_at: 'x', paid_at: 'x', generated_at: 'x', status: 'released' },
      'ativa',
    ],
    ['cancelled but posted', { canceled_at: 'x', posted_at: 'x' }, 'postada'],
    ['another label', { id: 'other', canceled_at: 'x' }, 'indefinida'],
  ])('NEAR-MISS: %s is never replaced', async (_r, campos, situacao) => {
    const api = makeApi({
      getOrder: vi.fn(async () => order({ id: 'old-label', ...campos })),
    });
    const d = substituindo(api);
    const erro = await comprarEtiqueta(d).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(MelhorEnvioEtiquetaNaoSubstituivelError);
    expect(erro).toHaveProperty('situacao', situacao);
    expect(api.addToCart).not.toHaveBeenCalled();
    expect(api.checkout).not.toHaveBeenCalled();
    expect(d.persistPrintLabelId).not.toHaveBeenCalled();
  });

  it.each([
    ['timeout', new MelhorEnvioTimeoutError('x', { operacao: 'getOrder', timeoutMs: 10_000 })],
    ['404', new MelhorEnvioHttpError('x', 404, null)],
  ])('NEAR-MISS: a label that could not be read (%s) is never replaced', async (_r, falha) => {
    const api = makeApi({ getOrder: vi.fn(async () => Promise.reject(falha)) });
    await expect(comprarEtiqueta(substituindo(api))).rejects.toBe(falha);
    expect(api.addToCart).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: without the confirmation an expired label is refused, never paid again', async () => {
    const api = makeApi({ getOrder: vi.fn(async () => order({ status: 'expired' })) });
    await expect(comprarEtiqueta(deps(api, 'label-1'))).rejects.toMatchObject({
      name: 'MelhorEnvioLabelTerminalError',
      reason: 'expired',
    });
    expect(api.addToCart).not.toHaveBeenCalled();
    expect(api.checkout).not.toHaveBeenCalled();
  });
});
