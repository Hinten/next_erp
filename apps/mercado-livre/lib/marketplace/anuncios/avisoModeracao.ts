/**
 * The Mercado Livre producer of the channel-neutral `anuncioComViolacao` aviso,
 * and its only resolver: ML paused a listing for a policy reason the seller can
 * still fix, so nothing sells until somebody edits it.
 *
 * Fed by COMMITTED link writes, through the two link triggers
 * (`onProdutoMercadoLivreLinkChanged`, `onVariacaoMercadoLivreLinkChanged`), for
 * the reason `categoriaAnuncio.ts` gives: seven writers store ML's status on a
 * link and whichever runs first absorbs the change, so a check inside one of
 * them misses what another stored.
 *
 * ## One row per ML LISTING, never per produto
 *
 * Under User Products each variation is its own ML item, and the parent link
 * carries a FOLD of the members (`upFamilyStatus.ts`) that reads `active` while
 * one member is paused. So the member links speak for their own items, and the
 * parent link speaks only for an item no member link holds. The key is the ML
 * item id, so the `family_id`-less family — where member 0's item id sits on the
 * parent link too — cannot produce two rows.
 *
 * ## Races (root `CLAUDE.md` rule 7)
 *
 * The event payload only says WHICH listing to look at. What to write is decided
 * from the current link, and decided again after the write until the two agree
 * (see {@link aplicarModeracaoDoLink}), so replayed, reordered and concurrent
 * events converge on what the link says now. No transaction.
 *
 * ⚠️ Only a CHANGE reaches this module. A listing already paused when this
 * shipped raises nothing until ML's verdict about it changes.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { type PlanoAviso, escreverAviso, resolverAviso } from '@delfrance/data/admin/avisos';
import {
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  CANAL_AVISO,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  chaveDeAviso,
  contaIdFromRef,
  moderacaoAguardaCorrecao,
  moderacaoRemoveuAnuncio,
} from '@delfrance/schemas';

import { type AvisoDeps, agoraUsDe, depsDeEscrita } from '../core/avisoDeps';
import { isFamilyId, parsePmlOuterRef } from '../core/linkRefs';
import { lerLinkPai, resolverContaRefDaVariacao } from './integracoesComProduto';
import { moderacoesArmazenadas, moderacoesIguais } from './moderacoes';
import { membrosDaFamilia } from './upMemberLink';

type Link = Record<string, unknown>;

/** Which link document an event came from. */
export type OrigemDoLink = 'pai' | 'membro';

/** Persisted in `resolucaoMotivo` — not free to rename. */
export const MOTIVO_RESOLUCAO_MODERACAO = {
  /** ML no longer waits for a correction on this listing. */
  normalizado: 'anuncio-normalizado',
  /** The listing ended, or ML removed it for good: nothing left to correct. */
  encerrado: 'anuncio-encerrado',
  /** The link is gone, or now names another listing or account. */
  desvinculado: 'anuncio-desvinculado',
} as const;
type MotivoResolucao = (typeof MOTIVO_RESOLUCAO_MODERACAO)[keyof typeof MOTIVO_RESOLUCAO_MODERACAO];

/** ML's text is unbounded and lands in a notification panel. */
const MAX_TEXTO = 300;
const MAX_RODADAS = 3;

/**
 * The aviso's dedup key, and its document id. Producer and resolver both call
 * this: a resolver deriving its own key leaves the row standing forever.
 */
export function chaveAnuncioModerado(integracaoId: string, anuncio: string): string {
  return chaveDeAviso({
    tipo: TIPO_AVISO.anuncioComViolacao,
    conta: integracaoId,
    entidade: anuncio,
  });
}

/* -------------------------------------------------------------------------- */
/*                               Pure decisions                               */
/* -------------------------------------------------------------------------- */

/**
 * The ML item id this link speaks for, or `null`: a draft, a legacy variation
 * row (no `itemId` — it is not a listing), or a parent holding a FAMILY id.
 */
function anuncioDoLink(origem: OrigemDoLink, link: Link | null): string | null {
  const id = origem === 'pai' ? link?.id : link?.itemId;
  if (typeof id !== 'string' || id === '' || isFamilyId(id)) return null;
  return id;
}

function situacao(link: Link): { status: string | null; subStatus: string[] } {
  return {
    status: typeof link.status === 'string' ? link.status : null,
    subStatus: Array.isArray(link.sub_status)
      ? link.sub_status.filter((s): s is string => typeof s === 'string')
      : [],
  };
}

