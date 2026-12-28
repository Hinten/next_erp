/**
 * The guard in front of a republish that RE-CREATES the listing's variations.
 *
 * `init_tier_variation` on a live listing (the ERP has one option type more, or
 * less, than Shopee) replaces every model, with every price and stock in it. So
 * it never runs on a click alone:
 *
 * 1. the operator confirms a summary, and the confirmation carries that summary's
 *    {@link ResumoDaRecriacao.assinatura}. Another one means Shopee or the ERP
 *    changed since, and the publish asks again;
 * 2. the price rule is the price send's (`precos/decisaoPreco.ts`): a rise is
 *    free, a drop needs "Permitir baixar preços", and the change cap holds;
 * 3. a variation under the shop's minimum stock goes out AT the minimum, so the
 *    listing is PAUSED first and its real stock is sent before it sells again.
 *
 * {@link conferirDecisao} is asked twice with the same arguments: before the
 * first Shopee write, and again by the model leg on its own fresh reading.
 *
 * No clock, no environment, no Firestore: the cap arrives as data.
 */
import { createHash } from 'node:crypto';

import { centavosDeReais } from '@delfrance/core/money';
import {
  SHOPEE_ERROR_KIND,
  ShopeeApiError,
  ShopeeApiPartialError,
  ShopeeConfigError,
  ShopeeError,
  shopeeUpdateStockSchema,
  type ShopeeClient,
  type ShopeeModel,
  type ShopeeUpdateStockRequest,
  type ShopeeUpdateStockResponse,
} from '@delfrance/integrations-shopee';
import {
  CODIGO_RECRIAR_VARIACOES_SHOPEE,
  MOTIVO_RECRIACAO_SHOPEE,
  PRECO_NA_RECRIACAO_SHOPEE,
  SHOPEE_ITEM_STATUS,
  type MotivoRecriacaoShopee,
  type PrecoNaRecriacaoShopee,
  type RespostaRecriarVariacoesShopee,
} from '@delfrance/schemas';

import { ehParcialDeclarado } from '../estoque/parcialEstoque';
import type { LimitesDeVariacaoPreco } from '../precos/constantesPreco';
import { variacaoSuspeitaDePreco } from '../precos/decisaoPreco';
import { precoAnteriorDe } from '../precos/leituraPreco';
import {
  ETAPA_PUBLICACAO,
  MOTIVO_PROBLEMA_PUBLICACAO,
  MOTIVO_PUBLICACAO_BLOQUEADA,
  type ProblemaPublicacao,
  ShopeePublishBlockedError,
  ShopeePublishRejectedError,
  temProblemaDeBloqueio,
} from './errosPublicacao';
import { type EntradaDeModelos, entradaParaTiers } from './planoPublicacao';
import {
  type ArvoreVivaDoItem,
  type ModeloMontado,
  type PlanoDeModelos,
  type ResultadoMontarTiers,
  emPartesDeModelos,
  modelosVivosDe,
  montarTiers,
  problemaDeEstoqueMinimo,
  problemaDoTetoDeModelos,
  reconciliarModelos,
  tiersVivosDe,
} from './tiersPublicacao';

/* -------------------------------------------------------------------------- */
/*                                 The decision                               */
/* -------------------------------------------------------------------------- */

/** What the tier/model leg will do against ONE reading of the listing. */
export interface DecisaoDeModelos {
  readonly entrada: EntradaDeModelos;
  readonly viva: ArvoreVivaDoItem | null;
  readonly montagem: ResultadoMontarTiers;
  readonly plano: PlanoDeModelos;
  /** Live variations exist and every one of them would be replaced. */
  readonly recria: boolean;
  /** A model about to be SENT has less stock than the shop's minimum. */
  readonly faltaEstoque: boolean;
}

/**
 * Both pure mappers against one reading.
 *
 * @throws ShopeePublishBlockedError when the tiers cannot be authored, or the
 *   listing would pass the models an item may have.
 */
