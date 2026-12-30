/**
 * The Mercado Livre producer of `problemasAnuncio`, the page
 * `/produtos/problemas`: a listing ML stopped, demoted or removed.
 *
 * Fed by COMMITTED link writes, through the two link triggers
 * (`onProdutoMercadoLivreLinkChanged`, `onVariacaoMercadoLivreLinkChanged`), for
 * the reason `categoriaAnuncio.ts` gives: seven writers store ML's status on a
 * link and whichever runs first absorbs the change, so a check inside one of
 * them misses what another stored.
 *
 * What a link says, and which listing it names, are pure functions in
 * `@delfrance/schemas`; the gate, the races and the row's life are
 * `@delfrance/data/admin/problemas-anuncio`. This file joins them to the reads.
 *
 * ## One row per ML LISTING, never per produto
 *
 * Under User Products each variation is its own ML item, and the parent link
 * carries a FOLD of the members (`upFamilyStatus.ts`) that reads `active` while
 * one member is paused. So the member links speak for their own items, and the
 * parent link speaks only for an item no member link holds: asked about one a
 * member holds, it answers with the MEMBER's reading. Answering nothing would
 * leave open a row the parent wrote just before the member appeared. The key is
 * the ML item id, so the `family_id`-less family — where member 0's item id sits
 * on the parent link too — cannot produce two rows.
 *
 * ⚠️ Only a CHANGE reaches this module. Listings already in trouble when it
 * shipped come from `tools/migrations/src/2026-12-problemas-anuncio`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  convergirProblemaAnuncio,
  linksAVerificar,
  type LeitorDeLink,
  type LinkAVerificar,
  type ObservacaoDoLink,
  type ResultadoProblemaAnuncio,
} from '@delfrance/data/admin/problemas-anuncio';
import {
  CANAL_PROBLEMA_ANUNCIO,
  anuncioDoLinkMl,
  contaIdFromRef,
  donoDoLinkMl,
  problemaDoLinkMl,
  type DocumentoLinkMl,
  type OrigemLinkMl,
} from '@delfrance/schemas';

import { lerLinkPai, resolverContaRefDaVariacao } from './integracoesComProduto';
import { membrosDaFamilia } from './upMemberLink';

type Link = Readonly<Record<string, unknown>>;

function leitorDe(origem: OrigemLinkMl): LeitorDeLink {
  return {
    anuncioId: (link) => anuncioDoLinkMl(origem, link),
    conta: (link) => link.contaOuterRef,
    ler: problemaDoLinkMl,
  };
}

/** Bring the row of one listing in line with the CURRENT link. */
export async function sincronizarProblemaDoLink(
  db: Firestore,
  documento: DocumentoLinkMl,
  alvo: LinkAVerificar,
  agoraMs: number,
): Promise<ResultadoProblemaAnuncio | 'sem-conta'> {
  const contaDe = async (link: Link) =>
    contaIdFromRef(await resolverContaRefDaVariacao(link, lerLinkPai(db)));

  const contaId = await contaDe(alvo.link);
  if (contaId == null) return 'sem-conta';

  /** The document that speaks for this listing NOW. */
  const quemFala = async (): Promise<DocumentoLinkMl> => {
    if (documento.origem === 'membro') return documento;
    const membro = (await membrosDaFamilia(db, documento)).find((m) => m.itemId === alvo.anuncioId);
    return membro
      ? { origem: 'membro', produtoId: membro.memberProdutoId, linkDocId: membro.memberDocId }
      : documento;
  };

  const observar = async (): Promise<ObservacaoDoLink> => {
    const fonte = await quemFala();
    const colecao =
      fonte.origem === 'pai'
        ? produtoMercadoLivreLinkCollection
        : variacaoMercadoLivreLinkCollection;
    const snap = await colecao.docRef(db, { produtoId: fonte.produtoId }, fonte.linkDocId).get();
    const link = snap.exists ? ((snap.data() ?? {}) as Link) : null;
    if (
      link === null ||
      anuncioDoLinkMl(fonte.origem, link) !== alvo.anuncioId ||
      (await contaDe(link)) !== contaId
    ) {
      return {
        observacao: { tipo: 'desvinculado' },
        identidade: donoDoLinkMl(documento, alvo.link),
      };
    }
    return { observacao: problemaDoLinkMl(link), identidade: donoDoLinkMl(fonte, link) };
  };

  return convergirProblemaAnuncio(
    db,
    { canal: CANAL_PROBLEMA_ANUNCIO.mercadoLivre, contaId, anuncioId: alvo.anuncioId },
    observar,
    agoraMs,
  );
}

/** What both link triggers call. Free until {@link linksAVerificar} finds something. */
export async function tratarProblemaDoLink(
  obterDb: () => Firestore,
  documento: DocumentoLinkMl,
  before: Link | null,
  after: Link | null,
  deps: {
    readonly nowMs: number;
    readonly logger: { info: (msg: string, meta?: Record<string, unknown>) => void };
  },
): Promise<void> {
  for (const alvo of linksAVerificar(leitorDe(documento.origem), before, after)) {
    const resultado = await sincronizarProblemaDoLink(obterDb(), documento, alvo, deps.nowMs);
    deps.logger.info('[mercado-livre] problema de anúncio', {
      ...documento,
      anuncioId: alvo.anuncioId,
      resultado,
    });
  }
}
