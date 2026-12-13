import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface Caminhada {
  script: string;
  collection: string;
  scope: 'COLLECTION' | 'COLLECTION_GROUP';
  parent?: string;
}
interface Selecao {
  alvos: Map<string, { collection: string }>;
  naoSondadas: Map<string, { collection: string }>;
}
interface Modulo {
  lerArgs(argv: readonly string[]): {
    erro: string | null;
    opcoes: {
      projectId: string;
      page: number;
      only: string | null;
      imprimirPlanos: boolean;
    } | null;
  };
  selecionarAlvos(walks: readonly Caminhada[], only: string | null): Selecao;
  erroDeSelecaoVazia(walks: readonly Caminhada[], only: string | null, s: Selecao): string | null;
  RECUOS_DE_LIMITE: readonly number[];
  decidirPagina(entrada: {
    limite: number;
    explicar: (limite: number) => Promise<Explicacao>;
  }): Promise<Decisao>;
}
interface Explicacao {
  plano: string | null;
  linhas: readonly unknown[];
  erro: string | null;
}
interface Tentativa {
  limite: number;
  linhas: number;
  plano: boolean;
}
type Decisao =
  | { tipo: 'recusada'; erro: string; tentativas: Tentativa[] }
  | { tipo: 'vazia'; plano: string | null; tentativas: Tentativa[] }
  | {
      tipo: 'julgavel';
      explicacao: Explicacao & { plano: string };
      limiteJulgado: number;
      linhas: readonly unknown[];
      tentativas: Tentativa[];
    }
  | { tipo: 'plano-perdido'; linhas: readonly unknown[]; tentativas: Tentativa[] };
const especificador = new URL('../scripts/check-key-walks.mjs', import.meta.url).href;
const mod = (await import(especificador)) as Modulo;
const { walks } = JSON.parse(
  readFileSync(new URL('../key-walks.json', import.meta.url), 'utf8'),
) as { walks: Caminhada[] };

describe('check-key-walks CLI selection (#56)', () => {
  it('parses the documented flags', () => {
    expect(
      mod.lerArgs(['--project', 'p', '--only', 'produtolojaintegrada', '--plans', '--page', '50'])
        .opcoes,
    ).toEqual({ projectId: 'p', page: 50, only: 'produtolojaintegrada', imprimirPlanos: true });
    expect(mod.lerArgs(['--project', 'p']).opcoes).toEqual({
      projectId: 'p',
      page: 300,
      only: null,
      imprimirPlanos: false,
    });
  });
  it.each([
    [[]],
    [['--project', 'p', '--only', '--plans']],
    [['--project', 'p', '--only']],
    [['--project', 'p', '--plan']],
    [['--project', 'p', '--only=x']],
    [['--project', 'p', 'extra']],
    [['--project', 'p', '--page', '0']],
    [['--project', 'p', '--only', 'a', '--only', 'b']],
  ])('rejects %j', (argv) => {
    const r = mod.lerArgs(argv);
    expect(r.opcoes).toBeNull();
    expect(r.erro).toEqual(expect.any(String));
  });
  it('a known name selects only its rows', () => {
    const s = mod.selecionarAlvos(walks, 'produtolojaintegrada');
    expect(s.alvos.size).toBeGreaterThan(0);
    for (const a of s.alvos.values()) expect(a.collection).toBe('produtolojaintegrada');
    expect(mod.erroDeSelecaoVazia(walks, 'produtolojaintegrada', s)).toBeNull();
  });
  it('a parent-only name selects a NOT PROBED row and is not an error', () => {
    const linha = walks.find((w) => w.parent != null)!;
    const s = mod.selecionarAlvos(walks, linha.collection);
    expect(s.naoSondadas.size).toBeGreaterThan(0);
    expect(mod.erroDeSelecaoVazia(walks, linha.collection, s)).toBeNull();
  });
  it.each(['produtoLojaIntegrada', 'produtolojaintegrad', ' produtolojaintegrada', '--plans'])(
    'near-miss %j selects nothing and is an error',
    (nome) => {
      const s = mod.selecionarAlvos(walks, nome);
      expect(s.alvos.size + s.naoSondadas.size).toBe(0);
      expect(mod.erroDeSelecaoVazia(walks, nome, s)).toMatch(
        /no walk named[\s\S]*produtolojaintegrada/,
      );
    },
  );
  it('no --only is never an error', () => {
    expect(mod.erroDeSelecaoVazia(walks, null, mod.selecionarAlvos(walks, null))).toBeNull();
  });
});

/**
 * A scripted `explicar(limite)`: what each limit returns, and the limits asked
 * for, in order. An unscripted limit throws, so a stray retry cannot pass quietly.
 */
function roteiro(respostas: Record<number, { linhas: number; plano?: string; erro?: string }>) {
  const chamadas: number[] = [];
  const explicar = (limite: number): Promise<Explicacao> => {
    chamadas.push(limite);
    const r = respostas[limite];
    if (r === undefined) throw new Error(`unscripted limit ${limite}`);
    return Promise.resolve({
      plano: r.plano ?? null,
      linhas: Array.from({ length: r.linhas }, (_, i) => `doc-${limite}-${i}`),
      erro: r.erro ?? null,
    });
  };
  return { chamadas, explicar };
}

