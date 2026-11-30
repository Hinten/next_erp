import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FieldPath } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MigrationContext } from '../runner';
import { ALVOS, PAGE_SIZE, run } from './migrate';
import { CAMPOS_LIDOS, FAIXA_BARE } from './transform';

/**
 * The walk's I/O, driven against a hand-written fake Firestore.
 *
 * `transform.test.ts` / `faixa.test.ts` cover the decisions. This covers what
 * the pure module cannot see: the exact shape of every query (which collection,
 * which scope, the projection, the range, the order, the page size), that
 * `historicoEstoque` is never read, that the range pass pages correctly while
 * its own writes move rows out of the range, and that the composite index the
 * range rides is declared.
 *
 * The fake is faithful where it matters: it APPLIES the projection (so a
 * dropped field would read `ausente` and change a verdict), the range filters,
 * the multi-field order and a `startAfter(snapshot)` cursor built from the
 * values the snapshot was READ with — as Firestore does.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;
type Filtro = readonly [campo: string, op: string, valor: unknown];

/** One `get()` the run sent, with everything it asked of the query. */
interface Leitura {
  readonly escopo: 'grupo' | 'raiz';
  readonly nome: string;
  readonly select: readonly string[] | null;
  readonly filtros: readonly Filtro[];
  readonly ordens: readonly string[];
  readonly limite: number | null;
  readonly apos: string | null;
}

interface Snapshot {
  id: string;
  ref: { path: string };
  data: () => Dados;
  /** The order-by values this snapshot was read with — what a cursor resumes from. */
  _ordem: unknown[];
}

const nomeDoCampo = (campo: unknown): string =>
  campo instanceof FieldPath && campo.isEqual(FieldPath.documentId()) ? '__name__' : String(campo);

/** Firestore-ish ordering for the values this fake meets: strings, then paths. */
function comparar(a: unknown, b: unknown): number {
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  // Only strings ever reach an ordered position in these fixtures.
  throw new Error(`fake: comparação não suportada ${String(a)} × ${String(b)}`);
}

class MundoFake {
  readonly docs = new Map<string, Dados>();
  readonly leituras: Leitura[] = [];
  readonly coletados: string[] = [];

  seed(caminho: string, dados: Dados): this {
    this.docs.set(caminho, dados);
    return this;
  }

  private colecaoDe(caminho: string): string {
    const partes = caminho.split('/');
    return partes[partes.length - 2]!;
  }

  private consulta(base: Omit<Leitura, 'apos'>, apos: Snapshot | null) {
    const proximo = (mudanca: Partial<Omit<Leitura, 'escopo' | 'nome' | 'apos'>>) =>
      this.consulta({ ...base, ...mudanca }, apos);
    return {
      select: (...campos: string[]) => proximo({ select: campos }),
      where: (campo: string, op: string, valor: unknown) =>
        proximo({ filtros: [...base.filtros, [campo, op, valor]] }),
      orderBy: (campo: unknown) => proximo({ ordens: [...base.ordens, nomeDoCampo(campo)] }),
      limit: (n: number) => proximo({ limite: n }),
      startAfter: (cursor: Snapshot) => this.consulta(base, cursor),
      get: async () => {
        this.leituras.push({ ...base, apos: apos?.ref.path ?? null });
        return this.executar(base, apos);
      },
    };
  }

