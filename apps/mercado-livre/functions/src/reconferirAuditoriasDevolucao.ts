import { logger } from 'firebase-functions';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { TASKS_SCHEDULER_REGION } from './options';
import { depsAuditoriaDevolucao } from '../../lib/marketplace/devolucoes/auditoriaDeps';
import { criarLeitorAuditoriaMl } from '../../lib/marketplace/devolucoes/auditoriaLeitura';
import { reconferirAuditoriasDevolucaoMl } from '../../lib/marketplace/devolucoes/auditoriaSweep';
import { getDb } from './lib/admin';

/** The declared timeout — also what the run's time budget is derived from. */
export const TIMEOUT_RECONFERIR_AUDITORIAS_S = 540;

/**
 * Stop STARTING items two minutes before the platform kills the run: one check is
 * a handful of sequential ML GETs plus two Firestore writes, and an item cut off
 * mid-flight is harmless (its watermark write is atomic) but wasted.
 */
const ORCAMENTO_MS = (TIMEOUT_RECONFERIR_AUDITORIAS_S - 120) * 1000;

/**
 * "Auditar devolução no marketplace" — the DAILY re-check of Mercado Livre audits
 * still `pendente` (claim open, return money retained, billing not posted yet).
 * Each due audit gets one full check through the shared core, exactly as the
 * "Reconferir" route runs it; the core's fold sets the next due time (1 d, 2 d,
 * 4 d, then weekly) and closes the audit as `expirada` after 60 days. The
 * logic is `lib/marketplace/devolucoes/auditoriaSweep.ts`; this is the wrapper.
 *
 * 06:00 America/Sao_Paulo — after every other ML schedule of the night (02:00
 * daily stock, 02:30/03:00 on the 1st, 04:00 Mondays, 05:00 missed feeds), so it
 * never shares the ML rate limit with them.
 *
 * Secrets: both ML app secrets are bound — each check resolves the conta's
 * channel context, which refreshes the token through `mercadoLivreOAuthConfig()`.
 *
 * ⚠️ Needs the collection-group index on `incidentes`
 * (`auditoriaDevolucao.canal`, `.status`, `.proximaConferenciaEm`) READY before
 * the first run — PR 1 declared it; without it the query full-scans every
 * incidente (root `CLAUDE.md` rule 1).
 */
export const reconferirAuditoriasDevolucaoMercadoLivre = onSchedule(
  {
    // Cloud Tasks/Scheduler do not exist in us-east5 — see TASKS_SCHEDULER_REGION.
    region: TASKS_SCHEDULER_REGION,
    schedule: '0 6 * * *',
    timeZone: 'America/Sao_Paulo',
    secrets: ['MERCADO_LIVRE_CLIENT_ID', 'MERCADO_LIVRE_CLIENT_SECRET'],
    // Up to 50 sequential checks of ~5–15 ML GETs each — the gen2 60s default
    // cannot absorb that; 540s matches the other ML-API-bound sweeps.
    timeoutSeconds: TIMEOUT_RECONFERIR_AUDITORIAS_S,
  },
  async () => {
    const db = getDb();
    const resultado = await reconferirAuditoriasDevolucaoMl(db, {
      ler: criarLeitorAuditoriaMl({ db }),
      depsDeItem: () => depsAuditoriaDevolucao(Date.now(), logger),
      agoraMs: () => Date.now(),
      orcamentoMs: ORCAMENTO_MS,
      logger,
    });
    logger.info('[mercado-livre] reconferência de auditorias de devolução', {
      devidas: resultado.devidas,
      processadas: resultado.processadas,
      gravadas: resultado.gravadas,
      falhas: resultado.falhas.length,
      // Left over = not started for lack of time, plus "maybe more" beyond the
      // cap. Both stay due; the next run takes the oldest first.
      restantes: resultado.restantes,
      limiteAtingido: resultado.limiteAtingido,
    });
    if (resultado.falhas.length > 0) {
      logger.warn('[mercado-livre] reconferência de auditorias teve falhas por item', {
        falhas: resultado.falhas.slice(0, 10),
      });
    }
  },
);
