/**
 * The double's own contract. Every other suite in `lib/lojaIntegrada` trusts it
 * to refuse what the real Admin SDK refuses — a fake that quietly accepted a
 * stale precondition would make every race test vacuous.
 */
import { describe, expect, it } from 'vitest';
import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  avisoCollection,
  importacaoLojaIntegradaCollection,
  integracaoCollection,
  itemImportacaoLiCollection,
  produtoLojaIntegradaLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  isAlreadyExists,
  isFailedPrecondition,
  isNotFound,
} from '@delfrance/data/admin/grpcErrors';

import { FakeDb, arrayUnion, asDb, grpc, increment } from './fakeDb';

function refDe(db: FakeDb, id: string) {
  return integracaoCollection.docRef(asDb(db), {}, id);
}

describe('FakeDb', () => {
  it('create rejects gRPC 6 on an existing doc; update rejects 5 on a missing one', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    await expect(ref.create({ x: 2 })).rejects.toMatchObject({ code: 6 });
    await expect(refDe(db, 'b').update({ x: 1 })).rejects.toSatisfy(isNotFound);
  });

  it('update under lastUpdateTime on a REMOVED doc is 9, not 5 — the stamp replaces the SDK’s exists check', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const lido = await ref.get();
    await ref.delete();
    const err: unknown = await ref
      .update({ x: 2 }, { lastUpdateTime: lido.updateTime })
      .catch((e: unknown) => e);
    expect(isFailedPrecondition(err)).toBe(true);
    expect(isNotFound(err)).toBe(false);
    expect(db.ler('integracao/a')).toBeUndefined();
  });

  it('update under lastUpdateTime: a stale stamp is gRPC 9, the current one lands', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const antes = await ref.get();
    await ref.update({ x: 2 });
    await expect(ref.update({ x: 3 }, { lastUpdateTime: antes.updateTime })).rejects.toSatisfy(
      isFailedPrecondition,
    );
    const agora = await ref.get();
    await ref.update({ x: 4 }, { lastUpdateTime: agora.updateTime });
    expect(db.ler('integracao/a')).toEqual({ x: 4 });
  });

  it('delete under lastUpdateTime: the current stamp removes it; a stale one, or a doc already gone, is 9 and removes nothing', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const antes = await ref.get();
    await ref.update({ x: 2 });
    await expect(ref.delete({ lastUpdateTime: antes.updateTime })).rejects.toSatisfy(
      isFailedPrecondition,
    );
    expect(db.ler('integracao/a')).toEqual({ x: 2 });
    const agora = await ref.get();
    await ref.delete({ lastUpdateTime: agora.updateTime });
    expect(db.ler('integracao/a')).toBeUndefined();
    const err: unknown = await ref
      .delete({ lastUpdateTime: agora.updateTime })
      .catch((e: unknown) => e);
    expect(isFailedPrecondition(err)).toBe(true);
    expect(isNotFound(err)).toBe(false);
  });

  it('delete with any other precondition is not modelled: it throws and removes nothing', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    await expect(ref.delete({ exists: true })).rejects.toThrow('não é modelado');
    expect(db.ler('integracao/a')).toEqual({ x: 1 });
  });

  it('stamps rise strictly by ONE microsecond, so two commits share a millisecond', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const w1 = await ref.create({ x: 1 });
    const w2 = await ref.update({ x: 2 });
    const us = (t: { seconds: number; nanoseconds: number }) =>
      t.seconds * 1_000_000 + t.nanoseconds / 1000;
    expect(us(w2.writeTime) - us(w1.writeTime)).toBe(1);
    expect(w1.writeTime.toMillis()).toBe(w2.writeTime.toMillis());
    expect(w1.writeTime.isEqual(w2.writeTime)).toBe(false);
    expect((await ref.get()).updateTime?.isEqual(w2.writeTime)).toBe(true);
  });

  it('applies the increment sentinel', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ n: 1 });
    await ref.update({ n: increment(2) });
    expect(db.ler('integracao/a')).toEqual({ n: 3 });
  });

  it('throws on what it does not model: a set option, undefined, a dotted key, another operator', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    expect(() => ref.set({ x: 1 }, { merge: false })).toThrow(/set\(\) com estas opções/);
    await expect(ref.create({ x: undefined })).rejects.toThrow(/undefined/);
    await ref.create({ x: 1 });
    await expect(ref.update({ 'a.b': 1 })).rejects.toThrow(/ponto/);
    expect(() => integracaoCollection.ref(asDb(db), {}).where('x', '>', 1)).toThrow(/operador/);
  });

  it('delete is idempotent and still reports a commit stamp', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const d1 = await ref.delete();
    const d2 = await ref.delete();
    expect(d1.writeTime).toBeDefined();
    expect(d2.writeTime.isEqual(d1.writeTime)).toBe(false);
    expect((await ref.get()).exists).toBe(false);
  });

  it('antesDaProximaEscrita lands a concurrent write between a read and a guarded update', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const lido = await ref.get();
    db.antesDaProximaEscrita('integracao/a', async () => {
      await ref.update({ x: 99 });
    });
    await expect(ref.update({ x: 2 }, { lastUpdateTime: lido.updateTime })).rejects.toSatisfy(
      isFailedPrecondition,
    );
    expect(db.ler('integracao/a')).toEqual({ x: 99 });
  });

  it('respostaPerdidaNaProximaEscrita: the guarded update LANDS, then rejects 9 — once, and never a plain update', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const lido = await ref.get();
    db.respostaPerdidaNaProximaEscrita('integracao/a');
    // A plain update is not the one the facility models: it lands and answers as usual.
    await ref.update({ y: 1 });
    const relido = await ref.get();
    await expect(ref.update({ x: 2 }, { lastUpdateTime: relido.updateTime })).rejects.toSatisfy(
      isFailedPrecondition,
    );
    // Stored all the same: the write the caller saw fail is there.
    expect(db.ler('integracao/a')).toEqual({ x: 2, y: 1 });
    expect(db.escritasEm('integracao/a').map((e) => e.verbo)).toEqual([
      'create',
      'update',
      'update',
    ]);
    // One-shot: the next guarded update answers normally.
    const depois = await ref.get();
    await expect(
      ref.update({ x: 3 }, { lastUpdateTime: depois.updateTime }),
    ).resolves.toBeDefined();
    // ⚠️ NEAR-MISS: a stale stamp is still refused WITHOUT landing.
    await expect(ref.update({ x: 4 }, { lastUpdateTime: lido.updateTime })).rejects.toSatisfy(
      isFailedPrecondition,
    );
    expect(db.ler('integracao/a')).toEqual({ x: 3, y: 1 });
  });

  it('respostaPerdidaNaProximaEscrita with an error: the guarded update LANDS, then rejects with THAT error — once', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    const prazo = grpc(4, 'DEADLINE_EXCEEDED');
    db.respostaPerdidaNaProximaEscrita('integracao/a', prazo);
    const lido = await ref.get();
    await expect(ref.update({ x: 2 }, { lastUpdateTime: lido.updateTime })).rejects.toBe(prazo);
    expect(db.ler('integracao/a')).toEqual({ x: 2 });
    // One-shot: the next guarded update answers normally.
    const depois = await ref.get();
    await expect(
      ref.update({ x: 3 }, { lastUpdateTime: depois.updateTime }),
    ).resolves.toBeDefined();
  });

  it('falharProximaLeitura: the NEXT get rejects with the error, the one after it reads normally', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { x: 1 });
    const fora = grpc(14, 'UNAVAILABLE');
    db.falharProximaLeitura('integracao/a', fora);
    // ⚠️ NEAR-MISS: another path is not affected.
    db.seed('integracao/b', { x: 2 });
    expect((await refDe(db, 'b').get()).data()).toEqual({ x: 2 });
    await expect(refDe(db, 'a').get()).rejects.toBe(fora);
    expect((await refDe(db, 'a').get()).data()).toEqual({ x: 1 });
  });

  it('antesDaProximaLeitura runs ONCE before the next get of that document, and the get sees its write', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { x: 1 });
    db.seed('integracao/b', { x: 2 });
    db.antesDaProximaLeitura('integracao/a', async () => {
      await refDe(db, 'a').update({ x: 99 });
    });
    // ⚠️ NEAR-MISS: a get of ANOTHER document never runs it.
    expect((await refDe(db, 'b').get()).data()).toEqual({ x: 2 });
    expect(db.ler('integracao/a')).toEqual({ x: 1 });
    expect((await refDe(db, 'a').get()).data()).toEqual({ x: 99 });
    // One-shot: the next get runs no hook.
    db.seed('integracao/a', { x: 3 });
    expect((await refDe(db, 'a').get()).data()).toEqual({ x: 3 });
  });

  it('antesDaProximaConsulta runs ONCE before the next query on that collection, and the query sees its write', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { tipo: 3 });
    db.antesDaProximaConsulta('integracao', async () => {
      await refDe(db, 'b').create({ tipo: 3 });
    });
    const q = integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3);
    expect((await q.get()).docs.map((d) => d.id)).toEqual(['a', 'b']);
    // One-shot: the next query runs no hook (a second create would throw 6).
    expect((await q.get()).size).toBe(2);
    // ⚠️ NEAR-MISS: a query on ANOTHER collection never runs it.
    db.antesDaProximaConsulta('integracao', () => {
      throw new Error('não deveria rodar');
    });
    await expect(
      importacaoLojaIntegradaCollection.ref(asDb(db), {}).limit(1).get(),
    ).resolves.toBeDefined();
  });

  it('query: == filter (absent never matches), orderBy, limit and a doc cursor', async () => {
    const db = new FakeDb();
    db.seed('integracao/c', { tipo: 3, nome: 'C' });
    db.seed('integracao/a', { tipo: 3, nome: 'A' });
    db.seed('integracao/b', { tipo: 3, nome: 'B' });
    db.seed('integracao/x', { tipo: 5, nome: 'X' });
    db.seed('integracao/y', { nome: 'Y' });
    const q = integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3).orderBy('nome');
    const p1 = await q.limit(2).get();
    expect(p1.docs.map((d) => d.id)).toEqual(['a', 'b']);
    const p2 = await q.limit(2).startAfter(p1.docs[1]).get();
    expect(p2.docs.map((d) => d.id)).toEqual(['c']);
    expect(db.consultas.at(-1)).toEqual({
      colecao: 'integracao',
      filtros: [['tipo', '==', 3]],
      ordens: [['nome', 'asc']],
      limite: 2,
      apos: 'b',
    });
  });

  it('every snapshot carries readTime: the latest stamp, below every later write', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const w = await ref.create({ tipo: 3, nome: 'A' });
    const ausente = await refDe(db, 'b').get();
    expect(ausente.exists).toBe(false);
    expect(ausente.readTime.isEqual(w.writeTime)).toBe(true);
    const lista = await integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3).get();
    expect(lista.readTime.isEqual(w.writeTime)).toBe(true);
    const depois = await refDe(db, 'b').create({ x: 1 });
    expect(depois.writeTime.seconds * 1e6 + depois.writeTime.nanoseconds / 1000).toBeGreaterThan(
      ausente.readTime.seconds * 1e6 + ausente.readTime.nanoseconds / 1000,
    );
  });

  it('a query is IMMUTABLE: limit() on a base query leaves the base unchanged', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { tipo: 3, nome: 'A' });
    db.seed('integracao/b', { tipo: 3, nome: 'B' });
    const base = integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3);
    expect((await base.limit(1).get()).size).toBe(1);
    expect((await base.get()).size).toBe(2);
    expect((await base.orderBy('nome').get()).docs.map((d) => d.id)).toEqual(['a', 'b']);
    expect((await base.get()).size).toBe(2);
  });

  it('orderBy drops a document LACKING the field, keeps a null one, and puts null FIRST ascending', async () => {
    const db = new FakeDb();
    db.seed('integracao/com', { tipo: 3, nome: 'A' });
    db.seed('integracao/nulo', { tipo: 3, nome: null });
    db.seed('integracao/sem', { tipo: 3 });
    const q = integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3);
    expect((await q.orderBy('nome').get()).docs.map((d) => d.id)).toEqual(['nulo', 'com']);
    expect((await q.orderBy('nome', 'desc').get()).docs.map((d) => d.id)).toEqual(['com', 'nulo']);
    // Near-miss: with no orderBy the field-less document is there.
    expect((await q.get()).docs.map((d) => d.id).sort()).toEqual(['com', 'nulo', 'sem']);
  });

  it('ties break on the document id, in the direction of the last orderBy', async () => {
    const db = new FakeDb();
    db.seed('integracao/b', { tipo: 3, n: 1 });
    db.seed('integracao/a', { tipo: 3, n: 1 });
    db.seed('integracao/c', { tipo: 3, n: 1 });
    const q = integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3);
    expect((await q.orderBy('n').get()).docs.map((d) => d.id)).toEqual(['a', 'b', 'c']);
    expect((await q.orderBy('n', 'desc').get()).docs.map((d) => d.id)).toEqual(['c', 'b', 'a']);
    expect((await q.get()).docs.map((d) => d.id)).toEqual(['a', 'b', 'c']);
  });

  it('startAfter seeks by the snapshot’s VALUES: a cursor doc that stopped matching pages on', async () => {
    const db = new FakeDb();
    for (const [id, criadoEm] of [
      ['r1', 30],
      ['r2', 20],
      ['r3', 10],
    ] as const) {
      db.seed(`avisos/${id}`, { criadoEm, resolvidoEm: null });
    }
    const q = avisoCollection
      .ref(asDb(db), {})
      .where('resolvidoEm', '==', null)
      .orderBy('criadoEm', 'desc')
      .limit(2);
    const p1 = await q.get();
    expect(p1.docs.map((d) => d.id)).toEqual(['r1', 'r2']);
    const cursor = p1.docs[1];
    if (cursor === undefined) throw new Error('page 1 is short');
    // The cursor document leaves the result (resolved) before the next page.
    db.seed('avisos/r2', { criadoEm: 20, resolvidoEm: 99 });
    const p2 = await q.startAfter(cursor).get();
    expect(p2.docs.map((d) => d.id)).toEqual(['r3']);
    expect(db.consultas.at(-1)?.apos).toBe('r2');
  });

  it('startAfter refuses a snapshot missing an orderBy field, and an orderBy after a cursor', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { tipo: 3, nome: 'A' });
    db.seed('integracao/b', { tipo: 3 });
    const col = integracaoCollection.ref(asDb(db), {});
    const [semNome] = (await col.where('tipo', '==', 3).get()).docs.filter((d) => d.id === 'b');
    const [comNome] = (await col.orderBy('nome').get()).docs;
    if (semNome === undefined || comNome === undefined) throw new Error('fixture');
    expect(() => col.orderBy('nome').startAfter(semNome)).toThrow(/não tem o campo 'nome'/);
    expect(() => col.startAfter(comNome).orderBy('nome')).toThrow(/orderBy\(\) depois/);
  });
});

