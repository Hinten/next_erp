import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { type DocumentData, type Firestore, getFirestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import {
  buildModificationEntry,
  recordModification,
  type ModificationHistorySource,
} from '../lib/modificationHistory';
import { WAIT_LABELS, waitForTrigger, waitForTriggerThenSettle } from '../testing/emulatorWaits';
import { operacaoHistorySource } from './onOperacaoChanged';
import { regraImpostoHistorySource } from './onRegraImpostoChanged';

/**
 * The operação modification history (#650). The end-to-end block writes real
 * documents and lets the REAL triggers fire: only that catches a wrong
 * `document` pattern, a missing `database` or an event type nothing routes to.
 * The second block pins the parent guard directly, without racing a cascade.
 *
 * The acting user is not asserted: the emulator hardcodes `authId` (see
 * `../pedidos/pedidoHistory.storage.test.ts`).
 */
const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const projectId = process.env.GCLOUD_PROJECT ?? 'demo-erp';

function getDb(): Firestore {
  const app = getApps()[0] ?? initializeApp({ projectId });
  return getFirestore(app, process.env.FIREBASE_DATABASE_ID ?? 'default');
}

function freshId(prefix: string) {
  return `${prefix}${randomUUID().replace(/-/g, '')}`;
}

function operacaoRef(db: Firestore, operacaoId: string) {
  return db.collection('operacao').doc(operacaoId);
}

function historyRef(db: Firestore, operacaoId: string) {
  return operacaoRef(db, operacaoId).collection('historicoDeModificacoes');
}

/** Wait for `minRows` rows; `settle` holds still first, so an exact total can fail. */
async function waitForRows(
  db: Firestore,
  operacaoId: string,
  minRows: number,
  { settle = false } = {},
): Promise<DocumentData[]> {
  const wait = settle ? waitForTriggerThenSettle : waitForTrigger;
  const snap = await wait(
    () => historyRef(db, operacaoId).get(),
    (s) => s.size >= minRows,
    `${minRows} historicoDeModificacoes row(s)`,
    (s) => `saw ${s.size}`,
    { label: WAIT_LABELS.historicoDeModificacoes },
  );
  return snap.docs.map((d) => d.data());
}

function novaOperacao(): DocumentData {
  return {
    nome: 'Venda padrão',
    naturezaDaOperacao: 'Venda de mercadoria',
    tipo: '1',
    ehServico: false,
    ehExterior: false,
    ehConsumidorFinal: true,
    cfop: '5102',
    cfopInterestadual: '6102',
    ultimaModificacao: 1_790_000_000_000,
  };
}

describe.skipIf(!EMULATED)('operação modification history (emulator, end-to-end)', () => {
  it('records creates and edits of the operação, and skips a save that only moves the stamp', async () => {
    const db = getDb();
    const operacaoId = freshId('op');
    const ref = operacaoRef(db, operacaoId);

    await ref.set(novaOperacao());
    const [criacao] = await waitForRows(db, operacaoId, 1);
    expect(criacao).toMatchObject({
      subcolecao: null,
      docId: operacaoId,
      kind: 'create',
      path: `operacao/${operacaoId}`,
    });

    await ref.update({ ultimaModificacao: 1_790_000_000_001 });
    await ref.update({ cfop: '5405', ultimaModificacao: 1_790_000_000_002 });

    // Exactly two: the stamp-only save in between left nothing.
    const rows = await waitForRows(db, operacaoId, 2, { settle: true });
    expect(rows).toHaveLength(2);
    const edicao = rows.find((r) => r.kind === 'update');
    expect(edicao?.campos).toEqual(['cfop']);
    expect(edicao?.changes).toEqual({ cfop: { old: '5102', new: '5405' } });

    // A real Timestamp, six calendar years on: the TTL policy ignores a number.
    const eventoMs = Math.ceil(edicao?.timestamp / 1000);
    const esperado = new Date(eventoMs);
    esperado.setUTCFullYear(esperado.getUTCFullYear() + 6);
    expect(edicao?.expiraEm.toMillis()).toBe(esperado.getTime());
  });

  it('records a regra under the OPERAÇÃO, and keeps the row of a deleted regra forever', async () => {
    const db = getDb();
    const operacaoId = freshId('op');
    await operacaoRef(db, operacaoId).set(novaOperacao());

    const regraId = freshId('reg');
    const regra = operacaoRef(db, operacaoId).collection('regras').doc(regraId);
    await regra.set({ nome: 'Regra especial', ncms: ['61091000'] });
    await waitForRows(db, operacaoId, 2);
    await regra.delete();

    const rows = await waitForRows(db, operacaoId, 3);
    const daRegra = rows.filter((r) => r.subcolecao === 'regras');
    expect(daRegra.map((r) => r.kind).sort()).toEqual(['create', 'delete']);
    for (const row of daRegra) {
      expect(row).toMatchObject({
        docId: regraId,
        path: `operacao/${operacaoId}/regras/${regraId}`,
      });
    }

    const exclusao = daRegra.find((r) => r.kind === 'delete');
    expect(exclusao?.changes.ncms).toEqual({ old: ['61091000'], new: null });
    expect(exclusao).not.toHaveProperty('expiraEm');
  });

  it('leaves no orphaned row when the operação is deleted with its regras', async () => {
    const db = getDb();
    const operacaoId = freshId('op');
    const ref = operacaoRef(db, operacaoId);
    await ref.set(novaOperacao());
    await ref.collection('regras').doc(freshId('reg')).set({ nome: 'Regra especial' });
    await waitForRows(db, operacaoId, 2);

    await ref.delete();

    const restantes = await waitForTriggerThenSettle(
      () => historyRef(db, operacaoId).get(),
      (s) => s.empty,
      'the operação delete to sweep its history',
      (s) => `saw ${s.size}`,
    );
    expect(restantes.docs.map((d) => d.data().kind)).toEqual([]);
  });
});

/** Runs one event through a source the way `makeModificationHistoryTrigger` does. */
async function registrar(
  db: Firestore,
  source: ModificationHistorySource,
  params: Record<string, string>,
  before: DocumentData | undefined,
  after: DocumentData | undefined,
): Promise<boolean> {
  const { parentId, docId, path } = source.resolve(params);
  const entry = buildModificationEntry({
    before,
    after,
    ignore: source.ignoreFields,
    path,
    subcolecao: source.subcolecao,
    docId,
    eventId: freshId('evt'),
    eventTimeMicros: 1_790_000_000_000_000,
    usuarioOuterRef: null,
  });
  if (entry === null) throw new Error('fixture produced an empty diff');
  return recordModification(db, source.root, parentId, entry, {
    requireParentExists: source.requireParentExists,
  });
}

describe.skipIf(!EMULATED)('operação history parent guard (emulator)', () => {
  const casos: ReadonlyArray<[string, ModificationHistorySource, DocumentData | undefined]> = [
    ["the operação's own delete", operacaoHistorySource, undefined],
    ['a late operação edit', operacaoHistorySource, { nome: 'B' }],
    ['a regra delete', regraImpostoHistorySource, undefined],
    ['a late regra edit', regraImpostoHistorySource, { nome: 'B' }],
  ];

  it.each(casos)(
    '%s is dropped when the operação is gone, recorded when it exists',
    async (_nome, source, after) => {
      const db = getDb();
      const ausente = freshId('gone');
      const before = { nome: 'A' };
      expect(await registrar(db, source, { operacaoId: ausente, docId: 'r1' }, before, after)).toBe(
        false,
      );
      expect((await historyRef(db, ausente).get()).empty).toBe(true);

      const existente = freshId('op');
      await operacaoRef(db, existente).set(novaOperacao());
      expect(
        await registrar(db, source, { operacaoId: existente, docId: 'r1' }, before, after),
      ).toBe(true);
    },
  );
});
