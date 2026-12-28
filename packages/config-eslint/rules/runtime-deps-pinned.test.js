import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  artifactPackages,
  emittedManifest,
  orphanLockDirs,
} from '../../../tools/deploy-env/deploy-lock-cli.mjs';
import {
  REFRESH_COMMAND,
  checkDeployLock,
  lockPathRel,
} from '../../../tools/deploy-env/deploy-lock.mjs';
import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';

/**
 * Repo invariant: in a **deploy-artifact manifest**, the Firebase SDK specs are
 * pinned to an EXACT version, and that version equals the `pnpm-workspace.yaml`
 * catalog's.
 *
 * Why this needs a guard at all. Each `scripts/prepare-deploy.mjs` emits a minimal
 * `package.json` carrying its `dependencies` **verbatim**, and every
 * `firebase.*.deploy.json` sets `ignore: ["node_modules"]` — so the cloud build
 * installs the dependencies itself, from what the artifact says. Two things decide
 * what it installs, and this file guards both:
 *
 *  1. **The specs** (first `describe`). The artifact used to carry the dependency
 *     list and no lockfile, so a RANGE resolved to whatever was newest at deploy
 *     time. That is not theoretical: `firebase-functions@7.3.2` — a PATCH over
 *     7.3.0 — moved `express` from `^4.21.0` to `^5.2.1` (an Express major). With
 *     `^7.3.0` in the artifacts and 7.3.0 in `pnpm-lock.yaml`, every function
 *     deployed after 2026-07-28 ran Express 5 in production while CI still tested
 *     Express 4, and no signal existed anywhere. The exact pins stay: a lockfile is
 *     GENERATED from these specs, so a range would let a routine refresh move an SDK
 *     that nobody meant to bump, away from the version `pnpm-lock.yaml` tests.
 *
 *  2. **The whole tree** (second `describe`). Every artifact now carries a committed
 *     `package-lock.json` (`tools/deploy-env/locks/<codebase>/`), copied in by
 *     `copyDeployLock`, so the cloud `npm ci` installs that exact tree and verifies
 *     each tarball against its recorded integrity. A lockfile that is missing, out
 *     of step with the emitted manifest, or pointing anywhere but the public
 *     registry is caught here on every PR — and again by the predeploy hook.
 *
 * This is a test rather than an ESLint rule for the same reason as
 * `env-example-location.test.js`: the invariant spans several files and compares them
 * against a YAML file, which ESLint (one JS/TS file at a time) never sees. Failing the
 * test fails CI exactly like a lint error would.
 *
 * Scope note: the OTHER runtime deps in these same blocks
 * (`@google-cloud/firestore`, `sharp`, `xmllint-wasm`) still carry `^` ranges. The
 * lockfile holds them at one version, so they no longer float in the cloud; they
 * move when a lockfile is refreshed, which is a reviewed diff. That is a deliberate,
 * known carve-out — the two SDKs below are the ones whose transitive tree reaches
 * every trigger. Extending the exact-pin guard is a one-line change to `PINNED`.
 */

/**
 * The two packages whose version must be deliberate. Both are esbuild `external`
 * in every codebase's `build.mjs`, so the artifact's spec — not the bundle — decides
 * what actually executes in the cloud.
 */
const PINNED = ['firebase-admin', 'firebase-functions'];

/**
 * The manifests that exist today. Discovery below is a glob, so a NEW codebase is
 * covered automatically and does not need adding here; this list exists only as an
 * anchor, so a glob that silently stops matching fails loudly instead of vacuously
 * passing over an empty set.
 */
const KNOWN_ARTIFACT_MANIFESTS = [
  'apps/amazon/functions/package.json',
  'apps/functions/package.json',
  'apps/loja-integrada/functions/package.json',
  'apps/mercado-livre/functions/package.json',
  'apps/melhor-envio/functions/package.json',
  'apps/mercado-pago/functions/package.json',
  'apps/nfe/functions/package.json',
  'apps/shopee/functions/package.json',
  'apps/whatsapp/functions/package.json',
];

