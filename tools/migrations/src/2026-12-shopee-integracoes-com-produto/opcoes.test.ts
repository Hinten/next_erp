import { describe, expect, it } from 'vitest';

import { MigrationArgError } from '../runner';
import { FLAG_SEM_FILHOS, leituraDeFilhos, linhaDeFilhosPulados, parseArgsDoCenso } from './opcoes';

describe('parseArgsDoCenso — the census flag, before anything exists', () => {
  it('takes --sem-filhos out and hands the rest to the shared parser', () => {
    const r = parseArgsDoCenso(['--project', 'x', FLAG_SEM_FILHOS, '--report-only']);
    expect(r.semFilhos).toBe(true);
    expect(r.resto).toEqual(['--project', 'x', '--report-only']);
    expect(r.args).toMatchObject({ projectId: 'x', reportOnly: true, apply: false });
  });

  it('⚠️ NEAR-MISS: without the flag nothing is taken out and read 4 stays on', () => {
    const r = parseArgsDoCenso(['--project', 'x']);
    expect(r.semFilhos).toBe(false);
    expect(r.resto).toEqual(['--project', 'x']);
  });

  it('keeps the shared contract: --project required, unknown flags and value forms refused', () => {
    expect(() => parseArgsDoCenso([FLAG_SEM_FILHOS])).toThrow(/--project <id> is required/);
    expect(() => parseArgsDoCenso(['--project', 'x', `${FLAG_SEM_FILHOS}=1`])).toThrow(
      MigrationArgError,
    );
    expect(() => parseArgsDoCenso(['--project', 'x', '--sem-filho'])).toThrow(/Unknown argument/);
    // The LI census's flag is not this census's.
    expect(() => parseArgsDoCenso(['--project', 'x', '--sem-outros-canais'])).toThrow(
      /Unknown argument/,
    );
    // The flag never swallows the next token as a value.
    expect(parseArgsDoCenso([FLAG_SEM_FILHOS, '--project', 'x']).args.projectId).toBe('x');
  });
});

describe('leituraDeFilhos — which runs pay for read 4', () => {
  it.each([
    [{ apply: false, semFilhos: false }, { ler: true }],
    [
      { apply: false, semFilhos: true },
      { ler: false, motivo: 'sem-filhos' },
    ],
    [
      { apply: true, semFilhos: false },
      { ler: false, motivo: 'apply' },
    ],
    [
      { apply: true, semFilhos: true },
      { ler: false, motivo: 'apply' },
    ],
  ])('%j → %j', (modo, esperado) => {
    expect(leituraDeFilhos(modo)).toEqual(esperado);
  });

  it('the skip line says NAO-AVALIADO and why, never a zero', () => {
    for (const motivo of ['apply', 'sem-filhos'] as const) {
      const linha = linhaDeFilhosPulados(motivo);
      expect(linha).toMatch(/^FILHOS: NAO-AVALIADO \(/);
      expect(linha).toContain('shopee-filho-sem-conta');
      expect(linha).not.toMatch(/=0\b/);
    }
    expect(linhaDeFilhosPulados('sem-filhos')).toContain(FLAG_SEM_FILHOS);
    expect(linhaDeFilhosPulados('apply')).toContain('--apply');
  });
});