describe('decidirPagina — EMPTY means 0 rows, a lost plan is never EMPTY (cutover 2026-12-11)', () => {
  it('retries at 100, 30, 10 — the sizes the header and the PR name', () => {
    expect(mod.RECUOS_DE_LIMITE).toEqual([100, 30, 10]);
  });
  it('0 rows ⇒ vazia after one execution', async () => {
    const r = roteiro({ 300: { linhas: 0 } });
    expect((await mod.decidirPagina({ limite: 300, explicar: r.explicar })).tipo).toBe('vazia');
    expect(r.chamadas).toEqual([300]);
  });
  it('0 rows WITH a plan is still vazia: nothing to walk is nothing proven', async () => {
    const r = roteiro({ 300: { linhas: 0, plano: 'P' } });
    const d = await mod.decidirPagina({ limite: 300, explicar: r.explicar });
    expect(d).toMatchObject({ tipo: 'vazia', plano: 'P' });
    expect(r.chamadas).toEqual([300]);
  });
  it('rows with a plan ⇒ judged at the full limit, no retry', async () => {
    const r = roteiro({ 300: { linhas: 300, plano: 'P300' } });
    const d = await mod.decidirPagina({ limite: 300, explicar: r.explicar });
    if (d.tipo !== 'julgavel') throw new Error(`expected julgavel, got ${d.tipo}`);
    expect(d.limiteJulgado).toBe(300);
    expect(d.explicacao.plano).toBe('P300');
    expect(d.linhas).toHaveLength(300);
    expect(r.chamadas).toEqual([300]);
  });
  it('rows, no plan ⇒ retried smaller ⇒ judged at the first limit with a plan; the cursor rows stay page 1 at 300', async () => {
    const r = roteiro({ 300: { linhas: 300 }, 100: { linhas: 100, plano: 'P100' } });
    const d = await mod.decidirPagina({ limite: 300, explicar: r.explicar });
    if (d.tipo !== 'julgavel') throw new Error(`expected julgavel, got ${d.tipo}`);
    expect(d.limiteJulgado).toBe(100);
    expect(d.explicacao.plano).toBe('P100');
    expect(d.explicacao.linhas).toHaveLength(100);
    expect(d.linhas).toHaveLength(300);
    expect(d.linhas[299]).toBe('doc-300-299');
    expect(r.chamadas).toEqual([300, 100]);
    expect(d.tentativas).toEqual([
      { limite: 300, linhas: 300, plano: false },
      { limite: 100, linhas: 100, plano: true },
    ]);
  });
  it('keeps shrinking until a plan comes back', async () => {
    const r = roteiro({
      300: { linhas: 300 },
      100: { linhas: 100 },
      30: { linhas: 30, plano: 'P30' },
    });
    const d = await mod.decidirPagina({ limite: 300, explicar: r.explicar });
    expect(d).toMatchObject({ tipo: 'julgavel', limiteJulgado: 30 });
    expect(r.chamadas).toEqual([300, 100, 30]);
  });
  it('rows and no plan at EVERY size ⇒ plano-perdido, never vazia', async () => {
    const r = roteiro({
      300: { linhas: 300 },
      100: { linhas: 100 },
      30: { linhas: 30 },
      10: { linhas: 10 },
    });
    const d = await mod.decidirPagina({ limite: 300, explicar: r.explicar });
    expect(d.tipo).toBe('plano-perdido');
    if (d.tipo !== 'plano-perdido') return;
    expect(d.linhas).toHaveLength(300);
    expect(r.chamadas).toEqual([300, 100, 30, 10]);
  });
  it('skips a smaller limit that is not below the rows returned (it would return the same rows)', async () => {
    const r = roteiro({ 300: { linhas: 50 }, 30: { linhas: 30, plano: 'P30' } });
    expect(await mod.decidirPagina({ limite: 300, explicar: r.explicar })).toMatchObject({
      tipo: 'julgavel',
      limiteJulgado: 30,
    });
    expect(r.chamadas).toEqual([300, 30]);
  });
  it('one row and no plan has nothing smaller to try ⇒ plano-perdido', async () => {
    const r = roteiro({ 300: { linhas: 1 } });
    expect((await mod.decidirPagina({ limite: 300, explicar: r.explicar })).tipo).toBe(
      'plano-perdido',
    );
    expect(r.chamadas).toEqual([300]);
  });
  it('a retry that comes back with a plan but 0 rows is not judged', async () => {
    const r = roteiro({
      300: { linhas: 300 },
      100: { linhas: 0, plano: 'P-vazio' },
      30: { linhas: 30, plano: 'P30' },
    });
    expect(await mod.decidirPagina({ limite: 300, explicar: r.explicar })).toMatchObject({
      tipo: 'julgavel',
      limiteJulgado: 30,
    });
  });
  it('a refusal is recusada — on the first execution or on a retry', async () => {
    const primeira = roteiro({ 300: { linhas: 0, erro: '9 FAILED_PRECONDITION: x' } });
    expect(await mod.decidirPagina({ limite: 300, explicar: primeira.explicar })).toMatchObject({
      tipo: 'recusada',
      erro: '9 FAILED_PRECONDITION: x',
    });
    const retry = roteiro({
      300: { linhas: 300 },
      100: { linhas: 0, erro: '8 RESOURCE_EXHAUSTED' },
    });
    expect(await mod.decidirPagina({ limite: 300, explicar: retry.explicar })).toMatchObject({
      tipo: 'recusada',
      erro: '8 RESOURCE_EXHAUSTED',
    });
    expect(retry.chamadas).toEqual([300, 100]);
  });
});