function aguardaCorrecao(link: Link | null): boolean {
  if (link == null) return false;
  const { status, subStatus } = situacao(link);
  return moderacaoAguardaCorrecao(status, subStatus);
}

/** A listing one committed write asks about, and the link side that named it. */
export interface AlvoModeracao {
  readonly anuncio: string;
  readonly link: Link;
}

/**
 * The listings one link write asks about, from the payload alone — ZERO reads.
 *
 * ⚠️ COST: every stock-send error and price writeback rewrites these documents,
 * so all but a handful of events must return `[]` here.
 *
 * A listing is worth a look when it enters or leaves the "waiting for a
 * correction" state, when ML's explanation changes while it is in it, or when
 * the link stops naming it.
 */
export function planModeracaoDoLink(
  origem: OrigemDoLink,
  before: Link | null,
  after: Link | null,
): AlvoModeracao[] {
  const de = anuncioDoLink(origem, before);
  const para = anuncioDoLink(origem, after);
  const antes = aguardaCorrecao(before);
  const depois = aguardaCorrecao(after);

  if (
    before != null &&
    after != null &&
    de === para &&
    before.contaOuterRef === after.contaOuterRef
  ) {
    if (para == null) return [];
    const mudou =
      antes !== depois ||
      (depois && !moderacoesIguais(moderacoesArmazenadas(before), moderacoesArmazenadas(after)));
    return mudou ? [{ anuncio: para, link: after }] : [];
  }

  const alvos: AlvoModeracao[] = [];
  if (before != null && de != null && antes) alvos.push({ anuncio: de, link: before });
  if (after != null && para != null && depois) alvos.push({ anuncio: para, link: after });
  return alvos;
}