describe('FakeDb — document-key order and auto ids (step 9, the product import)', () => {
  const itens = (db: FakeDb) => itemImportacaoLiCollection.ref(asDb(db), { jobId: 'j1' });

  it('orderBy(FieldPath.documentId()) orders by the KEY and keeps a doc with no fields of note', async () => {
    const db = new FakeDb();
    // Key order is TEXT order: '10' sorts before '9'.
    for (const id of ['9', '10', '200', '3'])
      db.seed(`importacoesLojaIntegrada/j1/itens/${id}`, {});
    db.seed('importacoesLojaIntegrada/j2/itens/1', {});
    const ids = (await itens(db).orderBy(FieldPath.documentId()).get()).docs.map((d) => d.id);
    expect(ids).toEqual(['10', '200', '3', '9']);
    const desc = await itens(db).orderBy(FieldPath.documentId(), 'desc').get();
    expect(desc.docs.map((d) => d.id)).toEqual(['9', '3', '200', '10']);
    expect(db.consultas.at(-1)?.ordens).toEqual([['__name__', 'desc']]);
  });

  it('startAfter(<id>) on a key ordering seeks past the id — whether or not that doc exists', async () => {
    const db = new FakeDb();
    for (const id of ['a', 'b', 'c', 'd']) db.seed(`importacoesLojaIntegrada/j1/itens/${id}`, {});
    const q = itens(db).orderBy(FieldPath.documentId());
    expect((await q.startAfter('b').limit(1).get()).docs.map((d) => d.id)).toEqual(['c']);
    // A cursor id that names no document still pages on, by key.
    expect((await q.startAfter('bb').get()).docs.map((d) => d.id)).toEqual(['c', 'd']);
    expect((await q.startAfter('d').get()).docs).toEqual([]);
    expect(db.consultas.at(-1)).toMatchObject({ ordens: [['__name__', 'asc']], apos: 'd' });
  });

  it('⚠️ NEAR-MISS: a value cursor on a FIELD ordering, on a mixed one or with no ordering throws', () => {
    const db = new FakeDb();
    expect(() => itens(db).orderBy('nome').startAfter('b')).toThrow(/startAfter\(<valor>\)/);
    expect(() => itens(db).orderBy('nome').orderBy(FieldPath.documentId()).startAfter('b')).toThrow(
      /startAfter\(<valor>\)/,
    );
    expect(() => itens(db).startAfter('b')).toThrow(/startAfter\(<valor>\)/);
  });

  it('a key cursor that is empty or carries a slash throws, as the SDK does', () => {
    const db = new FakeDb();
    const q = itens(db).orderBy(FieldPath.documentId());
    expect(() => q.startAfter('')).toThrow(/id simples/);
    expect(() => q.startAfter('a/b')).toThrow(/id simples/);
  });

  it('an orderBy over any other FieldPath throws', () => {
    const db = new FakeDb();
    expect(() => itens(db).orderBy(new FieldPath('a', 'b'))).toThrow(/não é a chave/);
  });

  it('collection().doc() with no id (the handle’s newDocId) mints a fresh 20-character id; an empty id still throws', async () => {
    const db = new FakeDb();
    const a = importacaoLojaIntegradaCollection.newDocId(asDb(db), {});
    const b = importacaoLojaIntegradaCollection.newDocId(asDb(db), {});
    expect(a).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(b).not.toBe(a);
    await importacaoLojaIntegradaCollection.docRef(asDb(db), {}, a).create({ x: 1 });
    expect(db.ler(`importacoesLojaIntegrada/${a}`)).toEqual({ x: 1 });
    expect(() => importacaoLojaIntegradaCollection.docRef(asDb(db), {}, '')).toThrow(/vazio/);
  });
});

