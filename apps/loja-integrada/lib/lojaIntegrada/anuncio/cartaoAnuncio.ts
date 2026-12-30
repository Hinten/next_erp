/**
 * What the listing card shows of one main product in one store (master plan step 11). Firestore only
 * and never cached: the card shows what a click would decide on. No write, no store call, no
 * credential read.
 *
 * The reads: the conta, the listing document and ONE read of the family (the main product, then its
 * variations); then every member's links, the main product's description and its size chart.
 *
 * Each stored field is read on its own, so one that does not read never hides the others: the Pausar
 * button lives on this card. A document no click can decide on says so in place of its own code and
 * sentence, and one stored under another key shows nothing of its own.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_ILEGIVEL_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  type RespostaAnuncioLi,
  anuncioLojaIntegradaSchema,
  fichaInicialLi,
  paiDoProdutoErp,
  respostaAnuncioLiSchema,
  vinculoPublicadoLi,
} from '@delfrance/schemas';
import { z } from 'zod';

import { lerContaLojaIntegrada } from '../core/leituraDaConta';
import {
  type AmbienteLi,
  FLUXO_LI,
  MODO_LI,
  chaveDaFamiliaLi,
  fluxoAbertoATodosLi,
  lerValvula,
} from '../core/valvulas';
import { emParaleloLi, lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { crencasDoAnuncioLi } from './decidirPasso';
import {
  lerDescricaoErpLi,
  lerFotosDaFamiliaLi,
  lerTabelaDaDescricaoLi,
  modoDoEnviarLi,
  quantasFotosLi,
} from './entradaEnviar';
import {
  type LeituraAnuncioLi,
  cabecalhoDoInicioLi,
  emAndamentoAnuncioLi,
  fichaGuardadaLi,
  lerAnuncioLi,
} from './estadoAnuncio';
import type { RespostaInicioStatusLi } from './inicioStatus';

/** How many variations' links are read at once. */
export const CONCORRENCIA_VINCULOS_CARTAO_LI = 10;

const F = anuncioLojaIntegradaSchema.shape;

/** What the card takes of the listing document, each field on its own: absent or unreadable ⇒ its fallback. */
const guardadoNoCartaoLiSchema = z.object({
  estado: F.estado.nullable().catch(null),
  acao: F.acao.nullable().catch(null),
  codigo: F.codigo.catch(null),
  codigoDe: F.codigoDe.catch(null),
  mensagem: F.mensagem.catch(null),
  problemas: F.problemas.catch([]),
  avisos: F.avisos.catch([]),
  membros: F.membros.catch([]),
  pausado: F.pausado.catch(false),
  url: F.url.catch(null),
  urlDe: F.urlDe.catch(null),
  atualizadoEm: F.atualizadoEm.catch(null),
  fichaEnviadaEm: F.fichaEnviadaEm.catch(null),
  intencao: F.intencao.catch(null),
  /** `null`: it does not read, so nobody knows whether the main product is still hidden. */
  ocultos: F.ocultos.nullable().catch(null),
});

/** All a running job is told by: with either of them unreadable, none is shown running. */
const andamentoNoCartaoLiSchema = anuncioLojaIntegradaSchema.pick({
  estado: true,
  atualizadoEm: true,
});

/** The code of a document no click can decide on: the answer every button of the card would get. */
const ILEGIVEL = CODIGO_ANUNCIO_ILEGIVEL_LI satisfies RespostaInicioStatusLi['kind'];

export type LeituraDoCartaoLi =
  | { readonly kind: 'cartao'; readonly resposta: RespostaAnuncioLi }
  | { readonly kind: 'conta-ausente' }
  | { readonly kind: 'produto-ausente' }
  | { readonly kind: 'nao-e-raiz' };

