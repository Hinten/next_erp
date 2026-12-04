import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { MigrationArgError } from '../runner';
import {
  codigoDeSaida,
  fontesDeTableScan,
  julgarLeituraPorPai,
  lerArgs,
  nomeiaOPaiRe,
  REPETICOES_PADRAO,
  ROTULO,
  type ResultadoDoAlvo,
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

/** The captured plans' parent, as redacted in their `parent(…) == ref(…)` Filter. */
const PEDIDO = 'pedidos/<PEDIDO>';

const aqui = (nome: string) =>
  readFileSync(new URL(`./__planos__/${nome}`, import.meta.url), 'utf8');
const doMl = (nome: string) =>
  readFileSync(
    new URL(`../../../../apps/mercado-livre/lib/firebase/__planos__/${nome}`, import.meta.url),
    'utf8',
  );

describe('julgarLeituraPorPai', () => {
  it('pagamentos: the group key index with no range and a parent Filter is varre-o-grupo', () => {
    const j = julgarLeituraPorPai(
      aqui('pagamentos-grupo-inteiro.txt'),
      'pagamentos',
      PEDIDO,
      leitor,
    );
    expect(j.veredicto).toBe('varre-o-grupo');
    expect(j.indices).toEqual(['**/pagamentos (__key__ ASC)']);
    expect(j.retornadas).toBe(1);
    expect(j.linhasDeIndice).toBe(189_378);
    expect(j.descartadasPeloPai).toBe(189_377);
    expect(j.unidadesDeLeitura).toBe(16_738);
    expect(j.detalhe).toContain('**/pagamentos (__key__ ASC)');
  });

  it('orderML: the same shape on its own group', () => {
    const j = julgarLeituraPorPai(aqui('orderML-grupo-inteiro.txt'), 'orderML', PEDIDO, leitor);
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
    const j = julgarLeituraPorPai(umPai, 'pagamentos', PEDIDO, leitor);
    expect(j.linhasDeIndice).toBe(1);
    expect(j.veredicto).toBe('varre-o-grupo');
    // A `limit(1)` read on the probe's first-in-group parent looks exactly
    // like this (orderML, 2026-12-04): the detail says why it still fails.
    expect(j.detalhe).toContain('only because this parent sorts first in the group');
  });

  it('the group index of ANOTHER subcollection is not this read’s shape', () => {
    // Same plan judged as a read of `orderML`: no `**/orderML` node, so the
    // shape rule does not fire — the counts and the parent Filter still fail it.
    const j = julgarLeituraPorPai(aqui('pagamentos-grupo-inteiro.txt'), 'orderML', PEDIDO, leitor);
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
    const j = julgarLeituraPorPai(comFaixa, 'pagamentos', PEDIDO, leitor);
    expect(j.veredicto).toBe('varre-alem');
  });

  it('a page that reads exactly what it returns is contida', () => {
    const j = julgarLeituraPorPai(
      doMl('pagina-por-chave-com-indice.txt'),
      'arquivos',
      PEDIDO,
      leitor,
    );
    expect(j.veredicto).toBe('contida');
    expect(j.detalhe).toBe('read 100 rows for 100 returned');
  });

  it('a read of 313 rows for 100 with no parent Filter is varre-alem', () => {
    const j = julgarLeituraPorPai(
      doMl('pagina-por-chave-sem-indice.txt'),
      'arquivos',
      PEDIDO,
      leitor,
    );
    expect(j.veredicto).toBe('varre-alem');
    expect(j.descartadasPeloPai).toBe(0);
  });

  it('a group-wide TableScan names its source and fails on the counts', () => {
    const plano = doMl('pagina-por-chave-tablescan-grupo.txt');
    expect(fontesDeTableScan(plano)).toEqual(['**/enderecos']);
    const j = julgarLeituraPorPai(plano, 'enderecos', PEDIDO, leitor);
    expect(j.fontes).toEqual(['**/enderecos']);
    expect(j.veredicto).toBe('varre-alem');
  });

  it('no counters is nao-provada, never a pass', () => {
    const j = julgarLeituraPorPai('Tree:\n• Compute\n', 'pagamentos', PEDIDO, leitor);
    expect(j.veredicto).toBe('nao-provada');
  });

  describe('reads bounded to ONE parent (real plans, migracacao-teste 2026-12-04)', () => {
    // The two shapes that print a bound (`escopoDoNo`): an ordered nfev4 read
    // that TableScans one pedido (`source:`, NO partition line) and an ordered
    // pagamentos read on a COLLECTION-scope index (`partition:`).
    const TABLESCAN = aqui('nfev4-ordenada-tablescan-do-pai.txt');
    const INDICE = aqui('pagamentos-ordenada-indice-do-pai.txt');
    /** The same plan on a parent with `lidas` documents: sorted, 1 returned. */
    const comSobra = (plano: string, lidas: number) =>
      plano
        .replace(/entity row scanned: 1\n/, `entity row scanned: ${lidas}\n`)
        .replace(/index row scanned: 1\n/, `index row scanned: ${lidas}\n`);

    it('as captured, both read exactly what they return', () => {
      const t = julgarLeituraPorPai(TABLESCAN, 'nfev4', PEDIDO, leitor);
      expect(t.veredicto).toBe('contida');
      expect(t.fontes).toEqual(['/pedidos/<PEDIDO>/nfev4']);
      expect(t.particoes).toEqual([]);
      const i = julgarLeituraPorPai(INDICE, 'pagamentos', PEDIDO, leitor);
      expect(i.veredicto).toBe('contida');
      expect(i.indices).toEqual(['/pedidos/<PEDIDO>/pagamentos (dataCadastro DESC)']);
      expect(i.particoes).toEqual(['/pedidos/<PEDIDO>']);
    });

    it('a TableScan of the parent reading 5 rows for 1 is contida-com-sobra, a PASS*', () => {
      // A pedido with five NF-es: the sort happens inside it. With only
      // `partition:` counted as a bound, this was a false varre-alem.
      const j = julgarLeituraPorPai(comSobra(TABLESCAN, 5), 'nfev4', PEDIDO, leitor);
      expect(j.veredicto).toBe('contida-com-sobra');
      expect(ROTULO[j.veredicto]).toBe('PASS*');
      expect(j.detalhe).toBe(
        'read 5 rows to return 1, all inside pedidos/<PEDIDO> ' +
          '(a sort or filter over its own documents, not a scan beyond it)',
      );
    });

    it('an index scan of the parent’s partition reading 5 for 1 is contida-com-sobra', () => {
      const j = julgarLeituraPorPai(comSobra(INDICE, 5), 'pagamentos', PEDIDO, leitor);
      expect(j.veredicto).toBe('contida-com-sobra');
    });

    it('near-miss: the same TableScan over the whole GROUP scans beyond the parent', () => {
      const grupo = comSobra(TABLESCAN, 5).replace(
        'source: /pedidos/<PEDIDO>/nfev4',
        'source: **/nfev4',
      );
      const j = julgarLeituraPorPai(grupo, 'nfev4', PEDIDO, leitor);
      expect(j.veredicto).toBe('varre-alem');
      expect(j.detalhe).toContain('no access is bounded to pedidos/<PEDIDO>');
    });

    it('near-miss: the ROOT partition scans beyond the parent', () => {
      const raiz = comSobra(INDICE, 5).replace('partition: /pedidos/<PEDIDO>', 'partition: /');
      expect(julgarLeituraPorPai(raiz, 'pagamentos', PEDIDO, leitor).veredicto).toBe('varre-alem');
    });

    it('near-miss: bounded to ANOTHER parent proves nothing either way', () => {
      // `<PEDIDO>0` shares this parent's prefix; it is not this parent.
      const outro = comSobra(TABLESCAN, 5).replace(
        '/pedidos/<PEDIDO>/nfev4',
        '/pedidos/<PEDIDO>0/nfev4',
      );
      const j = julgarLeituraPorPai(outro, 'nfev4', PEDIDO, leitor);
      expect(j.veredicto).toBe('nao-provada');
      expect(j.detalhe).toContain('/pedidos/<PEDIDO>0/nfev4, which do not name pedidos/<PEDIDO>');
    });
  });
});

describe('nomeiaOPaiRe', () => {
  const re = nomeiaOPaiRe('pedidos/P1');

  it('matches the parent printed as a path, a full resource name or an EntityRef', () => {
    expect(re.test('/pedidos/P1')).toBe(true);
    expect(re.test('/pedidos/P1/nfev4')).toBe(true);
    expect(re.test('projects/x/databases/default/documents/pedidos/P1')).toBe(true);
    expect(re.test('EntityRef[partitionRef=x#default, path=/pedidos/P1]')).toBe(true);
  });

  it('does not match a longer id, another collection, or the root', () => {
    expect(re.test('/pedidos/P10')).toBe(false);
    expect(re.test('/xpedidos/P1')).toBe(false);
    expect(re.test('/')).toBe(false);
  });

  it('escapes the id: a dot in it is not a wildcard', () => {
    expect(nomeiaOPaiRe('pedidos/a.b').test('/pedidos/aXb')).toBe(false);
    expect(nomeiaOPaiRe('pedidos/a.b').test('/pedidos/a.b')).toBe(true);
  });
});

describe('codigoDeSaida', () => {
  const r = (veredicto: ResultadoDoAlvo['veredicto'], vazio = false): ResultadoDoAlvo => ({
    vazio,
    veredicto,
  });

  it('0 only when every measured target stayed inside its parent', () => {
    expect(codigoDeSaida([r('contida'), r('contida-com-sobra')])).toBe(0);
  });

  it('1 when any target scans beyond its parent, even beside an unproven one', () => {
    expect(codigoDeSaida([r('contida'), r('varre-o-grupo')])).toBe(1);
    expect(codigoDeSaida([r('varre-alem'), r(null)])).toBe(1);
  });

  it('2 when nothing failed but a target with documents yielded no verdict', () => {
    // A refused explain or a missing plan (null), or a plan without counters.
    expect(codigoDeSaida([r('contida'), r(null)])).toBe(2);
    expect(codigoDeSaida([r('contida'), r('nao-provada')])).toBe(2);
  });

  it('an EMPTY target does not block, but a run that measured nothing is not a pass', () => {
    expect(codigoDeSaida([r('contida'), r(null, true)])).toBe(0);
    expect(codigoDeSaida([r(null, true)])).toBe(2);
    expect(codigoDeSaida([])).toBe(2);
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
