import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { avaliarHistoricoEstoqueV2 } from '../cutover/guardas';
import { BatchWriter, type ChangeSink, type MigrationContext } from '../runner';
import { PAGE_SIZE, run } from './migrate';
import { CAMPOS_DO_ESTOQUE_PAI, MOTIVO_SEM_CHAVES } from './transform';

/**
 * The `historicoEstoque` walk, driven against a fake Firestore.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module
 * cannot see: that the walk FETCHES the parent estoque a non-canonical row needs
 * (once, masked, never for a row decided without it), that each writable row
 * gets exactly one update carrying the planned patch, that the next page's read
 * is issued BEFORE the current page is processed (the prefetch), and that a
 * failure — of a prefetched read or of a commit — still fails the run.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

type Dados = Record<string, unknown>;

interface Mundo {
  /** full document path → stored data, for the `historicoEstoque` rows. */
  linhas: Record<string, unknown>;
  /** estoque document path → stored data (absent = the estoque does not exist). */
  estoques?: Record<string, Dados>;
  /** Make the n-th page read (0-based) reject with this error. */
  falhaNaLeitura?: { indice: number; erro: Error };
  /** Make every batch commit reject with this error. */
  falhaNoCommit?: Error;
}

interface Registro {
  eventos: string[];
  updates: Array<{ path: string; data: Dados }>;
  commits: number;
  getAlls: Array<{ paths: string[]; fieldMask: unknown }>;
}

function fakeDb(mundo: Mundo): { db: Firestore; reg: Registro } {
  const reg: Registro = { eventos: [], updates: [], commits: 0, getAlls: [] };
  const caminhos = Object.keys(mundo.linhas).sort();
  let leituras = 0;

  const snapDe = (path: string) => ({ ref: { path }, data: () => mundo.linhas[path] });

  const consulta = (limite: number, depoisDe: string | null): Dados => ({
    orderBy: () => consulta(limite, depoisDe),
    limit: (n: number) => consulta(n, depoisDe),
    startAfter: (snap: { ref: { path: string } }) => consulta(limite, snap.ref.path),
    get: () => {
      const indice = leituras;
      leituras += 1;
      reg.eventos.push(`get:${indice}`);
      if (mundo.falhaNaLeitura?.indice === indice) return Promise.reject(mundo.falhaNaLeitura.erro);
      const docs = caminhos
        .filter((p) => depoisDe == null || p > depoisDe)
        .slice(0, limite)
        .map(snapDe);
      return Promise.resolve({ empty: docs.length === 0, size: docs.length, docs });
    },
  });

  const db = {
    collectionGroup: (nome: string) => {
      expect(nome).toBe('historicoEstoque');
      return consulta(Number.POSITIVE_INFINITY, null);
    },
    doc: (path: string) => ({ path }),
    getAll: (...args: unknown[]) => {
      const opcoes = args.pop() as { fieldMask: string[] };
      const refs = args as Array<{ path: string }>;
      reg.eventos.push('getAll');
      reg.getAlls.push({ paths: refs.map((r) => r.path), fieldMask: opcoes.fieldMask });
      return Promise.resolve(
        refs.map((r) => {
          const data = mundo.estoques?.[r.path];
          const mascarado =
            data === undefined
              ? undefined
              : Object.fromEntries(
                  opcoes.fieldMask.filter((k) => k in data).map((k) => [k, data[k]]),
                );
          return { ref: { path: r.path }, exists: data !== undefined, data: () => mascarado };
        }),
      );
    },
    batch: () => {
      const pendentes: Array<{ path: string; data: Dados }> = [];
      return {
        update: (ref: { path: string }, data: Dados) => {
          reg.eventos.push(`update:${ref.path}`);
          pendentes.push({ path: ref.path, data });
        },
        commit: () => {
          reg.eventos.push('commit');
          if (mundo.falhaNoCommit) return Promise.reject(mundo.falhaNoCommit);
          reg.commits += 1;
          reg.updates.push(...pendentes);
          return Promise.resolve([]);
        },
      };
    },
  };
  return { db: db as unknown as Firestore, reg };
}

