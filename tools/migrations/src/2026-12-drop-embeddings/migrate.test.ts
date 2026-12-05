import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgendaVirtual, embaralhado, type Politica, ultimoPrimeiro } from '../agendaVirtual';
import { BatchWriter, ChangeSink, ESCRITAS_PADRAO, type MigrationContext } from '../runner';
import { run } from './migrate';
import { CAMPOS_POR_COLECAO } from './transform';

/**
 * The walk + the deletes, driven against a fake Firestore.
 *
 * `transform.test.ts` covers which keys go. This covers what the pure module
 * cannot see: that each walk is PROJECTED to its collection's keys and ordered
 * by document id, that the write is a bare `FieldValue.delete()` patch with NO
 * precondition (tier 0), that the `out/` log holds a `change` only for a delete
 * that landed and never the vector itself, and that a second pass converges.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
  /** Thrown by this doc's `update`, to fake a delete or a fault. */
  updateError?: unknown;
}

interface UpdateCall {
  path: string;
  data: Record<string, unknown>;
  /** Every argument after the patch. Tier 0 sends none. */
  extra: unknown[];
}

function fakeDb(corpus: Partial<Record<string, FakeDoc[]>>, agenda?: AgendaVirtual) {
  // With an agenda every read and write PARKS until the test releases it — no
  // timers, so the order the writes finish in is the policy's, not the machine's.
  const atrasar = <T>(rotulo: string, produzir: () => T): Promise<T> =>
    agenda ? agenda.estacionar(rotulo, 1, produzir) : Promise.resolve().then(produzir);
  const walked: string[] = [];
  const selects: Array<{ colecao: string; campos: string[] }> = [];
  const orderBys: unknown[] = [];
  const updates: UpdateCall[] = [];

  const snapshotOf = (colecao: string, d: FakeDoc, campos: readonly string[] | null) => {
    const path = `${colecao}/${d.id}`;
    const projected: Record<string, unknown> = {};
    if (campos === null) Object.assign(projected, d.data);
    else for (const c of campos) if (Object.hasOwn(d.data, c)) projected[c] = d.data[c];
    return {
      id: d.id,
      data: () => projected,
      ref: {
        path,
        update: (data: Record<string, unknown>, ...extra: unknown[]) =>
          atrasar(`escrita:${path}`, () => {
            updates.push({ path, data, extra });
            if (d.updateError !== undefined) throw d.updateError;
            // Apply it, so a second pass sees the swept document.
            for (const [k, v] of Object.entries(data)) {
              if (v === FieldValue.delete()) delete d.data[k];
              else d.data[k] = v;
            }
          }),
      },
    };
  };

  interface State {
    colecao: string;
    campos: readonly string[] | null;
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    select: (...campos: string[]) => {
      selects.push({ colecao: st.colecao, campos });
      return query({ ...st, campos });
    },
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { id: string }) => query({ ...st, after: snap.id }),
    get: () =>
      atrasar('leitura', () => {
        const docs = [...(corpus[st.colecao] ?? [])]
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .filter((d) => st.after === null || d.id > st.after)
          .slice(0, st.limit)
          .map((d) => snapshotOf(st.colecao, d, st.campos));
        return { empty: docs.length === 0, size: docs.length, docs };
      }),
  });

  const db = {
    collection: (colecao: string) => {
      walked.push(colecao);
      return query({ colecao, campos: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
  };
  return { db: db as never, walked, selects, orderBys, updates };
}

function ctxFor(db: never, apply: boolean, targets: string[] = [], escritas?: number) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const sink = new ChangeSink(stream as never);
  const writer = new BatchWriter(db, apply);
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: false,
    sink,
    writer,
    args: {
      projectId: 'p',
      apply,
      reportOnly: false,
      targets,
      ...(escritas === undefined ? {} : { escritas }),
    },
  };
  return { ctx, lines, writer };
}

const code = (n: number) => Object.assign(new Error(`grpc ${n}`), { code: n });
const vetor = (n: number) => FieldValue.vector(Array.from({ length: n }, () => 0.5));

