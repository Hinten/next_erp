import { firebaseDownloadUrl } from '@delfrance/schemas';
import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { type BucketDeArquivos, runArquivoUrlBucket, separarBucket } from './migrate';
import { PLAN_FIELDS } from './transform';

/**
 * The bucket listing + mints + guarded writes, driven against a fake Firestore
 * and a fake bucket. `transform.test.ts` covers the decisions; this covers what
 * the pure module cannot see: the walk's projection, that a page's mints land
 * BEFORE its `url` writes, one mint per object, every write carrying its own
 * snapshot's `lastUpdateTime`, and an `out/` log that claims only what landed
 * and never holds a token.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

/** Fixture names only — never the real legacy or production buckets. */
const LEGADO = 'legado-teste.appspot.com';
const ALVO = 'destino-teste.firebasestorage.app';
const TOKEN = 'tok-existente';

const legado = (nome: string) =>
  `https://firebasestorage.googleapis.com/v0/b/${LEGADO}/o/${encodeURIComponent(nome)}?alt=media`;
const semTok = (url: string) => url.replace(/([?&]token=)[^&]*/, '$1<token>');

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
  updateError?: unknown;
}

interface FakeObjeto {
  name: string;
  tokens: string[];
  metageneration?: string;
}

const updateTimeOf = (id: string) => ({ seconds: 1, nanoseconds: id.length, id });

