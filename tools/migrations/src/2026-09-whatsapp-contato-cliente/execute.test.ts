import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  deleteLevels,
  executePlan,
  validatePlan,
  verifyPlan,
  type MigrationStore,
  type WriteOperation,
} from './execute';
import { parseWhatsappArgs } from './migrate';
import { fingerprint, planWhatsappMigration, type Raw, type SourceDocument } from './transform';
import { isChatGroupMember } from './walk';

const docs: SourceDocument[] = [
  { path: 'integracao/i', data: { tipo: INTEGRACAO_TIPO.whatsapp } },
  { path: 'clientes/c', data: {} },
  ...['a', 'z'].map((id) => ({
    path: `chat/${id}`,
    data: {
      origem: 'whatsapp',
      sender_id: '5511888888888_5511999998888',
      clienteOuterRef: 'clientes/c',
      integracaoOuterRef: 'integracao/i',
    },
  })),
  { path: 'chat/z/mensagem/x', data: { estadoEnvio: 7, tipo: 'c', conteudo: 'oi', mid: 'wa.1' } },
  { path: 'chat/z/unknown/x/nested/y', data: { untouched: { a: [1, '01'] } } },
];

function fixture(seed: readonly SourceDocument[] = docs) {
  const database = new Map(
    seed.map((d) => [d.path, { data: structuredClone(d.data), version: 1 }]),
  );
  let operations = 0;
  let failAt: number | null = null;
  let readManyCalls = 0;
  let onReadMany: ((call: number) => void) | null = null;
  const operationsLog: string[] = [];
  /** start/end of every mutation, to observe what the pool overlapped. */
  const timeline: string[] = [];
  const beforeMutation = (path: string) => {
    operations += 1;
    if (operations === failAt) throw new Error('simulated crash');
    operationsLog.push(path);
  };
  const stored = (path: string) => {
    const found = database.get(path);
    return found
      ? {
          fingerprint: fingerprint(found.data),
          version: found.version,
          fields: Object.keys(found.data),
        }
      : null;
  };
  /** Number of the commit that lands but loses its answer (and its confirmation). */
  let loseAnswerOf: { commit: number; readFails: boolean } | null = null;
  let commits = 0;
  let lostNow = false;
  const check = (op: WriteOperation) => {
    if (op.kind === 'create') {
      if (database.has(op.path)) throw new Error('already exists');
    } else if (database.get(op.path)?.version !== op.version) throw new Error('precondition');
  };
  const store: MigrationStore = {
    readMany: async (paths) => {
      readManyCalls += 1;
      onReadMany?.(readManyCalls);
      if (lostNow) {
        lostNow = false;
        if (loseAnswerOf?.readFails) throw new Error('offline');
      }
      return paths.map(stored);
    },
    commit: async (operations) => {
      commits += 1;
      const commit = commits;
      for (const op of operations) beforeMutation(`${op.kind}:${op.path}`);
      for (const op of operations) timeline.push(`start:${op.kind}:${op.path}`);
      // A real await between start and end, so concurrent commits interleave.
      await new Promise((r) => setTimeout(r, 0));
      // Atomic, like a WriteBatch: every precondition first, then every change.
      for (const op of operations) check(op);
      for (const op of operations) {
        if (op.kind === 'remove') database.delete(op.path);
        else
          database.set(op.path, {
            data: op.data,
            version: op.kind === 'replace' ? Number(op.version) + 1 : 1,
          });
        timeline.push(`end:${op.kind}:${op.path}`);
      }
      if (loseAnswerOf?.commit === commit) {
        lostNow = true;
        throw new Error('answer lost');
      }
    },
    // The walker is pinned in walk.test.ts; this fake answers its contract.
    unknownMembers: async (chats, known) =>
      [...database.keys()]
        .filter(isChatGroupMember)
        .filter((p) => chats.some((r) => p.startsWith(`${r}/`)) && !known.has(p))
        .sort(),
  };
  return {
    store,
    database,
    operationsLog,
    timeline,
    failAt: (n: number | null) => {
      failAt = n;
    },
    loseAnswerOf: (lost: typeof loseAnswerOf) => {
      loseAnswerOf = lost;
    },
    onReadMany: (fn: ((call: number) => void) | null) => {
      onReadMany = fn;
    },
  };
}
/** One operation per commit, so a test can stop between any two of them. */
const options = { apply: true, finalize: true, batch: 1, log: (_record: unknown) => {} };

