import { FieldPath } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MigrationArgError, type MigrationContext } from '../runner';
import { run } from './audit';
import { CAMPOS_LIDOS } from './predicate';

/** The I/O half: what the walk asks of Firestore, and that it cannot write. */

type Dados = Record<string, unknown>;

interface Estado {
  campos: string[];
  limite: number;
  depoisDe: string | null;
}

/**
 * Only the calls the walk makes, so any write would throw a TypeError. `select`
 * really projects: a field missing from `CAMPOS_LIDOS` never reaches the rule.
 */
function fakeDb(produtos: Record<string, Dados>, gets: Estado[]): MigrationContext['db'] {
  const consulta = (e: Estado): object => ({
    select: (...campos: string[]) => consulta({ ...e, campos }),
    orderBy: (campo: unknown) => {
      expect(campo).toEqual(FieldPath.documentId());
      return consulta(e);
    },
    limit: (limite: number) => consulta({ ...e, limite }),
    startAfter: (doc: { id: string }) => consulta({ ...e, depoisDe: doc.id }),
    get: () => {
      gets.push(e);
      const docs = Object.keys(produtos)
        .sort()
        .filter((id) => e.depoisDe === null || id > e.depoisDe)
        .slice(0, e.limite)
        .map((id) => ({
          id,
          data: () =>
            Object.fromEntries(
              Object.entries(produtos[id] ?? {}).filter(([campo]) => e.campos.includes(campo)),
            ),
        }));
      return Promise.resolve({ docs, size: docs.length, empty: docs.length === 0 });
    },
  });
  return {
    collection: (nome: string) => {
      expect(nome).toBe('produtos');
      return consulta({ campos: [], limite: Infinity, depoisDe: null });
    },
  } as unknown as MigrationContext['db'];
}

const writerProibido = new Proxy({} as MigrationContext['writer'], {
  get(_alvo, prop) {
    throw new Error(`the audit touched the writer (${String(prop)})`);
  },
});

function preparar(
  produtos: Record<string, Dados>,
  over: { apply?: boolean; reportOnly?: boolean },
) {
  const gets: Estado[] = [];
  const skip = vi.fn();
  const args = { projectId: 'demo', apply: false, reportOnly: false, targets: [], ...over };
  const ctx: MigrationContext = {
    db: fakeDb(produtos, gets),
    apply: args.apply,
    reportOnly: args.reportOnly,
    sink: { skip } as unknown as MigrationContext['sink'],
    writer: writerProibido,
    args,
  };
  return { ctx, gets, skip };
}

const PRODUTOS: Record<string, Dados> = {
  p: { sku: 'PAI', paiId: null, precos: { x: { valor: 2 } }, nome: 'not read' },
  v: { sku: 'VAR', paiId: 'p', precos: { x: { valor: 1 } } },
  o: { sku: 'ORFA', paiId: 'sumiu', precos: null },
};

let linhas: string[] = [];
beforeEach(() => {
  linhas = [];
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void linhas.push(String(m)));
});

describe('variacoes-preco-divergente audit', () => {
  it('refuses --apply before reading anything', async () => {
    const { ctx, gets } = preparar(PRODUTOS, { apply: true });
    await expect(run(ctx)).rejects.toThrow(MigrationArgError);
    expect(gets).toEqual([]);
  });

  it('logs one row per parent and one per orphan, reading only the listed fields', async () => {
    const { ctx, gets, skip } = preparar(PRODUTOS, {});
    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(gets.map((g) => g.campos)).toEqual([[...CAMPOS_LIDOS]]);
    expect(skip.mock.calls).toEqual([
      [
        'produtos/p',
        'precos',
        {
          sku: 'PAI',
          totalDeVariacoes: 1,
          variacoesDivergentes: 1,
          listas: ['x'],
          variacoes: [{ id: 'v', sku: 'VAR', listas: [{ lista: 'x', pai: 2, variacao: 1 }] }],
        },
        'preco-diferente-do-pai',
      ],
      ['produtos/o', 'paiId', { sku: 'ORFA', paiId: 'sumiu' }, 'pai-inexistente'],
    ]);
  });

  it('--report-only prints the counts and lists nothing', async () => {
    const { ctx, skip } = preparar(PRODUTOS, { reportOnly: true });
    await run(ctx);
    expect(skip).not.toHaveBeenCalled();
    expect(linhas.join('\n')).toContain('preço diferente do pai: 1 (1 variações)');
  });

  it('finds a parent that comes pages after its variation, reading each produto once', async () => {
    const produtos: Record<string, Dados> = {
      a: { paiId: 'zz', precos: { x: { valor: 1 } } },
      zz: { paiId: null, precos: { x: { valor: 2 } } },
    };
    for (let i = 0; i < 1200; i += 1) produtos[`m${String(i).padStart(4, '0')}`] = { paiId: null };
    const { ctx, gets, skip } = preparar(produtos, {});
    await expect(run(ctx)).resolves.toMatchObject({ docsScanned: 1202 });
    expect(gets).toHaveLength(3);
    expect(skip.mock.calls.map(([path, , , motivo]) => [path, motivo])).toEqual([
      ['produtos/zz', 'preco-diferente-do-pai'],
    ]);
  });
});
