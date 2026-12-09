import { FieldPath } from 'firebase-admin/firestore';
import { ESTADO_FRETE, MODALIDADE_FRETE } from '@delfrance/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationArgError, type MigrationContext } from '../runner';
import { NOME_DA_AUDITORIA, PROJECAO, fontesSelecionadas, run } from './audit';

/**
 * The walks, driven against a fake Firestore.
 *
 * `predicate.test.ts` covers the buckets; this covers what the pure module
 * cannot see: `--apply` is refused, nothing is written, each source is the
 * unfiltered `orderBy(documentId())` walk on its declared key index (#1895) —
 * `pedidos` as a collection, `checkout` / `incidentes` as GROUPS — projected to
 * the one field that holds the block, and a same-named group outside
 * `pedidos/` is skipped rather than counted.
 *
 * Importing `audit.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface FakeDoc {
  path: string;
  data: Record<string, unknown>;
}

interface Registro {
  kind: 'change' | 'skip';
  path: string;
  field: string;
  to?: unknown;
}

interface Leitura {
  alvo: string;
  grupo: boolean;
  orderBy: unknown[];
  limit: number | null;
  select: readonly string[] | null;
}

/**
 * `collection(id)` reads docs whose path is `id/<doc>`; `collectionGroup(id)`
 * reads docs whose second-to-last segment is `id`. `select(...)` really
 * PROJECTS — a field outside it is absent from `data()` — and `omitir` strips a
 * selected field anyway, to prove each projected field is load-bearing. No
 * write method exists: a `set` / `update` / `batch` would throw a TypeError.
 */
function fakeDb(docs: FakeDoc[], leituras: Leitura[], omitir?: string) {
  const projetar = (data: Record<string, unknown>, campos: readonly string[] | null) => {
    if (campos === null) return data;
    const out: Record<string, unknown> = {};
    for (const c of campos) if (c !== omitir && c in data) out[c] = data[c];
    return out;
  };

  const consulta = (alvo: string, grupo: boolean, estado: Omit<Leitura, 'alvo' | 'grupo'>) => {
    const casa = (d: FakeDoc) => {
      const partes = d.path.split('/');
      return grupo ? partes[partes.length - 2] === alvo : partes.length === 2 && partes[0] === alvo;
    };
    const snapshot = (lista: FakeDoc[]) => ({
      empty: lista.length === 0,
      size: lista.length,
      docs: lista.map((d) => ({
        id: d.path.split('/').pop(),
        ref: { path: d.path },
        data: () => projetar(d.data, estado.select),
      })),
    });
    const q: Record<string, unknown> = {
      select: (...campos: string[]) => consulta(alvo, grupo, { ...estado, select: campos }),
      orderBy: (c: unknown) =>
        consulta(alvo, grupo, { ...estado, orderBy: [...estado.orderBy, c] }),
      limit: (n: number) => consulta(alvo, grupo, { ...estado, limit: n }),
      // Small fixtures never fill a page, so paging stops after the first get.
      startAfter: () => ({ get: async () => snapshot([]) }),
      get: async () => {
        leituras.push({ alvo, grupo, ...estado });
        const lista = docs.filter(casa).sort((a, b) => a.path.localeCompare(b.path));
        return snapshot(estado.limit === null ? lista : lista.slice(0, estado.limit));
      },
    };
    return q;
  };

  const vazio = { orderBy: [], limit: null, select: null };
  return {
    collection: (id: string) => consulta(id, false, vazio),
    collectionGroup: (id: string) => consulta(id, true, vazio),
  } as unknown as MigrationContext['db'];
}

const writerProibido = new Proxy(
  {},
  {
    get(_alvo, prop) {
      throw new Error(`a auditoria tocou o writer (${String(prop)})`);
    },
  },
) as MigrationContext['writer'];

