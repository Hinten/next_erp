import {
  CODIGO_ERRO_ESTOQUE_AMAZON,
  INTEGRACAO_TIPO,
  type CodigoErroEstoqueAmazon,
} from '@delfrance/schemas';
import {
  type DesfechoContaAmazon,
  MENSAGEM_SEM_CLIENTE_AMAZON,
  MOTIVO_SEM_CLIENTE_AMAZON,
  classificarFalhaDoEnvioManualAmazon,
  linhasDoEnvioManualAmazon,
} from '@/lib/amazon/envioManual';

import { makeRowKeyer } from '../../push/types';
import type {
  StockPushChannelResult,
  StockPushInput,
  StockPushOutcome,
  StockPushProvider,
  StockPushRow,
} from '../types';

/**
 * Amazon stock push — `POST /api/marketplace/amazon/enviar-estoque` on the
 * apps/amazon backend (master plan step 12).
 *
 * ⚠️ UNREACHABLE until the step-22 caps flip: the caps row still says
 * `implementado: false`, and `resolveStockPushProvider` asks the caps BEFORE the
 * provider map, so every Amazon conta gets the placeholder's
 * `canal-nao-implementado` row today (`caps/registriesAlinhadas.test.ts` pins
 * that middle state, the rows-first precedent).
 *
 * ⚠️ The backend QUEUES, it does not send: one task per SKU of the conta, and
 * the task reads Amazon's live quantity first and writes only a difference. So
 * its `enviado` row becomes `enfileirado` here, never `enviado`
 * (`OUTCOME_DO_RESULTADO_AMAZON`). Rows name the family ANCHOR, one per SKU.
 *
 * A thin adapter otherwise: the backend owns every row's pt-BR `mensagem`, and
 * the ladder and the row mapping live in `lib/amazon/envioManual.ts`, shared
 * with the price push.
 *
 * - **ONE request with the whole selection**, never sliced: the `/produtos`
 *   selection cap equals the route's body cap (50 produtos), and the route's
 *   other bound — more than 100 distinct SKUs — refuses the request WHOLE,
 *   queuing nothing, by design (above it the stock belongs to the automatic
 *   sync, never to a pile of per-SKU patches). Slicing here would send those
 *   patches anyway, so the refusal becomes `nao-tentado` rows carrying the
 *   backend's own sentence, which names the counts and points to the
 *   automatic sync.
 * - **No retry, ever**: the route names its tasks after the REQUEST's own
 *   reference, so a second request queues every SKU again. An outcome nobody
 *   can confirm (a 2xx this build cannot read, a codeless 5xx, the deadline,
 *   the network) is `falha` with {@link SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON},
 *   which says so and never calls a re-send safe; nothing else in the row
 *   invites one (a codeless 5xx drops the conta panel's "tente novamente").
 * - **`reenviarComErro` is not forwarded**: the route's body is strict and has
 *   no such key (the client builds the body field by field anyway).
 * - **A conta-level answer is one row per requested produto**; a cancel is no
 *   rows; anything the ladder does not recognise is rethrown (root `CLAUDE.md`
 *   rule 6).
 * - `pausadoAte` is always `null`: this channel has no daily-quota pause.
 */

/**
 * The outcome of each of the route's OWN codes. TOTAL by typecheck over
 * {@link CodigoErroEstoqueAmazon}: a code the contract gains does not compile
 * here until it has one.
 *
 * Only the limit is `nao-tentado` (nothing was queued, and a smaller selection
 * is the fix); the read switch's reused code is `nao-tentado` too, in the
 * shared ladder. Every other refusal is a `falha` that needs someone to act.
 */
export const DESFECHO_DO_CODIGO_ESTOQUE_AMAZON: Readonly<
  Record<CodigoErroEstoqueAmazon, DesfechoContaAmazon>
> = {
  [CODIGO_ERRO_ESTOQUE_AMAZON.CORPO_INVALIDO]: 'falha',
  [CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE]: 'nao-tentado',
  [CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_NAO_ENCONTRADA]: 'falha',
  [CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_SEM_DEPOSITO]: 'falha',
};

/**
 * Appended when the outcome is UNKNOWN — the route may have queued part or all
 * of the batch before the answer was lost or unreadable.
 *
 * ⚠️ It never says a re-send is safe: the tasks are named per request, so one
 * more click queues every SKU again. The stock is corrected anyway by the
 * automatic sync and the daily reconcile (the route's own wording).
 */
export const SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON =
  ' Não foi possível confirmar se o estoque foi enfileirado. A sincronização automática e a ' +
  'reconciliação diária corrigem o estoque na Amazon; um novo envio enfileira de novo todos os ' +
  'anúncios da seleção.';

export const amazonStockProvider: StockPushProvider = {
  tipos: [INTEGRACAO_TIPO.amazon],

  async enviarEstoque(input: StockPushInput): Promise<StockPushChannelResult> {
    const { integracao, deps } = input;
    const client = deps.amazon;
    // Distinct, in selection order: the route counts distinct ids the same way.
    const ids = [...new Set(input.produtoIds)];

    const chave = makeRowKeyer();
    const linha = (
      over: Partial<StockPushRow> & Pick<StockPushRow, 'produtoId'>,
    ): StockPushRow => ({
      key: chave(over.produtoId, integracao.id, over.anuncioId ?? null),
      produtoNome: input.nomePorProdutoId.get(over.produtoId) ?? null,
      integracaoId: integracao.id,
      integracaoNome: integracao.nome,
      anuncioId: null,
      linkDocId: null,
      outcome: 'falha',
      motivo: null,
      mensagem: '',
      quantidade: null,
      ...over,
    });

    /** A conta-level verdict, as one row per requested produto. */
    const contaInteira = (
      outcome: StockPushOutcome,
      motivo: string,
      mensagem: string,
    ): StockPushChannelResult => ({
      pausadoAte: null,
      rows: ids.map((produtoId) => linha({ produtoId, outcome, motivo, mensagem })),
    });

    if (!client) {
      return contaInteira('falha', MOTIVO_SEM_CLIENTE_AMAZON, MENSAGEM_SEM_CLIENTE_AMAZON);
    }

    try {
      const res = await client.enviarEstoque({
        integracaoId: integracao.id,
        produtoIds: ids,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      return {
        rows: linhasDoEnvioManualAmazon(res, input.nomePorProdutoId, linha),
        pausadoAte: null,
      };
    } catch (err) {
      const falha = classificarFalhaDoEnvioManualAmazon(err, input.signal, {
        desfechoDoCodigo: DESFECHO_DO_CODIGO_ESTOQUE_AMAZON,
        sufixoIncerto: SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON,
      });
      if (falha === null) throw err; // never a generic catch (repo rule 6)
      // No rows on a cancel: the run reports the cancellation itself.
      if (falha.tipo === 'cancelado') return { rows: [], pausadoAte: null };
      return contaInteira(falha.outcome, falha.motivo, falha.mensagem);
    }
  },
};