describe('migration execution', () => {
  it('copies and verifies before deleting, children first; rerun is a no-op', async () => {
    const f = fixture();
    const plan = planWhatsappMigration('p', docs);
    expect(plan.conflicts).toEqual([]);
    const first = await executePlan(f.store, plan, options);
    expect(first.deletes).toBeGreaterThan(0);
    await verifyPlan(f.store, plan, true);
    const firstDelete = f.operationsLog.findIndex((p) => p.startsWith('remove:'));
    expect(f.operationsLog.slice(firstDelete).every((p) => p.startsWith('remove:'))).toBe(true);
    expect(f.operationsLog.at(-1)).toBe('remove:chat/z');
    expect(await executePlan(f.store, plan, options)).toEqual({ writes: 0, deletes: 0 });
  });
  it.each([1, 16])(
    'survives a crash after every operation without duplicating history (pool %i)',
    async (concurrency) => {
      const plan = planWhatsappMigration('p', docs);
      const count = plan.writes.length + plan.deletes.length;
      for (let failure = 1; failure <= count; failure++) {
        const f = fixture();
        f.failAt(failure);
        await expect(executePlan(f.store, plan, { ...options, concurrency })).rejects.toThrow(
          'simulated crash',
        );
        f.failAt(null);
        await executePlan(f.store, plan, { ...options, concurrency });
        await verifyPlan(f.store, plan, true);
        expect([...f.database.keys()].filter((p) => /^chat\/a\/mensagem\//.test(p))).toHaveLength(
          1,
        );
      }
    },
  );
  it('deletes an approved conversa with no cliente, messages and resumo first', async () => {
    const orphan = { ...docs[2]!.data, clienteOuterRef: null };
    const seed: SourceDocument[] = [
      ...docs,
      { path: 'chat/n', data: orphan },
      { path: 'chat/n/mensagem/m', data: { tipo: 'c', estadoEnvio: 7, conteudo: 'oi' } },
      { path: 'chat/n/resumo/r', data: { inquiry: 'x' } },
    ];
    const plan = planWhatsappMigration('p', seed, {}, { maxSemCliente: 1 });
    const f = fixture(seed);
    await executePlan(f.store, plan, { ...options, batch: 100 });
    await verifyPlan(f.store, plan, true);
    expect([...f.database.keys()].filter((p) => p.startsWith('chat/n'))).toEqual([]);
    const removed = f.operationsLog.filter((p) => p.startsWith('remove:chat/n'));
    expect(removed.at(-1)).toBe('remove:chat/n');
    expect(removed).toHaveLength(3);
  });
  it.each([1, 3])(
    'logs exactly the batches that landed before a crash (batch of %i)',
    async (batch) => {
      const plan = planWhatsappMigration('p', docs);
      const f = fixture();
      f.failAt(batch + 1);
      const logged: string[] = [];
      let flushed = 0;
      await expect(
        executePlan(f.store, plan, {
          ...options,
          batch,
          concurrency: 1,
          log: (r) => logged.push(`${r.kind}:${r.path}`),
          flush: () => {
            flushed = logged.length;
          },
        }),
      ).rejects.toThrow('simulated crash');
      // One commit at a time: the first landed, the second crashed, none after it started.
      expect(logged).toHaveLength(batch);
      expect(flushed).toBe(batch);
      for (const line of logged) {
        const path = line.replace('write:', '');
        const write = plan.writes.find((w) => w.path === path)!;
        expect(f.database.get(path)?.data).toEqual(write.after);
      }
    },
  );
  it('a write raced after the preflight fails its whole batch and overwrites nothing', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    const raced = plan.writes.find((w) => w.path === 'chat/a')!;
    expect(raced.before).not.toBeNull();
    const logged: string[] = [];
    await expect(
      executePlan(f.store, plan, {
        ...options,
        batch: 100,
        log: (r) => logged.push(r.kind),
        // The survey is done when the first batch asks for its slot.
        pace: async () => {
          f.database.set('chat/a', { data: { operator: 'won' }, version: 9 });
        },
      }),
    ).rejects.toThrow('precondition');
    expect(f.database.get('chat/a')?.data).toEqual({ operator: 'won' });
    expect([...f.database.keys()].sort()).toEqual(docs.map((d) => d.path).sort());
    expect(logged).toEqual([]);
  });
  it('a commit that landed but lost its answer counts as written, read back from the database', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    f.loseAnswerOf({ commit: 1, readFails: false });
    const logged: string[] = [];
    const result = await executePlan(f.store, plan, {
      ...options,
      log: (r) => logged.push(`${r.kind}:${r.path}`),
    });
    expect(result).toEqual({ writes: plan.writes.length, deletes: plan.deletes.length });
    expect(logged.filter((l) => l.startsWith('write:'))).toHaveLength(plan.writes.length);
  });
  it('logs a batch it cannot confirm as unconfirmed and rethrows the original error', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    f.loseAnswerOf({ commit: 1, readFails: true });
    const logged: string[] = [];
    await expect(
      executePlan(f.store, plan, {
        ...options,
        concurrency: 1,
        log: (r) => logged.push(r.kind),
      }),
    ).rejects.toThrow('answer lost');
    expect(logged).toEqual(['unconfirmed']);
    // The resume recognises it: nothing is written twice.
    f.loseAnswerOf(null);
    expect((await executePlan(f.store, plan, options)).writes).toBe(plan.writes.length - 1);
  });
  it('a batch still waiting for its paced slot does not start after another one failed', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    f.failAt(1);
    const waiting: Array<() => void> = [];
    let asked = 0;
    const run = executePlan(f.store, plan, {
      ...options,
      concurrency: 3,
      pace: () => {
        asked += 1;
        return asked === 1 ? Promise.resolve() : new Promise((go) => waiting.push(go));
      },
    });
    const refused = expect(run).rejects.toThrow('simulated crash');
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    // Let the first batch fail and be read back before the others get their slot.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    for (const go of waiting) go();
    await refused;
    expect([...f.database.keys()].sort()).toEqual(docs.map((d) => d.path).sort());
  });
  it('reads every document once before writing, once more before deleting', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    let calls = 0;
    f.onReadMany((n) => {
      calls = n;
    });
    await executePlan(f.store, plan, options);
    // Preflight, re-check after the copy, and the origins that must be gone.
    expect(calls).toBe(3);
  });
  it('a destination edited between the copy and the deletes stops the deletes', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    const copy = plan.writes.find((w) => w.path.startsWith('chat/a/mensagem/'))!;
    f.onReadMany((call) => {
      if (call === 2) f.database.set(copy.path, { data: { edited: true }, version: 2 });
    });
    await expect(executePlan(f.store, plan, options)).rejects.toThrow(
      `Destino não verificado: ${copy.path}`,
    );
    for (const path of plan.deletes) expect(f.database.has(path)).toBe(true);
  });
  it('every delete of a deeper level settles before any shallower delete starts', async () => {
    const seed: SourceDocument[] = [
      ...docs,
      ...['m1', 'm2', 'm3'].map((id) => ({
        path: `chat/z/mensagem/${id}`,
        data: { estadoEnvio: 3, tipo: 'c', conteudo: id },
      })),
      { path: 'chat/z/unknown/x/nested/w', data: { n: 1 } },
    ];
    const plan = planWhatsappMigration('p', seed);
    expect(plan.conflicts).toEqual([]);
    const f = fixture(seed);
    await executePlan(f.store, plan, { ...options, concurrency: 16 });
    const removes = f.timeline.filter((e) => e.includes(':remove:'));
    const depth = (e: string) => e.split(':remove:')[1]!.split('/').length;
    for (const [i, event] of removes.entries()) {
      if (!event.startsWith('start:')) continue;
      // Nothing deeper may still be running (or start later) once a shallower one starts.
      const deeperAfter = removes.slice(i + 1).filter((e) => depth(e) > depth(event));
      expect(deeperAfter, event).toEqual([]);
    }
    // And within a level the pool really overlapped (more than one start before an end).
    const firstEnd = removes.findIndex((e) => e.startsWith('end:'));
    expect(firstEnd).toBeGreaterThan(1);
    expect(deleteLevels(plan.deletes).map((l) => l[0]!.split('/').length)).toEqual([6, 4, 2]);
  });
  it('dry-run never mutates and finalize is separate', async () => {
    const f = fixture();
    const plan = planWhatsappMigration('p', docs);
    await executePlan(f.store, plan, { ...options, apply: false });
    expect(f.operationsLog).toEqual([]);
    await executePlan(f.store, plan, { ...options, finalize: false });
    expect(f.database.has('chat/z')).toBe(true);
    await executePlan(f.store, plan, options);
    expect(f.database.has('chat/z')).toBe(false);
  });
  it('names the FIRST drifted source in plan order, whatever the batch returned', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    // Plan order puts clientes/c before chat/z; a sorted or completion-ordered
    // report would name chat/z.
    f.database.set('chat/z', { data: { edit: 'operator' }, version: 2 });
    f.database.set('clientes/c', { data: { edit: 'operator' }, version: 2 });
    await expect(executePlan(f.store, plan, options)).rejects.toThrow(
      'Documento mudou desde o inventário: clientes/c',
    );
    expect(f.operationsLog).toEqual([]);
  });
  it.each([
    'chat/z/resumo/new',
    'chat/z/mensagem/x/resumo/deep',
    // chat/gone has no document of its own, only an inventoried message.
    'chat/gone/mensagem/new',
  ])('refuses %s, born after the copy, before any delete', async (path) => {
    const orphan = { path: 'chat/gone/mensagem/m', data: { estadoEnvio: 7, tipo: 'c' } };
    const seed = [...docs, orphan];
    const plan = planWhatsappMigration('p', seed);
    const f = fixture(seed);
    await executePlan(f.store, plan, { ...options, finalize: false });
    f.database.set(path, { data: {}, version: 1 });
    await expect(executePlan(f.store, plan, options)).rejects.toThrow(
      `Novo documento fora do inventário: ${path}`,
    );
    expect(f.operationsLog.some((p) => p.startsWith('remove:'))).toBe(false);
  });
  it('the accepted gap: a third name born after the manifest survives at its old path', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    f.database.set('chat/z/late/doc', { data: { keep: true }, version: 1 });
    await executePlan(f.store, plan, options);
    expect(f.database.has('chat/z')).toBe(false);
    expect(f.database.get('chat/z/late/doc')?.data).toEqual({ keep: true });
  });
  it('refuses drift and new messages before the first write', async () => {
    const plan = planWhatsappMigration('p', docs);
    const changed = fixture();
    changed.database.set('chat/z', { data: { edit: 'operator' } as Raw, version: 2 });
    await expect(executePlan(changed.store, plan, options)).rejects.toThrow('mudou');
    expect(changed.operationsLog).toEqual([]);
    const added = fixture();
    added.database.set('chat/a/mensagem/new', { data: {}, version: 1 });
    await expect(executePlan(added.store, plan, options)).rejects.toThrow('fora do inventário');
    expect(added.operationsLog).toEqual([]);
  });
  it('refuses conflicts and out-of-scope deletion manifests', async () => {
    const f = fixture();
    const plan = planWhatsappMigration('p', docs);
    await expect(
      executePlan(
        f.store,
        { ...plan, conflicts: [{ path: 'chat/a', reason: 'ambiguous' }] },
        options,
      ),
    ).rejects.toThrow('conflitos');
    await expect(
      executePlan(f.store, { ...plan, deletes: ['clientes/c'] }, options),
    ).rejects.toThrow('Exclusão');
    expect(f.operationsLog).toEqual([]);
  });
  it('allows pending in dry-run but blocks apply, finalization and verification', async () => {
    const f = fixture();
    const unlinked: Raw = {
      origem: 'whatsapp',
      integracaoOuterRef: 'integracao/i',
      sender_id: '5511888888888_5511999997777',
    };
    const plan = planWhatsappMigration('p', [...docs, { path: 'chat/unknown', data: unlinked }]);
    f.database.set('chat/unknown', { data: structuredClone(unlinked), version: 1 });
    expect(plan.pending).toHaveLength(1);
    await executePlan(f.store, plan, { ...options, apply: false });
    await expect(executePlan(f.store, plan, { ...options, finalize: false })).rejects.toThrow(
      'pendências legadas',
    );
    await expect(executePlan(f.store, plan, options)).rejects.toThrow('pendências legadas');
    await expect(verifyPlan(f.store, plan)).rejects.toThrow('pendências legadas');
    expect(f.operationsLog).toEqual([]);
  });
});

