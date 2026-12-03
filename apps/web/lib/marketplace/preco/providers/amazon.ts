import {
  CODIGO_ERRO_PRECO_AMAZON,
  INTEGRACAO_TIPO,
  type CodigoErroPrecoAmazon,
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
  PricePushChannelResult,
  PricePushInput,
  PricePushOutcome,
  PricePushProvider,
  PricePushRow,
} from '../types';

/**
 * Amazon price push — `POST /api/marketplace/amazon/enviar-precos` on the
 * apps/amazon backend (master plan step 13).
 *
 * ⚠️ UNREACHABLE until the step-22 caps flip: the caps row still says
 * `implementado: false`, and `resolvePricePushProvider` asks the caps BEFORE the
 * provider map, so every Amazon conta gets the placeholder's
 * `canal-nao-implementado` row today (`caps/registriesAlinhadas.test.ts` pins
 * that middle state, the rows-first precedent).
 *
 * ⚠️ The backend QUEUES, it does not send: one price task per SKU of the conta,
 * and the task computes the price when it RUNS, reads Amazon's live offer first
 * and patches only a difference. So its `enviado` row becomes `enfileirado` here,
 * never `enviado`, and `preco` / `precoAnterior` are ALWAYS `null`: the route
 * answers no price (any number here would be a guess). Rows name the family
 * ANCHOR, one per SKU.
 *
 * The stock push's twin: the route answers the stock push's very envelope, so
 * the ladder and the row mapping are the ones in `lib/amazon/envioManual.ts`,
 * parameterised by this flow's code table and its own "outcome unknown"
 * sentence.
 *
 * - **ONE request with the whole selection**, never sliced: the `/produtos`
 *   selection cap stays at or below the route's body cap (50 produtos,
 *   `limitesSelecaoAmazon.test.ts`), and the route's other bound — more than 30
 *   distinct sendable SKUs — refuses the request WHOLE, queuing nothing, by
 *   design (above it the prices belong to the conta's own run, which sends only
 *   what differs). Slicing here would send those per-SKU tasks anyway, so the
 *   refusal becomes `nao-tentado` rows carrying the backend's own sentence.
 * - **`baixarPreco` is the dialog's**, forwarded as it is and always sent
 *   (`true` or `false`). **`incluirNaoPublicados` is IGNORED**: the route's body
 *   is strict and has no such key, and the client builds the body field by
 *   field anyway (the Shopee precedent).
 * - **No retry, ever**: the route names its tasks after the REQUEST's own
 *   reference, so a second request queues every SKU again. An outcome nobody
 *   can confirm (a 2xx this build cannot read, a codeless 5xx, the deadline,
 *   the network) is `falha` with {@link SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON},
 *   which says so and never calls a re-send safe.
 * - **A conta-level answer is one row per requested produto**; a cancel is no
 *   rows; anything the ladder does not recognise is rethrown (root `CLAUDE.md`
 *   rule 6).
 * - `pausadoAte` is always `null`: this channel has no daily-quota pause.
 */

/**
 * The outcome of each of the price routes' OWN codes. TOTAL by typecheck over
 * {@link CodigoErroPrecoAmazon}: a code the contract gains does not compile
 * here until it has one.
 *
 * Only the limit is `nao-tentado` (nothing was queued, and a smaller selection,
 * or the conta's own run, is the fix); the read switch's reused code is
 * `nao-tentado` too, in the shared ladder. Every other refusal of THIS route is
 * a `falha` that needs someone to act.
 *
 * The last three codes belong to the conta's price RUN (its start, status and
 * cancel), and the manual push never answers them. Should one ever arrive
 * here (a backend this build does not match), it is `falha` with the backend's
 * own sentence, never `nao-tentado`: a code this route was not built to answer
 * proves nothing about what was queued.
 */
export const DESFECHO_DO_CODIGO_PRECO_AMAZON: Readonly<
  Record<CodigoErroPrecoAmazon, DesfechoContaAmazon>
> = {
  [CODIGO_ERRO_PRECO_AMAZON.CORPO_INVALIDO]: 'falha',
  [CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE]: 'nao-tentado',
  [CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA]: 'falha',
  // The conta names no normal tabela: every task would refuse every SKU, so
  // someone must configure the conta first.
  [CODIGO_ERRO_PRECO_AMAZON.CONTA_SEM_TABELA_NORMAL]: 'falha',
  // Run-only (see above).
  [CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO]: 'falha',
  [CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA]: 'falha',
  [CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU]: 'falha',
};

/**
 * Appended when the outcome is UNKNOWN — the route may have queued part or all
 * of the batch before the answer was lost or unreadable.
 *
 * ⚠️ It never says a re-send is safe, and never invites one: the tasks are
 * named per request, so one more click queues every SKU again. Unlike stock,
 * nothing corrects a price on its own (there is no automatic price sync); the
 * full correction is the conta's own price update, which sends only what
 * differs.
 */
export const SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON =
  ' Não foi possível confirmar se os preços foram enfileirados. Um novo envio enfileira de novo ' +
  'todos os anúncios da seleção; para corrigir os preços de toda a conta, use "Atualizar preços" ' +
  'na página da conta da Amazon, em Canais.';

export const amazonPriceProvider: PricePushProvider = {
  tipos: [INTEGRACAO_TIPO.amazon],

  async enviarPreco(input: PricePushInput): Promise<PricePushChannelResult> {
    const { integracao, deps } = input;
    const client = deps.amazon;
    // Distinct, in selection order: the route counts distinct ids the same way.
    const ids = [...new Set(input.produtoIds)];

    const chave = makeRowKeyer();
    const linha = (
      over: Partial<PricePushRow> & Pick<PricePushRow, 'produtoId'>,
    ): PricePushRow => ({
      key: chave(over.produtoId, integracao.id, over.anuncioId ?? null),
      produtoNome: input.nomePorProdutoId.get(over.produtoId) ?? null,
      integracaoId: integracao.id,
      integracaoNome: integracao.nome,
      anuncioId: null,
      linkDocId: null,
      outcome: 'falha',
      motivo: null,
      mensagem: '',
      ...over,
      // LAST, so nothing can set them: the route answers no price.
      preco: null,
      precoAnterior: null,
    });

    /** A conta-level verdict, as one row per requested produto. */
    const contaInteira = (
      outcome: PricePushOutcome,
      motivo: string,
      mensagem: string,
    ): PricePushChannelResult => ({
      pausadoAte: null,
      rows: ids.map((produtoId) => linha({ produtoId, outcome, motivo, mensagem })),
    });

    if (!client) {
      return contaInteira('falha', MOTIVO_SEM_CLIENTE_AMAZON, MENSAGEM_SEM_CLIENTE_AMAZON);
    }

    try {
      const res = await client.enviarPrecos({
        integracaoId: integracao.id,
        produtoIds: ids,
        baixarPreco: input.baixarPreco,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      return {
        rows: linhasDoEnvioManualAmazon(res, input.nomePorProdutoId, linha),
        pausadoAte: null,
      };
    } catch (err) {
      const falha = classificarFalhaDoEnvioManualAmazon(err, input.signal, {
        desfechoDoCodigo: DESFECHO_DO_CODIGO_PRECO_AMAZON,
        sufixoIncerto: SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON,
      });
      if (falha === null) throw err; // never a generic catch (repo rule 6)
      // No rows on a cancel: the run reports the cancellation itself.
      if (falha.tipo === 'cancelado') return { rows: [], pausadoAte: null };
      return contaInteira(falha.outcome, falha.motivo, falha.mensagem);
    }
  },
};
