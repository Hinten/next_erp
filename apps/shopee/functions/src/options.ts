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

// Any enqueue from INSIDE a function (e.g. a future self-re-enqueue, or a sweep
// re-driving a push through the queue) targets the notification queue in THIS
// function's region — default the enqueuer's region to the inlined one so the
// region-qualified queue name resolves correctly.
//
// ⚠️ The `.trim() || undefined` is not decoration: `??` alone accepts a BLANK
// value, and a blank region produces the well-formed-but-wrong queue path
// `locations//functions/…`, which drops every task while the caller sees
// success (#887, #1108). Blank must count as unset.
process.env.SHOPEE_TASKS_REGION = (process.env.SHOPEE_TASKS_REGION?.trim() || undefined) ?? region;

// Static egress (#1531, runbook apps/shopee/EGRESS.md). With the Shopee app's
// PII Necessity Declaration ON, every OpenAPI call must leave from the declared
// IP: the proxy VM's. These functions reach that proxy by its INTERNAL address,
// so they need Direct VPC egress onto its subnet — with `PRIVATE_RANGES_ONLY`,
// which routes only internal addresses into the VPC and leaves Firestore and the
// Google APIs on the default path. Inlined at build time like the region
// (codebase analysis reads no env); build.mjs refuses a network/subnet without
// the proxy URL and the reverse, so unset here means "all three unset" — the
// direct path, as before #1531.
const vpcNetwork = process.env.SHOPEE_VPC_NETWORK?.trim() ?? '';
const vpcSubnet = process.env.SHOPEE_VPC_SUBNET?.trim() ?? '';
if ((vpcNetwork === '') !== (vpcSubnet === '')) {
  throw new Error(
    'SHOPEE_VPC_NETWORK and SHOPEE_VPC_SUBNET were inlined one without the other. ' +
      'Set both (with SHOPEE_EGRESS_PROXY_URL) or none — see apps/shopee/EGRESS.md.',
  );
}

// ⚠️ `memory: '512MiB'` is a STOP-GAP (Lucas, 2026-11-19). On staging, triggers
// that do almost nothing (`onIntegracaoShopeeChanged`, `onProdutoShopeeLinkChanged`)
// and schedules (`reprocessShopeeNotifications`, `sweepShopeeLostPushes`) died with
// "Memory limit of 256 MiB exceeded with 257 MiB used": the codebase is ONE bundle,
// so every function pays the whole startup footprint. #2194 measures it and brings
// the default back down; a per-function `memory` still overrides this one.
setGlobalOptions({
  region,
  maxInstances: 10,
  memory: '512MiB',
  ...(vpcSubnet === ''
    ? {}
    : {
        networkInterface: { network: vpcNetwork, subnetwork: vpcSubnet },
        vpcEgress: 'PRIVATE_RANGES_ONLY' as const,
      }),
});
