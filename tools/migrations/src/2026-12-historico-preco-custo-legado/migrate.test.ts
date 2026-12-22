import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, type ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { CAMPO_DE_EXISTENCIA, PAGE_SIZE, run } from './migrate';
import { alvoIdDe } from './transform';

/**
 * The walk, driven against a fake Firestore. `transform.test.ts` covers every
 * decision; this covers what the pure module cannot see — that the converter
 * WRITES what it decided and the purge DELETES only what it verified, that the
 * parent produto is read once (masked) per run, that a page is deleted in one
 * atomic batch, and that the two runs compose: convert, re-convert (nothing),
 * purge, re-purge (nothing).
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;

interface Registro {
  getAlls: Array<{ paths: string[]; fieldMask: unknown }>;
  sets: string[];
  deletes: string[];
  commits: number;
  /** ops per committed batch, in order. */
  lotes: number[];
}

const ultimo = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function fakeDb(inicial: Record<string, Dados | unknown>): {
  db: Firestore;
  store: Map<string, unknown>;
  reg: Registro;
} {
  const store = new Map<string, unknown>(Object.entries(inicial));
  const reg: Registro = { getAlls: [], sets: [], deletes: [], commits: 0, lotes: [] };
  const ref = (path: string) => ({ path, id: ultimo(path) });

  const consulta = (grupo: string, limite: number, depoisDe: string | null): Dados => ({
    orderBy: () => consulta(grupo, limite, depoisDe),
    limit: (n: number) => consulta(grupo, n, depoisDe),
    startAfter: (snap: { ref: { path: string } }) => consulta(grupo, limite, snap.ref.path),
    get: () => {
      const docs = [...store.keys()]
        .filter((p) => p.split('/').at(-2) === grupo)
        .sort()
        .filter((p) => depoisDe == null || p > depoisDe)
        .slice(0, limite)
        .map((p) => {
          const data = structuredClone(store.get(p));
          return { ref: ref(p), data: () => data };
        });
      return Promise.resolve({ empty: docs.length === 0, size: docs.length, docs });
    },
  });

  const db = {
    collectionGroup: (nome: string) => consulta(nome, Number.POSITIVE_INFINITY, null),
    doc: ref,
    getAll: (...args: unknown[]) => {
      const ultimoArg = args.at(-1) as { path?: string; fieldMask?: string[] };
      const opcoes: { fieldMask?: string[] } =
        ultimoArg.path === undefined ? (args.pop() as { fieldMask: string[] }) : {};
      const refs = args as Array<{ path: string }>;
      reg.getAlls.push({ paths: refs.map((r) => r.path), fieldMask: opcoes.fieldMask });
      return Promise.resolve(
        refs.map((r) => {
          const data = store.get(r.path) as Dados | undefined;
          const visivel =
            data === undefined || opcoes.fieldMask === undefined
              ? structuredClone(data)
              : Object.fromEntries(
                  opcoes.fieldMask.filter((k) => k in data).map((k) => [k, data[k]]),
                );
          return { ref: ref(r.path), exists: data !== undefined, data: () => visivel };
        }),
      );
    },
    batch: () => {
      const ops: Array<() => void> = [];
      return {
        set: (r: { path: string }, data: Dados) =>
          void ops.push(() => {
            reg.sets.push(r.path);
            store.set(r.path, structuredClone(data));
          }),
        delete: (r: { path: string }) =>
          void ops.push(() => {
            reg.deletes.push(r.path);
            store.delete(r.path);
          }),
        commit: () => {
          for (const op of ops) op();
          reg.commits += 1;
          reg.lotes.push(ops.length);
          return Promise.resolve([]);
        },
      };
    },
  };
  return { db: db as unknown as Firestore, store, reg };
}

interface Saida {
  ctx: MigrationContext;
  writer: BatchWriter;
  skips: Array<{ path: string; reason: string }>;
  changes: Array<{ path: string; from: unknown; to: unknown }>;
}

