/**
 * How apps/web shows an NF-e whose send got NO answer from SEFAZ (a timeout, a
 * dropped connection, an HTTP error). apps/nfe keeps such an NF-e in flight
 * with its signed XML and writes an `error` mark on it; nothing retries it on
 * its own — the operator re-sends with "Emitir NF-e", which retransmits the
 * same bytes and recovers it. The rule itself is `envioSemResposta` in
 * `@delfrance/schemas`, shared with apps/nfe's sweep and consult.
 */
import type { MantineColor } from '@mantine/core';
import { envioSemResposta, ESTADO_NFE_LABELS, type NotaFiscalEletronica } from '@delfrance/schemas';

/** The badge label of a send SEFAZ never answered — instead of "Enviando". */
export const ROTULO_ENVIO_SEM_RESPOSTA = 'Sem resposta da SEFAZ';

/**
 * Orange: not the yellow of a send in progress (nothing is in progress — it
 * waits for the operator), not the red of a rejection (SEFAZ may hold it).
 */
export const COR_ENVIO_SEM_RESPOSTA: MantineColor = 'orange';

/**
 * The `code` apps/nfe's `POST /emitir` answers with when SEFAZ never answered
 * the send (`NFeEnvioSemRespostaError`), and a batch member's `errorCode`.
 */
export const CODIGO_ENVIO_SEM_RESPOSTA = 'NFeEnvioSemRespostaError';

type NotaRotulavel = Pick<NotaFiscalEletronica, 'estado' | 'nRec' | 'error'>;

/** The estado label an NF-e badge shows. */
export function rotuloEstadoNfe(nota: NotaRotulavel): string {
  if (envioSemResposta(nota)) return ROTULO_ENVIO_SEM_RESPOSTA;
  return ESTADO_NFE_LABELS[nota.estado] ?? nota.estado;
}

/**
 * What the operator should do, for the per-NF-e screen. Contingency is text
 * only on purpose (Lucas, 2026-12-13): a contingency NF-e is a NEW número, so
 * the original must be checked once SEFAZ is back and cancelled if it was
 * authorized after all.
 */
export const ORIENTACAO_ENVIO_SEM_RESPOSTA =
  'A SEFAZ não respondeu ao envio desta NF-e. Ela ficou salva com o XML assinado e nada é ' +
  'reenviado automaticamente. Quando a SEFAZ voltar, clique em Emitir NF-e no pedido: o ' +
  'reenvio usa o mesmo XML e recupera a nota se a SEFAZ já a tiver recebido. Se precisar ' +
  'emitir em contingência, a nota de contingência sai com OUTRO número — depois, quando a ' +
  'SEFAZ voltar, verifique esta NF-e (NF-e → Comunicações → Verificar novamente) e, se ela ' +
  'tiver sido autorizada, cancele-a.';
