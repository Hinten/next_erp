/**
 * Refresh or check the committed lockfiles of the Cloud Functions deploy
 * artifacts (`tools/deploy-env/locks/<codebase>/package-lock.json`).
 *
 *   pnpm functions:lock                  regenerate every lockfile
 *   pnpm functions:lock nfe shopee       …only these codebases
 *   pnpm functions:lock --fresh          discard the current trees and re-resolve
 *   pnpm functions:lock:check            fail when any lockfile is missing or stale
 *
 * `deploy-lock.mjs` holds the rules; this file is the part that needs the codebase
 * table and `npm`, which is why the nine `prepare-deploy.mjs` do not import it.
 *
 * ## REFRESH KEEPS WHAT IT CAN
 *
 * By default the current lockfile is handed to npm, so only what the manifest
 * change requires moves and the diff a reviewer reads is the change that was
 * asked for. `--fresh` starts from nothing and re-resolves the whole tree to the
 * newest versions the ranges allow: a deliberate upgrade of every transitive
 * dependency, to be reviewed and deployed as one.
 *
 * ## CHECK IS OFFLINE
 *
 * `check` never runs npm and never touches the network: it applies
 * `checkDeployLock` to each committed file, the same judgement the predeploy hook
 * and the CI backstop (`runtime-deps-pinned.test.js`) apply.
 */

import { execSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeployLockError,
  LOCK_FILENAME,
  LOCKS_DIR,
  REFRESH_COMMAND,
  REGISTRY_ORIGIN,
  checkDeployLock,
  deployManifest,
  describeLockProblems,
  inspectDeployLock,
  lockPathRel,
} from './deploy-lock.mjs';
import { CODEBASES } from './preflight.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The one npm invocation that writes a lockfile. A constant string, so nothing is
 * ever interpolated into a shell.
 *
 * `--ignore-scripts`: resolving must never run a package's code. `--registry`: a
 * developer's mirror must not end up in `resolved`. `--lockfile-version=3`: the
 * shape `checkDeployLock` reads, whatever the machine's npm default is.
 */
export const NPM_LOCK_COMMAND =
  'npm install --package-lock-only --ignore-scripts --no-audit --no-fund ' +
  `--lockfile-version=3 --registry=${REGISTRY_ORIGIN}`;

/**
 * Every deployable codebase and the package directory its manifest lives in.
 *
 * Nothing is listed here. `CODEBASES` names each codebase and its deploy config,
 * and that config's `prepare-deploy.mjs` predeploy line names the directory — the
 * derivation `.github/scripts/functions-deploy-plan.mjs` uses — so a tenth
 * codebase needs no edit in this file.
 *
 * @param {(file: string) => string} [readConfig]
 * @returns {{codebase: string, pkgDir: string}[]}
 */
export function artifactPackages(
  readConfig = (file) => readFileSync(resolve(REPO_ROOT, file), 'utf8'),
) {
  return Object.entries(CODEBASES).map(([codebase, spec]) => {
    const parsed = JSON.parse(readConfig(spec.deployConfig));
    const blocks = Array.isArray(parsed.functions) ? parsed.functions : [parsed.functions];
    const block = blocks.find((b) => b?.codebase === codebase);
    const prepare = (block?.predeploy ?? [])
      .map((line) => /^node (\S+)\/scripts\/prepare-deploy\.mjs$/.exec(line.trim()))
      .find(Boolean);
    if (!prepare) {
      throw new DeployLockError(
        codebase,
        `${spec.deployConfig} has no \`node <pkg>/scripts/prepare-deploy.mjs\` predeploy line ` +
          `for codebase '${codebase}', so its package directory is unknown`,
      );
    }
    return { codebase, pkgDir: prepare[1] };
  });
}

/** The manifest `<pkgDir>/scripts/prepare-deploy.mjs` emits. */
export function emittedManifest(pkgDir, repoRoot = REPO_ROOT) {
  return deployManifest(JSON.parse(readFileSync(join(repoRoot, pkgDir, 'package.json'), 'utf8')));
}

/** Folders under `locks/` that belong to no codebase — a renamed or removed one. */
export function orphanLockDirs(codebases, locksDir = LOCKS_DIR) {
  if (!existsSync(locksDir)) return [];
  return readdirSync(locksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !codebases.includes(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/**
 * The environment npm runs in: ours, minus every `npm_*` variable.
 *
 * Under `pnpm run` the environment carries pnpm's own settings as `npm_config_*`,
 * and npm reads those as ITS configuration — so the same command would resolve
 * differently from a pnpm script than from a bare shell.
 */
function npmEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)));
}

/**
 * Regenerate one codebase's lockfile from the manifest its script emits.
 *
 * Runs in a throwaway directory OUTSIDE the repo, so neither the workspace's
 * `.npmrc` nor its `node_modules` can influence the resolution.
 *
 * @returns {{codebase: string, packages: number, changed: boolean}}
 */