function contexto(
  db: Firestore,
  opcoes: { apply: boolean; reportOnly?: boolean; targets?: string[] },
): Saida {
  const skips: Saida['skips'] = [];
  const changes: Saida['changes'] = [];
  const sink = {
    change: (path: string, _field: string, from: unknown, to: unknown) =>
      void changes.push({ path, from, to }),
    skip: (path: string, _field: string, _value: unknown, reason: string) =>
      void skips.push({ path, reason }),
  } as unknown as ChangeSink;
  const writer = new BatchWriter(db, opcoes.apply);
  const args = {
    projectId: 'demo',
    apply: opcoes.apply,
    reportOnly: opcoes.reportOnly ?? false,
    targets: opcoes.targets ?? [],
  };
  return {
    ctx: { db, apply: opcoes.apply, reportOnly: args.reportOnly, sink, writer, args },
    writer,
    skips,
    changes,
  };
}

/** What `runMigration` does around the body: run, then flush the pending batch. */
async function rodar(s: Saida) {
  const resumo = await run(s.ctx);
  await s.writer.flush();
  return resumo;
}

const MS = Date.UTC(2023, 0, 2, 3, 4, 5, 6);
const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const ID_C = 'c'.repeat(64);
const ID_D = 'd'.repeat(64);
const ID_E = 'e'.repeat(64);

const PRECO_A = `produtos/P1/historicoDePrecos/${ID_A}`; // converts
const PRECO_B = `produtos/P1/historicoDePrecos/${ID_B}`; // sem-timestamp → kept
const PRECO_C = `produtos/P2/historicoDePrecos/${ID_C}`; // orphan (P2 does not exist)
const PRECO_D = `produtos/P3/historicoDePrecos/${ID_D}`; // converts
const CUSTO_E = `produtos/P1/historicoDeCusto/${ID_E}`; // converts

const alvo = (produto: string, colecao: 'historicoDePrecos' | 'historicoDeCusto', id: string) =>
  `produtos/${produto}/historicoDeModificacoes/${alvoIdDe(colecao, id)}`;

const preco = (over: Dados = {}): Dados => ({
  listaDePrecoHistoricoOuterRef: 'documents/listaDePrecos/L1',
  valorOriginal: 10,
  valorFinal: 11,
  timestamp: MS,
  ...over,
});

