/**
 * The publish PLAN as data (step 11, P2 §7) — one graph in, one derivation out.
 *
 * PURE: no Firestore, no Shopee call, no clock, no environment. It calls the
 * wave-4 mappers (`montarAnuncio`, `construirLogistica`, `montarTaxInfo`,
 * `montarTiers`, `reconciliarModelos`), concatenates their refusals and derives
 * {@link PlanoPublicacao.passos} — the step list the CLI's dry run prints AND
 * the one `publicarAnuncio.test.ts` asserts the applier executed. One
 * derivation, two readers: a hand-listed second copy is how a dry run starts
 * lying about what the publisher does.
 *
 * ## ⚠️ The photos are resolved BEFORE the plan exists, not after
 *
 * P2 §8.3 draws the upload as step 1 of `aplicar`, i.e. AFTER planning, and its
 * `PlanoPublicacao.fotos` carries the split (`reutilizadas` vs `aEnviar`) as two
 * lists. That shape cannot be built against the frozen resolver seam: the
 * resolver reads the `arquivos.externalIds` cache INSIDE its own async
 * `resolver()` (C7/C16), so nothing pure can know which pictures are cache hits;
 * and `montarAnuncio` needs the real `image_id[]` to build a body at all — an
 * empty list is `sem-fotos`, a refusal. So the order is inverted here: the
 * caller resolves the pictures, then plans, then applies.
 *
 * Two consequences a caller must know, both recorded rather than commented away:
 *
 *  1. A BLOCKED plan may already have paid for its uploads. That cost is paid
 *     ONCE — every `image_id` lands in `arquivos.externalIds` and the next
 *     publish reuses it — so it buys the operator a body that names every
 *     refusal instead of one that stops at "no pictures".
 *  2. {@link PassoPublicacao} spells the photo step `enviadas`, not the design's
 *     `aEnviar`. By the time the plan exists they are sent; a field named for
 *     the future would be a name denying what the value means.
 *
 * ## ⚠️ `plano.modelos` is PROVISIONAL on the update path
 *
 * `get_model_list` is deliberately NOT read while preparing (§2.8): a stale live
 * tree in the plan is the omission-deletes defect — `update_tier_variation` is a
 * FULL-LIST replace and a model missing from the list loses its mapping. So the
 * plan reconciles against `viva: null`, which is exact on a CREATE and a
 * PLACEHOLDER on an update, and `modelosPublicacao.ts` re-derives both mappers
 * against the FRESH reading before it sends anything. That is why
 * {@link PlanoPublicacao.modelosEntrada} exists: the applier re-runs the pure
 * pair from the same inputs rather than sending the plan's view.
 *
 * ## ⚠️ The size-chart photo is resolved before the plan too (step 18)
 *
 * The same inversion, for the same reason: `size_chart_info.size_chart` is an
 * `image_id`, so the tabela's first photo is uploaded by the I/O half
 * (`resolverFotosDaPublicacao`, {@link FotosResolvidas.tabelaDeMedidas}) and
 * the plan only READS the outcome. When the decision says `foto` and no id
 * arrived, the plan carries {@link PlanoPublicacao.recusaTabelaDeMedidas} and
 * stops at the photo step: Lucas's Q1c makes that a REFUSAL of the publish
 * (422 on `size_chart_info`), never a listing published without its chart.
 * It is NOT one of {@link PlanoPublicacao.problemas}: its motivo,
 * `tabela-de-medidas-foto-recusada`, is wire-only (an upload is a Shopee call),
 * and a pre-write refusal may carry only the blocked vocabulary.
 */
import {
  type ShopeeItemStatusWritable,
  type ShopeeLogisticsChannel,
  SHOPEE_ITEM_STATUS_WRITABLE,
} from '@delfrance/integrations-shopee';
import { ESTADO_ANUNCIO_SHOPEE } from '@delfrance/schemas';