export function refreshLock({ codebase, pkgDir }, { fresh = false, locksDir = LOCKS_DIR } = {}) {
  const manifest = emittedManifest(pkgDir);
  const target = join(locksDir, codebase, LOCK_FILENAME);
  const before = existsSync(target) ? readFileSync(target, 'utf8') : null;
  const work = mkdtempSync(join(tmpdir(), `functions-lock-${codebase}-`));
  try {
    writeFileSync(join(work, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    if (!fresh && before !== null) copyFileSync(target, join(work, LOCK_FILENAME));
    execSync(NPM_LOCK_COMMAND, {
      cwd: work,
      env: npmEnv(),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    const text = readFileSync(join(work, LOCK_FILENAME), 'utf8').replace(/\r\n/g, '\n');
    // Judge npm's output by the same rules as a committed file BEFORE it replaces
    // one: a mirror in `resolved` or a dropped platform package must not be
    // written and then discovered at deploy time.
    const lock = JSON.parse(text);
    const problems = checkDeployLock(manifest, lock);
    if (problems.length > 0) {
      throw new DeployLockError(
        codebase,
        `npm produced a lockfile for '${codebase}' that this repo refuses (nothing was written):\n` +
          problems.map((p) => `  - ${p}`).join('\n'),
        problems,
      );
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
    return {
      codebase,
      packages: Object.keys(lock.packages).length - 1,
      changed: text !== before,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Judge every requested codebase's committed lockfile. No npm, no network.
 *
 * @returns {{codebase: string, packages: number, problems: string[], missing: boolean}[]}
 */
export function checkLocks(targets, { locksDir = LOCKS_DIR } = {}) {
  return targets.map(({ codebase, pkgDir }) => {
    const { packages, problems, missing } = inspectDeployLock(codebase, emittedManifest(pkgDir), {
      locksDir,
    });
    return { codebase, packages, problems, missing };
  });
}

/** `['--fresh', 'nfe']` → `{ mode, fresh, names }`; throws on anything unknown. */
export function parseArgs(argv, known) {
  const flags = argv.filter((a) => a.startsWith('-'));
  const names = argv.filter((a) => !a.startsWith('-'));
  const unknownFlags = flags.filter((f) => f !== '--check' && f !== '--fresh');
  if (unknownFlags.length > 0) {
    throw new DeployLockError('', `unknown option ${unknownFlags.join(', ')}`);
  }
  const unknown = names.filter((n) => !known.includes(n));
  if (unknown.length > 0) {
    throw new DeployLockError(
      unknown[0],
      `unknown codebase ${unknown.join(', ')}. Known: ${known.join(', ')}`,
    );
  }
  const check = flags.includes('--check');
  const fresh = flags.includes('--fresh');
  if (check && fresh) throw new DeployLockError('', '--check and --fresh cannot be combined');
  return { mode: check ? 'check' : 'refresh', fresh, names };
}

/** True when this module was run directly. Same resolved-path check as preflight.mjs. */
function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return resolve(invoked) === resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  /* eslint-disable no-console -- CLI script: stdout is the interface */
  try {
    const all = artifactPackages();
    const known = all.map((p) => p.codebase);
    const { mode, fresh, names } = parseArgs(process.argv.slice(2), known);
    const targets = names.length > 0 ? all.filter((p) => names.includes(p.codebase)) : all;

    if (mode === 'check') {
      const results = checkLocks(targets);
      const orphans = names.length > 0 ? [] : orphanLockDirs(known);
      for (const r of results) {
        if (r.problems.length === 0) {
          console.log(`✓ ${r.codebase}: ${lockPathRel(r.codebase)} (${r.packages} packages)`);
        } else {
          console.error(`\n✖ ${describeLockProblems(r.codebase, r.problems, r.missing)}\n`);
        }
      }
      for (const name of orphans) {
        console.error(
          `\n✖ ${lockPathRel(name)} belongs to no codebase ` +
            `(known: ${known.join(', ')}). Delete the folder or restore the codebase.\n`,
        );
      }
      const bad = results.filter((r) => r.problems.length > 0).length + orphans.length;
      if (bad > 0) {
        console.error(`✖ ${bad} deploy lockfile problem(s). Refresh with \`${REFRESH_COMMAND}\`.`);
        process.exit(1);
      }
      console.log(`\n✓ ${results.length} deploy lockfile(s) match their emitted manifest`);
    } else {
      for (const target of targets) {
        console.log(`\n— ${target.codebase} (${target.pkgDir})${fresh ? ' — fresh resolve' : ''}`);
        const r = refreshLock(target, { fresh });
        console.log(
          `  ${r.changed ? 'UPDATED' : 'unchanged'}: ${lockPathRel(r.codebase)} (${r.packages} packages)`,
        );
      }
      console.log('\nReview the diff and commit the lockfiles with the manifest change.');
    }
  } catch (err) {
    // Narrowed (rule 6): a DeployLockError is an operator message; anything else —
    // npm failing, a bug — keeps its stack.
    if (!(err instanceof DeployLockError)) throw err;
    console.error(`\n✖ ${err.message}\n`);
    process.exit(1);
  }
  /* eslint-enable no-console */
}
