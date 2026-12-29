import { randomUUID } from 'node:crypto';
import { it, expect, vi } from 'vitest';
import {
  mcpRecords,
  produtoCollection,
  usuarioCollection,
  tabelaDeMedidasCollection,
  mlChartSyncCollection,
  mlChartOperationCollection,
} from '@delfrance/data/admin/collections';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { operationContext, acquireOperation } from './sizeChartOperation';

it.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)(
  'checks reviewed impact and seller in the reservation transaction, including legacy links',
  async () => {
    const db = getAdminFirestore();
    const uid = randomUUID(),
      operationId = randomUUID(),
      tabMediId = randomUUID(),
      integracaoId = randomUUID();
    const actor = usuarioCollection.docRef(db, {}, uid);
    const proposal = mcpRecords.proposals.docRef(db, {}, operationId);
    const product = produtoCollection.docRef(db, {}, randomUUID());
    const table = tabelaDeMedidasCollection.docRef(db, {}, tabMediId);
    const control = mlChartSyncCollection.docRef(db, { tabMediId }, integracaoId);
    const op = mlChartOperationCollection.docRef(db, { tabMediId, integracaoId }, operationId);
    const chart = { nome: 'Shirts', domain_id: 'MLB-T_SHIRTS', rows: [] };
    const send = {
      operationId,
      integracaoId,
      tabMediId,
      chartIndex: 0,
      chart,
      reviewedSellerId: 12,
      reviewedBaseline: null,
    };
    const reserve = (seller = 12) =>
      acquireOperation(
        operationContext(db, tabMediId, integracaoId),
        operationId,
        0,
        chart,
        'sync',
        seller,
        uid,
      );
    vi.stubEnv('ERP_MCP_ENABLED', '1');
    try {
      await actor.set({ isSuperUser: true, ativo: true });
      await table.set({ tabelasDeMedidasMercadoLivre: { [integracaoId]: { tabelas: [chart] } } });
      await proposal.set({
        uid,
        json: JSON.stringify({
          tool: 'preparar_envio_tabela_ml',
          status: 'sending',
          preview: { impacto: [] },
          send,
        }),
      });
      await expect(reserve(13)).rejects.toMatchObject({ code: 'CHART_CONFLICT' });
      for (const prefix of ['', 'documents/']) {
        await product.set({
          nome: 'Linked',
          tabelaDeMedidasModaUid: prefix + 'tabMedi/' + tabMediId,
        });
        await expect(reserve()).rejects.toMatchObject({ code: 'CHART_CONFLICT' });
      }
      expect((await op.get()).exists).toBe(false);
      await product.delete();
      for (const access of [
        { isSuperUser: false, ativo: true, colaborador: true },
        { isSuperUser: true, ativo: false },
      ]) {
        await actor.set(access);
        await expect(reserve()).rejects.toMatchObject({ code: 'CHART_CONFLICT' });
      }
      await actor.set({ isSuperUser: true, ativo: true });
      await expect(reserve()).resolves.toMatchObject({ reviewedSellerId: 12, status: 'pending' });
    } finally {
      vi.unstubAllEnvs();
      await Promise.all([actor, proposal, product, table, control, op].map((ref) => ref.delete()));
    }
  },
);