/** Exact semver — no `^`, `~`, `x`, range, `catalog:`, `workspace:*` or URL. */
const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Ask git rather than walking the filesystem — same reasoning as
 * `env-example-location.test.js`: a walk needs a skip-list, and the directories it
 * must skip (`node_modules`, `.deploy/`, the gitignored `.old/` Flutter reference,
 * `.claude/worktrees` checkouts) are exactly the ones that produce false positives.
 * The `--others` pass catches a new manifest before it is committed.
 *
 * ⚠️ The `:(glob)` prefix is load-bearing, and so is `**` rather than `*`. Git has
 * TWO pathspec dialects and they disagree about `/`:
 *   - **default** (no magic) matches with wildmatch WITHOUT `WM_PATHNAME`, so a bare
 *     `*` DOES cross `/` — `*functions/package.json` finds all nine.
 *   - **`:(glob)`** sets `WM_PATHNAME`, so `*` stops at `/` and only `**` crosses it.
 * Both dialects can express this correctly, but each is a trap in the other's terms:
 * `:(glob)*functions/package.json` matches NOTHING, and the plausible-looking
 * `apps/` + `**` + `/functions/package.json` WITHOUT `:(glob)` silently returns only
 * FOUR — it drops `apps/functions/package.json`, the storage codebase, because there
 * `**` has no directory to match. A reviewer misread the default form as the glob
 * form, which is reason enough to spell the dialect out rather than lean on the
 * default. (The glob is split across backticks above for a dull reason: the literal
 * two-star-slash sequence would CLOSE this block comment.)
 *
 * `:(glob)apps/**` + `/functions/package.json` therefore matches
 * `apps/functions/package.json` AND every `apps/<channel>/functions/package.json`,
 * and nothing else in the repo. If you change this, re-check it against BOTH the
 * nine-manifest anchor test below and a deliberately renamed codebase.
 */
function findArtifactManifests() {
  return gitLsFiles(':(glob)apps/**/functions/package.json');
}

/**
 * Read one spec out of the `pnpm-workspace.yaml` catalog.
 *
 * A line-anchored regex, not a YAML parse: this workspace declares only `eslint` and
 * `vitest`, and the precedent in this directory is to reach for `git` rather than add
 * a dependency. The catalog is a flat two-space-indented `name: version` map, and
 * anchoring to that shape means a malformed read returns `undefined` and fails the
 * assertion rather than silently matching something else.
 */
function catalogSpec(name) {
  const yaml = readFileSync(resolve(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8');
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = yaml.match(new RegExp(`^ {2}'?${escaped}'?: *(\\S+)$`, 'm'));
  return match?.[1];
}

/** The `dependencies` block ONLY — that is what `prepare-deploy.mjs` copies. */
function runtimeDeps(relPath) {
  const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, relPath), 'utf8'));
  return pkg.dependencies ?? {};
}

const FIX = [
  'Fix: pin it to the exact version, and bump `pnpm-workspace.yaml`s catalog plus',
  'ALL of these manifests in the same commit, then run `pnpm install`:',
  ...KNOWN_ARTIFACT_MANIFESTS.map((p) => `  - ${p}`),
].join('\n');