interface Saida {
  ctx: MigrationContext;
  writer: BatchWriter;
  skips: Array<{ path: string; field: string; reason: string }>;
  changes: Array<{ path: string; field: string; to: unknown }>;
}

function contexto(
  db: Firestore,
  opcoes: { apply: boolean; reportOnly?: boolean; maxOps?: number },
): Saida {
  const skips: Saida['skips'] = [];
  const changes: Saida['changes'] = [];
  const sink = {
    change: (path: string, field: string, _from: unknown, to: unknown) =>
      void changes.push({ path, field, to }),
    skip: (path: string, field: string, _value: unknown, reason: string) =>
      void skips.push({ path, field, reason }),
  } as unknown as ChangeSink;
  const writer = new BatchWriter(db, opcoes.apply, opcoes.maxOps);
  const ctx: MigrationContext = {
    db,
    apply: opcoes.apply,
    reportOnly: opcoes.reportOnly ?? false,
    sink,
    writer,
    args: {
      projectId: 'demo',
      apply: opcoes.apply,
      reportOnly: opcoes.reportOnly ?? false,
      targets: [],
    },
  };
  return { ctx, writer, skips, changes };
}

/** What `runMigration` does around the body: run, then flush the pending batch. */
async function rodar(s: Saida): Promise<void> {
  await run(s.ctx);
  await s.writer.flush();
}

const CANON = 'produtos/P1/estoques/est-P1-D1';
const AUTO = 'produtos/P2/estoques/autoIdQ7';
const ORFAO = 'produtos/P3/estoques/autoIdApagado';
const AUTO_MIGRADO = 'produtos/P4/estoques/autoIdJaV2';

