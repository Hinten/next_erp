/**
 * Config assertion over each function's `__endpoint`: the codebase-wide options
 * from `options.ts` must reach every function this codebase deploys. Declaring a
 * trigger records its options without running the handler, so this is a pure
 * declaration test.
 *
 * Memory is the subject: at the 256 MiB default the production sweep reconciled
 * one lote per run and then died out of memory (2026-12-15), leaving the rest of
 * an async batch stuck at cStat 103. The second subject is the request timeout
 * of the two functions that call SEFAZ (per function, not codebase-wide).
 *
 * `FUNCTIONS_REGION` is normally inlined at build time by esbuild; stub it before
 * importing so `options.ts` does not throw.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { SEFAZ_SOAP_TIMEOUT_MS } from '@delfrance/integrations-nfe';

import { SEFAZ_FUNCTION_TIMEOUT_SECONDS } from './timeoutSefaz';

const regiaoOriginal = process.env.FUNCTIONS_REGION;
process.env.FUNCTIONS_REGION = 'us-central1';

// Top-level, deliberately NOT in `beforeAll` — vitest's 10s hookTimeout flakes
// under `turbo run test` fan-out (same note as apuracaoSimples.test.ts).
// `options` first, exactly like `index.ts`: it registers the global options
// before any trigger is declared.
await import('./options');
const funcoes = await import('./index');

afterAll(() => {
  if (regiaoOriginal === undefined) delete process.env.FUNCTIONS_REGION;
  else process.env.FUNCTIONS_REGION = regiaoOriginal;
});

function endpointOf(fn: unknown): Record<string, unknown> {
  return (fn as { __endpoint: Record<string, unknown> }).__endpoint;
}

const DEPLOYADAS = Object.entries(funcoes).filter(
  ([, fn]) => typeof fn === 'function' && '__endpoint' in fn,
);

describe('codebase-wide options reach every deployed function', () => {
  it('finds the three functions index.ts exports', () => {
    // An empty list would make the memory check below pass vacuously.
    expect(DEPLOYADAS.map(([nome]) => nome).sort()).toEqual([
      'apuracaoSimplesNacional',
      'nfeReconcileSweep',
      'reconciliarNfe',
    ]);
  });

  it.each(DEPLOYADAS)('%s gets 1 GiB, not the 256 MiB default', (_nome, fn) => {
    expect(endpointOf(fn).availableMemoryMb).toBe(1024);
  });

  it.each(DEPLOYADAS)('%s keeps the inlined region', (_nome, fn) => {
    expect(endpointOf(fn).region).toEqual(['us-central1']);
  });
});

describe('the functions that call SEFAZ outlive one SEFAZ deadline', () => {
  // At gen2's 60 s default a SEFAZ reply slower than a quarter of one call's
  // own timeout came back to nobody: on 2026-12-18 five attempts of one lote's
  // consult each ended as a platform 504 (timeoutSefaz.ts).
  const CHAMAM_SEFAZ = [
    ['reconciliarNfe', funcoes.reconciliarNfe],
    ['nfeReconcileSweep', funcoes.nfeReconcileSweep],
  ] as const;

  it.each(CHAMAM_SEFAZ)('%s has timeoutSeconds 300 — not the 60 s default', (_nome, fn) => {
    const timeout = endpointOf(fn).timeoutSeconds;
    expect(timeout).toBe(SEFAZ_FUNCTION_TIMEOUT_SECONDS);
    expect(timeout).toBe(300);
  });

  it('leaves at least 60 s after the shared 240 s SEFAZ deadline to write the outcome', () => {
    expect(SEFAZ_SOAP_TIMEOUT_MS).toBe(240_000);
    expect(SEFAZ_FUNCTION_TIMEOUT_SECONDS * 1000 - SEFAZ_SOAP_TIMEOUT_MS).toBeGreaterThanOrEqual(
      60_000,
    );
  });
});