let logs: string[];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
    logs.push(String(m));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('drop-embeddings run() — the walk', () => {
  it('walks produtos then clientes, each PROJECTED to its own keys and ordered by document id', async () => {
    const f = fakeDb({});
    await run(ctxFor(f.db, false).ctx);

    expect(f.walked).toEqual(['produtos', 'clientes']);
    expect(f.selects).toEqual([
      { colecao: 'produtos', campos: [...CAMPOS_POR_COLECAO.produtos] },
      { colecao: 'clientes', campos: [...CAMPOS_POR_COLECAO.clientes] },
    ]);
    expect(f.orderBys).toHaveLength(2);
    for (const o of f.orderBys) expect((o as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('--target clientes walks clientes only', async () => {
    const f = fakeDb({ produtos: [{ id: 'p', data: { nome_embedding: vetor(3) } }] });
    await expect(run(ctxFor(f.db, true, ['clientes']).ctx)).resolves.toEqual({
      docsScanned: 0,
      docsChanged: 0,
    });
    expect(f.walked).toEqual(['clientes']);
    expect(f.updates).toEqual([]);
  });

  it('pages past PAGE_SIZE without skipping or repeating a document', async () => {
    const produtos = Array.from({ length: 650 }, (_, i) => ({
      id: `p${String(i).padStart(4, '0')}`,
      data: i % 2 === 0 ? { nome_embedding: null } : { nome: 'sem vetor' },
    }));
    const f = fakeDb({ produtos });
    await expect(run(ctxFor(f.db, true, ['produtos']).ctx)).resolves.toEqual({
      docsScanned: 650,
      docsChanged: 325,
    });
    expect(new Set(f.updates.map((u) => u.path)).size).toBe(325);
  });
});

describe('drop-embeddings run() — dry-run', () => {
  it('issues NO write, and logs each key it would delete with a DESCRIBED value', async () => {
    const f = fakeDb({
      produtos: [
        { id: 'a', data: { nome: 'x', nome_embedding: vetor(768) } },
        { id: 'b', data: { nome: 'sem vetor' } },
      ],
      clientes: [{ id: 'c', data: { nome_embedding: null, telefone_embedding: [0.1, 0.2] } }],
    });
    const { ctx, lines, writer } = ctxFor(f.db, false);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 2 });

    expect(f.updates).toEqual([]);
    expect(writer.committed).toBe(0);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'produtos/a',
        field: 'nome_embedding',
        from: { tipo: 'vetor', dimensoes: 768 },
        to: null,
      },
      { kind: 'change', path: 'clientes/c', field: 'nome_embedding', from: null, to: null },
      {
        kind: 'change',
        path: 'clientes/c',
        field: 'telefone_embedding',
        from: { tipo: 'array', tamanho: 2 },
        to: null,
      },
    ]);
  });

  it('prints one "documents carrying the key" line per collection and key', async () => {
    const f = fakeDb({
      produtos: [{ id: 'a', data: { nome_embedding: vetor(2) } }],
      clientes: [
        { id: 'c1', data: { nome_embedding: vetor(2), telefone_embedding: vetor(2) } },
        { id: 'c2', data: { nome_embedding: null } },
      ],
    });
    await run(ctxFor(f.db, false).ctx);

    const resumo = logs.join('\n');
    expect(resumo).toContain('produtos.nome_embedding: 1 documents carrying the key');
    expect(resumo).toContain('clientes.nome_embedding: 2 documents carrying the key');
    expect(resumo).toContain('clientes.telefone_embedding: 1 documents carrying the key');
  });
});

describe('drop-embeddings run() — apply', () => {
  it('sends ONLY FieldValue.delete() for the present keys, with NO precondition (tier 0)', async () => {
    const f = fakeDb({
      produtos: [
        { id: 'a', data: { nome: 'x', nome_embedding: vetor(4), telefone_embedding: vetor(4) } },
        { id: 'b', data: { nome: 'sem vetor', nomeEmbedding: vetor(4) } },
      ],
      clientes: [
        { id: 'c', data: { nome: 'Maria', telefone_embedding: vetor(4) } },
        { id: 'd', data: { nome_embedding: null, telefone_embedding: null } },
      ],
    });
    const { ctx, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 4, docsChanged: 3 });

    expect(f.updates).toEqual([
      { path: 'produtos/a', data: { nome_embedding: FieldValue.delete() }, extra: [] },
      { path: 'clientes/c', data: { telefone_embedding: FieldValue.delete() }, extra: [] },
      {
        path: 'clientes/d',
        data: { nome_embedding: FieldValue.delete(), telefone_embedding: FieldValue.delete() },
        extra: [],
      },
    ]);
    for (const u of f.updates) {
      for (const v of Object.values(u.data)) expect(v).toBe(FieldValue.delete());
    }
    expect(writer.committed).toBe(3);
  });

  it('a deleted document (NOT_FOUND) is a logged skip, and the pass goes on', async () => {
    const f = fakeDb({
      clientes: [
        { id: 'a', data: { nome_embedding: vetor(2) }, updateError: code(5) },
        { id: 'b', data: { nome_embedding: null } },
      ],
    });
    const { ctx, lines, writer } = ctxFor(f.db, true, ['clientes']);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 1 });

    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'clientes/a',
        field: 'nome_embedding',
        value: { tipo: 'vetor', dimensoes: 2 },
        reason: 'deleted',
      },
      { kind: 'change', path: 'clientes/b', field: 'nome_embedding', from: null, to: null },
    ]);
    expect(writer.committed).toBe(1);
    expect(logs.join('\n')).toContain('1 deleted between the read and the write');
  });

  it('any other fault REJECTS the run, after logging only the deletes that landed', async () => {
    const fault = code(7);
    const f = fakeDb({
      clientes: [
        { id: 'a', data: { nome_embedding: null } },
        { id: 'b', data: { nome_embedding: null }, updateError: fault },
        { id: 'c', data: { nome_embedding: null } },
      ],
    });
    const { ctx, lines, writer } = ctxFor(f.db, true, ['clientes']);

    await expect(run(ctx)).rejects.toBe(fault);

    // `c` was already in flight (16-wide pool), so it settled and is logged;
    // `b` failed and claims nothing.
    expect(lines).toEqual([
      { kind: 'change', path: 'clientes/a', field: 'nome_embedding', from: null, to: null },
      { kind: 'change', path: 'clientes/c', field: 'nome_embedding', from: null, to: null },
    ]);
    expect(writer.committed).toBe(2);
  });

  it('a string "5" is a fault, not a delete — the NOT_FOUND check is numeric', async () => {
    const fault = Object.assign(new Error('not grpc'), { code: '5' });
    const f = fakeDb({
      clientes: [{ id: 'a', data: { nome_embedding: null }, updateError: fault }],
    });
    await expect(run(ctxFor(f.db, true, ['clientes']).ctx)).rejects.toBe(fault);
  });
});

