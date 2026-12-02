import { describe, expect, it } from 'vitest';
import {
  isNotFound,
  logRowsInInputOrder,
  PLAN_FIELDS,
  planUltimaModificacao,
  SKIP_REASON,
  WRITE_VERDICT,
  type WriteVerdict,
} from './transform';

const FALLBACK = 1_700_000_000_000;

describe('planUltimaModificacao', () => {
  it('backfills a produto whose key is ABSENT, preferring its own timestamp', () => {
    expect(planUltimaModificacao({ nome: 'x', timestamp: 1_690_000_000_000 }, FALLBACK)).toEqual({
      action: 'change',
      from: null,
      to: 1_690_000_000_000,
    });
  });

  it('falls back to the migration clock when timestamp is unusable', () => {
    // Absent, null, and a legacy ISO string that never got normalized on disk.
    for (const timestamp of [undefined, null, '2026-01-01T00:00:00.000Z', Number.NaN]) {
      expect(planUltimaModificacao({ nome: 'x', timestamp }, FALLBACK)).toEqual({
        action: 'change',
        from: null,
        to: FALLBACK,
      });
    }
  });

  it('LEAVES A STORED null ALONE — it is already visible to orderBy', () => {
    // The bug is an ABSENT key, not a null one: Firestore indexes null and
    // sorts it last in DESC. Overwriting it would jump a produto the operator
    // never touched to the top of /produtos.
    expect(planUltimaModificacao({ nome: 'x', ultimaModificacao: null }, FALLBACK)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.present,
      value: null,
    });
  });

  it('is IDEMPOTENT — re-running finds the key it just wrote and skips', () => {
    // What makes the script re-runnable, which matters because the legacy app
    // keeps writing the source project until the cutover switches it off: an
    // early run is a rehearsal, the authoritative run is inside the window.
    const doc: Record<string, unknown> = { nome: 'x', timestamp: 1_690_000_000_000 };
    const first = planUltimaModificacao(doc, FALLBACK);
    expect(first.action).toBe('change');
    if (first.action !== 'change') throw new Error('unreachable');

    doc.ultimaModificacao = first.to;
    expect(planUltimaModificacao(doc, FALLBACK)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.present,
      value: 1_690_000_000_000,
    });
  });

  it('skips a produto that already carries a real stamp', () => {
    expect(
      planUltimaModificacao({ nome: 'x', ultimaModificacao: 1_695_000_000_000 }, FALLBACK),
    ).toEqual({ action: 'skip', reason: SKIP_REASON.present, value: 1_695_000_000_000 });
  });

  it('keys on PRESENCE, not truthiness — a 0 stamp is left alone', () => {
    // `0` is falsy and `!data.ultimaModificacao` would rewrite it; the key
    // exists, so the row is already indexed and must not move.
    expect(planUltimaModificacao({ ultimaModificacao: 0 }, FALLBACK)).toEqual({
      action: 'skip',
      reason: SKIP_REASON.present,
      value: 0,
    });
  });
});

