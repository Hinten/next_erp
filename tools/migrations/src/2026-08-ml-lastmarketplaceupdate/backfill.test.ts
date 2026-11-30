import type { WriteStream } from 'node:fs';
import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { run } from './backfill';

/**
 * Drives the real walk against an in-memory Firestore: the page boundary, the
 * masks, the orphan mirror and — the point of the rewrite — that the write is
 * re-derived from what the TRANSACTION reads, not from the walk.
 *
 * Importing `backfill.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;

const PAGE = 300;
const MS = 1_700_000_000_000;
const us = (ms: number) => ms * 1000;

/** Firestore document-key order: segment by segment, then shorter first. */
function compararChaves(a: string, b: string): number {
  const sa = a.split('/');
  const sb = b.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i += 1) {
    if (sa[i] !== sb[i]) return sa[i]! < sb[i]! ? -1 : 1;
  }
  return sa.length - sb.length;
}

function projetar(dados: Dados | undefined, campos: readonly string[] | null) {
  if (dados === undefined || campos === null) return dados;
  return Object.fromEntries(campos.filter((k) => k in dados).map((k) => [k, dados[k]]));
}

function snap(path: string, dados: Dados | undefined) {
  return {
    id: path.split('/').at(-1)!,
    ref: { path },
    exists: dados !== undefined,
    get: (campo: string) => dados?.[campo],
  };
}

interface Consulta {
  grupo: string;
  select: readonly string[] | null;
  ordenada: boolean;
  limite: number | null;
  depois: string | null;
  inicio: string | null;
  fim: string | null;
}

class FakeDb {
  readonly docs = new Map<string, Dados>();
  readonly consultas: Consulta[] = [];
  readonly mascaras: unknown[] = [];
  transacoes = 0;
  /** Runs once at the start of each transaction — a concurrent writer landing first. */
  antesDaTransacao: ((db: FakeDb) => void) | null = null;
  /** Makes the transaction for this pedido path reject. */
  falharEm: string | null = null;

  seed(path: string, dados: Dados): void {
    this.docs.set(path, dados);
  }

  private executar(c: Consulta) {
    this.consultas.push(c);
    let paths = [...this.docs.keys()]
      .filter((p) => p.split('/').at(-2) === c.grupo)
      .sort(compararChaves);
    if (c.depois != null) paths = paths.filter((p) => compararChaves(p, c.depois!) > 0);
    if (c.inicio != null) paths = paths.filter((p) => compararChaves(p, c.inicio!) >= 0);
    if (c.fim != null) paths = paths.filter((p) => compararChaves(p, c.fim!) < 0);
    if (c.limite != null) paths = paths.slice(0, c.limite);
    const docs = paths.map((p) => snap(p, projetar(this.docs.get(p), c.select)));
    return { empty: docs.length === 0, size: docs.length, docs };
  }

  private consulta(c: Consulta) {
    const prox = (m: Partial<Consulta>) => this.consulta({ ...c, ...m });
    return {
      select: (...campos: string[]) => prox({ select: campos }),
      orderBy: () => prox({ ordenada: true }),
      limit: (n: number) => prox({ limite: n }),
      startAfter: (cursor: { ref: { path: string } }) => prox({ depois: cursor.ref.path }),
      startAt: (k: string) => prox({ inicio: k }),
      endBefore: (k: string) => prox({ fim: k }),
      get: async () => this.executar(c),
      __consulta: c,
    };
  }

  collectionGroup(grupo: string) {
    return this.consulta({
      grupo,
      select: null,
      ordenada: false,
      limite: null,
      depois: null,
      inicio: null,
      fim: null,
    });
  }

  doc(path: string) {
    return { path };
  }

  private lerComMascara(refs: Array<{ path: string }>, opcoes: { fieldMask?: string[] }) {
    this.mascaras.push(opcoes.fieldMask);
    return refs.map((r) => snap(r.path, projetar(this.docs.get(r.path), opcoes.fieldMask ?? null)));
  }

  async getAll(...args: unknown[]) {
    const opcoes = args.at(-1) as { fieldMask?: string[] };
    return this.lerComMascara(args.slice(0, -1) as Array<{ path: string }>, opcoes);
  }