describe('FakeDb — what the shared notification store needs (step 3)', () => {
  it("where('<') compares within ONE type: null, absent and other types never match", async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { status: 'failed', processedAt: 10 });
    db.seed('integracao/b', { status: 'failed', processedAt: 20 });
    db.seed('integracao/c', { status: 'failed', processedAt: 30 });
    db.seed('integracao/d', { status: 'failed', processedAt: null });
    db.seed('integracao/e', { status: 'failed' });
    db.seed('integracao/f', { status: 'failed', processedAt: '5' });
    db.seed('integracao/g', { status: 'deferred', processedAt: 1 });
    const snap = await integracaoCollection
      .ref(asDb(db), {})
      .where('status', '==', 'failed')
      .where('processedAt', '<', 30)
      .orderBy('processedAt')
      .limit(10)
      .get();
    expect(snap.docs.map((d) => d.id)).toEqual(['a', 'b']);
    expect(db.consultas.at(-1)?.filtros).toEqual([
      ['status', '==', 'failed'],
      ['processedAt', '<', 30],
    ]);
    // Near-miss: the bound itself is excluded (strictly below).
    const ate20 = await integracaoCollection.ref(asDb(db), {}).where('processedAt', '<', 20).get();
    expect(ate20.docs.map((d) => d.id).sort()).toEqual(['a', 'g']);
  });

  it("where('<') refuses a bound it does not model, and '>' stays refused", () => {
    const col = integracaoCollection.ref(asDb(new FakeDb()), {});
    expect(() => col.where('x', '<', null)).toThrow(/número ou texto/);
    expect(() => col.where('x', '<', true)).toThrow(/número ou texto/);
    expect(() => col.where('x', '>', 1)).toThrow(/operador/);
  });

  it('set(…, { merge: true }) upserts flat fields, keeps the others, and logs a set', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.set({ x: 1 }, { merge: true });
    expect(db.ler('integracao/a')).toEqual({ x: 1 });
    await ref.update({ y: 2 });
    const w = await ref.set({ x: 3, n: increment(1) }, { merge: true });
    expect(db.ler('integracao/a')).toEqual({ x: 3, y: 2, n: 1 });
    expect(db.escritasEm('integracao/a').map((e) => e.verbo)).toEqual(['set', 'update', 'set']);
    expect((await ref.get()).updateTime?.isEqual(w.writeTime)).toBe(true);
  });

  it('set(data) overwrites the WHOLE document, creating it when absent, and logs the overwrite', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const w1 = await ref.set({ x: 1, m: { a: 1 } });
    expect(db.ler('integracao/a')).toEqual({ x: 1, m: { a: 1 } });
    await ref.set({ y: 2 });
    // Every field of the previous version is gone — never merged.
    expect(db.ler('integracao/a')).toEqual({ y: 2 });
    expect(db.escritasEm('integracao/a').map((e) => [e.verbo, e.sobrescrita])).toEqual([
      ['set', true],
      ['set', true],
    ]);
    expect((await ref.get()).updateTime?.isEqual(w1.writeTime)).toBe(false);
  });

  it('a merge-set is never logged as an overwrite', async () => {
    const db = new FakeDb();
    await refDe(db, 'a').set({ x: 1 }, { merge: true });
    expect(db.escritasEm('integracao/a')[0]).not.toHaveProperty('sobrescrita');
  });

  it('set(data) refuses what create refuses — synchronously, before anything lands', () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    expect(() => ref.set({ x: undefined })).toThrow(/undefined/);
    expect(() => ref.set({ n: increment(1) })).toThrow(/increment/);
    expect(() => ref.set({ l: arrayUnion('a') })).toThrow(/arrayUnion/);
    expect(db.escritas).toEqual([]);
  });

  it('set(data) meets an interleaved write and lands LAST, replacing it', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ x: 1 });
    db.antesDaProximaEscrita('integracao/a', async () => {
      await ref.update({ y: 9 });
    });
    await ref.set({ x: 2 });
    expect(db.ler('integracao/a')).toEqual({ x: 2 });
  });

  it('set refuses every form it does not model — synchronously, before anything lands', () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    expect(() => ref.set({ x: 1 }, { merge: false })).toThrow(/set\(\) com estas opções/);
    expect(() => ref.set({ x: 1 }, { mergeFields: ['x'] })).toThrow(/set\(\) com estas opções/);
    expect(() => ref.set({ x: 1 }, {})).toThrow(/set\(\) com estas opções/);
    expect(() => ref.set({ m: { a: 1 } }, { merge: true })).toThrow(/mapa aninhado/);
    expect(() => ref.set({ 'a.b': 1 }, { merge: true })).toThrow(/ponto/);
    expect(() => ref.set({ x: undefined }, { merge: true })).toThrow(/undefined/);
    expect(db.escritas).toEqual([]);
  });

  it('a merge-set meets an interleaved write like any other write', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ status: 'deferred', tentativas: 5 });
    db.antesDaProximaEscrita('integracao/a', async () => {
      await ref.update({ status: 'failed', tentativas: 0 });
    });
    await ref.set({ status: 'deferred', tentativas: 6 }, { merge: true });
    // The merge-set lands LAST and wins — the real server's behaviour too.
    expect(db.ler('integracao/a')).toEqual({ status: 'deferred', tentativas: 6 });
  });
});

