/**
 * What every start of a listing job shares (master plan step 11): the header a start decides on,
 * and the job's first task after the start write. A start whose enqueue fails stamps its document
 * `erro fila`, whatever the failure, so nothing stays `executando` with no task; a stamp beaten by a
 * decision of another writer (the job's own first dispatch, another start) answers `iniciado`. A
 * failure other than the closed valve or a transient one is rethrown after the stamp. Should the
 * stamp's own write fail, its error is the one thrown and the document stays `executando` until its
 * running window ends or a Pausar takes it over.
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
type InicioEnfileiradoLi =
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

/** What a start decides on: `null` with no document, `'ilegivel'` when not even its header reads. */
export function cabecalhoDoInicioLi(l: LeituraAnuncioLi) {
  if (l.kind === 'ausente') return null;
  return (l.kind === 'lido' ? l.doc : l.cabecalho) ?? 'ilegivel';
}

/** The job's first task, right after its start write landed. */
export async function enfileirarInicioLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  inicio: InicioDeAnuncioLi,
  g: Extract<InicioGravadoLi, { kind: 'gravado' }>,
  deps: DepsInicioAnuncioLi,
): Promise<InicioEnfileiradoLi> {
  try {
    await deps.agendador.enfileirar(
      { tipo: 'anuncio', ...alvo, execucao: inicio.execucao, seq: 0 },
      { atrasoS: 0 },
    );
    return iniciadoLi(alvo, inicio);
  } catch (err) {
    // Whatever the failure: no document may stay `executando` with no task.
    const resposta = await carimbarFilaLi(db, alvo, inicio, g, deps);
    if (err instanceof LiTarefasDesligadasError || err instanceof LiTarefasTransitoriasError) {
      return resposta;
    }
    throw err;
  }
}

function iniciadoLi(
  alvo: { readonly produtoId: string },
  inicio: InicioDeAnuncioLi,
): InicioEnfileiradoLi {
  return { kind: 'iniciado', execucao: inicio.execucao, produtoId: alvo.produtoId };
}

/** The `fila` stamp on our start, or `iniciado` when another decision landed first. */
async function carimbarFilaLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  inicio: InicioDeAnuncioLi,
  g: Extract<InicioGravadoLi, { kind: 'gravado' }>,
  deps: DepsInicioAnuncioLi,
): Promise<InicioEnfileiradoLi> {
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
    if (fresca.kind === 'ausente' || !nossoInicioIntacto(fresca.bruto, inicio)) {
      return iniciadoLi(alvo, inicio);
    }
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
