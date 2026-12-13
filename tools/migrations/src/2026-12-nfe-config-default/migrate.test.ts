import { DEFAULT_NFE_CONFIG_DOC_ID } from '@delfrance/integrations-nfe';
import { nfeConfigSchema } from '@delfrance/schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { migrar } from './migrate';
import { DOC_ID, JANELA_ABAIXO, LIMITE_NOTAS } from './transform';

/**
 * The reads and the one kind of write, driven against a fake Firestore.
 * `transform.test.ts` covers the decisions; this covers what it cannot see: that
 * a dry run writes nothing, that the write is a `create()` (never a `set`, which
 * would overwrite a counter already in use), and that the cross-check runs
 * BEFORE the write and can stop it. Every value is invented.
 */

type Dados = Record<string, unknown>;
interface Corpus {
  /** filialId → the LEGACY auto-id docs, under `filiais/{id}/nfe`. */
  nfe: Record<string, Record<string, Dados>>;
  /** filialId → docs under `filiais/{id}/nfeconfig`, where `default` lives. */
  nfeconfig?: Record<string, Record<string, Dados>>;
  notas?: Array<{ filialId: string; numeracao: number; serie: number }>;
  createError?: unknown;
  /** Thrown by a batch that deletes, as a changed legacy document would. */
  deleteError?: unknown;
}

const LEGADO = { serie: 7, numeracao_atual: 4321, idLote: 88, ambiente: '1' };

function fakeDb(corpus: Corpus) {
  const creates: Array<{ path: string; data: Dados }> = [];
  const deletes: Array<{ path: string; precondicao: unknown }> = [];
  const commits: Array<string[]> = [];
  const consultas: Array<{
    filialId: unknown;
    acimaDe: unknown;
    limite: number;
    campos: string[];
  }> = [];
  const snapshot = (id: string, data: Dados, path = id) => ({
    id,
    ref: { path },
    updateTime: `lido:${path}`,
    data: () => data,
    get: (c: string) => data[c],
  });

  const db = {
    collection: (path: string) => {
      if (path === 'filiais') {
        const ids = new Set([...Object.keys(corpus.nfe), ...Object.keys(corpus.nfeconfig ?? {})]);
        const docs = [...ids].map((id) =>
          snapshot(id, { razaoSocial: `Empresa ${id}`, cnpj: '00000000000000' }),
        );
        return { select: () => ({ get: async () => ({ docs }) }) };
      }
      const m = /^filiais\/([^/]+)\/(nfe|nfeconfig)$/.exec(path);
      if (m === null) throw new Error(`unexpected collection ${path}`);
      const [, filialId, colecao] = m as unknown as [string, string, 'nfe' | 'nfeconfig'];
      return {
        get: async () => ({
          docs: Object.entries(corpus[colecao]?.[filialId] ?? {}).map(([id, d]) =>
            snapshot(id, d, `${path}/${id}`),
          ),
        }),
      };
    },
    collectionGroup: (name: string) => {
      expect(name).toBe('nfev4');
      const filtros: Record<string, unknown> = {};
      let campos: string[] = [];
      let limite = Infinity;
      const q = {
        where: (campo: string, op: string, valor: unknown) => {
          filtros[`${campo} ${op}`] = valor;
          return q;
        },
        orderBy: (campo: string, dir: string) => {
          expect([campo, dir]).toEqual(['numeracao', 'asc']);
          return q;
        },
        select: (...c: string[]) => {
          campos = c;
          return q;
        },
        limit: (n: number) => {
          limite = n;
          return q;
        },
        get: async () => {
          const filialId = filtros['filialId =='];
          const acimaDe = filtros['numeracao >'] as number;
          consultas.push({ filialId, acimaDe, limite, campos });
          const docs = (corpus.notas ?? [])
            .filter((n) => n.filialId === filialId && n.numeracao > acimaDe)
            .sort((a, b) => a.numeracao - b.numeracao)
            .slice(0, limite)
            .map((n) => snapshot('nota', { ...n }));
          return { docs };
        },
      };
      return q;
    },
    doc: (path: string) => ({ path }),
    // Atomic like Firestore's: a failure applies NONE of the batch's operations.
    batch: () => {
      const ops: Array<
        | { op: 'create'; path: string; data: Dados }
        | { op: 'delete'; path: string; precondicao: unknown }
      > = [];
      const lote = {
        create: (ref: { path: string }, data: Dados) => {
          ops.push({ op: 'create', path: ref.path, data });
          return lote;
        },
        delete: (ref: { path: string }, precondicao: unknown) => {
          ops.push({ op: 'delete', path: ref.path, precondicao });
          return lote;
        },
        commit: async () => {
          if (ops.some((o) => o.op === 'create') && corpus.createError !== undefined) {
            throw corpus.createError;
          }
          if (ops.some((o) => o.op === 'delete') && corpus.deleteError !== undefined) {
            throw corpus.deleteError;
          }
          commits.push(ops.map((o) => `${o.op} ${o.path}`));
          for (const o of ops) {
            const [, filialId, colecao, id] = o.path.split('/') as [string, string, string, string];
            if (o.op === 'create') {
              expect(colecao).toBe('nfeconfig');
              creates.push({ path: o.path, data: o.data });
              corpus.nfeconfig ??= {};
              (corpus.nfeconfig[filialId] ??= {})[id] = o.data;
            } else {
              deletes.push({ path: o.path, precondicao: o.precondicao });
              delete corpus[colecao as 'nfe' | 'nfeconfig']![filialId]![id];
            }
          }
        },
      };
      return lote;
    },
  };
  return { db: db as never, creates, deletes, commits, consultas };
}

