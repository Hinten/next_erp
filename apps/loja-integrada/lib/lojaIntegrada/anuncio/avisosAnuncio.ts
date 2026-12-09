/**
 * The aviso `lojaIntegradaAnuncio` (master plan step 11): one row per conta and ROOT produto, raised
 * when a listing job ends in `erro`, clocked by the ms the ending dispatch read.
 *
 * Who raised the open row is read from its own params (`acao`, `codigo`), so a Pausar or Reativar
 * never hides an Enviar's failure or a lost value:
 *
 * | Job end | Open row | Action |
 * |---|---|---|
 * | `erro`, any job | none, or a status job's that is not `dado-perdido` | raise |
 * | `erro`, Enviar | any | raise |
 * | `erro`, Pausar/Reativar | an Enviar's, any `dado-perdido`, or unreadable | keep (one WARN line) |
 * | `concluido`, Enviar | any | resolve |
 * | `concluido`, Pausar/Reativar | a status job's, not `dado-perdido` | resolve |
 * | `concluido`, Pausar/Reativar | anything else | keep |
 * | `simulado` | any | nothing |
 */
import type { Firestore } from 'firebase-admin/firestore';
import { avisoCollection } from '@delfrance/data/admin/collections';
import { type PlanoAviso, escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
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
  chaveDeAviso,
} from '@delfrance/schemas';

import { type AvisoDepsLi, agoraUsDe, relogioDoAnuncioUs } from '../avisos/avisos';
import { avisoAbertoLi } from '../preco/avisosDoPedidoPrecoLi';
import { type FimAnuncioLi, mensagemDoErroLi } from './estadoAnuncio';

export const MOTIVO_RESOLUCAO_ANUNCIO_LI = 'anuncio-concluido';

const LINHA_AVISO_ANUNCIO_LI = '[loja-integrada/anuncio] aviso-mantido';

/** The codes whose row is `critico`: something may exist in the store, or was lost. */
const CRITICOS: ReadonlySet<CodigoAnuncioLi> = new Set([
  CODIGO_ANUNCIO_LI.criacaoIncerta,
  CODIGO_ANUNCIO_LI.dadoPerdido,
]);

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

export type DesfechoAvisoAnuncioLi = 'levantado' | 'resolvido' | 'mantido' | 'nada';

export function chaveDoAvisoAnuncioLi(contaId: string, produtoId: string): string {
  return chaveDeAviso({
    tipo: TIPO_AVISO.lojaIntegradaAnuncio,
    conta: contaId,
    entidade: produtoId,
  });
}

function base(e: FimParaAvisoLi): Omit<PlanoAviso, 'relogioEvento'> {
  return {
    tipo: TIPO_AVISO.lojaIntegradaAnuncio,
    conta: e.contaId,
    entidade: e.produtoId,
    severidade: SEVERIDADE_AVISO.atencao,
    canal: CANAL_AVISO.lojaIntegrada,
    params: { loja: e.loja, produto: e.produtoId, acao: e.acao },
    urlInterna: { rota: ROTAS_AVISO.produto.build(e.produtoId), campo: null },
  };
}

/** A status job may touch the open row only when a status job raised it and nothing was lost. */
function deUmStatusSemPerda(dados: Readonly<Record<string, unknown>>): boolean {
  const params: unknown = Object.hasOwn(dados, 'params') ? dados.params : undefined;
  if (typeof params !== 'object' || params === null) return false;
  const acao: unknown = Reflect.get(params, 'acao');
  const codigo: unknown = Reflect.get(params, 'codigo');
  return (
    (acao === ACAO_ANUNCIO_LI.pausar || acao === ACAO_ANUNCIO_LI.reativar) &&
    typeof codigo === 'string' &&
    codigo !== CODIGO_ANUNCIO_LI.dadoPerdido
  );
}

/** Syncs the row with how a job ended (the module header's table). Runs BEFORE the end stamp. */
export async function avisarFimDoAnuncioLi(
  db: Firestore,
  e: FimParaAvisoLi,
  deps: Omit<AvisoDepsLi, 'nowMs'>,
): Promise<DesfechoAvisoAnuncioLi> {
  if (e.fim.estado === ESTADO_ANUNCIO_LI.simulado) return 'nada';
  const chave = chaveDoAvisoAnuncioLi(e.contaId, e.produtoId);
  const snap = await avisoCollection.docRef(db, {}, chave).get();
  const dados: Readonly<Record<string, unknown>> | undefined = snap.exists
    ? snap.data()
    : undefined;
  const aberto = avisoAbertoLi(dados);
  const status = e.acao !== ACAO_ANUNCIO_LI.enviar;
  const relogioEvento = relogioDoAnuncioUs(e.agoraMs);
  const statusPodeMexer = !aberto || (dados !== undefined && deUmStatusSemPerda(dados));

  if (e.fim.estado === ESTADO_ANUNCIO_LI.erro) {
    if (status && !statusPodeMexer) {
      const meta = {
        contaId: e.contaId,
        produtoId: e.produtoId,
        acao: e.acao,
        codigo: e.fim.codigo,
      };
      if (deps.logger === undefined) console.warn(LINHA_AVISO_ANUNCIO_LI, meta);
      else deps.logger.warn(LINHA_AVISO_ANUNCIO_LI, meta);
      return 'mantido';
    }
    const b = base(e);
    await escreverAviso(
      db,
      {
        ...b,
        severidade: CRITICOS.has(e.fim.codigo)
          ? SEVERIDADE_AVISO.critico
          : SEVERIDADE_AVISO.atencao,
        params: { ...b.params, codigo: e.fim.codigo, mensagem: mensagemDoErroLi(e.fim) },
        motivo: e.fim.codigo,
        relogioEvento,
      },
      { increment: deps.increment, agoraUs: agoraUsDe({ nowMs: e.agoraMs }), logger: deps.logger },
    );
    return 'levantado';
  }

  if (!aberto || (status && !statusPodeMexer)) return 'nada';
  const resolvido = await resolverAviso(
    db,
    chave,
    MOTIVO_RESOLUCAO_ANUNCIO_LI,
    { agoraUs: agoraUsDe({ nowMs: e.agoraMs }) },
    { ...base(e), relogioEvento },
  );
  return resolvido ? 'resolvido' : 'nada';
}
