import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationArgError, type MigrationContext } from '../runner';
import { LEITURAS_EM_PARALELO, run } from './audit';

/**
 * The README promises `--apply` is REJECTED rather than ignored. That promise is
 * the only thing standing between this report and a bulk write over real stock
 * counters, so it is asserted rather than assumed.
 *
 * Importing `audit.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here, so
 * `runMigration` does not fire.
 */
function ctx(over: Partial<MigrationContext> = {}): MigrationContext {
  return {
    // Never reached — the guard throws before any Firestore access, which is
    // precisely the property under test.
    db: null as unknown as MigrationContext['db'],
    apply: false,
    reportOnly: false,
    sink: null as unknown as MigrationContext['sink'],
    writer: null as unknown as MigrationContext['writer'],
    args: { projectId: 'p', apply: false, reportOnly: false, targets: [] },
    ...over,
  };
}

describe('estoque-reservada-negativa audit', () => {
  it('⚠️ REJECTS --apply instead of silently ignoring it', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(MigrationArgError);
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/AUDIT, not a migration/);
  });

  it('says WHY, naming rule 8 — so nobody assumes the flag just needs a retry', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/cutover window/);
  });
});

/* -------------------------------------------------------------------------- */
/*                 The two walk shapes, against a fake Firestore              */
/* -------------------------------------------------------------------------- */

interface FakeEstoque {
  id: string;
  data: Record<string, unknown>;
}

interface FakeProduto {
  id: string;
  estoques: FakeEstoque[];
  /** How long this produto's `estoques` read takes, in ms. */
  atraso?: number;
  /** This produto's `estoques` read rejects with this error. */
  falha?: Error;
}

interface Registro {
  path: string;
  field: string;
  from: unknown;
}

/** What the fake observed about the per-produto `estoques` reads. */
interface Medidas {
  emVoo: number;
  maxEmVoo: number;
  /** Produto ids whose `estoques` read RESOLVED, in completion order. */
  concluidas: string[];
}

class FalhaDeLeitura extends Error {}

const esperar = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

interface Snap {
  id: string;
  ref: { path: string };
}

/**
 * Enough of the Admin SDK for both walks: `collection('produtos')` and
 * `collectionGroup('estoques')` paged by `orderBy(documentId()).limit()
 * .startAfter(snap)`, each produto's `ref.collection('estoques').get()` (timed,
 * so completion order can be inverted and concurrency counted), and each
 * estoque's `ref.collection('historicoEstoque').get()` (always empty here, which
 * is the `sem-historico` kind). It has NO write method at all.
 */
