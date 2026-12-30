import {
  CODIGO_ERRO_LI,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
} from '@delfrance/schemas';
import { type FluxoEnvioManualLi, enviarEmFatiasLi } from '@/lib/loja-integrada/envioManual';

import { makeRowKeyer } from '../../push/types';
import type {
  AnuncioStatusChannelResult,
  AnuncioStatusInput,
  AnuncioStatusProvider,
} from '../types';

/**
 * Loja Integrada pause/reactivate — `POST /api/marketplace/loja-integrada/anuncio-status`
 * on the apps/loja-integrada backend (master plan step 11).
 *
 * ⚠️ Registered AHEAD of the step-22 caps flip, so nothing reaches it yet: the
 * caps row still says `implementado: false`, and `resolveAnuncioStatusProvider`
 * asks the caps first. `caps/registriesAlinhadas.test.ts` pins that state.
 *
 * ⚠️ The backend QUEUES one job per product: a row is `enfileirado`, never
 * `enviado`, and `statusFinal` is always `null`, because the answer comes before
 * the job runs. The row is the MAIN product's, whichever of its variations were
 * selected, and `membros` is `null`: a pause hides the main product alone.
 *
 * The failure ladder and the row mapping are the two pushes' own
 * (`lib/loja-integrada/envioManual.ts`, whose header states each rule).
 */

const FLUXO_ANUNCIO_STATUS_LI: FluxoEnvioManualLi = {
  // The /produtos selection cap is no larger, so a run from there is ONE slice.
  fatia: MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  codigosNaoTentado: new Set<string>([
    CODIGO_ERRO_LI.anuncioDesligado,
    CODIGO_ERRO_LI.chamadasDesligadas,
    CODIGO_ERRO_LI.tarefasDesligadas,
  ]),
  sufixoIncerto: ' Não foi possível confirmar se a pausa foi enfileirada; repetir é seguro.',
  mensagemUmLote: {
    enfileirado: 'Só um lote por vez entra na fila. Espere alguns minutos e pause o restante.',
    incerto: 'O lote anterior não foi confirmado. Espere alguns minutos e pause o restante.',
  },
};

export const lojaIntegradaAnuncioStatusProvider: AnuncioStatusProvider = {
  tipos: [INTEGRACAO_TIPO.lojaIntegrada],

  async definirStatus(input: AnuncioStatusInput): Promise<AnuncioStatusChannelResult> {
    const { integracao, deps, signal, acao } = input;
    const client = deps.lojaIntegrada;
    const chave = makeRowKeyer();
    const rows = await enviarEmFatiasLi({
      produtoIds: input.produtoIds,
      nomePorProdutoId: input.nomePorProdutoId,
      signal,
      fluxo: FLUXO_ANUNCIO_STATUS_LI,
      enviar:
        client === null
          ? null
          : (produtoIds) =>
              client.mudarStatusAnuncio(
                { contaId: integracao.id, acao, produtoIds },
                signal === undefined ? {} : { sinal: signal },
              ),
      linha: (campos) => ({
        key: chave(campos.produtoId, integracao.id, campos.anuncioId),
        integracaoId: integracao.id,
        integracaoNome: integracao.nome,
        linkDocId: null,
        statusFinal: null,
        membros: null,
        ...campos,
      }),
    });
    // This channel's backend never pauses a conta for a quota: it queues.
    return { rows, pausadoAte: null };
  },
};
