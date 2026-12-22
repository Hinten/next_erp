/**
 * The runtime deps of the devolução audit, built in ONE place for the route and
 * the sweep: the `FieldValue.increment` sentinel the shared aviso writer needs
 * (`packages/data/src/admin/**` may only `import type` from firebase-admin) and
 * "now" in µs through the app's single ms → µs seam (`core/avisoDeps.ts`).
 *
 * ⚠️ `agoraUs` is ALSO the audit's watermark: `conferirAuditoriaDevolucao`
 * captures it before any provider read starts. So build these deps per check,
 * immediately before calling the core — never once per sweep run, or every item
 * of a run would carry the run's start as its clock.
 */
import { FieldValue } from 'firebase-admin/firestore';
import type { EscreverAvisoDeps } from '@delfrance/data/admin/avisos';

import { depsDeEscrita } from '../core/avisoDeps';

export function depsAuditoriaDevolucao(
  nowMs: number = Date.now(),
  logger?: EscreverAvisoDeps['logger'],
): EscreverAvisoDeps {
  return depsDeEscrita({ increment: (by) => FieldValue.increment(by), nowMs, logger });
}
