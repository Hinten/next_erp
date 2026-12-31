import { mlDocumentId } from '@delfrance/schemas/mercado-livre';
import { tabelaDeMedidasCollection } from '../collections';
import { CatalogoError, type LeituraCatalogo } from './leitura';

/** A size chart as the ERP stores it, for every account and channel. */
export async function lerTabelaDeMedidas(ctx: LeituraCatalogo, tabMediId: string) {
  const ref = tabelaDeMedidasCollection.docRef(ctx.db, {}, mlDocumentId.parse(tabMediId));
  const snap = await ctx.tx.get(ref);
  if (!snap.exists) throw new CatalogoError('Tabela de medidas não encontrada.');
  return { tabela: tabelaDeMedidasCollection.parseRead(snap.data(), ref.path), ref };
}
