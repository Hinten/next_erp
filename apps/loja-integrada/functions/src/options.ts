import { setGlobalOptions } from 'firebase-functions/v2';

// Region must be inlined at build time by build.mjs (esbuild `define`) — Firebase
// runs `setGlobalOptions` during codebase analysis BEFORE process.env/.env is
// available, so the build-time literal is what makes the region available there.
// REQUIRED — build.mjs has no default, so an unset value stops the build
// rather than inlining a region nobody chose.
const region = process.env.FUNCTIONS_REGION;
if (!region) {
  throw new Error(
    'FUNCTIONS_REGION was not inlined at build time. Build via build.mjs ' +
      'with FUNCTIONS_REGION set. There is no default.',
  );
}

// Any enqueue from INSIDE a function (the order poller, or a sweep re-driving a
// notification through the queue) targets the reads queue in THIS function's
// region — default the enqueuer's region to the inlined one so the
// region-qualified queue name resolves correctly.
//
// ⚠️ The `.trim() || undefined` is not decoration: `??` alone accepts a BLANK
// value, and a blank region produces the well-formed-but-wrong queue path
// `locations//functions/…`, which drops every task while the caller sees
// success (#887, #1108). Blank must count as unset.
process.env.LOJA_INTEGRADA_TASKS_REGION =
  (process.env.LOJA_INTEGRADA_TASKS_REGION?.trim() || undefined) ?? region;

// ⚠️ `memory: '512MiB'` is a STOP-GAP, as in the Shopee and Amazon codebases. The
// codebase is ONE bundle, so every function pays the whole startup footprint: in
// production from 2026-12-17 to 12-22 a function that did almost nothing already
// sat at 73–81 % of the 256-MiB default, and the daily p99 of the stock queue and
// of the order poller reached 92 % and 91 %. #2194 brings the footprint down; a
// per-function `memory` still overrides this one.
//
// ⚠️ Do not raise it further here: Cloud Run accepts at most 512 MiB below half a
// vCPU, and four functions run on fractional CPU (`functions/DEPLOY.md`,
// "Fractional CPU"). A function that needs more declares its own `memory`.
setGlobalOptions({
  region,
  maxInstances: 10,
  memory: '512MiB',
});