function ctx(over: {
  docs?: FakeDoc[];
  apply?: boolean;
  targets?: string[];
  leituras?: Leitura[];
  registros?: Registro[];
  omitir?: string;
}): MigrationContext {
  const registros = over.registros ?? [];
  return {
    db: fakeDb(over.docs ?? [], over.leituras ?? [], over.omitir),
    apply: over.apply ?? false,
    reportOnly: false,
    sink: {
      changes: 0,
      skips: 0,
      change: (path: string, field: string, _from: unknown, to: unknown) => {
        registros.push({ kind: 'change', path, field, to });
      },
      skip: (path: string, field: string) => {
        registros.push({ kind: 'skip', path, field });
      },
    } as unknown as MigrationContext['sink'],
    writer: writerProibido,
    args: {
      projectId: 'p',
      apply: over.apply ?? false,
      reportOnly: false,
      targets: over.targets ?? [],
    },
  };
}

const frete = (extra: Record<string, unknown> = {}) => ({ estado: ESTADO_FRETE.postado, ...extra });

/** One document per class, in each of the three sources. */
const corpus: FakeDoc[] = [
  // pedidos
  { path: 'pedidos/P1', data: { nome: 'x', freteInicial: frete() } },
  { path: 'pedidos/P2', data: { freteInicial: frete({ modalidade: null }) } },
  { path: 'pedidos/P3', data: { freteInicial: frete({ modalidade: MODALIDADE_FRETE.cif }) } },
  { path: 'pedidos/P4', data: { freteInicial: null } },
  { path: 'pedidos/P5', data: { freteInicial: frete({ modalidade: 0 }) } },
  { path: 'pedidos/P6', data: {} },
  // checkout — singular
  { path: 'pedidos/P1/checkout/C1', data: { freteNoMomentoDoCheckout: frete() } },
  {
    path: 'pedidos/P1/checkout/C2',
    data: { freteNoMomentoDoCheckout: frete({ modalidade: MODALIDADE_FRETE.fob }) },
  },
  // a same-named group under another parent — not ours
  { path: 'outra/X/checkout/C9', data: { freteNoMomentoDoCheckout: frete() } },
  // a `checkouts` (plural) doc: the issue's wrong name — must NOT be walked
  { path: 'pedidos/P1/checkouts/Z', data: { freteNoMomentoDoCheckout: frete() } },
  // incidentes — block at resolucao.frete
  { path: 'pedidos/P2/incidentes/I1', data: { resolucao: { frete: frete({ modalidade: '' }) } } },
  { path: 'pedidos/P2/incidentes/I2', data: { resolucao: null, frete: frete() } },
];

let saida: string[] = [];
beforeEach(() => {
  saida = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    saida.push(args.map(String).join(' '));
  });
});

describe('frete-modalidade — the --apply promise', () => {
  it('⚠️ REJECTS --apply instead of silently ignoring it, and says why', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(MigrationArgError);
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/read-only AUDIT \(#1165\)/);
  });

  it('logs under the audit name', () => {
    expect(NOME_DA_AUDITORIA).toBe('frete-modalidade');
  });
});