export function decidirModelos(
  entrada: EntradaDeModelos,
  viva: ArvoreVivaDoItem | null,
  itemId: number,
): DecisaoDeModelos {
  const recusar = (problemas: ResultadoMontarTiers['problemas']): void => {
    if (temProblemaDeBloqueio(problemas)) {
      throw new ShopeePublishBlockedError({ produtoId: entrada.produtoPaiId, itemId, problemas });
    }
  };

  const montagem = montarTiers({
    ...entradaParaTiers(entrada),
    viva,
    adiarEstoqueMinimo: viva !== null,
  });
  recusar(montagem.problemas);
  const plano = reconciliarModelos({
    montados: montagem.modelos,
    armazenados: entrada.armazenados,
    viva,
    profundidadeNossa: montagem.tiers.length,
    tiers: montagem.tiers,
  });
  const teto = problemaDoTetoDeModelos(plano);
  if (teto !== null) recusar([teto]);

  return {
    entrada,
    viva,
    montagem,
    plano,
    recria: plano.acao === 'init' && modelosVivosDe(viva).length > 0,
    faltaEstoque: plano.novos.some((m) => m.estoqueReal !== undefined),
  };
}

/* -------------------------------------------------------------------------- */
/*                               The confirmation                             */
/* -------------------------------------------------------------------------- */

/** What the operator allowed, and the price cap in force. */
export interface AutorizacaoDeRecriacao {
  /** The `assinatura` of the summary they confirmed; `null` = none. */
  readonly assinatura: string | null;
  /** "Permitir baixar preços". */
  readonly baixarPreco: boolean;
  /** Read at the composition root (`limitesDeVariacaoPreco()`), never here. */
  readonly limites: LimitesDeVariacaoPreco;
}

/** Nothing was confirmed: a re-creation is only ever described. */
export const SEM_AUTORIZACAO_DE_RECRIACAO: AutorizacaoDeRecriacao = {
  assinatura: null,
  baixarPreco: false,
  limites: { maxAltaPct: null, maxQuedaPct: null },
};

/** What one publish knows about replacing models. */
export interface ControleDeRecriacao {
  readonly autorizacao: AutorizacaoDeRecriacao;
  /** `item_status` read before the first write; `null` = not read, or unreadable. */
  readonly statusAntes: string | null;
  /**
   * The listing is off sale AND variations may hold stock they do not have: from
   * here on, a failure has to tell the operator. {@link tirarDaVenda} sets it.
   */
  pausado: boolean;
  /** The pause was sent and nobody knows whether it took: `pausado`, said as «pode ter». */
  pausaIncerta?: boolean;
}

export type ResumoDaRecriacao = Omit<RespostaRecriarVariacoesShopee, 'code' | 'motivo'>;

/** The re-creation is waiting for the operator. The route's 409. */
export class RecriacaoNaoConfirmadaError extends Error {
  readonly code = CODIGO_RECRIAR_VARIACOES_SHOPEE;
  readonly produtoId: string;
  readonly itemId: number;
  readonly motivo: MotivoRecriacaoShopee;
  readonly resumo: ResumoDaRecriacao;

  constructor(init: {
    readonly produtoId: string;
    readonly itemId: number;
    readonly motivo: MotivoRecriacaoShopee;
    readonly resumo: ResumoDaRecriacao;
  }) {
    super(
      'Esta atualização recria as variações do anúncio na Shopee e precisa da sua confirmação. ' +
        'Nenhuma variação foi alterada.',
    );
    this.name = 'RecriacaoNaoConfirmadaError';
    this.produtoId = init.produtoId;
    this.itemId = init.itemId;
    this.motivo = init.motivo;
    this.resumo = init.resumo;
  }
}

/**
 * May this decision run? Answers by returning; every "no" is a throw.
 *
 * @throws RecriacaoNaoConfirmadaError when live variations would be replaced and
 *   the operator has not allowed exactly this.
 * @throws ShopeePublishBlockedError when a live variation cannot be told apart
 *   from a new one, or a sold-out variation would be ADDED to a listing on sale.
 */
