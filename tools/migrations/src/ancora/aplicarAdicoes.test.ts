import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MigrationContext } from '../runner';
import { aplicarAdicoesNaAncora, type AdicaoNaAncora } from './aplicarAdicoes';

/**
 * The shared `--apply` leg of the anchor censuses. Both censuses also drive it end to end through
 * their own `migrate.test.ts`; this suite pins the contract on its own, with no census around it.
 */

interface Linha {
  readonly kind: 'change' | 'skip';
  readonly path: string;
  readonly field: string;
  readonly a: unknown;
  readonly b: unknown;
}

function contexto(): { ctx: MigrationContext; linhas: Linha[]; registrados: () => number } {
  const linhas: Linha[] = [];
  let registrados = 0;
  const writer = new Proxy(
    {},
    {
      get(_alvo, prop) {
        if (prop === 'registrarCommitExterno') {
          return (n = 1) => {
            registrados += n;
          };
        }
        throw new Error(`o apply tocou o writer (${String(prop)})`);
      },
    },
  ) as MigrationContext['writer'];
  return {
    linhas,
    registrados: () => registrados,
    ctx: {
      db: {} as MigrationContext['db'],
      apply: true,
      reportOnly: false,
      sink: {
        changes: 0,
        skips: 0,
        change: (path: string, field: string, from: unknown, to: unknown) =>
          linhas.push({ kind: 'change', path, field, a: from, b: to }),
        skip: (path: string, field: string, value: unknown, reason: string) =>
          linhas.push({ kind: 'skip', path, field, a: value, b: reason }),
      } as unknown as MigrationContext['sink'],
      writer,
      args: { projectId: 'p', apply: true, reportOnly: false, targets: [] },
    },
  };
}

let saida: string[] = [];
beforeEach(() => {
  saida = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    saida.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function ate(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 0));
  expect(cond()).toBe(true);
}

const NOME = 'censo-de-teste';

