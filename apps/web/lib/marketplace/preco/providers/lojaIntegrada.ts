import { CODIGO_ERRO_LI, INTEGRACAO_TIPO, MAX_PRODUTOS_ENVIO_PRECO_LI } from '@delfrance/schemas';
import {
  type FluxoEnvioManualLi,
  type LoteDaRodadaLi,
  enviarEmFatiasLi,
} from '@/lib/loja-integrada/envioManual';

import { makeRowKeyer } from '../../push/types';
import type { PricePushChannelResult, PricePushInput, PricePushProvider } from '../types';

/**
 * Loja Integrada price push — `POST /api/marketplace/loja-integrada/enviar-precos`
 * on the apps/loja-integrada backend (master plan step 13, PR 13-g).
 *
 * ⚠️ Reachable AHEAD of the step-22 caps flip: the caps row still says
 * `implementado: false`, but `resolvePricePushProvider` asks the registry's
 * verdict, and `PRECO_LIBERADO_ANTES_DO_FLIP` (`../registry.ts`, the owner's
 * decision of 2026-12-21) opens it for Loja Integrada alone. The caps-level
 * middle state stays pinned in `caps/registriesAlinhadas.test.ts`. The
 * backend's own valve is the real switch: the route refuses when its price is
 * off, and the functions' `dry-run` writes nothing.
 *
 * ⚠️ The backend QUEUES, it does not send. Each row is one CHILD (every Loja
 * Integrada child is its own listing), `enfileirado` and never `enviado`: its
 * price send run derives the price when it RUNS, compares it with the store's
 * and writes only a difference. So `preco` / `precoAnterior` are `null` here:
 * the route answers no price, and any number would be a guess. The queued row
 * carries `chaveResultado`, and the dialog asks later what its send did
 * (`lib/loja-integrada/resultadoPreco.ts`).
 *
 * The stock push's twin: the slices, the one slice per run that may queue, the
 * failure ladder and the row mapping are in `lib/loja-integrada/envioManual.ts`,
 * whose header states each rule. From /produtos a run is always ONE slice (its
 * selection cap is far below the body cap).
 *
 * - **A selected child is its own target**: unlike the other channels' price
 *   pushes there is no hop to its parent, and its siblings are not touched. A
 *   selected parent is expanded to its children by the route.
 * - **`baixarPreco` is the dialog's**, forwarded as it is and always sent (`true`
 *   or `false`).
 * - **`incluirNaoPublicados` is IGNORED**: the route's strict body has no such
 *   key, and the send run does not look at the ERP's `publicado` flag.
 */

/** The selected produto ids one request carries at most (the route's body cap). */
export const FATIA_ENVIO_PRECO_LI = MAX_PRODUTOS_ENVIO_PRECO_LI;

/** The copy of an id left out because an earlier slice of this run queued, or may have. */
export const MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI: Readonly<Record<LoteDaRodadaLi, string>> = {
  enfileirado:
    'Não tentado: cada envio enfileira no máximo um lote por conta da Loja Integrada, para não ' +
    'atrasar os outros envios de preço da loja, e este envio já enfileirou o seu. Selecione ' +
    'estes produtos e envie de novo.',
  incerto:
    'Não tentado: cada envio enfileira no máximo um lote por conta da Loja Integrada, para não ' +
    'atrasar os outros envios de preço da loja, e não foi possível confirmar se o lote anterior ' +
    'deste envio foi enfileirado. Selecione estes produtos e envie de novo.',
};

/**
 * Appended when the outcome is UNKNOWN — the route may have queued some children
 * before the answer was lost or unreadable. Repeating the same push is safe, for
 * the stock push's reason: the task names collide inside the minute, and a later
 * send run re-reads the ERP and the store before writing anything.
 */
export const SUFIXO_RESULTADO_INCERTO_PRECO_LI =
  ' Não foi possível confirmar se o preço foi enfileirado; repetir o envio é seguro.';

const FLUXO_PRECO_LI: FluxoEnvioManualLi = {
  fatia: FATIA_ENVIO_PRECO_LI,
  codigosNaoTentado: new Set<string>([
    CODIGO_ERRO_LI.chamadasDesligadas,
    CODIGO_ERRO_LI.precoDesligado,
    CODIGO_ERRO_LI.tarefasDesligadas,
    CODIGO_ERRO_LI.selecaoExcedeLimite,
  ]),
  sufixoIncerto: SUFIXO_RESULTADO_INCERTO_PRECO_LI,
  mensagemUmLote: MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI,
};

export const lojaIntegradaPriceProvider: PricePushProvider = {
  tipos: [INTEGRACAO_TIPO.lojaIntegrada],

  async enviarPreco(input: PricePushInput): Promise<PricePushChannelResult> {
    const { integracao, deps, signal, baixarPreco } = input;
    const client = deps.lojaIntegrada;
    const chave = makeRowKeyer();
    // Queued child → where its send's result will be. Collected beside the shared
    // slices, whose rows (the stock push's too) know nothing of it.
    const chavesResultado = new Map<string, string>();
    const rows = await enviarEmFatiasLi({
      produtoIds: input.produtoIds,
      nomePorProdutoId: input.nomePorProdutoId,
      signal,
      fluxo: FLUXO_PRECO_LI,
      enviar:
        client === null
          ? null
          : async (produtoIds) => {
              const res = await client.enviarPrecos(
                { contaId: integracao.id, produtoIds, baixarPreco },
                signal === undefined ? {} : { sinal: signal },
              );
              for (const l of res.listings) {
                if (l.chaveResultado !== null) chavesResultado.set(l.produtoId, l.chaveResultado);
              }
              return res;
            },
      linha: (campos) => {
        const chaveResultado =
          campos.outcome === 'enfileirado' ? chavesResultado.get(campos.produtoId) : undefined;
        return {
          key: chave(campos.produtoId, integracao.id, campos.anuncioId),
          integracaoId: integracao.id,
          integracaoNome: integracao.nome,
          linkDocId: null,
          // The route answers no price: each send run derives its own.
          preco: null,
          precoAnterior: null,
          ...campos,
          ...(chaveResultado === undefined ? {} : { chaveResultado }),
        };
      },
    });
    // This channel's backend never pauses a conta for a quota: it queues.
    return { rows, pausadoAte: null };
  },
};
