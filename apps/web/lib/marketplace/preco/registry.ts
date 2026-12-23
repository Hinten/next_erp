import { INTEGRACAO_TIPO, INTEGRACAO_TIPO_LABELS, type IntegracaoTipo } from '@delfrance/schemas';

import { type VereditoCanal, vereditoCanal } from '@/lib/marketplace/caps/suporteCanal';

import { buildProviderMap } from '../push/types';
import { amazonPriceProvider } from './providers/amazon';
import { lojaIntegradaPriceProvider } from './providers/lojaIntegrada';
import { mercadoLivrePriceProvider } from './providers/mercadoLivre';
import { shopeePriceProvider } from './providers/shopee';
import { criarUnsupportedChannelPriceProvider } from './providers/unsupportedChannel';
import type { PricePushChannelResult, PricePushInput, PricePushProvider } from './types';

/**
 * The marketplace price-push registry — the channel-agnostic dispatch that
 * replaces the legacy chain of `if (integracao.tipo == …)` arms in
 * `EnviarPrecoDialog` (`.old/lib/produtos/pages/produtoTableView.dart:531-1000`).
 * Adding a channel is one provider file, one backend route and one `PROVIDERS`
 * row (see `README.md`); the orchestrator, the dialog and the other providers
 * stay untouched.
 *
 * The twin of `lib/marketplace/estoque/registry.ts`, down to the gate.
 *
 * ⚠️ The Amazon and Loja Integrada rows are registered AHEAD of their caps flips
 * (each channel's master plan step 13 → step 22, the Shopee rows-first
 * precedent). `resolvePricePushProvider` asks the caps first, so a rows-first row
 * is unreachable by itself; both are reachable ahead of their flips through ONE
 * named price-only release (`PRECO_LIBERADO_ANTES_DO_FLIP`, below). `caps/registriesAlinhadas.test.ts`
 * pins the caps-level middle state of both, one pair per row.
 */
export const PROVIDERS: Readonly<Partial<Record<IntegracaoTipo, PricePushProvider>>> =
  buildProviderMap(
    [
      mercadoLivrePriceProvider,
      shopeePriceProvider,
      amazonPriceProvider,
      lojaIntegradaPriceProvider,
    ],
    'Price push',
  );

/**
 * ⚠️ THE PRICE-ONLY RELEASES AHEAD OF A CAPS FLIP — the channels whose PRICE
 * surfaces open while their caps row still says `implementado: false`.
 *
 * Loja Integrada, the owner's decision (2026-12-21): its price send is being
 * switched on in production behind its OWN backend valve (dry-run, then a canary,
 * then `*`), and an operator's click is the ONLY way an LI price reaches the
 * store. So its two price surfaces open now — "Atualizar preços na loja" (the
 * conta page and the `/canais/loja-integrada` rail) and the Loja Integrada rows
 * of `/produtos` "Enviar preços" — while the channel's step 22, gated on publish
 * and pause being built, still keeps `implementado` false.
 *
 * Amazon, the owner's decision (2026-12-23): the same shape. Its backend valve and
 * canary list decide what is written, an operator's click is the only way a price
 * reaches it, and a manual push there refuses a drop of more than half. The
 * release opens the Amazon rows of `/produtos` "Enviar preços"; the conta page's
 * "Atualizar preços" never asked this registry.
 *
 * Nothing else of either channel opens: the stock push, the pause, the `/canais`
 * badge and the caps panel read the caps or their own registry's verdict, never
 * this set. `caps/registriesAlinhadas.test.ts` keeps pinning (preco, Loja
 * Integrada) and (preco, Amazon) as `canal-nao-implementado` at the CAPS level
 * (`vereditoCanal`), which this release does not change.
 *
 * Delete a channel's entry with its step-22 flip (the release is then a no-op
 * for it, and `registry.test.ts` goes red to say so).
 */
export const PRECO_LIBERADO_ANTES_DO_FLIP: ReadonlySet<IntegracaoTipo> = new Set<IntegracaoTipo>([
  INTEGRACAO_TIPO.lojaIntegrada,
  INTEGRACAO_TIPO.amazon,
]);

/**
 * The release, as a pure function of the caps verdict, so every arm can be
 * exercised table-free. NARROW by construction: it turns exactly
 * `canal-nao-implementado` into supported, for a listed tipo that HAS a provider
 * row. A provider that cannot (`'nao'`), a question nobody answered
 * (`'desconhecido'`) and a channel with no row keep their own reason.
 */
export function vereditoComLiberacao<P>(
  veredito: VereditoCanal,
  tipo: IntegracaoTipo,
  liberados: ReadonlySet<IntegracaoTipo>,
  providers: Partial<Record<IntegracaoTipo, P>>,
): VereditoCanal {
  if (veredito.suportado || veredito.motivo !== 'canal-nao-implementado') return veredito;
  if (!liberados.has(tipo) || providers[tipo] === undefined) return veredito;
  return { suportado: true };
}

/**
 * What `MARKETPLACE_TIPO_CAPS` says about sending prices to this channel, and --
 * when it says no — which reason applies, after the price-only releases above.
 * The twin of `suporteEstoqueDoCanal`.
 */
export function suportePrecoDoCanal(tipo: IntegracaoTipo): VereditoCanal {
  return vereditoComLiberacao(
    vereditoCanal('preco', tipo, PROVIDERS),
    tipo,
    PRECO_LIBERADO_ANTES_DO_FLIP,
    PROVIDERS,
  );
}

/**
 * The caps row decides; an exact tipo match then serves it. Anything else falls
 * back to the placeholder CARRYING the reason (#1430) — see the stock twin for
 * why "a provider file exists" was the wrong question.
 */
export function resolvePricePushProvider(tipo: IntegracaoTipo): PricePushProvider {
  const veredito = suportePrecoDoCanal(tipo);
  if (!veredito.suportado) return criarUnsupportedChannelPriceProvider(veredito.motivo);
  return PROVIDERS[tipo] ?? criarUnsupportedChannelPriceProvider('canal-sem-provider');
}

/**
 * The shared entry point: run the channel-agnostic gates, then dispatch.
 *
 * The only gate is the deactivated-integração arm the stock push also carries
 * (`enviarEstoqueDialog.dart:249-259`). "Produto não encontrado" and "Integração
 * não encontrada" belong to the orchestrator, which holds the documents.
 */
export function enviarPrecoParaIntegracao(input: PricePushInput): Promise<PricePushChannelResult> {
  const { integracao, produtoIds } = input;
  if (!integracao.ativo) {
    return Promise.resolve({
      pausadoAte: null,
      rows: produtoIds.map((produtoId) => ({
        key: `${produtoId}:${integracao.id}:-`,
        produtoId,
        produtoNome: input.nomePorProdutoId.get(produtoId) ?? null,
        integracaoId: integracao.id,
        integracaoNome: integracao.nome,
        anuncioId: null,
        linkDocId: null,
        outcome: 'pulado' as const,
        motivo: 'integracao-desativada',
        mensagem: `Integração desativada (${INTEGRACAO_TIPO_LABELS[integracao.tipo]}).`,
        preco: null,
        precoAnterior: null,
      })),
    });
  }
  return resolvePricePushProvider(integracao.tipo).enviarPreco(input);
}
