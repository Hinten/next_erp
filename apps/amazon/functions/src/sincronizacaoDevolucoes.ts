import { FieldValue } from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { LOGGER_STDOUT_AMAZON } from '../../lib/amazon/core/log';
import {
  type DepsDevolucoesAmazon,
  TEMPO_LIMITE_DEVOLUCOES_S,
  sincronizarDevolucoesAmazon,
} from '../../lib/amazon/devolucoes/sincronizarDevolucoes';
import { sanitizarFalhaDaTarefaAmazon } from '../../lib/amazon/notificacoes/notificacao';
import { SEGREDOS_DE_LEITURA_AMAZON } from './depsLeitura';
import { getDb } from './lib/admin';

/** The run's dependencies, bound to the runtime once per run. */
export function depsDasDevolucoesAmazon(): DepsDevolucoesAmazon {
  return {
    ambiente: process.env,
    agora: () => Date.now(),
    logger: LOGGER_STDOUT_AMAZON,
    uniao: (...codigos: string[]) => FieldValue.arrayUnion(...codigos),
    esperar: (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }),
  };
}

/**
 * The daily RETURN CODES run (`lib/amazon/devolucoes/sincronizarDevolucoes.ts`): the
 * tracking code and RMA of every return of the last 59 days, saved on its pedido so the
 * Pedidos search finds the sale by the return label. Inert while the read switch is off.
 *
 * - `19 5 * * *`: 05:19 in São Paulo, before the working day, on a minute no other
 *   schedule of this codebase uses;
 * - `retryCount: 0`: tomorrow's run covers the same window.
 *
 * To run it at once, force its Cloud Scheduler job.
 *
 * ⚠️ The scheduler wrapper logs an escaping error's message, so a throw leaves through
 * `sanitizarFalhaDaTarefaAmazon` first.
 */
export const syncAmazonReturnCodes = onSchedule(
  {
    schedule: '19 5 * * *',
    timeZone: 'America/Sao_Paulo',
    timeoutSeconds: TEMPO_LIMITE_DEVOLUCOES_S,
    retryCount: 0,
    secrets: [...SEGREDOS_DE_LEITURA_AMAZON],
  },
  async () => {
    try {
      await sincronizarDevolucoesAmazon(getDb(), depsDasDevolucoesAmazon());
    } catch (err) {
      throw sanitizarFalhaDaTarefaAmazon(err);
    }
  },
);