describe('verification of origins (finding #40)', () => {
  it('only the finalized verification sees origins an interrupted finalize left behind', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    expect(plan.deletes.length).toBeGreaterThan(1);
    // Crash on the second delete: the copy is complete, some origins remain.
    f.failAt(plan.writes.length + 2);
    await expect(executePlan(f.store, plan, { ...options, concurrency: 1 })).rejects.toThrow(
      'simulated crash',
    );
    await verifyPlan(f.store, plan);
    await expect(verifyPlan(f.store, plan, true)).rejects.toThrow('Origem ainda existe');
  });
  it('finalize compares origins by fingerprint and refuses one changed after the copy', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    await executePlan(f.store, plan, { ...options, finalize: false });
    // A one-character edit to a still-existing origin, between copy and finalize.
    const origin = f.database.get('chat/z/unknown/x/nested/y')!;
    f.database.set('chat/z/unknown/x/nested/y', {
      data: { untouched: { a: [1, '1'] } },
      version: origin.version + 1,
    });
    await expect(executePlan(f.store, plan, options)).rejects.toThrow(
      'Documento mudou desde o inventário: chat/z/unknown/x/nested/y',
    );
    expect(f.operationsLog.some((p) => p.startsWith('remove:'))).toBe(false);
  });
  it('a version-1 plan (full source data) is refused', () => {
    const plan = planWhatsappMigration('p', docs);
    expect(() => validatePlan({ ...plan, version: 1 } as unknown as typeof plan, 'p')).toThrow(
      'outra versão',
    );
  });
  it('validatePlan refuses a delete outside the inventory, and a near-miss path', () => {
    const plan = planWhatsappMigration('p', docs);
    expect(() => validatePlan({ ...plan, deletes: ['chat/zz'] }, 'p')).toThrow('Exclusão');
    expect(() => validatePlan({ ...plan, deletes: ['chat/z/mensagem'] }, 'p')).toThrow('Exclusão');
    expect(() => validatePlan(plan, 'p')).not.toThrow();
  });
});

