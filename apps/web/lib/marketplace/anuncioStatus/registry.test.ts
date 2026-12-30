import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';

import type { MotivoNaoSuportado } from '@/lib/marketplace/caps/suporteCanal';
import { PROVIDERS, definirStatusParaIntegracao, resolveAnuncioStatusProvider } from './registry';
import { lojaIntegradaAnuncioStatusProvider } from './providers/lojaIntegrada';
import { shopeeAnuncioStatusProvider } from './providers/shopee';
import type { AnuncioStatusInput } from './types';

const input = (over: Partial<AnuncioStatusInput> = {}): AnuncioStatusInput => ({
  integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true },
  produtoIds: ['p1', 'p2'],
  nomePorProdutoId: new Map([['p1', 'Camiseta']]),
  acao: 'pausar',
  deps: { mercadoLivre: null, shopee: null, lojaIntegrada: null, amazon: null },
  ...over,
});

/**
 * Every tipo the caps table does not clear, with the reason it gives. Loja
 * Integrada sits here although it HAS a provider row (step 11, ahead of its own
 * step-22 caps flip): the caps answer first, so it still falls back.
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
  // ⚠️ Loja Integrada and Amazon are the near-miss of the lines above, and the
  // only tipos on the other side of them: their Phase 0 surveys answered this
  // capability `'sim'`, so the honest reason is that WE have not built the
  // channel — not that nobody has looked. Shopee left this table in step 21
  // (#1529) and flipped at step 22 (#1530): it has a provider row, pinned below.
  // Each flips `implementado` at its own step 22
  // (`.master_plans/loja-integrada/loja-integrada-marketplace-integration.md:68`,
  // `.master_plans/amazon/amazon-marketplace-integration.md` step 22); whichever
  // channel flips LAST re-points this example. The arm itself is pinned
  // table-free in `suporteCanal.test.ts:16-25`.
  [INTEGRACAO_TIPO.lojaIntegrada, 'canal-nao-implementado'],
  [INTEGRACAO_TIPO.amazon, 'canal-nao-implementado'],
];

describe('resolveAnuncioStatusProvider', () => {
  it('claims Mercado Livre', () => {
    expect(resolveAnuncioStatusProvider(INTEGRACAO_TIPO.mercadoLivre).tipos).toContain(
      INTEGRACAO_TIPO.mercadoLivre,
    );
  });

  it('routes Shopee to its provider', () => {
    expect(resolveAnuncioStatusProvider(INTEGRACAO_TIPO.shopee)).toBe(shopeeAnuncioStatusProvider);
  });

  it('the table above covers every tipo the caps do not clear', () => {
    expect(new Set(NAO_SUPORTADOS.map(([tipo]) => tipo))).toEqual(
      new Set(
        Object.values(INTEGRACAO_TIPO).filter(
          (t) => t !== INTEGRACAO_TIPO.mercadoLivre && t !== INTEGRACAO_TIPO.shopee,
        ),
      ),
    );
  });

  it.each(NAO_SUPORTADOS)(
    'tipo %s falls back to the placeholder, saying %s',
    async (tipo, motivo) => {
      const provider = resolveAnuncioStatusProvider(tipo);
      // Claiming no tipos is what makes registering a real channel a one-line
      // change instead of also remembering to edit the placeholder.
      expect(provider.tipos).toEqual([]);
      const res = await provider.definirStatus(
        input({ integracao: { id: 'c2', nome: 'Conta', tipo, ativo: true } }),
      );
      expect(res.rows).toHaveLength(2);
      expect(res.rows[0]).toMatchObject({ outcome: 'pulado', motivo });
    },
  );

  it('registers exactly the tipos its providers claim', () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual(
      [
        String(INTEGRACAO_TIPO.mercadoLivre),
        String(INTEGRACAO_TIPO.shopee),
        String(INTEGRACAO_TIPO.lojaIntegrada),
      ].sort(),
    );
  });

  it('Loja Integrada has its row, and STILL resolves to the placeholder until the step-22 flip', () => {
    // The rows-first middle state. Red the day `implementado` flips: then this test
    // becomes "routes Loja Integrada to its provider", like Shopee's above.
    expect(PROVIDERS[INTEGRACAO_TIPO.lojaIntegrada]).toBe(lojaIntegradaAnuncioStatusProvider);
    const provider = resolveAnuncioStatusProvider(INTEGRACAO_TIPO.lojaIntegrada);
    expect(provider).not.toBe(lojaIntegradaAnuncioStatusProvider);
    expect(provider.tipos).toEqual([]);
  });

  it('explains itself per produto, naming the conta and the reason', async () => {
    const res = await resolveAnuncioStatusProvider(INTEGRACAO_TIPO.lojaIntegrada).definirStatus(
      input({
        integracao: {
          id: 'c2',
          nome: 'Loja Integrada',
          tipo: INTEGRACAO_TIPO.lojaIntegrada,
          ativo: true,
        },
      }),
    );
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]!.mensagem).toContain('Loja Integrada');
    expect(res.rows[0]!.mensagem).toContain('pausa de anúncios');
    // ⚠️ Unbuilt, NOT "the provider cannot" — Loja Integrada's survey answered
    // `pausarAnuncio` `'sim'` (`ativo` on the full-body PUT), and reading an
    // unbuilt channel as a refusal is the claim the tri-state exists to prevent.
    // Loja Integrada flips `implementado` at ITS step 22
    // (`.master_plans/loja-integrada/loja-integrada-marketplace-integration.md:68`);
    // whichever channel flips second re-points this example. The arm itself is
    // pinned table-free in `suporteCanal.test.ts:16-25`.
    expect(res.rows[0]!.motivo).toBe('canal-nao-implementado');
  });

  it('an UNSURVEYED channel still says "nobody checked", not "we have not built it"', async () => {
    const res = await resolveAnuncioStatusProvider(INTEGRACAO_TIPO.magalu).definirStatus(
      input({
        integracao: { id: 'c3', nome: 'Magalu', tipo: INTEGRACAO_TIPO.magalu, ativo: true },
      }),
    );
    expect(res.rows[0]!.motivo).toBe('canal-nao-pesquisado');
    expect(res.rows[0]!.mensagem).toContain('Magalu');
  });
});

describe('definirStatusParaIntegracao', () => {
  it('refuses a DEACTIVATED conta before reaching any provider', async () => {
    const res = await definirStatusParaIntegracao(
      input({
        integracao: { id: 'c1', nome: 'Loja', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: false },
      }),
    );
    expect(res.rows).toHaveLength(2);
    expect(res.rows.every((r) => r.motivo === 'integracao-desativada')).toBe(true);
    // A row per produto, so nothing in the selection goes unaccounted for.
    expect(res.rows.map((r) => r.produtoId)).toEqual(['p1', 'p2']);
  });

  it('dispatches an ACTIVE ML conta to the real provider', async () => {
    // No client, so the provider answers `sem-cliente` — which is exactly the
    // evidence that dispatch happened rather than the ativo gate firing.
    const res = await definirStatusParaIntegracao(input());
    expect(res.rows[0]).toMatchObject({ motivo: 'sem-cliente' });
  });
});