/** What the operator reads as the reason, plus ML's own code for it. */
function explicacao(link: Link): { violacao: string; codigo: string | null } {
  const moderacoes = moderacoesArmazenadas(link);
  const escolhida = moderacoes.find((m) => m.motivo != null) ?? moderacoes[0];
  // The wording puts this between parentheses mid-sentence, so ML's own full
  // stop goes. `nome` is never promoted into the text: a raw
  // `FASHION_WRONG_GENDER_WFP` reads as a translated reason and is not one.
  const texto = (escolhida?.motivo ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  return {
    violacao:
      texto === ''
        ? 'motivo não informado pelo Mercado Livre'
        : texto.length > MAX_TEXTO
          ? `${texto.slice(0, MAX_TEXTO - 1)}…`
          : texto,
    codigo: escolhida?.nome ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/*                                     IO                                     */
/* -------------------------------------------------------------------------- */

/** The link document an event is about. */
export interface DocumentoDoLink {
  readonly origem: OrigemDoLink;
  /** The produto the link lives under — the CHILD produto for a member link. */
  readonly produtoId: string;
  readonly linkDocId: string;
}

type Decisao =
  /** A member link holds this listing, so the parent has no say about it. */
  | { readonly acao: 'nada' }
  | {
      readonly acao: 'avisar';
      readonly produtoId: string;
      readonly violacao: string;
      readonly codigo: string | null;
    }
  | { readonly acao: 'resolver'; readonly motivo: MotivoResolucao };

export type ResultadoModeracao = Decisao | { readonly acao: 'sem-conta' };

/**
 * Raise or resolve the aviso of one listing, from the CURRENT link.
 *
 * ⚠️ Decide → write → decide again, until the write matches the link. Reading
 * first is not enough: a handler that read "paused" can write after the one that
 * read "recovered", and nothing would ever revisit the row. Every handler
 * re-checks after its own write, so the last one to write is also one that saw
 * the final state. Still moving after {@link MAX_RODADAS} throws, and Eventarc
 * redelivers.
 */
export async function aplicarModeracaoDoLink(
  db: Firestore,
  documento: DocumentoDoLink,
  alvo: AlvoModeracao,
  deps: AvisoDeps,
): Promise<ResultadoModeracao> {
  const contaDe = async (link: Link) =>
    contaIdFromRef(await resolverContaRefDaVariacao(link, lerLinkPai(db)));

  const integracaoId = await contaDe(alvo.link);
  if (integracaoId == null) return { acao: 'sem-conta' };

  const decidir = async (): Promise<Decisao> => {
    const { origem, produtoId, linkDocId } = documento;
    if (origem === 'pai') {
      const membros = await membrosDaFamilia(db, { produtoId, linkDocId });
      if (membros.some((m) => m.itemId === alvo.anuncio)) return { acao: 'nada' };
    }
    const colecao =
      origem === 'pai' ? produtoMercadoLivreLinkCollection : variacaoMercadoLivreLinkCollection;
    const snap = await colecao.docRef(db, { produtoId }, linkDocId).get();
    const link = snap.exists ? ((snap.data() ?? {}) as Link) : null;
    if (
      link == null ||
      anuncioDoLink(origem, link) !== alvo.anuncio ||
      (await contaDe(link)) !== integracaoId
    ) {
      return { acao: 'resolver', motivo: MOTIVO_RESOLUCAO_MODERACAO.desvinculado };
    }
    if (aguardaCorrecao(link)) {
      return { acao: 'avisar', produtoId: produtoDaTela(documento, link), ...explicacao(link) };
    }
    const { status, subStatus } = situacao(link);
    return {
      acao: 'resolver',
      motivo:
        status === 'closed' || moderacaoRemoveuAnuncio(status, subStatus)
          ? MOTIVO_RESOLUCAO_MODERACAO.encerrado
          : MOTIVO_RESOLUCAO_MODERACAO.normalizado,
    };
  };

  let decisao = await decidir();
  for (let rodada = 0; rodada < MAX_RODADAS; rodada += 1) {
    if (decisao.acao === 'nada') return decisao;
    if (decisao.acao === 'avisar') {
      await escreverAviso(db, planoDe(integracaoId, alvo.anuncio, decisao), depsDeEscrita(deps));
    } else {
      await resolverAviso(db, chaveAnuncioModerado(integracaoId, alvo.anuncio), decisao.motivo, {
        agoraUs: agoraUsDe(deps),
      });
    }
    const agora = await decidir();
    if (mesmaDecisao(decisao, agora)) return decisao;
    decisao = agora;
  }
  throw new Error(
    `aplicarModeracaoDoLink(${alvo.anuncio}): the link kept changing for ${String(MAX_RODADAS)} rounds`,
  );
}

function mesmaDecisao(a: Decisao, b: Decisao): boolean {
  if (a.acao === 'avisar' && b.acao === 'avisar') {
    return a.produtoId === b.produtoId && a.violacao === b.violacao && a.codigo === b.codigo;
  }
  // Which fact closed the row is a label: two resolves leave the same row.
  return a.acao === b.acao;
}

/** The produto screen that has the Mercado Livre tab — a member's is its PARENT's. */
function produtoDaTela(documento: DocumentoDoLink, link: Link): string {
  if (documento.origem === 'pai') return documento.produtoId;
  const ref = link.produtoMercadoLivreOuterRef;
  const pai = typeof ref === 'string' ? parsePmlOuterRef(ref) : null;
  return pai?.produtoId ?? documento.produtoId;
}

function planoDe(
  integracaoId: string,
  anuncio: string,
  decisao: Extract<Decisao, { acao: 'avisar' }>,
): PlanoAviso {
  return {
    tipo: TIPO_AVISO.anuncioComViolacao,
    conta: integracaoId,
    entidade: anuncio,
    // The listing is down on ONE channel; `critico` escalates out of the app.
    severidade: SEVERIDADE_AVISO.atencao,
    canal: CANAL_AVISO.mercadoLivre,
    params: { anuncio, violacao: decisao.violacao },
    // Omitted, never null, when ML named no filter: absent means "unknown" and
    // leaves a stored one alone. Same for `relogioEvento`: ML sends no clock.
    ...(decisao.codigo == null ? {} : { motivo: decisao.codigo }),
    urlInterna: { rota: ROTAS_AVISO.produto.build(decisao.produtoId), campo: null },
  };
}

/** What both link triggers call. Free until {@link planModeracaoDoLink} finds something. */
export async function tratarModeracaoDoLink(
  obterDb: () => Firestore,
  documento: DocumentoDoLink,
  before: Link | null,
  after: Link | null,
  deps: Omit<AvisoDeps, 'logger'> & {
    logger: {
      info: (msg: string, meta?: Record<string, unknown>) => void;
      warn: (msg: string, meta?: Record<string, unknown>) => void;
    };
  },
): Promise<void> {
  for (const alvo of planModeracaoDoLink(documento.origem, before, after)) {
    const resultado = await aplicarModeracaoDoLink(obterDb(), documento, alvo, deps);
    deps.logger.info('[mercado-livre] aviso de moderação', {
      ...documento,
      anuncio: alvo.anuncio,
      resultado,
    });
  }
}