describe('planUltimaModificacao on legacy cliente shapes (#2265)', () => {
  // The Flutter `Cliente` model has no `ultimaModificacao` field at all, and
  // writes `timestamp` as ms — the same unit as the key, so no conversion.
  it('an ABSENT key is written from the cliente timestamp', () => {
    expect(
      planUltimaModificacao(
        { nome: 'Maria', cpf_cnpj: '1', timestamp: 1_600_000_000_000 },
        FALLBACK,
      ),
    ).toEqual({ action: 'change', from: null, to: 1_600_000_000_000 });
  });

  it('near-miss: a PRESENT null and a present number are left alone', () => {
    expect(
      planUltimaModificacao({ nome: 'Maria', ultimaModificacao: null, timestamp: 1 }, FALLBACK),
    ).toEqual({
      action: 'skip',
      reason: SKIP_REASON.present,
      value: null,
    });
    expect(
      planUltimaModificacao({ nome: 'Maria', ultimaModificacao: 1_650_000_000_000 }, FALLBACK),
    ).toEqual({
      action: 'skip',
      reason: SKIP_REASON.present,
      value: 1_650_000_000_000,
    });
  });

  it.each([
    ['an ISO string', '2026-01-01T00:00:00.000Z'],
    ['NaN', Number.NaN],
    ['null', null],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('a non-finite timestamp (%s) takes the run-clock fallback', (_label, timestamp) => {
    expect(planUltimaModificacao({ nome: 'Maria', timestamp }, FALLBACK)).toEqual({
      action: 'change',
      from: null,
      to: FALLBACK,
    });
  });
});

/**
 * Every key `fn` touches on `data` — `get`, `in` (`has`) and enumeration — so a
 * test can assert the plan's whole input. Enumeration is recorded as a sentinel
 * because a plan that walks `Object.keys` reads EVERY field, which no closed
 * projection can serve.
 */
function keysRead(data: Record<string, unknown>, fn: (d: Record<string, unknown>) => unknown) {
  const read = new Set<string>();
  const proxy = new Proxy(data, {
    get(target, key, receiver) {
      read.add(String(key));
      return Reflect.get(target, key, receiver) as unknown;
    },
    has(target, key) {
      read.add(String(key));
      return Reflect.has(target, key);
    },
    ownKeys(target) {
      read.add('<enumerated every key>');
      return Reflect.ownKeys(target);
    },
  });
  fn(proxy);
  return [...read];
}

/** What a Firestore `.select(...fields)` snapshot holds: present keys only. */
function project(data: Record<string, unknown>, fields: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in data) out[f] = data[f];
  return out;
}

describe('PLAN_FIELDS — the walk projection is the transform input', () => {
  const fullDocs: Record<string, Record<string, unknown>> = {
    absent: { nome: 'x', fotos: ['a'], precos: { L1: 1 }, timestamp: 1_690_000_000_000 },
    absentNoTimestamp: { nome: 'x', fotos: ['a'] },
    nullStamp: { nome: 'x', fotos: ['a'], ultimaModificacao: null, timestamp: 1 },
    realStamp: { nome: 'x', ultimaModificacao: 1_695_000_000_000, timestamp: 1 },
  };

  it.each(Object.entries(fullDocs))(
    'the plan reads nothing outside PLAN_FIELDS (%s)',
    (_name, doc) => {
      const read = keysRead(doc, (d) => planUltimaModificacao(d, FALLBACK));
      expect(read.length).toBeGreaterThan(0); // the recorder is live, not vacuous
      for (const key of read) expect(PLAN_FIELDS as readonly string[]).toContain(key);
    },
  );

  it.each(Object.entries(fullDocs))(
    'a doc reduced to PLAN_FIELDS plans exactly as the full doc (%s)',
    (_name, doc) => {
      expect(planUltimaModificacao(project(doc, PLAN_FIELDS), FALLBACK)).toEqual(
        planUltimaModificacao(doc, FALLBACK),
      );
    },
  );

  it('near-miss: a projection WITHOUT ultimaModificacao turns a null-stamp skip into a write', () => {
    // The failure the coupling test exists to catch: an absent key is the write
    // trigger, so a projection that drops it rewrites a stored null.
    const doc = fullDocs.nullStamp!;
    expect(planUltimaModificacao(doc, FALLBACK).action).toBe('skip');
    expect(planUltimaModificacao(project(doc, ['timestamp']), FALLBACK).action).toBe('change');
  });

  it('near-miss: a projection WITHOUT timestamp changes the backfilled value', () => {
    const doc = fullDocs.absent!;
    expect(planUltimaModificacao(project(doc, ['ultimaModificacao']), FALLBACK)).not.toEqual(
      planUltimaModificacao(doc, FALLBACK),
    );
  });

  it('the projector keeps a stored null PRESENT and an absent key ABSENT', () => {
    expect('ultimaModificacao' in project({ ultimaModificacao: null }, PLAN_FIELDS)).toBe(true);
    expect('ultimaModificacao' in project({ nome: 'x' }, PLAN_FIELDS)).toBe(false);
  });
});

describe('isNotFound — the one fault that becomes a logged skip', () => {
  it('matches a numeric gRPC NOT_FOUND (5)', () => {
    expect(isNotFound(Object.assign(new Error('no document to update'), { code: 5 }))).toBe(true);
  });

  it.each([
    ['FAILED_PRECONDITION (9)', Object.assign(new Error('x'), { code: 9 })],
    ['PERMISSION_DENIED (7)', Object.assign(new Error('x'), { code: 7 })],
    ['UNAVAILABLE (14)', Object.assign(new Error('x'), { code: 14 })],
    ['a STRING "5"', Object.assign(new Error('x'), { code: '5' })],
    ['a code-less Error', new Error('not found')],
    ['null', null],
    ['a bare number 5', 5],
  ])('does NOT match %s — the caller rethrows it', (_label, err) => {
    expect(isNotFound(err)).toBe(false);
  });
});

describe('logRowsInInputOrder — the log claims only what landed', () => {
  const pending = [
    { path: 'produtos/a', to: 1 },
    { path: 'produtos/b', to: 2 },
    { path: 'produtos/c', to: 3 },
    { path: 'produtos/d', to: 4 },
    { path: 'produtos/e', to: 5 },
  ];
  const ok = (value: WriteVerdict): PromiseSettledResult<WriteVerdict> => ({
    status: 'fulfilled',
    value,
  });

  it('change for landed, skip with reason for a lost race or a delete, input order', () => {
    expect(
      logRowsInInputOrder(pending.slice(0, 3), [
        ok(WRITE_VERDICT.changedSinceRead),
        ok(WRITE_VERDICT.landed),
        ok(WRITE_VERDICT.deleted),
      ]),
    ).toEqual([
      { kind: 'skip', path: 'produtos/a', value: 1, reason: 'changed-since-read' },
      { kind: 'change', path: 'produtos/b', from: null, to: 2 },
      { kind: 'skip', path: 'produtos/c', value: 3, reason: 'deleted' },
    ]);
  });

  it('a FAILED item and a NEVER-STARTED item get no row at all', () => {
    const fault = new Error('permission denied');
    expect(
      logRowsInInputOrder(pending, [
        ok(WRITE_VERDICT.landed),
        { status: 'rejected', reason: fault },
        ok(WRITE_VERDICT.landed),
        undefined,
        undefined,
      ]),
    ).toEqual([
      { kind: 'change', path: 'produtos/a', from: null, to: 1 },
      { kind: 'change', path: 'produtos/c', from: null, to: 3 },
    ]);
  });
});
