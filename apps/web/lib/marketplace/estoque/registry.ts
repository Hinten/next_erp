import { INTEGRACAO_TIPO, INTEGRACAO_TIPO_LABELS, type IntegracaoTipo } from '@delfrance/schemas';

import {
  type VereditoCanal,
  vereditoCanal,
  vereditoComLiberacao,
} from '@/lib/marketplace/caps/suporteCanal';

import { buildProviderMap } from '../push/types';
import { amazonStockProvider } from './providers/amazon';
import { lojaIntegradaStockProvider } from './providers/lojaIntegrada';
import { mercadoLivreStockProvider } from './providers/mercadoLivre';
import { shopeeStockProvider } from './providers/shopee';
import { criarUnsupportedChannelStockProvider } from './providers/unsupportedChannel';
import type { StockPushChannelResult, StockPushInput, StockPushProvider } from './types';

/**
 * The marketplace stock-push registry — the channel-agnostic dispatch that
 * replaces the legacy `switch (integracaoTarget.tipo)` in
 * `.old/lib/produtos/pages/enviarEstoqueDialog.dart:261-336`. Adding a channel
 * is one provider file, one backend route and one `PROVIDERS` row (see
 * `README.md`); the orchestrator, the dialog and the other providers stay
 * untouched.
 *
 * Modelled on `lib/checkout/etiqueta/registry.ts`.
 *
 * ⚠️ The Loja Integrada and Amazon rows are registered AHEAD of their caps
 * flips (master plan step 12 → step 22, the Shopee rows-first precedent):
 * `resolveStockPushProvider` asks the caps first, so a rows-first row is
 * unreachable by itself; both are reachable ahead of their flips through ONE
 * named stock-only release (`ESTOQUE_LIBERADO_ANTES_DO_FLIP`, below).
 * `caps/registriesAlinhadas.test.ts` pins the caps-level middle state of both,
 * one pair per row.
 */
export const PROVIDERS: Readonly<Partial<Record<IntegracaoTipo, StockPushProvider>>> =
  buildProviderMap(
    [
      mercadoLivreStockProvider,
      shopeeStockProvider,
      lojaIntegradaStockProvider,
      amazonStockProvider,
    ],
    'Stock push',
  );

/**
 * ⚠️ THE STOCK-ONLY RELEASES AHEAD OF A CAPS FLIP — the channels whose manual
 * stock push opens while their caps row still says `implementado: false`. The
 * twin of `PRECO_LIBERADO_ANTES_DO_FLIP` (`../preco/registry.ts`).
 *
 * Loja Integrada, the owner's decision (2026-12-23): its automatic stock sync has
 * been live since 2026-12-16, and a manual push only queues the same send run,
 * which reads the ERP and the store again and writes only a difference. So the
 * Loja Integrada rows of `/produtos` "Enviar estoque" open now, while the
 * channel's step 22, gated on publish and pause being built, still keeps
 * `implementado` false.
 *
 * Amazon, the owner's decision (2026-12-23): the same shape. Its automatic stock
 * sync is live, and a manual push only queues the same patch task, which reads
 * Amazon's live quantity and writes only a difference, under its own valve and
 * canary list. A family with more than 30 SKUs is refused whole, by design.
 *
 * Nothing else of either channel opens HERE: the pause, the `/canais` badge and
 * the caps panel never read this set.
 *
 * Delete a channel's entry with its step-22 flip (the release is then a no-op
 * for it, and `registry.test.ts` goes red to say so).
 */
export const ESTOQUE_LIBERADO_ANTES_DO_FLIP: ReadonlySet<IntegracaoTipo> = new Set<IntegracaoTipo>([
  INTEGRACAO_TIPO.lojaIntegrada,
  INTEGRACAO_TIPO.amazon,
]);

/**
 * What `MARKETPLACE_TIPO_CAPS` says about sending stock to this channel, and --
 * when it says no — which reason applies, after the stock-only releases above.
 * The run and the pre-run warning both read this, so they cannot disagree with
 * the row the operator ends up seeing.
 */
export function suporteEstoqueDoCanal(tipo: IntegracaoTipo): VereditoCanal {
  return vereditoComLiberacao(
    vereditoCanal('estoque', tipo, PROVIDERS),
    tipo,
    ESTOQUE_LIBERADO_ANTES_DO_FLIP,
    PROVIDERS,
  );
}

/**
 * The caps row decides; an exact tipo match then serves it. Anything else falls
 * back to the placeholder CARRYING the reason (#1430).
 *
 * ⚠️ this used to be `PROVIDERS[tipo] ?? unsupported…` — "a provider
 * file exists" standing in for "the channel supports it", which is the same
 * substitution the `/canais` badge already removed (#815, ADR 0015). It also
 * gave four different situations one sentence.
 */
export function resolveStockPushProvider(tipo: IntegracaoTipo): StockPushProvider {
  const veredito = suporteEstoqueDoCanal(tipo);
  if (!veredito.suportado) return criarUnsupportedChannelStockProvider(veredito.motivo);
  // `vereditoCanal` answers `canal-sem-provider` when the map has no row, so a
  // supported verdict guarantees one. The fallback keeps the type honest.
  return PROVIDERS[tipo] ?? criarUnsupportedChannelStockProvider('canal-sem-provider');
}

/**
 * The shared entry point: run the channel-agnostic gates, then dispatch.
 *
 * The only gate is the legacy `ativo == false` arm
 * (`enviarEstoqueDialog.dart:249-259`). "Produto não encontrado" and "Integração
 * não encontrada" belong to the orchestrator, which holds the documents —
 * exactly as the etiqueta registry resolves `intFrete` before its gates.
 */
export function enviarEstoqueParaIntegracao(
  input: StockPushInput,
): Promise<StockPushChannelResult> {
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
        quantidade: null,
      })),
    });
  }
  return resolveStockPushProvider(integracao.tipo).enviarEstoque(input);
}
