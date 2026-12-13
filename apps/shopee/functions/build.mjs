import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { loadBuildEnv, requireBuildRegion } from '../../../tools/deploy-env/build-env.mjs';

// Bundle the Shopee Cloud Functions (codebase `shopee`) into a single
// self-contained ESM file, inlining the function region (Firebase reads no env
// during codebase analysis). Externals:
//   - firebase-admin / firebase-functions — provided by the runtime.
// Everything else (@delfrance/*) is inlined. Mirrors
// apps/mercado-pago/functions/build.mjs — no on-disk data assets, so
// prepare-deploy.mjs is just bundle + minimal package.json + node_modules junction.
const pkgDir = dirname(fileURLToPath(import.meta.url));

export async function bundle(outfile) {
  // Optional repo-root `.env.functions` supplies the build-time vars below when
  // they are not exported in the deploy shell. A real export still wins, and a
  // missing file is a no-op — see tools/deploy-env/build-env.mjs.
  loadBuildEnv();
  // Must match the enqueuer's region (lib/shopee/shopeeTasks.ts) or tasks target
  // a queue that does not exist and are silently dropped. No default: an unset
  // variable stops the build rather than inlining a region nobody chose — see
  // requireBuildRegion.
  const region = requireBuildRegion('FUNCTIONS_REGION');
  // Default to `default` — the repo's NAMED Firestore database. Firebase reads no
  // env during codebase analysis, so `onProdutoShopeeLinkChanged`'s `database:`
  // binding (src/onProdutoShopeeLinkChanged.ts) would see `undefined` and bind to
  // the non-existent `(default)` — the trigger then NEVER fires, and nothing
  // anywhere says so. Inline it like FUNCTIONS_REGION so the analyzed endpoint
  // carries the real database id. Mirrors apps/mercado-livre/functions/build.mjs.
  //
  // ⚠️ `src/lib/admin.ts` already reads the same variable at RUNTIME for
  // `getDb()`. That is NOT the same thing and does not cover this: codebase
  // analysis runs in the deploy's own process, before any env exists, and it is
  // what decides which database the trigger is registered against.
  //
  // ⚠️ `|| 'default'`, not `requireBuildRegion` — an unset value has a correct
  // answer here, where an unset region does not.
  const databaseId = process.env.FIREBASE_DATABASE_ID || 'default';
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
  // Static egress (#1531, runbook apps/shopee/EGRESS.md): the proxy every
  // Shopee call goes through, and the VPC network + subnet that make its
  // INTERNAL address reachable. All three are inlined — the network and subnet
  // because `setGlobalOptions` runs during codebase analysis, before any env
  // exists, and the proxy URL so the bundle can never carry one without the
  // other two. ALL THREE OR NONE: a proxy without the subnet is unreachable
  // (every Shopee call fails), and a subnet without the proxy sends every call
  // from the rotating pool, which the PII Necessity Declaration refuses.
  const egresso = {
    SHOPEE_EGRESS_PROXY_URL: (process.env.SHOPEE_EGRESS_PROXY_URL || '').trim(),
    SHOPEE_VPC_NETWORK: (process.env.SHOPEE_VPC_NETWORK || '').trim(),
    SHOPEE_VPC_SUBNET: (process.env.SHOPEE_VPC_SUBNET || '').trim(),
  };
  const definidas = Object.entries(egresso).filter(([, v]) => v !== '');
  if (definidas.length !== 0 && definidas.length !== 3) {
    const faltam = Object.keys(egresso).filter((k) => egresso[k] === '');
    throw new Error(
      `[build] static egress is all-or-nothing: ${faltam.join(', ')} unset while ` +
        `${definidas.map(([k]) => k).join(', ')} set. See apps/shopee/EGRESS.md.`,
    );
  }
  await build({
    entryPoints: [join(pkgDir, 'src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    outfile,
    // @google-cloud/firestore stays EXTERNAL (never bundled): the stock sync
    // (lib/shopee/estoque/, step 12) imports pipeline builders from
    // `@google-cloud/firestore/pipelines`, and a bundled copy would be a SECOND
    // instance beside firebase-admin's — the Pipelines API overloads every stage on
    // `instanceof`, so a cross-copy expression is silently reinterpreted as an
    // options object (the ML precedent in apps/mercado-livre/functions/build.mjs).
    external: [
      'firebase-admin',
      'firebase-admin/*',
      'firebase-functions',
      'firebase-functions/*',
      '@google-cloud/firestore',
      '@google-cloud/firestore/*',
    ],
    define: {
      'process.env.FUNCTIONS_REGION': JSON.stringify(region),
      'process.env.FIREBASE_DATABASE_ID': JSON.stringify(databaseId),
      'process.env.TASKS_INVOKER_SA': JSON.stringify(tasksInvoker),
      'process.env.SHOPEE_EGRESS_PROXY_URL': JSON.stringify(egresso.SHOPEE_EGRESS_PROXY_URL),
      'process.env.SHOPEE_VPC_NETWORK': JSON.stringify(egresso.SHOPEE_VPC_NETWORK),
      'process.env.SHOPEE_VPC_SUBNET': JSON.stringify(egresso.SHOPEE_VPC_SUBNET),
    },
    // ESM output has no `require`, but bundled CommonJS deps may call it
    // dynamically → inject a real `require` via createRequire so those resolve.
    banner: {
      js: "import { createRequire as __shopeeCreateRequire } from 'node:module';\nconst require = __shopeeCreateRequire(import.meta.url);",
    },
  });
  return region;
}

// Run directly (`node build.mjs`): write dist/index.js for local inspection. The
// deploy does NOT use dist/ — it uses scripts/prepare-deploy.mjs.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await bundle(join(pkgDir, 'dist/index.js'));
}