  private executar(q: Omit<Leitura, 'apos'>, apos: Snapshot | null) {
    const valor = (caminho: string, dados: Dados, campo: string): unknown =>
      campo === '__name__' ? caminho : dados[campo];
    let linhas = [...this.docs].filter(([caminho]) => {
      if (this.colecaoDe(caminho) !== q.nome) return false;
      // A root collection holds only top-level docs; a group holds every depth.
      return q.escopo === 'grupo' || caminho.split('/').length === 2;
    });
    for (const [campo, op, alvo] of q.filtros) {
      linhas = linhas.filter(([, d]) => {
        const v = d[campo];
        // A range filter matches only values of the same type (strings here).
        if (typeof v !== 'string' || typeof alvo !== 'string') return false;
        if (op === '>=') return v >= alvo;
        if (op === '<') return v < alvo;
        throw new Error(`fake: operador não suportado ${op}`);
      });
    }
    const chave = (caminho: string, d: Dados) => q.ordens.map((o) => valor(caminho, d, o));
    const cmpChaves = (a: unknown[], b: unknown[]): number => {
      for (let i = 0; i < a.length; i += 1) {
        const c = comparar(a[i], b[i]);
        if (c !== 0) return c;
      }
      return 0;
    };
    linhas.sort(([ca, da], [cb, db]) => cmpChaves(chave(ca, da), chave(cb, db)));
    if (apos) linhas = linhas.filter(([c, d]) => cmpChaves(chave(c, d), apos._ordem) > 0);
    if (q.limite !== null) linhas = linhas.slice(0, q.limite);
    const docs: Snapshot[] = linhas.map(([caminho, bruto]) => {
      const dados =
        q.select === null
          ? { ...bruto }
          : Object.fromEntries(Object.entries(bruto).filter(([k]) => q.select!.includes(k)));
      return {
        id: caminho.split('/').at(-1)!,
        ref: { path: caminho },
        data: () => dados,
        _ordem: chave(caminho, bruto),
      };
    });
    return { empty: docs.length === 0, size: docs.length, docs };
  }

  get db() {
    const inicial = (escopo: Leitura['escopo'], nome: string) => {
      this.coletados.push(`${escopo}:${nome}`);
      return this.consulta(
        { escopo, nome, select: null, filtros: [], ordens: [], limite: null },
        null,
      );
    };
    return {
      collectionGroup: (nome: string) => inicial('grupo', nome),
      collection: (nome: string) => inicial('raiz', nome),
    };
  }
}

/**
 * A context whose writer APPLIES each update to the fake store immediately —
 * the worst case for the range walk: a rewritten row leaves the range before
 * the next page is read.
 */
function contexto(mundo: MundoFake, modo: 'report' | 'dry' | 'apply') {
  const sink = { change: vi.fn(), skip: vi.fn() };
  const update = vi.fn(async (ref: { path: string }, data: Dados) => {
    if (modo !== 'apply') return;
    mundo.docs.set(ref.path, { ...mundo.docs.get(ref.path), ...data });
  });
  const ctx = {
    db: mundo.db,
    apply: modo === 'apply',
    reportOnly: modo === 'report',
    sink,
    writer: { update },
    args: {},
  } as unknown as MigrationContext;
  return { ctx, sink, update };
}

let log: { mock: { calls: unknown[][] }; mockRestore: () => void };
beforeEach(() => {
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  log.mockRestore();
});

function corpus(): MundoFake {
  return (
    new MundoFake()
      .seed('produtos/p1/estoques/est-p1-d1', { depositoOuterRef: 'depositos/d1', quantidade: 3 })
      .seed('produtos/p2/estoques/est-p2-d1', {
        depositoOuterRef: 'documents/depositos/d1',
        quantidade: 1,
      })
      .seed('produtos/p3/estoques/est-p3-d1', { depositoOuterRef: 42 })
      .seed('produtos/p4/estoques/est-p4-x', { depositoOuterRef: 'depositos/a/b' })
      .seed('produtos/p5/estoques/est-p5-x', { depositoOuterRef: 'filiais/f1' })
      .seed('integracao/i1', { depositoOuterRef: 'depositos/d2', nome: 'conta' })
      .seed('integracao/i2', { depositoOuterRef: null })
      // A ledger row carrying a bare ref — impossible in the real corpus, seeded
      // here only so that reading it would SHOW (a write or a count).
      .seed('produtos/p1/estoques/est-p1-d1/historicoEstoque/h1', {
        depositoOuterRef: 'depositos/d1',
      })
  );
}