const mundo = (): Record<string, unknown> => ({
  'produtos/P1': { nome: 'um', ultimaModificacao: 1 },
  'produtos/P3': { nome: 'três', ultimaModificacao: 3 },
  [PRECO_A]: preco(),
  [PRECO_B]: preco({ timestamp: null }),
  [PRECO_C]: preco(),
  [PRECO_D]: preco({ valorOriginal: null }),
  [CUSTO_E]: { valor: 4.5, timestamp: MS },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('converter', () => {
  it('writes one entry per convertible row under a live produto — never under an orphan', async () => {
    const { db, store, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = contexto(db, { apply: true });
    const resumo = await rodar(s);

    expect(reg.sets.sort()).toEqual(
      [
        alvo('P1', 'historicoDePrecos', ID_A),
        alvo('P3', 'historicoDePrecos', ID_D),
        alvo('P1', 'historicoDeCusto', ID_E),
      ].sort(),
    );
    expect(store.get(alvo('P1', 'historicoDePrecos', ID_A))).toMatchObject({
      path: PRECO_A,
      subcolecao: 'historicoDePrecos',
      campos: ['precos'],
      changes: { precos: { old: { L1: { valor: 10 } }, new: { L1: { valor: 11 } } } },
      timestamp: MS * 1000,
    });
    expect(store.has('produtos/P2/historicoDeModificacoes/x')).toBe(false);
    expect([...store.keys()].some((k) => k.startsWith('produtos/P2/historicoDeModificacoes'))).toBe(
      false,
    );
    // The legacy rows are untouched by the converter.
    expect(store.get(PRECO_A)).toEqual(preco());
    expect(reg.deletes).toEqual([]);
    expect(s.skips).toEqual(
      expect.arrayContaining([
        { path: PRECO_B, reason: 'sem-timestamp' },
        { path: PRECO_C, reason: expect.stringContaining('produto ausente') },
      ]),
    );
    expect(resumo).toEqual({ docsScanned: 5, docsChanged: 3 });
  });

  it('reads each parent produto ONCE, masked, across both collections', async () => {
    const { db, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));

    const produtos = reg.getAlls.filter((g) => g.fieldMask !== undefined);
    expect(produtos).toEqual([
      { paths: ['produtos/P1', 'produtos/P2', 'produtos/P3'], fieldMask: [CAMPO_DE_EXISTENCIA] },
    ]);
    // Targets are read only for rows that convert under a live produto.
    const alvosLidos = reg.getAlls.filter((g) => g.fieldMask === undefined).flatMap((g) => g.paths);
    expect(alvosLidos.sort()).toEqual(
      [
        alvo('P1', 'historicoDePrecos', ID_A),
        alvo('P3', 'historicoDePrecos', ID_D),
        alvo('P1', 'historicoDeCusto', ID_E),
      ].sort(),
    );
  });

  it('is idempotent: a second run rewrites nothing', async () => {
    const { db, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));
    const setsAntes = reg.sets.length;

    const resumo = await rodar(contexto(db, { apply: true }));
    expect(reg.sets.length).toBe(setsAntes);
    expect(resumo.docsChanged).toBe(0);
  });

  it('dry-run: logs the same intent, writes nothing', async () => {
    const { db, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = contexto(db, { apply: false });
    await rodar(s);

    expect(reg.commits).toBe(0);
    expect(s.changes.map((c) => c.path).sort()).toEqual(
      [
        alvo('P1', 'historicoDePrecos', ID_A),
        alvo('P3', 'historicoDePrecos', ID_D),
        alvo('P1', 'historicoDeCusto', ID_E),
      ].sort(),
    );
  });
});

describe('purgar', () => {
  it('deletes only verified rows and orphans, in one atomic batch per page, logging each first', async () => {
    const { db, store, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));
    // A converted target that no longer matches its row must keep the row.
    const alvoD = alvo('P3', 'historicoDePrecos', ID_D);
    store.set(alvoD, { ...(store.get(alvoD) as Dados), timestamp: 1 });

    const s = contexto(db, { apply: true, targets: ['purgar'] });
    const resumo = await rodar(s);

    expect(reg.deletes.sort()).toEqual([PRECO_A, PRECO_C, CUSTO_E].sort());
    expect(store.has(PRECO_B)).toBe(true); // unconvertible: kept
    expect(store.has(PRECO_D)).toBe(true); // divergente: kept
    // One batch per collection page that had something to delete.
    expect(reg.lotes.slice(-2)).toEqual([2, 1]);
    // The JSONL carries each deleted row's full data — the delete's backup.
    expect(s.changes).toContainEqual({ path: PRECO_A, from: preco(), to: null });
    expect(s.skips).toContainEqual({
      path: PRECO_D,
      reason: expect.stringContaining('difere'),
    });
    expect(resumo.docsChanged).toBe(3);
    // The converted entries themselves are never touched by the purge.
    expect(store.has(alvo('P1', 'historicoDePrecos', ID_A))).toBe(true);
  });

  it('before any conversion, deletes nothing but orphans', async () => {
    const { db, store, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = contexto(db, { apply: true, targets: ['purgar'] });
    await rodar(s);

    expect(reg.deletes).toEqual([PRECO_C]);
    expect(store.has(PRECO_A)).toBe(true);
    expect(s.skips).toContainEqual({
      path: PRECO_A,
      reason: expect.stringContaining('rode o conversor'),
    });
  });

  it('dry-run: no batch is built, nothing is deleted', async () => {
    const { db, store, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));
    const commits = reg.commits;

    await rodar(contexto(db, { apply: false, targets: ['purgar'] }));
    expect(reg.commits).toBe(commits);
    expect(store.has(PRECO_A)).toBe(true);
  });

  it('a lista-fantasma row is never converted and the purge keeps it — unless it is an orphan', async () => {
    const FANTASMA = 'documents/listaDePrecos/documents/listaDePrecos/L1';
    const VIVO = `produtos/P1/historicoDePrecos/${ID_A}`;
    const SEM_PAI = `produtos/P2/historicoDePrecos/${ID_C}`;
    const { db, store, reg } = fakeDb({
      'produtos/P1': { nome: 'um', ultimaModificacao: 1 },
      [VIVO]: preco({ listaDePrecoHistoricoOuterRef: FANTASMA }),
      [SEM_PAI]: preco({ listaDePrecoHistoricoOuterRef: FANTASMA }),
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const conv = contexto(db, { apply: true });
    await rodar(conv);
    expect(reg.sets).toEqual([]);
    expect(conv.skips).toContainEqual({ path: VIVO, reason: 'lista-fantasma' });

    const purga = contexto(db, { apply: true, targets: ['purgar'] });
    await rodar(purga);
    expect(reg.deletes).toEqual([SEM_PAI]);
    expect(store.get(VIVO)).toEqual(preco({ listaDePrecoHistoricoOuterRef: FANTASMA }));
    expect(purga.skips).toContainEqual({ path: VIVO, reason: 'lista-fantasma' });
  });

  it('a second purge finds nothing left to delete', async () => {
    const { db, reg } = fakeDb(mundo());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));
    await rodar(contexto(db, { apply: true, targets: ['purgar'] }));
    const deletes = reg.deletes.length;

    const resumo = await rodar(contexto(db, { apply: true, targets: ['purgar'] }));
    expect(reg.deletes.length).toBe(deletes);
    // Only the unconvertible PRECO_B is left; every converted row and the orphan are gone.
    expect(resumo).toEqual({ docsScanned: 1, docsChanged: 0 });
  });
});

describe('report-only and arguments', () => {
  it('--report-only tallies verdicts, motivos and depth, and logs or writes nothing', async () => {
    const { db, reg } = fakeDb(mundo());
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const s = contexto(db, { apply: false, reportOnly: true });
    await rodar(s);

    const texto = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(texto).toContain('historicoDePrecos (converter) — 4 linha(s) em 3 produto(s)');
    expect(texto).toMatch(/convertido\s+2\b/);
    expect(texto).toMatch(/orfao\s+1\b/);
    expect(texto).toMatch(/pulado\s+1\b/);
    expect(texto).toMatch(/1\s+sem-timestamp/);
    expect(texto).toContain('historicoDeCusto (converter) — 1 linha(s) em 1 produto(s)');
    expect(reg.commits).toBe(0);
    expect(s.changes).toEqual([]);
    expect(s.skips).toEqual([]);
  });

  it('counts the produtos whose history is deeper than the button shows', async () => {
    const linhas: Record<string, unknown> = { 'produtos/P1': { ultimaModificacao: 1 } };
    for (let i = 0; i < 101; i += 1) {
      linhas[`produtos/P1/historicoDePrecos/r${String(i).padStart(3, '0')}`] = preco();
    }
    const { db } = fakeDb(linhas);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: false, reportOnly: true }));

    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'máx. 101 por produto; 1 produto(s) com mais de 100',
    );
  });

  it('refuses an unknown --target, or both modes at once', async () => {
    const { db } = fakeDb(mundo());
    await expect(
      run(contexto(db, { apply: false, targets: ['purge'] }).ctx),
    ).rejects.toBeInstanceOf(MigrationArgError);
    await expect(
      run(contexto(db, { apply: false, targets: ['converter', 'purgar'] }).ctx),
    ).rejects.toBeInstanceOf(MigrationArgError);
  });
});

describe('pages', () => {
  it('a produto whose rows straddle a page boundary is read once; every row converts once', async () => {
    const linhas: Record<string, unknown> = { 'produtos/P1': { ultimaModificacao: 1 } };
    for (let i = 0; i < PAGE_SIZE + 7; i += 1) {
      linhas[`produtos/P1/historicoDePrecos/r${String(i).padStart(4, '0')}`] = preco();
    }
    const { db, reg } = fakeDb(linhas);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(db, { apply: true }));

    expect(reg.getAlls.filter((g) => g.fieldMask !== undefined)).toHaveLength(1);
    expect(new Set(reg.sets).size).toBe(PAGE_SIZE + 7);
    expect(reg.sets).toHaveLength(PAGE_SIZE + 7);
  });
});
