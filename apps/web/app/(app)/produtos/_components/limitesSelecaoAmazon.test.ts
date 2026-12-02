import { describe, expect, it } from 'vitest';
import {
  MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON,
  MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON,
} from '@delfrance/schemas';

import { MAX_SELECAO_ENVIO_ESTOQUE } from './useEnviarEstoqueAction';
import { MAX_SELECAO_ENVIO_PRECO } from './useEnviarPrecoAction';

/**
 * The cap guard: a /produtos selection must always fit in ONE Amazon manual-push
 * request.
 *
 * The push run hands a supported conta the WHOLE selection (`push/run.ts`), and
 * the Amazon providers send it as one request, never sliced: the routes name
 * their tasks per request, and a slice would also step around the route's own
 * whole-request SKU limit. Each route refuses a body above its produto cap WHOLE
 * — a 400, nothing queued. So a dialog cap raised past the route's would turn
 * every large Amazon push into a refusal, with every other channel still green
 * and nothing in CI saying so. Raising either dialog cap reds here instead; the
 * fix is a deliberate decision about the route's bound (or about slicing in the
 * provider), never a bigger number alone.
 *
 * The price pair holds before the price provider exists: the dialog cap is
 * shared, and the provider's arrival must not be what discovers the overflow.
 */
describe('the /produtos selection caps fit one Amazon manual-push request', () => {
  it('stock: the dialog cap never exceeds the stock route cap', () => {
    expect(MAX_SELECAO_ENVIO_ESTOQUE).toBeLessThanOrEqual(MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON);
  });

  it('price: the dialog cap never exceeds the price route cap', () => {
    expect(MAX_SELECAO_ENVIO_PRECO).toBeLessThanOrEqual(MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON);
  });
});
