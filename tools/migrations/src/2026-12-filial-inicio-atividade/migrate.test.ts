import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { criarMigracao, parseArgsDaMigracao } from './migrate';
import { CAMPOS_LIDOS, lerMapa } from './transform';

/**
 * The read + guarded writes, driven against a fake Firestore.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module
 * cannot see: that the read is PROJECTED to the plan's fields, that a dry-run
 * writes nothing, that every write carries its own snapshot's `updateTime`
 * (rule 7 tier 1), and that the `out/` log holds a `change` only for a write
 * that landed.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
  /** Thrown by this doc's `update`, to fake a lost race / delete / fault. */
  updateError?: unknown;
}

interface UpdateCall {
  path: string;
  data: unknown;
  precondition: unknown;
}

/** A distinct `updateTime` per doc, so a crossed-wire precondition is visible. */
const updateTimeOf = (id: string) => ({ seconds: 1, nanoseconds: id.length, id });

function fakeDb(corpus: FakeDoc[]) {
  const selects: string[][] = [];
  const updates: UpdateCall[] = [];

  const snapshotOf = (d: FakeDoc, fields: readonly string[]) => {
    const path = `filiais/${d.id}`;
    const projected: Record<string, unknown> = {};
    for (const f of fields) if (f in d.data) projected[f] = d.data[f];
    return {
      id: d.id,
      updateTime: updateTimeOf(d.id),
      data: () => projected,
      ref: {
        path,
        update: async (data: unknown, precondition: unknown) => {
          updates.push({ path, data, precondition });
          if (d.updateError !== undefined) throw d.updateError;
        },
      },
    };
  };

  const db = {
    collection: (name: string) => {
      if (name !== 'filiais') throw new Error(`unexpected collection ${name}`);
      return {
        select: (...fields: string[]) => {
          selects.push(fields);
          return { get: async () => ({ docs: corpus.map((d) => snapshotOf(d, fields)) }) };
        },
      };
    },
  };
  return { db: db as never, selects, updates };
}

