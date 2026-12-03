import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { MigrationArgError } from '../runner';
import {
  fontesDeTableScan,
  julgarLeituraPorPai,
  lerArgs,
  REPETICOES_PADRAO,
  type LeitorDePlano,
} from './julgamento';

/**
 * The verdict runs the shared plan readers on REAL Enterprise plans:
 *  - `__planos__/{pagamentos,orderML}-grupo-inteiro.txt` — the two per-parent
 *    reads the `medir:pedidos` probe caught on `migracacao-teste` (2026-12-03),
 *    ids redacted;
 *  - `apps/mercado-livre/lib/firebase/__planos__/` — the staging key-page plans
 *    (#1874): one confined page, one that reads 313 rows for 100, and a
 *    group-wide TableScan.
 */

let leitor: LeitorDePlano;
beforeAll(async () => {
  leitor = (await import(
    new URL('../../../../apps/mercado-livre/lib/firebase/explainPlan.mjs', import.meta.url).href
  )) as LeitorDePlano;
});

const aqui = (nome: string) =>
  readFileSync(new URL(`./__planos__/${nome}`, import.meta.url), 'utf8');
const doMl = (nome: string) =>
  readFileSync(
    new URL(`../../../../apps/mercado-livre/lib/firebase/__planos__/${nome}`, import.meta.url),
    'utf8',
  );

describe('julgarLeituraPorPai', () => {
  it('pagamentos: the group key index with no range and a parent Filter is varre-o-grupo', () => {
    const j = julgarLeituraPorPai(aqui('pagamentos-grupo-inteiro.txt'), 'pagamentos', leitor);
    expect(j.veredicto).toBe('varre-o-grupo');
    expect(j.indices).toEqual(['**/pagamentos (__key__ ASC)']);
    expect(j.retornadas).toBe(1);
    expect(j.linhasDeIndice).toBe(189_378);
    expect(j.descartadasPeloPai).toBe(189_377);
    expect(j.unidadesDeLeitura).toBe(16_738);
    expect(j.detalhe).toContain('**/pagamentos (__key__ ASC)');
  });

  it('orderML: the same shape on its own group', () => {
    const j = julgarLeituraPorPai(aqui('orderML-grupo-inteiro.txt'), 'orderML', leitor);
    expect(j.veredicto).toBe('varre-o-grupo');
    expect(j.linhasDeIndice).toBe(50_471);
    expect(j.descartadasPeloPai).toBe(50_470);
  });

  it('judges the shape, not the counts: a one-parent group still fails', () => {
    // Near-miss of the pagamentos plan on a group that held only this parent:
    // every counter says 1 for 1, and the plan still reads the whole group.
    const umPai = aqui('pagamentos-grupo-inteiro.txt')
      .replace(/index row scanned: 189,378/, 'index row scanned: 1')
      .replace(/post-filtered rows: 189,377/, 'post-filtered rows: 0')
      .replace(/records scanned: 189,378/, 'records scanned: 1');
    const j = julgarLeituraPorPai(umPai, 'pagamentos', leitor);
    expect(j.linhasDeIndice).toBe(1);
    expect(j.veredicto).toBe('varre-o-grupo');
  });

  it('the group index of ANOTHER subcollection is not this read’s shape', () => {
    // Same plan judged as a read of `orderML`: no `**/orderML` node, so the
    // shape rule does not fire — the counts and the parent Filter still fail it.
    const j = julgarLeituraPorPai(aqui('pagamentos-grupo-inteiro.txt'), 'orderML', leitor);
    expect(j.veredicto).toBe('varre-alem');
    expect(j.detalhe).toContain('189378 rows to return 1');
  });

  it('a ranged group scan is not varre-o-grupo, and its counts still judge it', () => {
    // A range under `ranges: /` means the index seeks; this one still read the
    // group, so it fails on the counts instead.
    const comFaixa = aqui('pagamentos-grupo-inteiro.txt').replace(
      /ranges: \/\n/,
      'ranges: /\n                           |----(EntityRef[partitionRef=<PROJECT>#default, path=/pedidos/<PEDIDO>/pagamentos/a]..oid(000000000000000000000000))\n',
    );
    const j = julgarLeituraPorPai(comFaixa, 'pagamentos', leitor);
    expect(j.veredicto).toBe('varre-alem');
  });

  it('a page that reads exactly what it returns is contida', () => {
    const j = julgarLeituraPorPai(doMl('pagina-por-chave-com-indice.txt'), 'arquivos', leitor);
    expect(j.veredicto).toBe('contida');
    expect(j.detalhe).toBe('read 100 rows for 100 returned');
  });

  it('a read of 313 rows for 100 with no parent Filter is varre-alem', () => {
    const j = julgarLeituraPorPai(doMl('pagina-por-chave-sem-indice.txt'), 'arquivos', leitor);
    expect(j.veredicto).toBe('varre-alem');
    expect(j.descartadasPeloPai).toBe(0);
  });

  it('a group-wide TableScan names its source and fails on the counts', () => {
    const plano = doMl('pagina-por-chave-tablescan-grupo.txt');
    expect(fontesDeTableScan(plano)).toEqual(['**/enderecos']);
    const j = julgarLeituraPorPai(plano, 'enderecos', leitor);
    expect(j.fontes).toEqual(['**/enderecos']);
    expect(j.veredicto).toBe('varre-alem');
  });

  it('no counters is nao-provada, never a pass', () => {
    const j = julgarLeituraPorPai('Tree:\n• Compute\n', 'pagamentos', leitor);
    expect(j.veredicto).toBe('nao-provada');
  });
});

describe('lerArgs', () => {
  const subs = ['pagamentos', 'orderML'];

  it('requires --project and defaults the rest', () => {
    expect(() => lerArgs([], subs)).toThrow(MigrationArgError);
    expect(lerArgs(['--project', 'p'], subs)).toEqual({
      projectId: 'p',
      serviceAccountPath: null,
      repeticoes: REPETICOES_PADRAO,
      apenas: null,
      imprimirPlanos: false,
    });
  });

  it('refuses the write flags', () => {
    expect(() => lerArgs(['--project', 'p', '--apply'], subs)).toThrow(/only reads/);
    expect(() => lerArgs(['--project', 'p', '--report-only'], subs)).toThrow(/only reads/);
  });

  it('--only names known subcollections, and a typo is an error', () => {
    expect(lerArgs(['--project', 'p', '--only', 'orderML'], subs).apenas).toEqual(
      new Set(['orderML']),
    );
    expect(() => lerArgs(['--project', 'p', '--only', 'ordermL'], subs)).toThrow(/unknown/);
  });

  it('--reps 0 skips timing; a negative or fractional count is an error', () => {
    expect(lerArgs(['--project', 'p', '--reps', '0'], subs).repeticoes).toBe(0);
    expect(() => lerArgs(['--project', 'p', '--reps', '-1'], subs)).toThrow(/--reps/);
    expect(() => lerArgs(['--project', 'p', '--reps', '1.5'], subs)).toThrow(/--reps/);
  });

  it('rejects --flag=value and unknown flags', () => {
    expect(() => lerArgs(['--project=p'], subs)).toThrow(/--flag value/);
    expect(() => lerArgs(['--project', 'p', '--plans', '--plans'], subs)).toThrow(/more than once/);
  });
});
