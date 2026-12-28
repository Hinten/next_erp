import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';

import { type MotivoNaoSuportado, vereditoCanal } from '@/lib/marketplace/caps/suporteCanal';
import {
  ESTOQUE_LIBERADO_ANTES_DO_FLIP,
  PROVIDERS,
  enviarEstoqueParaIntegracao,
  resolveStockPushProvider,
  suporteEstoqueDoCanal,
} from './registry';
import { amazonStockProvider } from './providers/amazon';
import { lojaIntegradaStockProvider } from './providers/lojaIntegrada';
import { mercadoLivreStockProvider } from './providers/mercadoLivre';
import { shopeeStockProvider } from './providers/shopee';
import type { StockPushInput } from './types';

function input(over: Partial<StockPushInput> = {}): StockPushInput {
  return {
    integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true },
    produtoIds: ['p1'],
    nomePorProdutoId: new Map([['p1', 'Camiseta']]),
    reenviarComErro: false,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: null, amazon: null },
    ...over,
  };
}

/**
 * Every tipo this registry does not serve, with the reason it gives. Loja
 * Integrada and Amazon left this table through the stock-only release
 * (`ESTOQUE_LIBERADO_ANTES_DO_FLIP`, pinned in its own tests below), not through a
 * caps flip: `caps/registriesAlinhadas.test.ts` still pins both as not built at
 * the caps level.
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
];

describe('resolveStockPushProvider', () => {
  it('routes Mercado Livre to its provider', () => {
    expect(resolveStockPushProvider(INTEGRACAO_TIPO.mercadoLivre)).toBe(mercadoLivreStockProvider);
  });

  it('routes Shopee to its provider', () => {
    expect(resolveStockPushProvider(INTEGRACAO_TIPO.shopee)).toBe(shopeeStockProvider);
  });

  it('the table above covers every tipo without a reachable provider', () => {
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
      const provider = resolveStockPushProvider(tipo);
      // Claiming no tipos is what makes registering a real channel a one-line
      // change instead of also remembering to edit the placeholder.
      expect(provider.tipos).toEqual([]);
      const res = await provider.enviarEstoque(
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
        String(INTEGRACAO_TIPO.lojaIntegrada),
        String(INTEGRACAO_TIPO.amazon),
      ].sort(),
    );
  });

  it('routes Loja Integrada to its provider, released ahead of its step-22 caps flip', () => {
    // The release is what opens it: the CAPS still say "not built" (the pair
    // `caps/registriesAlinhadas.test.ts` pins), and the registry's verdict says
    // supported. Red the day the release is removed without the caps flip.
    expect(vereditoCanal('estoque', INTEGRACAO_TIPO.lojaIntegrada, PROVIDERS)).toEqual({
      suportado: false,
      motivo: 'canal-nao-implementado',
    });
    expect(suporteEstoqueDoCanal(INTEGRACAO_TIPO.lojaIntegrada)).toEqual({ suportado: true });
    expect(resolveStockPushProvider(INTEGRACAO_TIPO.lojaIntegrada)).toBe(
      lojaIntegradaStockProvider,
    );
  });

  it('routes Amazon to its provider, released ahead of its step-22 caps flip', () => {
    // As Loja Integrada's above: the caps still refuse it, the release opens it.
    expect(vereditoCanal('estoque', INTEGRACAO_TIPO.amazon, PROVIDERS)).toEqual({
      suportado: false,
      motivo: 'canal-nao-implementado',
    });
    expect(suporteEstoqueDoCanal(INTEGRACAO_TIPO.amazon)).toEqual({ suportado: true });
    expect(resolveStockPushProvider(INTEGRACAO_TIPO.amazon)).toBe(amazonStockProvider);
  });

  it('releases exactly Loja Integrada and Amazon', () => {
    // Written out, never derived from the set it checks. The release's own arms
    // are pinned table-free in `../preco/registry.test.ts`, which shares it.
    expect([...ESTOQUE_LIBERADO_ANTES_DO_FLIP]).toEqual([
      INTEGRACAO_TIPO.lojaIntegrada,
      INTEGRACAO_TIPO.amazon,
    ]);
  });
});

describe('enviarEstoqueParaIntegracao — the shared gates', () => {
  it('short-circuits a deactivated integração WITHOUT calling the provider', async () => {
    // Legacy parity (enviarEstoqueDialog.dart:249-259, "Integração desativada").
    const spy = vi.spyOn(mercadoLivreStockProvider, 'enviarEstoque');
    const res = await enviarEstoqueParaIntegracao(
      input({
        integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: false },
      }),
    );
    expect(spy).not.toHaveBeenCalled();
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'integracao-desativada' });
    spy.mockRestore();
  });

  it('an unsupported channel reports itself, and says WHICH reason applies', async () => {
    const res = await enviarEstoqueParaIntegracao(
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
    // nor as "we have not built it" (Magalu has had no Phase 0 survey). Those were
    // one sentence before #1430. Each arm is pinned table-free in
    // `suporteCanal.test.ts`.
    expect(res.rows[0]!.mensagem).toContain('ainda não foi verificado');
    expect(res.rows[0]!.mensagem).not.toContain('o Magalu não oferece');
    expect(res.rows[0]!.mensagem).not.toContain('ainda não foi implementado');
  });

  it('an UNSURVEYED channel gets the other reason, not this one', async () => {
    const res = await enviarEstoqueParaIntegracao(
      input({
        integracao: { id: 'c8', nome: 'Magalu BR', tipo: INTEGRACAO_TIPO.magalu, ativo: true },
      }),
    );
    expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo: 'canal-nao-pesquisado' });
    expect(res.rows[0]!.mensagem).toContain('ainda não foi verificado');
    expect(res.rows[0]!.mensagem).not.toContain('não oferece');
  });
});
