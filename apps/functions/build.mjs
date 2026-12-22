import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { loadBuildEnv, requireBuildRegion } from '../../tools/deploy-env/build-env.mjs';

// Bundle the Cloud Functions, inlining the function region at build time.
// Firebase can't read `process.env`/params/`.env` during codebase analysis (where
// setGlobalOptions runs), so the region is baked into the bundle here.
//
// The region is a non-secret PER-PROJECT value, never a constant: it must equal
// the Storage bucket's region or the gen2 (Eventarc) trigger silently never
// fires. It is deliberately NOT sourced from `.env.local` — that file holds
// secrets that must never be loaded into the deploy/build process — and it has
// NO default, so a missing FUNCTIONS_REGION stops the build instead of inlining
// a region nobody chose. See requireBuildRegion in tools/deploy-env.

// Resolve paths from THIS file's location, never the cwd: the deploy predeploy
// runs `node apps/functions/scripts/prepare-deploy.mjs` from the repo root, which
// calls bundle() below — so cwd is not the package directory.
const pkgDir = dirname(fileURLToPath(import.meta.url));

/**
 * Bundle src/index.ts into a single ESM file at `outfile`; returns the region
 * that was inlined. Only firebase-admin / firebase-functions / sharp stay
 * external — everything else, including @delfrance/data & @delfrance/schemas, is
 * bundled in, so the deployed package needs just those three runtime deps.
 */
export async function bundle(outfile) {
  // Optional repo-root `.env.functions` supplies the build-time vars below when
  // they are not exported in the deploy shell. A real export still wins, and a
  // missing file is a no-op — see tools/deploy-env/build-env.mjs.
  loadBuildEnv();
  const region = requireBuildRegion('FUNCTIONS_REGION');
  // Service accounts allowed to enqueue AND dispatch this codebase's task
  // functions, comma-separated. Inlined for the same reason as the region above
  // — `onTaskDispatched`'s `invoker` option is read during Firebase's codebase
  // analysis, before any env exists — and per PROJECT, so it cannot be a
  // constant. ⚠️ The list is AUTHORITATIVE: a deploy REPLACES the members of
  // both bindings it drives, so it must name every enqueuer. See DEPLOY.md.
  const tasksInvoker = process.env.TASKS_INVOKER_SA || '';
  if (!tasksInvoker) {
    console.warn(
      '[build] TASKS_INVOKER_SA is unset — `invoker` will be OMITTED from every ' +
        'onTaskDispatched, leaving roles/run.invoker + roles/cloudtasks.enqueuer to ' +
        'the manual gcloud grants in DEPLOY.md.',
    );
  }
  await build({
    entryPoints: [join(pkgDir, 'src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    external: [
      'firebase-admin',
      'firebase-admin/*',
      'firebase-functions',
      'firebase-functions/*',
      // The balanço aggregate imports expression builders from
      // `@google-cloud/firestore/pipelines`; keep the whole package external (it
      // ships transitively via firebase-admin + as a direct dep), never bundled.
      '@google-cloud/firestore',
      '@google-cloud/firestore/*',
      'sharp',
    ],
    define: {
      'process.env.FUNCTIONS_REGION': JSON.stringify(region),
      'process.env.TASKS_INVOKER_SA': JSON.stringify(tasksInvoker),
      // Dedicated identity for ML preflight. Absence keeps both MCP surfaces closed.
      'process.env.ERP_MCP_ML_SERVICE_ACCOUNT': JSON.stringify(
        process.env.ERP_MCP_ML_SERVICE_ACCOUNT || '',
      ),
    },
    // ESM output has no `require`, but the CommonJS deps bundled with the product
    // assistant's `@delfrance/ai` (`@google/genai` → google-auth-library, gaxios,
    // ws…) call it for Node builtins — at LOAD time, so without a real one every
    // function of this codebase fails to start ("Dynamic require of
    // "child_process" is not supported"). `node -e "import(…)"` does not show it:
    // `-e` puts a global `require` in scope; load the bundle as a module instead.
    // The nested codebases' build.mjs carry the same banner.
    banner: {
      js: "import { createRequire as __fnCreateRequire } from 'node:module';\nconst require = __fnCreateRequire(import.meta.url);",
    },
  });
  return region;
}

// Run directly (`node build.mjs` / `pnpm --filter @delfrance/functions build`):
// write dist/index.js for local inspection. The deploy does NOT use dist/ — it
// uses scripts/prepare-deploy.mjs, which bundles into the generated .deploy/
// artifact alongside a minimal, workspace-free package.json.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bundle(join(pkgDir, 'dist/index.js'));
}