  async runTransaction<T>(cb: (tx: unknown) => Promise<T>): Promise<T> {
    this.transacoes += 1;
    const gancho = this.antesDaTransacao;
    this.antesDaTransacao = null;
    gancho?.(this);
    const escritas: Array<{ path: string; dados: Dados }> = [];
    let lido: string | null = null;
    const tx = {
      getAll: async (ref: { path: string }, opcoes: { fieldMask?: string[] }) => {
        lido = ref.path;
        if (ref.path === this.falharEm) throw new Error(`boom ${ref.path}`);
        return this.lerComMascara([ref], opcoes);
      },
      get: async (q: { __consulta: Consulta }) => this.executar(q.__consulta),
      update: (ref: { path: string }, dados: Dados) => escritas.push({ path: ref.path, dados }),
    };
    const r = await cb(tx);
    expect(lido).not.toBeNull();
    for (const e of escritas) this.docs.set(e.path, { ...this.docs.get(e.path), ...e.dados });
    return r;
  }
}

function contexto(db: FakeDb, apply: boolean) {
  const linhas: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      linhas.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  } as unknown as WriteStream;
  const fs = db as unknown as Firestore;
  const ctx: MigrationContext = {
    db: fs,
    apply,
    reportOnly: false,
    sink: new ChangeSink(stream),
    writer: new BatchWriter(fs, apply),
    args: { projectId: 'demo', apply, reportOnly: false, targets: [] },
  };
  return { ctx, linhas };
}

/**
 * 299 filler pedidos already correct, then pedido `B` whose two mirrors sit at
 * walk positions 300 and 301 — straddling the first page boundary, the second
 * one carrying the max.
 */
function semear(db: FakeDb): void {
  for (let i = 0; i < PAGE - 1; i += 1) {
    const id = `A${String(i).padStart(3, '0')}`;
    db.seed(`pedidos/${id}`, { lastMarketplaceUpdate: us(MS), itens: { x: 1 } });
    db.seed(`pedidos/${id}/orderML/1`, { last_updated: MS, status: 'paid' });
  }
  db.seed('pedidos/B', { lastMarketplaceUpdate: us(MS + 999_999), itens: { x: 1 } });
  db.seed('pedidos/B/orderML/1', { last_updated: MS + 10 });
  db.seed('pedidos/B/orderML/2', { last_updated: MS + 20 });
  // older than the mirror: a skip, never raised
  db.seed('pedidos/C', { lastMarketplaceUpdate: us(MS) - 1 });
  db.seed('pedidos/C/orderML/1', { last_updated: MS });
  // orphan mirror: its pedido is gone
  db.seed('pedidos/D/orderML/1', { last_updated: MS });
  // polluted, single mirror
  db.seed('pedidos/E', { lastMarketplaceUpdate: us(MS + 500_000) });
  db.seed('pedidos/E/orderML/1', { last_updated: MS + 1 });
  // a non-ML pedido is never read; an orderML outside root pedidos is ignored
  db.seed('pedidos/F', { lastMarketplaceUpdate: us(MS + 9) });
  db.seed('zz_x/y/pedidos/G/orderML/1', { last_updated: MS });
  db.seed('pedidos/H', { lastMarketplaceUpdate: us(MS + 9) });
  db.seed('pedidos/H/orderML/1/sub/S/orderML/9', { last_updated: MS });
}