import type { AtributosProjetados } from '../taxonomia/dto';
import type { VerdictoFolha } from '../taxonomia/categorias';
import type { LimitesDeItemLidos } from '../taxonomia/limites';
import { ESPERA_APOS_ADD_ITEM_MS, RELIST_PRIMEIRO } from './constantesAnuncio';
import {
  type ProblemaDeBloqueio,
  type ProblemaPublicacao,
  limitarMensagemProblema,
  MOTIVO_PROBLEMA_PUBLICACAO,
  MOTIVO_PUBLICACAO_BLOQUEADA,
} from './errosPublicacao';
import {
  type FalhaDeFotoPublicacao,
  type ResolvedorDeImagensShopee,
  type ResultadoFotosPublicacao,
  type ResumoFotosPublicacao,
  MOTIVO_FOTO_PUBLICACAO,
} from './fotosPublicacao';
import type { ResultadoLeituraImposto } from './lerImpostoDoProduto';
import type { LeituraTabelaDeMedidasShopee } from './lerTabelaMedidasDoProduto';
import {
  MENSAGEM_TABELA_MEDIDAS_FOTO_NAO_ENVIADA,
  MENSAGEM_TABELA_MEDIDAS_FOTO_RECUSADA,
} from './problemasPublicacao';
import { FONTE_TABELA_MEDIDAS } from './tabelaMedidasPublicacao';
import type { LinkDeVariacao } from './linkAnuncio';
import { type ResultadoLogistica, construirLogistica } from './logisticaPublicacao';
import {
  type ItemMontado,
  type LinkListagemLido,
  type ProdutoParaPublicar,
  dimensaoParaPublicar,
  montarAnuncio,
  pesoParaPublicar,
} from './montagemAnuncio';
import { type MotivoTaxInfoOmitido, montarTaxInfo } from './taxInfoPublicacao';
import {
  type ArgsMontarTiers,
  type BandaDeEstoque,
  type FilhoParaPublicar,
  type GrupoParaTier,
  type ModeloArmazenado,
  type PlanoDeModelos,
  type TierMontado,
  emPartesDeModelos,
  montarTiers,
  reconciliarModelos,
} from './tiersPublicacao';

/* -------------------------------------------------------------------------- */
/*                                   Inputs                                   */
/* -------------------------------------------------------------------------- */

/**
 * What `prepararPublicacao` hands the plan — the whole graph, read ONCE.
 *
 * ⚠️ **Declared here rather than in `publicarAnuncio.ts`**, which is written
 * after this file: the plan's input type belongs beside the plan, and a second
 * structural copy over there is exactly the two-declarations-one-shape drift the
 * app guide bans. `publicarAnuncio.ts` imports this name.
 *
 * Four fields beyond the reconciler's §2.8 listing, each forced by a wave-4
 * mapper that §2.8 had no input for — {@link ContextoPublicacao.integracaoId}
 * (`montarTiers` selects the grupo's binding entry by conta),
 * {@link ContextoPublicacao.tabelaNormalId},
 * {@link ContextoPublicacao.ownDisponivel} and
 * {@link ContextoPublicacao.disponivelByProdutoId} (`montarAnuncio`'s price and
 * kit-aware quantity).
 */
export interface ContextoPublicacao {
  /** The conta's BARE doc id — never an outerRef. */
  readonly integracaoId: string;
  readonly produto: ProdutoParaPublicar;
  /** `produtoExtraData.descricao`; the stored link's description WINS over it. */
  readonly descricao: string | null;
  readonly filhos: readonly FilhoParaPublicar[];
  readonly grupos: readonly GrupoParaTier[];
  readonly link: LinkListagemLido | null;
  readonly linkDocId: string | null;
  /**
   * The link's `edicaoErpRevisao` as read by the SAME read that built the body
   * (`revisaoDeEdicaoErpShopee`), `null` for no link / a never-edited one.
   * Absent ⇒ `null` (every fixture that predates it). It travels to the
   * write-backs, which compare it with the fresh read: an ERP edit stamped after
   * this read keeps its content (rule 7 tier 1) instead of being overwritten by
   * the body this publish SENT.
   */
  readonly revisaoDeEdicaoErp?: number | null;
  readonly linksDeVariacao: readonly LinkDeVariacao[];
  readonly limites: LimitesDeItemLidos;
  readonly atributos: AtributosProjetados;
  readonly veredictoFolha: VerdictoFolha;
  /** The route's optional body field (C36); `link.category_id` WINS over it. */
  readonly categoryId: number | null;
  readonly marca: { readonly brandId: number; readonly nome: string | null };
  /** `get_channel_list`, UNCACHED, one call per publish. */
  readonly canais: readonly ShopeeLogisticsChannel[];
  readonly imposto: ResultadoLeituraImposto;
  /**
   * The produto's tabela de medidas, read for THIS conta (step 18) — REQUIRED.
   * The plan only passes it to `montarAnuncio`; the photo pass reads it too, to
   * decide whether the tabela's first photo has to be uploaded.
   */
  readonly tabelaDeMedidas: LeituraTabelaDeMedidasShopee;
  /**
   * ONE resolver per publish — the item pass, the option pass and the
   * size-chart photo pass share its memo.
   */
  readonly resolvedorDeImagens: ResolvedorDeImagensShopee;
  readonly ehAtualizacao: boolean;
  /**
   * #1911 (D5): an UPDATE that RESUMES a first create — the listing an earlier,
   * uncertain `add_item` of the draft made, adopted by this run. That attempt
   * sent `UNLIST` when the produto has children (the tier leg never ran), so
   * the re-list dance joins this update exactly as it joins a create.
   * Absent ⇒ `false` (every fixture that predates it).
   *
   * ⚠️ THIS run only (batch-A review): the flag is the adopting run's memory,
   * so a run that fails after the adoption — or an adoption by the product
   * import — leaves the listing UNLIST (pausado) until re-activated; the next
   * publish is a plain update. `anuncios/README.md`, accepted residual (viii).
   */
  readonly retomandoCriacao?: boolean;
  /** The status the OPERATOR asked for. See {@link PlanoPublicacao.statusInicial}. */
  readonly statusPedido: ShopeeItemStatusWritable;
  /**
   * ⚠️ The DOC ID of the conta's normal price list — the trailing segment of
   * `deps.tabelaNormalOuterRef`, folded by the composition root. A whole
   * outerRef resolves no price and the produto reads as priceless.
   */
  readonly tabelaNormalId: string | null;
  /** This produto's available stock at the conta's depósito. */
  readonly ownDisponivel: number;
  /** Kit component id → available, for `montarAnuncio`'s kit branch. */
  readonly disponivelByProdutoId: Record<string, number | null | undefined>;
  readonly nowMs: number;
}

