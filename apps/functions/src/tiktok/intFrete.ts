import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { intFreteContaSync } from '@delfrance/data/admin/frete';
import { integracaoMeta, VINCULO_INT_FRETE_CONTA } from '@delfrance/schemas';
import { getDb } from '../lib/admin';

export const syncIntFreteTikTok = intFreteContaSync(VINCULO_INT_FRETE_CONTA.tiktok);

export const onIntegracaoTikTokChanged = onDocumentWritten(
  {
    document: `${integracaoMeta.collectionPath}/{integracaoId}`,
    database: process.env.FIREBASE_DATABASE_ID ?? 'default',
    retry: true,
  },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!syncIntFreteTikTok.deveReconciliar(before, after)) return;
    await syncIntFreteTikTok.reconciliarIntFreteDaConta(getDb(), event.params.integracaoId);
  },
);
