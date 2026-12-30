/**
 * A Pausar or a Reativar of many products at once (master plan step 11): ONE job and ONE row per
 * main product, however many of its variations were selected. No store call, no credential read, no
 * gate: the caller answers those before it calls.
 *
 * The starts are judged only once ALL of them settled. One thrown out earlier would end the request
 * while another product sits between its start write and its enqueue: a job marked running with no
 * task. A transient Firestore failure is that product's own row; any other failure is then thrown,
 * the first in the order of the request. No start is under way by then, so the same request may be
 * sent again.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { isTransientGrpcError } from '@delfrance/data/admin/grpcErrors';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  type LinhaAnuncioStatusLi,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MOTIVO_SEM_CONFIRMACAO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type RespostaAnuncioStatusLi,
} from '@delfrance/schemas';

import { type AmbienteLi, MODO_LI, type ModoLi } from '../core/valvulas';
import { emParaleloLi } from '../estoque/leituraEstoqueErp';
import { modoDoEnviarLi } from './entradaEnviar';
import { nomeDoProdutoLi, raizDoCliqueLi } from './entradaStatus';
import { type InicioDeStatusLi, mensagemDoErroLi } from './estadoAnuncio';
import type { DepsInicioAnuncioLi } from './inicioAnuncio';
import { type RespostaInicioStatusLi, iniciarStatusAnuncioLi } from './inicioStatus';

/** How many products are started at once. */
export const CONCORRENCIA_ANUNCIO_STATUS_LI = 10;

type AcaoDeStatusLi = InicioDeStatusLi['acao'];

/** What a row says became of its product. */
type DesfechoDaLinhaLi = Pick<LinhaAnuncioStatusLi, 'resultado' | 'motivo' | 'mensagem'>;

export async function statusManualAnuncioLi(
  db: Firestore,
  e: {
    readonly contaId: string;
    readonly acao: AcaoDeStatusLi;
    readonly produtoIds: readonly string[];
    /** The listing valve, as the caller read it. */
    readonly modo: ModoLi;
  },
  deps: DepsInicioAnuncioLi & { readonly ambiente: AmbienteLi },
): Promise<{
  readonly resposta: RespostaAnuncioStatusLi;
  readonly contagens: {
    readonly solicitados: number;
    readonly familias: number;
    readonly enfileirados: number;
    readonly pulados: number;
    readonly falhas: number;
  };
}> {
  const { contaId, acao } = e;
  const ids = [...new Set(e.produtoIds)];
  const clicados = await lerProdutosLi(db, ids, ['paiId', 'nome']);
  /** Each main product, with the first of its produtos in the request. */
  const familias = new Map<string, string>();
  for (const id of ids) {
    const raizId = raizDoCliqueLi(id, clicados.get(id) ?? {});
    if (!familias.has(raizId)) familias.set(raizId, id);
  }
  const naoClicados = [...familias.keys()].filter((raizId) => !clicados.has(raizId));
  const pais =
    naoClicados.length === 0
      ? new Map<string, DadosLi>()
      : await lerProdutosLi(db, naoClicados, ['nome']);

  const partidas = await emParaleloLi(
    [...familias],
    CONCORRENCIA_ANUNCIO_STATUS_LI,
    async ([raizId, solicitadoId]) => {
      // The clicked id, never `raizId`: the start makes the one hop itself, and hopping twice would
      // take a variation's variation to a product nobody clicked.
      const inicio = iniciarStatusAnuncioLi(db, { contaId, produtoId: solicitadoId, acao }, deps);
      const [partida] = await Promise.allSettled([inicio]);
      return { raizId, solicitadoId, partida };
    },
  );

  const listings = partidas.map(({ raizId, solicitadoId, partida }): LinhaAnuncioStatusLi => {
    if (partida.status === 'rejected' && !isTransientGrpcError(partida.reason)) {
      throw partida.reason;
    }
    return {
      produtoId: raizId,
      solicitadoId,
      produtoNome: nomeDoProdutoLi(clicados.get(raizId) ?? pais.get(raizId)),
      idLi: null,
      ...(partida.status === 'rejected'
        ? SEM_CONFIRMACAO
        : desfechoLi(partida.value, acao, modoDoEnviarLi(deps.ambiente, contaId, raizId))),
    };
  });
  const quantos = (resultado: LinhaAnuncioStatusLi['resultado']) =>
    listings.filter((linha) => linha.resultado === resultado).length;
  return {
    resposta: { contaId, acao, modo: e.modo, listings, produtosSemEnvio: [] },
    contagens: {
      solicitados: ids.length,
      familias: listings.length,
      enfileirados: quantos(RESULTADO_ENVIO_PRECO_LI.enfileirado),
      pulados: quantos(RESULTADO_ENVIO_PRECO_LI.pulado),
      falhas: quantos(RESULTADO_ENVIO_PRECO_LI.falha),
    },
  };
}

type DadosLi = Readonly<Record<string, unknown>>;

/** The produtos by id, in one masked read; an absent one holds no field. */
async function lerProdutosLi(
  db: Firestore,
  ids: readonly string[],
  campos: readonly string[],
): Promise<ReadonlyMap<string, DadosLi>> {
  const snaps = await db.getAll(...ids.map((id) => produtoCollection.docRef(db, {}, id)), {
    fieldMask: [...campos],
  });
  return new Map(ids.map((id, n) => [id, snaps[n]?.data() ?? {}]));
}

/** The start did not say what it did: its job may be queued. */
const SEM_CONFIRMACAO: DesfechoDaLinhaLi = {
  resultado: RESULTADO_ENVIO_PRECO_LI.falha,
  motivo: MOTIVO_SEM_CONFIRMACAO_LI,
  mensagem: MENSAGEM_INICIO_ANUNCIO_LI.semConfirmacao,
};

/** A start's answer as its product's row. `modo` is this product's own, never the valve alone. */
function desfechoLi(
  r: RespostaInicioStatusLi,
  acao: AcaoDeStatusLi,
  modo: ModoLi,
): DesfechoDaLinhaLi {
  const { enfileirado, pulado, falha } = RESULTADO_ENVIO_PRECO_LI;
  switch (r.kind) {
    case 'iniciado':
      return { resultado: enfileirado, motivo: null, mensagem: mensagemNaFilaLi(acao, modo) };
    case 'recusado': {
      const [primeira] = r.recusas;
      return { resultado: pulado, motivo: primeira!.codigo, mensagem: primeira!.mensagem };
    }
    case 'em-andamento':
      return {
        resultado: pulado,
        motivo: r.kind,
        mensagem: MENSAGEM_INICIO_ANUNCIO_LI.emAndamento,
      };
    case 'fila': {
      const mensagem = mensagemDoErroLi(acao, { codigo: CODIGO_ANUNCIO_LI.fila, params: {} });
      return { resultado: falha, motivo: r.kind, mensagem };
    }
    case 'em-conflito':
      return { resultado: falha, motivo: r.kind, mensagem: MENSAGEM_INICIO_ANUNCIO_LI.emConflito };
    case 'documento-ilegivel':
      return {
        resultado: falha,
        motivo: r.kind,
        mensagem: MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel,
      };
  }
}

function mensagemNaFilaLi(acao: AcaoDeStatusLi, modo: ModoLi): string {
  if (modo !== MODO_LI.on) return MENSAGEM_INICIO_ANUNCIO_LI.simulacaoNaFila;
  return acao === ACAO_ANUNCIO_LI.pausar
    ? MENSAGEM_INICIO_ANUNCIO_LI.pausaNaFila
    : MENSAGEM_INICIO_ANUNCIO_LI.reativacaoNaFila;
}
