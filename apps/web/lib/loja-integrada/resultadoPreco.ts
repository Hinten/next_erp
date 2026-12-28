import { FirebaseError } from 'firebase/app';
import {
  type LinhaResultadoPrecoLi,
  MAX_CHAVES_RESULTADO_PRECO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  type SituacaoResultadoPrecoLi,
  chaveResultadoPrecoLiSchema,
} from '@delfrance/schemas';

import type { PricePushRow } from '@/lib/marketplace/preco/types';
import type { AcompanhamentoDoEnvio } from '@/lib/marketplace/push/acompanhamento';
import type { PushOutcome } from '@/lib/marketplace/push/types';

import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  type LojaIntegradaClient,
} from './client';

/**
 * What became of the price sends a /produtos push queued, for the progress
 * dialog (`lib/marketplace/push/acompanhamento.ts`). The backend's price queue
 * saves each manual send's result under the key its queued row carried
 * (`chaveResultado`), and `POST …/enviar-precos/resultados` answers it.
 *
 * Only a QUEUED row with a key this build knows is followed. Anything else —
 * another channel's row, a skip, a backend older than the key — keeps what the
 * push answered.
 */

/** The queue starts a send about 90 s after the click, then one every few seconds. */
export const AVISO_RESULTADO_PRECO_LI =
  'Aguardando o resultado da Loja Integrada: o primeiro costuma chegar em cerca de 2 minutos.';

/** ⚠️ `tentando` stays queued: the send did not finish, and the queue will run it again. */
const OUTCOME_DA_SITUACAO_LI: Readonly<Record<SituacaoResultadoPrecoLi, PushOutcome>> = {
  [SITUACAO_RESULTADO_PRECO_LI.tentando]: 'enfileirado',
  [SITUACAO_RESULTADO_PRECO_LI.enviado]: 'enviado',
  [SITUACAO_RESULTADO_PRECO_LI.pulado]: 'pulado',
  [SITUACAO_RESULTADO_PRECO_LI.falha]: 'falha',
};

/** The row's key when the results route would take it, else `null`. */
function chaveDaLinha(row: PricePushRow): string | null {
  if (row.outcome !== 'enfileirado') return null;
  const chave = chaveResultadoPrecoLiSchema.safeParse(row.chaveResultado);
  return chave.success ? chave.data : null;
}

/** The row, saying what the send did. */
function comResultado(row: PricePushRow, r: LinhaResultadoPrecoLi): PricePushRow {
  const outcome = OUTCOME_DA_SITUACAO_LI[r.situacao];
  return {
    ...row,
    outcome,
    motivo: outcome === 'enviado' ? null : r.motivo,
    mensagem: r.mensagem,
    preco: r.preco,
    precoAnterior: r.precoAnterior,
  };
}

/** A question the next round may well get answered; anything else is a bug and is rethrown. */
const ehFalhaDaConsulta = (err: unknown): boolean =>
  err instanceof LojaIntegradaClientHttpError ||
  err instanceof LojaIntegradaClientNetworkError ||
  // The session refresh before the request, offline.
  err instanceof FirebaseError;

export function acompanharEnvioPrecoLi(
  client: LojaIntegradaClient | null,
): AcompanhamentoDoEnvio<PricePushRow> {
  return {
    aviso: AVISO_RESULTADO_PRECO_LI,
    pendente: (row) => client !== null && chaveDaLinha(row) !== null,
    async consultar(pendentes, signal) {
      if (client === null) return { linhas: [], falhou: false };
      const porChave = new Map<string, PricePushRow>();
      for (const row of pendentes) {
        const chave = chaveDaLinha(row);
        if (chave !== null) porChave.set(chave, row);
      }
      const chaves = [...porChave.keys()];
      const linhas: PricePushRow[] = [];
      // One conta's push fits one question; a run over several contas may not.
      for (let i = 0; i < chaves.length; i += MAX_CHAVES_RESULTADO_PRECO_LI) {
        try {
          const { resultados } = await client.resultadosPrecos(
            chaves.slice(i, i + MAX_CHAVES_RESULTADO_PRECO_LI),
            { sinal: signal },
          );
          for (const r of resultados) {
            const row = porChave.get(r.chave);
            if (row !== undefined) linhas.push(comResultado(row, r));
          }
        } catch (err) {
          if (signal.aborted || !ehFalhaDaConsulta(err)) throw err;
          return { linhas, falhou: true };
        }
      }
      return { linhas, falhou: false };
    },
  };
}
