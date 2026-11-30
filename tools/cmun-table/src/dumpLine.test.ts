import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { linhaDoDump, proximoPasso } from './dumpLine';
import { docDaFaixa } from './importDoc';
import { validateDump } from './validate';

const OPTS = { sanityBands: false } as const;

/** A row exactly as the legacy `TabelaoCmun` model stored it — `uf`, no `origem`. */
const LEGADO = {
  cepInicial: 1_000_000,
  cepFinal: 1_099_999,
  cMun: '3550308',
  nomeMunicipio: 'SAO PAULO',
  uf: 'SP',
} as const;

/** A row this repo wrote (the import or the ViaCEP write-back) — `estado` + `origem`. */
const VIACEP = {
  cepInicial: 1_310_100,
  cepFinal: 1_310_100,
  cMun: '3550308',
  nomeMunicipio: 'São Paulo',
  estado: 'SP',
  origem: 'viacep',
  timestamp: 1,
  ultimaModificacao: 1,
} as const;

describe('linhaDoDump', () => {
  it('maps a legacy `uf` row byte-for-byte as the old inline mapping did', () => {
    const { linha, problema } = linhaDoDump('autoId123', LEGADO);

    expect(problema).toBeNull();
    // The exact JSONL text the dump wrote before this module existed — no new
    // key (no `origem`), same key order.
    expect(JSON.stringify(linha)).toBe(
      '{"docId":"autoId123","cepInicial":1000000,"cepFinal":1099999,' +
        '"cMun":"3550308","nomeMunicipio":"SAO PAULO","uf":"SP"}',
    );
  });

  it('fills `uf` from `estado` on a row this repo wrote, and carries its origem', () => {
    const { linha, problema } = linhaDoDump('01310100', VIACEP);

    expect(problema).toBeNull();
    expect(linha).toEqual({
      docId: '01310100',
      cepInicial: 1_310_100,
      cepFinal: 1_310_100,
      cMun: '3550308',
      nomeMunicipio: 'São Paulo',
      uf: 'SP',
      origem: 'viacep',
    });
  });

  it('does not copy fields the line does not model (timestamps, the raw `estado`)', () => {
    const { linha } = linhaDoDump('01310100', VIACEP);
    expect(Object.keys(linha).sort()).toEqual(
      ['cMun', 'cepFinal', 'cepInicial', 'docId', 'nomeMunicipio', 'origem', 'uf'].sort(),
    );
  });

  it('refuses a row with NEITHER column — near-miss of the `estado` fallback', () => {
    const { uf: _uf, ...semUf } = LEGADO;
    const { linha, problema } = linhaDoDump('x', semUf);

    expect(problema).toMatch(/^x: sem UF \(uf=ausente, estado=ausente\)$/);
    // Faithful to the source: no invented state.
    expect(linha.uf).toBeUndefined();
  });

  it('refuses a PRESENT non-string `uf` beside a string `estado` (it would drop out unseen)', () => {
    const { uf: _uf, ...semUf } = LEGADO;
    const { linha, problema } = linhaDoDump('x', { ...semUf, uf: 35, estado: 'SP' });
    expect(problema).toBe('x: uf não textual 35 ao lado de estado "SP"');
    expect(linha.uf).toBe('SP');
    expect(linhaDoDump('x', { ...semUf, uf: null, estado: 'SP' }).problema).toMatch(
      /uf não textual null/,
    );
  });

  it('near-miss: an ABSENT `uf` beside `estado` is the normal repo shape — no problema', () => {
    const { uf: _uf, ...semUf } = LEGADO;
    expect(linhaDoDump('x', { ...semUf, estado: 'SP' }).problema).toBeNull();
  });

  it('refuses a non-string state in both columns (not just absent)', () => {
    const { problema } = linhaDoDump('x', { ...LEGADO, uf: 35, estado: null });
    expect(problema).toMatch(/sem UF \(uf=35, estado=null\)/);
  });

  describe('both columns present', () => {
    it('agreeing (case folded as validateDump folds) is fine and keeps the legacy value', () => {
      const { linha, problema } = linhaDoDump('x', { ...LEGADO, uf: 'sp', estado: 'SP' });
      expect(problema).toBeNull();
      expect(linha.uf).toBe('sp');
    });

    it('disagreeing is refused — the fold is case only, SP and SC stay distinct', () => {
      const { linha, problema } = linhaDoDump('x', { ...LEGADO, uf: 'SP', estado: 'SC' });
      expect(problema).toBe('x: uf "SP" ≠ estado "SC"');
      expect(linha.uf).toBe('SP');
    });

    it('does not trim — a padded sigla is a disagreement, not a match', () => {
      const { problema } = linhaDoDump('x', { ...LEGADO, uf: 'SP', estado: ' SP' });
      expect(problema).not.toBeNull();
    });
  });

  it('carries an UNKNOWN origem raw, so the import validator can reject it', () => {
    const { linha } = linhaDoDump('x', { ...LEGADO, origem: 'manual' });
    expect(linha.origem).toBe('manual');
    expect(() => validateDump([linha], OPTS)).toThrow(/origem desconhecida "manual"/);
  });

  it('omits a null origem, like an absent one', () => {
    const { linha } = linhaDoDump('x', { ...LEGADO, origem: null });
    expect('origem' in linha).toBe(false);
  });
});

