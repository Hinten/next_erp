// @vitest-environment node
import { deleteApp, initializeApp } from 'firebase/app';
import { initializeFirestore } from 'firebase/firestore';
import {
  deleteApp as deleteAdminApp,
  initializeApp as initializeAdminApp,
} from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import { buildTopProductsPipeline } from '../lib/reports/topProducts';
import { buildTopProductsIndexProbePipeline } from '../scripts/check-top-products-indexes.mjs';

// Offline: building a pipeline contacts nothing, and none is executed here.
const webApp = initializeApp({ projectId: 'demo-erp' }, 'top-products-parity');
const adminApp = initializeAdminApp({ projectId: 'demo-erp' }, 'top-products-parity');
const web = initializeFirestore(webApp, {}, 'default');
const admin = getFirestore(adminApp, 'default');
afterAll(() => Promise.all([deleteApp(webApp), deleteAdminApp(adminApp)]));

/** Both SDKs keep the built stages on the pipeline; neither types the field. */
function stageNames(pipeline: object) {
  const { stages } = pipeline as { stages: ({ _name: string } | { name: string })[] };
  return stages.map((stage) => ('_name' in stage ? stage._name : stage.name));
}

describe('the shared best-sellers query on both real SDKs', () => {
  it.each([[[]], [['shopa', 'ShopA', 'shopa']]])(
    'builds the same stages for accounts %j',
    (accountIds) => {
      const filters = {
        startUs: 1768003200000000,
        endExclusiveUs: 1768176000000000,
        estados: [ESTADO_PEDIDO.pago, ESTADO_PEDIDO.finalizado],
        accountIds,
        ehSaida: true,
      };
      const stages = ['collection', 'where', 'sort', 'select', 'unnest', 'unnest', 'aggregate'];
      expect(stageNames(buildTopProductsPipeline(web, filters))).toEqual(stages);
      expect(stageNames(buildTopProductsIndexProbePipeline(admin, filters))).toEqual(stages);
    },
  );
});
