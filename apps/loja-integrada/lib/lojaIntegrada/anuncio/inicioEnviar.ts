/**
 * The start of an Enviar (master plan step 11): the listing document, the ERP reads and the Enviar
 * pre-flight, ONE write on that document, then the job's first task. No store call and no credential
 * read: the job's first task judges the credential. The caller answers the listing valve and the
 * conta's own errors before it calls.
 *
 * In order:
 *  1. The stored document. A header that does not read, a running job (an Enviar never takes one
 *     over) and a stale card answer at once: no click may write over them, a refused one included.
 *     Stale: the page was opened on another stamp and the stored card differs, so a repeated click
 *     after a lost answer passes and an old tab does not. A card or stamp that does not read is
 *     judged as not stored, as the listing read shows it.
 *  2. The pre-flight, decided once: nothing it reads is in the listing document.
 *  3. The write. A start stores the card, the click's choices and the new run. A refused click
 *     stores the typed card alone, for the page to keep. It stores nothing when refused for the
 *     conta or for the produto itself, which has no listing to keep it on, nor while the document
 *     still says a job runs, however long ago it last moved: a late task would send that card. The
 *     stored stamp then stays, so the corrected click passes step 1, and its new run stops the old.
 *
 * Races. Both writes are tier 0 on a new document and tier 1 otherwise; a loss re-reads and decides
 * steps 1 and 3 again, at most three attempts. Two clicks at once: the second one's write loses and
 * its re-read finds the first one's job running. A Pausar landing first makes the Enviar answer
 * `em-andamento`; one landing after it takes the job over with its own run id, so the Enviar's first
 * task does nothing.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACAO_ANUNCIO_LI,
  type AnuncioLojaIntegrada,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  type RecusaAnuncioLi,
  fichaDesatualizadaLi,
  preflightEnviarLi,
} from '@delfrance/schemas';

import type { AmbienteLi } from '../core/valvulas';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { lerEntradaEnviarLi } from './entradaEnviar';
import {
  type InicioDeAnuncioLi,
  type LeituraAnuncioLi,
  emAndamentoAnuncioLi,
  gravarFichaLi,
  gravarInicioAnuncioLi,
  lerAnuncioLi,
} from './estadoAnuncio';
import {
  type DepsInicioAnuncioLi,
  MAX_TENTATIVAS_INICIO_LI,
  cabecalhoDoInicioLi,
  enfileirarInicioLi,
} from './inicioAnuncio';

export type DepsInicioEnviarLi = DepsInicioAnuncioLi & { readonly ambiente: AmbienteLi };

/** `produtoId`, in every answer that has one, is the root the click named. */
export type RespostaInicioEnviarLi =
  | {
      readonly kind: 'iniciado';
      readonly execucao: string;
      readonly produtoId: string;
      /** The stored card's stamp: the start's clock. */
      readonly fichaEm: number;
    }
  | {
      readonly kind: 'recusado';
      readonly recusas: readonly RecusaAnuncioLi[];
      /** The saved card's stamp; `null`: no card was saved, and the stored one stays as it was. */
      readonly fichaEm: number | null;
    }
  | { readonly kind: 'documento-ilegivel'; readonly produtoId: string }
  | { readonly kind: 'em-andamento'; readonly produtoId: string }
  | {
      readonly kind: 'ficha-desatualizada';
      readonly produtoId: string;
      /** The stored card's stamp, for the page to reload on. */
      readonly fichaEm: number | null;
    }
  | {
      readonly kind: 'fila';
      readonly produtoId: string;
      /** The stored card's stamp: the start write landed. */
      readonly fichaEm: number;
    }
  | { readonly kind: 'em-conflito'; readonly produtoId: string };

