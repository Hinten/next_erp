import { CODIGO_ERRO_LI, INTEGRACAO_TIPO, MAX_PRODUTOS_ENVIO_ESTOQUE_LI } from '@delfrance/schemas';
import {
  type FluxoEnvioManualLi,
  type LoteDaRodadaLi,
  enviarEmFatiasLi,
} from '@/lib/loja-integrada/envioManual';

import { makeRowKeyer } from '../../push/types';
import type { StockPushChannelResult, StockPushInput, StockPushProvider } from '../types';

/**
 * Loja Integrada stock push — `POST /api/marketplace/loja-integrada/enviar-estoque`
 * on the apps/loja-integrada backend (master plan step 12).
 *
 * ⚠️ UNREACHABLE until the step-22 caps flip: the caps row still says
 * `implementado: false`, and `resolveStockPushProvider` asks the caps BEFORE the
 * provider map, so every Loja Integrada conta gets the placeholder's
 * `canal-nao-implementado` row today (`caps/registriesAlinhadas.test.ts` pins
 * that middle state, the Shopee rows-first precedent).
 *
 * ⚠️ The backend QUEUES, it does not send. Each row it answers is one CHILD
 * (every Loja Integrada child is its own listing): `enfileirado` means its send
 * task is on the channel's stock queue, and the send run decides minutes later,
 * from fresh reads, whether anything is written. So this provider never says
 * `enviado` — the shared dialog renders `enfileirado` with its own label.
 *
 * A thin adapter otherwise, like the other providers: the backend owns every
 * row's pt-BR `mensagem` and its skip vocabulary; the answer is READ against the
 * shared contract (`respostaEnvioEstoqueLiSchema` in `@delfrance/schemas`), so a
 * malformed or older backend's answer is a failure row, never a cast.
 *
 * - **`reenviarComErro` is not forwarded**: this channel keeps no refusal latch
 *   for a manual push to bypass, and the route's strict body has no such key.
 * - **The slices, the one slice per run that may queue, the failure ladder and
 *   the row mapping** are the price push's too: `lib/loja-integrada/envioManual.ts`,
 *   whose header states each rule. This flow's own part is below: the body cap,
 *   the codes that mean nothing was attempted, and its sentences.
 */

/** The selected produto ids one request carries at most (the route's body cap). */
export const FATIA_ENVIO_ESTOQUE_LI = MAX_PRODUTOS_ENVIO_ESTOQUE_LI;

/** The copy of an id left out because an earlier slice of this run queued, or may have. */
export const MENSAGEM_UM_LOTE_POR_ENVIO_LI: Readonly<Record<LoteDaRodadaLi, string>> = {
  enfileirado:
    'Não tentado: cada envio enfileira no máximo um lote por conta da Loja Integrada, para não ' +
    'atrasar as outras atualizações de estoque da loja, e este envio já enfileirou o seu. ' +
    'Selecione estes produtos e envie de novo.',
  incerto:
    'Não tentado: cada envio enfileira no máximo um lote por conta da Loja Integrada, para não ' +
    'atrasar as outras atualizações de estoque da loja, e não foi possível confirmar se o lote ' +
    'anterior deste envio foi enfileirado. Selecione estes produtos e envie de novo.',
};

/**
 * Appended when the outcome is UNKNOWN — the route may have queued some children
 * before the answer was lost or unreadable. Repeating is safe: inside the same
 * minute the task names collide, after it each child gets one more send run,
 * which re-reads everything before writing anything.
 */
export const SUFIXO_RESULTADO_INCERTO_LI =
  ' Não foi possível confirmar se o estoque foi enfileirado; repetir o envio é seguro.';

export {
  MENSAGEM_REDE_LI,
  MENSAGEM_SELECAO_INVALIDA_LI,
  MENSAGEM_SEM_CLIENTE_LI,
  MOTIVO_UM_LOTE_POR_ENVIO_LI,
} from '@/lib/loja-integrada/envioManual';

const FLUXO_ESTOQUE_LI: FluxoEnvioManualLi = {
  fatia: FATIA_ENVIO_ESTOQUE_LI,
  codigosNaoTentado: new Set<string>([
    CODIGO_ERRO_LI.chamadasDesligadas,
    CODIGO_ERRO_LI.estoqueDesligado,
    CODIGO_ERRO_LI.tarefasDesligadas,
    CODIGO_ERRO_LI.selecaoExcedeLimite,
  ]),
  sufixoIncerto: SUFIXO_RESULTADO_INCERTO_LI,
  mensagemUmLote: MENSAGEM_UM_LOTE_POR_ENVIO_LI,
};

export const lojaIntegradaStockProvider: StockPushProvider = {
  tipos: [INTEGRACAO_TIPO.lojaIntegrada],

  async enviarEstoque(input: StockPushInput): Promise<StockPushChannelResult> {
    const { integracao, deps, signal } = input;
    const client = deps.lojaIntegrada;
    const chave = makeRowKeyer();
    const rows = await enviarEmFatiasLi({
      produtoIds: input.produtoIds,
      nomePorProdutoId: input.nomePorProdutoId,
      signal,
      fluxo: FLUXO_ESTOQUE_LI,
      enviar:
        client === null
          ? null
          : (produtoIds) =>
              client.enviarEstoque(
                { contaId: integracao.id, produtoIds },
                signal === undefined ? {} : { sinal: signal },
              ),
      linha: (campos) => ({
        key: chave(campos.produtoId, integracao.id, campos.anuncioId),
        integracaoId: integracao.id,
        integracaoNome: integracao.nome,
        linkDocId: null,
        // The route answers no quantity: each send run computes its own.
        quantidade: null,
        ...campos,
      }),
    });
    // This channel's backend never pauses a conta for a quota: it queues.
    return { rows, pausadoAte: null };
  },
};
