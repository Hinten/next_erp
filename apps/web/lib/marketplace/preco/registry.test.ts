import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';

import {
  type MotivoNaoSuportado,
  type VereditoCanal,
  vereditoCanal,
} from '@/lib/marketplace/caps/suporteCanal';
import {
  PRECO_LIBERADO_ANTES_DO_FLIP,
  PROVIDERS,
  enviarPrecoParaIntegracao,
  resolvePricePushProvider,
  suportePrecoDoCanal,
  vereditoComLiberacao,
} from './registry';
import { amazonPriceProvider } from './providers/amazon';
import { lojaIntegradaPriceProvider } from './providers/lojaIntegrada';
import { mercadoLivrePriceProvider } from './providers/mercadoLivre';
import { shopeePriceProvider } from './providers/shopee';
import type { PricePushInput } from './types';

function input(over: Partial<PricePushInput> = {}): PricePushInput {
  return {
    integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true },
    produtoIds: ['p1'],
    nomePorProdutoId: new Map([['p1', 'Camiseta']]),
    baixarPreco: false,
    incluirNaoPublicados: true,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: null, amazon: null },
    ...over,
  };
}

/**
 * Every tipo the caps table does not clear, with the reason it gives. Amazon sits
 * here although it HAS a provider row (its step 13, ahead of its step-22 caps
 * flip): the caps answer first, so it still falls back. Loja Integrada left this
 * table through the price-only release (`PRECO_LIBERADO_ANTES_DO_FLIP`, pinned in
 * its own block below), not through a caps flip.
 *
 * Written out rather than derived: a test that loops the constant it validates
 * passes for any content. The coverage assertion below is what keeps it
 * exhaustive, so a newly added `IntegracaoTipo` still cannot slip past — and
 * THIS is the pair of assertions a second-channel PR edits.
 */
const NAO_SUPORTADOS: ReadonlyArray<readonly [IntegracaoTipo, MotivoNaoSuportado]> = [
  [INTEGRACAO_TIPO.nenhuma, 'nao-marketplace'],
  [INTEGRACAO_TIPO.whatsapp, 'nao-marketplace'],
  [INTEGRACAO_TIPO.balcao, 'nao-marketplace'],
  // ⚠️ `'canal-nao-pesquisado'`, never `'canal-nao-suportado'`: nobody has read
  // these providers' documentation, and a `'nao'` here would be the unverified
  // claim #815 undid.
  [INTEGRACAO_TIPO.facebook, 'canal-nao-pesquisado'],
  [INTEGRACAO_TIPO.magalu, 'canal-nao-pesquisado'],
  [INTEGRACAO_TIPO.tiktok, 'canal-nao-pesquisado'],
  // ⚠️ Amazon is the near-miss of the lines above, and the only tipo on the
  // other side of them: its Phase 0 survey answered this capability `'sim'`, so
  // the honest reason is that WE have not built the channel — not that nobody
  // has looked. Shopee left this table in step 21 (#1529) and flipped at step 22
  // (#1530); Loja Integrada left it through its price-only release (2026-12-21).
  // Amazon already has its row too (rows-first, pinned below); the caps answer
  // first. It flips `implementado` at its own step 22
  // (`.master_plans/amazon/amazon-marketplace-integration.md` step 22), and that
  // flip re-points this example. The arm itself is pinned table-free in
  // `suporteCanal.test.ts:16-25`.
  [INTEGRACAO_TIPO.amazon, 'canal-nao-implementado'],
];

describe('resolvePricePushProvider', () => {
  it('routes Mercado Livre to its provider', () => {
    expect(resolvePricePushProvider(INTEGRACAO_TIPO.mercadoLivre)).toBe(mercadoLivrePriceProvider);
  });

  it('routes Shopee to its provider', () => {
    expect(resolvePricePushProvider(INTEGRACAO_TIPO.shopee)).toBe(shopeePriceProvider);
  });

  it('the table above covers every tipo the caps do not clear', () => {
    expect(new Set(NAO_SUPORTADOS.map(([tipo]) => tipo))).toEqual(
      new Set(
        Object.values(INTEGRACAO_TIPO).filter(
          (t) =>
            t !== INTEGRACAO_TIPO.mercadoLivre &&
            t !== INTEGRACAO_TIPO.shopee &&
            t !== INTEGRACAO_TIPO.lojaIntegrada,
        ),
      ),
    );
  });

  it.each(NAO_SUPORTADOS)(
    'tipo %s falls back to the placeholder, saying %s',
    async (tipo, motivo) => {
      const provider = resolvePricePushProvider(tipo);
      expect(provider.tipos).toEqual([]);
      const res = await provider.enviarPreco(
        input({ integracao: { id: 'c9', nome: 'Conta', tipo, ativo: true } }),
      );
      expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo });
    },
  );

  it('registers exactly the tipos its providers claim', () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual(
      [
        String(INTEGRACAO_TIPO.mercadoLivre),
        String(INTEGRACAO_TIPO.shopee),
        String(INTEGRACAO_TIPO.amazon),
        String(INTEGRACAO_TIPO.lojaIntegrada),
      ].sort(),
    );
  });

  it('Amazon has its row, and STILL resolves to the placeholder until the step-22 flip', async () => {
    // The rows-first middle state: the row exists, the caps say "not built", and
    // the caps answer first. Red the day Amazon's `implementado` flips — then
    // this test becomes "routes Amazon to its provider", like Shopee's above.
    expect(PROVIDERS[INTEGRACAO_TIPO.amazon]).toBe(amazonPriceProvider);
    const provider = resolvePricePushProvider(INTEGRACAO_TIPO.amazon);
    expect(provider).not.toBe(amazonPriceProvider);
    expect(provider.tipos).toEqual([]);
    const res = await provider.enviarPreco(
      input({
        integracao: { id: 'c9', nome: 'Conta', tipo: INTEGRACAO_TIPO.amazon, ativo: true },
      }),
    );
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'canal-nao-implementado' });
  });

  it('routes Loja Integrada to its provider, released ahead of its step-22 caps flip', () => {
    // The release is what opens it: the CAPS still say "not built" (the pair
    // `caps/registriesAlinhadas.test.ts` pins), and the registry's verdict says
    // supported. Red the day the release is removed without the caps flip.
    expect(vereditoCanal('preco', INTEGRACAO_TIPO.lojaIntegrada, PROVIDERS)).toEqual({
      suportado: false,
      motivo: 'canal-nao-implementado',
    });
    expect(suportePrecoDoCanal(INTEGRACAO_TIPO.lojaIntegrada)).toEqual({ suportado: true });
    expect(resolvePricePushProvider(INTEGRACAO_TIPO.lojaIntegrada)).toBe(
      lojaIntegradaPriceProvider,
    );
  });
});

