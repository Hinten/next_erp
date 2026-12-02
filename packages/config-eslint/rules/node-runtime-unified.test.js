import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, gitLsFiles } from './lib/repo-scan.js';

/**
 * Repo invariant: ONE Node.js major for every surface the repo controls, and
 * `.nvmrc` names it.
 *
 * ## Why this needs a guard at all
 *
 * Until #2251 the repo ran four Node versions at once, and nothing said so:
 *
 * - Cloud Functions deployed on `nodejs22`, because a June 2026 commit bumped
 *   `nodejs20` → `nodejs22` "to clear the Node 20 deprecation warning" and every
 *   later codebase copied the value — never a decision against 24.
 * - Every CI lane ran `node-version: '22'`.
 * - The eleven App Hosting backends ran Node 24 (24.19.0 on staging), a backend
 *   setting chosen in the console that no file in the repo records.
 * - The two emulator configs still said `nodejs20`, and all nine esbuild bundles
 *   targeted `node20`.
 *
 * So the App Hosting code was never tested on the version it ran on, and the
 * version difference that mattered — Node 22 pins OpenSSL's TLS security level at
 * 1 while Node 24 uses level 2, which rejects sub-2048-bit keys from a SEFAZ host —
 * would first have shown up in a deployed backend. Each pin drifted by COPY, one
 * file at a time, so the only durable fix is a single authority every copy is
 * checked against.
 *
 * ## What is checked against `.nvmrc`
 *
 * 1. every functions entry in a tracked `firebase*.json` — deploy, tasks AND the
 *    emulator configs, since the emulator lanes should exercise the runtime that ships;
 * 2. every `actions/setup-node` step in `.github/` — and no `node-version-file`,
 *    so the version stays greppable in the YAML a reviewer reads;
 * 3. the esbuild `target` in every `build.mjs`;
 * 4. `engines.node` in every tracked `package.json` that declares one — the root and
 *    the nine functions manifests, which `prepare-deploy.mjs` copies verbatim into
 *    each deploy artifact. It is `>=<major>`, a RANGE: `apphosting-pnpm-pinned`
 *    explains why an exact pin would break every contributor on another patch;
 * 5. the App Hosting runtime recorded in ADR 0013's cutover runbook.
 *
 * ## What is deliberately NOT checked, and why
 *
 * - **App Hosting itself.** `apphosting.yaml` has no runtime field (`runConfig` is
 *   cpu/memory/instances/concurrency/VPC only). The runtime is a backend setting,
 *   chosen at creation with `firebase apphosting:backends:create --runtime
 *   nodejs<major>` and changed later in the console's Settings tab. The repo can
 *   only record it, so check 5 pins the RUNBOOK; the live setting is a human check.
 * - **The `changes` scope jobs.** They run `.github/scripts/e2e-affected.mjs` with no
 *   setup-node, on whatever Node `ubuntu-latest` ships. That script is plain Node
 *   that runs on any supported major, and a setup-node there would add its cost to
 *   every run of every lane for nothing.
 * - **`actions/github-script`.** It executes on the Node its own `action.yml`
 *   declares, not on ours.
 * - **The Playwright container.** Its image ships its own Node; the e2e jobs run
 *   setup-node on top of it anyway, so check 2 already covers what runs there.
 *
 * Moving to the next major is therefore one `.nvmrc` edit plus the edits this test
 * lists, plus the two human steps nothing here can see: the App Hosting backends'
 * Settings tab, and a redeploy of every functions codebase.
 *
 * This is a test rather than an ESLint rule for the same reason as
 * `runtime-deps-pinned.test.js`: the invariant spans JSON, YAML, JS and Markdown,
 * and ESLint sees one JS/TS file at a time.
 */

/** Read a tracked file, LF-normalised: `core.autocrlf=true` checks out CRLF on Windows. */
function read(relPath) {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
}

/** The single authority. A bare major (`24`), never a full version. */
function authorityMajor() {
  const raw = read('.nvmrc').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `.nvmrc is \`${raw}\` — it must be a bare major (e.g. \`24\`). Every other surface ` +
        'is compared against it, and none of them names a patch release.',
    );
  }
  return raw;
}

/**
 * Anchors. Discovery below is by glob, so a NEW file is covered without being
 * added here; these lists exist so a glob that silently stops matching fails
 * loudly instead of vacuously passing over an empty set.
 */
