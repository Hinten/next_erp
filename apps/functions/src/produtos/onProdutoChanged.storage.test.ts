import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { type Firestore, Timestamp, getFirestore } from 'firebase-admin/firestore';
import {
  MOTIVO_RESOLUCAO_RECEITA_KIT,
  RETENCAO_HISTORICO_PRODUTO_DIAS,
  chaveAvisoReceitaKitShopee,
  chaveReceitaKitErp,
  linhaVariacaoDeKit,
  toOuterRef,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { recordProdutoModificationAndPropagate } from './onProdutoChanged';

// Integration test — requires the firestore emulator. Drives the I/O core
// directly (the trigger wrapper needs no emulation: its guards are unit-tested
// and it only forwards to the core). Skipped bare, same idiom as the
// sincronizarEstoquePedido / onProdutoDeleted storage suites.
const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const projectId = process.env.GCLOUD_PROJECT ?? 'demo-erp';

function getDb(): Firestore {
  const app = getApps()[0] ?? initializeApp({ projectId });
  return getFirestore(app, process.env.FIREBASE_DATABASE_ID ?? 'default');
}

function freshId(prefix = 'p') {
  return `${prefix}${randomUUID().replace(/-/g, '')}`;
}

/**
 * Fixed event time for every test call — mirrors the CloudEvent `event.time`
 * the wrapper passes; a constant so the redelivery assertions can compare
 * content-identical docs (timestamp included).
 */
const EVENT_TIME_MICROS = Date.parse('2026-07-21T12:00:00.000Z') * 1000;

/**
 * The `historicoDeModificacoes` entries THIS test wrote by calling the core
 * directly — never the whole subcollection.
 *
 * The header above says the trigger wrapper needs no emulation. That was true
 * when this suite ran on firestore alone, but `ci-storage.yml` boots the
 * FUNCTIONS emulator too (`--only firestore,storage,functions`), so the real
 * `onProdutoChanged` is live: every `set()` on a produto here is a produto
 * write, fires it, and appends its own `create` entry. Counting the whole
 * subcollection therefore races that delivery — `toBe(1)` passes only when the
 * trigger has not landed yet, and the `empty` assertions fail once it does.
 *
 * The trigger stamps `timestamp` from the CloudEvent's real time while every
 * direct call here passes the fixed {@link EVENT_TIME_MICROS}, so filtering on
 * it isolates the core's own writes. The assertions stay meaningful: they still
 * fail if the core writes extra entries, or none.
 */
async function coreEntries(db: Firestore, produtoId: string) {
  const snap = await db
    .collection('produtos')
    .doc(produtoId)
    .collection('historicoDeModificacoes')
    .get();
  return snap.docs.filter((d) => d.data().timestamp === EVENT_TIME_MICROS);
}

describe.skipIf(!EMULATED)('onProdutoChanged core (emulator)', () => {
  it('records ONE entry for a parent precos+custo change, no legacy docs', async () => {
    const db = getDb();
    const produtoId = freshId();
    const eventId = freshId('evt');
    await db.collection('produtos').doc(produtoId).set({ nome: 'Produto', paiId: null });

    const before = { nome: 'Produto', paiId: null, precos: { l1: { valor: 10 } }, custo: 5 };
    const after = { nome: 'Produto', paiId: null, precos: { l1: { valor: 20 } }, custo: 10 };
    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    const entryRef = db
      .collection('produtos')
      .doc(produtoId)
      .collection('historicoDeModificacoes')
      .doc(eventId);
    const entrySnap = await entryRef.get();
    expect(entrySnap.exists).toBe(true);
    const entry = entrySnap.data()!;
    expect(entry.kind).toBe('update');
    expect(entry.campos).toEqual(['custo', 'precos']);
    expect(entry.changes.precos).toEqual({
      old: { l1: { valor: 10 } },
      new: { l1: { valor: 20 } },
    });
    expect(entry.changes.custo).toEqual({ old: 5, new: 10 });
    expect(entry.timestamp).toBe(EVENT_TIME_MICROS);

    expect(await coreEntries(db, produtoId)).toHaveLength(1);

    // The legacy per-lista/per-custo subcollections this trigger used to write
    // are GONE — this PR replaces them with the single unified entry above.
    const legacyPrecos = await db
      .collection('produtos')
      .doc(produtoId)
      .collection('historicoDePrecos')
      .get();
    expect(legacyPrecos.empty).toBe(true);

    const legacyCusto = await db
      .collection('produtos')
      .doc(produtoId)
      .collection('historicoDeCusto')
      .get();
    expect(legacyCusto.empty).toBe(true);
  });

  it('redelivery (same event) rewrites a content-identical entry, never a duplicate', async () => {
    const db = getDb();
    const produtoId = freshId();
    const eventId = freshId('evt');
    await db.collection('produtos').doc(produtoId).set({ nome: 'Produto', paiId: null });

    const before = { nome: 'Produto', paiId: null, precos: { l1: { valor: 10 } } };
    const after = { nome: 'Produto', paiId: null, precos: { l1: { valor: 20 } } };
    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    const entryRef = db
      .collection('produtos')
      .doc(produtoId)
      .collection('historicoDeModificacoes')
      .doc(eventId);
    const firstDelivery = (await entryRef.get()).data();

    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );
    const redelivered = (await entryRef.get()).data();
    expect(redelivered).toEqual(firstDelivery);

    expect(await coreEntries(db, produtoId)).toHaveLength(1);
  });

  it('a create (before undefined) has kind "create" and null "old" sides', async () => {
    const db = getDb();
    const produtoId = freshId();
    const eventId = freshId('evt');

    const after = { nome: 'Novo Produto', paiId: null, precos: { l1: { valor: 20 } }, custo: 10 };
    await db.collection('produtos').doc(produtoId).set(after);
    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      undefined,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    const entry = (
      await db
        .collection('produtos')
        .doc(produtoId)
        .collection('historicoDeModificacoes')
        .doc(eventId)
        .get()
    ).data()!;
    expect(entry.kind).toBe('create');
    expect(entry.changes.nome).toEqual({ old: null, new: 'Novo Produto' });
    expect(entry.changes.precos.old).toBeNull();
    expect(entry.changes.custo).toEqual({ old: null, new: 10 });
  });

  it('propagates precos to a differing child, leaves an identical child untouched', async () => {
    const db = getDb();
    const parentId = freshId('parent');
    const childSame = freshId('childsame');
    const childDiff = freshId('childdiff');
    const eventId = freshId('evt');

    // Stored as `after`: the copy reads the parent as it is now, not the event.
    await db
      .collection('produtos')
      .doc(parentId)
      .set({ nome: 'Pai', paiId: null, precos: { l1: { valor: 20 } } });
    await db
      .collection('produtos')
      .doc(childSame)
      .set({ nome: 'Igual', paiId: parentId, precos: { l1: { valor: 20 } } });
    await db
      .collection('produtos')
      .doc(childDiff)
      .set({ nome: 'Diferente', paiId: parentId, precos: { l1: { valor: 5 } } });

    const before = { nome: 'Pai', paiId: null, precos: { l1: { valor: 10 } } };
    const after = { nome: 'Pai', paiId: null, precos: { l1: { valor: 20 } } };
    await recordProdutoModificationAndPropagate(
      db,
      parentId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    const same = (await db.collection('produtos').doc(childSame).get()).data()!;
    const diff = (await db.collection('produtos').doc(childDiff).get()).data()!;
    expect(same.precos).toEqual({ l1: { valor: 20 } });
    expect(diff.precos).toEqual({ l1: { valor: 20 } });
  });

  it('propagatePriceToChildren=false records the entry but skips propagation', async () => {
    const db = getDb();
    const parentId = freshId('parentnp');
    const childId = freshId('childnp');
    const eventId = freshId('evt');

    await db
      .collection('produtos')
      .doc(parentId)
      .set({ nome: 'Pai sem propagação', paiId: null, propagatePriceToChildren: false });
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Filho', paiId: parentId, precos: { l1: { valor: 5 } } });

    const before = { nome: 'Pai sem propagação', paiId: null, precos: null };
    const after = {
      nome: 'Pai sem propagação',
      paiId: null,
      precos: { l1: { valor: 30 } },
      propagatePriceToChildren: false,
    };
    await recordProdutoModificationAndPropagate(
      db,
      parentId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    expect(await coreEntries(db, parentId)).not.toHaveLength(0);

    const child = (await db.collection('produtos').doc(childId).get()).data()!;
    expect(child.precos).toEqual({ l1: { valor: 5 } }); // untouched
  });

  it('re-enabling propagation synchronizes independent child prices even when the parent map is unchanged', async () => {
    const db = getDb();
    const parentId = freshId('parent-reenable');
    const childId = freshId('child-reenable');
    const parentPrecos = { l1: { valor: 30 } };
    await db
      .collection('produtos')
      .doc(parentId)
      .set({ nome: 'Pai', paiId: null, precos: parentPrecos, propagatePriceToChildren: false });
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Filho independente', paiId: parentId, precos: { l1: { valor: 5 } } });
    await db.collection('produtos').doc(parentId).update({ propagatePriceToChildren: true });

    await recordProdutoModificationAndPropagate(
      db,
      parentId,
      { nome: 'Pai', paiId: null, precos: parentPrecos, propagatePriceToChildren: false },
      { nome: 'Pai', paiId: null, precos: parentPrecos, propagatePriceToChildren: true },
      freshId('evt'),
      EVENT_TIME_MICROS,
    );

    expect((await db.collection('produtos').doc(childId).get()).data()?.precos).toEqual(
      parentPrecos,
    );
  });

  it('a delayed re-enable delivery propagates the current parent map, never its stale snapshot', async () => {
    const db = getDb();
    const parentId = freshId('parent-delayed');
    const childId = freshId('child-delayed');
    const oldPrecos = { l1: { valor: 30 } };
    const currentPrecos = { l1: { valor: 40 } };
    await db.collection('produtos').doc(parentId).set({
      nome: 'Pai',
      paiId: null,
      precos: currentPrecos,
      propagatePriceToChildren: true,
    });
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Filho', paiId: parentId, precos: { l1: { valor: 5 } } });

    await recordProdutoModificationAndPropagate(
      db,
      parentId,
      { nome: 'Pai', paiId: null, precos: oldPrecos, propagatePriceToChildren: false },
      { nome: 'Pai', paiId: null, precos: oldPrecos, propagatePriceToChildren: true },
      freshId('evt-delayed'),
      EVENT_TIME_MICROS,
    );

    expect((await db.collection('produtos').doc(childId).get()).data()?.precos).toEqual(
      currentPrecos,
    );
  });

  it('a late price event propagates the current parent map, never its stale snapshot', async () => {
    const db = getDb();
    const parentId = freshId('parent-late');
    const childId = freshId('child-late');
    const pai = { nome: 'Pai', paiId: null };
    const atual = { l1: { valor: 30 } };
    await db
      .collection('produtos')
      .doc(parentId)
      .set({ ...pai, precos: atual });
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Filho', paiId: parentId, precos: { l1: { valor: 10 } } });

    await recordProdutoModificationAndPropagate(
      db,
      parentId,
      { ...pai, precos: { l1: { valor: 10 } } },
      { ...pai, precos: { l1: { valor: 20 } } },
      freshId('evt-late'),
      EVENT_TIME_MICROS,
    );

    expect((await db.collection('produtos').doc(childId).get()).data()?.precos).toEqual(atual);
  });

  it('an Admin-SDK child write changing ONLY precos records no entry (echo suppressed)', async () => {
    const db = getDb();
    const childId = freshId('echo');
    const eventId = freshId('evt');
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Variação', paiId: 'algumPai', precos: { l1: { valor: 5 } } });

    const before = { nome: 'Variação', paiId: 'algumPai', precos: { l1: { valor: 5 } } };
    const after = { nome: 'Variação', paiId: 'algumPai', precos: { l1: { valor: 20 } } };
    await recordProdutoModificationAndPropagate(
      db,
      childId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    expect(await coreEntries(db, childId)).toHaveLength(0);
  });

  it('an authenticated child price edit records a reversible precos entry', async () => {
    const db = getDb();
    const childId = freshId('operator-price');
    const eventId = freshId('evt');
    const before = { nome: 'Variação', paiId: 'algumPai', precos: { l1: { valor: 5 } } };
    const after = { nome: 'Variação', paiId: 'algumPai', precos: { l1: { valor: 20 } } };
    await db.collection('produtos').doc(childId).set(after);

    await recordProdutoModificationAndPropagate(
      db,
      childId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
      'documents/usuarios/u1',
    );

    const entries = await coreEntries(db, childId);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.data()).toMatchObject({
      campos: ['precos'],
      usuarioOuterRef: 'documents/usuarios/u1',
      changes: { precos: { old: before.precos, new: after.precos } },
    });
  });

  it('a child write changing nome records an entry without precos in campos', async () => {
    const db = getDb();
    const childId = freshId('rename');
    const eventId = freshId('evt');
    await db
      .collection('produtos')
      .doc(childId)
      .set({ nome: 'Antigo', paiId: 'algumPai', precos: { l1: { valor: 5 } } });

    const before = { nome: 'Antigo', paiId: 'algumPai', precos: { l1: { valor: 5 } } };
    const after = { nome: 'Novo', paiId: 'algumPai', precos: { l1: { valor: 20 } } };
    await recordProdutoModificationAndPropagate(
      db,
      childId,
      before,
      after,
      eventId,
      EVENT_TIME_MICROS,
    );

    const entries = await coreEntries(db, childId);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!.data();
    expect(entry.campos).toEqual(['nome']);
  });

  // The TTL policy on `historicoDeModificacoes` only fires on a real Timestamp —
  // a numeric epoch is silently ignored and the row lives forever. The unit tests
  // prove a Date is stamped; only a round trip through the SDK proves what LANDS.
  it('stamps an ordinary entry with a Timestamp expiry the TTL policy can act on', async () => {
    const db = getDb();
    const produtoId = freshId('ttl');
    const eventId = freshId('evt');
    await db.collection('produtos').doc(produtoId).set({ nome: 'Depois', paiId: null });

    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      { nome: 'Antes', paiId: null },
      { nome: 'Depois', paiId: null },
      eventId,
      EVENT_TIME_MICROS,
    );

    const stored = (
      await db
        .collection('produtos')
        .doc(produtoId)
        .collection('historicoDeModificacoes')
        .doc(eventId)
        .get()
    ).get('expiraEm');
    expect(stored).toBeInstanceOf(Timestamp);
    expect((stored as Timestamp).toMillis()).toBe(
      EVENT_TIME_MICROS / 1000 + RETENCAO_HISTORICO_PRODUTO_DIAS * 86_400_000,
    );
  });

  it('stores no expiry on a price/cost entry, which is kept forever', async () => {
    const db = getDb();
    const produtoId = freshId('ttlkeep');
    const eventId = freshId('evt');
    await db.collection('produtos').doc(produtoId).set({ nome: 'P', paiId: null, custo: 12 });

    await recordProdutoModificationAndPropagate(
      db,
      produtoId,
      { nome: 'P', paiId: null, custo: 10 },
      { nome: 'P', paiId: null, custo: 12 },
      eventId,
      EVENT_TIME_MICROS,
    );

    const snap = await db
      .collection('produtos')
      .doc(produtoId)
      .collection('historicoDeModificacoes')
      .doc(eventId)
      .get();
    expect(snap.get('campos')).toEqual(['custo']);
    expect(snap.get('expiraEm')).toBeUndefined();
  });

  it('is a no-op for a delete event (after undefined) — no entry, no propagation', async () => {
    const db = getDb();
    const produtoId = freshId('deleted');
    const eventId = freshId('evt');
    const before = { nome: 'Deletado', paiId: null, precos: { l1: { valor: 5 } } };

    await expect(
      recordProdutoModificationAndPropagate(
        db,
        produtoId,
        before,
        undefined,
        eventId,
        EVENT_TIME_MICROS,
      ),
    ).resolves.toBeUndefined();

    // No `set()` in this test, so no produto doc and no trigger delivery — the
    // subcollection can only hold what the core wrote, which is nothing.
    expect(await coreEntries(db, produtoId)).toHaveLength(0);
  });
});

/**
 * The sole member's mirror (#1398, PR 7b).
 *
 * ⚠️ Against a REAL Firestore, deliberately: the write carries a
 * `lastUpdateTime` precondition, and a stubbed `updateTime` proves nothing about
 * whether the emulator accepts it. These assert the three outcomes that decide
 * data — written, declined, untouched. The two error branches are unit tests
 * (`onProdutoChanged.test.ts`), because a losing precondition needs a write
 * between the read and the update that no emulator test can interleave.
 */
describe.skipIf(!EMULATED)('onProdutoChanged core — the sole member mirror (emulator)', () => {
  /** A parent + its sole member, both already in step. */
  async function familiaDeUm(db: Firestore, membro: Record<string, unknown> = {}) {
    const paiId = freshId();
    const filhoId = freshId('c');
    const pai = { nome: 'Bandeja', sku: 'BAN-1', paiId: null, filhoUnicoId: filhoId };
    await db.collection('produtos').doc(paiId).set(pai);
    await db
      .collection('produtos')
      .doc(filhoId)
      .set({ nome: 'Bandeja', sku: 'BAN-1', paiId, ...membro });
    return { paiId, filhoId, pai };
  }

  /**
   * Drive the core the way a real trigger reaches it.
   *
   * ⚠️ **`after` is PERSISTED first, and that is not a formality.** A Firestore
   * trigger fires *because* the document was written, so by the time the core runs
   * the parent already holds `after`. The mirror derives its patch from the parent
   * as it is NOW — that re-read is what makes two out-of-order deliveries converge
   * instead of the older one reverting the newer — so a test that passes `after`
   * without writing it is describing a delivery that cannot happen, and would
   * report the mirror as broken.
   *
   * The parent write is a plain `set` on the emulator, which fires the REAL
   * `onProdutoChanged` as well; that is already true of every `set` in this file
   * and is why `coreEntries` filters on the fixed event time.
   */
  const correr = async (db: Firestore, id: string, before: unknown, after: unknown) => {
    await db
      .collection('produtos')
      .doc(id)
      .set(after as Record<string, unknown>);
    return recordProdutoModificationAndPropagate(
      db,
      id,
      before as never,
      after as never,
      freshId('evt'),
      EVENT_TIME_MICROS,
    );
  };

  it('carries a renamed parent onto the member that still held the old name', async () => {
    const db = getDb();
    const { paiId, filhoId, pai } = await familiaDeUm(db);

    await correr(db, paiId, pai, { ...pai, nome: 'Bandeja Decorativa' });

    const filho = await db.collection('produtos').doc(filhoId).get();
    expect(filho.data()?.nome).toBe('Bandeja Decorativa');
    // The member is the sellable unit — its `sku` is what the Balanço scan and
    // the ML order resolver match — so an untouched field must stay untouched.
    expect(filho.data()?.sku).toBe('BAN-1');
  });

  // ⚠️ The member shows up as a row in the Variações tab, so this is reachable
  // by an ordinary operator. A straight copy would undo their edit silently.
  it('leaves a member the operator renamed alone', async () => {
    const db = getDb();
    const { paiId, filhoId, pai } = await familiaDeUm(db, { nome: 'nome do operador' });

    await correr(db, paiId, pai, { ...pai, nome: 'Bandeja Decorativa' });

    const filho = await db.collection('produtos').doc(filhoId).get();
    expect(filho.data()?.nome).toBe('nome do operador');
  });

  // ⚠️ Zero extra reads AND zero writes: the mirror is decided by a pure diff
  // before the member is ever fetched. `custo` is not mirrored, and this is the
  // common case — most produto saves move nothing the member copies.
  it('does not touch the member when the parent moved nothing mirrored', async () => {
    const db = getDb();
    const { paiId, filhoId, pai } = await familiaDeUm(db);
    // ⚠️ Read AFTER seeding, and the run below writes the parent, never the
    // member — so this stamp is the one the assertion is entitled to compare.
    const antes = await db.collection('produtos').doc(filhoId).get();

    await correr(db, paiId, { ...pai, custo: 5 }, { ...pai, custo: 9 });

    const depois = await db.collection('produtos').doc(filhoId).get();
    expect(depois.updateTime?.isEqual(antes.updateTime!)).toBe(true);
  });

  // ⚠️ The field that costs money rather than confusion: a kit's availability is
  // `min` over its components, computed from the produto the surface reads — the
  // member. A stale map advertises stock the kit cannot assemble.
  it('carries an edited kit composition, map and keys together', async () => {
    const db = getDb();
    const componente = (quantidade: number) => ({ quantidade, limitarEstoque: true, timestamp: 1 });
    const { paiId, filhoId, pai } = await familiaDeUm(db, {
      ehKit: true,
      componentesKit: { 'comp-1': componente(1) },
      componentesKitKeys: ['comp-1'],
    });
    const antes = { ...pai, ehKit: true, componentesKit: { 'comp-1': componente(1) } };

    await correr(db, paiId, antes, {
      ...antes,
      componentesKit: { 'comp-1': componente(1), 'comp-2': componente(2) },
    });

    const filho = (await db.collection('produtos').doc(filhoId).get()).data()!;
    expect(filho.componentesKit['comp-2'].quantidade).toBe(2);
    // Sorted and rewritten in the same patch — an `array-contains` query reads
    // these keys, so a map that moved without them is a kit nothing can find.
    expect(filho.componentesKitKeys).toEqual(['comp-1', 'comp-2']);
  });

  // ⚠️ `precos` has its own propagation with an operator opt-out. The mirror
  // must not become a second path that ignores it.
  it('honours propagatePriceToChildren, which the mirror must not bypass', async () => {
    const db = getDb();
    const { paiId, filhoId, pai } = await familiaDeUm(db, { precos: { l1: { valor: 10 } } });
    const antes = { ...pai, precos: { l1: { valor: 10 } }, propagatePriceToChildren: false };

    await correr(db, paiId, antes, { ...antes, precos: { l1: { valor: 99 } } });

    const filho = await db.collection('produtos').doc(filhoId).get();
    expect(filho.data()?.precos).toEqual({ l1: { valor: 10 } });
  });
});

/**
 * The Shopee native-kit recipe aviso (step 19, #1527, L4(2)) — the trigger
 * chained into the REAL shared decision (`reavaliarAvisoDeReceitaKit`) and the
 * real aviso writer, over a real Firestore.
 *
 * The unit suites pin the gate and the wiring with the decision as a recorder;
 * only here does a recipe edit actually open, keep or close a row. Every link and
 * row is seeded in the shape the kit arms write — the rows through the schemas'
 * own `linhaVariacaoDeKit`.
 *
 * ⚠️ The functions emulator runs the REAL `onProdutoChanged` too, so every
 * produto `set()` here also reaches the same decision through a live delivery.
 * That is harmless by design and is what these assertions lean on: the decision
 * reads the CURRENT state and clocks its write by the newest commit it read, so
 * a live delivery either agrees with the direct call or lands as a stale no-op.
 * For the same reason nothing here asserts `ocorrencias`.
 */
describe.skipIf(!EMULATED)('onProdutoChanged core — the Shopee kit recipe aviso (emulator)', () => {
  const comp = (quantidade: number) => ({ quantidade, limitarEstoque: true, timestamp: 1 });
  /** What the kit on Shopee was created with — every row is stamped with it. */
  const RECEITA_A = { 'comp-a': comp(2), 'comp-b': comp(1) };
  /** The ERP edit Shopee cannot follow. */
  const RECEITA_B = { 'comp-a': comp(3), 'comp-b': comp(1) };
  const MODELOS = [2000458820, 2000458822] as const;

  interface LinkSemeado {
    readonly contaId: string;
    readonly itemId: number;
    readonly kitNativo?: boolean;
    readonly estadoAnuncio?: string;
    readonly substituido?: boolean;
  }

  /**
   * A kit family K whose children all carry recipe A, and per link one
   * kit-model row per child, stamped with A's fingerprint — the state a kit
   * create leaves once Shopee's read-back folded equal.
   */
  async function semear(db: Firestore, filhos: number, links: readonly LinkSemeado[]) {
    const kitId = freshId('kit');
    const filhoIds = Array.from({ length: filhos }, () => freshId('c'));
    await db.collection('produtos').doc(kitId).set({ nome: 'Kit', paiId: null, ehKit: true });
    for (const filhoId of filhoIds) {
      await db
        .collection('produtos')
        .doc(filhoId)
        .set({ nome: 'Kit', paiId: kitId, ehKit: true, componentesKit: RECEITA_A });
    }
    const linkIds: string[] = [];
    for (const link of links) {
      const linkId = freshId('link');
      linkIds.push(linkId);
      await db
        .collection('produtos')
        .doc(kitId)
        .collection('prodshopee')
        .doc(linkId)
        .set({
          item_id: link.itemId,
          kitNativo: link.kitNativo ?? true,
          estadoAnuncio: link.estadoAnuncio ?? 'ativo',
          contaProdutoShopeeOuterRef: toOuterRef(`integracao/${link.contaId}`),
          substituidoPorLinkDocId: link.substituido === true ? freshId('link') : null,
          substituidoEm: null,
        });
      for (const [i, filhoId] of filhoIds.entries()) {
        await db
          .collection('produtos')
          .doc(filhoId)
          .collection('variashopee')
          .doc(freshId('v'))
          .set(
            linhaVariacaoDeKit({
              contaRef: toOuterRef(`integracao/${link.contaId}`),
              linkPath: toOuterRef(`produtos/${kitId}/prodshopee/${linkId}`),
              modelId: MODELOS[i] ?? MODELOS[0],
              tierIndex: [i],
              modelStatus: 'NORMAL',
              receitaKitConferida: chaveReceitaKitErp(RECEITA_A),
            }),
          );
      }
    }
    return { kitId, filhoIds, linkIds };
  }

  const filhoCom = (kitId: string, receita: Record<string, unknown>) => ({
    nome: 'Kit',
    paiId: kitId,
    ehKit: true,
    componentesKit: receita,
  });

  /** Persist `after` (a trigger fires BECAUSE the write landed), then run the core. */
  async function editar(db: Firestore, id: string, before: unknown, after: unknown) {
    await db
      .collection('produtos')
      .doc(id)
      .set(after as Record<string, unknown>);
    await recordProdutoModificationAndPropagate(
      db,
      id,
      before as never,
      after as never,
      freshId('evt'),
      EVENT_TIME_MICROS,
    );
  }

  async function aviso(db: Firestore, integracaoId: string, kitId: string) {
    const snap = await db
      .collection('avisos')
      .doc(chaveAvisoReceitaKitShopee(integracaoId, kitId))
      .get();
    return snap.exists ? snap.data() : undefined;
  }

  const aberto = (a: Record<string, unknown> | undefined) =>
    a !== undefined && a.resolvidoEm == null;

  // ⛔ M157. Keyed per (conta, KIT): two divergent children of one kit are ONE
  // aviso naming both — never one per child, which the recipe owner would be.
  it('one aviso per (conta, kit), naming every divergent child', async () => {
    const db = getDb();
    const { kitId, filhoIds, linkIds } = await semear(db, 2, [
      { contaId: 'int-1', itemId: 2500139870 },
    ]);
    const [c1, c2] = filhoIds as [string, string];
    await db.collection('produtos').doc(c2).set(filhoCom(kitId, RECEITA_B));

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    const a = await aviso(db, 'int-1', kitId);
    expect(aberto(a)).toBe(true);
    expect(a).toMatchObject({
      tipo: 'shopeeKitReceitaDivergente',
      params: {
        kit: kitId,
        anuncio: '2500139870',
        vinculo: linkIds[0],
        variacoes: [c1, c2].sort().join(', '),
      },
    });
    // Never keyed by the child that was saved.
    expect(await aviso(db, 'int-1', c1)).toBeUndefined();
  });

  it('two contas selling the same kit are two avisos', async () => {
    const db = getDb();
    const { kitId, filhoIds } = await semear(db, 1, [
      { contaId: 'int-1', itemId: 2500139870 },
      { contaId: 'int-2', itemId: 2500139873 },
    ]);
    const [c1] = filhoIds as [string];

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    expect(aberto(await aviso(db, 'int-1', kitId))).toBe(true);
    expect(aberto(await aviso(db, 'int-2', kitId))).toBe(true);
  });

  /**
   * ⛔ M155. The operator edited A → B and back to A; the A → B delivery arrives
   * LAST. Its `after` diverges from Shopee, but the produto as stored folded back,
   * so the aviso must RESOLVE — a trigger deciding from the event would reopen a
   * fixed problem.
   */
  it('a delayed delivery whose produto has since folded back RESOLVES the aviso', async () => {
    const db = getDb();
    const { kitId, filhoIds } = await semear(db, 1, [{ contaId: 'int-1', itemId: 2500139870 }]);
    const [c1] = filhoIds as [string];
    const comA = filhoCom(kitId, RECEITA_A);
    const comB = filhoCom(kitId, RECEITA_B);

    // Non-vacuous: the edit really opened it.
    await editar(db, c1, comA, comB);
    expect(aberto(await aviso(db, 'int-1', kitId))).toBe(true);

    // The fold-back lands; then the stale A → B delivery runs against it.
    await db.collection('produtos').doc(c1).set(comA);
    await recordProdutoModificationAndPropagate(
      db,
      c1,
      comA,
      comB,
      freshId('evt-atrasado'),
      EVENT_TIME_MICROS,
    );

    const a = await aviso(db, 'int-1', kitId);
    expect(a?.resolvidoEm).not.toBeNull();
    expect(a?.resolucaoMotivo).toBe(MOTIVO_RESOLUCAO_RECEITA_KIT.receitaIgualAShopee);
  });

  // ⛔ M156. A kit that no longer sells cannot hold a stale recipe on Shopee.
  it('a REMOVED native link opens nothing', async () => {
    const db = getDb();
    const { kitId, filhoIds } = await semear(db, 1, [
      { contaId: 'int-1', itemId: 2500139870, estadoAnuncio: 'removido' },
    ]);
    const [c1] = filhoIds as [string];

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    expect(aberto(await aviso(db, 'int-1', kitId))).toBe(false);
  });

  it('a SUPERSEDED native link that reads banido opens nothing', async () => {
    const db = getDb();
    const { kitId, filhoIds } = await semear(db, 1, [
      { contaId: 'int-1', itemId: 2500139870, estadoAnuncio: 'banido', substituido: true },
    ]);
    const [c1] = filhoIds as [string];

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    expect(aberto(await aviso(db, 'int-1', kitId))).toBe(false);
  });

  // ...and the near-miss (S2C-03): the old kit of a recriar whose delete did not
  // take is superseded but STILL SELLS the old composition, so it keeps the aviso
  // open — and the aviso names it, since `--link <it> --recriar` is its retry.
  it('a SUPERSEDED native link that still sells KEEPS the aviso open', async () => {
    const db = getDb();
    const { kitId, filhoIds, linkIds } = await semear(db, 1, [
      { contaId: 'int-1', itemId: 2500139870, substituido: true },
    ]);
    const [c1] = filhoIds as [string];

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    const a = await aviso(db, 'int-1', kitId);
    expect(aberto(a)).toBe(true);
    expect(a).toMatchObject({ params: { vinculo: linkIds[0] } });
  });

  // L0: every kit Lucas sells on Shopee today is an OLD-model kit — an ordinary
  // listing, no native link. Editing one is the common case, and it must leave no
  // row at all (not even a resolved watermark).
  it('an old-model kit (ordinary listing, no native link) writes no aviso row at all', async () => {
    const db = getDb();
    const { kitId, filhoIds } = await semear(db, 1, [
      { contaId: 'int-1', itemId: 2500139861, kitNativo: false },
    ]);
    const [c1] = filhoIds as [string];

    await editar(db, c1, filhoCom(kitId, RECEITA_A), filhoCom(kitId, RECEITA_B));

    expect(await aviso(db, 'int-1', kitId)).toBeUndefined();
  });
});
