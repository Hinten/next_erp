/**
 * The listing job's two avisos (master plan step 11), one row each per conta and ROOT produto,
 * clocked by the ms the ending dispatch read: an Enviar's failures on `lojaIntegradaAnuncio`, a
 * Pausar's or a Reativar's on `lojaIntegradaAnuncioStatus`. A Pausar or a Reativar never reads or
 * writes the Enviar's row.
 *
 * | Job end | Enviar row | Status row |
 * |---|---|---|
 * | `erro`, Enviar | raise | — |
 * | `concluido`, Enviar | resolve, if open | then resolve, if open |
 * | `erro`, Pausar/Reativar | — | raise; an open row holding a lost value, or whose params do not read, is raised again as it stands, `critico` (the newer failure is on the card only) |
 * | `concluido`, Pausar/Reativar | — | resolve, if open and it lost nothing |
 * | `simulado` | — | — |
 *
 * ⚠️ Residuals. An Enviar's close that fails on the Enviar row leaves the status row open until a
 * later end closes it (the table says which). Each write decides on the read just before it, so
 * two dispatches of one job that overlap (a takeover) can raise again, with its old text, a status
 * row an Enviar just closed, and can overwrite (a status failure) or close (a status success) a
 * loss written a moment earlier.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { avisoCollection } from '@delfrance/data/admin/collections';
import {
  type EscreverAvisoDeps,
  type PlanoAviso,
  escreverAviso,
  resolverAviso,
} from '@delfrance/data/admin/avisos';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  CANAL_AVISO,
  CODIGO_ANUNCIO_LI,
  type CodigoAnuncioLi,
  ESTADO_ANUNCIO_LI,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  avisoAnuncioDeStatusLi,
  chaveDeAviso,
} from '@delfrance/schemas';

import { type AvisoDepsLi, agoraUsDe, relogioDoAnuncioUs } from '../avisos/avisos';
import { avisoAbertoLi } from '../preco/avisosDoPedidoPrecoLi';
import { type ErroDoFimLi, type FimAnuncioLi, mensagemDoErroLi } from './estadoAnuncio';

export const MOTIVO_RESOLUCAO_ANUNCIO_LI = 'anuncio-concluido';

/** The codes whose row is `critico`: something may exist in the store, or was lost. */
const CRITICOS: ReadonlySet<CodigoAnuncioLi> = new Set([
  CODIGO_ANUNCIO_LI.criacaoIncerta,
  CODIGO_ANUNCIO_LI.dadoPerdido,
]);

/** The two rows, in the order an Enviar that ends well closes them. */
const LINHAS_DO_ANUNCIO_LI = [
  TIPO_AVISO.lojaIntegradaAnuncio,
  TIPO_AVISO.lojaIntegradaAnuncioStatus,
] as const;

type LinhaDoAnuncioLi = (typeof LINHAS_DO_ANUNCIO_LI)[number];

export interface FimParaAvisoLi {
  readonly contaId: string;
  /** The conta's name when its context opened, else its id. */
  readonly loja: string;
  readonly produtoId: string;
  readonly acao: AcaoAnuncioLi;
  readonly fim: FimAnuncioLi;
  /** When the ending dispatch read the clock, in ms: the aviso's event clock. */
  readonly agoraMs: number;
}

/** `mantido`: the status row raised again as it stands. */
export type DesfechoAvisoAnuncioLi = 'levantado' | 'resolvido' | 'mantido' | 'nada';

function chaveDaLinha(tipo: LinhaDoAnuncioLi, contaId: string, produtoId: string): string {
  return chaveDeAviso({ tipo, conta: contaId, entidade: produtoId });
}

/** The Enviar's row. */
export function chaveDoAvisoAnuncioLi(contaId: string, produtoId: string): string {
  return chaveDaLinha(TIPO_AVISO.lojaIntegradaAnuncio, contaId, produtoId);
}

/** The Pausar's and the Reativar's row. */
export function chaveDoAvisoStatusAnuncioLi(contaId: string, produtoId: string): string {
  return chaveDaLinha(TIPO_AVISO.lojaIntegradaAnuncioStatus, contaId, produtoId);
}

function base(e: FimParaAvisoLi, tipo: LinhaDoAnuncioLi) {
  return {
    tipo,
    conta: e.contaId,
    entidade: e.produtoId,
    canal: CANAL_AVISO.lojaIntegrada,
    urlInterna: { rota: ROTAS_AVISO.produto.build(e.produtoId), campo: null },
  } satisfies Partial<PlanoAviso>;
}

