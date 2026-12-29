import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DeployLockError,
  LOCK_FILENAME,
  REFRESH_COMMAND,
  checkDeployLock,
  copyDeployLock,
  deployManifest,
  inspectDeployLock,
  satisfiesSpec,
} from './deploy-lock.mjs';
import {
  NPM_LOCK_COMMAND,
  artifactPackages,
  checkLocks,
  orphanLockDirs,
  parseArgs,
} from './deploy-lock-cli.mjs';
import { CODEBASES } from './preflight.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ---------------------------------------------------------------------------
// A small synthetic tree. It has every shape the checks care about: an exact and
// a ranged direct dependency, a nested copy that wins over the hoisted one, a
// dependency found by walking UP from a nested package, and a platform-only
// optional package.
// ---------------------------------------------------------------------------

const INTEGRITY = `sha512-${'A'.repeat(86)}==`;

const entry = (name, version, extra = {}) => ({
  version,
  resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`,
  integrity: INTEGRITY,
  ...extra,
});

const REAL_PKG = {
  name: '@fixture/functions',
  version: '0.0.0',
  private: true,
  type: 'module',
  engines: { node: '>=24' },
  '//': 'a note that must not reach the artifact',
  scripts: { build: 'never-run-in-the-cloud' },
  dependencies: { alpha: '1.2.3', beta: '^2.0.0' },
  devDependencies: { '@fixture/data': 'workspace:*' },
};

function fixture() {
  // Cloned: deployManifest hands back the SAME dependencies object it was given, and
  // the mutation cases below edit it.
  const manifest = deployManifest(structuredClone(REAL_PKG));
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': {
        name: manifest.name,
        version: manifest.version,
        dependencies: { ...manifest.dependencies },
        engines: { ...manifest.engines },
      },
      'node_modules/alpha': entry('alpha', '1.2.3', {
        dependencies: { gamma: '^1.0.0' },
        optionalDependencies: { '@native/linux-x64': '1.0.0' },
      }),
      'node_modules/beta': entry('beta', '2.4.0', { dependencies: { gamma: '^2.0.0' } }),
      'node_modules/beta/node_modules/gamma': entry('gamma', '2.0.0', {
        dependencies: { delta: '1.0.0' },
      }),
      'node_modules/gamma': entry('gamma', '1.0.1'),
      'node_modules/delta': entry('delta', '1.0.0'),
      'node_modules/@native/linux-x64': entry('@native/linux-x64', '1.0.0', {
        optional: true,
        os: ['linux'],
        cpu: ['x64'],
      }),
    },
  };
  return { manifest, lock };
}

describe('deployManifest', () => {
  it('emits exactly the seven fields the artifact carries, in a fixed order', () => {
    // Byte-level: this string is what every `prepare-deploy.mjs` writes, and what
    // a lockfile is generated from. A reordered or added key changes neither npm's
    // verdict nor the bundle, but it must be a deliberate edit of this module.
    expect(JSON.stringify(deployManifest(REAL_PKG))).toBe(
      '{"name":"@fixture/functions","version":"0.0.0","private":true,"type":"module",' +
        '"main":"index.js","engines":{"node":">=24"},' +
        '"dependencies":{"alpha":"1.2.3","beta":"^2.0.0"}}',
    );
  });

  it('never carries devDependencies, scripts or notes into the artifact', () => {
    const manifest = deployManifest(REAL_PKG);
    expect(manifest).not.toHaveProperty('devDependencies');
    expect(manifest).not.toHaveProperty('scripts');
    expect(manifest).not.toHaveProperty('//');
  });
});

describe('satisfiesSpec', () => {
  // Each spec shape gets a pair that must match AND a near-miss that must not —
  // a table of matches alone cannot show where a range stops.
  const cases = [
    ['14.7.0', '14.7.0', true],
    ['14.7.1', '14.7.0', false],
    ['14.6.9', '14.7.0', false],
    ['9.4.1', '^9.4.1', true],
    ['9.12.0', '^9.4.1', true],
    ['9.4.0', '^9.4.1', false],
    ['10.0.0', '^9.4.1', false],
    ['0.34.5', '^0.34.0', true],
    ['0.35.0', '^0.34.0', false],
    ['1.34.0', '^0.34.0', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['5.3.9', '~5.3.0', true],
    ['5.4.0', '~5.3.0', false],
    ['5.2.9', '~5.3.0', false],
  ];
  it.each(cases)('%s against %s → %s', (version, spec, expected) => {
    expect(satisfiesSpec(version, spec)).toBe(expected);
  });

  it.each([
    ['1.0.0', '>=1.0.0'],
    ['1.0.0', '*'],
    ['1.0.0', 'latest'],
    ['1.0.0', '1.x'],
    ['1.0.0', '^1.0.0 || ^2.0.0'],
    ['1.0.0', 'catalog:'],
    ['1.0.0', 'workspace:*'],
    ['1.0.0-beta.1', '^1.0.0'],
  ])('cannot tell for %s against %s, and says so instead of guessing', (version, spec) => {
    expect(satisfiesSpec(version, spec)).toBeNull();
  });
});

describe('checkDeployLock', () => {
  it('accepts a lockfile that matches the emitted manifest', () => {
    const { manifest, lock } = fixture();
    expect(checkDeployLock(manifest, lock)).toEqual([]);
  });

  /** One mutation, and the fragment its report must contain. */
  const mutations = [
    {
      name: 'a manifest dependency bumped without the lock',
      mutate: ({ manifest }) => (manifest.dependencies.alpha = '1.2.4'),
      expected: 'dependency `alpha` is `1.2.4` in the manifest but `1.2.3` in the lockfile',
    },
    {
      name: 'a manifest range widened without the lock',
      mutate: ({ manifest }) => (manifest.dependencies.beta = '^3.0.0'),
      expected: 'dependency `beta` is `^3.0.0` in the manifest but `^2.0.0` in the lockfile',
    },
    {
      name: 'a dependency added to the manifest',
      mutate: ({ manifest }) => (manifest.dependencies.epsilon = '1.0.0'),
      expected: 'dependency `epsilon` (`1.0.0`) is in the manifest but not in the lockfile',
    },
    {
      name: 'a dependency removed from the manifest',
      mutate: ({ manifest }) => delete manifest.dependencies.beta,
      expected: 'dependency `beta` is in the lockfile but not in the manifest',
    },
    {
      name: 'a locked version that no longer satisfies an exact pin',
      mutate: ({ lock }) => (lock.packages['node_modules/alpha'].version = '1.2.4'),
      expected: 'locks `alpha@1.2.4`, which does not satisfy `1.2.3`',
    },
    {
      name: 'a locked version outside its range',
      mutate: ({ lock }) => (lock.packages['node_modules/beta'].version = '3.0.0'),
      expected: 'locks `beta@3.0.0`, which does not satisfy `^2.0.0`',
    },
    {
      name: 'a direct dependency with no entry',
      mutate: ({ lock }) => delete lock.packages['node_modules/beta'],
      expected: 'dependency `beta` has no `node_modules/beta` entry',
    },
    {
      name: 'a spec shape the check does not understand',
      mutate: ({ manifest, lock }) => {
        manifest.dependencies.beta = '>=2';
        lock.packages[''].dependencies.beta = '>=2';
      },
      expected: 'cannot tell whether `beta@2.4.0` satisfies `>=2`',
    },
    {
      name: 'a lock entry with no integrity',
      mutate: ({ lock }) => delete lock.packages['node_modules/gamma'].integrity,
      expected: '`node_modules/gamma` has no sha512 integrity (got `(nothing)`)',
    },
    {
      name: 'a lock entry with a sha1 integrity',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/gamma'].integrity = 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk='),
      expected: '`node_modules/gamma` has no sha512 integrity',
    },
    {
      name: 'a lock entry with a truncated sha512',
      mutate: ({ lock }) => (lock.packages['node_modules/gamma'].integrity = 'sha512-AAAA=='),
      expected: '`node_modules/gamma` has no sha512 integrity',
    },
    {
      name: 'a lock entry resolved from another host',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/delta'].resolved =
          'https://registry.example.test/delta/-/delta-1.0.0.tgz'),
      expected:
        '`node_modules/delta` is resolved from `https://registry.example.test/delta/-/delta-1.0.0.tgz`',
    },
    {
      // The prefix test must not be satisfiable by a host that merely STARTS with
      // the registry's name.
      name: 'a lock entry resolved from a look-alike host',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/delta'].resolved =
          'https://registry.npmjs.org.example.test/delta/-/delta-1.0.0.tgz'),
      expected: '`node_modules/delta` is resolved from',
    },
    {
      name: 'a lock entry resolved over plain http',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/delta'].resolved =
          'http://registry.npmjs.org/delta/-/delta-1.0.0.tgz'),
      expected: '`node_modules/delta` is resolved from',
    },
    {
      name: 'a lock entry with no resolved URL',
      mutate: ({ lock }) => delete lock.packages['node_modules/delta'].resolved,
      expected: '`node_modules/delta` is resolved from `(nothing)`',
    },
    {
      name: 'a git dependency',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/delta'].resolved =
          'git+ssh://git@github.com/example/delta.git#0123456789abcdef'),
      expected: '`node_modules/delta` is resolved from',
    },
    {
      name: 'a linked package',
      mutate: ({ lock }) =>
        (lock.packages['node_modules/delta'] = { resolved: '../delta', link: true }),
      expected: '`node_modules/delta` is not a registry install',
    },
    {
      name: 'a workspace-style path',
      mutate: ({ lock }) => (lock.packages['packages/delta'] = entry('delta', '1.0.0')),
      expected: '`packages/delta` is not a registry install',
    },
    {
      name: 'a transitive dependency the lockfile does not hold',
      mutate: ({ lock }) => delete lock.packages['node_modules/delta'],
      expected:
        '`node_modules/beta/node_modules/gamma` needs `delta` (dependencies), which the lockfile does not hold',
    },
    {
      name: 'a platform package dropped from the lockfile',
      mutate: ({ lock }) => delete lock.packages['node_modules/@native/linux-x64'],
      expected:
        '`node_modules/alpha` needs `@native/linux-x64` (optionalDependencies), which the lockfile does not hold',
    },
    {
      name: 'the lockfile of another package',
      mutate: ({ lock }) => {
        lock.name = '@fixture/other';
        lock.packages[''].name = '@fixture/other';
      },
      expected: 'is the lockfile of `@fixture/other`, but the manifest is `@fixture/functions`',
    },
    {
      name: 'a changed engines range',
      mutate: ({ manifest }) => (manifest.engines = { node: '>=26' }),
      expected: 'records engines {"node":">=24"}, but the manifest\'s are {"node":">=26"}',
    },
    {
      name: 'a root entry that gained devDependencies',
      mutate: ({ lock }) => (lock.packages[''].devDependencies = { vitest: '^4.0.0' }),
      expected: 'root entry declares `devDependencies`',
    },
    {
      name: 'an older lockfile format',
      mutate: ({ lock }) => (lock.lockfileVersion = 2),
      expected: 'not an npm lockfile v3 (lockfileVersion is 2)',
    },
    {
      name: 'a lockfile with no root entry',
      mutate: ({ lock }) => delete lock.packages[''],
      expected: 'has no root package entry',
    },
  ];

  it.each(mutations)('reports $name', ({ mutate, expected }) => {
    const subject = fixture();
    mutate(subject);
    const problems = checkDeployLock(subject.manifest, subject.lock);
    expect(problems.join('\n')).toContain(expected);
  });

  it('reports exactly one problem for a single-entry defect, not a cascade', () => {
    // A report that buries the cause under follow-on noise is as good as none.
    const { manifest, lock } = fixture();
    delete lock.packages['node_modules/gamma'].integrity;
    expect(checkDeployLock(manifest, lock)).toHaveLength(1);
  });

  it('resolves a nested package before the hoisted one, and walks up for the rest', () => {
    // `beta` needs gamma ^2 and finds its OWN nested copy; that copy needs `delta`
    // and finds it two levels up. Removing only the hoisted gamma must still leave
    // beta satisfied — and leave alpha, which needed the hoisted one, reported.
    const { manifest, lock } = fixture();
    delete lock.packages['node_modules/gamma'];
    expect(checkDeployLock(manifest, lock)).toEqual([
      '`node_modules/alpha` needs `gamma` (dependencies), which the lockfile does not hold',
    ]);
  });
});

