import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';

import {
  type MotivoNaoSuportado,
  type VereditoCanal,
  vereditoCanal,
  vereditoComLiberacao,
} from '@/lib/marketplace/caps/suporteCanal';
import {
  PRECO_LIBERADO_ANTES_DO_FLIP,
  PROVIDERS,
  enviarPrecoParaIntegracao,
  resolvePricePushProvider,
  suportePrecoDoCanal,
} from './registry';
import { suporteAnuncioStatusDoCanal } from '../anuncioStatus/registry';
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
 * Every tipo this registry does not serve, with the reason the caps give. Loja
 * Integrada and Amazon left this table through the price-only release
 * (`PRECO_LIBERADO_ANTES_DO_FLIP`, pinned in its own block below), not through a
 * caps flip.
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
  // No tipo answers `'canal-nao-implementado'` here any more: the two channels
  // still in that state at the caps level are the released ones. The arm itself is
  // pinned table-free in `suporteCanal.test.ts`.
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
            t !== INTEGRACAO_TIPO.lojaIntegrada &&
            t !== INTEGRACAO_TIPO.amazon,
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

  it('routes Amazon to its provider, released ahead of its step-22 caps flip', () => {
    // As Loja Integrada below: the CAPS still say "not built", the release opens it.
    expect(vereditoCanal('preco', INTEGRACAO_TIPO.amazon, PROVIDERS)).toEqual({
      suportado: false,
      motivo: 'canal-nao-implementado',
    });
    expect(suportePrecoDoCanal(INTEGRACAO_TIPO.amazon)).toEqual({ suportado: true });
    expect(resolvePricePushProvider(INTEGRACAO_TIPO.amazon)).toBe(amazonPriceProvider);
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
          nome: 'Magalu BR',
          tipo: INTEGRACAO_TIPO.magalu,
          ativo: true,
        },
      }),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'canal-nao-pesquisado' });
    // It must name the channel — "not supported" alone is not actionable.
    expect(res.rows[0]!.mensagem).toContain('Magalu BR');
    // ⚠️ The near-miss: "nobody checked" must not read as "the provider cannot",
    // and must not read as "we have not built it" either (Magalu has had no Phase 0
    // survey). Each arm is pinned table-free in `suporteCanal.test.ts`.
    expect(res.rows[0]!.mensagem).toContain('ainda não foi verificado');
    expect(res.rows[0]!.mensagem).not.toContain('o Magalu não oferece');
    expect(res.rows[0]!.mensagem).not.toContain('ainda não foi implementado');
    // And it names the OPERATION, so the stock twin's sentence is distinguishable.
    expect(res.rows[0]!.mensagem).toContain('envio de preços');
  });
});

describe('the price-only release ahead of a caps flip (PRECO_LIBERADO_ANTES_DO_FLIP)', () => {
  it('releases exactly Loja Integrada and Amazon', () => {
    // Written out, never derived from the set it checks.
    expect([...PRECO_LIBERADO_ANTES_DO_FLIP]).toEqual([
      INTEGRACAO_TIPO.lojaIntegrada,
      INTEGRACAO_TIPO.amazon,
    ]);
  });

  it('is PRICE only: both channels stay closed in the pause registry', () => {
    // The stock registry is no witness: it opens both through its OWN list.
    for (const tipo of [INTEGRACAO_TIPO.lojaIntegrada, INTEGRACAO_TIPO.amazon]) {
      expect(suporteAnuncioStatusDoCanal(tipo), String(tipo)).toEqual({
        suportado: false,
        motivo: 'canal-nao-implementado',
      });
    }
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