function fakeDb(corpus: FakeDoc[], eventos: string[]) {
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const colecoes: string[] = [];
  const updates: Array<{ path: string; data: unknown; precondition: unknown }> = [];
  const sorted = [...corpus].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const snapshotOf = (d: FakeDoc, fields: readonly string[] | null) => {
    const path = `arquivos/${d.id}`;
    const projected: Record<string, unknown> = {};
    if (fields === null) Object.assign(projected, d.data);
    else for (const f of fields) if (f in d.data) projected[f] = d.data[f];
    return {
      id: d.id,
      updateTime: updateTimeOf(d.id),
      data: () => projected,
      ref: {
        path,
        update: async (data: unknown, precondition: unknown) => {
          eventos.push(`update ${path}`);
          updates.push({ path, data, precondition });
          if (d.updateError !== undefined) throw d.updateError;
        },
      },
    };
  };

  interface State {
    fields: readonly string[] | null;
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    select: (...f: string[]) => {
      selects.push(f);
      return query({ ...st, fields: f });
    },
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { id: string }) => query({ ...st, after: snap.id }),
    get: async () => {
      const docs = sorted
        .filter((d) => st.after === null || d.id > st.after)
        .slice(0, st.limit)
        .map((d) => snapshotOf(d, st.fields));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db = {
    collection: (name: string) => {
      colecoes.push(name);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
  };
  return { db: db as never, selects, orderBys, colecoes, updates };
}

function fakeBucket(
  objetos: FakeObjeto[],
  eventos: string[],
  opts: { existe?: boolean; porPagina?: number; erroMint?: Record<string, unknown> } = {},
) {
  const mints: Array<{ name: string; token: string; metageneration: string }> = [];
  const listagens: Array<string | null> = [];
  const porPagina = opts.porPagina ?? 1000;
  const bucket: BucketDeArquivos = {
    name: ALVO,
    exists: async () => opts.existe ?? true,
    listarPagina: async (pageToken) => {
      listagens.push(pageToken);
      const inicio = pageToken === null ? 0 : Number(pageToken);
      const fatia = objetos.slice(inicio, inicio + porPagina);
      const fim = inicio + fatia.length;
      return {
        objetos: fatia.map((o) => ({
          name: o.name,
          tokens: o.tokens,
          metageneration: o.metageneration ?? '1',
        })),
        proximo: fim < objetos.length ? String(fim) : null,
      };
    },
    gravarToken: async (name, token, metageneration) => {
      eventos.push(`mint ${name}`);
      mints.push({ name, token, metageneration });
      const erro = opts.erroMint?.[name];
      if (erro !== undefined) throw erro;
    },
  };
  return { bucket, mints, listagens };
}

function ctxFor(db: never, apply: boolean) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const sink = new ChangeSink(stream as never);
  const writer = new BatchWriter(db, apply);
  const ctx: MigrationContext = { db, apply, reportOnly: false, sink, writer, args: {} as never };
  return { ctx, lines, writer };
}

/** Deterministic "random" tokens, in call order. */
function tokens() {
  let n = 0;
  return () => {
    n += 1;
    return `novo-${n}`;
  };
}

const code = (n: number) => Object.assign(new Error(`code ${n}`), { code: n });

describe('arquivo-url-bucket run()', () => {
  it('walks arquivos PROJECTED to exactly PLAN_FIELDS, ordered by document id', async () => {
    const eventos: string[] = [];
    const f = fakeDb([{ id: 'a', data: { url: null } }], eventos);
    const b = fakeBucket([], eventos);
    await runArquivoUrlBucket(b.bucket, tokens())(ctxFor(f.db, false).ctx);

    expect(f.colecoes).toEqual(['arquivos']);
    expect(f.selects).toEqual([[...PLAN_FIELDS]]);
    expect(f.selects[0]).toEqual(['url']);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('refuses a bucket that does not exist, before reading or writing anything', async () => {
    const eventos: string[] = [];
    const f = fakeDb([{ id: 'a', data: { url: legado('media/x') } }], eventos);
    const b = fakeBucket([{ name: 'media/x', tokens: [TOKEN] }], eventos, { existe: false });

    await expect(
      runArquivoUrlBucket(b.bucket, tokens())(ctxFor(f.db, true).ctx),
    ).rejects.toBeInstanceOf(MigrationArgError);
    expect(b.listagens).toEqual([]);
    expect(f.colecoes).toEqual([]);
    expect(eventos).toEqual([]);
  });

  it('apply: a tokened object → url rewritten with ITS OWN lastUpdateTime, no mint, token-free log', async () => {
    const eventos: string[] = [];
    const f = fakeDb([{ id: 'a', data: { url: legado('media/produtos/a') } }], eventos);
    const b = fakeBucket([{ name: 'media/produtos/a', tokens: [TOKEN] }], eventos);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 1,
      docsChanged: 1,
    });
    const alvo = firebaseDownloadUrl(ALVO, 'media/produtos/a', TOKEN);
    expect(f.updates).toEqual([
      {
        path: 'arquivos/a',
        data: { url: alvo },
        precondition: { lastUpdateTime: updateTimeOf('a') },
      },
    ]);
    expect(b.mints).toEqual([]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'arquivos/a',
        field: 'url',
        from: legado('media/produtos/a'),
        to: semTok(alvo),
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
    expect(writer.committed).toBe(1);
  });

  it('apply: a token-less object is minted ONCE, before every url naming it, and both share the token', async () => {
    const eventos: string[] = [];
    const nome = 'media/resize200px/r.jpg';
    const f = fakeDb(
      [
        { id: 'a', data: { url: legado(nome) } },
        { id: 'b', data: { url: legado(nome) } },
      ],
      eventos,
    );
    const b = fakeBucket([{ name: nome, tokens: [], metageneration: '7' }], eventos);
    const { ctx, lines } = ctxFor(f.db, true);

    await runArquivoUrlBucket(b.bucket, tokens())(ctx);

    expect(b.mints).toEqual([{ name: nome, token: 'novo-1', metageneration: '7' }]);
    expect(eventos).toEqual([`mint ${nome}`, 'update arquivos/a', 'update arquivos/b']);
    const alvo = firebaseDownloadUrl(ALVO, nome, 'novo-1');
    expect(f.updates.map((u) => u.data)).toEqual([{ url: alvo }, { url: alvo }]);
    expect(lines[0]).toEqual({
      kind: 'change',
      path: `gs://${ALVO}/${nome}`,
      field: 'metadata.firebaseStorageDownloadTokens',
      from: null,
      to: '<token>',
    });
    expect(JSON.stringify(lines)).not.toContain('novo-1');
  });

  it('a mint that loses ifMetagenerationMatch (412) writes NO url for that object; others proceed', async () => {
    const eventos: string[] = [];
    const f = fakeDb(
      [
        { id: 'a', data: { url: legado('media/perdido') } },
        { id: 'b', data: { url: legado('media/ok') } },
      ],
      eventos,
    );
    const b = fakeBucket(
      [
        { name: 'media/perdido', tokens: [] },
        { name: 'media/ok', tokens: [TOKEN] },
      ],
      eventos,
      { erroMint: { 'media/perdido': code(412) } },
    );
    const { ctx, lines } = ctxFor(f.db, true);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 2,
      docsChanged: 1,
    });
    expect(f.updates.map((u) => u.path)).toEqual(['arquivos/b']);
    expect(lines.filter((l) => l.kind === 'skip').map((l) => [l.path, l.reason])).toEqual([
      [`gs://${ALVO}/media/perdido`, 'mint-lost'],
      ['arquivos/a', 'mint-lost'],
    ]);
  });

  it('any other mint fault REJECTS the run before that page writes a single url', async () => {
    const eventos: string[] = [];
    const fault = code(503);
    const f = fakeDb(
      [
        { id: 'a', data: { url: legado('media/falha') } },
        { id: 'b', data: { url: legado('media/ok') } },
      ],
      eventos,
    );
    const b = fakeBucket(
      [
        { name: 'media/falha', tokens: [] },
        { name: 'media/ok', tokens: [TOKEN] },
      ],
      eventos,
      { erroMint: { 'media/falha': fault } },
    );

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctxFor(f.db, true).ctx)).rejects.toBe(
      fault,
    );
    expect(f.updates).toEqual([]);
  });

  it('a string code "412" is NOT a lost precondition — it rejects the run', async () => {
    const eventos: string[] = [];
    const fault = Object.assign(new Error('odd'), { code: '412' });
    const f = fakeDb([{ id: 'a', data: { url: legado('media/x') } }], eventos);
    const b = fakeBucket([{ name: 'media/x', tokens: [] }], eventos, {
      erroMint: { 'media/x': fault },
    });
    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctxFor(f.db, true).ctx)).rejects.toBe(
      fault,
    );
  });

  it('logs sem-url / nao-storage / objeto-ausente, counts ja-migrado without logging it', async () => {
    const eventos: string[] = [];
    const migrado = firebaseDownloadUrl(ALVO, 'media/feito', TOKEN);
    const f = fakeDb(
      [
        { id: 'a', data: { url: null } },
        { id: 'b', data: { url: 'https://http2.mlstatic.com/foto.jpg' } },
        { id: 'c', data: { url: legado('media/sumiu') } },
        { id: 'd', data: { url: migrado } },
      ],
      eventos,
    );
    const b = fakeBucket([{ name: 'media/feito', tokens: [TOKEN] }], eventos);
    const { ctx, lines } = ctxFor(f.db, true);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 4,
      docsChanged: 0,
    });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([
      { kind: 'skip', path: 'arquivos/a', field: 'url', value: null, reason: 'sem-url' },
      {
        kind: 'skip',
        path: 'arquivos/b',
        field: 'url',
        value: 'https://http2.mlstatic.com/foto.jpg',
        reason: 'nao-storage',
      },
      {
        kind: 'skip',
        path: 'arquivos/c',
        field: 'url',
        value: legado('media/sumiu'),
        reason: 'objeto-ausente',
      },
    ]);
  });

  it('a lost url precondition (9) and a deleted arquivo (5) are logged SKIPS, and the pass goes on', async () => {
    const eventos: string[] = [];
    const f = fakeDb(
      [
        { id: 'a', data: { url: legado('media/x') }, updateError: code(9) },
        { id: 'b', data: { url: legado('media/x') }, updateError: code(5) },
        { id: 'c', data: { url: legado('media/x') } },
      ],
      eventos,
    );
    const b = fakeBucket([{ name: 'media/x', tokens: [TOKEN] }], eventos);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 3,
      docsChanged: 1,
    });
    expect(lines.map((l) => [l.path, l.kind, l.reason])).toEqual([
      ['arquivos/a', 'skip', 'changed-since-read'],
      ['arquivos/b', 'skip', 'deleted'],
      ['arquivos/c', 'change', undefined],
    ]);
    expect(writer.committed).toBe(1);
  });

  it('dry-run: no mint and no write, the plan is logged, and a shared object counts ONE mint', async () => {
    const eventos: string[] = [];
    const f = fakeDb(
      [
        { id: 'a', data: { url: legado('media/r') } },
        { id: 'b', data: { url: legado('media/r') } },
      ],
      eventos,
    );
    const b = fakeBucket([{ name: 'media/r', tokens: [] }], eventos);
    const { ctx, lines, writer } = ctxFor(f.db, false);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 2,
      docsChanged: 2,
    });
    expect(eventos).toEqual([]);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([
      ['change', `gs://${ALVO}/media/r`],
      ['change', 'arquivos/a'],
      ['change', 'arquivos/b'],
    ]);
    expect(writer.committed).toBe(0);
  });

  it('pages past 300 arquivos AND past one bucket listing page', async () => {
    const eventos: string[] = [];
    const corpus = Array.from({ length: 301 }, (_, i) => ({
      id: `d${String(i).padStart(4, '0')}`,
      data: { url: legado(`media/o${i}`) } as Record<string, unknown>,
    }));
    const objetos = Array.from({ length: 301 }, (_, i) => ({
      name: `media/o${i}`,
      tokens: [TOKEN],
    }));
    const f = fakeDb(corpus, eventos);
    const b = fakeBucket(objetos, eventos, { porPagina: 100 });
    const { ctx, writer } = ctxFor(f.db, true);

    await expect(runArquivoUrlBucket(b.bucket, tokens())(ctx)).resolves.toEqual({
      docsScanned: 301,
      docsChanged: 301,
    });
    expect(b.listagens).toEqual([null, '100', '200', '300']);
    expect(writer.committed).toBe(301);
  });
});

describe('separarBucket', () => {
  it('takes --bucket <name> and --bucket=<name>, passing every other flag through', () => {
    expect(
      separarBucket(['--project', 'p', '--bucket', 'b.firebasestorage.app', '--apply']),
    ).toEqual({ bucketName: 'b.firebasestorage.app', resto: ['--project', 'p', '--apply'] });
    expect(separarBucket(['--bucket=b2', '--project=p'])).toEqual({
      bucketName: 'b2',
      resto: ['--project=p'],
    });
  });

  it('refuses a missing --bucket, and one swallowing the next flag', () => {
    expect(() => separarBucket(['--project', 'p'])).toThrow(MigrationArgError);
    expect(() => separarBucket(['--bucket', '--apply', '--project', 'p'])).toThrow(
      MigrationArgError,
    );
    expect(() => separarBucket(['--bucket='])).toThrow(MigrationArgError);
  });
});