describe('copyDeployLock / inspectDeployLock', () => {
  let root;
  let locksDir;
  let deployDir;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'deploy-lock-test-'));
    locksDir = join(root, 'locks');
    deployDir = join(root, 'artifact');
    mkdirSync(deployDir, { recursive: true });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const writeLock = (codebase, content) => {
    mkdirSync(join(locksDir, codebase), { recursive: true });
    writeFileSync(join(locksDir, codebase, LOCK_FILENAME), content);
  };

  it('copies the committed lockfile into the artifact byte for byte', () => {
    const { manifest, lock } = fixture();
    // Deliberately NOT the formatting JSON.stringify would produce on a re-write:
    // the artifact must carry npm's bytes, never a re-serialisation of them.
    const bytes = `${JSON.stringify(lock, null, 4)}\n\n`;
    writeLock('fixture', bytes);

    const result = copyDeployLock('fixture', manifest, deployDir, { locksDir });

    expect(readFileSync(join(deployDir, LOCK_FILENAME), 'utf8')).toBe(bytes);
    expect(result).toEqual({
      source: 'tools/deploy-env/locks/fixture/package-lock.json',
      packages: 6,
    });
  });

  it('throws when the lockfile is missing, naming the codebase and the refresh command', () => {
    const { manifest } = fixture();
    let thrown;
    try {
      copyDeployLock('fixture', manifest, deployDir, { locksDir });
    } catch (err) {
      if (!(err instanceof DeployLockError)) throw err;
      thrown = err;
    }
    expect(thrown, 'a missing lockfile must throw DeployLockError').toBeInstanceOf(DeployLockError);
    expect(thrown.codebase).toBe('fixture');
    expect(thrown.message).toContain("the 'fixture' deploy artifact has no committed lockfile");
    expect(thrown.message).toContain('tools/deploy-env/locks/fixture/package-lock.json');
    expect(thrown.message).toContain(`${REFRESH_COMMAND} fixture`);
    expect(readdirSync(deployDir)).toEqual([]);
  });

  it('throws on a stale lockfile, lists what differs, and writes nothing', () => {
    const { manifest, lock } = fixture();
    writeLock('fixture', JSON.stringify(lock, null, 2));
    manifest.dependencies.alpha = '1.2.4'; // bumped; the lock was not refreshed

    let thrown;
    try {
      copyDeployLock('fixture', manifest, deployDir, { locksDir });
    } catch (err) {
      if (!(err instanceof DeployLockError)) throw err;
      thrown = err;
    }
    expect(thrown, 'a stale lockfile must throw DeployLockError').toBeInstanceOf(DeployLockError);
    expect(thrown.codebase).toBe('fixture');
    expect(thrown.problems).toEqual([
      'dependency `alpha` is `1.2.4` in the manifest but `1.2.3` in the lockfile',
    ]);
    expect(thrown.message).toContain("the package.json the 'fixture' deploy artifact ships");
    expect(thrown.message).toContain('  - dependency `alpha` is `1.2.4` in the manifest');
    expect(thrown.message).toContain(`${REFRESH_COMMAND} fixture`);
    expect(readdirSync(deployDir)).toEqual([]);
  });

  it('throws on a lockfile that is not JSON', () => {
    const { manifest } = fixture();
    writeLock('fixture', '<<<<<<< HEAD\n{}\n');
    expect(() => copyDeployLock('fixture', manifest, deployDir, { locksDir })).toThrow(
      DeployLockError,
    );
    expect(inspectDeployLock('fixture', manifest, { locksDir }).problems[0]).toMatch(
      /^is not valid JSON/,
    );
  });

  it.each(['../storage', 'a/b', '', 'Storage', '.'])(
    'refuses %j as a codebase name instead of using it as a path',
    (name) => {
      const { manifest } = fixture();
      expect(() => copyDeployLock(name, manifest, deployDir, { locksDir })).toThrow(
        DeployLockError,
      );
    },
  );

  it('check mode reports a stale codebase and passes an untouched one', () => {
    const { manifest, lock } = fixture();
    const pkgDir = (name, deps) => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(
        join(root, name, 'package.json'),
        JSON.stringify({ ...REAL_PKG, dependencies: deps }),
      );
    };
    pkgDir('fresh', manifest.dependencies);
    pkgDir('stale', { ...manifest.dependencies, alpha: '1.2.4' });
    writeLock('fresh', JSON.stringify(lock));
    writeLock('stale', JSON.stringify(lock));
    const read = (name) =>
      inspectDeployLock(
        name,
        deployManifest(JSON.parse(readFileSync(join(root, name, 'package.json'), 'utf8'))),
        { locksDir },
      ).problems;
    expect(read('fresh')).toEqual([]);
    expect(read('stale')).toEqual([
      'dependency `alpha` is `1.2.4` in the manifest but `1.2.3` in the lockfile',
    ]);
  });

  it('finds lockfile folders that belong to no codebase', () => {
    writeLock('storage', '{}');
    writeLock('renamed-away', '{}');
    writeFileSync(join(locksDir, 'README.md'), 'a file is not a codebase folder');
    expect(orphanLockDirs(['storage'], locksDir)).toEqual(['renamed-away']);
    expect(orphanLockDirs(['storage'], join(root, 'absent'))).toEqual([]);
  });
});

