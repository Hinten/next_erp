/**
 * The start of an Enviar (master plan step 11): the ERP reads and the Enviar pre-flight, ONE start
 * write on the listing document holding the card and the click's choices, then the job's first
 * task. No store call and no credential read; the caller answers the listing valve, the credential
 * and the conta's own errors before it calls.
 *
 * The answers, for the route: `iniciado` (202, with the stored card's stamp), `recusado` (the
 * pre-flight's refusals), `em-andamento` and `ficha-desatualizada` (409, the latter with the stored
 * stamp), `fila` and `em-conflito` (503).
 *
 * In order: the pre-flight, decided once (nothing it reads is in the listing document); a running
 * job, which an Enviar never takes over (a Pausar still takes an Enviar over); a stale card — the
 * page was opened on another stamp and the stored card differs, so a repeated click after a lost
 * answer passes and an old tab does not. A card or stamp that does not read is judged as not
 * stored, as the listing read shows it.
 *
 * Races. The start write is tier 0 on a new document and tier 1 otherwise (`gravarInicioAnuncioLi`);
 * a loss re-reads and decides the running job and the card again, at most three attempts. Two
 * clicks at once: the second one's write loses and its re-read finds the first one's job running.
 * A Pausar landing first makes the Enviar answer `em-andamento`; one landing after it takes the job
 * over with its own run id, so the Enviar's first task does nothing.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACAO_ANUNCIO_LI,
  type AnuncioLojaIntegrada,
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
  | { readonly kind: 'recusado'; readonly recusas: readonly RecusaAnuncioLi[] }
  | { readonly kind: 'em-andamento'; readonly produtoId: string }
  | {
      readonly kind: 'ficha-desatualizada';
      readonly produtoId: string;
      /** The stored card's stamp, for the page to reload on. */
      readonly fichaEm: number | null;
    }
  | { readonly kind: 'fila'; readonly produtoId: string }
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
  const entrada = await lerEntradaEnviarLi(db, {
    contaId,
    produtoId,
    ficha: e.ficha,
    ambiente: deps.ambiente,
    vinculosDaRaiz: await lerVinculosDoProdutoLi(db, produtoId),
  });
  const { recusas } = preflightEnviarLi(entrada);
  if (recusas.length > 0) return { kind: 'recusado', recusas };

  const alvo = { contaId, produtoId };
  const execucao = deps.novoId();
  let leitura = await lerAnuncioLi(db, contaId, produtoId);
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    const h = cabecalhoDoInicioLi(leitura);
    const agoraMs = deps.agoraMs();
    if (h !== null && emAndamentoAnuncioLi(h, agoraMs)) return { kind: 'em-andamento', produtoId };
    const { guardada, guardadaEm } = fichaGuardadaLi(leitura);
    const desatualizada = fichaDesatualizadaLi({
      vistaEm: e.fichaVistaEm,
      guardadaEm,
      guardada,
      enviada: e.ficha,
    });
    if (desatualizada) return { kind: 'ficha-desatualizada', produtoId, fichaEm: guardadaEm };
    const inicio: InicioDeAnuncioLi = {
      acao: ACAO_ANUNCIO_LI.enviar,
      execucao,
      agoraMs,
      ficha: e.ficha,
      fichaEm: agoraMs,
      opcoes: e.opcoes,
      ausenciaConfirmada: e.ausenciaConfirmada,
    };
    const g = await gravarInicioAnuncioLi(db, alvo, leitura, inicio);
    if (g.kind === 'gravado') {
      const q = await enfileirarInicioLi(db, alvo, inicio, g, deps);
      return q.kind === 'iniciado' ? { ...q, fichaEm: agoraMs } : q;
    }
    leitura = g.leitura;
  }
  return { kind: 'em-conflito', produtoId };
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