describe('deposito-outer-ref — query shapes', () => {
  it('--report-only walks estoques (group) and integracao (root) in full, by key, projected', async () => {
    const mundo = corpus();
    const { ctx, update } = contexto(mundo, 'report');
    const resumo = await run(ctx);

    expect(mundo.leituras).toEqual([
      {
        escopo: 'grupo',
        nome: 'estoques',
        select: [...CAMPOS_LIDOS],
        filtros: [],
        ordens: ['__name__'],
        limite: PAGE_SIZE,
        apos: null,
      },
      {
        escopo: 'raiz',
        nome: 'integracao',
        select: [...CAMPOS_LIDOS],
        filtros: [],
        ordens: ['__name__'],
        limite: PAGE_SIZE,
        apos: null,
      },
    ]);
    expect(resumo).toEqual({ docsScanned: 7, docsChanged: 0 });
    expect(update).not.toHaveBeenCalled();
    // The full walk is what surfaces every desconhecido, in range or not.
    const texto = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(texto).toMatch(/estoques \(grupo\) — 5 documento/);
    expect(texto).toMatch(/desconhecido\s+3/);
  });

  it('dry-run / --apply reads estoques by the bare RANGE on (depositoOuterRef, __name__); integracao by key', async () => {
    const mundo = corpus();
    const { ctx } = contexto(mundo, 'dry');
    await run(ctx);

    expect(mundo.leituras).toEqual([
      {
        escopo: 'grupo',
        nome: 'estoques',
        select: [...CAMPOS_LIDOS],
        filtros: [
          ['depositoOuterRef', '>=', FAIXA_BARE.de],
          ['depositoOuterRef', '<', FAIXA_BARE.ate],
        ],
        ordens: ['depositoOuterRef', '__name__'],
        limite: PAGE_SIZE,
        apos: null,
      },
      {
        escopo: 'raiz',
        nome: 'integracao',
        select: [...CAMPOS_LIDOS],
        filtros: [],
        ordens: ['__name__'],
        limite: PAGE_SIZE,
        apos: null,
      },
    ]);
  });

  it('never opens historicoEstoque, in any mode', async () => {
    for (const modo of ['report', 'dry', 'apply'] as const) {
      const mundo = corpus();
      const { ctx, update } = contexto(mundo, modo);
      await run(ctx);
      expect(mundo.coletados).toEqual(['grupo:estoques', 'raiz:integracao']);
      expect(update.mock.calls.map((c) => (c[0] as { path: string }).path)).not.toContain(
        'produtos/p1/estoques/est-p1-d1/historicoEstoque/h1',
      );
    }
    expect(ALVOS.map((a) => a.nome)).toEqual(['estoques', 'integracao']);
  });
});