function ctxFor(db: never, apply: boolean) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const code = (n: number) => Object.assign(new Error(`grpc ${n}`), { code: n });

describe('nfe-config-default migration', () => {
  const impresso: string[] = [];
  beforeEach(() => {
    impresso.length = 0;
    vi.spyOn(console, 'log').mockImplementation((m: string) => void impresso.push(m));
  });
  afterEach(() => vi.restoreAllMocks());

  const umaNota = [{ filialId: 'f1', numeracao: 4321, serie: 7 }];

  it('writes the doc id the NF-e services read', () => {
    expect(DOC_ID).toBe(DEFAULT_NFE_CONFIG_DOC_ID);
  });

  it('dry-run: reports the copy and writes NOTHING', async () => {
    const f = fakeDb({ nfe: { f1: { auto1: LEGADO } }, notas: umaNota });
    const { ctx, lines } = ctxFor(f.db, false);
    const r = await migrar(ctx);

    expect(f.creates).toEqual([]);
    expect(f.deletes).toEqual([]);
    expect(f.commits).toEqual([]);
    expect(r.docsChanged).toBe(1);
    expect(lines.map((l) => [l.kind, l.path, l.field, l.from, l.to])).toEqual([
      ...Object.entries(LEGADO).map(([campo, valor]) => [
        'change',
        'filiais/f1/nfeconfig/default',
        campo,
        null,
        valor,
      ]),
      // The deleted document, whole: the log is the record of what it held.
      ['change', 'filiais/f1/nfe/auto1', '(document)', LEGADO, null],
    ]);
    const texto = impresso.join('\n');
    expect(texto).toContain('serie=7 numeracao_atual=4321');
    expect(texto).toContain('next invoice: série 7, number 4322');
    expect(texto).toContain('TO DELETE filiais/f1/nfe/auto1 (the legacy copy)');
  });

  it('apply: creates `default` and deletes the legacy doc in ONE batch, preconditioned on the read', async () => {
    const corpus: Corpus = {
      nfe: { f1: { auto1: { ...LEGADO, docId: 'auto1' } } },
      notas: umaNota,
    };
    const f = fakeDb(corpus);
    const { ctx } = ctxFor(f.db, true);
    await migrar(ctx);

    expect(f.creates).toEqual([{ path: 'filiais/f1/nfeconfig/default', data: LEGADO }]);
    expect(f.commits).toEqual([
      ['create filiais/f1/nfeconfig/default', 'delete filiais/f1/nfe/auto1'],
    ]);
    expect(f.deletes).toEqual([
      {
        path: 'filiais/f1/nfe/auto1',
        precondicao: { lastUpdateTime: 'lido:filiais/f1/nfe/auto1' },
      },
    ]);
    expect(corpus.nfe.f1).toEqual({});
    expect(Object.keys(corpus.nfeconfig!.f1!)).toEqual(['default']);
    expect(nfeConfigSchema.parse(f.creates[0]!.data)).toMatchObject(LEGADO);
    expect(ctx.writer.committed).toBe(1);
  });

  it('reads the legacy counter from `filiais/{id}/nfe`, where the Flutter app stored it', async () => {
    // The Dart accessor is named `nfeconfig`, but its collection is `nfe`. Reading
    // only `nfeconfig` reported every real filial `sem-config` (2026-12-13).
    const f = fakeDb({ nfe: { f1: { auto1: LEGADO } }, notas: umaNota });
    const { ctx, lines } = ctxFor(f.db, true);
    await migrar(ctx);

    expect(f.creates).toEqual([{ path: 'filiais/f1/nfeconfig/default', data: LEGADO }]);
    expect(lines.filter((l) => l.kind === 'skip')).toEqual([]);
    expect(impresso.join('\n')).toContain('stored    nfe/auto1: serie=7 numeracao_atual=4321');
  });

  it('a `default` already in `nfeconfig` is compared, never overwritten', async () => {
    const f = fakeDb({
      nfe: { f1: { auto1: LEGADO } },
      nfeconfig: { f1: { default: { ...LEGADO, numeracao_atual: 4400 } } },
    });
    const { ctx, lines } = ctxFor(f.db, true);
    const r = await migrar(ctx);

    expect(f.creates).toEqual([]);
    expect(r.docsChanged).toBe(0);
    expect(lines.map((l) => [l.kind, l.reason])).toEqual([['skip', 'diverge-do-legado']]);
  });

  it('a second pass after the apply plans zero changes', async () => {
    const corpus: Corpus = { nfe: { f1: { auto1: LEGADO } }, notas: umaNota };
    const f = fakeDb(corpus);
    await migrar(ctxFor(f.db, true).ctx);
    const segunda = ctxFor(f.db, true);
    const r = await migrar(segunda.ctx);

    expect(r.docsChanged).toBe(0);
    expect(f.creates).toHaveLength(1);
    expect(segunda.lines.map((l) => [l.kind, l.reason])).toEqual([['skip', 'migrado']]);
    expect(impresso.join('\n')).not.toContain('for a person to look at');
  });

  it('an invoice above the counter stops THAT filial and no other', async () => {
    const f = fakeDb({
      nfe: { f1: { auto1: LEGADO }, f2: { auto2: { ...LEGADO, numeracao_atual: 10 } } },
      notas: [...umaNota, { filialId: 'f2', numeracao: 11, serie: 7 }],
    });
    const { ctx, lines } = ctxFor(f.db, true);
    const r = await migrar(ctx);

    expect(r.docsChanged).toBe(1);
    expect(f.creates.map((c) => c.path)).toEqual(['filiais/f1/nfeconfig/default']);
    expect(lines.filter((l) => l.kind === 'skip')).toMatchObject([
      { path: 'filiais/f2/nfeconfig/default', reason: 'contador-atrasado' },
    ]);
    expect(impresso.join('\n')).toContain('COUNTER BEHIND: invoice 11');
  });

  it('copies when the invoices cannot confirm, and says NOT VERIFIED for a person', async () => {
    const f = fakeDb({ nfe: { f1: { auto1: LEGADO } } });
    await migrar(ctxFor(f.db, true).ctx);

    expect(f.creates).toHaveLength(1);
    const texto = impresso.join('\n');
    expect(texto).toContain('NOT VERIFIED');
    expect(texto).toMatch(/for a person to look at:\n\s+f1 \(copiar, nao-verificado\)/);
  });

  it('bounds the cross-check: one filial, just below the counter, limited, projected', async () => {
    const f = fakeDb({ nfe: { f1: { auto1: LEGADO } }, notas: umaNota });
    await migrar(ctxFor(f.db, false).ctx);
    expect(f.consultas).toEqual([
      {
        filialId: 'f1',
        acimaDe: 4321 - JANELA_ABAIXO,
        limite: LIMITE_NOTAS,
        campos: ['numeracao', 'serie'],
      },
    ]);
  });

  it('touches nothing for a filial that needs a person, and lists it', async () => {
    const f = fakeDb({
      nfe: {
        dois: { a: LEGADO, b: LEGADO },
        homo: { a: { ...LEGADO, ambiente: '2' } },
        vazia: {},
        quebrada: { a: { serie: 7 } },
      },
    });
    const { ctx, lines } = ctxFor(f.db, true);
    const r = await migrar(ctx);

    expect(f.creates).toEqual([]);
    expect(r.docsChanged).toBe(0);
    expect(lines.map((l) => l.reason)).toEqual([
      'varios-legados',
      'ambiente-nao-producao',
      'sem-config',
      'legado-invalido',
    ]);
    for (const id of ['dois', 'homo', 'vazia', 'quebrada']) {
      expect(impresso.join('\n')).toMatch(new RegExp(`^\\s+${id} \\(`, 'm'));
    }
  });

  it('a `default` created in between wins, and the legacy doc is NOT deleted', async () => {
    const corpus: Corpus = { nfe: { f1: { auto1: LEGADO } }, notas: umaNota, createError: code(6) };
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, true);
    const r = await migrar(ctx);
    expect(r.docsChanged).toBe(0);
    expect(ctx.writer.committed).toBe(0);
    expect(Object.keys(corpus.nfe.f1!)).toEqual(['auto1']);
    expect(lines.map((l) => [l.kind, l.reason])).toEqual([['skip', 'criado-por-outro']]);
  });

  it('a legacy doc changed or gone since the read stops THAT filial, writing nothing', async () => {
    for (const erro of [code(9), code(5)]) {
      const corpus: Corpus = { nfe: { f1: { auto1: LEGADO } }, notas: umaNota, deleteError: erro };
      const f = fakeDb(corpus);
      const { ctx, lines } = ctxFor(f.db, true);
      const r = await migrar(ctx);
      expect(r.docsChanged).toBe(0);
      expect(f.creates).toEqual([]);
      expect(Object.keys(corpus.nfe.f1!)).toEqual(['auto1']);
      expect(lines.map((l) => [l.kind, l.reason])).toEqual([['skip', 'legado-alterado']]);
      expect(impresso.join('\n')).toMatch(/for a person to look at:\n\s+f1 \(legado-alterado\)/);
      impresso.length = 0;
    }
  });

  it('a `default` already equal to the legacy doc: deletes only the legacy copy', async () => {
    const corpus: Corpus = {
      nfe: { f1: { auto1: LEGADO } },
      nfeconfig: { f1: { default: LEGADO } },
      notas: umaNota,
    };
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, true);
    const r = await migrar(ctx);
    expect(r.docsChanged).toBe(1);
    expect(f.commits).toEqual([['delete filiais/f1/nfe/auto1']]);
    expect(corpus.nfeconfig!.f1!.default).toBe(LEGADO);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([['change', 'filiais/f1/nfe/auto1']]);
  });

  it('any other fault aborts the run instead of becoming a verdict', async () => {
    const f = fakeDb({ nfe: { f1: { auto1: LEGADO } }, notas: umaNota, createError: code(14) });
    await expect(migrar(ctxFor(f.db, true).ctx)).rejects.toThrow('grpc 14');
  });
});