describe('drop-embeddings run() — convergence', () => {
  it('apply, then a dry-run: 0 documents carrying the key, and nothing logged', async () => {
    const f = fakeDb({
      produtos: [
        { id: 'a', data: { nome: 'x', nome_embedding: vetor(8), telefone_embedding: vetor(8) } },
      ],
      clientes: [
        { id: 'c', data: { nome: 'Maria', nome_embedding: null, telefone_embedding: [] } },
      ],
    });

    await run(ctxFor(f.db, true).ctx);

    logs = [];
    const segunda = ctxFor(f.db, false);
    await expect(run(segunda.ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 0 });
    expect(segunda.lines).toEqual([]);

    const resumo = logs.join('\n');
    expect(resumo).toContain('produtos.nome_embedding: 0 documents carrying the key');
    expect(resumo).toContain('clientes.nome_embedding: 0 documents carrying the key');
    expect(resumo).toContain('clientes.telefone_embedding: 0 documents carrying the key');
    // The produto's telefone_embedding is not a key this sweep owns (transform.ts).
    expect(f.updates.map((u) => u.path)).toEqual(['produtos/a', 'clientes/c']);
  });
});

describe('drop-embeddings run() — one pool of --escritas writes across pages', () => {
  /** 700 produtos (three pages) with a vector, one deleted under the walk, one fault-free. */
  const corpus = (): Partial<Record<string, FakeDoc[]>> => ({
    produtos: Array.from({ length: 700 }, (_, i) => ({
      id: `p${String(i).padStart(4, '0')}`,
      data: i % 9 === 4 ? { nome: 'sem vetor' } : { nome_embedding: vetor(3) },
      ...(i % 97 === 50 ? { updateError: code(5) } : {}),
    })),
  });

  it.each([[7], [ESCRITAS_PADRAO]])(
    'never has more than --escritas (%i) deletes in flight, and does reach it',
    async (escritas) => {
      const agenda = new AgendaVirtual();
      const f = fakeDb(corpus(), agenda);
      const { ctx } = ctxFor(f.db, true, ['produtos'], escritas);
      let pico = 0;
      await agenda.conduzir(run(ctx), undefined, (a) => {
        const emVoo = a.contar('escrita:');
        expect(emVoo).toBeLessThanOrEqual(escritas);
        pico = Math.max(pico, emVoo);
      });
      expect(pico).toBe(escritas);
    },
  );

  it.each<[string, Politica]>([
    ['newest first', ultimoPrimeiro],
    ['shuffled (seed 7)', embaralhado(7)],
  ])('deletes finishing in any order (%s) leave the JSONL identical', async (_nome, politica) => {
    const referencia = fakeDb(corpus());
    const ref = ctxFor(referencia.db, true, ['produtos']);
    const resumoRef = await run(ref.ctx);
    // Not vacuous: changes and `deleted` skips on every page.
    expect(ref.lines.filter((l) => l.kind === 'change').length).toBeGreaterThan(600);
    expect(ref.lines.filter((l) => l.kind === 'skip').length).toBeGreaterThanOrEqual(6);

    const agenda = new AgendaVirtual();
    const f = fakeDb(corpus(), agenda);
    const { ctx, lines } = ctxFor(f.db, true, ['produtos']);
    const resumo = await agenda.conduzir(run(ctx), politica);

    expect(lines).toEqual(ref.lines);
    expect(resumo).toEqual(resumoRef);
  });
});