describe('deploy-artifact runtime deps are pinned exactly', () => {
  it('finds every known artifact manifest', () => {
    // Anchor for the glob. If this fails, the pathspec above stopped matching and
    // every other assertion in this file is passing over an empty set.
    const found = new Set(findArtifactManifests());
    const missing = KNOWN_ARTIFACT_MANIFESTS.filter((p) => !found.has(p));
    expect(
      missing,
      [
        'These deploy-artifact manifests were not found by the git pathspec.',
        'Either they moved (update KNOWN_ARTIFACT_MANIFESTS) or the pathspec',
        '`:(glob)apps/**/functions/package.json` no longer matches them — in which case this',
        'whole guard silently stopped checking anything:',
        ...missing.map((p) => `  - ${p}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('the catalog pins both SDKs exactly', () => {
    // The catalog drives the lockfile (`catalogMode: strict`), i.e. what CI tests.
    // A range here means CI's version drifts on any re-resolve, so the artifacts
    // could be exact and still not match what was tested.
    for (const name of PINNED) {
      const spec = catalogSpec(name);
      expect(spec, `\`${name}\` is missing from the pnpm-workspace.yaml catalog.`).toBeDefined();
      expect(
        EXACT_SEMVER.test(spec),
        `pnpm-workspace.yaml catalog has \`${name}: ${spec}\` — must be an exact version.\n${FIX}`,
      ).toBe(true);
    }
  });

  it('declares both SDKs in every artifact manifest', () => {
    // Without this, a manifest that DROPPED `firebase-functions` from `dependencies`
    // would sail through the exactness check below — there would simply be no spec
    // to test. A vacuous pass here is worse than a failure: the artifact would build
    // and the cloud install would resolve the SDK as an undeclared transitive dep.
    const offenders = [];
    for (const relPath of findArtifactManifests()) {
      const deps = runtimeDeps(relPath);
      for (const name of PINNED) {
        if (!(name in deps)) offenders.push(`${relPath} → missing \`${name}\``);
      }
    }
    expect(
      offenders,
      [
        'Every Cloud Functions deploy artifact must declare both Firebase SDKs in its',
        '`dependencies` (the block prepare-deploy.mjs copies verbatim):',
        ...offenders.map((o) => `  - ${o}`),
      ].join('\n'),
    ).toEqual([]);
  });

  it('pins both SDKs to the exact catalog version in every artifact manifest', () => {
    const expected = Object.fromEntries(PINNED.map((name) => [name, catalogSpec(name)]));
    const offenders = [];

    for (const relPath of findArtifactManifests()) {
      const deps = runtimeDeps(relPath);
      for (const name of PINNED) {
        const spec = deps[name];
        if (spec === undefined) continue; // reported by the previous test
        if (!EXACT_SEMVER.test(spec)) {
          offenders.push(`${relPath} → \`${name}: ${spec}\` is not an exact version`);
        } else if (spec !== expected[name]) {
          offenders.push(
            `${relPath} → \`${name}: ${spec}\` disagrees with the catalog (${expected[name]})`,
          );
        }
      }
    }

    expect(
      offenders,
      [
        'A deploy lockfile is generated from these specs, so a range or a disagreeing pin',
        'lets a refresh install an SDK version CI never tested (firebase-functions@7.3.2',
        'moved express 4→5 in a PATCH release exactly this way).',
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        FIX,
      ].join('\n'),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The committed lockfile each artifact carries (tools/deploy-env/locks/<codebase>)
// ---------------------------------------------------------------------------

/** Parse one codebase's committed lockfile. */
function readLock(codebase) {
  return JSON.parse(readFileSync(resolve(REPO_ROOT, lockPathRel(codebase)), 'utf8'));
}

/**
 * The SDK versions a lockfile installs that are not the catalog's. Separate from
 * `checkDeployLock` on purpose: that one compares a lockfile with ITS manifest,
 * this one compares it with what the workspace tests.
 */
function sdkPinOffenders(codebase, lock, expected) {
  const offenders = [];
  for (const name of PINNED) {
    const version = lock.packages?.[`node_modules/${name}`]?.version;
    if (version !== expected[name]) {
      offenders.push(
        `${lockPathRel(codebase)} → locks \`${name}@${version}\`, the catalog pins ${expected[name]}`,
      );
    }
  }
  return offenders;
}

const LOCK_FIX = [
  `Fix: run \`${REFRESH_COMMAND}\` (or \`${REFRESH_COMMAND} <codebase>\`), review the diff and`,
  'commit the lockfiles in the same commit as the manifest change. See',
  'tools/deploy-env/CI-DEPLOY.md → "Locked dependencies".',
].join('\n');

describe('every deploy artifact carries a committed lockfile', () => {
  const packages = artifactPackages();

  it('every artifact manifest belongs to a codebase, and every codebase has a lockfile', () => {
    // Two discoveries that must agree: the git glob over the manifests (first
    // describe) and the deploy configs (`artifactPackages`). A manifest no deploy
    // config names would ship with nothing checking its lockfile; a codebase with
    // no manifest would be checked against nothing.
    const fromConfigs = packages.map((p) => `${p.pkgDir}/package.json`).sort();
    expect(fromConfigs).toEqual([...findArtifactManifests()].sort());
    expect(fromConfigs).toEqual([...KNOWN_ARTIFACT_MANIFESTS].sort());

    // Asked of git, not the filesystem: a lockfile that exists on this machine but
    // is gitignored would pass here and be absent in CI and at deploy time.
    const committed = new Set(gitLsFiles(':(glob)tools/deploy-env/locks/*/package-lock.json'));
    const missing = packages.map((p) => lockPathRel(p.codebase)).filter((p) => !committed.has(p));
    expect(
      missing,
      [
        'These codebases have no lockfile git can see:',
        ...missing.map((p) => `  - ${p}`),
        '',
        LOCK_FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('holds no lockfile folder for a codebase that no longer exists', () => {
    expect(orphanLockDirs(packages.map((p) => p.codebase))).toEqual([]);
  });

  it('each lockfile matches the manifest its prepare-deploy.mjs emits', () => {
    // The same judgement the predeploy hook makes — every entry a sha512-verified
    // tarball from the public registry, the root entry equal to the emitted
    // manifest, the tree complete. Here it runs on every PR, before a deploy.
    const offenders = [];
    for (const { codebase, pkgDir } of packages) {
      const problems = checkDeployLock(emittedManifest(pkgDir), readLock(codebase));
      for (const problem of problems) offenders.push(`${lockPathRel(codebase)} ${problem}`);
    }
    expect(
      offenders,
      [
        'A deploy lockfile is out of step with the package.json its artifact ships, so the',
        "cloud `npm ci` would refuse the install (or install something this repo can't verify):",
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        LOCK_FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('locks a real tree, not a stub', () => {
    // Anti-vacuity: the per-entry checks above pass trivially over an empty
    // `packages` map. The two SDKs alone pull in well over a hundred packages.
    for (const { codebase } of packages) {
      const count = Object.keys(readLock(codebase).packages).length - 1;
      expect(count, `${lockPathRel(codebase)} locks only ${count} packages`).toBeGreaterThan(100);
    }
    // The cloud is linux-x64 and the refresh usually runs elsewhere: the platform
    // binary of the one native dependency must be in the tree that ships.
    expect(Object.keys(readLock('storage').packages)).toContain(
      'node_modules/@img/sharp-linux-x64',
    );
  });

  it('locks both SDKs at the catalog pin', () => {
    const expected = Object.fromEntries(PINNED.map((name) => [name, catalogSpec(name)]));
    const offenders = packages.flatMap(({ codebase }) =>
      sdkPinOffenders(codebase, readLock(codebase), expected),
    );
    expect(
      offenders,
      [
        'A deploy lockfile installs a Firebase SDK version other than the one the catalog',
        'pins — i.e. other than the one pnpm-lock.yaml and CI run:',
        '',
        ...offenders.map((o) => `  - ${o}`),
        '',
        LOCK_FIX,
      ].join('\n'),
    ).toEqual([]);
  });

  it('every prepare-deploy.mjs emits the shared manifest and ships its own lockfile', () => {
    // The lockfile check above is only as good as its premise: that the manifest
    // `emittedManifest` computes IS the one the script writes, and that the script
    // copies THIS codebase's lockfile. A script that went back to building the
    // manifest inline, or dropped the copy, would deploy exactly as before this
    // guard existed while every other assertion here stayed green.
    const offenders = [];
    for (const { codebase, pkgDir } of packages) {
      const rel = `${pkgDir}/scripts/prepare-deploy.mjs`;
      const source = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
      const required = [
        'const deployPkg = deployManifest(realPkg);',
        `const lock = copyDeployLock('${codebase}', deployPkg, deployDir);`,
        "writeFileSync(join(deployDir, 'package.json'), JSON.stringify(deployPkg, null, 2) + '\\n');",
      ];
      for (const line of required) {
        if (!source.includes(line)) offenders.push(`${rel} → missing \`${line}\``);
      }
      if (/dependencies:\s*realPkg\.dependencies/.test(source)) {
        offenders.push(`${rel} → builds a manifest inline instead of calling deployManifest`);
      }
    }
    expect(offenders).toEqual([]);
  });

  describe('mutations of the real files are each reported', () => {
    // Run against a real codebase's manifest and lockfile (cloned, never written
    // back), so these prove the guard bites on the shapes npm actually writes —
    // not only on the synthetic tree in tools/deploy-env/deploy-lock.test.js.
    const CODEBASE = 'storage';
    const pkgDir = packages.find((p) => p.codebase === CODEBASE).pkgDir;
    const subject = () => ({
      manifest: structuredClone(emittedManifest(pkgDir)),
      lock: structuredClone(readLock(CODEBASE)),
    });
    /** A transitive package: no manifest names it, so only the entry checks can see it. */
    const TRANSITIVE = 'node_modules/express';

    it('the untouched pair passes', () => {
      const { manifest, lock } = subject();
      expect(checkDeployLock(manifest, lock)).toEqual([]);
      expect(lock.packages[TRANSITIVE], `${TRANSITIVE} is the mutation target`).toBeDefined();
    });

    it('a manifest dependency bumped without the lock', () => {
      const { manifest, lock } = subject();
      const was = manifest.dependencies['firebase-functions'];
      manifest.dependencies['firebase-functions'] = '99.0.0';
      expect(checkDeployLock(manifest, lock)).toEqual([
        `dependency \`firebase-functions\` is \`99.0.0\` in the manifest but \`${was}\` in the lockfile`,
      ]);
    });

    it('a manifest dependency added without the lock', () => {
      const { manifest, lock } = subject();
      manifest.dependencies['left-pad'] = '1.3.0';
      expect(checkDeployLock(manifest, lock)).toEqual([
        'dependency `left-pad` (`1.3.0`) is in the manifest but not in the lockfile',
      ]);
    });

    it('a manifest dependency removed without the lock', () => {
      const { manifest, lock } = subject();
      delete manifest.dependencies.sharp;
      expect(checkDeployLock(manifest, lock)).toEqual([
        'dependency `sharp` is in the lockfile but not in the manifest',
      ]);
    });

    it('a lock entry with no integrity', () => {
      const { manifest, lock } = subject();
      delete lock.packages[TRANSITIVE].integrity;
      expect(checkDeployLock(manifest, lock)).toEqual([
        `\`${TRANSITIVE}\` has no sha512 integrity (got \`(nothing)\`)`,
      ]);
    });

    it('a lock entry resolved from another host', () => {
      const { manifest, lock } = subject();
      const moved = lock.packages[TRANSITIVE].resolved.replace(
        'https://registry.npmjs.org/',
        'https://registry.example.test/',
      );
      lock.packages[TRANSITIVE].resolved = moved;
      expect(checkDeployLock(manifest, lock)).toEqual([
        `\`${TRANSITIVE}\` is resolved from \`${moved}\`, not https://registry.npmjs.org/`,
      ]);
    });

    it('an SDK moved in the lockfile alone', () => {
      const { manifest, lock } = subject();
      const expected = Object.fromEntries(PINNED.map((name) => [name, catalogSpec(name)]));
      expect(sdkPinOffenders(CODEBASE, lock, expected)).toEqual([]);
      lock.packages['node_modules/firebase-admin'].version = '99.0.0';
      expect(sdkPinOffenders(CODEBASE, lock, expected)).toEqual([
        `${lockPathRel(CODEBASE)} → locks \`firebase-admin@99.0.0\`, the catalog pins ${expected['firebase-admin']}`,
      ]);
      // …and the manifest check sees it too: the exact pin no longer holds.
      expect(checkDeployLock(manifest, lock)).toEqual([
        `locks \`firebase-admin@99.0.0\`, which does not satisfy \`${expected['firebase-admin']}\``,
      ]);
    });
  });
});