describe('FakeDb — the array-union sentinel (step 20, the freight mapa)', () => {
  it('an absent, null or non-array field becomes exactly the elements', async () => {
    const db = new FakeDb();
    await refDe(db, 'a').create({ outro: 1 });
    await refDe(db, 'b').create({ l: null });
    await refDe(db, 'c').create({ l: { chave: 'um mapa' } });
    await refDe(db, 'd').create({ l: 'texto' });
    await refDe(db, 'a').update({ l: arrayUnion({ k: 1 }, 'x') });
    await refDe(db, 'b').update({ l: arrayUnion({ k: 1 }) });
    await refDe(db, 'c').update({ l: arrayUnion({ k: 1 }) });
    await refDe(db, 'd').update({ l: arrayUnion({ k: 1 }) });
    expect(db.ler('integracao/a')).toEqual({ outro: 1, l: [{ k: 1 }, 'x'] });
    expect(db.ler('integracao/b')).toEqual({ l: [{ k: 1 }] });
    expect(db.ler('integracao/c')).toEqual({ l: [{ k: 1 }] });
    expect(db.ler('integracao/d')).toEqual({ l: [{ k: 1 }] });
  });

  it('an array keeps every stored element untouched and gains, in order, each element not already there', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const legado = [{ b: 2, a: 1, extra: [1, { z: null }] }, 'solto', null, 7];
    await ref.create({ l: legado });
    // EQUAL: the same key SET in another order, an equal nested array.
    await ref.update({ l: arrayUnion({ a: 1, extra: [1, { z: null }], b: 2 }, 'solto', 7) });
    expect(db.ler('integracao/a')).toEqual({ l: legado });
    // NEAR-MISS: a number and its string, 0 and null, another nested length, one key more.
    const quase = [
      '7',
      0,
      { a: 1, extra: [1], b: 2 },
      { a: 1, b: 2, extra: [1, { z: null }], c: 0 },
    ];
    await ref.update({ l: arrayUnion(...quase) });
    expect(db.ler('integracao/a')).toEqual({ l: [...legado, ...quase] });
  });

  it('duplicates among the elements land once; the write log keeps the sentinel, not the merged array', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ l: [] });
    await ref.update({ l: arrayUnion({ k: 1 }, { k: 1 }) });
    expect(db.ler('integracao/a')).toEqual({ l: [{ k: 1 }] });
    expect(db.escritasEm('integracao/a').at(-1)?.dados).toEqual({
      l: { __arrayUnion: [{ k: 1 }, { k: 1 }] },
    });
  });

  it('a stale lastUpdateTime refuses the union with 9 and applies nothing', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ l: ['a'] });
    const lido = await ref.get();
    await ref.update({ outro: 1 });
    await expect(
      ref.update({ l: arrayUnion('b') }, { lastUpdateTime: lido.updateTime }),
    ).rejects.toSatisfy(isFailedPrecondition);
    expect(db.ler('integracao/a')).toEqual({ l: ['a'], outro: 1 });
  });

  it('refuses it where it is not modelled: create, a merge-set, an undefined inside an element', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await expect(ref.create({ l: arrayUnion('a') })).rejects.toThrow(/arrayUnion em create/);
    expect(() => ref.set({ l: arrayUnion('a') }, { merge: true })).toThrow(
      /arrayUnion em set merge/,
    );
    await ref.create({ l: [] });
    await expect(ref.update({ l: arrayUnion({ k: undefined }) })).rejects.toThrow(/undefined/);
    expect(db.ler('integracao/a')).toEqual({ l: [] });
  });
});

describe('FakeDb — the Admin SDK’s own array union (step 9: the shared uploader writes it)', () => {
  it('EQUAL: FieldValue.arrayUnion is applied exactly as the sentinel, element by element', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const legado = [{ externalId: '1', integracaoPath: 'documents/integracao/C1' }];
    await ref.create({ l: legado, m: legado });
    const novo = { externalId: '2', integracaoPath: 'documents/integracao/C1' };
    await ref.update({ l: FieldValue.arrayUnion(...legado, novo) });
    await ref.update({ m: arrayUnion(...legado, novo) });
    const lido = db.ler('integracao/a');
    expect(lido?.l).toEqual([...legado, novo]);
    expect(lido?.l).toEqual(lido?.m);
  });

  it('an absent field becomes exactly the elements; a stale stamp refuses it with 9', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ outro: 1 });
    const lido = await ref.get();
    await ref.update({ l: FieldValue.arrayUnion('x') });
    expect(db.ler('integracao/a')).toEqual({ outro: 1, l: ['x'] });
    await expect(
      ref.update({ l: FieldValue.arrayUnion('y') }, { lastUpdateTime: lido.updateTime }),
    ).rejects.toSatisfy(isFailedPrecondition);
    expect(db.ler('integracao/a')).toEqual({ outro: 1, l: ['x'] });
  });

  it('refuses it where the sentinel is refused: create and a merge-set', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await expect(ref.create({ l: FieldValue.arrayUnion('a') })).rejects.toThrow(
      /arrayUnion em create/,
    );
    expect(() => ref.set({ l: FieldValue.arrayUnion('a') }, { merge: true })).toThrow(
      /arrayUnion em set merge/,
    );
  });

  it('⚠️ NEAR-MISS: another SDK FieldValue (an increment) is NOT read as a union', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    await ref.create({ l: ['x'] });
    await ref.update({ l: FieldValue.increment(1) });
    // Not merged into the stored list: whatever the fake does with it, it is not a union.
    expect(db.ler('integracao/a')?.l).not.toEqual(['x', 1]);
    expect(Array.isArray(db.ler('integracao/a')?.l)).toBe(false);
  });
});