describe('deposito-outer-ref — what the apply pass writes', () => {
  it('rewrites exactly the bare refs, reports the in-range malformed one, reads nothing else', async () => {
    const mundo = corpus();
    const { ctx, sink, update } = contexto(mundo, 'apply');
    const resumo = await run(ctx);

    // Writes unchanged from the full walk: the same two docs, the same patch.
    expect(update.mock.calls).toEqual([
      [{ path: 'produtos/p1/estoques/est-p1-d1' }, { depositoOuterRef: 'documents/depositos/d1' }],
      [{ path: 'integracao/i1' }, { depositoOuterRef: 'documents/depositos/d2' }],
    ]);
    expect(sink.skip.mock.calls).toEqual([
      [
        'produtos/p4/estoques/est-p4-x',
        'depositoOuterRef',
        'depositos/a/b',
        'forma bare com id ausente ou composto',
      ],
    ]);
    // 2 in-range estoques + 2 integracao; the canonical, numeric and foreign
    // estoques are never fetched.
    expect(resumo).toEqual({ docsScanned: 4, docsChanged: 2 });
  });

  it('a second --apply finds nothing left to write (idempotent, and reads ~0)', async () => {
    const mundo = corpus();
    await run(contexto(mundo, 'apply').ctx);
    const segunda = contexto(mundo, 'apply');
    const resumo = await run(segunda.ctx);
    expect(segunda.update).not.toHaveBeenCalled();
    // Left in the range: only the malformed bare ref; integracao is a full walk.
    expect(resumo).toEqual({ docsScanned: 3, docsChanged: 0 });
  });

  it('pages the range across many pages while its own writes move rows out of it', async () => {
    const mundo = new MundoFake();
    const total = PAGE_SIZE * 2 + 57;
    for (let i = 0; i < total; i += 1) {
      const id = String(i).padStart(4, '0');
      // Interleave canonical rows, so key order and range order differ.
      mundo.seed(`produtos/p${id}/estoques/est-p${id}-d`, {
        depositoOuterRef: `depositos/d${i % 7}`,
      });
      mundo.seed(`produtos/q${id}/estoques/est-q${id}-d`, {
        depositoOuterRef: `documents/depositos/d${i % 7}`,
      });
    }
    const { ctx, update } = contexto(mundo, 'apply');
    const resumo = await run(ctx);

    const escritos = update.mock.calls.map((c) => (c[0] as { path: string }).path);
    expect(escritos).toHaveLength(total);
    expect(new Set(escritos).size).toBe(total);
    expect(resumo).toEqual({ docsScanned: total, docsChanged: total });
    // Paged, with a cursor: ceil(total / PAGE_SIZE) estoques pages.
    const paginasEstoques = mundo.leituras.filter((l) => l.nome === 'estoques');
    expect(paginasEstoques).toHaveLength(Math.ceil(total / PAGE_SIZE));
    expect(paginasEstoques.slice(1).every((l) => l.apos !== null)).toBe(true);
    // Nothing bare is left behind.
    const restantes = [...mundo.docs.values()].filter((d) =>
      String(d.depositoOuterRef).startsWith('depositos/'),
    );
    expect(restantes).toEqual([]);
  });

  it('the projection carries the decided field — a mask without it would read every row as ausente', async () => {
    // Near-miss guard: the fake applies the mask, so the bare row below is only
    // found because `depositoOuterRef` is in it; an unrelated field never is.
    const mundo = new MundoFake().seed('integracao/i1', {
      depositoOuterRef: 'depositos/d2',
      segredo: 'x',
    });
    const { ctx, sink } = contexto(mundo, 'dry');
    await run(ctx);
    expect(sink.change).toHaveBeenCalledWith(
      'integracao/i1',
      'depositoOuterRef',
      'depositos/d2',
      'documents/depositos/d2',
    );
    expect(mundo.leituras.every((l) => l.select?.join() === 'depositoOuterRef')).toBe(true);
  });
});

/** One entry of `firestore.indexes.json`. */
interface IndiceDeclarado {
  readonly collectionGroup: string;
  readonly queryScope: string;
  readonly fields: readonly { readonly fieldPath: string; readonly order?: string }[];
}

function indicesDeclarados(): IndiceDeclarado[] {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(resolve(dir, 'pnpm-workspace.yaml'))) {
    if (dir === dirname(dir)) throw new Error('no pnpm-workspace.yaml above this test');
    dir = dirname(dir);
  }
  return (
    JSON.parse(readFileSync(resolve(dir, 'firestore.indexes.json'), 'utf8')) as {
      indexes: IndiceDeclarado[];
    }
  ).indexes;
}

describe('deposito-outer-ref — the range rides a DECLARED index (root rule 1)', () => {
  it('firestore.indexes.json declares estoques COLLECTION_GROUP (depositoOuterRef ASC, __name__ ASC), matching the range query', async () => {
    // Enterprise creates no index; without this one the range page silently
    // scans the whole group. Its permanent reader is apps/functions
    // aplicarBalanco.ts — if that ever changes and the entry is pruned, this
    // goes red here instead of on the invoice.
    const mundo = corpus();
    await run(contexto(mundo, 'dry').ctx);
    const faixa = mundo.leituras.find((l) => l.filtros.length > 0)!;
    expect(faixa.escopo).toBe('grupo');
    expect(new Set(faixa.filtros.map(([campo]) => campo))).toEqual(new Set(['depositoOuterRef']));

    const casam = indicesDeclarados().filter(
      (i) =>
        i.collectionGroup === faixa.nome &&
        i.queryScope === 'COLLECTION_GROUP' &&
        i.fields.length === faixa.ordens.length &&
        i.fields.every((f, n) => f.fieldPath === faixa.ordens[n] && f.order === 'ASCENDING'),
    );
    expect(casam).toHaveLength(1);
    // ÂNCORA: the file was read and holds the group's other entries too.
    expect(
      indicesDeclarados().filter((i) => i.collectionGroup === 'estoques').length,
    ).toBeGreaterThan(1);
  });
});
