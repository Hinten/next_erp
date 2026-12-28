/**
 * The committed `package-lock.json` every Cloud Functions deploy artifact carries.
 *
 * Fourth sibling in this package. `env-files.mjs` owns which `.env*` files may sit
 * inside an artifact, `build-env.mjs` where the build-time env may come from,
 * `preflight.mjs` whether that env is fit to deploy; this one owns WHICH VERSIONS
 * the cloud installs.
 *
 * ## WHY
 *
 * Each `prepare-deploy.mjs` emits a minimal `package.json` and every
 * `firebase.<codebase>.deploy.json` ignores `node_modules`, so the cloud build
 * installs the dependencies itself. Without a lockfile in the artifact the Node.js
 * buildpack first GENERATES one (`npm install --package-lock-only`) and then runs
 * `npm ci` against it — so the whole transitive tree is resolved at deploy time, to
 * versions no CI lane ever ran. With a `package-lock.json` in the artifact that
 * generation step is skipped and `npm ci` installs exactly the committed tree,
 * verifying each tarball against its recorded `integrity`. (Read from the
 * buildpack's source — see `CI-DEPLOY.md` → "Locked dependencies" for the lines.)
 *
 * ## WHERE THE LOCKFILES LIVE, AND WHY NOT BESIDE EACH CODEBASE
 *
 * `tools/deploy-env/locks/<codebase>/package-lock.json`, one folder per codebase.
 * A lockfile describes the manifest the script EMITS, not the one in the package
 * directory: `apps/functions/package.json` is a pnpm workspace manifest with
 * `workspace:*` devDependencies, so a `package-lock.json` beside it would read —
 * to a person and to every tool that pairs the two files — as a stale npm lock of
 * the wrong manifest. Here they sit beside the code that validates and refreshes
 * them, and all nine are reviewed in one place.
 *
 * ## WHY THIS THROWS RATHER THAN WARNS
 *
 * A stale lockfile is not a degraded deploy, it is a failed one: `npm ci` refuses
 * to install when `package.json` and the lockfile disagree, so the artifact would
 * upload and then die in Cloud Build. Refusing in the predeploy hook says the same
 * thing minutes earlier and names the command that fixes it.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The one filename npm and the buildpack look for. */
export const LOCK_FILENAME = 'package-lock.json';

/** `tools/deploy-env/locks` — one `<codebase>/package-lock.json` below it. */
export const LOCKS_DIR = join(HERE, 'locks');

/** The same folder as a repo-relative path, for messages. */
export const LOCKS_DIR_REL = 'tools/deploy-env/locks';

/** The only host a locked tarball may come from. */
export const REGISTRY_ORIGIN = 'https://registry.npmjs.org/';

/** What an operator runs to regenerate the lockfiles; quoted in every refusal. */
export const REFRESH_COMMAND = 'pnpm functions:lock';

/**
 * A lockfile that is missing, unreadable or out of step with the emitted manifest.
 *
 * Named so callers can narrow on it (root `CLAUDE.md` rule 6: no generic catch).
 */
export class DeployLockError extends Error {
  /**
   * @param {string} codebase
   * @param {string} message
   * @param {string[]} [problems]
   */
  constructor(codebase, message, problems = []) {
    super(message);
    this.name = 'DeployLockError';
    this.codebase = codebase;
    this.problems = problems;
  }
}

/**
 * The `package.json` a deploy artifact carries — the single definition, shared by
 * all nine `prepare-deploy.mjs`, the refresh script and the backstop test, so the
 * manifest a lockfile is generated from is by construction the one that ships.
 *
 * `dependencies` is copied verbatim from the package's own manifest: it already
 * holds exactly the bundle's externals, none of them `workspace:*`. No
 * devDependencies and no scripts, so the cloud installs those and builds nothing.
 *
 * @param {{name: string, version: string, engines?: object, dependencies?: Record<string, string>}} realPkg
 */
export function deployManifest(realPkg) {
  return {
    name: realPkg.name,
    version: realPkg.version,
    private: true,
    type: 'module',
    main: 'index.js',
    engines: realPkg.engines,
    dependencies: realPkg.dependencies,
  };
}

/** Repo-relative path of one codebase's lockfile, for messages. */
export function lockPathRel(codebase) {
  return `${LOCKS_DIR_REL}/${codebase}/${LOCK_FILENAME}`;
}

const PLAIN_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
const SUPPORTED_SPEC = /^([\^~]?)(\d+)\.(\d+)\.(\d+)$/;

/**
 * Does a locked version satisfy a manifest spec?
 *
 * Deliberately NOT a semver implementation: this package declares no runtime
 * dependency, and the artifact manifests only ever use an exact version, `^x.y.z`
 * or `~x.y.z`. Anything else returns `null` ("cannot tell"), which the caller
 * reports — so a new spec shape forces a deliberate extension here instead of
 * being waved through.
 *
 * @returns {boolean | null}
 */