/**
 * Everything the resolver produced for ONE publish, handed to the plan.
 *
 * ⚠️ `imagensDeOpcao` is ALL-OR-NONE and keyed by
 * `varianteFakePath(grupoId, varianteId)` — a variante identity, not a position
 * — so it survives the tier re-ordering the fresh `get_model_list` may impose.
 * A partial map yields NO image on any option (`montarTiers` re-applies the rule
 * defensively).
 */
export interface FotosResolvidas {
  /** The ITEM pass: `imageIds` in render ORDER, never re-sorted. */
  readonly item: ResultadoFotosPublicacao;
  readonly imagensDeOpcao: ReadonlyMap<string, string> | null;
  /**
   * The size-chart photo pass (step 18) — `null` when no photo was due: a
   * template matched, the tabela has no photo, the category refuses photos, or
   * there is no tabela at all.
   */
  readonly tabelaDeMedidas: FotoDaTabelaDeMedidas | null;
  /** The running totals across every `resolver()` call of this publish. */
  readonly resumo: ResumoFotosPublicacao;
}

/**
 * The ONE upload of the tabela's first photo (`resolver([foto], { cap: 1 })`).
 *
 * ⚠️ Its failure is the size chart's, never the listing's: it is NOT in the
 * item pass's `falhas` (`imagens` stays clean), and the plan turns it into
 * {@link PlanoPublicacao.recusaTabelaDeMedidas}.
 */
export interface FotoDaTabelaDeMedidas {
  /** `size_chart_info.size_chart`'s value; `null` ⇔ the upload failed. */
  readonly imageId: string | null;
  /** What the resolver reported for that photo, when it failed. */
  readonly falha: FalhaDeFotoPublicacao | null;
}

/**
 * The exact inputs `modelosPublicacao.ts` re-runs `montarTiers` and
 * `reconciliarModelos` with, against the FRESH `get_model_list`.
 *
 * ⚠️ It carries no live tree on purpose. `viva` is the ONE argument the applier
 * supplies, and it is the only one that can be stale.
 */
export interface EntradaDeModelos {
  readonly integracaoId: string;
  /** The PARENT produto id — the key `sincronizarLinksDeVariacao` reconciles by. */
  readonly produtoPaiId: string;
  /** The RESOLVED leaf category, read off the built `add_item` body. */
  readonly categoryId: number;
  readonly grupos: readonly GrupoParaTier[];
  readonly filhos: readonly FilhoParaPublicar[];
  readonly bandaDeEstoque: BandaDeEstoque | null;
  /**
   * `get_item_limit`'s tier-NAME and option-NAME bands (#1911 batch-A),
   * carried to the model leg, which checks every name the FRESH live tree does
   * not already hold (`tiersPublicacao.ts`, "The name BANDS").
   */
  readonly bandaNomeDoTier: ArgsMontarTiers['bandaNomeDoTier'];
  readonly bandaNomeDaOpcao: ArgsMontarTiers['bandaNomeDaOpcao'];
  readonly imagensDeOpcao: ReadonlyMap<string, string> | null;
  readonly armazenados: readonly ModeloArmazenado[];
}

/* -------------------------------------------------------------------------- */
/*                                  The plan                                  */
/* -------------------------------------------------------------------------- */

