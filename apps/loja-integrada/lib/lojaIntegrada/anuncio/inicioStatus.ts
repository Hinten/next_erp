/**
 * The start of a Pausar or a Reativar (master plan step 11): the ERP reads, the status pre-flight,
 * ONE start write on the listing document, then the job's first task. No store call, no credential
 * read, no valve: the caller answers those before it calls.
 *
 * Races. The start write is tier 0 on a new document and tier 1 otherwise (`gravarInicioAnuncioLi`);
 * a loss re-reads and decides everything again, at most three attempts. A Pausar takes a running job
 * over with that same write: a new `execucao`, so the old run's next dispatch does nothing. A
 * Reativar over a running job answers `em-andamento`. A job with no decision stamp for
 * `PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS` no longer counts as running. A start whose enqueue fails
 * stamps its document `erro fila`, so nothing stays `executando` with no task; a stamp beaten by a
 * decision of another writer (the job's own first dispatch, another start) answers `iniciado`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type MembroDoPreflightLi,
  type RecusaAnuncioLi,
  paiDoProdutoErp,
  preflightStatusLi,
} from '@delfrance/schemas';

import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import {
  type AgendadorAnuncioLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from './agendadorAnuncio';
import { crencasDoAnuncioLi } from './decidirPasso';
import { lerContaDoPreflightLi, lerRaizDoStatusLi, membroDoStatusLi } from './entradaStatus';
import {
  type BrutoAnuncioLi,
  type FimAnuncioLi,
  type InicioDeStatusLi,
  type InicioGravadoLi,
  type LeituraAnuncioLi,
  carimbarLi,
  decisoesDoFimLi,
  emAndamentoAnuncioLi,
  gravarInicioAnuncioLi,
  lerAnuncioLi,
  marcaDoBrutoLi,
  mesmoPassoEmExecucaoLi,
} from './estadoAnuncio';

/** `produtoId`, in every answer that has one, is the ROOT the start hopped to. */
export type RespostaInicioStatusLi =
  | { readonly kind: 'iniciado'; readonly execucao: string; readonly produtoId: string }
  | { readonly kind: 'recusado'; readonly recusas: readonly RecusaAnuncioLi[] }
  | { readonly kind: 'em-andamento'; readonly produtoId: string }
  | { readonly kind: 'fila'; readonly produtoId: string }
  | { readonly kind: 'em-conflito'; readonly produtoId: string };

export interface DepsInicioStatusLi {
  readonly agoraMs: () => number;
  readonly novoId: () => string;
  readonly agendador: AgendadorAnuncioLi;
}

const MAX_TENTATIVAS_INICIO_LI = 3;

const FIM_FILA: FimAnuncioLi = {
  estado: ESTADO_ANUNCIO_LI.erro,
  codigo: CODIGO_ANUNCIO_LI.fila,
  params: {},
  fatos: [],
  problemas: [],
  notas: [],
};

export async function iniciarStatusAnuncioLi(
  db: Firestore,
  e: {
    readonly contaId: string;
    readonly produtoId: string;
    readonly acao: InicioDeStatusLi['acao'];
  },
  deps: DepsInicioStatusLi,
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
    const h = cabecalhoDe(leitura);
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
    if (g.kind === 'gravado') return enfileirar(db, alvo, inicio, g, deps);
    leitura = g.leitura;
  }
  return { kind: 'em-conflito', produtoId: raizId };
}

/** What a start decides on. A document that does not read, header included, is never absent. */
function cabecalhoDe(l: LeituraAnuncioLi) {
  if (l.kind === 'ausente') return null;
  const h = l.kind === 'lido' ? l.doc : l.cabecalho;
  if (h === null) {
    throw new TypeError('inicioStatus: o documento do anúncio não se lê, nem o seu cabeçalho');
  }
  return h;
}

async function enfileirar(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  inicio: InicioDeStatusLi,
  g: Extract<InicioGravadoLi, { kind: 'gravado' }>,
  deps: DepsInicioStatusLi,
): Promise<RespostaInicioStatusLi> {
  const iniciado = {
    kind: 'iniciado',
    execucao: inicio.execucao,
    produtoId: alvo.produtoId,
  } as const;
  try {
    await deps.agendador.enfileirar(
      { tipo: 'anuncio', ...alvo, execucao: inicio.execucao, seq: 0 },
      { atrasoS: 0 },
    );
    return iniciado;
  } catch (err) {
    if (!(err instanceof LiTarefasDesligadasError || err instanceof LiTarefasTransitoriasError)) {
      throw err;
    }
  }
  const fila = { kind: 'fila', produtoId: alvo.produtoId } as const;
  let versao = g.versao;
  let bruto: BrutoAnuncioLi = g.bruto;
  for (let tentativa = 0; tentativa < MAX_TENTATIVAS_INICIO_LI; tentativa++) {
    const patch = {
      ...decisoesDoFimLi(bruto, inicio.acao, FIM_FILA),
      atualizadoEm: deps.agoraMs(),
    };
    if ((await carimbarLi(db, { ...alvo, versao }, patch)) === 'gravado') return fila;
    const fresca = await lerAnuncioLi(db, alvo.contaId, alvo.produtoId);
    if (fresca.kind === 'ausente' || !nossoInicioIntacto(fresca.bruto, inicio)) return iniciado;
    versao = fresca.versao;
    bruto = fresca.bruto;
  }
  return fila;
}

/** The stored document still holds our start and no decision since: only facts moved. */
function nossoInicioIntacto(bruto: BrutoAnuncioLi, inicio: InicioDeStatusLi): boolean {
  const marca = marcaDoBrutoLi(bruto);
  return (
    mesmoPassoEmExecucaoLi(bruto, { execucao: inicio.execucao, seq: 0 }) &&
    marca.despacho === null &&
    marca.atualizadoEm === inicio.agoraMs
  );
}