describe('frete-modalidade — the walks', () => {
  it('one JSONL row per finding, bucket in `field`, nothing for valid / absent blocks', async () => {
    const registros: Registro[] = [];
    const summary = await run(ctx({ docs: corpus, registros }));

    expect(registros.filter((r) => r.kind === 'change').map((r) => [r.path, r.field])).toEqual([
      ['pedidos/P1', 'modalidade-ausente'],
      ['pedidos/P2', 'modalidade-invalida'],
      ['pedidos/P5', 'modalidade-invalida'],
      ['pedidos/P1/checkout/C1', 'modalidade-ausente'],
      ['pedidos/P2/incidentes/I1', 'modalidade-invalida'],
    ]);
    // 6 pedidos + 3 checkout docs (one out of scope) + 2 incidentes; the plural
    // `checkouts` doc is never read.
    expect(summary).toEqual({ docsScanned: 11, docsChanged: 5 });
  });

  it('the row carries the stored value and its type — a null and a 0 stay distinct', async () => {
    const registros: Registro[] = [];
    await run(ctx({ docs: corpus, registros }));
    const linha = (path: string) => registros.find((r) => r.path === path)?.to;
    expect(linha('pedidos/P2')).toMatchObject({ valorArmazenado: null, tipoDoValor: 'null' });
    expect(linha('pedidos/P5')).toMatchObject({ valorArmazenado: 0, tipoDoValor: 'number' });
    expect(linha('pedidos/P1')).toMatchObject({ tipoDoValor: 'ausente', pedidoId: 'P1' });
    expect(linha('pedidos/P2/incidentes/I1')).toMatchObject({
      fonte: 'resolucao.frete',
      pedidoId: 'P2',
      valorArmazenado: '',
    });
  });

  it('a same-named group outside pedidos/ is skipped, not counted', async () => {
    const registros: Registro[] = [];
    await run(ctx({ docs: corpus, registros }));
    expect(registros.filter((r) => r.kind === 'skip').map((r) => r.path)).toEqual([
      'outra/X/checkout/C9',
    ]);
    expect(saida.join('\n')).toContain('foraDoEscopo=1');
  });

  it('a top-level `frete` on an incidente is not the block', async () => {
    const registros: Registro[] = [];
    await run(ctx({ docs: corpus, registros }));
    expect(registros.some((r) => r.path === 'pedidos/P2/incidentes/I2')).toBe(false);
  });

  it('each source is a key walk on its declared index, projected to one field', async () => {
    const leituras: Leitura[] = [];
    await run(ctx({ docs: corpus, leituras }));
    expect(leituras.map((l) => [l.alvo, l.grupo, l.select])).toEqual([
      ['pedidos', false, ['freteInicial']],
      ['checkout', true, ['freteNoMomentoDoCheckout']],
      ['incidentes', true, ['resolucao']],
    ]);
    for (const l of leituras) {
      expect(l.orderBy).toEqual([FieldPath.documentId()]);
      expect(l.limit).toBe(300);
    }
  });

  it('prints both buckets per source, the expected zero, and that it wrote nothing', async () => {
    await run(ctx({ docs: corpus }));
    const texto = saida.join('\n');
    expect(texto).toContain('pedidos/{id}.freteInicial: 6 doc(s), 4 bloco(s)');
    expect(texto).toContain('balde 1 — modalidade AUSENTE: 1');
    expect(texto).toContain("modalidade INVÁLIDA (null, '', número, fora do enum): 2");
    expect(texto).toContain("válidos por valor: '0'=1");
    expect(texto).toContain('esperado: ZERO');
    expect(texto).toContain('somente leitura');
  });
});

describe('frete-modalidade — --target', () => {
  it('walks only the named sources', async () => {
    const leituras: Leitura[] = [];
    await run(ctx({ docs: corpus, leituras, targets: ['incidentes'] }));
    expect(leituras.map((l) => l.alvo)).toEqual(['incidentes']);
  });

  it("refuses an unknown name — 'checkouts' (the issue's plural) included", () => {
    expect(() => fontesSelecionadas(['checkouts'])).toThrow(MigrationArgError);
    expect(() => fontesSelecionadas(['pedidos', 'frete'])).toThrow(/frete/);
  });
});

describe('frete-modalidade — every projected field is load-bearing', () => {
  it.each(Object.entries(PROJECAO))(
    'leaving %s.%s out of the projection changes the rows',
    async (_colecao, campo) => {
      const completo: Registro[] = [];
      await run(ctx({ docs: corpus, registros: completo }));
      const sem: Registro[] = [];
      await run(ctx({ docs: corpus, registros: sem, omitir: campo }));
      expect(sem).not.toEqual(completo);
    },
  );
});
