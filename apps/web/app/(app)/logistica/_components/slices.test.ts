import { describe, expect, it } from 'vitest';
import { VINCULO_INT_FRETE_CONTA } from '@delfrance/schemas';
import { LOGISTICA_SLICES, SECTION, SHARED_EXCLUDED } from './slices';

/**
 * Every channel's conta back-reference on `int_frete` is server-owned — written
 * only by its channel's `onIntegracao…Changed` trigger and that channel's
 * backfill/window pass, all through `@delfrance/data/admin/frete` (#782, #1528,
 * #1826, #1930) — and is protected by CONVENTION only: `SHARED_EXCLUDED` is an
 * exclude-list over the shared `intFreteSchema`, so a back-ref missing from it
 * renders as an editable text input on every `/logistica` slice. The list is
 * derived from `VINCULO_INT_FRETE_CONTA`, so a fifth channel's row is demanded
 * here by itself.
 */
describe('SHARED_EXCLUDED', () => {
  it('hides every channel conta back-reference on every /logistica slice', () => {
    const refs = Object.values(VINCULO_INT_FRETE_CONTA)
      .map((v) => v.campoBackRef)
      .sort();
    // Non-vacuity: an emptied constant fails here, not silently.
    expect(refs).toEqual([
      'contaAmazonContaFreteAmazonOuterRef',
      'contaLojaIntegradaEnviosOuterRef',
      'contaMercadoLivreMercadoEnviosOuterRef',
      'contaShopeeFreteOuterRef',
      'contaTikTokFreteOuterRef',
    ]);
    for (const k of refs) expect(SHARED_EXCLUDED).toContain(k);
  });
});

describe('agenciasPadrao', () => {
  it('is offered on the Melhor Envio slice only', () => {
    for (const slice of Object.values(LOGISTICA_SLICES)) {
      const visivel = !slice.extraExcluded.includes('agenciasPadrao');
      expect(visivel).toBe(slice.slug === 'melhor-envios');
      expect(slice.sections.includes(SECTION.agencias)).toBe(visivel);
    }
  });
});