describe('the refresh / check CLI', () => {
  it('derives every codebase and its package directory from the deploy configs', () => {
    const packages = artifactPackages();
    expect(packages.map((p) => p.codebase).sort()).toEqual(Object.keys(CODEBASES).sort());
    expect(packages.length).toBeGreaterThanOrEqual(9);
    expect(Object.fromEntries(packages.map((p) => [p.codebase, p.pkgDir]))).toMatchObject({
      storage: 'apps/functions',
      nfe: 'apps/nfe/functions',
      'mercado-livre': 'apps/mercado-livre/functions',
    });
  });

  it('refuses a deploy config with no prepare-deploy line instead of skipping the codebase', () => {
    expect(() => artifactPackages(() => JSON.stringify({ functions: [] }))).toThrow(
      DeployLockError,
    );
  });

  it('parses its arguments, and rejects what it does not know', () => {
    const known = ['storage', 'nfe'];
    expect(parseArgs([], known)).toEqual({ mode: 'refresh', fresh: false, names: [] });
    expect(parseArgs(['nfe', '--fresh'], known)).toEqual({
      mode: 'refresh',
      fresh: true,
      names: ['nfe'],
    });
    expect(parseArgs(['--check', 'storage'], known)).toEqual({
      mode: 'check',
      fresh: false,
      names: ['storage'],
    });
    expect(() => parseArgs(['nope'], known)).toThrow(/unknown codebase nope/);
    expect(() => parseArgs(['--force'], known)).toThrow(/unknown option --force/);
    expect(() => parseArgs(['--check', '--fresh'], known)).toThrow(/cannot be combined/);
  });

  it('generates lockfiles without running install scripts, from the public registry', () => {
    expect(NPM_LOCK_COMMAND).toMatch(/^npm install --package-lock-only --ignore-scripts /);
    expect(NPM_LOCK_COMMAND).toContain('--registry=https://registry.npmjs.org/');
    expect(NPM_LOCK_COMMAND).toContain('--lockfile-version=3');
  });

  it('every committed lockfile passes the offline check', () => {
    // The same call `pnpm functions:lock:check` makes. The per-file assertions and
    // their mutation cases live in packages/config-eslint/rules/
    // runtime-deps-pinned.test.js; this is the CLI's own path over the real files.
    const results = checkLocks(artifactPackages());
    expect(results.filter((r) => r.problems.length > 0)).toEqual([]);
    expect(results.every((r) => r.packages > 50)).toBe(true);
  });

  it('is wired to the two root pnpm scripts the refusal message quotes', () => {
    const scripts = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).scripts;
    expect(REFRESH_COMMAND).toBe('pnpm functions:lock');
    expect(scripts['functions:lock']).toBe('node tools/deploy-env/deploy-lock-cli.mjs');
    expect(scripts['functions:lock:check']).toBe(
      'node tools/deploy-env/deploy-lock-cli.mjs --check',
    );
  });

  it('documents the refresh, the check and what the cloud build does with the file', () => {
    const doc = readFileSync(join(REPO_ROOT, 'tools/deploy-env/CI-DEPLOY.md'), 'utf8');
    expect(doc).toMatch(/^## Locked dependencies$/m);
    expect(doc).toContain('pnpm functions:lock');
    expect(doc).toContain('pnpm functions:lock:check');
    expect(doc).toContain('pnpm functions:lock --fresh');
    expect(doc).toContain('tools/deploy-env/locks/<codebase>/package-lock.json');
  });
});