export function conferirDecisao(
  decisao: DecisaoDeModelos,
  controle: ControleDeRecriacao,
  itemId: number,
): void {
  if (decisao.recria) {
    exigirConfirmacao(decisao, controle, itemId);
    return;
  }
  // Nothing is re-created, so nobody was asked: a sold-out variation may only
  // join a listing that is not selling.
  if (!decisao.faltaEstoque || estaPausado(controle)) return;
  const problemas = decisao.plano.novos.flatMap((m) =>
    m.estoqueReal === undefined
      ? []
      : [problemaDeEstoqueMinimo(m.produtoId, m.estoqueReal, decisao.entrada.bandaDeEstoque)],
  );
  if (temProblemaDeBloqueio(problemas)) {
    throw new ShopeePublishBlockedError({
      produtoId: decisao.entrada.produtoPaiId,
      itemId,
      problemas,
    });
  }
}

function exigirConfirmacao(
  decisao: DecisaoDeModelos,
  controle: ControleDeRecriacao,
  itemId: number,
): void {
  const { autorizacao } = controle;
  const resumo = resumirRecriacao(decisao, controle, itemId);
  const motivo = motivoDaRecusa(resumo, autorizacao);
  if (motivo === null) return;
  throw new RecriacaoNaoConfirmadaError({
    produtoId: decisao.entrada.produtoPaiId,
    itemId,
    motivo,
    resumo,
  });
}