function escrita(e: FimParaAvisoLi, deps: Omit<AvisoDepsLi, 'nowMs'>): EscreverAvisoDeps {
  return {
    increment: deps.increment,
    agoraUs: agoraUsDe({ nowMs: e.agoraMs }),
    logger: deps.logger,
  };
}

/** The row when it is open, else `undefined`. */
async function linhaAberta(
  db: Firestore,
  e: FimParaAvisoLi,
  tipo: LinhaDoAnuncioLi,
): Promise<Readonly<Record<string, unknown>> | undefined> {
  const snap = await avisoCollection
    .docRef(db, {}, chaveDaLinha(tipo, e.contaId, e.produtoId))
    .get();
  const dados: Readonly<Record<string, unknown>> | undefined = snap.exists
    ? snap.data()
    : undefined;
  return dados !== undefined && avisoAbertoLi(dados) ? dados : undefined;
}

/** The open status row reads and lost nothing: a Pausar or a Reativar may overwrite or close it. */
function deUmStatusSemPerda(dados: Readonly<Record<string, unknown>>): boolean {
  return avisoAnuncioDeStatusLi(Object.hasOwn(dados, 'params') ? dados.params : undefined);
}

async function levantar(
  db: Firestore,
  e: FimParaAvisoLi,
  tipo: LinhaDoAnuncioLi,
  fim: ErroDoFimLi,
  deps: Omit<AvisoDepsLi, 'nowMs'>,
): Promise<void> {
  await escreverAviso(
    db,
    {
      ...base(e, tipo),
      severidade: CRITICOS.has(fim.codigo) ? SEVERIDADE_AVISO.critico : SEVERIDADE_AVISO.atencao,
      params: {
        loja: e.loja,
        produto: e.produtoId,
        acao: e.acao,
        codigo: fim.codigo,
        mensagem: mensagemDoErroLi(e.acao, fim),
      },
      motivo: fim.codigo,
      relogioEvento: relogioDoAnuncioUs(e.agoraMs),
    },
    escrita(e, deps),
  );
}

async function fechar(db: Firestore, e: FimParaAvisoLi, tipo: LinhaDoAnuncioLi): Promise<boolean> {
  return resolverAviso(
    db,
    chaveDaLinha(tipo, e.contaId, e.produtoId),
    MOTIVO_RESOLUCAO_ANUNCIO_LI,
    { agoraUs: agoraUsDe({ nowMs: e.agoraMs }) },
    {
      ...base(e, tipo),
      severidade: SEVERIDADE_AVISO.atencao,
      params: { loja: e.loja, produto: e.produtoId, acao: e.acao },
      relogioEvento: relogioDoAnuncioUs(e.agoraMs),
    },
  );
}

/** Syncs the rows with how a job ended (the module header's table). */
export async function avisarFimDoAnuncioLi(
  db: Firestore,
  e: FimParaAvisoLi,
  deps: Omit<AvisoDepsLi, 'nowMs'>,
): Promise<DesfechoAvisoAnuncioLi> {
  if (e.fim.estado === ESTADO_ANUNCIO_LI.simulado) return 'nada';

  if (e.acao === ACAO_ANUNCIO_LI.enviar) {
    if (e.fim.estado === ESTADO_ANUNCIO_LI.erro) {
      await levantar(db, e, TIPO_AVISO.lojaIntegradaAnuncio, e.fim, deps);
      return 'levantado';
    }
    let resolvido = false;
    // One after the other: a failure closing the first row is thrown before the second is tried.
    for (const tipo of LINHAS_DO_ANUNCIO_LI) {
      if ((await linhaAberta(db, e, tipo)) !== undefined && (await fechar(db, e, tipo))) {
        resolvido = true;
      }
    }
    return resolvido ? 'resolvido' : 'nada';
  }

  const tipo = TIPO_AVISO.lojaIntegradaAnuncioStatus;
  const aberta = await linhaAberta(db, e, tipo);
  const guardada = aberta !== undefined && !deUmStatusSemPerda(aberta);
  if (e.fim.estado === ESTADO_ANUNCIO_LI.erro) {
    if (guardada) {
      // No `params`, no `motivo`: the write keeps the stored ones.
      await escreverAviso(
        db,
        {
          ...base(e, tipo),
          severidade: SEVERIDADE_AVISO.critico,
          relogioEvento: relogioDoAnuncioUs(e.agoraMs),
        },
        escrita(e, deps),
      );
      return 'mantido';
    }
    await levantar(db, e, tipo, e.fim, deps);
    return 'levantado';
  }
  if (aberta === undefined || guardada) return 'nada';
  return (await fechar(db, e, tipo)) ? 'resolvido' : 'nada';
}