describe('FakeDb — the batch (step 5, the pedido and its pagamentos)', () => {
  function refsDe(db: FakeDb) {
    const banco = asDb(db);
    return {
      a: integracaoCollection.docRef(banco, {}, 'a'),
      b: integracaoCollection.docRef(banco, {}, 'b'),
      c: integracaoCollection.docRef(banco, {}, 'c'),
    };
  }

  it('all the writes land under ONE commit stamp, each logged with its batch number', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    await a.create({ x: 1 });
    const lido = await a.get();
    const lote = asDb(db).batch();
    lote.update(a, { x: 2 }, { lastUpdateTime: lido.updateTime });
    lote.create(b, { y: 1 });
    const resultados = await lote.commit();
    expect(db.ler('integracao/a')).toEqual({ x: 2 });
    expect(db.ler('integracao/b')).toEqual({ y: 1 });
    expect(resultados).toHaveLength(2);
    const [ea, eb] = db.escritas.slice(-2);
    expect(ea?.writeTime.isEqual(eb?.writeTime)).toBe(true);
    expect([ea?.lote, eb?.lote]).toEqual([1, 1]);
    expect(db.carimboDe('integracao/a')?.isEqual(db.carimboDe('integracao/b'))).toBe(true);
    // A single-document write carries no batch number.
    expect(db.escritas[0]?.lote).toBeUndefined();
  });

  it('a create on an EXISTING doc rejects 6 and writes NOTHING — the other write included', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    await a.create({ x: 1 });
    const antes = db.escritas.length;
    const lote = asDb(db).batch();
    lote.create(b, { y: 1 });
    lote.create(a, { x: 9 });
    await expect(lote.commit()).rejects.toSatisfy(isAlreadyExists);
    expect(db.ler('integracao/b')).toBeUndefined();
    expect(db.ler('integracao/a')).toEqual({ x: 1 });
    expect(db.escritas).toHaveLength(antes);
  });

  it('an update under a STALE lastUpdateTime rejects 9 and writes nothing', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    await a.create({ x: 1 });
    const lido = await a.get();
    await a.update({ x: 2 });
    const lote = asDb(db).batch();
    lote.create(b, { y: 1 });
    lote.update(a, { x: 3 }, { lastUpdateTime: lido.updateTime });
    const err: unknown = await lote.commit().catch((e: unknown) => e);
    expect(isFailedPrecondition(err)).toBe(true);
    expect(db.ler('integracao/a')).toEqual({ x: 2 });
    expect(db.ler('integracao/b')).toBeUndefined();
  });

  it('an update under lastUpdateTime on a REMOVED doc rejects 9 (not 5) and resurrects nothing', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    await a.create({ x: 1 });
    const lido = await a.get();
    await a.delete();
    const lote = asDb(db).batch();
    lote.update(a, { x: 3 }, { lastUpdateTime: lido.updateTime });
    lote.create(b, { y: 1 });
    const err: unknown = await lote.commit().catch((e: unknown) => e);
    expect(isFailedPrecondition(err)).toBe(true);
    expect(isNotFound(err)).toBe(false);
    expect(db.ler('integracao/a')).toBeUndefined();
    expect(db.ler('integracao/b')).toBeUndefined();
  });

  it('a plain update of a missing doc rejects 5, and nothing lands', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    const lote = asDb(db).batch();
    lote.create(b, { y: 1 });
    lote.update(a, { x: 1 });
    await expect(lote.commit()).rejects.toSatisfy(isNotFound);
    expect(db.ler('integracao/b')).toBeUndefined();
  });

  it('the concurrent writer of antesDaProximaEscrita lands BEFORE the checks: its write fails the batch whole', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    await a.create({ x: 1 });
    const lido = await a.get();
    db.antesDaProximaEscrita('integracao/a', async () => {
      await a.update({ x: 'outro escritor' });
    });
    const lote = asDb(db).batch();
    lote.update(a, { x: 2 }, { lastUpdateTime: lido.updateTime });
    lote.create(b, { y: 1 });
    await expect(lote.commit()).rejects.toSatisfy(isFailedPrecondition);
    expect(db.ler('integracao/a')).toEqual({ x: 'outro escritor' });
    expect(db.ler('integracao/b')).toBeUndefined();
  });

  it('a merge-set in a batch upserts its flat fields, adds an increment (the SDK’s own too) and falls with the batch', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    const contar = () => {
      const lote = asDb(db).batch();
      lote.create(a, { x: 1 });
      lote.set(b, { n: increment(1), m: FieldValue.increment(2) }, { merge: true });
      return lote.commit();
    };
    await b.create({ y: 1, n: 4 });
    await contar();
    expect(db.ler('integracao/b')).toEqual({ y: 1, n: 5, m: 2 });
    expect(db.escritasEm('integracao/b').at(-1)).toMatchObject({ verbo: 'set', lote: 1 });
    expect(db.escritasEm('integracao/b').at(-1)).not.toHaveProperty('sobrescrita');
    await expect(contar()).rejects.toMatchObject({ code: 6 });
    expect(db.ler('integracao/b')).toEqual({ y: 1, n: 5, m: 2 });
  });

  it('an injected write failure on ANY path of the batch rejects it whole', async () => {
    const db = new FakeDb();
    const { a, b } = refsDe(db);
    db.falharEscrita('integracao/b', grpc(14, 'UNAVAILABLE'));
    const lote = asDb(db).batch();
    lote.create(a, { x: 1 });
    lote.create(b, { y: 1 });
    await expect(lote.commit()).rejects.toMatchObject({ code: 14 });
    expect(db.ler('integracao/a')).toBeUndefined();
  });

  it('refuses what it does not model: two writes on one path, an empty or a second commit, a set with options, a guarded delete, a bad payload', async () => {
    const db = new FakeDb();
    const { a, b, c } = refsDe(db);
    const dupla = asDb(db).batch();
    dupla.create(a, { x: 1 });
    expect(() => dupla.create(a, { x: 2 })).toThrow(/duas escritas/);
    await expect(asDb(db).batch().commit()).rejects.toThrow(/lote vazio/);
    expect(() =>
      asDb(db)
        .batch()
        .set(a, { x: 1 }, { mergeFields: ['x'] }),
    ).toThrow(/set\(\) num lote/);
    expect(() =>
      asDb(db)
        .batch()
        .set(a, { m: { a: 1 } }, { merge: true }),
    ).toThrow(/mapa aninhado/);
    expect(() => asDb(db).batch().delete(a, { exists: true })).toThrow(
      /delete\(\) com precondição/,
    );
    expect(() => asDb(db).batch().set(b, { x: undefined })).toThrow(/undefined/);
    const setEDelete = asDb(db).batch();
    setEDelete.set(a, { x: 1 });
    expect(() => setEDelete.delete(a)).toThrow(/duas escritas/);
    expect(() => asDb(db).batch().create(b, { x: undefined })).toThrow(/undefined/);
    expect(() => asDb(db).batch().update(b, {})).toThrow(/update vazio/);
    expect(() => asDb(db).batch().update(b, { 'p.q': 1 })).toThrow(/chave com ponto/);
    expect(() =>
      asDb(db)
        .batch()
        .create(b, { n: increment(1) }),
    ).toThrow(/increment em create/);
    const unica = asDb(db).batch();
    unica.create(c, { z: 1 });
    await unica.commit();
    await expect(unica.commit()).rejects.toThrow(/duas vezes/);
    expect(() => unica.create(b, { y: 1 })).toThrow(/já enviado/);
  });

  it('a nested map is a WHOLE-field value on update, exactly as the server applies one', async () => {
    const db = new FakeDb();
    const { a } = refsDe(db);
    await a.create({ m: { p: 1, q: 2 }, outro: 1 });
    const lido = await a.get();
    const lote = asDb(db).batch();
    lote.update(a, { m: { p: 9 } }, { lastUpdateTime: lido.updateTime });
    await lote.commit();
    expect(db.ler('integracao/a')).toEqual({ m: { p: 9 }, outro: 1 });
  });
});