/** One executable step of a publish. Eleven kinds, and nothing else runs. */
export type PassoPublicacao =
  | {
      readonly tipo: 'fotos';
      /**
       * ⚠️ `enviadas`, not P2 §7's `aEnviar` — the pictures are already up by
       * the time the plan exists. See the module header.
       */
      readonly enviadas: number;
      readonly reutilizadas: number;
    }
  | { readonly tipo: 'add_item'; readonly statusInicial: ShopeeItemStatusWritable }
  | { readonly tipo: 'update_item' }
  | { readonly tipo: 'esperar'; readonly ms: number }
  | { readonly tipo: 'init_tier_variation'; readonly tiers: number; readonly modelos: number }
  | { readonly tipo: 'update_tier_variation'; readonly modelos: number }
  | { readonly tipo: 'add_model'; readonly modelos: number }
  | { readonly tipo: 'update_model'; readonly modelos: number }
  | { readonly tipo: 'get_model_list' }
  | { readonly tipo: 'relistagem'; readonly ordem: readonly OrdemDeRelistagem[] }
  | { readonly tipo: 'leitura-de-volta' };

/** The two documented re-list paths, in the order they are tried. */
export type OrdemDeRelistagem = 'unlist' | 'update';

/**
 * The re-list order, DERIVED from the single literal `RELIST_PRIMEIRO`.
 *
 * ⚠️ Never a second literal: `constantesAnuncio.ts` owns the choice and one
 * annotation widens it to the union so the other arm is not narrowed away as
 * dead code. Flipping that constant flips this array and `pausarAnuncio.ts`'s
 * `reativar` fallback together.
 */
export const ORDEM_RELISTAGEM: readonly OrdemDeRelistagem[] =
  RELIST_PRIMEIRO === 'unlist' ? ['unlist', 'update'] : ['update', 'unlist'];

/** One publish, decided. Data only — nothing here executes and nothing throws. */
export interface PlanoPublicacao {
  readonly produtoId: string;
  readonly linkDocId: string | null;
  /** {@link ContextoPublicacao.revisaoDeEdicaoErp}, folded to `null` when absent. */
  readonly revisaoDeEdicaoErp?: number | null;
  /** `null` on a first publish; a stored non-positive id folds to `null`. */
  readonly itemId: number | null;
  readonly ehAtualizacao: boolean;
  readonly temFilhos: boolean;
  /** What the OPERATOR asked for. */
  readonly statusPedido: ShopeeItemStatusWritable;
  /**
   * What `add_item` actually sends: `UNLIST` for a create WITH children (the
   * item is tiered while invisible, then re-listed), the requested status
   * otherwise. Unused on the update path — an update never carries `item_status`.
   */
  readonly statusInicial: ShopeeItemStatusWritable;
  readonly item: ItemMontado;
  readonly tiers: readonly TierMontado[];
  /** ⚠️ PROVISIONAL on the update path — see the module header. */
  readonly modelos: PlanoDeModelos;
  readonly modelosEntrada: EntradaDeModelos;
  readonly logistica: ResultadoLogistica;
  /** ONE field, whichever half refused: the reader's motivo or the mapper's. */
  readonly taxInfoOmitido: MotivoTaxInfoOmitido | null;
  readonly fotos: FotosResolvidas;
  /** Pictures this publish could not resolve. Counted, never fatal. */
  readonly falhasDeFoto: readonly FalhaDeFotoPublicacao[];
  /** `null` unless the re-list dance is planned. */
  readonly relistagem: readonly OrdemDeRelistagem[] | null;
  readonly passos: readonly PassoPublicacao[];
  /**
   * ⚠️ NON-EMPTY means BLOCKED: nothing of the listing is sent, and the applier
   * throws `ShopeePublishBlockedError` as its first act, before any write (the
   * photos may already be uploaded — consequence 1 of the module header). Hand
   * it straight to `temProblemaDeBloqueio`.
   */
  readonly problemas: readonly ProblemaDeBloqueio[];
  /**
   * Non-null ⇔ the size-chart decision said `foto` and no `image_id` came back
   * (step 18, Q1c). The applier REFUSES the publish with it — a
   * `ShopeePublishRejectedError` at etapa `fotos`, before any listing write —
   * and `passos` stops at the photo step. Motivo
   * `tabela-de-medidas-foto-recusada`, campo `size_chart_info`, never `image`.
   */
  readonly recusaTabelaDeMedidas: ProblemaPublicacao | null;
}

/* -------------------------------------------------------------------------- */
/*                              Small pure helpers                            */
/* -------------------------------------------------------------------------- */

const MOTIVOS_DE_BLOQUEIO: ReadonlySet<string> = new Set<string>(
  Object.values(MOTIVO_PUBLICACAO_BLOQUEADA),
);

function ehBloqueio(problema: ProblemaPublicacao): problema is ProblemaDeBloqueio {
  return MOTIVOS_DE_BLOQUEIO.has(problema.motivo);
}

