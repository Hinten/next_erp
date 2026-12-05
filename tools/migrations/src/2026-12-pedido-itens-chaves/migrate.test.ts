import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import {
  AgendaVirtual,
  embaralhado,
  maisCedo,
  type Politica,
  ultimoPrimeiro,
} from '../agendaVirtual';
import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import {
  criarRun,
  ESCRITAS_PADRAO,
  linhaDeProgresso,
  PAGE_SIZE,
  parseArgsDaCaminhada,
  run,
} from './migrate';
import { CAMPOS_PLANO } from './transform';

/**
 * The walk, driven against a fake Firestore whose `select()` really projects
 * and whose `update(data, { lastUpdateTime })` can lose the precondition.
 *
 * `transform.test.ts` covers the decision; this pins HOW the walk gets there:
 * the projection, the key order, the guarded whole-field write, and that a lost
 * precondition or a dry-run writes nothing — and, since the walk overlaps its
 * reads with ONE pool of writes, that the JSONL is still exactly the per-page
 * loop's, whatever order the writes finish in.
 *
 * With an {@link AgendaVirtual}, every read and write PARKS and is released one
 * at a time when the program is idle — no timers anywhere, so nothing here
 * depends on how loaded the machine is. Without one, RPCs resolve at once.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface Doc {
  id: string;
  data: Record<string, unknown>;
}

const UPDATE_TIME = { marker: 'snapshot-update-time' };

function fakeDb(
  corpus: Doc[],
  opts: {
    perdeCorrida?: ReadonlySet<string>;
    falhas?: ReadonlyMap<string, unknown>;
    agenda?: AgendaVirtual;
    /** Virtual latency of one page read / one write, in ms. */
    r?: number;
    L?: number;
  } = {},
) {
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const colecoes: string[] = [];
  /** The `limit` of every page read, in order. */
  const paginas: number[] = [];
  const updates: Array<{ path: string; data: unknown; options: unknown }> = [];
  const { agenda } = opts;
  const atrasar = <T>(rotulo: string, latencia: number, produzir: () => T): Promise<T> =>
    agenda ? agenda.estacionar(rotulo, latencia, produzir) : Promise.resolve().then(produzir);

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
    get: () =>
      atrasar('leitura', opts.r ?? 1, () => {
        paginas.push(st.limit);
        const docs = corpus
          .filter((d) => st.after === null || d.id > st.after)
          .slice(0, st.limit)
          .map((d) => {
            const projected: Record<string, unknown> = {};
            if (st.fields === null) Object.assign(projected, d.data);
            else for (const f of st.fields) if (f in d.data) projected[f] = d.data[f];
            const path = `pedidos/${d.id}`;
            return {
              id: d.id,
              data: () => projected,
              updateTime: UPDATE_TIME,
              ref: {
                path,
                update: (data: unknown, options: unknown) =>
                  atrasar(`escrita:${d.id}`, opts.L ?? 1, () => {
                    if (opts.perdeCorrida?.has(d.id)) {
                      throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
                    }
                    const falha = opts.falhas?.get(d.id);
                    if (falha !== undefined) throw falha;
                    updates.push({ path, data, options });
                  }),
              },
            };
          });
        return { empty: docs.length === 0, size: docs.length, docs };
      }),
  });

  const db = {
    collection: (name: string) => {
      colecoes.push(name);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
    batch: () => {
      throw new Error('this pass never batches — every write is guarded');
    },
  };
  return { db: db as never, selects, orderBys, colecoes, paginas, updates };
}