export async function lerCartaoAnuncioLi(
  db: Firestore,
  e: { readonly contaId: string; readonly produtoId: string },
  deps: { readonly agoraMs: () => number; readonly ambiente: AmbienteLi },
): Promise<LeituraDoCartaoLi> {
  const { contaId, produtoId } = e;
  const [conta, lida, familia] = await Promise.all([
    lerContaLojaIntegrada(db, contaId),
    lerAnuncioLi(db, contaId, produtoId),
    lerFotosDaFamiliaLi(db, produtoId),
  ]);
  if (conta === null) return { kind: 'conta-ausente' };
  if (familia === null) return { kind: 'produto-ausente' };
  const { raiz, filhos } = familia;
  if (paiDoProdutoErp(raiz, produtoId) !== null) return { kind: 'nao-e-raiz' };

  const [linksDaRaiz, vinculosDosFilhos, descricaoErp, tabela] = await Promise.all([
    lerVinculosDoProdutoLi(db, produtoId),
    emParaleloLi(filhos, CONCORRENCIA_VINCULOS_CARTAO_LI, async ({ id }) =>
      vinculoNoCartaoLi(contaId, id, await lerVinculosDoProdutoLi(db, id)),
    ),
    lerDescricaoErpLi(db, produtoId),
    lerTabelaDaDescricaoLi(db, raiz),
  ]);
  const daRaiz = vinculoNoCartaoLi(contaId, produtoId, linksDaRaiz);
  const vinculos = [daRaiz, ...vinculosDosFilhos];
  const vinculada = daRaiz.idLi !== null;

  const ilegivel = cabecalhoDoInicioLi(lida) === 'ilegivel';
  const leitura = daMesmaChaveLi(lida, e) ? lida : AUSENTE;
  const bruto = leitura.kind === 'ausente' ? {} : leitura.bruto;
  const { intencao, ocultos, membros, urlDe, ...guardado } = guardadoNoCartaoLiSchema.parse(bruto);
  const andamento = andamentoNoCartaoLiSchema.safeParse(bruto);
  const emAndamento = andamento.success && emAndamentoAnuncioLi(andamento.data, deps.agoraMs());

  const primeiraTerminada =
    vinculada &&
    ocultos !== null &&
    !crencasDoAnuncioLi(contaId, { produtoId, membros: [], ocultos }, linksDaRaiz).raizOculta;
  // Once its product is linked, whether that create landed is answered.
  const incerta =
    intencao !== null &&
    !emAndamento &&
    !vinculos.some((v) => v.produtoId === intencao.produtoId && v.idLi !== null);

  // A status job lists the main product alone and marks nothing.
  const enviando = emAndamento && guardado.acao === ACAO_ANUNCIO_LI.enviar;
  const progresso =
    enviando && membros.length > 0
      ? { feitos: membros.filter((m) => m.feito).length, total: membros.length }
      : null;

  const { guardada, guardadaEm } = fichaGuardadaLi(leitura);
  const ehUsado = typeof raiz.ehUsado === 'boolean' ? raiz.ehUsado : null;
  const valvula = lerValvula(FLUXO_LI.anuncio, deps.ambiente);
  const resposta: RespostaAnuncioLi = {
    ...guardado,
    ...(ilegivel
      ? { codigo: ILEGIVEL, codigoDe: null, mensagem: MENSAGEM_INICIO_ANUNCIO_LI.documentoIlegivel }
      : {}),
    modo: modoDoEnviarLi(deps.ambiente, contaId, produtoId),
    chaveCanario:
      valvula.modo === MODO_LI.off || fluxoAbertoATodosLi(valvula)
        ? null
        : chaveDaFamiliaLi({ contaId, familia: produtoId }),
    emAndamento,
    progresso,
    primeiraTerminada,
    skuIncerto: incerta ? intencao.sku : null,
    ficha: guardada ?? fichaInicialLi({ contaId, links: linksDaRaiz, ehUsado }),
    fichaEm: guardadaEm,
    // Another store product's address after an unlink: never this one's.
    url: vinculada && urlDe === daRaiz.idLi ? guardado.url : null,
    vinculos,
    fotosErp: quantasFotosLi(familia),
    descricaoErp,
    tabela: { tipo: tabela.tipo, texto: tabela.tipo === 'tabela' ? tabela.texto : null },
  };
  // The parse drops what a note was built from: its `caso` and its `itens` stay here.
  return { kind: 'cartao', resposta: respostaAnuncioLiSchema.parse(resposta) };
}

const AUSENTE: LeituraAnuncioLi = { kind: 'ausente' };

/** The document names this conta and this produto, whether the rest of it reads or not. */
function daMesmaChaveLi(
  l: LeituraAnuncioLi,
  e: { readonly contaId: string; readonly produtoId: string },
): boolean {
  if (l.kind !== 'ilegivel') return true;
  return l.bruto.contaId === e.contaId && l.bruto.produtoId === e.produtoId;
}

/** One member's link to this conta, as the card lists it. */
function vinculoNoCartaoLi(
  contaId: string,
  produtoId: string,
  links: readonly unknown[],
): RespostaAnuncioLi['vinculos'][number] {
  const v = vinculoPublicadoLi(contaId, links);
  return v.tipo === 'vinculado'
    ? { produtoId, tipo: v.tipo, idLi: v.idLi, removido: v.removido }
    : { produtoId, tipo: v.tipo, idLi: null, removido: false };
}