/**
 * Narrow `montarAnuncio`'s wider `problemas` to the blocked vocabulary.
 *
 * TOTAL by construction — every motivo that module produces, and every one it
 * relays from the channel builder, is a `MotivoPublicacaoBloqueada` member, and
 * both files carry a test pinning their own coverage set. The three
 * wire-rejection motivos (`bloqueado-por-promocao`, `imposto-recusado`,
 * `desconhecido`) are reachable only from a Shopee ERROR, which no pure mapper
 * can see. A drop is therefore impossible; it is counted and warned rather than
 * silently filtered, because "impossible" is exactly the class of claim this
 * repo has watched drift.
 */
function bloqueiosDe(problemas: readonly ProblemaPublicacao[]): readonly ProblemaDeBloqueio[] {
  const bloqueios = problemas.filter(ehBloqueio);
  if (bloqueios.length !== problemas.length) {
    console.warn('[shopee/anuncios] problema fora do vocabulário de bloqueio ao planejar', {
      total: problemas.length,
      bloqueios: bloqueios.length,
    });
  }
  return bloqueios;
}

/**
 * Did SHOPEE refuse the tabela's photo — its `upload_image` answered a content
 * refusal — as opposed to a failure Shopee never saw (step 18)?
 *
 * ⚠️ The ONE answer to that question, read by {@link recusaDaFotoDaTabela} (which
 * sentence the problema carries) and by the applier (whether the 422's headline
 * may say "recusada pela Shopee"): two readings of the resolver's motivo would
 * be how the headline and the problema start telling different stories.
 *
 * Only `upload-recusado` is Shopee's verdict. A failed download (`http`, which
 * a network `TypeError` maps to), a 3xx, a type, size, host or scheme the
 * publisher skips, a missing arquivo or url, an upload answered WITHOUT an id
 * (`sem-image-id`), and a pass that never ran (`null`) are not.
 */
export function fotoDaTabelaRecusadaPelaShopee(foto: FotoDaTabelaDeMedidas | null): boolean {
  return foto?.falha?.motivo === MOTIVO_FOTO_PUBLICACAO.uploadRecusado;
}

/**
 * The size-chart photo refusal (step 18, Q1c), or `null`.
 *
 * Decided off the item mapper's OWN decision, never off whether the photo pass
 * ran: `fonte === 'foto'` with no `image_id` refuses whatever the reason — a
 * failed upload (its closed `motivo` is named, never its prose, which can carry
 * a URL) or a pass that never happened. Failing closed is the point: the other
 * reading publishes a listing without the chart the operator's tabela names.
 *
 * The SENTENCE follows who failed ({@link fotoDaTabelaRecusadaPelaShopee}): a
 * photo Shopee refused gets the validator row's own sentence
 * (`problemasPublicacao.ts`), so a refused upload and a refused image chart tell
 * the operator the same fix; anything Shopee never saw says it could not be
 * sent and to try again first — "recusada pela Shopee — troque a foto" for a
 * network blip would send the operator to fix a photo that is fine.
 *
 * Read by the applier (which throws it) and by the dry run (which prints it),
 * both through {@link PlanoPublicacao.recusaTabelaDeMedidas} — one derivation.
 */
function recusaDaFotoDaTabela(
  item: ItemMontado,
  foto: FotoDaTabelaDeMedidas | null,
): ProblemaPublicacao | null {
  const decisao = item.tabelaDeMedidas;
  if (decisao.fonte.tipo !== FONTE_TABELA_MEDIDAS.foto) return null;
  if (foto !== null && foto.imageId !== null) return null;
  const falha = foto?.falha ?? null;
  const causa = falha === null ? 'nenhum image_id voltou' : falha.motivo;
  const tabela = decisao.tabMediId === null ? '' : `, tabela ${decisao.tabMediId}`;
  const frase = fotoDaTabelaRecusadaPelaShopee(foto)
    ? MENSAGEM_TABELA_MEDIDAS_FOTO_RECUSADA
    : MENSAGEM_TABELA_MEDIDAS_FOTO_NAO_ENVIADA;
  return {
    campo: 'size_chart_info',
    motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
    mensagem: limitarMensagemProblema(`${frase} (envio da foto: ${causa}${tabela})`),
  };
}

/**
 * The child whose price and stock become the item-level throwaway of a
 * create-with-children.
 *
 * Smallest `ordem` wins; a tie is broken by the produto id in plain code-unit
 * order, so two children sharing an `ordem` cannot make one publish disagree
 * with the next. ⚠️ Never `localeCompare` — it is locale-dependent.
 */
export function primeiroFilhoDoItem(
  filhos: readonly FilhoParaPublicar[],
): FilhoParaPublicar | null {
  let melhor: FilhoParaPublicar | null = null;
  for (const filho of filhos) {
    if (melhor === null) {
      melhor = filho;
      continue;
    }
    if (filho.ordem < melhor.ordem) {
      melhor = filho;
      continue;
    }
    if (filho.ordem === melhor.ordem && filho.produtoId < melhor.produtoId) melhor = filho;
  }
  return melhor;
}