const mundoMisto = (): Mundo => ({
  linhas: {
    [`${CANON}/historicoEstoque/a`]: { quantidade: -1 },
    [`${AUTO}/historicoEstoque/b`]: { quantidade: 4, quantidadeDepois: 9 },
    [`${AUTO}/historicoEstoque/c`]: { ehBalanco: true, quantidade: 9 },
    [`${ORFAO}/historicoEstoque/d`]: { quantidade: 2 },
    [`${AUTO_MIGRADO}/historicoEstoque/e`]: { movimento: 5 },
    [`${CANON}/historicoEstoque/f`]: 42,
  },
  estoques: {
    [AUTO]: { parentId: 'P2', depositoOuterRef: 'depositos/D7', quantidade: 9, outro: 'x' },
    [AUTO_MIGRADO]: { parentId: 'P4', depositoOuterRef: 'documents/depositos/D4' },
  },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('historico-estoque-v2 walk — auto-id estoques', () => {
  it('writes every convertible row once, auto-id rows with keys from the parent estoque', async () => {
    const { db, reg } = fakeDb(mundoMisto());
    const s = contexto(db, { apply: true });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(s);

    // Key order: P1 (canonical) before P2 (auto-id).
    expect(reg.updates).toEqual([
      {
        path: `${CANON}/historicoEstoque/a`,
        data: {
          parentId: 'P1',
          depositoOuterRef: 'documents/depositos/D1',
          saldo: null,
          saldoReservada: null,
          movimento: -1,
          movimentoReservada: 0,
        },
      },
      {
        path: `${AUTO}/historicoEstoque/b`,
        data: {
          parentId: 'P2',
          depositoOuterRef: 'documents/depositos/D7',
          saldo: 9,
          saldoReservada: null,
          movimento: 4,
          movimentoReservada: 0,
        },
      },
      {
        // The legacy balanço under the auto-id estoque: keys present, movimento
        // ABSENT — the sweep's fail-open counter now sees it.
        path: `${AUTO}/historicoEstoque/c`,
        data: {
          parentId: 'P2',
          depositoOuterRef: 'documents/depositos/D7',
          saldo: 9,
          saldoReservada: null,
        },
      },
    ]);
    // The orphan (deleted estoque) is reported under its own verdict, unwritten.
    expect(s.skips).toContainEqual({
      path: `${ORFAO}/historicoEstoque/d`,
      field: 'depositoOuterRef',
      reason: MOTIVO_SEM_CHAVES.estoqueAusente,
    });
    expect(s.skips).toContainEqual({
      path: `${CANON}/historicoEstoque/f`,
      field: 'movimento',
      reason: 'linha sem shape reconhecível',
    });
  });

  it('point-reads ONLY the parents a writable non-canonical row needs, in one masked getAll', async () => {
    const { db, reg } = fakeDb(mundoMisto());
    const s = contexto(db, { apply: true });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(s);

    // Not CANON (the path answers), not AUTO_MIGRADO (already v2), AUTO once
    // although two rows live under it.
    expect(reg.getAlls).toEqual([{ paths: [AUTO, ORFAO], fieldMask: [...CAMPOS_DO_ESTOQUE_PAI] }]);
  });

  it('dry-run: the same decisions and log, zero writes', async () => {
    const { db, reg } = fakeDb(mundoMisto());
    const s = contexto(db, { apply: false });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(s);

    expect(reg.updates).toEqual([]);
    expect(reg.commits).toBe(0);
    expect(reg.eventos.filter((e) => e.startsWith('update:') || e === 'commit')).toEqual([]);
    expect(s.changes.filter((c) => c.field === 'depositoOuterRef')).toEqual([
      {
        path: `${CANON}/historicoEstoque/a`,
        field: 'depositoOuterRef',
        to: 'documents/depositos/D1',
      },
      {
        path: `${AUTO}/historicoEstoque/b`,
        field: 'depositoOuterRef',
        to: 'documents/depositos/D7',
      },
      {
        path: `${AUTO}/historicoEstoque/c`,
        field: 'depositoOuterRef',
        to: 'documents/depositos/D7',
      },
    ]);
  });

  it('--report-only tallies sem-chaves apart from sem-dados, with its motivo, and writes nothing', async () => {
    const { db, reg } = fakeDb(mundoMisto());
    const s = contexto(db, { apply: false, reportOnly: true });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(s);

    const texto = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(texto).toMatch(/sem-chaves\s+1\b/);
    expect(texto).toMatch(/sem-dados\s+1\b/);
    expect(texto).toMatch(/movimento-desconhecido\s+1\b/);
    expect(texto).toContain('motivos de "sem-chaves"');
    expect(texto).toContain(MOTIVO_SEM_CHAVES.estoqueAusente);
    expect(reg.updates).toEqual([]);
    expect(s.changes).toEqual([]);
    expect(s.skips).toEqual([]);
  });

  /**
   * The cutover's convergence check (#2380 review). A balanço with no
   * recoverable delta is written WITHOUT `movimento` on purpose, so it
   * re-plans on every later run: a dry-run never reads 0 after a correct
   * apply. `--report-only` with `migrado` at 0 is the check that converges.
   */
  it('after an apply the dry-run still plans the unknown balanço; the report-only check passes', async () => {
    const mundo = mundoMisto();
    const primeiro = fakeDb(mundo);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await rodar(contexto(primeiro.db, { apply: true }));
    const aplicado: Mundo = { ...mundo, linhas: { ...mundo.linhas } };
    for (const { path, data } of primeiro.reg.updates) {
      aplicado.linhas[path] = { ...(aplicado.linhas[path] as Dados), ...data };
    }

    const seco = contexto(fakeDb(aplicado).db, { apply: false });
    await rodar(seco);
    expect(new Set(seco.changes.map((c) => c.path))).toEqual(
      new Set([`${AUTO}/historicoEstoque/c`]),
    );

    const relatorio = async (m: Mundo): Promise<string> => {
      // spyOn on a spied method returns the same spy: drop the earlier calls.
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      log.mockClear();
      await rodar(contexto(fakeDb(m).db, { apply: false, reportOnly: true }));
      return log.mock.calls.map((c) => String(c[0])).join('\n');
    };
    const saida = (texto: string) => ({
      codigo: 0,
      texto,
      logJsonl: null,
      duracaoMs: 1,
      estourouTempo: false,
    });
    const depois = avaliarHistoricoEstoqueV2()(saida(await relatorio(aplicado)));
    expect(depois.estado).toBe('aviso');
    expect(depois.motivo).toContain('movimento-desconhecido=1');
    // Before the apply, the same check fails: rows are still convertible.
    const antes = avaliarHistoricoEstoqueV2()(saida(await relatorio(mundoMisto())));
    expect(antes.estado).toBe('falhou');
    expect(antes.motivo).toContain('2 linha(s) ainda conversíveis');
  });

  it('reads a parent estoque ONCE even when its rows straddle a page boundary', async () => {
    const linhas: Record<string, unknown> = {};
    for (let i = 0; i < PAGE_SIZE + 5; i += 1) {
      linhas[`${AUTO}/historicoEstoque/r${String(i).padStart(4, '0')}`] = { quantidade: 1 };
    }
    const { db, reg } = fakeDb({ linhas, estoques: mundoMisto().estoques });
    const s = contexto(db, { apply: true });
    await rodar(s);

    expect(reg.getAlls).toEqual([{ paths: [AUTO], fieldMask: [...CAMPOS_DO_ESTOQUE_PAI] }]);
    expect(reg.updates).toHaveLength(PAGE_SIZE + 5);
  });
});

describe('historico-estoque-v2 walk — prefetch', () => {
  const canonicas = (n: number): Record<string, unknown> => {
    const linhas: Record<string, unknown> = {};
    for (let i = 0; i < n; i += 1) {
      linhas[`${CANON}/historicoEstoque/r${String(i).padStart(5, '0')}`] = { quantidade: 1 };
    }
    return linhas;
  };

  it('issues page k+1’s read before processing page k, and still writes every row exactly once', async () => {
    const total = 2 * PAGE_SIZE + 50;
    const { db, reg } = fakeDb({ linhas: canonicas(total) });
    const s = contexto(db, { apply: true });
    await rodar(s);

    const primeiroUpdate = reg.eventos.findIndex((e) => e.startsWith('update:'));
    expect(reg.eventos.indexOf('get:1')).toBeGreaterThan(-1);
    expect(reg.eventos.indexOf('get:1')).toBeLessThan(primeiroUpdate);
    // Page 2 is short, so no fourth read is issued.
    expect(reg.eventos.filter((e) => e.startsWith('get:'))).toEqual(['get:0', 'get:1', 'get:2']);
    const escritos = reg.updates.map((u) => u.path);
    expect(escritos).toHaveLength(total);
    expect(new Set(escritos).size).toBe(total);
  });

  it('a failed PREFETCHED read fails the run after the pages before it were processed', async () => {
    const erro = new Error('leitura da página 1');
    const { db, reg } = fakeDb({
      linhas: canonicas(PAGE_SIZE + 10),
      falhaNaLeitura: { indice: 1, erro },
    });
    const s = contexto(db, { apply: true, maxOps: PAGE_SIZE });
    await expect(rodar(s)).rejects.toBe(erro);
    // Page 0 was processed and committed in full before the failure surfaced.
    expect(reg.updates).toHaveLength(PAGE_SIZE);
  });

  it('a failed commit fails the run even while a (failing) prefetch is in flight — no unhandled rejection', async () => {
    // vitest fails the file on an unhandled rejection, so the rejected page-1
    // read below must stay HANDLED while the commit error propagates.
    const erroCommit = new Error('commit');
    const { db } = fakeDb({
      linhas: canonicas(PAGE_SIZE + 10),
      falhaNaLeitura: { indice: 1, erro: new Error('leitura') },
      falhaNoCommit: erroCommit,
    });
    const s = contexto(db, { apply: true, maxOps: 2 });
    await expect(rodar(s)).rejects.toBe(erroCommit);
    await new Promise((r) => setTimeout(r, 0));
  });
});
