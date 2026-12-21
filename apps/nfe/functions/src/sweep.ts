import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { runProcessarPendentes } from '../../lib/nfe/handlers/runProcessarPendentes';
import { getNFeRuntime } from '../../lib/nfe/runtime';
import { safeErrorShape } from '../../lib/nfe/log';
import { comPrazoSefazDaRequisicao } from '../../lib/nfe/prazo-sefaz';
import { getDb } from './lib/admin';
import { SEFAZ_FUNCTION_TIMEOUT_SECONDS } from './timeoutSefaz';

/**
 * Backstop sweep for the async NF-e reconciler (#77) — runs the
 * `processar-pendentes` core **in-process** every 30 min (08:00–19:00 Mon–Fri,
 * America/São_Paulo). Catches lost reconcile tasks, pre-existing stuck docs, and
 * transmits approved EPECs once the filial leaves contingency (`transmitirPosEpec`
 * — which signs + emits, so this function needs `NFE_CERT_ENC_KEY` and, in prod,
 * `NFE_ALLOW_PRODUCAO`). It covers BOTH the `nfev4` lotes and the `cartacorrecao`
 * (CC-e `aguardandoVinculo`) records (#241) — the `scanned/recovered/stillPending`
 * counters below are the combined tally of both. Gated per-doc by
 * `proximaConsultaEm`, so it never consults ahead of a task's schedule. Per-doc
 * failures of a known class are reported, not thrown; an unknown class (a bug)
 * is rethrown by the core (rule 6, #1654), so this run fails loudly and the
 * next tick retries.
 *
 * Every SEFAZ call of one run shares ONE deadline from its entry, as in the
 * `processar-pendentes` route (`comPrazoSefazDaRequisicao`), inside the
 * function's `SEFAZ_FUNCTION_TIMEOUT_SECONDS`: once it is spent, the docs left
 * are refused before anything is sent (an `NFeTransportError`, reported per doc
 * like any other) and wait for the next tick.
 */
export const handleReconcileSweep = comPrazoSefazDaRequisicao(async (): Promise<void> => {
  const fs = getDb();
  let baseRt;
  try {
    baseRt = getNFeRuntime();
  } catch (e) {
    logger.error('nfeReconcileSweep: runtime not ready', safeErrorShape(e));
    throw e; // surface the misconfig; the next tick retries
  }

  const result = await runProcessarPendentes({ fs, baseRt, params: {} });
  logger.info(
    `nfeReconcileSweep scanned=${result.scanned} recovered=${result.recovered} ` +
      `stillPending=${result.stillPending} errors=${result.errors.length}`,
  );
  if (result.errors.length > 0) {
    // Per-doc failures of a known class (already isolated) — log a redacted
    // summary for ops.
    logger.warn(
      'nfeReconcileSweep per-doc errors',
      result.errors.map((e) => ({ chave: e.chave, error: e.error })),
    );
  }
});

export const nfeReconcileSweep = onSchedule(
  {
    schedule: '0,30 8-19 * * 1-5',
    timeZone: 'America/Sao_Paulo',
    // Not gen2's 60 s default: one SEFAZ call may take 240 s (./timeoutSefaz).
    timeoutSeconds: SEFAZ_FUNCTION_TIMEOUT_SECONDS,
  },
  () => handleReconcileSweep(),
);
