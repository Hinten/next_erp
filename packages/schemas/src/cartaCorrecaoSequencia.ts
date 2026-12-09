/**
 * Which CC-e sequences SEFAZ may already hold, and the next one to send
 * (#1676). Pure and total — no clock, no network, no Firestore — so it lives
 * here, shared by the two surfaces that must agree on it: the reservation in
 * `apps/nfe/lib/nfe/orchestrator/carta-correcao-reserva.ts`, which picks the
 * number it sends, and the legacy CC-e import
 * (`tools/migrations/src/2026-12-cce-cartacorrecao`, #1681), whose audit names
 * every NF-e where that number may collide. A second copy would drift.
 */
import { ESTADO_ENVI_NFE_MSG } from './enviNfeMsg';
import type { CartaCorrecao } from './cartaCorrecao';

const { aguardandoEnvio, aguardandoVinculo, concluido } = ESTADO_ENVI_NFE_MSG;

/** MOC 7.0 Tabela 5-40, rule GA03 (cStat 594): a CC-e `nSeqEvento` is 1–20. */
export const NSEQ_EVENTO_CCE_MAX = 20;

/** cStats that prove SEFAZ holds the event's sequence: registered (135/136) or duplicate (573). */
const CSTAT_OCUPA_SEQUENCIA: ReadonlySet<string> = new Set(['135', '136', '573']);

/**
 * May SEFAZ hold this record's sequence? Every record does unless SEFAZ said
 * it did not: one in flight or registered, a duplicate (573), and one with NO
 * verdict at all — a send that died, a takeover that ran out of attempts, a
 * legacy CC-e whose reply Flutter never stored — since that event may well be
 * registered. Only a SEFAZ rejection of the record's ONLY send frees the
 * number. Two kinds of rejection say nothing about an earlier send, so they
 * keep it held:
 * - the record carries an `nProt` — SEFAZ registered it once (a 136 the
 *   re-check later saw rejected: a 656 or a paused service on the re-send);
 * - it was sent more than once (`envios > 1`) — a takeover only follows a send
 *   with no verdict, which may have registered it before the re-send was
 *   refused (656, 108/109, a changed certificate).
 *
 * ⚠️ A failure BEFORE the send (XSD, signature, produção guard) is closed with
 * no cStat too, so it also holds its number: it cannot be told apart from a
 * send that died, and a skipped number is legal (GA03 has no "último + 1").
 */
export function ocupaSequencia(
  r: Pick<CartaCorrecao, 'estado' | 'cStat'> & Partial<Pick<CartaCorrecao, 'nProt' | 'envios'>>,
): boolean {
  if (r.estado === concluido || r.estado === aguardandoVinculo || r.estado === aguardandoEnvio) {
    return true;
  }
  if (r.nProt != null && r.nProt !== '') return true;
  if (typeof r.envios === 'number' && r.envios > 1) return true;
  if (r.cStat == null || r.cStat === '') return true;
  return CSTAT_OCUPA_SEQUENCIA.has(r.cStat);
}

/** A stored `nSeqEvento`, or null when a malformed record carries none. */
export function sequenciaCce(r: Pick<CartaCorrecao, 'nSeqEvento'>): number | null {
  const n: unknown = r.nSeqEvento;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * The next sequence: the highest one any record may hold
 * ({@link ocupaSequencia}) or any consSit showed SEFAZ holding
 * (`nSeqEventoSefazMax`), plus one. A MAX, never a count: the imported legacy
 * corpus has gaps (a CC-e the import could not read is not there), and a count
 * of a gappy set lands on a held number.
 */
export function proximaSequenciaCce(
  registros: ReadonlyArray<
    Pick<CartaCorrecao, 'estado' | 'cStat' | 'nSeqEvento' | 'nSeqEventoSefazMax'> &
      Partial<Pick<CartaCorrecao, 'nProt' | 'envios'>>
  >,
): number {
  let max = 0;
  for (const r of registros) {
    const n = sequenciaCce(r);
    if (n !== null && ocupaSequencia(r)) max = Math.max(max, n);
    const sefaz: unknown = r.nSeqEventoSefazMax;
    if (typeof sefaz === 'number' && Number.isInteger(sefaz)) max = Math.max(max, sefaz);
  }
  return max + 1;
}