describe('aplicarAdicoesNaAncora', () => {
  it('logs every add in PLAN order — aplicado as a change, divergente as a skip — and counts commits', async () => {
    const plano: AdicaoNaAncora[] = [
      { produtoId: 'a', contaId: 'C1' },
      { produtoId: 'a', contaId: 'C2' },
      { produtoId: 'b', contaId: 'C1' },
    ];
    const { ctx, linhas, registrados } = contexto();
    // `b` answers first, `a` last: the log is still in plan order.
    const atraso: Record<string, number> = { a: 5, b: 0 };
    const resultado = await aplicarAdicoesNaAncora(
      ctx,
      NOME,
      plano,
      async (produtoId, contaId) => {
        await new Promise((r) => setTimeout(r, atraso[produtoId]));
        return !(produtoId === 'a' && contaId === 'C2');
      },
      8,
    );

    expect(resultado).toEqual({ adicionados: 2, divergentes: 1, produtos: 2 });
    expect(linhas).toEqual([
      { kind: 'change', path: 'produtos/a', field: 'aplicado', a: null, b: 'C1' },
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'integracoesComProduto',
        a: 'C2',
        b: 'divergente',
      },
      { kind: 'change', path: 'produtos/b', field: 'aplicado', a: null, b: 'C1' },
    ]);
    // The runner's `writes` figure must equal `adicionados=`.
    expect(registrados()).toBe(2);
    expect(saida.join('\n')).not.toContain('ABORTADO');
  });

  it('runs one produto’s contas in sequence, never two at once', async () => {
    const plano: AdicaoNaAncora[] = [
      { produtoId: 'a', contaId: 'C1' },
      { produtoId: 'a', contaId: 'C2' },
      { produtoId: 'a', contaId: 'C3' },
    ];
    let emVoo = 0;
    let maximo = 0;
    await aplicarAdicoesNaAncora(
      contexto().ctx,
      NOME,
      plano,
      async () => {
        emVoo += 1;
        maximo = Math.max(maximo, emVoo);
        await new Promise((r) => setTimeout(r, 0));
        emVoo -= 1;
        return true;
      },
      8,
    );
    expect(maximo).toBe(1);
  });

  it('holds at most `concorrencia` produtos in flight', async () => {
    const plano = Array.from({ length: 10 }, (_, i) => ({ produtoId: `p${i}`, contaId: 'C1' }));
    let emVoo = 0;
    let maximo = 0;
    await aplicarAdicoesNaAncora(
      contexto().ctx,
      NOME,
      plano,
      async () => {
        emVoo += 1;
        maximo = Math.max(maximo, emVoo);
        await new Promise((r) => setTimeout(r, 1));
        emVoo -= 1;
        return true;
      },
      3,
    );
    expect(maximo).toBe(3);
  });

  it('⛔ on the first throw: no new add starts, every started one settles and is logged, then the ORIGINAL error is rethrown', async () => {
    // `a` holds two gaps, `b` one; with two slots both start in the first round. `b` throws while
    // `a`'s first add is still in flight: `a`'s first add settles and is logged, its second never
    // starts, and `c` never starts at all.
    const plano: AdicaoNaAncora[] = [
      { produtoId: 'a', contaId: 'C1' },
      { produtoId: 'a', contaId: 'C2' },
      { produtoId: 'b', contaId: 'C1' },
      { produtoId: 'c', contaId: 'C1' },
    ];
    const erro = new Error('DEADLINE_EXCEEDED');
    const chamadas: Array<readonly [string, string]> = [];
    let rejeitou = false;
    let liberar!: () => void;
    const portao = new Promise<void>((r) => {
      liberar = r;
    });
    const { ctx, linhas, registrados } = contexto();

    const promessa = aplicarAdicoesNaAncora(
      ctx,
      NOME,
      plano,
      async (produtoId, contaId) => {
        chamadas.push([produtoId, contaId]);
        if (produtoId === 'b') {
          await Promise.resolve();
          rejeitou = true;
          throw erro;
        }
        await portao;
        return true;
      },
      2,
    );
    void promessa.then(
      () => undefined,
      () => undefined,
    );
    await ate(() => rejeitou);
    liberar();

    await expect(promessa).rejects.toBe(erro);
    expect(chamadas).toEqual([
      ['a', 'C1'],
      ['b', 'C1'],
    ]);
    expect(linhas.map((l) => [l.path, l.field, l.b])).toEqual([
      ['produtos/a', 'aplicado', 'C1'],
      ['produtos/b', 'integracoesComProduto', 'falhou'],
    ]);
    expect(registrados()).toBe(1);
    expect(saida.join('\n')).toContain(
      `[${NOME}] ABORTADO adicionados=1 divergentes=0 falharam=1 nao-tentados=2.`,
    );
  });

  it('⚠️ NEAR-MISS: a `false` is never a failure — the run continues past it', async () => {
    const plano: AdicaoNaAncora[] = [
      { produtoId: 'a', contaId: 'C1' },
      { produtoId: 'a', contaId: 'C2' },
    ];
    const chamadas: string[] = [];
    const resultado = await aplicarAdicoesNaAncora(
      contexto().ctx,
      NOME,
      plano,
      async (_produtoId, contaId) => {
        chamadas.push(contaId);
        return false;
      },
      8,
    );
    expect(chamadas).toEqual(['C1', 'C2']);
    expect(resultado).toEqual({ adicionados: 0, divergentes: 2, produtos: 0 });
    expect(saida.join('\n')).not.toContain('ABORTADO');
  });

  it('an empty plan calls nothing and logs nothing', async () => {
    const { ctx, linhas } = contexto();
    const adicionar = vi.fn(async () => true);
    await expect(aplicarAdicoesNaAncora(ctx, NOME, [], adicionar, 8)).resolves.toEqual({
      adicionados: 0,
      divergentes: 0,
      produtos: 0,
    });
    expect(adicionar).not.toHaveBeenCalled();
    expect(linhas).toEqual([]);
  });
});
