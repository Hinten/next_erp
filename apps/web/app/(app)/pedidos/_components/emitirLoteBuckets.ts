/**
 * Bucket classification for the batch NF-e emission dialog (`EmitirLoteDialog`).
 *
 * Kept as a pure module (no React) so the mapping can be unit-tested without a
 * DOM — same split as `lib/nfe/errors.ts`.
 *
 * An async lote (>1 NF-e → `indSinc=0`) comes back with SEFAZ **cStat 103**
 * "Lote recebido com sucesso": the orchestrator persists
 * `estado='aguardandoResposta'` ('2') and returns HTTP 200, and the notes are
 * later authorized by the async reconciliation. That is NOT a failure — so it
 * gets its own "Em processamento" bucket instead of being dumped into "Falhas"
 * (the bug behind #259). The single-pedido path already does this via the blue
 * "NF-e em processamento" toast in `errors.ts`.
 */
import {
  isNFeEmitError,
  type NFeEmitError,
  type NFeEmitResult,
} from '@delfrance/integrations-nfe/http-provider';
import { ESTADO_NFE, type EstadoNFe, type NotaFiscalEletronica } from '@delfrance/schemas';

export type Bucket = 'sucesso' | 'processando' | 'falhas' | 'naoEmitidas';

/**
 * Classify a single emit result into a counter bucket.
 * - `processando`: async-pending — `enviando` ('1') or `aguardandoResposta`
 *   ('2', i.e. cStat 103). The lote was accepted; the protocol comes later.
 *   Checked FIRST so an in-flight note still reads as pending even when the
 *   server short-circuited it (`reused`): cStat 103 is itself a
 *   `STATUS_BLOQUEADOR`, and an in-flight doc with a saved `nRec` also dedups.
 * - `naoEmitidas`: load/prepare failures (`NFeEmitError`) and dedup
 *   short-circuits (`reused: true` — the pedido already had an nfev4 doc in a
 *   `STATUS_BLOQUEADORES` cStat: autorizada / cancelada / inutilizada / …). The
 *   click was a no-op, never a fresh failure.
 * - `sucesso`: this run's autorizadas (`aprovada` and not reused).
 * - `falhas`: terminal-non-autorizada — `rejeitada` ('n'), `error` ('e'), etc.
 */
export function classifyEmitResult(r: NFeEmitResult | NFeEmitError): Bucket {
  if (isNFeEmitError(r)) return 'naoEmitidas';
  if (estaEmVoo(r.estado)) return 'processando';
  if (r.reused) return 'naoEmitidas';
  if (r.estado === ESTADO_NFE.aprovada) return 'sucesso';
  return 'falhas';
}

/**
 * The note is still on its way: sent (`enviando`) or waiting on its receipt
 * (`aguardandoResposta`, cStat 103). The only estados the dialog keeps watching.
 */
export function estaEmVoo(estado: EstadoNFe): boolean {
  return estado === ESTADO_NFE.enviando || estado === ESTADO_NFE.aguardandoResposta;
}

/** What the dialog reads off a live `pedidos/{pedidoId}/nfev4/{nfeId}` doc. */
export type NfeAoVivo = Pick<NotaFiscalEletronica, 'estado' | 'cStat' | 'xMotivo'>;

/** Key of one emit result in the live map — the doc's own path segments. */
export function chaveAoVivo(r: Pick<NFeEmitResult, 'pedidoId' | 'nfeId'>): string {
  return `${r.pedidoId}/${r.nfeId}`;
}

/**
 * Overlay a live nfev4 doc on a result that came back IN FLIGHT, so the
 * counters move as the async reconcile authorizes the lote.
 *
 * Only a `processando` result is overlaid: every other bucket is the server's
 * final word for this click, and a newer doc there would be a LATER run's state
 * (re-emitting a rejeitada reuses its nfeId). The overlay drops `reused`: the
 * operator watched this note land, so an `aprovada` counts as Sucesso and any
 * other final estado as Falha, whichever run sent it. A doc still in flight
 * stays processando with SEFAZ's latest cStat/xMotivo; a null cStat/xMotivo
 * keeps the response's own.
 */
export function aplicarEstadoAoVivo(
  r: NFeEmitResult | NFeEmitError,
  vivo: NfeAoVivo | undefined,
): NFeEmitResult | NFeEmitError {
  if (vivo === undefined || isNFeEmitError(r) || classifyEmitResult(r) !== 'processando') return r;
  return {
    ...r,
    estado: vivo.estado,
    cStat: vivo.cStat ?? r.cStat,
    xMotivo: vivo.xMotivo ?? r.xMotivo,
    reused: false,
  };
}

/** Render order of the dialog's counters. */
export const BUCKET_ORDER: readonly Bucket[] = ['sucesso', 'processando', 'falhas', 'naoEmitidas'];

/** Per-bucket label + Mantine color, shared by the counters and the per-row badge. */
export const BUCKET_META: Record<Bucket, { readonly label: string; readonly color: string }> = {
  sucesso: { label: 'Sucesso', color: 'teal' },
  processando: { label: 'Em processamento', color: 'blue' },
  falhas: { label: 'Falhas', color: 'red' },
  naoEmitidas: { label: 'Não emitidas', color: 'yellow' },
};