describe('enviarPrecoParaIntegracao — the shared gates', () => {
  it('short-circuits a deactivated integração WITHOUT calling the provider', async () => {
    const spy = vi.spyOn(mercadoLivrePriceProvider, 'enviarPreco');
    const res = await enviarPrecoParaIntegracao(
      input({
        integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: false },
      }),
    );
    expect(spy).not.toHaveBeenCalled();
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'integracao-desativada' });
    spy.mockRestore();
  });

  it('an unsupported channel reports itself, and says WHICH reason applies', async () => {
    const res = await enviarPrecoParaIntegracao(
      input({
        integracao: {
          id: 'c9',
          nome: 'Amazon BR',
          tipo: INTEGRACAO_TIPO.amazon,
          ativo: true,
        },
      }),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'canal-nao-implementado' });
    // It must name the channel — "not supported" alone is not actionable.
    expect(res.rows[0]!.mensagem).toContain('Amazon BR');
    // ⚠️ The near-miss: "we have not built it" must not read as "the provider
    // cannot", and must not read as "nobody checked" either — Amazon's Phase 0
    // survey answered `enviarPreco` `'sim'`. Amazon flips `implementado` at ITS
    // step 22 (`.master_plans/amazon/amazon-marketplace-integration.md`), and that
    // flip re-points this example (Loja Integrada left it through its price-only
    // release). The arm itself is pinned table-free in `suporteCanal.test.ts:16-25`.
    expect(res.rows[0]!.mensagem).toContain('ainda não foi implementado');
    expect(res.rows[0]!.mensagem).not.toContain('não oferece');
    expect(res.rows[0]!.mensagem).not.toContain('ainda não foi verificado');
    // And it names the OPERATION, so the stock twin's sentence is distinguishable.
    expect(res.rows[0]!.mensagem).toContain('envio de preços');
  });
});

describe('the price-only release ahead of a caps flip (PRECO_LIBERADO_ANTES_DO_FLIP)', () => {
  it('releases exactly Loja Integrada — Amazon, the same middle state, is NOT released', () => {
    // Written out, never derived from the set it checks.
    expect([...PRECO_LIBERADO_ANTES_DO_FLIP]).toEqual([INTEGRACAO_TIPO.lojaIntegrada]);
    expect(suportePrecoDoCanal(INTEGRACAO_TIPO.amazon)).toEqual({
      suportado: false,
      motivo: 'canal-nao-implementado',
    });
  });

  const LIBERADOS: ReadonlySet<IntegracaoTipo> = new Set([INTEGRACAO_TIPO.lojaIntegrada]);
  const COM_PROVIDER = { [INTEGRACAO_TIPO.lojaIntegrada]: 'provider' } as const;
  const naoImplementado: VereditoCanal = { suportado: false, motivo: 'canal-nao-implementado' };

  it('opens canal-nao-implementado for a listed tipo with a provider row', () => {
    expect(
      vereditoComLiberacao(naoImplementado, INTEGRACAO_TIPO.lojaIntegrada, LIBERADOS, COM_PROVIDER),
    ).toEqual({ suportado: true });
  });

  it.each<[string, VereditoCanal, IntegracaoTipo, Partial<Record<IntegracaoTipo, string>>]>([
    // Each case differs from the one above in ONE fact.
    [
      'a tipo not listed',
      naoImplementado,
      INTEGRACAO_TIPO.amazon,
      { [INTEGRACAO_TIPO.amazon]: 'p' },
    ],
    ['a listed tipo with no provider row', naoImplementado, INTEGRACAO_TIPO.lojaIntegrada, {}],
    [
      'a provider that CANNOT (canal-nao-suportado)',
      { suportado: false, motivo: 'canal-nao-suportado' },
      INTEGRACAO_TIPO.lojaIntegrada,
      COM_PROVIDER,
    ],
    [
      'a question nobody answered (canal-nao-pesquisado)',
      { suportado: false, motivo: 'canal-nao-pesquisado' },
      INTEGRACAO_TIPO.lojaIntegrada,
      COM_PROVIDER,
    ],
    [
      'not a marketplace',
      { suportado: false, motivo: 'nao-marketplace' },
      INTEGRACAO_TIPO.lojaIntegrada,
      COM_PROVIDER,
    ],
  ])('keeps the verdict for %s', (_caso, veredito, tipo, providers) => {
    expect(vereditoComLiberacao(veredito, tipo, LIBERADOS, providers)).toBe(veredito);
  });

  it('an already-supported verdict passes through untouched', () => {
    const sim: VereditoCanal = { suportado: true };
    expect(vereditoComLiberacao(sim, INTEGRACAO_TIPO.shopee, LIBERADOS, {})).toBe(sim);
  });
});
