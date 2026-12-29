# Sales by period

The callable `consultarVendasPeriodo` is part of the existing `storage` Functions
codebase. Release it before the web app using the normal operator-managed
[Functions procedure](../../DEPLOY.md). No new claims, data conversion or rule
change is required. Users need both sales-report and order read access.
The callable returns only report rows in centavos and basic account labels.
Requests with `incluirCores: true` also receive the registered numeric `cor` or
`null` per account. Older clients require this key to be absent. Verify both
request shapes in staging. Roll back the web client first and retain callable
support for open tabs that send the flag.

## Staging verification

Use staging Application Default Credentials and the configured staging
`FIREBASE_PROJECT_ID`. From the repository root, choose a representative range
with orders in both years and run the read-only probe.

```sh
pnpm exec tsx apps/functions/src/relatorios/verifyVendasPeriodo.ts "$FIREBASE_PROJECT_ID" 2026-11-01 2026-11-30
```

Record each plan, data scanned, elapsed time and aggregate JSON size in the
release evidence. The JSON size estimates the grouped data before metadata
resolution. Check for narrow timestamp seeks in both timestamp units, including
when filtering on order status. Reject a table scan or a broad index scan.
Repeat with a full year before rollout. Empty results can lack Explain output.

The Enterprise emulator tests exercise the real callable and its query. Only
staging Explain can establish index selection and billed scan volume. Production
deployment follows the coordinated Functions-first release in ADR 0013.

## Best sellers

The best-selling-products ranking is not a callable. The web runs it in the
browser and the catalog MCP runs it in `src/mcp/salesRanking.ts`. Both use the
query, period and kit rules of `packages/schemas/src/relatorios`; the Admin SDK
side is `@delfrance/data/admin/relatorios`. Change a rule there, never in one
caller. See [the MCP guide](../../MCP.md#best-sellers).
