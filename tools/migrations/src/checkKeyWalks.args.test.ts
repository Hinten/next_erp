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
}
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