const KNOWN_FUNCTIONS_CONFIGS = [
  'firebase.e2e.json',
  'firebase.functions.deploy.json',
  'firebase.functions.json',
  'firebase.nfe.deploy.json',
  'firebase.shopee.tasks.json',
];
const KNOWN_SETUP_NODE_WORKFLOWS = [
  '.github/workflows/ci.yml',
  '.github/workflows/ci-nfe.yml',
  '.github/workflows/e2e-reusable.yml',
  '.github/workflows/nfe-epec-scheduled.yml',
];
const KNOWN_BUILD_SCRIPTS = [
  'apps/functions/build.mjs',
  'apps/nfe/functions/build.mjs',
  'apps/mercado-livre/functions/build.mjs',
];
const KNOWN_ENGINES_MANIFESTS = [
  'package.json',
  'apps/functions/package.json',
  'apps/nfe/functions/package.json',
  'apps/amazon/functions/package.json',
];
const ADR_0013 = 'apps/docs/src/content/docs/adr/0013-firebase-project-migration.md';

/** Every `{ file, codebase, runtime }` functions entry across the tracked firebase configs. */
function functionsEntries() {
  const entries = [];
  for (const file of gitLsFiles('firebase*.json')) {
    const config = JSON.parse(read(file));
    if (!config.functions) continue;
    const list = Array.isArray(config.functions) ? config.functions : [config.functions];
    for (const fn of list) {
      entries.push({ file, codebase: fn.codebase ?? '(default)', runtime: fn.runtime });
    }
  }
  return entries;
}

/**
 * Every `actions/setup-node` step, with the version it pins.
 *
 * A line scan, like `lib/workflow-scan.js` and for the same reason: a YAML parser
 * keys `on:` as the boolean `true` and other guards have passed vacuously on that.
 * A step runs from its `- ` line to the next line at or left of the dash's column;
 * full-line comments are skipped so a `node-version` named in prose never counts.
 */