export async function iniciarEnviarAnuncioLi(
  db: Firestore,
  e: {
    readonly contaId: string;
    /** The root. */
    readonly produtoId: string;
    readonly ficha: FichaAnuncioLi;
    /** The stored card's stamp the page was opened with. */
    readonly fichaVistaEm: number | null;
    readonly opcoes: AnuncioLojaIntegrada['opcoes'];
    readonly ausenciaConfirmada: string | null;
  },
  deps: DepsInicioEnviarLi,
): Promise<RespostaInicioEnviarLi> {
  const { contaId, produtoId } = e;
  let leitura = await lerAnuncioLi(db, contaId, produtoId);
  const deEntrada = impedimentoDoDocumentoLi(leitura, e, deps.agoraMs());
  if (deEntrada !== null) return deEntrada;

  const entrada = await lerEntradaEnviarLi(db, {
    contaId,
    produtoId,
    ficha: e.ficha,
    ambiente: deps.ambiente,
    vinculosDaRaiz: await lerVinculosDoProdutoLi(db, produtoId),
  });
  const { recusas, membros } = preflightEnviarLi(entrada);
  // No member: it stopped at the conta or at the produto itself.
  if (recusas.length > 0 && membros.length === 0) {
    return { kind: 'recusado', recusas, fichaEm: null };
  }

  const alvo = { contaId, produtoId };
  const execucao = deps.novoId();
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    const agoraMs = deps.agoraMs();
    const impedimento = impedimentoDoDocumentoLi(leitura, e, agoraMs);
    if (impedimento !== null) return impedimento;
    const cartao = { ficha: e.ficha, fichaEm: agoraMs };
    if (recusas.length > 0) {
      // Past its running window, a job may still resume, and each step reads the stored card.
      if (leitura.kind !== 'ausente' && leitura.bruto.estado === ESTADO_ANUNCIO_LI.executando) {
        return { kind: 'recusado', recusas, fichaEm: null };
      }
      const g = await gravarFichaLi(db, alvo, leitura, cartao);
      if (g.kind === 'gravado') return { kind: 'recusado', recusas, fichaEm: agoraMs };
      leitura = g.leitura;
      continue;
    }
    const inicio: InicioDeAnuncioLi = {
      acao: ACAO_ANUNCIO_LI.enviar,
      execucao,
      agoraMs,
      ...cartao,
      opcoes: e.opcoes,
      ausenciaConfirmada: e.ausenciaConfirmada,
    };
    const g = await gravarInicioAnuncioLi(db, alvo, leitura, inicio);
    if (g.kind === 'gravado') {
      return { ...(await enfileirarInicioLi(db, alvo, inicio, g, deps)), fichaEm: agoraMs };
    }
    leitura = g.leitura;
  }
  return { kind: 'em-conflito', produtoId };
}

/** What the stored document answers in place of any write; `null`: the click may go on. Pure. */
function impedimentoDoDocumentoLi(
  leitura: LeituraAnuncioLi,
  e: {
    readonly produtoId: string;
    readonly ficha: FichaAnuncioLi;
    readonly fichaVistaEm: number | null;
  },
  agoraMs: number,
): RespostaInicioEnviarLi | null {
  const { produtoId } = e;
  const h = cabecalhoDoInicioLi(leitura);
  if (h === 'ilegivel') return { kind: 'documento-ilegivel', produtoId };
  if (h !== null && emAndamentoAnuncioLi(h, agoraMs)) return { kind: 'em-andamento', produtoId };
  const { guardada, guardadaEm } = fichaGuardadaLi(leitura);
  const desatualizada = fichaDesatualizadaLi({
    vistaEm: e.fichaVistaEm,
    guardadaEm,
    guardada,
    enviada: e.ficha,
  });
  return desatualizada ? { kind: 'ficha-desatualizada', produtoId, fichaEm: guardadaEm } : null;
}

/** The stored card and its stamp as the listing read shows them; `null` when absent or unreadable. */
function fichaGuardadaLi(l: LeituraAnuncioLi): {
  readonly guardada: FichaAnuncioLi | null;
  readonly guardadaEm: number | null;
} {
  if (l.kind === 'lido') return { guardada: l.doc.ficha, guardadaEm: l.doc.fichaEm };
  if (l.kind === 'ilegivel') return { guardada: l.ficha, guardadaEm: l.fichaEm };
  return { guardada: null, guardadaEm: null };
}
