import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Firestore, Timestamp, GeoPoint, type DocumentReference } from 'firebase-admin/firestore';
// The executable migration is imported only by this Node test, never by app runtime.
import {
  inventory,
  inventoryPlan,
  firestoreStore,
} from '../../../../tools/migrations/src/2026-09-whatsapp-contato-cliente/migrate';
import {
  executePlan,
  verifyPlan,
} from '../../../../tools/migrations/src/2026-09-whatsapp-contato-cliente/execute';
import type { WriteOperation } from '../../../../tools/migrations/src/2026-09-whatsapp-contato-cliente/execute';
import { encodeFirestore } from '../../../../tools/migrations/src/2026-09-whatsapp-contato-cliente/codec';
import {
  fingerprint,
  planWhatsappMigration,
  providerMessageId,
  registryId,
  type Raw,
} from '../../../../tools/migrations/src/2026-09-whatsapp-contato-cliente/transform';

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp') {
  throw new Error(
    'Migration Firestore tests require localhost FIRESTORE_EMULATOR_HOST and project demo-erp.',
  );
}
if (process.env.FIREBASE_DATABASE_ID && process.env.FIREBASE_DATABASE_ID !== 'default') {
  throw new Error('Migration Firestore tests require the named database default.');
}
const db = new Firestore({ projectId: project, databaseId: 'default', host, ssl: false });
// These raw refs intentionally represent imported, unknown legacy fields and subcollections.
// eslint-disable-next-line no-restricted-syntax -- Testing lossless raw migration, not schema writes.
const ref = (path: string) => db.doc(path);
// eslint-disable-next-line no-restricted-syntax -- Restricted local-emulator fixture roots only.
const collection = (path: string) => db.collection(path);
const roots = [
  'clientes',
  'integracao',
  'usuarios',
  'user',
  'chat',
  'whatsappConversas',
  'whatsappIdentidades',
  'whatsappMensagens',
  'whatsappConversaAliases',
  'whatsappVinculos',
  'webchat',
  'arquivos',
];
const T = 1_800_000_000_000;
const PHONE = '5511999998888';
const messageId = providerMessageId('migration-i', 'wamid.imported');
const options = { apply: true, finalize: true, log: (_record: unknown) => {} };
const ROOT_SENTINEL = 'SYNTHETIC-ROOT-FIELD-NOT-A-CREDENTIAL';

async function clearDocument(document: DocumentReference): Promise<void> {
  for (const children of await document.listCollections()) {
    for (const child of await children.listDocuments()) await clearDocument(child);
  }
  await document.delete();
}
async function clearFixtures(): Promise<void> {
  for (const root of roots) {
    for (const document of await collection(root).listDocuments()) await clearDocument(document);
    expect((await collection(root).get()).empty).toBe(true);
  }
}
async function seedImportedFixture(): Promise<void> {
  // A legacy root field the inventory must never read (finding #37), e.g. LI's token_id.
  await ref('integracao/migration-i').create({
    tipo: 6,
    nome: 'Fixture integration',
    token_id: ROOT_SENTINEL,
  });
  // Never read: the transform only parses these ids out of ref strings (finding #39).
  await ref('usuarios/migration-u').create({ nome: 'Operador sintético' });
  await ref('user/migration-u').create({ nome: 'Usuário sintético' });
  await ref('integracao/migration-i/credenciaisWhatsapp/synthetic').create({
    sentinel: 'SYNTHETIC-NOT-A-CREDENTIAL',
  });
  await ref('clientes/migration-c').create({
    nome: 'Cliente importado',
    telefone: PHONE,
    unknown: { keep: '01' },
  });
  await ref('arquivos/migration-media').create({
    url: 'https://example.invalid/fixture-media',
    opaque: true,
  });
  const chat = {
    origem: 'whatsapp',
    integracaoOuterRef: 'integracao/migration-i',
    clienteOuterRef: 'clientes/migration-c',
    sender_id: `5511888888888_${PHONE}`,
    estadoConversa: 0,
    data_cadastro: T,
    ultima_modificacao: T,
  };
  await ref('chat/a').create(chat);
  await ref('chat/z').create(chat);
  const message = {
    mid: 'wamid.imported',
    tipo: 'c',
    estadoEnvio: 7,
    timestamp: T,
    conteudo: '01',
    image: { image: 'documents/arquivos/migration-media' },
    custom: { untouched: '90,50' },
  };
  await ref('chat/a/mensagem/old-a').create(message);
  await ref('chat/z/mensagem/old-z').create(message);
  await ref('chat/z/mensagem/reply').create({
    tipo: 'c',
    estadoEnvio: 7,
    timestamp: T + 1000,
    context: { mensagemOuterRef: 'documents/chat/z/mensagem/old-z' },
    conteudo: 'continuidade',
  });
  await ref('chat/z/resumo/r').create({ inquiry: 'resumo' });
  await ref('chat/z/arbitrary/native/nested/leaf').create({
    timestamp: new Timestamp(1_800_000_000, 123456789),
    point: new GeoPoint(-23.5, -46.6),
    bytes: Buffer.from([0, 128, 255]),
    nativeReference: ref('chat/z/mensagem/old-z'),
    'literal.key': { $whatsappMigrationValue: 'ordinary-user-map' },
    values: [null, '01', 42, Number.NaN, Number.POSITIVE_INFINITY],
  });
}
beforeEach(async () => {
  await clearFixtures();
});
afterAll(async () => {
  await clearFixtures();
  await db.terminate();
});