function motivoDaRecusa(
  resumo: ResumoDaRecriacao,
  autorizacao: AutorizacaoDeRecriacao,
): MotivoRecriacaoShopee | null {
  if (autorizacao.assinatura === null) return MOTIVO_RECRIACAO_SHOPEE.confirmar;
  if (autorizacao.assinatura !== resumo.assinatura) return MOTIVO_RECRIACAO_SHOPEE.mudou;
  const precos = resumo.variacoes.map((v) => v.preco);
  if (precos.includes(PRECO_NA_RECRIACAO_SHOPEE.bloqueado)) {
    return MOTIVO_RECRIACAO_SHOPEE.precoBloqueado;
  }
  if (precos.includes(PRECO_NA_RECRIACAO_SHOPEE.autorizar) && !autorizacao.baixarPreco) {
    return MOTIVO_RECRIACAO_SHOPEE.precoMenor;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*                                 The summary                                */
/* -------------------------------------------------------------------------- */

/** Shopee now → after, one row per variation. */
export function resumirRecriacao(
  decisao: DecisaoDeModelos,
  controle: ControleDeRecriacao,
  itemId: number,
): ResumoDaRecriacao {
  const { viva, montagem, entrada, faltaEstoque } = decisao;
  const { limites } = controle.autorizacao;
  const vivos = modelosVivosDe(viva);
  const pares = parearVariacoes(decisao, itemId);

  const tiersVivos = tiersVivosDe(viva);
  const nomeVivo = (modelo: ShopeeModel): string =>
    tiersVivos
      .map((t) => t.opcoes.find((o) => o.indice === modelo.tier_index[t.indice])?.nome ?? '?')
      .join(' / ');
  const nomeNovo = (modelo: ModeloMontado): string =>
    montagem.tiers
      .map((t, i) => t.opcoes[modelo.tier_index[i] ?? -1]?.variation_option_name ?? '?')
      .join(' / ');

  const antesDe = (m: ShopeeModel) => ({
    nome: nomeVivo(m),
    preco: precoAnteriorDe(m.price_info?.[0]),
    estoque: m.stock_info_v2?.summary_info?.total_available_stock ?? null,
  });

  const mantidasOuNovas = montagem.modelos.map((novo) => {
    const vivo = pares.get(novo) ?? null;
    const antes = vivo === null ? null : antesDe(vivo);
    return {
      produtoId: novo.produtoId,
      antes,
      depois: {
        nome: nomeNovo(novo),
        preco: novo.original_price,
        estoque: novo.estoqueReal ?? novo.seller_stock[0]?.stock ?? null,
      },
      preco:
        antes === null
          ? PRECO_NA_RECRIACAO_SHOPEE.livre
          : precoNaRecriacao(novo.original_price, antes.preco, limites),
    };
  });
  const pareados = new Set([...pares.values()].map((m) => m.model_id));
  const removidas = vivos
    .filter((m) => !pareados.has(m.model_id))
    .map((m) => ({
      produtoId: null,
      antes: antesDe(m),
      depois: null,
      preco: PRECO_NA_RECRIACAO_SHOPEE.livre,
    }));

  return {
    assinatura: assinar(decisao),
    tiersAntes: tiersVivos.map((t) => t.nome),
    tiersDepois: montagem.tiers.map(
      (t) => t.variation_name ?? entrada.grupos.find((g) => g.grupoId === t.grupoId)?.nome ?? '?',
    ),
    pausaDuranteATroca: faltaEstoque && !estaPausado(controle),
    maxQuedaPct: limites.maxQuedaPct,
    variacoes: [...mantidasOuNovas, ...removidas],
  };
}

/**
 * The live model each of OUR variations replaces: by the stored link, then by an
 * equal SKU only ONE variation holds on each side.
 *
 * ⚠️ Nothing is guessed past that. When both sides still have a variation left
 * over, an old price could hide behind a "new" row and skip the drop rule, so the
 * publish is refused until an import links them.
 */
function parearVariacoes(
  decisao: DecisaoDeModelos,
  itemId: number,
): ReadonlyMap<ModeloMontado, ShopeeModel> {
  const { entrada, viva, montagem } = decisao;
  const vivos = new Set(modelosVivosDe(viva));
  const novos = new Set(montagem.modelos);
  const pares = new Map<ModeloMontado, ShopeeModel>();
  const parear = (novo: ModeloMontado, candidatos: readonly ShopeeModel[]): void => {
    const [vivo] = candidatos;
    if (vivo === undefined || candidatos.length > 1) return;
    pares.set(novo, vivo);
    novos.delete(novo);
    vivos.delete(vivo);
  };

  for (const novo of [...novos]) {
    const ids = entrada.armazenados
      .filter((a) => a.produtoId === novo.produtoId)
      .map((a) => a.modelId);
    parear(
      novo,
      [...vivos].filter((m) => ids.includes(m.model_id)),
    );
  }
  for (const novo of [...novos]) {
    const sku = novo.model_sku;
    if (sku === undefined || [...novos].filter((m) => m.model_sku === sku).length > 1) continue;
    parear(
      novo,
      [...vivos].filter((m) => m.model_sku === sku),
    );
  }

  if (vivos.size > 0 && (novos.size > 0 || montagem.modelos.length === 0)) {
    throw new ShopeePublishBlockedError({
      produtoId: entrada.produtoPaiId,
      itemId,
      problemas: [
        {
          campo: 'model',
          motivo: MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
          mensagem:
            `Esta atualização recria as variações do anúncio, mas ${String(vivos.size)} ` +
            'variação(ões) da Shopee não têm par no ERP, nem pelo vínculo nem pelo SKU. ' +
            'Importe o anúncio para vinculá-las e republique.',
        },
      ],
    });
  }
  return pares;
}

/** The price send's rule. An unreadable current price needs the tick, as it does there. */
function precoNaRecriacao(
  depois: number,
  antes: number | null,
  limites: LimitesDeVariacaoPreco,
): PrecoNaRecriacaoShopee {
  if (antes === null) return PRECO_NA_RECRIACAO_SHOPEE.autorizar;
  if (variacaoSuspeitaDePreco(depois, antes, limites)) return PRECO_NA_RECRIACAO_SHOPEE.bloqueado;
  return centavosDeReais(depois) < centavosDeReais(antes)
    ? PRECO_NA_RECRIACAO_SHOPEE.autorizar
    : PRECO_NA_RECRIACAO_SHOPEE.livre;
}

/**
 * What the operator is agreeing to: the live variations and their prices, and the
 * new ones and theirs. Sorted, because neither side promises an order. Stock is
 * left out on purpose: every sale moves it.
 */
function assinar({ viva, montagem }: DecisaoDeModelos): string {
  const porTexto = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const antes = modelosVivosDe(viva)
    .map((m) => JSON.stringify([m.model_id, m.tier_index, precoAnteriorDe(m.price_info?.[0])]))
    .sort(porTexto);
  const depois = montagem.modelos
    .map((m) => JSON.stringify([m.produtoId, m.tier_index, m.original_price]))
    .sort(porTexto);
  const opcoes = montagem.tiers.map((t) => [
    t.variation_id,
    t.variation_name,
    t.opcoes.map((o) => [o.variation_option_id, o.variation_option_name]),
  ]);
  return createHash('sha256')
    .update(JSON.stringify([antes, depois, opcoes]), 'utf8')
    .digest('hex');
}

/* -------------------------------------------------------------------------- */
/*                        Pause, and the real stock after                     */
/* -------------------------------------------------------------------------- */

/** `true` ⇔ the listing was read as paused before this publish, or this publish paused it. */
function estaPausado(controle: ControleDeRecriacao): boolean {
  return controle.pausado || controle.statusAntes === SHOPEE_ITEM_STATUS.unlist;
}

/**
 * Did the pause fail WITHOUT an answer about the listing? A lost or unreadable
 * reply, or Shopee's own server error: the listing may be off sale all the same.
 * Any other answer is a refusal, and our own config error never sent anything.
 */
function pausaSemResposta(err: unknown): boolean {
  if (err instanceof ShopeeApiError) return err.kind === SHOPEE_ERROR_KIND.transient;
  return err instanceof ShopeeError && !(err instanceof ShopeeConfigError);
}

/**
 * Make sure the listing is off sale before a sold-out variation goes out at the
 * shop's minimum. A refusal stops the publish with the old variations intact.
 *
 * ⚠️ An unknown outcome counts as paused. Told nothing, the operator republishes,
 * and that run reads the pause as their own: it never puts the listing back on
 * sale, and reports success.
 *
 * @returns how many calls it made: none when the listing already was paused.
 */
export async function tirarDaVenda(
  client: Pick<ShopeeClient, 'unlistItem'>,
  alvo: { readonly produtoId: string; readonly itemId: number },
  controle: ControleDeRecriacao,
): Promise<number> {
  if (estaPausado(controle)) {
    controle.pausado = true;
    return 0;
  }
  const { itemId } = alvo;
  let resposta: Awaited<ReturnType<ShopeeClient['unlistItem']>>;
  try {
    resposta = await client.unlistItem({ item_list: [{ item_id: itemId, unlist: true }] });
  } catch (err) {
    if (pausaSemResposta(err)) {
      controle.pausado = true;
      controle.pausaIncerta = true;
    }
    throw err;
  }
  const { response } = resposta;
  if (response.success_list.some((l) => l.item_id === itemId)) {
    controle.pausado = true;
    return 1;
  }
  const motivo = response.failure_list.find((l) => l.item_id === itemId)?.failed_reason ?? null;
  throw new ShopeePublishRejectedError({
    ...alvo,
    etapa: ETAPA_PUBLICACAO.pausa,
    shopeeCode: '',
    problemas: [
      {
        campo: null,
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.desconhecido,
        mensagem:
          'A Shopee não pausou o anúncio, então as variações não foram recriadas' +
          (motivo === null ? '.' : `: ${motivo}`),
      },
    ],
  });
}

/**
 * `update_stock`'s answer per variation, by either door: Shopee documents a
 * refusal that carries `failure_list` beside an error, and the client THROWS that
 * one. Any other error, or one whose body does not read, goes on as it came.
 */
async function estoquePorVariacao(
  client: Pick<ShopeeClient, 'updateStock'>,
  corpo: ShopeeUpdateStockRequest,
): Promise<{
  readonly response: ShopeeUpdateStockResponse['response'];
  readonly erro: ShopeeApiPartialError | null;
}> {
  try {
    const { response } = await client.updateStock(corpo);
    return { response, erro: null };
  } catch (err) {
    if (!(err instanceof ShopeeApiPartialError) || !ehParcialDeclarado(err)) throw err;
    const relido = shopeeUpdateStockSchema.safeParse(err.parsed);
    if (!relido.success) throw err;
    return { response: relido.data.response, erro: err };
  }
}

/**
 * Replace the minimum the sold-out variations were created with by what they
 * really have. ⚠️ Every one must come back in `success_list`: silence is not an
 * acceptance, and the listing is about to sell again.
 *
 * @returns how many calls it made.
 */
export async function enviarEstoqueReal(
  client: Pick<ShopeeClient, 'updateStock'>,
  alvo: { readonly produtoId: string; readonly itemId: number },
  estoques: readonly { readonly modelId: number; readonly estoque: number }[],
): Promise<number> {
  const partes = emPartesDeModelos(estoques);
  for (const parte of partes) {
    const { response, erro } = await estoquePorVariacao(client, {
      item_id: alvo.itemId,
      stock_list: parte.map((m) => ({
        model_id: m.modelId,
        seller_stock: [{ stock: m.estoque }],
      })),
    });
    const aceitos = new Set(response.success_list.map((l) => l.model_id));
    const recusas = new Map(response.failure_list.map((l) => [l.model_id, l.failed_reason]));
    const faltaram = parte.filter((m) => !aceitos.has(m.modelId) || recusas.has(m.modelId));
    if (faltaram.length === 0) {
      // An error that names no variation is still an error.
      if (erro !== null) throw erro;
      continue;
    }
    throw new ShopeePublishRejectedError({
      ...alvo,
      etapa: ETAPA_PUBLICACAO.updateStock,
      shopeeCode: erro?.code ?? '',
      problemas: faltaram.map((m) => ({
        campo: 'seller_stock',
        motivo: MOTIVO_PROBLEMA_PUBLICACAO.desconhecido,
        mensagem:
          `A Shopee não aceitou o estoque ${String(m.estoque)} da variação ${String(m.modelId)}` +
          `: ${recusas.get(m.modelId) ?? 'sem motivo na resposta'}`,
      })),
    });
  }
  return partes.length;
}

const PROBLEMA_ANUNCIO_PAUSADO: ProblemaPublicacao = {
  campo: 'item_status',
  motivo: MOTIVO_PROBLEMA_PUBLICACAO.anuncioPausado,
  mensagem:
    'O anúncio ficou PAUSADO na Shopee, para não vender variações sem estoque. Republique para ' +
    'tentar de novo e, antes de reativá-lo, use "Enviar estoque".',
};

const PROBLEMA_PAUSA_INCERTA: ProblemaPublicacao = {
  campo: 'item_status',
  motivo: MOTIVO_PROBLEMA_PUBLICACAO.anuncioPausado,
  mensagem:
    'O anúncio PODE ter ficado pausado na Shopee: ela não confirmou a pausa, e as variações não ' +
    'foram trocadas. Confira o anúncio lá e republique. Se ele estiver pausado, reative-o depois: ' +
    'a republicação não faz isso.',
};

/** Joins the problems of any failure that leaves, or may leave, the listing off sale. */
export function problemasDaPausa(controle: ControleDeRecriacao): readonly ProblemaPublicacao[] {
  if (!controle.pausado) return [];
  return [controle.pausaIncerta === true ? PROBLEMA_PAUSA_INCERTA : PROBLEMA_ANUNCIO_PAUSADO];
}