describe('CLI guardrails', () => {
  it('requires explicit project, reviewed manifest and operational freeze', () => {
    expect(() => parseWhatsappArgs([])).toThrow('--project');
    expect(() => parseWhatsappArgs(['--project', 'p', '--apply'])).toThrow('--manifest');
    expect(() => parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--apply'])).toThrow(
      '--writers-stopped',
    );
    expect(() => parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--finalize'])).toThrow(
      '--apply',
    );
    // The shared parser accepts --escritas; this script paces batches and has
    // no `runMigration` opt-in to refuse it, so it refuses it itself.
    expect(() => parseWhatsappArgs(['--project', 'p', '--escritas', '64'])).toThrow(
      '--escritas is not supported',
    );
    for (const bad of ['', '-1', '1.5', '101', 'dois', '--report-only'])
      expect(() => parseWhatsappArgs(['--project', 'p', '--excluir-sem-cliente', bad])).toThrow(
        '--excluir-sem-cliente',
      );
    expect(() =>
      parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--excluir-sem-cliente', '2']),
    ).toThrow();
    expect(parseWhatsappArgs(['--project', 'p', '--excluir-sem-cliente', '2'])).toMatchObject({
      maxSemCliente: 2,
    });
    expect(parseWhatsappArgs(['--project', 'p']).maxSemCliente).toBeUndefined();
    expect(() => parseWhatsappArgs(['--project', 'p', '--ritmo', '800'])).toThrow('--apply');
    expect(() =>
      parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--censo-completo']),
    ).toThrow('--censo-completo');
    expect(() =>
      parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--censo-movidos']),
    ).toThrow('--censo-movidos');
    expect(() =>
      parseWhatsappArgs(['--project', 'p', '--censo-movidos', '--censo-completo']),
    ).toThrow('already covers');
    expect(parseWhatsappArgs(['--project', 'p', '--report-only', '--censo-movidos'])).toMatchObject(
      { movedCensus: true, fullCensus: false },
    );
    expect(
      parseWhatsappArgs(['--project', 'p', '--report-only', '--censo-completo']),
    ).toMatchObject({ fullCensus: true, reportOnly: true });
    expect(parseWhatsappArgs(['--project', 'p', '--report-only'])).toMatchObject({
      movedCensus: false,
      fullCensus: false,
    });
    expect(
      parseWhatsappArgs([
        '--project',
        'p',
        '--manifest',
        'm',
        '--apply',
        '--finalize',
        '--writers-stopped',
      ]),
    ).toMatchObject({
      projectId: 'p',
      apply: true,
      finalize: true,
      writersStopped: true,
    });
    expect(
      parseWhatsappArgs(['--project', 'p', '--manifest', 'm', '--verify', '--finalize']),
    ).toMatchObject({ verify: true, finalize: true, apply: false });
    expect(() => parseWhatsappArgs(['--project', 'p', '--verify', '--finalize'])).toThrow(
      '--manifest',
    );
    expect(() =>
      parseWhatsappArgs([
        '--project',
        'p',
        '--manifest',
        'm',
        '--verify',
        '--apply',
        '--writers-stopped',
      ]),
    ).toThrow('separate');
  });
});