describe('FakeDb — set and delete in a batch (step 12: the kits map writer and its sweep)', () => {
  it('set replaces the WHOLE document (or creates it) and delete removes it, under the batch’s one stamp', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { velho: 1, x: 0 });
    db.seed('integracao/b', { y: 1 });
    const a = integracaoCollection.docRef(asDb(db), {}, 'a');
    const b = integracaoCollection.docRef(asDb(db), {}, 'b');
    const c = integracaoCollection.docRef(asDb(db), {}, 'c');
    const lote = asDb(db).batch();
    lote.set(a, { x: 1 });
    lote.set(c, { z: 3 });
    lote.delete(b);
    const [r] = await lote.commit();
    expect(db.ler('integracao/a')).toEqual({ x: 1 });
    expect(db.ler('integracao/c')).toEqual({ z: 3 });
    expect(db.ler('integracao/b')).toBeUndefined();
    expect(db.carimboDe('integracao/a')?.isEqual(r?.writeTime)).toBe(true);
    expect(db.escritas.map((e) => [e.verbo, e.caminho, e.lote, e.sobrescrita])).toEqual([
      ['set', 'integracao/a', 1, true],
      ['set', 'integracao/c', 1, true],
      ['delete', 'integracao/b', 1, undefined],
    ]);
  });

  it('⚠️ NEAR-MISS: a set or delete carries no check of its own, but a stale update beside it rejects the WHOLE batch', async () => {
    const db = new FakeDb();
    db.seed('integracao/run', { n: 1 });
    db.seed('integracao/b', { y: 1 });
    const run = integracaoCollection.docRef(asDb(db), {}, 'run');
    const lido = await run.get();
    await run.update({ n: 2 });
    const lote = asDb(db).batch();
    lote.update(run, { n: 3 }, { lastUpdateTime: lido.updateTime });
    lote.set(integracaoCollection.docRef(asDb(db), {}, 'a'), { x: 1 });
    lote.delete(integracaoCollection.docRef(asDb(db), {}, 'b'));
    await expect(lote.commit()).rejects.toMatchObject({ code: 9 });
    expect(db.ler('integracao/a')).toBeUndefined();
    expect(db.ler('integracao/b')).toEqual({ y: 1 });
    // A delete of an absent document lands (idempotent), and a set needs none to exist.
    const solto = asDb(db).batch();
    solto.delete(integracaoCollection.docRef(asDb(db), {}, 'nunca'));
    solto.set(integracaoCollection.docRef(asDb(db), {}, 'novo'), { v: 1 });
    await solto.commit();
    expect(db.ler('integracao/novo')).toEqual({ v: 1 });
  });
});

describe('FakeDb — a lost reply on a batch (step 12: the reconcile’s chained checkpoints)', () => {
  it('a guarded update of the batch with a lost reply: the WHOLE batch is stored, then the commit rejects 9', async () => {
    const db = new FakeDb();
    db.seed('integracao/run', { n: 1 });
    const run = integracaoCollection.docRef(asDb(db), {}, 'run');
    const lido = await run.get();
    db.respostaPerdidaNaProximaEscrita('integracao/run');
    const lote = asDb(db).batch();
    lote.update(run, { n: 2 }, { lastUpdateTime: lido.updateTime });
    lote.set(integracaoCollection.docRef(asDb(db), {}, 'outro'), { x: 1 });
    await expect(lote.commit()).rejects.toMatchObject({ code: 9 });
    expect(db.ler('integracao/run')).toEqual({ n: 2 });
    expect(db.ler('integracao/outro')).toEqual({ x: 1 });
    // One-shot: the next guarded batch on the path commits normally.
    const deNovo = asDb(db).batch();
    deNovo.update(run, { n: 3 }, { lastUpdateTime: (await run.get()).updateTime });
    await deNovo.commit();
    expect(db.ler('integracao/run')).toEqual({ n: 3 });
  });

  it('⚠️ NEAR-MISS: an UNGUARDED update in a batch never loses its reply', async () => {
    const db = new FakeDb();
    db.seed('integracao/run', { n: 1 });
    db.respostaPerdidaNaProximaEscrita('integracao/run');
    const lote = asDb(db).batch();
    lote.update(integracaoCollection.docRef(asDb(db), {}, 'run'), { n: 2 });
    await lote.commit();
    expect(db.ler('integracao/run')).toEqual({ n: 2 });
  });
});

describe('FakeDb — the KEY order of a group query, and its path cursor (step 12: the reconcile walk)', () => {
  const caminhos = [
    'produtos/p-1/produtolojaintegrada/a',
    'produtos/p/produtolojaintegrada/z',
    'produtos/p/produtolojaintegrada/b',
    'produtos/p0/produtolojaintegrada/a',
  ];

  async function semear(): Promise<FakeDb> {
    const db = new FakeDb();
    for (const c of caminhos) db.seed(c, { id: 1 });
    return db;
  }

  it('orders full paths SEGMENT BY SEGMENT — `p` before `p-1`, as the server does', async () => {
    const db = await semear();
    const snap = await produtoLojaIntegradaLinkCollection
      .groupQuery(asDb(db))
      .orderBy(FieldPath.documentId())
      .get();
    expect(snap.docs.map((d) => d.ref.path)).toEqual([
      'produtos/p/produtolojaintegrada/b',
      'produtos/p/produtolojaintegrada/z',
      'produtos/p-1/produtolojaintegrada/a',
      'produtos/p0/produtolojaintegrada/a',
    ]);
  });

  it('⚠️ NEAR-MISS: a raw text order would put p-1 first — the walk would skip it after a cursor at p', async () => {
    expect('produtos/p-1/x' < 'produtos/p/x').toBe(true);
    const db = await semear();
    const snap = await produtoLojaIntegradaLinkCollection
      .groupQuery(asDb(db))
      .orderBy(FieldPath.documentId())
      .startAfter('produtos/p/produtolojaintegrada/z')
      .limit(1)
      .get();
    expect(snap.docs.map((d) => d.ref.path)).toEqual(['produtos/p-1/produtolojaintegrada/a']);
    expect(db.consultas.at(-1)).toMatchObject({
      grupo: true,
      apos: 'produtos/p/produtolojaintegrada/z',
      limite: 1,
    });
  });

  it('a path cursor seeks past a document that no longer exists', async () => {
    const db = await semear();
    const snap = await produtoLojaIntegradaLinkCollection
      .groupQuery(asDb(db))
      .orderBy(FieldPath.documentId())
      .startAfter('produtos/p/produtolojaintegrada/c')
      .get();
    expect(snap.docs.map((d) => d.ref.path)).toEqual([
      'produtos/p/produtolojaintegrada/z',
      'produtos/p-1/produtolojaintegrada/a',
      'produtos/p0/produtolojaintegrada/a',
    ]);
  });

  it('refuses a group cursor that is not a document path, and a snapshot cursor on a group', async () => {
    const db = await semear();
    const q = produtoLojaIntegradaLinkCollection
      .groupQuery(asDb(db))
      .orderBy(FieldPath.documentId());
    expect(() => q.startAfter('a')).toThrow(/caminho de documento/);
    expect(() => q.startAfter('produtos/p/produtolojaintegrada')).toThrow(/caminho de documento/);
    expect(() => q.startAfter('/produtos/p/produtolojaintegrada/b')).toThrow(
      /caminho de documento/,
    );
    expect(() => q.startAfter('produtos//produtolojaintegrada/b')).toThrow(/caminho de documento/);
    const [primeiro] = (await q.limit(1).get()).docs;
    await expect(q.startAfter(primeiro as never).get()).rejects.toThrow(/snapshot/);
    // A collection query still takes a plain id only.
    expect(() =>
      integracaoCollection.ref(asDb(db), {}).orderBy(FieldPath.documentId()).startAfter('a/b'),
    ).toThrow(/id simples/);
  });
});

