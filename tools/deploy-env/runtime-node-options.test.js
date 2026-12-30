import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addRuntimeNodeOptions } from './runtime-node-options.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const VALUE = '--max-semi-space-size=4';

describe('addRuntimeNodeOptions', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'node-options-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (body, name = '.env') => writeFileSync(join(dir, name), body);
  const read = (name = '.env') => readFileSync(join(dir, name), 'utf8');

  // firebase-tools drops a function's live variables once any dotenv file is present,
  // so an artifact without one must stay without one.
  it('creates no file when the operator supplied none', () => {
    expect(addRuntimeNodeOptions(dir, VALUE)).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  // A new .env would do the same to every project other than the ones named here.
  it('uses the project files, and creates no .env, when there are only those', () => {
    write('A=1\n', '.env.proj-a');
    write('NODE_OPTIONS=--x\n', '.env.proj-b');
    expect(addRuntimeNodeOptions(dir, VALUE)).toEqual(['.env.proj-a']);
    expect(read('.env.proj-a')).toBe(`A=1\nNODE_OPTIONS=${VALUE}\n`);
    expect(read('.env.proj-b')).toBe('NODE_OPTIONS=--x\n');
    expect(readdirSync(dir).sort()).toEqual(['.env.proj-a', '.env.proj-b']);
  });

  // The project file is layered over .env, so a line there would beat an operator's
  // NODE_OPTIONS in .env.
  it('touches only .env when both exist', () => {
    write('NODE_OPTIONS=--x\n');
    write('A=1\n', '.env.proj-a');
    expect(addRuntimeNodeOptions(dir, VALUE)).toEqual([]);
    expect(read('.env.proj-a')).toBe('A=1\n');
  });

  it('keeps every operator line, with or without a final newline', () => {
    write('A=1\nB=2\n');
    addRuntimeNodeOptions(dir, VALUE);
    expect(read()).toBe(`A=1\nB=2\nNODE_OPTIONS=${VALUE}\n`);

    write('A=1\nB=2');
    addRuntimeNodeOptions(dir, VALUE);
    expect(read()).toBe(`A=1\nB=2\nNODE_OPTIONS=${VALUE}\n`);
  });

  it.each(['NODE_OPTIONS=--x\n', 'A=1\nNODE_OPTIONS=--x', 'export NODE_OPTIONS = --x\n'])(
    'leaves an operator NODE_OPTIONS alone: %j',
    (body) => {
      write(body);
      expect(addRuntimeNodeOptions(dir, VALUE)).toEqual([]);
      expect(read()).toBe(body);
    },
  );

  // Where the match stops: neither of these sets the variable.
  it.each(['# NODE_OPTIONS=--x\n', 'MY_NODE_OPTIONS=--x\n'])('still adds after %j', (body) => {
    write(body);
    expect(addRuntimeNodeOptions(dir, VALUE)).toEqual(['.env']);
    expect(read()).toBe(`${body}NODE_OPTIONS=${VALUE}\n`);
  });
});

describe('the Mercado Livre artifact', () => {
  // The value is read from the script, so the check follows it when it changes.
  const script = readFileSync(
    join(REPO_ROOT, 'apps/mercado-livre/functions/scripts/prepare-deploy.mjs'),
    'utf8',
  );
  const value = /addRuntimeNodeOptions\(deployDir, '([^']+)'\)/.exec(script)?.[1];

  it('adds the option after the operator env is copied', () => {
    expect(value).toBeDefined();
    expect(script.indexOf('copyDeployEnv(pkgDir, deployDir)')).toBeGreaterThan(-1);
    expect(script.indexOf('addRuntimeNodeOptions(deployDir')).toBeGreaterThan(
      script.indexOf('copyDeployEnv(pkgDir, deployDir)'),
    );
  });

  // Runs Node for real. A Node that renamed or dropped the flag would refuse to
  // start, which in production means every function of the codebase failing; one that
  // accepted it and did nothing would bring the memory growth back.
  it('is accepted by Node and caps the young generation', () => {
    const youngMiB = (nodeOptions) => {
      const program = `
        const keep = [];
        let max = 0;
        for (let i = 0; i < 2e6; i++) {
          keep[i % 20000] = { a: i, b: [i, i] };
          if (i % 10000 === 0) {
            const s = require('v8').getHeapSpaceStatistics();
            max = Math.max(max, s.find((x) => x.space_name === 'new_space').space_size);
          }
        }
        console.log(max / 1048576);`;
      return Number(
        execFileSync(process.execPath, ['-e', program], {
          encoding: 'utf8',
          env: { ...process.env, NODE_OPTIONS: nodeOptions },
        }),
      );
    };
    const semiSpace = Number(/--max-semi-space-size=(\d+)/.exec(value)?.[1]);
    expect(semiSpace).toBeGreaterThan(0);
    // The young generation is two semi-spaces (measured: 4 → 8, 8 → 16).
    expect(youngMiB(value)).toBeLessThanOrEqual(2 * semiSpace);
    // The control: without the option it grows past the cap on this same program.
    expect(youngMiB('')).toBeGreaterThan(2 * semiSpace);
  }, 30_000);
});
