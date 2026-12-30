/**
 * The link trigger's half of `problemasAnuncio` on Amazon: a SKU no link names is
 * never read by the daily walk again (`registrarProblemas.ts`), so losing the link
 * is what closes its row.
 *
 * It stands in `onProdutoAmazonLinkChanged`'s import closure, which reaches no
 * flow folder: only the schemas and the data layer are imported here.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  problemaAnuncioCollection,
  produtoAmazonLinkCollection,
} from '@delfrance/data/admin/collections';
import { gravarProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import { contaRefForms } from '@delfrance/data/admin/produtos';
import {
  CAMPOS_INDICE_VINCULO_AMAZON,
  CANAL_PROBLEMA_ANUNCIO,
  contaDoLinkAmazon,
  idProblemaAnuncio,
  type AlvoProblemaAnuncio,
} from '@delfrance/schemas';

type Link = Readonly<Record<string, unknown>>;

/** The listing one conta's SKU is. */
export const alvoAmazon = (contaId: string, sku: string): AlvoProblemaAnuncio => ({
  canal: CANAL_PROBLEMA_ANUNCIO.amazon,
  contaId,
  anuncioId: sku,
});

/** The SKU a link write stopped naming, from the payload alone. `null` for every other write. */
function anuncioSolto(antes: Link | null, depois: Link | null): AlvoProblemaAnuncio | null {
  const contaId = antes === null ? null : contaDoLinkAmazon(antes);
  const sku = antes?.sku;
  if (contaId === null || typeof sku !== 'string' || sku === '') return null;
  const mesmo = depois !== null && depois.sku === sku && contaDoLinkAmazon(depois) === contaId;
  return mesmo ? null : alvoAmazon(contaId, sku);
}

/**
 * Close the listing's row when NO link names its SKU any more, and leave it when
 * one does: one keys-only read on the declared `(contaAmazonOuterRef, sku)` index.
 *
 * ⚠️ It asks the links, never compares identities: two produtos linked to one SKU
 * hold links with the SAME id (`idVinculoAmazon`), so the twin that went away
 * looks exactly like the link the row came from.
 *
 * Races (root `CLAUDE.md` rule 7): both writers of a row call this AFTER the state
 * they answer for is stored (the trigger after the link is gone, the daily read
 * after the row is written), so whichever runs last sees both. A SKU linked again
 * between this read and the write gets its row back at the next daily read.
 */
export async function encerrarSeSemVinculoAmazon(
  db: Firestore,
  alvo: AlvoProblemaAnuncio,
  agoraMs: number,
): Promise<void> {
  const linha = await problemaAnuncioCollection.docRef(db, {}, idProblemaAnuncio(alvo)).get();
  const { produtoId, linkDocId }: Link = linha.data() ?? {};
  if (typeof produtoId !== 'string') return;
  const [campoConta, campoSku] = CAMPOS_INDICE_VINCULO_AMAZON;
  const vinculos = await produtoAmazonLinkCollection
    .groupQuery(db)
    .where(campoConta, 'in', contaRefForms(alvo.contaId))
    .where(campoSku, '==', alvo.anuncioId)
    .limit(1)
    .select()
    .get();
  if (vinculos.docs.length > 0) return;
  await gravarProblemaAnuncio(
    db,
    alvo,
    {
      produtoId,
      sku: alvo.anuncioId,
      linkDocId: typeof linkDocId === 'string' ? linkDocId : null,
    },
    { tipo: 'desvinculado' },
    agoraMs,
  );
}

/**
 * The trigger's arm: a SKU this link stopped naming. Free (no handle opened) for
 * every write that keeps the SKU and the conta.
 */
export async function encerrarProblemaDoLinkAmazon(
  obterDb: () => Firestore,
  antes: Link | null,
  depois: Link | null,
  agoraMs: number,
): Promise<void> {
  const alvo = anuncioSolto(antes, depois);
  if (alvo !== null) await encerrarSeSemVinculoAmazon(obterDb(), alvo, agoraMs);
}
