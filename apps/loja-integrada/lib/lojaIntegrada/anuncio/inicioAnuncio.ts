/**
 * What every start of a listing job shares (master plan step 11): the header a start decides on,
 * and the job's first task after the start write. A start whose enqueue fails stamps its document
 * `erro fila`, so nothing stays `executando` with no task; a stamp beaten by a decision of another
 * writer (the job's own first dispatch, another start) answers `iniciado`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { CODIGO_ANUNCIO_LI, ESTADO_ANUNCIO_LI } from '@delfrance/schemas';

import {
  type AgendadorAnuncioLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from './agendadorAnuncio';
import {
  type BrutoAnuncioLi,
  type FimAnuncioLi,
  type InicioDeAnuncioLi,
  type InicioGravadoLi,
  type LeituraAnuncioLi,
  carimbarLi,
  decisoesDoFimLi,
  lerAnuncioLi,
  marcaDoBrutoLi,
  mesmoPassoEmExecucaoLi,
} from './estadoAnuncio';

export interface DepsInicioAnuncioLi {
  readonly agoraMs: () => number;
  readonly novoId: () => string;
  readonly agendador: AgendadorAnuncioLi;
}

/** The start write's attempts, and the `fila` stamp's. */
export const MAX_TENTATIVAS_INICIO_LI = 3;

/** The job's first task, or the `fila` stamp in its place. `produtoId` is the ROOT. */
export type InicioEnfileiradoLi =
  | { readonly kind: 'iniciado'; readonly execucao: string; readonly produtoId: string }
  | { readonly kind: 'fila'; readonly produtoId: string };

const FIM_FILA: FimAnuncioLi = {
  estado: ESTADO_ANUNCIO_LI.erro,
  codigo: CODIGO_ANUNCIO_LI.fila,
  params: {},
  fatos: [],
  problemas: [],
  notas: [],
};

/** What a start decides on. A document that does not read, header included, is never absent. */
export function cabecalhoDoInicioLi(l: LeituraAnuncioLi) {
  if (l.kind === 'ausente') return null;
  const h = l.kind === 'lido' ? l.doc : l.cabecalho;
  if (h === null) {
    throw new TypeError('inicioAnuncio: o documento do anúncio não se lê, nem o seu cabeçalho');
  }
  return h;
}

/** The job's first task, right after its start write landed. */
export async function enfileirarInicioLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  inicio: InicioDeAnuncioLi,
  g: Extract<InicioGravadoLi, { kind: 'gravado' }>,
  deps: DepsInicioAnuncioLi,
): Promise<InicioEnfileiradoLi> {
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
function nossoInicioIntacto(bruto: BrutoAnuncioLi, inicio: InicioDeAnuncioLi): boolean {
  const marca = marcaDoBrutoLi(bruto);
  return (
    mesmoPassoEmExecucaoLi(bruto, { execucao: inicio.execucao, seq: 0 }) &&
    marca.despacho === null &&
    marca.atualizadoEm === inicio.agoraMs
  );
}