function ctxFor(db: never, modo: { apply: boolean; reportOnly?: boolean }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply,
    reportOnly: modo.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const legado = { ordem: 1, precoDeVenda: 10, quantidade: 1 };
const corpus: Doc[] = [
  {
    id: 'a',
    data: { estado: 'pago', fotos: ['x'], itens: { 'produtos/P1': [legado] }, itensIds: ['P1'] },
  },
  { id: 'b', data: { itens: { P2: [{ ...legado, produtoUid: 'P2' }] }, itensIds: ['P2'] } },
  { id: 'c', data: { itens: { 'clientes/Z': [legado] } } },
];

describe('pedido-itens-chaves run()', () => {
  it('walks pedidos PROJECTED to exactly CAMPOS_PLANO, ordered by document id', async () => {
    const f = fakeDb(corpus);
    await run(ctxFor(f.db, { apply: false }).ctx);
    expect(f.colecoes).toEqual(['pedidos']);
    expect(f.selects).toEqual([[...CAMPOS_PLANO]]);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('writes the whole itens field once per changed pedido, guarded by the snapshot', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: true });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });

    expect(f.updates).toEqual([
      {
        path: 'pedidos/a',
        data: { itens: { P1: [{ ...legado, produtoUid: 'P1' }] } },
        options: { lastUpdateTime: UPDATE_TIME },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'pedidos/a',
        field: 'itens',
        from: { 'produtos/P1': [legado] },
        to: { P1: [{ ...legado, produtoUid: 'P1' }] },
      },
      expect.objectContaining({ kind: 'skip', path: 'pedidos/c', field: 'itens.clientes/Z' }),
    ]);
  });

  it('dry-run logs the same intent and sends no write', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    await run(ctx);
    expect(f.updates).toEqual([]);
    expect(lines.filter((l) => l.kind === 'change').map((l) => l.path)).toEqual(['pedidos/a']);
  });

  it('a lost precondition is reported, never retried blind and never counted as a change', async () => {
    const f = fakeDb(corpus, { perdeCorrida: new Set(['a']) });
    const { ctx, lines } = ctxFor(f.db, { apply: true });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines.filter((l) => l.kind === 'change')).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({ kind: 'skip', path: 'pedidos/a', field: 'itens' }),
    );
  });

  it('--report-only counts without writing or logging', async () => {
    const f = fakeDb(corpus);
    const { ctx, lines } = ctxFor(f.db, { apply: false, reportOnly: true });
    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('a second pass over the written result plans nothing', async () => {
    const f = fakeDb(corpus);
    const { ctx } = ctxFor(f.db, { apply: true });
    await run(ctx);

    const depois = corpus.map((d) => {
      const u = f.updates.find((x) => x.path === `pedidos/${d.id}`);
      return u ? { id: d.id, data: { ...d.data, ...(u.data as object) } } : d;
    });
    const g = fakeDb(depois);
    const segunda = ctxFor(g.db, { apply: true });
    await expect(run(segunda.ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(g.updates).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                 The overlapped walk keeps the per-page contract            */
/* -------------------------------------------------------------------------- */

/**
 * Three full pages and part of a fourth at the default {@link PAGE_SIZE}, mixing
 * every shape the walk logs: a write (path key or bare key), nothing to do, an aviso
 * (`skip`), an `itensDevolvidos` rewrite, and a lost precondition.
 */
function corpusMisto(n = 3 * PAGE_SIZE + 100): { docs: Doc[]; perdeCorrida: Set<string> } {
  const perdeCorrida = new Set<string>();
  const docs = Array.from({ length: n }, (_, i): Doc => {
    const id = idMisto(i);
    const P = `P${i}`;
    if (i % 37 === 5) perdeCorrida.add(id);
    const data: Record<string, unknown> =
      i % 10 === 0
        ? { itens: { [P]: [{ ...legado, produtoUid: P }] }, itensIds: [P] }
        : i % 10 === 1
          ? { itens: { [`produtos/${P}`]: [legado] }, itensIds: [P] }
          : i % 10 === 2
            ? { itens: { [`clientes/Z${i}`]: [legado] } }
            : { itens: { [P]: [legado, { ...legado, ordem: 2 }] }, itensIds: [P] };
    if (i % 13 === 3) data.itensDevolvidos = { origem: { [`produtos/D${i}`]: [legado] } };
    return { id, data };
  });
  return { docs, perdeCorrida };
}

/** A {@link corpusMisto} id: zero-padded, so key order is index order. */
function idMisto(i: number): string {
  return `p${String(i).padStart(4, '0')}`;
}

/** The reference: every RPC settles at once, in issue order — the loop's own log. */
async function linhasDeReferencia(docs: Doc[], perdeCorrida: Set<string>) {
  const f = fakeDb(docs, { perdeCorrida });
  const { ctx, lines } = ctxFor(f.db, { apply: true });
  const resumo = await run(ctx);
  return { lines, resumo, updates: f.updates };
}

describe('pedido-itens-chaves run() — reads overlap ONE pool of writes, the log does not move', () => {
  it('reads pages of PAGE_SIZE by default, so the mixed corpus spans four pages', async () => {
    const { docs } = corpusMisto();
    const f = fakeDb(docs);
    await run(ctxFor(f.db, { apply: false }).ctx);
    // Three full pages and the partial fourth, which ends the walk without an empty read.
    expect(f.paginas).toEqual([PAGE_SIZE, PAGE_SIZE, PAGE_SIZE, PAGE_SIZE]);
  });

  it.each<[string, Politica]>([
    ['newest first', ultimoPrimeiro],
    ['shuffled (seed 3)', embaralhado(3)],
    ['shuffled (seed 11)', embaralhado(11)],
    ['shuffled (seed 2026)', embaralhado(2026)],
  ])(
    'writes finishing in any order (%s) leave the JSONL identical to the in-order run',
    async (_nome, politica) => {
      const { docs, perdeCorrida } = corpusMisto();
      const ref = await linhasDeReferencia(docs, perdeCorrida);
      // Not vacuous: the reference has writes, skips and a lost race on every page.
      expect(ref.lines.filter((l) => l.kind === 'change').length).toBeGreaterThan(600);
      expect(ref.lines.filter((l) => l.kind === 'skip').length).toBeGreaterThan(100);

      const agenda = new AgendaVirtual();
      const f = fakeDb(docs, { perdeCorrida, agenda });
      const { ctx, lines } = ctxFor(f.db, { apply: true });
      const resumo = await agenda.conduzir(run(ctx), politica);

      expect(lines).toEqual(ref.lines);
      expect(resumo).toEqual(ref.resumo);
      expect(ctx.writer.committed).toBe(ref.updates.length);
    },
  );

  it('a FAULT on page 2: every write that landed is logged, nothing else is, in walk order — then the original error', async () => {
    const { docs } = corpusMisto();
    const erro = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    const agenda = new AgendaVirtual();
    // The 154th pedido of page 2: a write, like every `i % 10 === 3` pedido.
    const falha = idMisto(PAGE_SIZE + 153);
    const f = fakeDb(docs, { agenda, falhas: new Map([[falha, erro]]), r: 1, L: 10 });
    const { ctx, lines } = ctxFor(f.db, { apply: true });

    await expect(agenda.conduzir(run(ctx))).rejects.toBe(erro);

    const mudancas = lines.filter((l) => l.kind === 'change');
    const caminhos = [...new Set(mudancas.map((l) => l.path as string))];
    // Logged ⇔ landed: the JSONL is the record of exactly what was written.
    expect(caminhos.sort()).toEqual(f.updates.map((u) => u.path).sort());
    expect(ctx.writer.committed).toBe(f.updates.length);
    // Walk order, as the per-page loop logged it.
    const todos = lines.map((l) => l.path as string);
    expect(todos).toEqual([...todos].sort());
    // Page 1 was logged whole; the faulting doc was not logged as a change.
    expect(caminhos).toContain(`pedidos/${idMisto(PAGE_SIZE - 1)}`);
    expect(caminhos).not.toContain(`pedidos/${falha}`);
    // Nothing is left on the wire when run() gives up.
    expect(agenda.pendentes).toEqual([]);
  });

  /**
   * The latency model behind the runbook's numbers. Calibrated against the
   * per-page loop this replaced: on the same model, 20 pages of 300 took
   * EXACTLY `20·(r + ⌈300/16⌉·L) + r` — 120,700 ms at r = 500, L = 290 — the
   * shape that measured 56 min on the production copy. The walk now costs
   * max(reads, writes ÷ width) plus about one round trip each. It stays on pages
   * of 300, the page that measured run used; the default is now {@link PAGE_SIZE}.
   */
  it.each<[r: number, L: number, limite: 'writes' | 'reads']>([
    [500, 290, 'writes'],
    [2000, 209, 'reads'],
  ])(
    'modelled wall time at r = %i ms/page, L = %i ms/write is bounded by the %s',
    async (r, L, limite) => {
      const n = 6000; // 20 full pages → 21 reads (the last one comes back empty)
      const docs = Array.from({ length: n }, (_, i) => ({
        id: `p${String(i).padStart(6, '0')}`,
        data: { itens: { [`produtos/P${i}`]: [legado] }, itensIds: [`P${i}`] },
      }));
      const agenda = new AgendaVirtual();
      const f = fakeDb(docs, { agenda, r, L });
      const { ctx } = ctxFor(f.db, { apply: true });
      const progresso: string[] = [];
      const correr = criarRun({
        escritas: ESCRITAS_PADRAO,
        agora: () => agenda.agora,
        registrar: (l) => progresso.push(l),
        tamanhoDaPagina: 300,
      });

      let pico = 0;
      await agenda.conduzir(correr(ctx), maisCedo, (a) => {
        pico = Math.max(pico, a.contar('escrita:'));
      });

      const leituras = 21 * r;
      const escritas = Math.ceil(n / ESCRITAS_PADRAO) * L;
      const cota = Math.max(leituras, escritas);
      expect(leituras > escritas ? 'reads' : 'writes').toBe(limite);
      expect(agenda.agora).toBeGreaterThanOrEqual(cota);
      expect(agenda.agora).toBeLessThanOrEqual(cota + r + 2 * L);
      expect(pico).toBe(ESCRITAS_PADRAO);
      // The per-page loop, on the same model:
      const antes = 20 * (r + Math.ceil(300 / 16) * L) + r;
      expect(antes / agenda.agora).toBeGreaterThan(2.8);

      // One progress line at page 20, on the virtual clock: p50 = p95 = L.
      expect(progresso[0]).toMatch(
        /^\[pedido-itens-chaves\] 6000 lidos · 6000 escritos · 0 conflitos/,
      );
      expect(progresso[0]).toContain(`escrita p50 ${L} ms p95 ${L} ms`);
      expect(progresso[0]).toContain(`leitura ${r} ms/página`);
      expect(progresso.at(-1)).toContain('tempo da caminhada');
    },
  );
});

describe('--escritas — this script’s own flag', () => {
  it('defaults to ESCRITAS_PADRAO and passes everything else through untouched', () => {
    expect(parseArgsDaCaminhada(['--project', 'p', '--apply'])).toEqual({
      escritas: ESCRITAS_PADRAO,
      resto: ['--project', 'p', '--apply'],
    });
  });

  it('reads both spellings', () => {
    expect(parseArgsDaCaminhada(['--escritas', '128', '--project', 'p']).escritas).toBe(128);
    expect(parseArgsDaCaminhada(['--project', 'p', '--escritas=32'])).toEqual({
      escritas: 32,
      resto: ['--project', 'p'],
    });
  });

  it.each([['0'], ['257'], ['abc'], ['1.5'], ['-4'], ['']])('refuses %j', (v) => {
    expect(() => parseArgsDaCaminhada(['--escritas', v])).toThrow(MigrationArgError);
    expect(() => parseArgsDaCaminhada([`--escritas=${v}`])).toThrow(MigrationArgError);
  });

  it('refuses a missing value instead of eating the next flag', () => {
    expect(() => parseArgsDaCaminhada(['--escritas'])).toThrow(MigrationArgError);
    expect(() => parseArgsDaCaminhada(['--escritas', '--apply'])).toThrow(MigrationArgError);
  });
});

describe('linhaDeProgresso', () => {
  it('renders every number the operator reads during the freeze', () => {
    expect(
      linhaDeProgresso({
        lidos: 6000,
        escritos: 5964,
        conflitos: 2,
        escritasPorSegundo: 331.4,
        latenciaP50: 289.6,
        latenciaP95: 402.2,
        leituraPorPagina: 612.4,
        fila: 412,
        decorridoMs: 75_400,
      }),
    ).toBe(
      '[pedido-itens-chaves] 6000 lidos · 5964 escritos · 2 conflitos · 331 escritas/s · ' +
        'escrita p50 290 ms p95 402 ms · leitura 612 ms/página · fila 412 · 1m15s',
    );
  });

  it('shows a dash where there was nothing to measure (dry-run, report-only)', () => {
    expect(
      linhaDeProgresso({
        lidos: 300,
        escritos: 0,
        conflitos: 0,
        escritasPorSegundo: 0,
        latenciaP50: null,
        latenciaP95: null,
        leituraPorPagina: null,
        fila: 0,
        decorridoMs: 0,
      }),
    ).toContain('escrita p50 — p95 — · leitura —/página');
  });
});
