import type { WriteStream } from 'node:fs';
import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationArgs, type MigrationContext } from '../runner';
import { CAMPOS_CHAT, run } from './migrate';
import { CAMPOS_CLIENTE, CAMPOS_CONVERSA } from './transform';

/**
 * The `chat` walk, driven against a fake Firestore.
 *
 * `transform.test.ts` covers the verdicts. This covers what the pure module
 * cannot see: WHAT the walks fetch (a projection that drops a field the decision
 * reads turns `ja-normalizado` into an overwrite), and HOW the guarded writes
 * run (concurrently, each with its own precondition, logged in walk order, and
 * a fault surfaced only after everything that landed is in the JSONL).
 *
 * The fake PROJECTS like Firestore does: a `select(...)` walk hands back only
 * the selected fields. That is what makes the projection tests bite — a field
 * missing from the list arrives `undefined` here exactly as it would on the wire.
 *
 * Importing `migrate.ts` is safe under vitest: its `isMainModule` guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;

interface Comportamento {
  /** ms before the update settles. */
  atraso?: number;
  /** rejects the update with this (after `atraso`). */
  erro?: unknown;
}

interface Chamada {
  path: string;
  data: unknown;
  precondition: unknown;
}

function fakeDb(
  colecoes: Record<string, Record<string, Dados>>,
  comportamento: Record<string, Comportamento> = {},
) {
  const selects: Record<string, string[][]> = {};
  const gets: Record<string, number> = {};
  const chamadas: Chamada[] = [];
  let emVoo = 0;
  let maxEmVoo = 0;

  // One stable `updateTime` token per document, so a test can assert the write
  // carried THIS snapshot's stamp by identity.
  const tokens = new Map<string, { seconds: number; path: string }>();
  const token = (path: string) => {
    let t = tokens.get(path);
    if (!t) {
      t = { seconds: 1, path };
      tokens.set(path, t);
    }
    return t;
  };

  const ref = (path: string) => ({
    path,
    update: async (data: unknown, precondition: unknown) => {
      chamadas.push({ path, data, precondition });
      emVoo += 1;
      maxEmVoo = Math.max(maxEmVoo, emVoo);
      const c = comportamento[path] ?? {};
      try {
        await new Promise((r) => setTimeout(r, c.atraso ?? 1));
        if (c.erro !== undefined) throw c.erro;
      } finally {
        emVoo -= 1;
      }
    },
  });

  interface Estado {
    colecao: string;
    campos: string[] | null;
    limite: number | null;
    depoisDe: string | null;
  }

  const consulta = (e: Estado): Dados => ({
    select: (...campos: string[]) => {
      (selects[e.colecao] ??= []).push(campos);
      return consulta({ ...e, campos });
    },
    orderBy: () => consulta(e),
    limit: (n: number) => consulta({ ...e, limite: n }),
    startAfter: (doc: { id: string }) => consulta({ ...e, depoisDe: doc.id }),
    get: async () => {
      gets[e.colecao] = (gets[e.colecao] ?? 0) + 1;
      const todos = colecoes[e.colecao] ?? {};
      const ids = Object.keys(todos)
        .sort()
        .filter((id) => e.depoisDe === null || id > e.depoisDe);
      const pagina = e.limite === null ? ids : ids.slice(0, e.limite);
      const docs = pagina.map((id) => {
        const path = `${e.colecao}/${id}`;
        const inteiro = todos[id]!;
        const dados =
          e.campos === null
            ? inteiro
            : Object.fromEntries(Object.entries(inteiro).filter(([k]) => e.campos!.includes(k)));
        return { id, ref: ref(path), data: () => dados, updateTime: token(path) };
      });
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db = {
    collection: (colecao: string) =>
      consulta({ colecao, campos: null, limite: null, depoisDe: null }),
  };

  return {
    db: db as unknown as Firestore,
    selects,
    gets,
    chamadas,
    token,
    get maxEmVoo() {
      return maxEmVoo;
    },
  };
}

interface Linha {
  kind: string;
  path: string;
  field: string;
  value?: unknown;
  to?: unknown;
  reason?: string;
}

function contexto(
  db: Firestore,
  {
    apply = true,
    reportOnly = false,
    escritas,
  }: { apply?: boolean; reportOnly?: boolean; escritas?: number } = {},
) {
  const linhas: Linha[] = [];
  const stream = {
    write: (s: string) => {
      linhas.push(JSON.parse(s) as Linha);
      return true;
    },
  } as unknown as WriteStream;
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly,
    sink: new ChangeSink(stream),
    writer: new BatchWriter(db, apply),
    args: (escritas === undefined ? {} : { escritas }) as MigrationArgs,
  };
  return { ctx, linhas };
}

/** c1 ← u1 (prefixed), c2 ← u2 (bare legacy shape), c3+c4 both ← u3. */
const CLIENTES: Record<string, Dados> = {
  c1: { userCliente: 'documents/usuarios/u1', nome: 'Um' },
  c2: { userCliente: 'usuarios/u2', nome: 'Dois' },
  c3: { userCliente: 'usuarios/u3', nome: 'Três' },
  c4: { userCliente: 'documents/usuarios/u3', nome: 'Quatro' },
};

const MSG = 'documento alterado depois da leitura — outro escritor venceu, nada foi sobrescrito';

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('conversa-cliente-outer-ref — what the walks fetch', () => {
  it('projects clientes to CAMPOS_CLIENTE and chat to origem + CAMPOS_CONVERSA, nothing more', async () => {
    const f = fakeDb({
      clientes: CLIENTES,
      chat: { a: { usarioOuterRef: 'usuarios/u2', mensagensId: ['m1', 'm2'] } },
    });
    await run(contexto(f.db).ctx);

    expect(f.selects.clientes).toEqual([[...CAMPOS_CLIENTE]]);
    expect(f.selects.chat).toEqual([[...CAMPOS_CHAT]]);
    // Pinned literally too, so the list cannot drift along with its constant:
    // the unbounded message-id arrays must never come back on the wire.
    expect([...CAMPOS_CHAT].sort()).toEqual(['clienteOuterRef', 'origem', 'usarioOuterRef']);
    expect(CAMPOS_CHAT).not.toContain('mensagensId');
    expect(CAMPOS_CHAT).not.toContain('mensagensIdMap');
    expect(CAMPOS_CHAT).toEqual(expect.arrayContaining([...CAMPOS_CONVERSA]));
  });

  it('--report-only walks with the same projection and writes nothing', async () => {
    const f = fakeDb({ clientes: CLIENTES, chat: { a: { usarioOuterRef: 'usuarios/u2' } } });
    const { ctx, linhas } = contexto(f.db, { apply: false, reportOnly: true });
    const resumo = await run(ctx);

    expect(f.selects.chat).toEqual([[...CAMPOS_CHAT]]);
    expect(f.selects.clientes).toEqual([[...CAMPOS_CLIENTE]]);
    expect(resumo).toEqual({ docsScanned: 1, docsChanged: 0 });
    expect(f.chamadas).toEqual([]);
    expect(linhas).toEqual([]);
  });

  it('every field the decision reads survives the projection (near-misses stay distinct)', async () => {
    // Each pair differs in ONE projected field, and each field drives a
    // different verdict. Drop `clienteOuterRef` from the projection and `ja` is
    // written over a live writer's value; drop `origem` and the WhatsApp thread
    // is decided here instead of by its own pass; drop `usarioOuterRef` (or
    // `userCliente` on the clientes walk) and `res` is never written.
    const f = fakeDb({
      clientes: CLIENTES,
      chat: {
        ja: { clienteOuterRef: 'documents/clientes/cX', usarioOuterRef: 'usuarios/u2' },
        res: { usarioOuterRef: 'usuarios/u2' },
        wa: { origem: 'whatsapp', usarioOuterRef: 'usuarios/u2' },
      },
    });
    const { ctx, linhas } = contexto(f.db);
    const resumo = await run(ctx);

    expect(f.chamadas.map((c) => c.path)).toEqual(['chat/res']);
    expect(resumo).toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(linhas).toEqual([
      {
        kind: 'change',
        path: 'chat/res',
        field: 'clienteOuterRef',
        from: null,
        to: 'documents/clientes/c2',
      },
      {
        kind: 'skip',
        path: 'chat/wa',
        field: 'origem',
        value: 'whatsapp',
        reason: 'usar migrate:whatsapp-contato-cliente',
      },
    ]);
  });
});

describe('conversa-cliente-outer-ref — the legacy `user` corpus', () => {
  it('maps a Flutter-shaped conversa through a Flutter-shaped cliente (both name `user`)', async () => {
    // The 2026-12-04 rehearsal on the production copy: every imported ref named
    // `user/<uid>`, the pass accepted `usuarios` only, and it mapped nothing.
    const f = fakeDb({
      clientes: {
        cL: { userCliente: 'documents/user/uL', nome: 'Legado' },
        cB: { userCliente: 'user/uB', nome: 'Legado sem prefixo' },
      },
      chat: {
        a: { usarioOuterRef: 'documents/user/uL' },
        b: { usarioOuterRef: 'user/uB' },
      },
    });
    const { ctx, linhas } = contexto(f.db);
    const resumo = await run(ctx);

    expect(resumo).toEqual({ docsScanned: 2, docsChanged: 2 });
    expect(f.chamadas.map((c) => [c.path, c.data])).toEqual([
      ['chat/a', { clienteOuterRef: 'documents/clientes/cL' }],
      ['chat/b', { clienteOuterRef: 'documents/clientes/cB' }],
    ]);
    expect(linhas.every((l) => (l as { kind: string }).kind === 'change')).toBe(true);
  });
});

describe('conversa-cliente-outer-ref — the guarded writes', () => {
  it("each write asserts ITS OWN walk snapshot's updateTime (tier 1, by identity)", async () => {
    const f = fakeDb({
      clientes: CLIENTES,
      chat: { a: { usarioOuterRef: 'usuarios/u1' }, b: { usarioOuterRef: 'usuarios/u2' } },
    });
    await run(contexto(f.db).ctx);

    expect(f.chamadas).toHaveLength(2);
    for (const c of f.chamadas) {
      expect((c.precondition as { lastUpdateTime: unknown }).lastUpdateTime).toBe(f.token(c.path));
    }
    expect(f.chamadas.find((c) => c.path === 'chat/a')?.data).toEqual({
      clienteOuterRef: 'documents/clientes/c1',
    });
  });

  it('logs the page in WALK order whatever order the writes finished in', async () => {
    const perdeu = Object.assign(new Error('failed precondition'), { code: 9 });
    const f = fakeDb(
      {
        clientes: CLIENTES,
        chat: {
          a: { usarioOuterRef: 'usuarios/u9' }, // sem-cliente
          b: { usarioOuterRef: 'usuarios/u1' }, // resolvido, SLOW
          c: { usarioOuterRef: 'usuarios/u2' }, // resolvido, loses the race, FAST
          d: { usarioOuterRef: 'usuarios/u3' }, // ambiguo
          e: { usarioOuterRef: 'pedidos/x' }, // ref-invalida
        },
      },
      { 'chat/b': { atraso: 30 }, 'chat/c': { atraso: 0, erro: perdeu } },
    );
    const { ctx, linhas } = contexto(f.db);
    const resumo = await run(ctx);

    expect(linhas.map((l) => [l.kind, l.path])).toEqual([
      ['skip', 'chat/a'],
      ['change', 'chat/b'],
      ['skip', 'chat/c'],
      ['skip', 'chat/d'],
      ['skip', 'chat/e'],
    ]);
    // The race loss is REPORTED with the value it would have written, not
    // retried and not counted as a change.
    expect(linhas[2]).toEqual({
      kind: 'skip',
      path: 'chat/c',
      field: 'clienteOuterRef',
      value: 'documents/clientes/c2',
      reason: MSG,
    });
    expect(resumo).toEqual({ docsScanned: 5, docsChanged: 1 });
  });

  it.each([
    [16, 16],
    [undefined, 40], // the default (96) is wider than the 40 writes there are
  ])(
    'runs writes concurrently, never more than --escritas (%s) in flight',
    async (escritas, pico) => {
      const chat: Record<string, Dados> = {};
      for (let i = 0; i < 40; i += 1)
        chat[`k${String(i).padStart(2, '0')}`] = {
          usarioOuterRef: 'usuarios/u1',
        };
      const comportamento = Object.fromEntries(
        Object.keys(chat).map((id) => [`chat/${id}`, { atraso: 5 }]),
      );
      const f = fakeDb({ clientes: CLIENTES, chat }, comportamento);
      const resumo = await run(contexto(f.db, { escritas }).ctx);

      expect(resumo.docsChanged).toBe(40);
      expect(f.maxEmVoo).toBe(pico);
    },
  );

  it('a fault aborts the run AFTER logging every write that landed, and plans no further page', async () => {
    const falha = Object.assign(new Error('unavailable'), { code: 14 });
    // 301 conversas: two pages. The fault is on the first one.
    const chat: Record<string, Dados> = {};
    for (let i = 0; i < 301; i += 1)
      chat[`k${String(i).padStart(3, '0')}`] = {
        usarioOuterRef: i === 2 ? 'usuarios/u9' : 'usuarios/u1',
      };
    const f = fakeDb(
      { clientes: CLIENTES, chat },
      { 'chat/k000': { atraso: 20 }, 'chat/k001': { atraso: 0, erro: falha } },
    );
    const { ctx, linhas } = contexto(f.db);

    await expect(run(ctx)).rejects.toBe(falha);

    // k000 was in flight when k001 failed: it settled and is logged. k001 is
    // NOT logged as a change. The sem-cliente skip on k002 is a verdict, logged
    // in its place. Nothing past the pool's stop point was written.
    expect(linhas.slice(0, 2)).toEqual([
      {
        kind: 'change',
        path: 'chat/k000',
        field: 'clienteOuterRef',
        from: null,
        to: 'documents/clientes/c1',
      },
      {
        kind: 'skip',
        path: 'chat/k002',
        field: 'clienteOuterRef',
        value: 'u9',
        reason: 'nenhum cliente aponta para este usuario',
      },
    ]);
    expect(linhas.some((l) => l.path === 'chat/k001')).toBe(false);
    const escritos = new Set(f.chamadas.map((c) => c.path));
    expect(linhas.filter((l) => l.kind === 'change').every((l) => escritos.has(l.path))).toBe(true);
    expect(f.chamadas.length).toBeLessThan(300);
    // The walk reads page 2 while page 1's writes run, so that read may already
    // be in flight when the fault lands; it completes, and its page is dropped
    // unplanned — no write, no log line — and no third read is issued.
    expect(f.gets.chat).toBeLessThanOrEqual(2);
    expect(f.chamadas.some((c) => c.path === 'chat/k300')).toBe(false);
    expect(linhas.some((l) => l.path === 'chat/k300')).toBe(false);
  });

  it('walks every page (301 conversas → two key-ordered pages)', async () => {
    const chat: Record<string, Dados> = {};
    for (let i = 0; i < 301; i += 1)
      chat[`k${String(i).padStart(3, '0')}`] = {
        usarioOuterRef: 'usuarios/u2',
      };
    const f = fakeDb({ clientes: CLIENTES, chat });
    const { ctx, linhas } = contexto(f.db);
    const resumo = await run(ctx);

    expect(f.gets.chat).toBe(2);
    expect(resumo).toEqual({ docsScanned: 301, docsChanged: 301 });
    expect(linhas.map((l) => l.path)).toEqual(Object.keys(chat).map((id) => `chat/${id}`));
  });

  it('dry-run: logs every intended change and issues ZERO writes', async () => {
    const f = fakeDb({
      clientes: CLIENTES,
      chat: { a: { usarioOuterRef: 'usuarios/u1' }, b: { usarioOuterRef: 'usuarios/u3' } },
    });
    const { ctx, linhas } = contexto(f.db, { apply: false });
    const resumo = await run(ctx);

    expect(f.chamadas).toEqual([]);
    expect(resumo).toEqual({ docsScanned: 2, docsChanged: 1 });
    expect(linhas.map((l) => [l.kind, l.path])).toEqual([
      ['change', 'chat/a'],
      ['skip', 'chat/b'],
    ]);
  });
});
