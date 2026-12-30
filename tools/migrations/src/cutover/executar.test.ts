import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  citarParaCmd,
  comandoLegivel,
  encerrarFilhos,
  executorReal,
  observarFilhos,
  processoVivo,
} from './executar';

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

  it('keeps stdout apart from stderr, for machine output', async () => {
    const saida = await executor.rodar(
      {
        programa: 'node',
        cwd: 'repo',
        args: ['-e', "process.stdout.write('[1]'); process.stderr.write('aviso')"],
      },
      join(tmp, 'stdout.log'),
      1,
    );
    expect(saida.stdout).toBe('[1]');
    expect(saida.texto).toContain('aviso');
  });

  it('an interruption kills the whole tree it started, and the lock hears of it', async () => {
    const vistos: number[][] = [];
    observarFilhos((pids) => vistos.push([...pids]));
    const arquivoPid = join(tmp, 'neto.pid');
    try {
      const andamento = executor.rodar(
        {
          programa: 'node',
          cwd: 'repo',
          args: [
            '-e',
            "require('fs').writeFileSync(process.argv[1], process.pid + '\\n'); setTimeout(() => {}, 60000)",
            arquivoPid,
          ],
        },
        join(tmp, 'arvore.log'),
        5,
      );
      // The command itself (on Windows, through cmd.exe) — wait for it to be up.
      // Wait for the pid, never for the file: `writeFileSync` creates the file
      // and only then writes it, so for a moment it exists EMPTY, and
      // `Number('')` is 0 — a pid no probe finds alive. The trailing newline is
      // what says the write is whole.
      const neto = await vi.waitFor(
        () => {
          const conteudo = readFileSync(arquivoPid, 'utf8');
          expect(conteudo).toMatch(/^[1-9]\d*\n$/);
          return Number(conteudo);
        },
        { timeout: 15_000 },
      );
      expect(vistos.at(-1)).toHaveLength(1);
      expect(processoVivo(neto)).toBe(true);

      expect(encerrarFilhos()).toEqual(vistos.at(-1));
      const saida = await andamento;
      expect(saida.codigo).not.toBe(0);
      expect(vistos.at(-1)).toEqual([]);
      await vi.waitFor(() => expect(processoVivo(neto)).toBe(false), { timeout: 10_000 });
    } finally {
      observarFilhos(null);
    }
  }, 40_000);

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