/**
 * Whether the tier/model leg runs at all.
 *
 * ONE rule, read by BOTH halves: the plan derives its `passos` from it and
 * `aplicarModelos` decides whether to open the leg with it. A produto with no
 * children AND no stored child links has no models to reconcile, so the leg
 * emits zero Shopee calls and runs no sync — a sync over an empty reading would
 * MARK every stored link as unavailable.
 */
export function legDeModelosNecessario(entrada: EntradaDeModelos): boolean {
  return entrada.filhos.length > 0 || entrada.armazenados.length > 0;
}

/**
 * The tier/model leg's steps, derived from a `PlanoDeModelos`.
 *
 * ⚠️ The ONE derivation, called twice with two different readings: by
 * {@link planejarPublicacao} with the provisional reconciliation (so the CLI's
 * dry run can print a leg) and by `aplicarModelos` with the FRESH one (so a test
 * can compare what ran against what was decided). A second hand-listed copy is
 * how the dry run and the publisher start disagreeing.
 *
 * `leraFresco` is the update path's opening `get_model_list`; the closing
 * reconciliation read is emitted exactly when something was SENT, because a leg
 * that sent nothing already holds a current reading.
 *
 * ⚠️ More models than one call takes ⇒ one step per part ({@link
 * emPartesDeModelos}), with a `get_model_list` BETWEEN two parts: that reading is
 * what binds the part Shopee just confirmed before the next one can fail.
 */
export function passosDoLegDeModelos(
  plano: PlanoDeModelos,
  tiers: number,
  leraFresco: boolean,
): readonly PassoPublicacao[] {
  const passos: PassoPublicacao[] = [];
  if (leraFresco) passos.push({ tipo: 'get_model_list' });

  const partes = emPartesDeModelos(plano.novos);
  if (plano.acao === 'init') {
    passos.push({ tipo: 'init_tier_variation', tiers, modelos: partes[0]?.length ?? 0 });
    for (const parte of partes.slice(1)) {
      passos.push({ tipo: 'get_model_list' }, { tipo: 'add_model', modelos: parte.length });
    }
  } else if (plano.acao === 'update') {
    passos.push({ tipo: 'update_tier_variation', modelos: plano.modelList.length });
    for (const [i, parte] of partes.entries()) {
      if (i > 0) passos.push({ tipo: 'get_model_list' });
      passos.push({ tipo: 'add_model', modelos: parte.length });
    }
    for (const parte of emPartesDeModelos(plano.atualizarSku)) {
      passos.push({ tipo: 'update_model', modelos: parte.length });
    }
  }

  if (plano.acao !== 'nenhuma') passos.push({ tipo: 'get_model_list' });
  return passos;
}

/* -------------------------------------------------------------------------- */
/*                             planejarPublicacao                             */
/* -------------------------------------------------------------------------- */

/**
 * The whole publish, decided from the prepared graph and the resolved pictures.
 *
 * It never throws and it never writes. A plan whose `problemas` is non-empty is
 * a BLOCKED plan: its `passos` carries the photo step ALONE — the only thing
 * that already ran — and the applier raises `ShopeePublishBlockedError` before
 * the first Shopee write. A plan whose size-chart photo did not upload
 * ({@link PlanoPublicacao.recusaTabelaDeMedidas}) stops at that same step.
 *
 * ⚠️ The refusals are the UNION of the item mapper's and the tier mapper's, in
 * that order. The channel builder's are NOT concatenated again: `montarAnuncio`
 * already relays them, and a second copy would report one broken shop channel
 * twice.
 */