describe('dump → import round trip', () => {
  it('an `estado` row validates (it used to fail with `uf desconhecida undefined`)', () => {
    const { linha } = linhaDoDump('01310100', VIACEP);
    const [range] = validateDump([linha], OPTS).ranges;
    expect(range).toMatchObject({ estado: 'SP', origem: 'viacep' });
  });

  it('a ViaCEP faixa is written back as viacep, NOT relabelled tabelao', () => {
    const { linha } = linhaDoDump('01310100', VIACEP);
    const [range] = validateDump([linha], OPTS).ranges;
    expect(docDaFaixa(range!, 42).origem).toBe('viacep');
  });

  it('a legacy row (no origem) is still written as tabelao — unchanged', () => {
    const { linha } = linhaDoDump('autoId123', LEGADO);
    const [range] = validateDump([linha], OPTS).ranges;
    expect(docDaFaixa(range!, 42)).toEqual({
      cepInicial: 1_000_000,
      cepFinal: 1_099_999,
      cMun: '3550308',
      nomeMunicipio: 'SAO PAULO',
      estado: 'SP',
      origem: 'tabelao',
      timestamp: 42,
      ultimaModificacao: 42,
    });
  });
});

describe('proximoPasso', () => {
  it('names the import script that exists (the old `vendor` script is gone)', () => {
    const passo = proximoPasso('/abs/data/cmun-export-2026-11-30.jsonl', false);
    expect(passo).toMatch(
      /^pnpm --filter @delfrance\/cmun-table run import --project <id-do-alvo>/,
    );
    expect(passo).not.toMatch(/vendor/);
    // Default location: the import finds the newest dump by itself.
    expect(passo).not.toMatch(/--in/);
  });

  it('the script it names exists in this package.json', () => {
    const { scripts } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { scripts: Record<string, string> };
    const script = /cmun-table run (\S+) /.exec(proximoPasso('/x', false))?.[1];
    expect(script).toBe('import');
    expect(Object.keys(scripts)).toContain(script);
  });

  it('dispatches through `run` — bare `import` is the pnpm lockfile-import built-in', () => {
    const passo = proximoPasso('/x', true);
    // Near-miss: the bare spelling must NOT appear anywhere, with or without --in.
    expect(passo).not.toMatch(/cmun-table import\b/);
    expect(proximoPasso('/x', false)).not.toMatch(/cmun-table import\b/);
    // `run` sits immediately before the script name…
    expect(passo).toMatch(/ run import /);
    // …and no ` -- ` separator (banned by pnpm-run-args.test.js).
    expect(passo).not.toMatch(/ -- /);
  });

  it('spells out --in when the file went elsewhere (newestDump only scans data/)', () => {
    expect(proximoPasso('/tmp/x.jsonl', true)).toContain('--in "/tmp/x.jsonl"');
  });

  it('quotes a Windows path verbatim — backslashes are not doubled', () => {
    const passo = proximoPasso('C:\\Users\\x\\dump.jsonl', true);
    expect(passo).toContain('--in "C:\\Users\\x\\dump.jsonl"');
    expect(passo).not.toContain('\\\\');
  });
});
