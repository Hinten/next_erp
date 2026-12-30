/**
 * The Amazon producer of `problemasAnuncio`, the page `/produtos/problemas`.
 *
 * Amazon sends no event for a listing's issues, so the daily stock reconcile asks
 * for them in the search it already makes ({@link registrarProblemasAmazon}): no
 * extra call. A SKU that walk does not read (an ambiguous link, stock sending
 * switched off) has no say and changes no row. An unlinked SKU is never read
 * again, so the link trigger closes its row (`encerrarProblema.ts`).
 *
 * What the issues mean is `problemaDoListingAmazon` (`@delfrance/schemas`); the
 * row's life and its races are `@delfrance/data/admin/problemas-anuncio`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { problemaAnuncioCollection } from '@delfrance/data/admin/collections';
import { gravarProblemaAnuncio } from '@delfrance/data/admin/problemas-anuncio';
import {
  SITUACAO_PROBLEMA_ANUNCIO,
  idProblemaAnuncio,
  problemaDoListingAmazon,
  type LeituraProblemaAnuncio,
} from '@delfrance/schemas';

import { lerTitularAmazon, raizDoTitularAmazon } from '../ancora/integracoesComProdutoAmazon';
import { MOTIVO_GATE_LISTING_AMAZON, type LeituraListingAmazon } from '../listings/gateListing';
import { alvoAmazon, encerrarSeSemVinculoAmazon } from './encerrarProblema';

/** One SKU Amazon answered in this walk page. */
export interface SkuLidoAmazon {
  readonly sku: string;
  /** The produto that holds the link, and that link's id. */
  readonly donoId: string;
  readonly linkDocId: string;
  readonly leitura: LeituraListingAmazon;
}

const LARGURA = 10;

/** Bring the rows of one walk page in line with what Amazon answered. Returns how many it wrote. */
export async function registrarProblemasAmazon(
  db: Firestore,
  contaId: string,
  lidos: readonly SkuLidoAmazon[],
  agoraMs: number,
): Promise<number> {
  if (lidos.length === 0) return 0;
  const vivas = await linhasVivas(db, contaId);
  const aGravar = lidos.flatMap((lido) => {
    const observacao: LeituraProblemaAnuncio =
      lido.leitura === MOTIVO_GATE_LISTING_AMAZON.naoListado
        ? { tipo: 'encerrado' }
        : problemaDoListingAmazon(lido.leitura.issues, agoraMs);
    // A healthy SKU costs nothing unless it has a row to close.
    return observacao.tipo === 'problema' ||
      vivas.has(idProblemaAnuncio(alvoAmazon(contaId, lido.sku)))
      ? [{ ...lido, observacao }]
      : [];
  });

  let gravadas = 0;
  for (let i = 0; i < aGravar.length; i += LARGURA) {
    const resultados = await Promise.all(
      aGravar.slice(i, i + LARGURA).map(async ({ sku, donoId, linkDocId, observacao }) => {
        // The page opens the family's screen: a variation's row names its parent.
        const titular = await lerTitularAmazon(db, donoId);
        const raizId = titular === null ? null : raizDoTitularAmazon(donoId, titular);
        const alvo = alvoAmazon(contaId, sku);
        const resultado = await gravarProblemaAnuncio(
          db,
          alvo,
          { produtoId: raizId ?? donoId, sku, linkDocId },
          observacao,
          agoraMs,
        );
        // The page read the link before Amazon answered. If it went away since, its
        // trigger may have run before this write, and nothing else would close the row.
        if (observacao.tipo === 'problema' && resultado !== 'inalterado') {
          await encerrarSeSemVinculoAmazon(db, alvo, agoraMs);
        }
        return resultado;
      }),
    );
    gravadas += resultados.filter((r) => r !== 'inalterado').length;
  }
  return gravadas;
}

/** The ids of the conta's rows a healthy reading may close: (situacao, contaId, detectadoEm). */
async function linhasVivas(db: Firestore, contaId: string): Promise<ReadonlySet<string>> {
  const snaps = await Promise.all(
    [SITUACAO_PROBLEMA_ANUNCIO.aberto, SITUACAO_PROBLEMA_ANUNCIO.ignorado].map((situacao) =>
      problemaAnuncioCollection
        .ref(db, {})
        .where('situacao', '==', situacao)
        .where('contaId', '==', contaId)
        .orderBy('detectadoEm', 'desc')
        .select()
        .get(),
    ),
  );
  return new Set(snaps.flatMap((s) => s.docs.map((d) => d.id)));
}
