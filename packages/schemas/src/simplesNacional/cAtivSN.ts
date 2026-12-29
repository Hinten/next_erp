import { z } from 'zod';

/**
 * `det/prod/cAtivSN` (I17d) — the Simples Nacional activity code of an NF-e
 * item, NT 2026.005 v1.01 §3. Sent by a Simples emitente (CRT 1 or 2) on EVERY
 * item, and by nobody else.
 *
 * All five wire values are here because the field accepts them; which ones this
 * ERP can also calculate the IBS/CBS for is `ibsCbsNaNota.ts`'s decision.
 */
export const cAtivSNSchema = z.enum(['01', '02', '03', '04', '90']);
export type CAtivSN = z.infer<typeof cAtivSNSchema>;

/** Named members of {@link cAtivSNSchema}. */
export const C_ATIV_SN = {
  mercadoriaAnexoI: '01',
  demaisBensSemIcmsAnexoI: '02',
  industrializacaoZfmAnexoII: '03',
  demaisBensZfmSemIcmsAnexoII: '04',
  naoTributavel: '90',
} as const satisfies Record<string, CAtivSN>;

export const C_ATIV_SN_LABELS: Record<CAtivSN, string> = {
  '01': 'Revenda ou venda de mercadoria própria (Anexo I)',
  '02': 'Demais bens materiais, sem incidência de ICMS (Anexo I)',
  '03': 'Industrialização incentivada na Zona Franca de Manaus (Anexo II)',
  '04': 'Demais bens da Zona Franca de Manaus, sem incidência de ICMS (Anexo II)',
  '90': 'Operação não tributável',
};