export function planejarPublicacao(
  contexto: ContextoPublicacao,
  fotos: FotosResolvidas,
): PlanoPublicacao {
  const { produto, filhos } = contexto;
  const temFilhos = filhos.length > 0;
  const itemId = itemIdUtilizavel(contexto.link);

  const statusInicial =
    !contexto.ehAtualizacao && temFilhos
      ? SHOPEE_ITEM_STATUS_WRITABLE.unlist
      : contexto.statusPedido;

  // #2015: the stored list is re-sent only when the projection says THIS app
  // wrote it (`logisticaConfiavel`, the one predicate over the raw link) — never
  // re-derived here. The listing to import is the one this plan updates, unless
  // the link says it is gone (a draft's `itemId` is already `null`).
  const logistica = construirLogistica({
    canais: contexto.canais,
    armazenado: contexto.link?.logistic_info ?? null,
    armazenadoConfiavel: contexto.link?.logisticaConfiavel === true,
    itemIdImportavel:
      contexto.link?.estadoAnuncio === ESTADO_ANUNCIO_SHOPEE.removido ? null : itemId,
    pesoKg: pesoParaPublicar(produto),
    dimensaoCm: dimensaoParaPublicar(produto),
    ofereceFreteGratis: produto.ofereceFreteGratis,
    // E-4: only an UPDATE of a live listing sends a stored off as
    // `enabled: false`; a create never switches a channel off.
    enviarDesligados: contexto.ehAtualizacao,
  });

  const { taxInfo, omitido } = montarTaxInfo(contexto.imposto.imposto);
  const taxInfoOmitido = contexto.imposto.motivo ?? omitido;

  const primeiro = primeiroFilhoDoItem(filhos);

  const item = montarAnuncio({
    produto,
    descricao: contexto.descricao,
    link: contexto.link,
    limites: contexto.limites,
    atributos: contexto.atributos,
    veredictoFolha: contexto.veredictoFolha,
    categoryId: contexto.categoryId,
    marca: contexto.marca,
    logistica,
    taxInfo: { taxInfo, omitido },
    imagens: fotos.item.imageIds,
    ehAtualizacao: contexto.ehAtualizacao,
    statusPedido: statusInicial,
    temFilhos,
    tabelaNormalId: contexto.tabelaNormalId,
    precoDoPrimeiroFilho: primeiro?.preco ?? null,
    precoDoPrimeiroFilhoVemDoPai: primeiro?.precoDoPai === true,
    estoqueDoPrimeiroFilho: primeiro?.estoque ?? null,
    ownDisponivel: contexto.ownDisponivel,
    disponivelByProdutoId: contexto.disponivelByProdutoId,
    // Pass-through only: the decision is `montarAnuncio`'s, on the category it
    // resolves — the photo pass decided through the SAME two functions.
    tabelaDeMedidas: contexto.tabelaDeMedidas,
    imagemTabelaDeMedidas: fotos.tabelaDeMedidas?.imageId ?? null,
  });
  const recusaTabelaDeMedidas = recusaDaFotoDaTabela(item, fotos.tabelaDeMedidas);

  // ⚠️ The RESOLVED leaf category, read off the body the item mapper built —
  // never re-deriving `link.category_id ?? contexto.categoryId` here. Two copies
  // of one cascade is how the tiers get authored against a different category
  // than the item was.
  const categoryId = item.criar.category_id;

  const modelosEntrada: EntradaDeModelos = {
    integracaoId: contexto.integracaoId,
    produtoPaiId: produto.id,
    categoryId,
    grupos: contexto.grupos,
    filhos,
    bandaDeEstoque: contexto.limites.limites.stockLimit,
    bandaNomeDoTier: contexto.limites.limites.tierVariationNameLengthLimit,
    bandaNomeDaOpcao: contexto.limites.limites.tierVariationOptionLengthLimit,
    imagensDeOpcao: fotos.imagensDeOpcao,
    armazenados: armazenadosDeLinks(contexto.linksDeVariacao, filhos),
  };

  // ⚠️ The NAME bands are checked HERE only on a CREATE (#1911 batch-A). The
  // plan holds no live tree (`viva: null`), so on an UPDATE it cannot tell a
  // name the listing already holds — which Shopee accepted, and refusing it
  // would block every republish — from a new one; the model leg re-runs
  // `montarTiers` with the bands AND the fresh reading and refuses only the new
  // names. On a create every name is new, and this is the check that stops the
  // plan at [fotos], before `add_item` creates a listing a too-long name would
  // then leave model-less (Shopee's `error_tier_*_too_long` arrives only at
  // `init_tier_variation`). A blank name is refused on both paths.
  const montagemTiers = montarTiers({
    ...entradaParaTiers(modelosEntrada),
    viva: null,
    adiarEstoqueMinimo: contexto.ehAtualizacao,
    ...(contexto.ehAtualizacao ? { bandaNomeDoTier: null, bandaNomeDaOpcao: null } : {}),
  });
  const modelos = reconciliarModelos({
    montados: montagemTiers.modelos,
    armazenados: modelosEntrada.armazenados,
    viva: null,
    profundidadeNossa: montagemTiers.tiers.length,
  });

  const problemas: readonly ProblemaDeBloqueio[] = [
    ...bloqueiosDe(item.problemas),
    ...montagemTiers.problemas,
  ];

  const passoFotos: PassoPublicacao = {
    tipo: 'fotos',
    enviadas: fotos.resumo.enviadas,
    reutilizadas: fotos.resumo.reutilizadas,
  };

  // A create WITH children goes out UNLIST and is re-listed after the tier leg;
  // so is an update that RESUMES such a create (#1911) — the lost attempt
  // left its listing UNLIST and model-less.
  const relistagem =
    (!contexto.ehAtualizacao || contexto.retomandoCriacao === true) &&
    temFilhos &&
    contexto.statusPedido === SHOPEE_ITEM_STATUS_WRITABLE.normal
      ? ORDEM_RELISTAGEM
      : null;

  // A refused size-chart photo stops the plan where a blocked one stops: the
  // pictures already ran, and nothing else will.
  const passos =
    problemas.length > 0 || recusaTabelaDeMedidas !== null
      ? [passoFotos]
      : [
          passoFotos,
          // Read before the first write too: a re-creation has to be confirmed.
          ...(contexto.ehAtualizacao && legDeModelosNecessario(modelosEntrada)
            ? [{ tipo: 'get_model_list' } as const]
            : []),
          contexto.ehAtualizacao
            ? ({ tipo: 'update_item' } as const)
            : ({ tipo: 'add_item', statusInicial } as const),
          ...(!contexto.ehAtualizacao && temFilhos
            ? [{ tipo: 'esperar', ms: ESPERA_APOS_ADD_ITEM_MS } as const]
            : []),
          ...passosDoLegDeModelos(
            modelos,
            montagemTiers.tiers.length,
            contexto.ehAtualizacao && legDeModelosNecessario(modelosEntrada),
          ),
          ...(relistagem !== null ? [{ tipo: 'relistagem', ordem: relistagem } as const] : []),
          { tipo: 'leitura-de-volta' } as const,
        ];

  return {
    produtoId: produto.id,
    linkDocId: contexto.linkDocId,
    revisaoDeEdicaoErp: contexto.revisaoDeEdicaoErp ?? null,
    itemId,
    ehAtualizacao: contexto.ehAtualizacao,
    temFilhos,
    statusPedido: contexto.statusPedido,
    statusInicial,
    item,
    tiers: montagemTiers.tiers,
    modelos,
    modelosEntrada,
    logistica,
    taxInfoOmitido,
    fotos,
    falhasDeFoto: fotos.item.falhas,
    relistagem,
    passos,
    problemas,
    recusaTabelaDeMedidas,
  };
}

