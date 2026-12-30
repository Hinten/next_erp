/**
 * The Shopee producer of `problemasAnuncio`, the page `/produtos/problemas`: a
 * listing Shopee banned, demoted or deleted, or whose scheduled publish failed.
 *
 * Fed by COMMITTED link writes through `onProdutoShopeeLinkChanged`, so the push,
 * the re-verify, the publish and the import are all covered by one producer.
 * What a link says is `problemaDoLinkShopee` (`@delfrance/schemas`); the gate,
 * the races and the row's life are `@delfrance/data/admin/problemas-anuncio`.
 *
 * One row per `item_id`: a listing recreated under a new id is a new listing.
 *
 * ⚠️ Only a CHANGE reaches this module. Listings already in trouble when it
 * shipped come from `tools/migrations/src/2026-12-problemas-anuncio`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoShopeeLinkCollection } from '@delfrance/data/admin/collections';
import {
  convergirProblemaAnuncio,
  linksAVerificar,
  type LeitorDeLink,
} from '@delfrance/data/admin/problemas-anuncio';
import {
  CANAL_PROBLEMA_ANUNCIO,
  anuncioDoLinkShopee,
  contaDoLinkShopee,
  donoDoLinkShopee,
  problemaDoLinkShopee,
} from '@delfrance/schemas';

type Link = Readonly<Record<string, unknown>>;

const LEITOR: LeitorDeLink = {
  anuncioId: anuncioDoLinkShopee,
  conta: contaDoLinkShopee,
  ler: problemaDoLinkShopee,
};

/** What the link trigger calls. Free until {@link linksAVerificar} finds something. */
export async function tratarProblemaDoLink(
  obterDb: () => Firestore,
  documento: { readonly produtoId: string; readonly linkDocId: string },
  before: Link | null,
  after: Link | null,
  deps: {
    readonly nowMs: number;
    readonly logger: { info: (msg: string, meta?: Record<string, unknown>) => void };
  },
): Promise<void> {
  for (const { anuncioId, link: doEvento } of linksAVerificar(LEITOR, before, after)) {
    const contaId = contaDoLinkShopee(doEvento);
    if (contaId === null) continue;
    const db = obterDb();
    const ref = produtoShopeeLinkCollection.docRef(
      db,
      { produtoId: documento.produtoId },
      documento.linkDocId,
    );

    const resultado = await convergirProblemaAnuncio(
      db,
      { canal: CANAL_PROBLEMA_ANUNCIO.shopee, contaId, anuncioId },
      async () => {
        const link = ((await ref.get()).data() ?? null) as Link | null;
        if (
          link === null ||
          anuncioDoLinkShopee(link) !== anuncioId ||
          contaDoLinkShopee(link) !== contaId
        ) {
          return {
            observacao: { tipo: 'desvinculado' },
            identidade: donoDoLinkShopee(documento, doEvento),
          };
        }
        return {
          observacao: problemaDoLinkShopee(link),
          identidade: donoDoLinkShopee(documento, link),
        };
      },
      deps.nowMs,
    );
    deps.logger.info('[shopee] problema de anúncio', { ...documento, anuncioId, resultado });
  }
}
