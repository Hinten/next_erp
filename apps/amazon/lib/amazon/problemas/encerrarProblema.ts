/**
 * The link trigger's half of `problemasAnuncio` on Amazon: a SKU no link names is
 * never read by the daily walk again (`registrarProblemas.ts`), so losing the link
 * is what closes its row.
 *
 * It stands in `onProdutoAmazonLinkChanged`'s import closure, which reaches no
 * flow folder: only the schemas and the data layer are imported here.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { problemaAnuncioCollection } from '@delfrance/data/admin/collections';
import { gravarProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import {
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
 * Close the row of a SKU this link no longer names. Free (no handle opened) for
 * every write that keeps the SKU and the conta.
 *
 * ⚠️ Only the link the row came from closes it: a duplicate link going away says
 * nothing. If the SKU is still linked elsewhere, the next daily read opens the
 * row again.
 */
export async function encerrarProblemaDoLinkAmazon(
  obterDb: () => Firestore,
  linkDocId: string,
  antes: Link | null,
  depois: Link | null,
  agoraMs: number,
): Promise<void> {
  const alvo = anuncioSolto(antes, depois);
  if (alvo === null) return;
  const db = obterDb();
  const linha = await problemaAnuncioCollection.docRef(db, {}, idProblemaAnuncio(alvo)).get();
  const produtoId: unknown = linha.data()?.produtoId;
  if (typeof produtoId !== 'string') return;
  await gravarProblemaAnuncio(
    db,
    alvo,
    { produtoId, sku: alvo.anuncioId, linkDocId },
    { tipo: 'desvinculado' },
    agoraMs,
  );
}