describe('FakeDb — collection groups and `in` (step 5, the link docs)', () => {
  it('a group query reads the LAST collection segment at any depth; each doc carries its owner as ref.parent.parent', async () => {
    const db = new FakeDb();
    db.seed('produtos/p1/produtolojaintegrada/l1', { conta: 'documents/integracao/c', id: 7 });
    db.seed('produtos/p2/produtolojaintegrada/l2', { conta: 'integracao/c', id: 7 });
    db.seed('produtos/p3/produtolojaintegrada/l3', { conta: 'documents/integracao/outra', id: 7 });
    db.seed('produtos/p4/outra/l4', { conta: 'documents/integracao/c', id: 7 });
    db.seed('produtolojaintegrada/raiz', { conta: 'documents/integracao/c', id: 7 });
    const snap = await produtoLojaIntegradaLinkCollection
      .groupQuery(asDb(db))
      .where('conta', 'in', ['documents/integracao/c', 'integracao/c'])
      .where('id', '==', 7)
      .get();
    // A ROOT-level doc of that id has no owner: `parent.parent` is null.
    expect(snap.docs.map((d) => d.ref.parent.parent?.id ?? '<raiz>').sort()).toEqual([
      '<raiz>',
      'p1',
      'p2',
    ]);
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['l1', 'l2', 'raiz']);
    expect(db.consultas.at(-1)).toMatchObject({ colecao: 'produtolojaintegrada', grupo: true });
  });

  it('`in` is `===` against each value: a number is not its text, a missing field never matches', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { v: 7 });
    db.seed('integracao/b', { v: '7' });
    db.seed('integracao/c', {});
    const snap = await integracaoCollection.ref(asDb(db), {}).where('v', 'in', [7]).get();
    expect(snap.docs.map((d) => d.id)).toEqual(['a']);
  });

  it('refuses an empty or oversized `in` — before any read, as the SDK does', () => {
    const ref = integracaoCollection.ref(asDb(new FakeDb()), {});
    expect(() => ref.where('v', 'in', [])).toThrow(/1 a 30/);
    expect(() =>
      ref.where(
        'v',
        'in',
        Array.from({ length: 31 }, (_, i) => i),
      ),
    ).toThrow(/1 a 30/);
  });
});

describe('FakeDb — createTime (step 9: a retried import unit recognises the links it created)', () => {
  const us = (t: { seconds: number; nanoseconds: number } | undefined) =>
    t === undefined ? undefined : t.seconds * 1_000_000 + t.nanoseconds / 1000;

  it('create sets it to its own commit stamp; every LATER write keeps it — update, guarded update, both sets', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const { writeTime } = await ref.create({ x: 1 });
    await ref.update({ x: 2 });
    const lido = await ref.get();
    await ref.update({ x: 3 }, { lastUpdateTime: lido.updateTime });
    await ref.set({ x: 4, y: 1 }, { merge: true });
    await ref.set({ x: 5 });
    const depois = await ref.get();
    expect(us(depois.createTime)).toBe(us(writeTime));
    // NEAR-MISS: the update stamp moved with every write; the create stamp did not.
    expect(us(depois.updateTime)).toBe(us(writeTime)! + 4);
  });

  it('a document that does not exist has none; one born of a set or a merge-set takes that write’s stamp', async () => {
    const db = new FakeDb();
    expect((await refDe(db, 'nada').get()).createTime).toBeUndefined();
    const s = await refDe(db, 's').set({ x: 1 });
    const m = await refDe(db, 'm').set({ x: 1 }, { merge: true });
    expect(us((await refDe(db, 's').get()).createTime)).toBe(us(s.writeTime));
    expect(us((await refDe(db, 'm').get()).createTime)).toBe(us(m.writeTime));
  });

  it('⚠️ NEAR-MISS: deleted and created again, it is a NEW document with a new createTime', async () => {
    const db = new FakeDb();
    const ref = refDe(db, 'a');
    const primeiro = await ref.create({ x: 1 });
    await ref.delete();
    const segundo = await ref.create({ x: 1 });
    expect(us((await ref.get()).createTime)).toBe(us(segundo.writeTime));
    expect(us(segundo.writeTime)).not.toBe(us(primeiro.writeTime));
  });

  it('seed: a new path takes the seed’s stamp, a seeded EXISTING path keeps its createTime', async () => {
    const db = new FakeDb();
    const c1 = db.seed('integracao/a', { x: 1 });
    db.seed('integracao/a', { x: 2 });
    expect(us((await refDe(db, 'a').get()).createTime)).toBe(us(c1));
  });

  it('valueOf() is the real Timestamp’s ordering text byte for byte, so fake and real stamps order together', async () => {
    const db = new FakeDb();
    const { writeTime } = await refDe(db, 'a').create({ x: 1 });
    const real = new Timestamp(writeTime.seconds, writeTime.nanoseconds);
    expect(writeTime.valueOf()).toBe(real.valueOf());
    // NEAR-MISS: one nanosecond either way, and a second boundary, order as the real ones do.
    const antes = new Timestamp(writeTime.seconds, writeTime.nanoseconds - 1);
    const depois = new Timestamp(writeTime.seconds - 1, 999_999_999);
    expect(writeTime.valueOf() > antes.valueOf()).toBe(true);
    expect(writeTime.valueOf() > depois.valueOf()).toBe(true);
    expect(writeTime.valueOf() < new Timestamp(writeTime.seconds + 1, 0).valueOf()).toBe(true);
  });

  it('a query result and a batch carry it the same way', async () => {
    const db = new FakeDb();
    const criado = db.seed('integracao/a', { tipo: 3 });
    await asDb(db)
      .batch()
      .update(refDe(db, 'a'), { tipo: 3, n: 1 })
      .create(refDe(db, 'b'), { tipo: 3 })
      .commit();
    const b = await refDe(db, 'b').get();
    const snap = await integracaoCollection.ref(asDb(db), {}).where('tipo', '==', 3).get();
    const porId = new Map(snap.docs.map((d) => [d.id, us(d.createTime)]));
    expect(porId.get('a')).toBe(us(criado));
    expect(porId.get('b')).toBe(us(b.createTime));
    expect(us(b.createTime)).toBe(us(b.updateTime));
  });
});

