import { NextResponse } from 'next/server';

import { getNFeRuntime, isNFeRuntimeMisconfig } from '@/lib/nfe/runtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Liveness probe. It is PUBLIC (no Bearer), so it answers only what a probe
 * needs: whether the runtime booted, and which `ambiente`/`uf` it booted for.
 *
 * It deliberately does NOT describe the env certificate (subject CN, expiry) or
 * where the TLS chain was read from, and a 503 carries a fixed code instead of
 * the misconfiguration message — that message names server file paths and raw
 * env values. The full message goes to the server log. A filial's certificate
 * is inspected through the authenticated `/api/nfe/certificado` route.
 *
 * Returns 503 only on a bad `NFE_AMBIENTE` / `NFE_UF` or a missing TLS chain;
 * anything else is a bug and surfaces as a 500.
 */
export function GET() {
  try {
    const base = getNFeRuntime();
    return NextResponse.json({
      status: 'ok',
      service: 'nfe',
      ambiente: base.ambiente,
      uf: base.uf,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    if (!isNFeRuntimeMisconfig(err)) throw err;
    console.error(`[nfe/health] runtime misconfigured: ${err.message}`);
    return NextResponse.json(
      {
        status: 'error',
        service: 'nfe',
        error: 'nfe-runtime-misconfigured',
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
