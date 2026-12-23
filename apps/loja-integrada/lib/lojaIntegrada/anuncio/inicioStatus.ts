/**
 * The start of a Pausar or a Reativar (master plan step 11): the ERP reads, the status pre-flight,
 * ONE start write on the listing document, then the job's first task. No store call, no credential
 * read, no valve: the caller answers those before it calls.
 *
 * Races. The start write is tier 0 on a new document and tier 1 otherwise (`gravarInicioAnuncioLi`);
 * a loss re-reads and decides everything again, at most three attempts. A Pausar takes a running job
 * over with that same write: a new `execucao`, so the old run's next dispatch does nothing. A
 * Reativar over a running job answers `em-andamento`. A job with no decision stamp for
 * `PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS` no longer counts as running. A document whose header does not
 * read may hold a running job, so nothing is written over it. The first task, and the `fila`
 * stamp when it cannot be queued, are every start's (`inicioAnuncio.ts`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACAO_ANUNCIO_LI,
  type MembroDoPreflightLi,
  type RecusaAnuncioLi,
  paiDoProdutoErp,
  preflightStatusLi,
} from '@delfrance/schemas';

import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { crencasDoAnuncioLi } from './decidirPasso';
import { lerContaDoPreflightLi, lerRaizDoStatusLi, membroDoStatusLi } from './entradaStatus';
import {
  type InicioDeStatusLi,
  cabecalhoDoInicioLi,
  emAndamentoAnuncioLi,
  gravarInicioAnuncioLi,
  lerAnuncioLi,
} from './estadoAnuncio';
import {
  type DepsInicioAnuncioLi,
  MAX_TENTATIVAS_INICIO_LI,
  enfileirarInicioLi,
} from './inicioAnuncio';

/** `produtoId`, in every answer that has one, is the ROOT the start hopped to. */
export type RespostaInicioStatusLi =
  | { readonly kind: 'iniciado'; readonly execucao: string; readonly produtoId: string }
  | { readonly kind: 'recusado'; readonly recusas: readonly RecusaAnuncioLi[] }
  | { readonly kind: 'documento-ilegivel'; readonly produtoId: string }
  | { readonly kind: 'em-andamento'; readonly produtoId: string }
  | { readonly kind: 'fila'; readonly produtoId: string }
  | { readonly kind: 'em-conflito'; readonly produtoId: string };

export async function iniciarStatusAnuncioLi(
  db: Firestore,
  e: {
    readonly contaId: string;
    readonly produtoId: string;
    readonly acao: InicioDeStatusLi['acao'];
  },
  deps: DepsInicioAnuncioLi,
): Promise<RespostaInicioStatusLi> {
  const conta = await lerContaDoPreflightLi(db, e.contaId);
  const { raizId, dados } = await lerRaizDoStatusLi(db, e.produtoId);
  let links: readonly unknown[] = [];
  let raiz: MembroDoPreflightLi | null = null;
  if (dados !== null) {
    if (paiDoProdutoErp(dados, raizId) === null) links = await lerVinculosDoProdutoLi(db, raizId);
    raiz = await membroDoStatusLi(db, e.contaId, { id: raizId, dados }, links);
  }
  const base = { acao: e.acao, conta, credencial: 'nao-lida', raiz } as const;
  if (conta === null || raiz === null) {
    const recusas = preflightStatusLi({ ...base, emAndamento: false, primeiraPorTerminar: false });
    return { kind: 'recusado', recusas };
  }

  const alvo = { contaId: e.contaId, produtoId: raizId };
  const execucao = deps.novoId();
  let leitura = await lerAnuncioLi(db, e.contaId, raizId);
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    const h = cabecalhoDoInicioLi(leitura);
    if (h === 'ilegivel') return { kind: 'documento-ilegivel', produtoId: raizId };
    const agoraMs = deps.agoraMs();
    const emAndamento = h !== null && emAndamentoAnuncioLi(h, agoraMs);
    const primeiraPorTerminar =
      h !== null &&
      crencasDoAnuncioLi(
        e.contaId,
        { produtoId: h.produtoId, membros: [], ocultos: h.ocultos },
        links,
      ).raizOculta;
    const recusas = preflightStatusLi({ ...base, emAndamento, primeiraPorTerminar });
    if (recusas.length > 0) return { kind: 'recusado', recusas };
    if (e.acao === ACAO_ANUNCIO_LI.reativar && emAndamento) {
      return { kind: 'em-andamento', produtoId: raizId };
    }
    const inicio: InicioDeStatusLi = { acao: e.acao, execucao, agoraMs };
    const g = await gravarInicioAnuncioLi(db, alvo, leitura, inicio);
    if (g.kind === 'gravado') return enfileirarInicioLi(db, alvo, inicio, g, deps);
    leitura = g.leitura;
  }
  return { kind: 'em-conflito', produtoId: raizId };
}