function fakeDb(
  produtos: FakeProduto[],
  medidas: Medidas,
  soltarLeitura?: (produtoId: string) => Promise<void>,
): MigrationContext['db'] {
  const estoqueSnap = (produtoId: string, e: FakeEstoque) => ({
    id: e.id,
    ref: {
      path: `produtos/${produtoId}/estoques/${e.id}`,
      collection: (nome: string) => {
        if (nome !== 'historicoEstoque') throw new Error(`fake: subcoleção ${nome}`);
        return { get: async () => ({ empty: true, size: 0, docs: [] }) };
      },
    },
    data: () => e.data,
  });

  const produtoSnap = (p: FakeProduto) => ({
    id: p.id,
    ref: {
      path: `produtos/${p.id}`,
      collection: (nome: string) => {
        if (nome !== 'estoques') throw new Error(`fake: subcoleção ${nome}`);
        return {
          get: async () => {
            medidas.emVoo += 1;
            medidas.maxEmVoo = Math.max(medidas.maxEmVoo, medidas.emVoo);
            try {
              await (soltarLeitura ? soltarLeitura(p.id) : esperar(p.atraso ?? 0));
              if (p.falha) throw p.falha;
              medidas.concluidas.push(p.id);
              const docs = [...p.estoques]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((e) => estoqueSnap(p.id, e));
              return { empty: docs.length === 0, size: docs.length, docs };
            } finally {
              medidas.emVoo -= 1;
            }
          },
        };
      },
    },
    data: () => ({}),
  });

  const paginada = (todos: Snap[]) => {
    const consulta = (limite: number | null, depoisDe: string | null): Record<string, unknown> => ({
      orderBy: () => consulta(limite, depoisDe),
      limit: (n: number) => consulta(n, depoisDe),
      startAfter: (cursor: Snap) => consulta(limite, cursor.ref.path),
      get: async () => {
        let docs = [...todos].sort((a, b) => a.ref.path.localeCompare(b.ref.path));
        if (depoisDe !== null) docs = docs.filter((d) => d.ref.path > depoisDe);
        if (limite !== null) docs = docs.slice(0, limite);
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    });
    return consulta(null, null);
  };

  return {
    collection: (path: string) => {
      if (path !== 'produtos') throw new Error(`fake: coleção ${path}`);
      return paginada(produtos.map(produtoSnap));
    },
    collectionGroup: (grupo: string) => {
      if (grupo !== 'estoques') throw new Error(`fake: grupo ${grupo}`);
      return paginada(produtos.flatMap((p) => p.estoques.map((e) => estoqueSnap(p.id, e))));
    },
  } as unknown as MigrationContext['db'];
}

function ctxWalk(
  produtos: FakeProduto[],
  targets: string[],
  soltarLeitura?: (produtoId: string) => Promise<void>,
): { c: MigrationContext; registros: Registro[]; medidas: Medidas } {
  const registros: Registro[] = [];
  const medidas: Medidas = { emVoo: 0, maxEmVoo: 0, concluidas: [] };
  const c: MigrationContext = {
    db: fakeDb(produtos, medidas, soltarLeitura),
    apply: false,
    reportOnly: false,
    sink: {
      changes: 0,
      skips: 0,
      change: (path: string, field: string, from: unknown) => {
        registros.push({ path, field, from });
      },
      skip: () => {},
    } as unknown as MigrationContext['sink'],
    writer: new Proxy(
      {},
      {
        get(_alvo, prop) {
          throw new Error(`a auditoria tocou o writer (${String(prop)})`);
        },
      },
    ) as MigrationContext['writer'],
    args: { projectId: 'p', apply: false, reportOnly: false, targets },
  };
  return { c, registros, medidas };
}

const id = (i: number): string => `P${String(i).padStart(4, '0')}`;

/** A negative reservation (flagged) or a healthy one (not), per depósito. */
const estoque = (dep: string, reservada: number): FakeEstoque => ({
  id: `est-${dep}`,
  data: {
    parentId: null,
    depositoOuterRef: `documents/depositos/${dep}`,
    quantidade: 8,
    quantidadeReservada: reservada,
    ultimaModificacao: 1_700_000_000_000,
  },
});

/**
 * `n` produtos whose reads finish in REVERSE input order (the first is the
 * slowest), so an implementation that yields in completion order would emit the
 * rows backwards. Every third produto has no estoque; the rest hold one healthy
 * and one or two negative estoques.
 */
function catalogo(n: number, atrasoMax = n): FakeProduto[] {
  return Array.from({ length: n }, (_, i) => ({
    id: id(i),
    atraso: Math.max(0, atrasoMax - i),
    estoques:
      i % 3 === 0
        ? []
        : [estoque('dep1', -(i + 1)), estoque('dep2', 5), ...(i % 2 ? [estoque('dep3', -1)] : [])],
  }));
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Settles the `estoques` reads in a FIXED out-of-order sequence, with no clock: every read parks
 * until the pool is saturated (every read that can still be in flight is parked), and then the one
 * LATEST in `corpus` order is released. The first produto therefore always finishes last.
 *
 * ⚠️ Not staggered `setTimeout`s: those made the order a function of the runner's load, and one
 * event-loop stall let the first produto's timer fall due with the rest and settle first — `CI test`
 * red on an unchanged suite (2026-12-02). The same fix as #2273 (`produto-sem-variacoes`, #2266).
 */
function liberarDoFimParaOInicio(corpus: readonly string[]): (produtoId: string) => Promise<void> {
  const parados: Array<{ ordem: number; soltar: () => void }> = [];
  let soltos = 0;
  const soltarSeSaturado = () => {
    while (
      parados.length > 0 &&
      parados.length === Math.min(LEITURAS_EM_PARALELO, corpus.length - soltos)
    ) {
      parados.sort((a, b) => a.ordem - b.ordem);
      soltos += 1;
      // Resolve on a fresh microtask: a read released from inside its OWN arrival is not awaited
      // yet, so resolving it inline would queue its continuation AFTER every later release.
      queueMicrotask(parados.pop()!.soltar);
    }
  };
  return (produtoId) =>
    new Promise<void>((soltar, recusar) => {
      const ordem = corpus.indexOf(produtoId);
      // An unexpected read would leave the pool short of saturation forever: fail it loudly
      // instead of hanging until the test times out.
      if (ordem < 0) {
        recusar(new RangeError(`estoques read outside the corpus: ${produtoId}`));
        return;
      }
      parados.push({ ordem, soltar });
      soltarSeSaturado();
    });
}

describe('estoque-reservada-negativa — the --target produtos fallback (finding #16)', () => {
  it('reports the SAME rows in the SAME order as the default collection-group walk', async () => {
    const produtos = catalogo(40);
    const padrao = ctxWalk(produtos, []);
    const fallback = ctxWalk(
      produtos,
      ['produtos'],
      liberarDoFimParaOInicio(produtos.map((p) => p.id)),
    );

    const resumoPadrao = await run(padrao.c);
    const resumoFallback = await run(fallback.c);

    // Not vacuous: the fixture really flags rows, across many produtos, and
    // skips the healthy `dep2` estoque in each.
    expect(padrao.registros.length).toBeGreaterThan(30);
    expect(padrao.registros.some((r) => r.path.endsWith('est-dep2'))).toBe(false);
    expect(fallback.registros).toEqual(padrao.registros);
    expect(resumoFallback).toEqual(resumoPadrao);
    // Produto order, even though the reads COMPLETED out of order — every one of them, the first
    // produto last, and the last one (which only starts once a slot frees) ahead of it.
    expect(fallback.medidas.concluidas).toHaveLength(produtos.length);
    expect(fallback.medidas.concluidas[0]).not.toBe(id(0));
    expect(fallback.medidas.concluidas.at(-1)).toBe(id(0));
    expect(fallback.medidas.concluidas.indexOf(id(39))).toBeLessThan(
      fallback.medidas.concluidas.indexOf(id(0)),
    );
    const paths = fallback.registros.map((r) => r.path);
    expect(paths).toEqual([...paths].sort());
  });

  it('runs the per-produto reads concurrently, never more than LEITURAS_EM_PARALELO at once', async () => {
    const { c, medidas } = ctxWalk(catalogo(60, 30), ['produtos']);
    await run(c);
    expect(LEITURAS_EM_PARALELO).toBe(16);
    // Both halves: it IS concurrent (a sequential loop would show 1) and bounded.
    expect(medidas.maxEmVoo).toBe(LEITURAS_EM_PARALELO);
  });

  it('pages produtos past PAGE_SIZE and reports produtos on both sides of the cursor', async () => {
    const produtos: FakeProduto[] = Array.from({ length: 305 }, (_, i) => ({
      id: id(i),
      estoques: i === 1 || i === 302 ? [estoque('dep1', -3)] : [],
    }));
    const { c, registros } = ctxWalk(produtos, ['produtos']);
    const resumo = await run(c);
    expect(registros.map((r) => r.path)).toEqual([
      `produtos/${id(1)}/estoques/est-dep1`,
      `produtos/${id(302)}/estoques/est-dep1`,
    ]);
    expect(resumo).toEqual({ docsScanned: 2, docsChanged: 2 });
  });

  it('on a failed read, reports only the produtos BEFORE it and rethrows the same error', async () => {
    const erro = new FalhaDeLeitura('estoques read failed');
    const produtos: FakeProduto[] = [
      { id: id(0), atraso: 5, estoques: [estoque('dep1', -1)] },
      { id: id(1), atraso: 5, estoques: [estoque('dep1', -2)] },
      { id: id(2), atraso: 20, estoques: [estoque('dep1', -3)], falha: erro },
      // Finishes FIRST, before the failure settles — a completion-order yield
      // would report it; a sequential walk never got this far.
      { id: id(3), atraso: 0, estoques: [estoque('dep1', -4)] },
    ];
    const { c, registros, medidas } = ctxWalk(produtos, ['produtos']);

    await expect(run(c)).rejects.toBe(erro);
    expect(medidas.concluidas).toContain(id(3));
    expect(registros.map((r) => r.path)).toEqual([
      `produtos/${id(0)}/estoques/est-dep1`,
      `produtos/${id(1)}/estoques/est-dep1`,
    ]);
  });
});