export function satisfiesSpec(version, spec) {
  const s = SUPPORTED_SPEC.exec(spec);
  const v = PLAIN_VERSION.exec(version);
  if (!s || !v) return null;
  const [op, ...floor] = [s[1], Number(s[2]), Number(s[3]), Number(s[4])];
  const got = [Number(v[1]), Number(v[2]), Number(v[3])];
  const cmp = got[0] - floor[0] || got[1] - floor[1] || got[2] - floor[2];
  if (op === '') return cmp === 0;
  if (cmp < 0) return false;
  if (op === '~') return got[0] === floor[0] && got[1] === floor[1];
  // Caret: the leftmost non-zero component may not change.
  if (floor[0] > 0) return got[0] === floor[0];
  if (floor[1] > 0) return got[0] === 0 && got[1] === floor[1];
  return cmp === 0;
}

/** `node_modules/a`, `node_modules/@s/a`, and any depth of nesting below them. */
const INSTALL_PATH = /^node_modules\/(?:@[^/]+\/)?[^/]+(?:\/node_modules\/(?:@[^/]+\/)?[^/]+)*$/;

/** sha512 is 64 bytes: 86 base64 characters plus `==`. */
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;

/** The dependency blocks the emitted manifest never has. */
const FOREIGN_ROOT_BLOCKS = ['devDependencies', 'optionalDependencies', 'peerDependencies'];

/**
 * Where npm would find `name` when required from the package at `fromPath`: its
 * own `node_modules`, then each ancestor's, up to the root.
 */
function resolveInLock(packages, fromPath, name) {
  let base = fromPath;
  for (;;) {
    const candidate = `${base === '' ? '' : `${base}/`}node_modules/${name}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (base === '') return undefined;
    const cut = base.lastIndexOf('/node_modules/');
    base = cut === -1 ? '' : base.slice(0, cut);
  }
}

const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Every way `lock` fails to be a lockfile for `manifest`. Empty = it is one.
 *
 * Offline and structural on purpose: it answers "would `npm ci` accept this, and
 * install only registry tarballs it can verify?" without asking the registry, so
 * the predeploy hook, the `check` mode and the CI backstop all give the same answer
 * on every machine.
 *
 * @param {ReturnType<typeof deployManifest>} manifest
 * @param {any} lock  The parsed `package-lock.json`.
 * @returns {string[]}
 */
export function checkDeployLock(manifest, lock) {
  const problems = [];
  const packages = lock?.packages;
  if (lock?.lockfileVersion !== 3 || typeof packages !== 'object' || packages === null) {
    return [`not an npm lockfile v3 (lockfileVersion is ${JSON.stringify(lock?.lockfileVersion)})`];
  }
  const root = packages[''];
  if (typeof root !== 'object' || root === null) {
    return ['has no root package entry (`packages[""]`)'];
  }

  // ---- 1. The root entry is the emitted manifest ---------------------------
  if (lock.name !== manifest.name || root.name !== manifest.name) {
    problems.push(
      `is the lockfile of \`${root.name ?? lock.name}\`, but the manifest is \`${manifest.name}\``,
    );
  }
  if (root.version !== manifest.version) {
    problems.push(
      `records version \`${root.version}\`, but the manifest's is \`${manifest.version}\``,
    );
  }
  if (!sameJson(root.engines, manifest.engines)) {
    problems.push(
      `records engines ${JSON.stringify(root.engines ?? null)}, but the manifest's are ` +
        JSON.stringify(manifest.engines ?? null),
    );
  }
  for (const block of FOREIGN_ROOT_BLOCKS) {
    if (root[block] !== undefined) {
      problems.push(`root entry declares \`${block}\`, which the emitted manifest never has`);
    }
  }

  // ---- 2. Dependency by dependency: added, removed, changed, unsatisfied ----
  const wanted = manifest.dependencies ?? {};
  const locked = root.dependencies ?? {};
  for (const [name, spec] of Object.entries(wanted)) {
    if (!Object.hasOwn(locked, name)) {
      problems.push(
        `dependency \`${name}\` (\`${spec}\`) is in the manifest but not in the lockfile`,
      );
      continue;
    }
    if (locked[name] !== spec) {
      problems.push(
        `dependency \`${name}\` is \`${spec}\` in the manifest but \`${locked[name]}\` in the lockfile`,
      );
      continue;
    }
    const entry = packages[`node_modules/${name}`];
    if (!entry) {
      problems.push(`dependency \`${name}\` has no \`node_modules/${name}\` entry`);
      continue;
    }
    const ok = satisfiesSpec(String(entry.version), spec);
    if (ok === null) {
      problems.push(
        `cannot tell whether \`${name}@${entry.version}\` satisfies \`${spec}\`: only exact, ` +
          '`^x.y.z` and `~x.y.z` specs are understood (extend `satisfiesSpec` deliberately)',
      );
    } else if (!ok) {
      problems.push(`locks \`${name}@${entry.version}\`, which does not satisfy \`${spec}\``);
    }
  }
  for (const name of Object.keys(locked)) {
    if (!Object.hasOwn(wanted, name)) {
      problems.push(`dependency \`${name}\` is in the lockfile but not in the manifest`);
    }
  }

  // ---- 3. Every locked package is a verifiable public-registry tarball ------
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '') continue;
    if (!INSTALL_PATH.test(path) || entry.link === true) {
      problems.push(`\`${path}\` is not a registry install (a link, a workspace or a local path)`);
      continue;
    }
    if (typeof entry.version !== 'string' || entry.version === '') {
      problems.push(`\`${path}\` records no version`);
    }
    if (typeof entry.resolved !== 'string' || !entry.resolved.startsWith(REGISTRY_ORIGIN)) {
      problems.push(
        `\`${path}\` is resolved from \`${entry.resolved ?? '(nothing)'}\`, not ${REGISTRY_ORIGIN}`,
      );
    }
    if (typeof entry.integrity !== 'string' || !SHA512_INTEGRITY.test(entry.integrity)) {
      problems.push(
        `\`${path}\` has no sha512 integrity (got \`${entry.integrity ?? '(nothing)'}\`)`,
      );
    }
  }

  // ---- 4. The tree is complete ----------------------------------------------
  // A dependency (or an OPTIONAL one — the platform binaries of a native module)
  // that a locked package names but the lockfile does not hold would be silently
  // absent after `npm ci`. npm has dropped other-platform optional packages from
  // regenerated lockfiles before; the cloud is linux-x64 and the refresh usually
  // runs elsewhere, so this is checked rather than assumed.
  for (const [path, entry] of Object.entries(packages)) {
    for (const block of ['dependencies', 'optionalDependencies']) {
      for (const name of Object.keys(entry[block] ?? {})) {
        if (resolveInLock(packages, path, name) === undefined) {
          problems.push(
            `\`${path === '' ? '(root)' : path}\` needs \`${name}\` (${block}), which the lockfile does not hold`,
          );
        }
      }
    }
  }

  return problems;
}