function ctxFor(db: never, opcoes: { apply: boolean; reportOnly?: boolean }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: opcoes.apply,
    reportOnly: opcoes.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, opcoes.apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const code = (n: number) => Object.assign(new Error(`grpc ${n}`), { code: n });

const MAPA = lerMapa(
  [
    { raiz: '12345678', inicioAtividade: '2015-03-10', fonte: 'cartão CNPJ da matriz' },
    { raiz: '55555555', inicioAtividade: '2020-01-01', fonte: 'typo' },
  ],
  '2027-01-15',
);

const CORPUS: FakeDoc[] = [
  { id: 'matriz', data: { cnpj: '12345678000199', razaoSocial: 'M', extra: 'x' } },
  { id: 'filial2', data: { cnpj: '12345678000270', inicioAtividade: '2015-03-10' } },
  { id: 'filial3', data: { cnpj: '12345678000350', inicioAtividade: '2016-01-01' } },
  { id: 'outra', data: { cnpj: '99999999000191' } },
  { id: 'semcnpj', data: { cnpj: '' } },
];

describe('filial-inicio-atividade migration', () => {
  it('reads filiais PROJECTED to exactly CAMPOS_LIDOS', async () => {
    const f = fakeDb(CORPUS);
    await criarMigracao({ mapa: MAPA })(ctxFor(f.db, { apply: false }).ctx);
    expect(f.selects).toEqual([[...CAMPOS_LIDOS]]);
  });

  it('dry-run: logs the one write it would make and writes NOTHING', async () => {
    const f = fakeDb(CORPUS);
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    const r = await criarMigracao({ mapa: MAPA })(ctx);

    expect(f.updates).toEqual([]);
    expect(r).toEqual({ docsScanned: 5, docsChanged: 1 });
    expect(lines.filter((l) => l.kind === 'change')).toEqual([
      {
        kind: 'change',
        path: 'filiais/matriz',
        field: 'inicioAtividade',
        from: null,
        to: '2015-03-10',
      },
    ]);
  });

  it('apply: writes only the absent one, with ITS snapshot as precondition', async () => {
    const f = fakeDb(CORPUS);
    const { ctx } = ctxFor(f.db, { apply: true });
    await criarMigracao({ mapa: MAPA })(ctx);

    expect(f.updates).toEqual([
      {
        path: 'filiais/matriz',
        data: { inicioAtividade: '2015-03-10' },
        precondition: { lastUpdateTime: updateTimeOf('matriz') },
      },
    ]);
  });

  it('logs every verdict that needs a human — and not the idempotent ja-igual', async () => {
    const f = fakeDb(CORPUS);
    const { ctx, lines } = ctxFor(f.db, { apply: true });
    await criarMigracao({ mapa: MAPA })(ctx);

    const skips = lines.filter((l) => l.kind === 'skip').map((l) => [l.path, l.reason, l.value]);
    expect(skips).toEqual([
      ['filiais/filial3', 'divergente', '2016-01-01'],
      ['filiais/outra', 'sem-data', null],
      ['filiais/semcnpj', 'sem-raiz', ''],
      ['mapa:55555555', 'raiz-sem-filial', '2020-01-01'],
    ]);
    expect(lines.some((l) => l.path === 'filiais/filial2')).toBe(false);
  });

  it('a lost race is a logged changed-since-read, never a change', async () => {
    const f = fakeDb([{ id: 'matriz', data: { cnpj: '12345678000199' }, updateError: code(9) }]);
    const { ctx, lines } = ctxFor(f.db, { apply: true });
    const r = await criarMigracao({ mapa: MAPA })(ctx);

    expect(r.docsChanged).toBe(0);
    expect(lines.filter((l) => l.path === 'filiais/matriz')).toEqual([
      {
        kind: 'skip',
        path: 'filiais/matriz',
        field: 'inicioAtividade',
        value: '2015-03-10',
        reason: 'changed-since-read',
      },
    ]);
  });

  it('a filial deleted since the read is a logged skip', async () => {
    const f = fakeDb([{ id: 'matriz', data: { cnpj: '12345678000199' }, updateError: code(5) }]);
    const { ctx, lines } = ctxFor(f.db, { apply: true });
    await criarMigracao({ mapa: MAPA })(ctx);
    expect(lines.find((l) => l.path === 'filiais/matriz')?.reason).toBe('deleted');
  });

  it('any other fault aborts the run (rule 6) instead of becoming a verdict', async () => {
    const f = fakeDb([{ id: 'matriz', data: { cnpj: '12345678000199' }, updateError: code(14) }]);
    const { ctx } = ctxFor(f.db, { apply: true });
    await expect(criarMigracao({ mapa: MAPA })(ctx)).rejects.toThrow('grpc 14');
  });

  it('a second pass after apply reports zero changes', async () => {
    const corpus = CORPUS.map((d) => ({ ...d, data: { ...d.data } }));
    const f = fakeDb(corpus);
    await criarMigracao({ mapa: MAPA })(ctxFor(f.db, { apply: true }).ctx);
    // Land the write the way Firestore would.
    for (const u of f.updates) {
      const d = corpus.find((c) => `filiais/${c.id}` === u.path)!;
      Object.assign(d.data, u.data as Record<string, unknown>);
    }
    const r = await criarMigracao({ mapa: MAPA })(ctxFor(fakeDb(corpus).db, { apply: true }).ctx);
    expect(r.docsChanged).toBe(0);
  });

  it('--report-only writes nothing and hands the template to the writer', async () => {
    const f = fakeDb(CORPUS);
    const { ctx } = ctxFor(f.db, { apply: false, reportOnly: true });
    let modelo: unknown;
    const r = await criarMigracao({
      mapa: null,
      gravarModelo: (m) => {
        modelo = m;
        return 'out/modelo.json';
      },
    })(ctx);

    expect(r).toEqual({ docsScanned: 5, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect((modelo as Array<{ raiz: string }>).map((l) => l.raiz)).toEqual([
      '12345678',
      '99999999',
    ]);
  });
});

describe('parseArgsDaMigracao', () => {
  it('takes --mapa out and hands the rest to the shared parser', () => {
    expect(parseArgsDaMigracao(['--project', 'p', '--mapa', 'm.json', '--apply'])).toEqual({
      mapa: 'm.json',
      resto: ['--project', 'p', '--apply'],
    });
    expect(parseArgsDaMigracao(['--project', 'p', '--mapa=m.json']).mapa).toBe('m.json');
  });

  it('requires --mapa for a dry-run or --apply', () => {
    expect(() => parseArgsDaMigracao(['--project', 'p'])).toThrow(MigrationArgError);
    expect(() => parseArgsDaMigracao(['--project', 'p', '--apply'])).toThrow(MigrationArgError);
  });

  it('refuses --mapa with --report-only, and needs none there', () => {
    expect(parseArgsDaMigracao(['--project', 'p', '--report-only'])).toEqual({
      mapa: null,
      resto: ['--project', 'p', '--report-only'],
    });
    expect(() =>
      parseArgsDaMigracao(['--project', 'p', '--report-only', '--mapa', 'm.json']),
    ).toThrow(MigrationArgError);
  });

  it.each([
    [['--project', 'p', '--mapa']],
    [['--project', 'p', '--mapa', '--apply']],
    [['--mapa=']],
  ])('refuses a --mapa with no path: %j', (argv) =>
    expect(() => parseArgsDaMigracao(argv)).toThrow(MigrationArgError),
  );

  it('refuses --target', () => {
    expect(() => parseArgsDaMigracao(['--project', 'p', '--target', 'x', '--mapa', 'm'])).toThrow(
      MigrationArgError,
    );
  });

  it('keeps --project required', () => {
    expect(() => parseArgsDaMigracao(['--mapa', 'm.json'])).toThrow(MigrationArgError);
  });
});
