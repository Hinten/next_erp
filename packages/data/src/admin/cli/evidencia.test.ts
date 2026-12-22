import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { abrirEvidenciaJsonl, nomeDaEvidenciaJsonl } from './evidencia';

const AGORA = new Date('2026-12-14T08:30:00.123Z');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('nomeDaEvidenciaJsonl', () => {
  it('suffixes -dryrun only when nothing is written', () => {
    expect(nomeDaEvidenciaJsonl({ nome: 'x', apply: false, agora: AGORA })).toBe(
      '2026-12-14T08-30-00-123Z-x-dryrun.jsonl',
    );
    expect(nomeDaEvidenciaJsonl({ nome: 'x', apply: true, agora: AGORA })).toBe(
      '2026-12-14T08-30-00-123Z-x.jsonl',
    );
  });
});

describe('abrirEvidenciaJsonl', () => {
  it('writes one JSON object per line and closes with a concluido line', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'evidencia-'));
    dirs.push(outDir);
    const ev = abrirEvidenciaJsonl({ outDir, nome: 'teste', apply: false, agora: AGORA });
    ev.escrever({ kind: 'plano', conta: 'c1', criar: 1 });
    ev.concluir({ contas: 1 });
    const linhas = readFileSync(ev.caminho, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(linhas).toEqual([
      { kind: 'plano', conta: 'c1', criar: 1 },
      { kind: 'concluido', contas: 1 },
    ]);
    expect(() => ev.escrever({ kind: 'tarde' })).toThrow(/fechada/);
  });

  it('closes an aborted run with the error class and message', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'evidencia-'));
    dirs.push(outDir);
    const ev = abrirEvidenciaJsonl({ outDir, nome: 'teste', apply: true, agora: AGORA });
    ev.abortar(new RangeError('boom'), { contas: 0 });
    const ultima = JSON.parse(readFileSync(ev.caminho, 'utf8').trim().split('\n').at(-1)!);
    expect(ultima).toEqual({ kind: 'aborted', erro: 'RangeError: boom', contas: 0 });
  });

  it('never reuses another run’s file', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'evidencia-'));
    dirs.push(outDir);
    abrirEvidenciaJsonl({ outDir, nome: 'teste', apply: true, agora: AGORA }).concluir({});
    expect(() =>
      abrirEvidenciaJsonl({ outDir, nome: 'teste', apply: true, agora: AGORA }),
    ).toThrow();
  });
});