function setupNodeSteps() {
  const files = gitLsFiles([
    '.github/workflows/*.yml',
    '.github/workflows/*.yaml',
    '.github/actions/**/action.yml',
    '.github/actions/**/action.yaml',
  ]);
  const steps = [];
  for (const file of files) {
    const lines = read(file).split('\n');
    lines.forEach((line, i) => {
      if (/^\s*#/.test(line) || !/\buses:\s*['"]?actions\/setup-node@/.test(line)) return;
      // The step's own `- ` line: this one (`- uses: …`) or the nearest one above it.
      let start = i;
      while (start > 0 && !/^\s*-\s/.test(lines[start])) start -= 1;
      const dashCol = lines[start].indexOf('-');
      let end = start + 1;
      while (end < lines.length) {
        const l = lines[end];
        const blank = !l.trim() || /^\s*#/.test(l);
        if (!blank && l.search(/\S/) <= dashCol) break;
        end += 1;
      }
      const body = lines.slice(start, end).filter((l) => !/^\s*#/.test(l));
      const version = body.map((l) => l.match(/^\s*node-version\s*:\s*(.+?)\s*$/)).find(Boolean);
      const versionFile = body.some((l) => /^\s*node-version-file\s*:/.test(l));
      steps.push({
        where: `${file}:${i + 1}`,
        file,
        version: version ? version[1].replace(/^['"]|['"]$/g, '') : null,
        versionFile,
      });
    });
  }
  return steps;
}

/** Every esbuild `target` literal in every tracked `build.mjs`. */
function buildTargets() {
  return gitLsFiles('**/build.mjs').map((file) => ({
    file,
    targets: [...read(file).matchAll(/\btarget\s*:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
  }));
}

/** Every tracked `package.json` declaring `engines.node`. */
function enginesManifests() {
  return gitLsFiles(['package.json', '**/package.json'])
    .map((file) => {
      const pkg = JSON.parse(read(file));
      return { file, node: pkg.engines?.node };
    })
    .filter((m) => m.node !== undefined);
}

describe('one Node.js major everywhere, named by .nvmrc', () => {
  const major = authorityMajor();

  it('every firebase functions entry runs nodejs<major>', () => {
    const entries = functionsEntries();
    const files = new Set(entries.map((e) => e.file));
    for (const known of KNOWN_FUNCTIONS_CONFIGS) {
      expect(files.has(known), `${known} declares no functions entry — did discovery break?`).toBe(
        true,
      );
    }
    const wrong = entries.filter((e) => e.runtime !== `nodejs${major}`);
    expect(
      wrong.map((e) => `${e.file} › codebase ${e.codebase}: runtime ${e.runtime ?? '(unset)'}`),
      [
        `Every functions entry must say \`"runtime": "nodejs${major}"\`, because .nvmrc says ${major}.`,
        '',
        'An unset runtime is wrong too: the Firebase CLI then falls back to the source',
        "package.json's engines.node, which is a range and names no runtime.",
        'To move every surface at once, change .nvmrc and follow this test.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('every actions/setup-node step pins node-version <major>', () => {
    const steps = setupNodeSteps();
    const files = new Set(steps.map((s) => s.file));
    for (const known of KNOWN_SETUP_NODE_WORKFLOWS) {
      expect(files.has(known), `${known} has no setup-node step — did discovery break?`).toBe(true);
    }
    const wrong = steps.filter((s) => s.versionFile || s.version !== major);
    expect(
      wrong.map((s) =>
        s.versionFile
          ? `${s.where}: node-version-file`
          : `${s.where}: node-version ${s.version ?? '(unset)'}`,
      ),
      [
        `Every setup-node step must say \`node-version: '${major}'\`, because .nvmrc says ${major}.`,
        '',
        'Not `node-version-file`: the version must be readable in the YAML a reviewer',
        'sees, and on a PR the workflow comes from the merge ref while .nvmrc comes from',
        'the head checkout, so the two could disagree inside one run.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('every build.mjs targets node<major>', () => {
    const scripts = buildTargets();
    const files = new Set(scripts.map((s) => s.file));
    for (const known of KNOWN_BUILD_SCRIPTS) {
      expect(files.has(known), `${known} was not found — did discovery break?`).toBe(true);
    }
    const wrong = scripts.filter(
      (s) => s.targets.length === 0 || s.targets.some((t) => t !== `node${major}`),
    );
    expect(
      wrong.map((s) => `${s.file}: target ${s.targets.join(', ') || '(none found)'}`),
      [
        `Every esbuild bundle must say \`target: 'node${major}'\`, because .nvmrc says ${major}`,
        'and the functions it builds deploy on that runtime. A lower target only makes',
        'esbuild down-level syntax the runtime already supports.',
      ].join('\n'),
    ).toEqual([]);
  });

  it('every engines.node is >=<major>', () => {
    const manifests = enginesManifests();
    const files = new Set(manifests.map((m) => m.file));
    for (const known of KNOWN_ENGINES_MANIFESTS) {
      expect(files.has(known), `${known} declares no engines.node — did discovery break?`).toBe(
        true,
      );
    }
    const wrong = manifests.filter((m) => m.node !== `>=${major}`);
    expect(
      wrong.map((m) => `${m.file}: engines.node ${m.node}`),
      [
        `Every engines.node must be \`>=${major}\`, because .nvmrc says ${major}.`,
        '',
        'A range, never an exact version: pnpm refuses a local install when the running',
        'Node does not satisfy it (see apphosting-pnpm-pinned.test.js). The nine functions',
        'manifests are copied into each deploy artifact by prepare-deploy.mjs, and App',
        "Hosting's docs require engines.node to be compatible with the backend runtime.",
      ].join('\n'),
    ).toEqual([]);
  });

  it('ADR 0013 creates every App Hosting backend on nodejs<major>', () => {
    const adr = read(ADR_0013);
    const named = [...adr.matchAll(/--runtime[\s=]+`?(nodejs\d*)/g)].map((m) => m[1]);
    expect(
      named.length,
      [
        `${ADR_0013} names no \`--runtime\` for backend creation.`,
        '',
        'apphosting.yaml cannot pin the runtime, so the cutover runbook is the only place',
        `the repo records it. It must say \`--runtime nodejs${major}\`.`,
      ].join('\n'),
    ).toBeGreaterThan(0);
    expect(
      named.filter((r) => r !== `nodejs${major}`),
      [
        `${ADR_0013} creates a backend on a runtime other than nodejs${major}.`,
        '',
        'The versionless `nodejs` is wrong too: it switches off automatic base image',
        'updates and leaves the Node version to whatever the buildpack resolves.',
      ].join('\n'),
    ).toEqual([]);
  });
});