describe('FakeDb — select (step 9: the create-time SKU probe projects `sku`)', () => {
  it('keeps ONLY the selected fields a document has, and drops no document — one lacking them reads empty', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { sku: 'X', nome: 'A', paiId: null });
    db.seed('integracao/b', { sku: 'Y', nome: 'B' });
    db.seed('integracao/c', { nome: 'C' });
    const snap = await integracaoCollection.ref(asDb(db), {}).select('sku').get();
    expect(snap.docs.map((d) => [d.id, d.data()])).toEqual([
      ['a', { sku: 'X' }],
      ['b', { sku: 'Y' }],
      ['c', {}],
    ]);
    // NEAR-MISS: the projection is the QUERY's — the stored documents keep every field.
    expect(db.ler('integracao/a')).toEqual({ sku: 'X', nome: 'A', paiId: null });
    expect(db.consultas.at(-1)).toMatchObject({ selecao: ['sku'] });
  });

  it('filters on a field the projection leaves out, exactly as the server does', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { sku: 'X', paiId: 'p' });
    db.seed('integracao/b', { sku: 'X', paiId: null });
    const snap = await integracaoCollection
      .ref(asDb(db), {})
      .where('paiId', '==', 'p')
      .select('sku')
      .get();
    expect(snap.docs.map((d) => [d.id, d.data()])).toEqual([['a', { sku: 'X' }]]);
  });

  it('a query without select keeps every field, and records no projection', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { sku: 'X', nome: 'A' });
    const snap = await integracaoCollection.ref(asDb(db), {}).get();
    expect(snap.docs[0]?.data()).toEqual({ sku: 'X', nome: 'A' });
    expect(db.consultas.at(-1)).not.toHaveProperty('selecao');
  });

  it('refuses what it does not model: no field, a dotted path, a second select', () => {
    const ref = integracaoCollection.ref(asDb(new FakeDb()), {});
    expect(() => ref.select()).toThrow(/select/);
    expect(() => ref.select('a.b')).toThrow(/select/);
    expect(() => ref.select('sku').select('nome')).toThrow(/select/);
  });
});

describe('FakeDb — array-contains (step 12, PR 12-h: the manual push’s children that name the conta)', () => {
  it('matches a stored ARRAY holding an element strictly equal to the value, and records the filter', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { contas: ['C1', 'C2'] });
    db.seed('integracao/b', { contas: ['C2'] });
    db.seed('integracao/c', { contas: [] });
    db.seed('integracao/d', {});
    const snap = await integracaoCollection
      .ref(asDb(db), {})
      .where('contas', 'array-contains', 'C1')
      .get();
    expect(snap.docs.map((d) => d.id)).toEqual(['a']);
    expect(db.consultas.at(-1)?.filtros).toEqual([['contas', 'array-contains', 'C1']]);
  });

  it('⚠️ NEAR-MISS: a scalar equal to the value, another type, a prefix or a nested array never match', async () => {
    const db = new FakeDb();
    db.seed('integracao/escalar', { contas: 'C1' });
    db.seed('integracao/numero', { contas: [1] });
    db.seed('integracao/prefixo', { contas: ['C10'] });
    db.seed('integracao/aninhado', { contas: [['C1']] });
    db.seed('integracao/certo', { contas: ['C1'], n: [1] });
    const ref = integracaoCollection.ref(asDb(db), {});
    expect((await ref.where('contas', 'array-contains', 'C1').get()).docs.map((d) => d.id)).toEqual(
      ['certo'],
    );
    // `1` is not `'1'`.
    expect((await ref.where('n', 'array-contains', '1').get()).docs).toEqual([]);
    expect((await ref.where('n', 'array-contains', 1).get()).docs.map((d) => d.id)).toEqual([
      'certo',
    ]);
  });

  it('refuses a value it does not model (an object, an array, null)', () => {
    const ref = integracaoCollection.ref(asDb(new FakeDb()), {});
    expect(() => ref.where('x', 'array-contains', { a: 1 })).toThrow(/array-contains/);
    expect(() => ref.where('x', 'array-contains', ['a'])).toThrow(/array-contains/);
    expect(() => ref.where('x', 'array-contains', null)).toThrow(/array-contains/);
    expect(() => ref.where('x', 'array-contains-any', ['a'])).toThrow(/operador/);
  });
});

describe('FakeDb.getAll (step 12: the stock send run’s masked produto read and its component records)', () => {
  it('one snapshot per ref, in order, each path recorded as a read; a missing doc is exists:false', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { nome: 'A' });
    const [a, b] = await asDb(db).getAll(refDe(db, 'a'), refDe(db, 'b'));
    expect(a?.exists).toBe(true);
    expect(a?.ref.path).toBe('integracao/a');
    expect(a?.data()).toEqual({ nome: 'A' });
    expect(b?.exists).toBe(false);
    expect(b?.data()).toBeUndefined();
    expect(db.leituras).toEqual(['integracao/a', 'integracao/b']);
  });

  it('the fieldMask keeps only the listed top-level fields the document HAS', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { nome: 'A', tipo: 3, ativo: true });
    const [a] = await asDb(db).getAll(refDe(db, 'a'), { fieldMask: ['nome', 'ausente'] });
    expect(a?.data()).toEqual({ nome: 'A' });
  });

  it('⚠️ NEAR-MISS: a mask does not drop the document — one holding none of the fields reads empty', async () => {
    const db = new FakeDb();
    db.seed('integracao/a', { tipo: 3 });
    const [a] = await asDb(db).getAll(refDe(db, 'a'), { fieldMask: ['nome'] });
    expect(a?.exists).toBe(true);
    expect(a?.data()).toEqual({});
  });

  it('refuses what it does not model: another option, an empty or dotted mask, no ref at all', () => {
    const db = new FakeDb();
    const getAll = (...args: unknown[]) => (db.getAll as (...a: unknown[]) => unknown)(...args);
    expect(() => getAll(refDe(db, 'a'), { readTime: 1 })).toThrow(/getAll/);
    expect(() => getAll(refDe(db, 'a'), { fieldMask: ['nome'], transactionId: 'x' })).toThrow(
      /getAll/,
    );
    expect(() => getAll(refDe(db, 'a'), { fieldMask: [] })).toThrow(/getAll/);
    expect(() => getAll(refDe(db, 'a'), { fieldMask: ['a.b'] })).toThrow(/getAll/);
    expect(() => getAll()).toThrow(/getAll/);
    expect(() => getAll('integracao/a')).toThrow(/getAll/);
  });

  it('a scripted read failure fails the call, as a get() would', async () => {
    const db = new FakeDb();
    db.falharProximaLeitura('integracao/a', grpc(14, 'UNAVAILABLE'));
    await expect(asDb(db).getAll(refDe(db, 'a'))).rejects.toMatchObject({ code: 14 });
  });
});