/**
 * The tier mapper's arguments, minus the one the applier supplies.
 *
 * Exported so `modelosPublicacao.ts` re-runs `montarTiers` from EXACTLY what the
 * plan used, with `viva` as the only difference — except on an UPDATE, whose
 * plan withholds the two NAME bands (it cannot tell a held name from a new one;
 * see {@link planejarPublicacao}). The model leg always gets them.
 */
export function entradaParaTiers(entrada: EntradaDeModelos): {
  readonly integracaoId: string;
  readonly categoryId: number;
  readonly grupos: readonly GrupoParaTier[];
  readonly filhos: readonly FilhoParaPublicar[];
  readonly bandaDeEstoque: BandaDeEstoque | null;
  readonly bandaNomeDoTier: ArgsMontarTiers['bandaNomeDoTier'];
  readonly bandaNomeDaOpcao: ArgsMontarTiers['bandaNomeDaOpcao'];
  readonly imagensDeOpcao: ReadonlyMap<string, string> | null;
} {
  return {
    integracaoId: entrada.integracaoId,
    categoryId: entrada.categoryId,
    grupos: entrada.grupos,
    filhos: entrada.filhos,
    bandaDeEstoque: entrada.bandaDeEstoque,
    bandaNomeDoTier: entrada.bandaNomeDoTier,
    bandaNomeDaOpcao: entrada.bandaNomeDaOpcao,
    imagensDeOpcao: entrada.imagensDeOpcao,
  };
}

/** A stored `item_id` that is not a positive number is "no listing yet". */
function itemIdUtilizavel(link: LinkListagemLido | null): number | null {
  const bruto = link?.item_id ?? null;
  return typeof bruto === 'number' && Number.isFinite(bruto) && bruto > 0 ? bruto : null;
}

/**
 * The stored child links, projected for `reconciliarModelos`.
 *
 * ⚠️ `model_sku` is NOT a field of `variacaoShopeeLinkSchema`; OUR sku for a
 * model is the CHILD produto's, which is also what `montarTiers` sends. Joining
 * here is what lets `mesmoModelo`'s sku rung recover a child whose `model_id` an
 * earlier `init_tier_variation` invalidated.
 *
 * A link whose stored `model_id` is unusable arrives as `0` — the sentinel the
 * reconciler and the sync both already refuse to bind.
 */
function armazenadosDeLinks(
  links: readonly LinkDeVariacao[],
  filhos: readonly FilhoParaPublicar[],
): readonly ModeloArmazenado[] {
  const skuPorProduto = new Map(filhos.map((f) => [f.produtoId, f.sku]));
  return links.map((link) => ({
    produtoId: link.produtoId,
    linkDocId: link.linkDocId,
    modelId: link.modelId ?? 0,
    modelSku: skuPorProduto.get(link.produtoId) ?? null,
    tierIndex: link.tierIndex,
  }));
}
