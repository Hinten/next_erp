import { bundle } from '../build.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, rmSync, readFileSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { copyDeployLock, deployManifest } from '../../../../tools/deploy-env/deploy-lock.mjs';
import { copyDeployEnv } from '../../../../tools/deploy-env/env-files.mjs';
import { addRuntimeNodeOptions } from '../../../../tools/deploy-env/runtime-node-options.mjs';

// Builds the deploy artifact for the `mercado-livre` Cloud Functions codebase.
// Run as the deploy `predeploy` hook (`node
// apps/mercado-livre/functions/scripts/prepare-deploy.mjs`) from the repo root;
// firebase.mercado-livre.deploy.json points `source` at the generated folder.
// Same mechanics as apps/nfe/functions (esbuild bundle + minimal package.json +
// node_modules junction), minus the NF-e on-disk data assets.

// apps/mercado-livre/functions (this script lives in .../functions/scripts/).
const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = resolve(pkgDir, '..', '..', '..');

// Artifact at <root>/.deploy/mercado-livre-functions — the SAME directory depth
// as <root>/apps/mercado-livre, whose node_modules the junction below points at
// (apps/mercado-livre/functions has no own node_modules; it is part of
// @delfrance/mercado-livre-app). pnpm's RELATIVE symlinks resolve through the
// junction only at that matching depth.
const deployDir = join(repoRoot, '.deploy', 'mercado-livre-functions');

rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });

// 1. Bundle the function (single self-contained ESM file).
const region = await bundle(join(deployDir, 'index.js'));

// 2. Minimal, workspace-free package.json — the 2 runtime deps only
//    (firebase-admin / firebase-functions). No devDependencies, no `workspace:*`,
//    no build script, so the gen2 buildpack `npm install` resolves cleanly.
const realPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const deployPkg = deployManifest(realPkg);
// The committed lockfile goes in FIRST: a missing or stale one throws here, before
// the artifact has a package.json, so a refused build is not deployable by hand.
// With it the cloud `npm ci` installs exactly the committed tree instead of
// resolving one at deploy time — see tools/deploy-env/deploy-lock.mjs.
const lock = copyDeployLock('mercado-livre', deployPkg, deployDir);
writeFileSync(join(deployDir, 'package.json'), JSON.stringify(deployPkg, null, 2) + '\n');

// 2b. Copy the optional runtime env file into the artifact — this is what makes a
//     deploy-time flag (MERCADO_LIVRE_STOCK_SYNC_ENABLED and friends) survive a
//     redeploy instead of needing `gcloud run services update` after every one.
//     firebase loads `.env` + `.env.<projectId>` from the source dir at deploy; the
//     operator-authored source name is `.env.deploy` (or `.env.deploy.<projectId>`)
//     and the copy strips the `.deploy` infix. The allowlist is anchored and a
//     `.env.secrets*` fails the hook outright — see tools/deploy-env/env-files.mjs.
//     (#764 introduced this copy inline and single-file; it now routes through the
//     shared classifier so all five deploy scripts agree and the per-project
//     variant works.)
const copiedEnv = copyDeployEnv(pkgDir, deployDir);

// 2c. Cap V8's young generation. Every function here runs on 256 MiB, and V8's own
//     default can take 64 MiB of that for short-lived objects: a full price run ended
//     in an out-of-memory on 2026-12-29. The measurements, and why this cannot be set
//     from our own code, are in tools/deploy-env/runtime-node-options.mjs. With no
//     operator env file it adds nothing, because a new file would make firebase drop
//     the live variables; CI builds the artifact that way, so this only warns.
const nodeOptionsFiles = addRuntimeNodeOptions(deployDir, '--max-semi-space-size=4');
if (copiedEnv.length === 0) {
  console.warn(
    'warning: no .env.deploy file, so the NODE_OPTIONS memory cap was not added — ' +
      'see apps/mercado-livre/functions/DEPLOY.md',
  );
}

// 3. Junction the app's installed node_modules so firebase-tools' LOCAL trigger
//    analysis can find + spawn the Functions SDK; kept OUT of the upload by
//    `ignore: ["node_modules"]`. The cloud reinstalls the minimal deps.
const realNodeModules = join(pkgDir, '..', 'node_modules');
if (existsSync(realNodeModules)) {
  symlinkSync(realNodeModules, join(deployDir, 'node_modules'), 'junction');
} else {
  console.warn(
    'warning: apps/mercado-livre/node_modules not found — run `pnpm install` before deploying',
  );
}

// eslint-disable-next-line no-console -- deploy script progress output
console.log(
  `prepared .deploy/mercado-livre-functions — region=${region}, ` +
    `deps=${Object.keys(realPkg.dependencies).join(', ')}, ` +
    `lock=${lock.packages} packages, ` +
    `env=${copiedEnv.length ? copiedEnv.join(' + ') : 'none'}, ` +
    `node-options=${nodeOptionsFiles.length ? `added to ${nodeOptionsFiles.join(' + ')}` : 'not added'}`,
);