describe('ml-lastmarketplaceupdate backfill', () => {
  it('dry-run: decides from ALL of a pack’s mirrors across a page boundary and writes nothing', async () => {
    const db = new FakeDb();
    semear(db);
    const { ctx, linhas } = contexto(db, false);

    const r = await run(ctx);

    expect(linhas).toEqual([
      {
        kind: 'change',
        path: 'pedidos/B',
        field: 'lastMarketplaceUpdate',
        from: us(MS + 999_999),
        to: us(MS + 20),
      },
      {
        kind: 'skip',
        path: 'pedidos/C',
        field: 'lastMarketplaceUpdate',
        value: us(MS) - 1,
        reason: `stored is OLDER than the orderML max (${us(MS)}) — not wall-clock pollution, left as-is`,
      },
      {
        kind: 'skip',
        path: 'pedidos/D',
        field: 'lastMarketplaceUpdate',
        value: null,
        reason: 'pedido does not exist — orphan orderML mirror, nothing to correct',
      },
      {
        kind: 'change',
        path: 'pedidos/E',
        field: 'lastMarketplaceUpdate',
        from: us(MS + 500_000),
        to: us(MS + 1),
      },
    ]);
    // 299 fillers + B, C, D, E — F (no mirror), G and H's nested mirror never count
    expect(r).toEqual({ docsScanned: PAGE - 1 + 4, docsChanged: 2 });
    expect(db.transacoes).toBe(0);
    expect(db.docs.get('pedidos/B')!.lastMarketplaceUpdate).toBe(us(MS + 999_999));
  });

  it('walks orderML by key, projected, and reads pedidos masked — never a per-pedido query', async () => {
    const db = new FakeDb();
    semear(db);
    await run(contexto(db, false).ctx);

    expect(db.consultas.length).toBe(2);
    for (const c of db.consultas) {
      expect(c).toMatchObject({ grupo: 'orderML', select: ['last_updated'], ordenada: true });
      expect(c.limite).toBe(PAGE);
    }
    expect(new Set(db.mascaras.map((m) => JSON.stringify(m)))).toEqual(
      new Set([JSON.stringify(['lastMarketplaceUpdate'])]),
    );
  });

  it('apply: writes the re-derived max, logs from the returned verdict, counts the commit', async () => {
    const db = new FakeDb();
    semear(db);
    const { ctx, linhas } = contexto(db, true);

    const r = await run(ctx);

    expect(db.docs.get('pedidos/B')).toEqual({
      lastMarketplaceUpdate: us(MS + 20),
      itens: { x: 1 },
    });
    expect(db.docs.get('pedidos/E')!.lastMarketplaceUpdate).toBe(us(MS + 1));
    expect(db.docs.get('pedidos/C')!.lastMarketplaceUpdate).toBe(us(MS) - 1);
    expect(db.docs.has('pedidos/D')).toBe(false);
    expect(db.transacoes).toBe(2);
    expect(ctx.writer.committed).toBe(2);
    expect(r.docsChanged).toBe(2);
    expect(linhas.filter((l) => l.kind === 'change').map((l) => l.path)).toEqual([
      'pedidos/B',
      'pedidos/E',
    ]);
    // the in-transaction mirror read is a key RANGE on the collection group
    const naTx = db.consultas.filter((c) => c.inicio != null);
    expect(naTx.map((c) => [c.inicio, c.fim])).toEqual([
      ['pedidos/B', 'pedidos/B/orderMM/_'],
      ['pedidos/E', 'pedidos/E/orderMM/_'],
    ]);
  });

  it('rule 7: a mirror advanced after the walk (pedido untouched) is written, not the stale max', async () => {
    const db = new FakeDb();
    db.seed('pedidos/W', { lastMarketplaceUpdate: us(MS + 1_000_000) });
    db.seed('pedidos/W/orderML/1', { last_updated: MS });
    // The live import advances the mirror to L2 and, because the stored wall
    // clock is still ahead of L2, leaves the pedido alone — a `lastUpdateTime`
    // guard on the pedido would not see it.
    db.antesDaTransacao = (d) => d.seed('pedidos/W/orderML/1', { last_updated: MS + 400 });
    const { ctx, linhas } = contexto(db, true);

    await run(ctx);

    expect(db.docs.get('pedidos/W')!.lastMarketplaceUpdate).toBe(us(MS + 400));
    expect(linhas).toEqual([
      {
        kind: 'change',
        path: 'pedidos/W',
        field: 'lastMarketplaceUpdate',
        from: us(MS + 1_000_000),
        to: us(MS + 400),
      },
    ]);
  });

  it('rule 7: a NEW mirror created after the walk is inside the transaction’s range', async () => {
    const db = new FakeDb();
    db.seed('pedidos/W', { lastMarketplaceUpdate: us(MS + 1_000_000) });
    db.seed('pedidos/W/orderML/1', { last_updated: MS });
    db.seed('pedidos/W0/orderML/1', { last_updated: MS + 900 }); // neighbour, must not count
    db.seed('pedidos/W0', { lastMarketplaceUpdate: us(MS + 900) });
    db.antesDaTransacao = (d) => d.seed('pedidos/W/orderML/2', { last_updated: MS + 50 });

    await run(contexto(db, true).ctx);

    expect(db.docs.get('pedidos/W')!.lastMarketplaceUpdate).toBe(us(MS + 50));
  });

  it('rule 7: a NESTED orderML inside the pedido’s key range is filtered out of the transaction’s read', async () => {
    const db = new FakeDb();
    db.seed('pedidos/W', { lastMarketplaceUpdate: us(MS + 1_000_000) });
    db.seed('pedidos/W/orderML/1', { last_updated: MS });
    // Sorts inside [pedidos/W, pedidos/W/orderMM/_) and belongs to the same
    // collection group, so the range query RETURNS it. It is not one of W's
    // mirrors and must not raise the max.
    db.seed('pedidos/W/orderML/1/sub/S/orderML/9', { last_updated: MS + 700 });
    const { ctx, linhas } = contexto(db, true);

    await run(ctx);

    const naTx = db.consultas.filter((c) => c.inicio != null);
    expect(naTx).toHaveLength(1);
    expect(db.docs.get('pedidos/W')!.lastMarketplaceUpdate).toBe(us(MS));
    expect(linhas).toEqual([
      {
        kind: 'change',
        path: 'pedidos/W',
        field: 'lastMarketplaceUpdate',
        from: us(MS + 1_000_000),
        to: us(MS),
      },
    ]);
  });

  it('a pedido that changed into `igual` since the read is a skip, and nothing is written', async () => {
    const db = new FakeDb();
    db.seed('pedidos/W', { lastMarketplaceUpdate: us(MS + 1_000_000), itens: 1 });
    db.seed('pedidos/W/orderML/1', { last_updated: MS });
    db.antesDaTransacao = (d) => d.seed('pedidos/W', { lastMarketplaceUpdate: us(MS), itens: 2 });
    const { ctx, linhas } = contexto(db, true);

    const r = await run(ctx);

    expect(linhas).toEqual([
      {
        kind: 'skip',
        path: 'pedidos/W',
        field: 'lastMarketplaceUpdate',
        value: us(MS),
        reason: "changed since read — re-derived in the transaction as 'igual', nothing written",
      },
    ]);
    expect(r.docsChanged).toBe(0);
    expect(ctx.writer.committed).toBe(0);
    expect(db.docs.get('pedidos/W')).toEqual({ lastMarketplaceUpdate: us(MS), itens: 2 });
  });

  it('a failed transaction: what settled is logged in input order, then the error is rethrown', async () => {
    const db = new FakeDb();
    db.seed('pedidos/P1', { lastMarketplaceUpdate: us(MS + 9) });
    db.seed('pedidos/P1/orderML/1', { last_updated: MS });
    db.seed('pedidos/P2', { lastMarketplaceUpdate: us(MS + 9) });
    db.seed('pedidos/P2/orderML/1', { last_updated: MS });
    db.seed('pedidos/P3', { lastMarketplaceUpdate: us(MS) - 1 });
    db.seed('pedidos/P3/orderML/1', { last_updated: MS });
    // the walk's last pedido is decided in a batch of its own after the walk,
    // which the failure stops from ever running
    db.seed('pedidos/P4', { lastMarketplaceUpdate: us(MS + 9) });
    db.seed('pedidos/P4/orderML/1', { last_updated: MS });
    db.falharEm = 'pedidos/P2';
    const { ctx, linhas } = contexto(db, true);

    await expect(run(ctx)).rejects.toThrow('boom pedidos/P2');

    expect(linhas.map((l) => [l.kind, l.path])).toEqual([
      ['change', 'pedidos/P1'],
      ['skip', 'pedidos/P3'],
    ]);
    expect(db.docs.get('pedidos/P2')!.lastMarketplaceUpdate).toBe(us(MS + 9));
    expect(db.docs.get('pedidos/P4')!.lastMarketplaceUpdate).toBe(us(MS + 9));
    expect(ctx.writer.committed).toBe(1);
  });
});
