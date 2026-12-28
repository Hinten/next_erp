import { bundle } from '../build.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { mkdirSync, rmSync, readFileSync, writeFileSync, symlinkSync, existsSync } from 'node:fs';
import { copyDeployLock, deployManifest } from '../../../../tools/deploy-env/deploy-lock.mjs';
import { copyDeployEnv } from '../../../../tools/deploy-env/env-files.mjs';

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = resolve(pkgDir, '..', '..', '..');
const deployDir = join(repoRoot, '.deploy', 'melhor-envio-functions');

rmSync(deployDir, { recursive: true, force: true });
mkdirSync(deployDir, { recursive: true });

const region = await bundle(join(deployDir, 'index.js'));
const realPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const deployPkg = deployManifest(realPkg);
// The committed lockfile goes in FIRST: a missing or stale one throws here, before
// the artifact has a package.json, so a refused build is not deployable by hand.
// With it the cloud `npm ci` installs exactly the committed tree instead of
// resolving one at deploy time — see tools/deploy-env/deploy-lock.mjs.
const lock = copyDeployLock('melhor-envio', deployPkg, deployDir);
writeFileSync(join(deployDir, 'package.json'), JSON.stringify(deployPkg, null, 2) + '\n');

const copiedEnv = copyDeployEnv(pkgDir, deployDir);
const realNodeModules = join(pkgDir, '..', 'node_modules');
if (existsSync(realNodeModules)) {
  symlinkSync(realNodeModules, join(deployDir, 'node_modules'), 'junction');
} else {
  console.warn(
    'warning: apps/melhor-envio/node_modules not found — run `pnpm install` before deploying',
  );
}

// eslint-disable-next-line no-console -- deploy script progress output
console.log(
  `prepared .deploy/melhor-envio-functions — region=${region}, ` +
    `deps=${Object.keys(realPkg.dependencies).join(', ')}, ` +
    `lock=${lock.packages} packages, ` +
    `env=${copiedEnv.length ? copiedEnv.join(' + ') : 'none'}`,
);
