import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { citarParaCmd, comandoLegivel, executorReal } from './executar';

const tmp = mkdtempSync(join(tmpdir(), 'cutover-exec-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('citarParaCmd', () => {
  it('leaves plain arguments alone', () => {
    expect(citarParaCmd('--apply')).toBe('--apply');
    expect(citarParaCmd('C:\\x\\y.json')).toBe('C:\\x\\y.json');
  });
  it('quotes cmd metacharacters and the empty string', () => {
    expect(citarParaCmd('a b')).toBe('"a b"');
    expect(citarParaCmd('--database=(default)')).toBe('"--database=(default)"');
    expect(citarParaCmd('')).toBe('""');
  });
  it('doubles backslashes that precede a quote, closing one included', () => {
    expect(citarParaCmd('C:\\a b\\out\\')).toBe('"C:\\a b\\out\\\\"');
    expect(citarParaCmd('x"y')).toBe('"x""y"');
    expect(citarParaCmd('p\\"q')).toBe('"p\\\\""q"');
  });
});

describe('executorReal', () => {
  const raiz = process.cwd();
  const executor = executorReal({
    raizRepo: raiz,
    raizMigrations: raiz,
    env: { ...process.env, X_BASE: 'b' },
    eco: () => undefined,
  });
  const args = [
    'a b',
    '--database=(default)',
    'c&d',
    'e^f',
    '50%',
    'x"y',
    'C:\\a b\\out\\',
    'p\\"q',
    '',
  ];

  it('delivers every argument verbatim, with the base and per-command env', async () => {
    const log = join(tmp, 'args.log');
    const saida = await executor.rodar(
      {
        programa: 'node',
        cwd: 'repo',
        args: [
          '-e',
          'console.log(JSON.stringify([process.argv.slice(1), process.env.X_BASE, process.env.X_CMD]))',
          ...args,
        ],
        env: { X_CMD: 'c' },
      },
      log,
      1,
    );
    expect(saida.codigo).toBe(0);
    expect(JSON.parse(saida.texto.trim().split('\n').at(-1)!)).toEqual([args, 'b', 'c']);
    expect(readFileSync(log, 'utf8')).toContain('"x""y"');
  });

  it('kills a command that outlives its limit', async () => {
    const saida = await executor.rodar(
      { programa: 'node', cwd: 'repo', args: ['-e', 'setTimeout(() => {}, 60000)'] },
      join(tmp, 't.log'),
      0.03,
    );
    expect(saida.estourouTempo).toBe(true);
    expect(saida.codigo).not.toBe(0);
  }, 30_000);

  it('never logs a secret', () => {
    expect(
      comandoLegivel({
        programa: 'firebase',
        cwd: 'repo',
        args: ['auth:import', { segredo: '--hash-key=S3GR3D0' }],
      }),
    ).toBe('firebase auth:import ***');
  });
});