/** A codebase name is a path segment here, so it is checked like one. */
const CODEBASE_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Read and judge one codebase's lockfile without throwing on a bad one.
 *
 * @param {string} codebase
 * @param {ReturnType<typeof deployManifest>} manifest
 * @param {{locksDir?: string}} [options]  `locksDir` is a test seam.
 * @returns {{file: string, text: string | null, packages: number, problems: string[], missing: boolean}}
 */
export function inspectDeployLock(codebase, manifest, { locksDir = LOCKS_DIR } = {}) {
  if (!CODEBASE_NAME.test(codebase ?? '')) {
    throw new DeployLockError(String(codebase), `'${codebase}' is not a codebase name`);
  }
  const file = join(locksDir, codebase, LOCK_FILENAME);
  if (!existsSync(file)) {
    return { file, text: null, packages: 0, problems: ['is missing'], missing: true };
  }
  const text = readFileSync(file, 'utf8');
  let lock;
  try {
    lock = JSON.parse(text);
  } catch (err) {
    // Narrowed (rule 6): a file that is not JSON is a stale-lock report; anything
    // else is a bug and keeps its stack.
    if (!(err instanceof SyntaxError)) throw err;
    return {
      file,
      text,
      packages: 0,
      problems: [`is not valid JSON (${err.message})`],
      missing: false,
    };
  }
  const problems = checkDeployLock(manifest, lock);
  const packages = Math.max(0, Object.keys(lock?.packages ?? {}).length - 1);
  return { file, text, packages, problems, missing: false };
}

/** The refusal text: which codebase, which file, what is wrong, how to fix it. */
export function describeLockProblems(codebase, problems, missing) {
  const rel = lockPathRel(codebase);
  const head = missing
    ? `the '${codebase}' deploy artifact has no committed lockfile (${rel} is missing).`
    : `${rel} does not match the package.json the '${codebase}' deploy artifact ships:`;
  return [
    head,
    ...(missing ? [] : problems.map((p) => `  - ${p}`)),
    '',
    `Refresh it with \`${REFRESH_COMMAND} ${codebase}\` (or \`${REFRESH_COMMAND}\` for every codebase),`,
    'review the diff and commit the result. See tools/deploy-env/CI-DEPLOY.md → "Locked dependencies".',
  ].join('\n');
}

/**
 * Copy a codebase's committed lockfile into its deploy artifact, byte for byte —
 * or THROW when it is missing or disagrees with the manifest being emitted (a
 * dependency added, removed or changed without refreshing the lock).
 *
 * Call it with the object that is written as the artifact's `package.json`.
 *
 * @param {string} codebase   e.g. 'mercado-livre' — the lockfile's folder name.
 * @param {ReturnType<typeof deployManifest>} manifest
 * @param {string} deployDir  e.g. <root>/.deploy/mercado-livre-functions
 * @param {{locksDir?: string}} [options]
 * @returns {{source: string, packages: number}} for the progress log.
 */
export function copyDeployLock(codebase, manifest, deployDir, options = {}) {
  const { text, packages, problems, missing } = inspectDeployLock(codebase, manifest, options);
  if (problems.length > 0 || text === null) {
    throw new DeployLockError(
      codebase,
      `prepare-deploy: refusing to build the artifact — ${describeLockProblems(codebase, problems, missing)}`,
      problems,
    );
  }
  writeFileSync(join(deployDir, LOCK_FILENAME), text);
  return { source: lockPathRel(codebase), packages };
}