describe('one-time WhatsApp migration with real Firestore storage', () => {
  it('preserves imported raw types, media, aliases and orphan subtrees; finalization reruns write nothing', async () => {
    await seedImportedFixture();
    const originalNative = (await ref('chat/z/arbitrary/native/nested/leaf').get()).data()!;
    const source = await inventory(db);
    expect(source.some((d) => d.path.includes('credenciaisWhatsapp'))).toBe(false);
    expect(source.some((d) => d.path.startsWith('arquivos/'))).toBe(false);
    expect(JSON.stringify(source)).not.toContain('SYNTHETIC-NOT-A-CREDENTIAL');
    expect(JSON.stringify(source)).not.toContain(ROOT_SENTINEL);
    expect(source.find((d) => d.path === 'integracao/migration-i')?.data).toEqual({ tipo: 6 });
    expect(source.some((d) => /^(usuarios|user)\//.test(d.path))).toBe(false);
    // A mensagem outside chat/ is a member of the group the fast inventory walks.
    await ref('webchat/migration-w/mensagem/outside').create({ conteudo: 'fora' });
    const { plan, membersOutsideChat } = await inventoryPlan(db, 'demo-erp', {}, undefined, true);
    expect(membersOutsideChat).toBe(1);
    // Same plan as the full census: every unknown document here sits under a moved chat.
    expect(plan).toEqual(planWhatsappMigration('demo-erp', source));
    // Without the census only the third-name subcollection is missing.
    const { plan: fast } = await inventoryPlan(db, 'demo-erp');
    expect(fast.deletes).toEqual(plan.deletes.filter((p) => !p.includes('/arbitrary/')));
    expect(fast.sources.map((d) => d.path)).toContain('chat/z/resumo/r');
    expect(plan.pending).toEqual([]);
    expect(plan.conflicts).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain(ROOT_SENTINEL);
    const store = firestoreStore(db);
    // The adapter reads the integracao root through the same projection.
    expect((await store.readMany(['integracao/migration-i']))[0]).toMatchObject({
      fingerprint: fingerprint({ tipo: 6 }),
      fields: ['tipo'],
    });
    // A credential cleanup (li-token-legado) landing between manifest and apply
    // no longer trips the preflight: the root is compared on `tipo` alone.
    await ref('integracao/migration-i').update({ token_id: 'rotated-by-another-window-step' });
    const copy = await executePlan(store, plan, { ...options, finalize: false });
    expect(copy.writes).toBeGreaterThan(0);
    expect(copy.deletes).toBe(0);
    expect((await ref('chat/z').get()).exists).toBe(true);
    await verifyPlan(store, plan);
    const finalized = await executePlan(store, plan, options);
    expect(finalized.writes).toBe(0);
    expect(finalized.deletes).toBeGreaterThan(0);
    await verifyPlan(store, plan, true);
    expect(await executePlan(store, plan, options)).toEqual({ writes: 0, deletes: 0 });
    expect((await collection('chat').get()).docs.map((d) => d.id)).toEqual(['a']);
    expect(
      (await ref(`whatsappConversas/${registryId('migration-i', 'migration-c')}`).get()).data()
        ?.conversaId,
    ).toBe('a');
    expect((await ref('whatsappConversaAliases/z/mensagens/old-z').get()).data()).toEqual({
      conversaId: 'a',
      mensagemId: messageId,
    });
    expect((await ref(`chat/a/mensagem/${messageId}`).get()).data()).toMatchObject({
      conteudo: '01',
      custom: { untouched: '90,50' },
      image: { image: 'documents/arquivos/migration-media' },
    });
    expect((await ref('chat/a/mensagem/reply').get()).data()?.context).toEqual({
      mensagemOuterRef: `documents/chat/a/mensagem/${messageId}`,
    });
    const native = (await ref('chat/a/arbitrary/native/nested/leaf').get()).data()!;
    expect(native.timestamp).toBeInstanceOf(Timestamp);
    expect((native.timestamp as Timestamp).isEqual(originalNative.timestamp as Timestamp)).toBe(
      true,
    );
    expect(native.point).toBeInstanceOf(GeoPoint);
    expect(native.bytes).toEqual(Buffer.from([0, 128, 255]));
    expect((native.nativeReference as DocumentReference).path).toBe(`chat/a/mensagem/${messageId}`);
    expect(native['literal.key']).toEqual({ $whatsappMigrationValue: 'ordinary-user-map' });
    expect((await ref('arquivos/migration-media').get()).data()).toEqual({
      url: 'https://example.invalid/fixture-media',
      opaque: true,
    });
    const { plan: second } = await inventoryPlan(db, 'demo-erp');
    expect(second.conflicts).toEqual([]);
    expect(second.writes).toEqual([]);
    expect(second.deletes).toEqual([]);
  });

  it('an operator change after inventory aborts before the migration writes or deletes anything', async () => {
    await seedImportedFixture();
    const plan = planWhatsappMigration('demo-erp', await inventory(db));
    await ref('chat/z').update({ interveningOperatorEdit: true });
    const before = fingerprint(await inventory(db));
    await expect(executePlan(firestoreStore(db), plan, options)).rejects.toThrow(
      'mudou desde o inventário',
    );
    expect(fingerprint(await inventory(db))).toBe(before);
    expect((await collection('whatsappConversas').get()).empty).toBe(true);
    expect((await collection('chat').get()).size).toBe(2);
  });

  it('a message or resumo born after the copy blocks the deletes', async () => {
    await seedImportedFixture();
    const { plan } = await inventoryPlan(db, 'demo-erp');
    const store = firestoreStore(db);
    await executePlan(store, plan, { ...options, finalize: false });
    expect((await ref('chat/a/resumo/r').get()).data()).toEqual({ inquiry: 'resumo' });
    for (const late of ['chat/z/resumo/late', 'chat/a/mensagem/late']) {
      await ref(late).create({ keep: true });
      await expect(executePlan(store, plan, options)).rejects.toThrow(
        `Novo documento fora do inventário: ${late}`,
      );
      await ref(late).delete();
    }
    expect((await ref('chat/z/mensagem/reply').get()).exists).toBe(true);
  });

  it('the native adapter replaces literal fields without dropping children and rejects stale deletes', async () => {
    const document = ref('chat/adapter');
    await document.create({ 'literal.key': 'old', omitted: true, preserved: { a: 1 } });
    await ref('chat/adapter/unknown/child').create({ keep: true });
    const store = firestoreStore(db);
    const stored = async () => (await store.readMany([document.path]))[0]!;
    const after = encodeFirestore({
      'literal.key': 'new',
      time: new Timestamp(123, 456000),
      bytes: Buffer.from([255]),
    }) as Raw;
    const initial = await stored();
    await document.update({ operator: 'won' });
    const replace = (from: typeof initial): WriteOperation => ({
      kind: 'replace',
      path: document.path,
      data: after,
      version: from.version,
      fields: from.fields,
    });
    const innocent: WriteOperation = { kind: 'create', path: 'chat/innocent', data: { a: 1 } };
    // One stale operation fails its whole batch: the create beside it never lands.
    for (const stale of [
      replace(initial),
      { kind: 'remove', path: document.path, version: initial.version } as const,
    ])
      await expect(store.commit([innocent, stale])).rejects.toMatchObject({ code: 9 });
    await expect(
      store.commit([innocent, { kind: 'create', path: document.path, data: {} }]),
    ).rejects.toMatchObject({ code: 6 });
    expect((await ref('chat/innocent').get()).exists).toBe(false);
    await store.commit([innocent, replace(await stored())]);
    expect((await ref('chat/innocent').get()).data()).toEqual({ a: 1 });
    expect((await stored()).fingerprint).toBe(fingerprint(after));
    expect((await document.get()).data()).not.toHaveProperty('literal');
    expect((await document.get()).data()).not.toHaveProperty('omitted');
    expect((await ref('chat/adapter/unknown/child').get()).data()).toEqual({ keep: true });
  });
});
