import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  deleteLevels,
  executePlan,
  validatePlan,
  verifyPlan,
  type MigrationStore,
} from './execute';
import { parseWhatsappArgs } from './migrate';
import { planWhatsappMigration, type Raw, type SourceDocument } from './transform';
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
  // A real await between start and end, so concurrent mutations interleave.
  const mutate = async (label: string, body: () => void) => {
    beforeMutation(label);
    timeline.push(`start:${label}`);
    await new Promise((r) => setTimeout(r, 0));
    body();
    timeline.push(`end:${label}`);
  };
  const store: MigrationStore = {
    read: async (path) => database.get(path) ?? null,
    readMany: async (paths) => {
      readManyCalls += 1;
      onReadMany?.(readManyCalls);
      return paths.map((p) => database.get(p) ?? null);
    },
    create: (path, data) =>
      mutate(`create:${path}`, () => {
        if (database.has(path)) throw new Error('already exists');
        database.set(path, { data, version: 1 });
      }),
    replace: (path, data, version) =>
      mutate(`replace:${path}`, () => {
        if (database.get(path)?.version !== version) throw new Error('precondition');
        database.set(path, { data, version: Number(version) + 1 });
      }),
    remove: (path, version) =>
      mutate(`remove:${path}`, () => {
        if (database.get(path)?.version !== version) throw new Error('precondition');
        database.delete(path);
      }),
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
    onReadMany: (fn: ((call: number) => void) | null) => {
      onReadMany = fn;
    },
  };
}
const options = { apply: true, finalize: true, log: (_record: unknown) => {} };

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
  it('logs exactly the writes that landed, in plan order, before rethrowing a crash', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    f.failAt(2);
    const logged: string[] = [];
    await expect(
      executePlan(f.store, plan, {
        ...options,
        concurrency: 1,
        log: (r) => logged.push(`${r.kind}:${r.path}`),
      }),
    ).rejects.toThrow('simulated crash');
    // Pool of one: the first write landed, the second crashed, nothing after it started.
    expect(logged).toEqual([`write:${plan.writes[0]!.path}`]);
    expect(f.operationsLog).toHaveLength(1);
  });
  it('a conflict found after preflight stops the pass before any write lands', async () => {
    const plan = planWhatsappMigration('p', docs);
    const f = fixture();
    const target = plan.writes.at(-1)!;
    // readMany #1 sources, #2 write targets (preflight); #3 is the write loop.
    f.onReadMany((call) => {
      if (call === 3) f.database.set(target.path, { data: { raced: true }, version: 9 });
    });
    await expect(executePlan(f.store, plan, { ...options, concurrency: 16 })).rejects.toThrow(
      `Conflito durante aplicação: ${target.path}`,
    );
    expect(f.operationsLog).toEqual([]);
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
    // The shared parser accepts --escritas; this script has a fixed width and
    // no `runMigration` opt-in to refuse it, so it refuses it itself.
    expect(() => parseWhatsappArgs(['--project', 'p', '--escritas', '64'])).toThrow(
      '--escritas is not supported',
    );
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
