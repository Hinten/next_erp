/**
 * Live SEFAZ-SP homologação smoke test — full typed pipeline.
 *
 * Skipped automatically unless `NFE_CERT_BASE64` + `NFE_CERT_PASSWORD` are
 * set in the environment. Run locally with:
 *
 *   $env:NFE_CERT_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes("path-to.pfx"))
 *   $env:NFE_CERT_PASSWORD = "your-pfx-password"
 *   pnpm --filter @delfrance/integrations-nfe test:live operations.homologacao
 *
 * Exercises the **full typed pipeline** end-to-end:
 *
 *   consultarStatusServico(call, { cUF: '35' })
 *     → serialize('consStatServ', {...})    (Zod once Step 2 lands)
 *     → nfeStatusServico(call, xml)
 *       → assertSafeTpAmbForTransport('2')  (label guard, no NODE_ENV passthrough)
 *       → assertSafeEndpointForTransport()  (destination guard)
 *       → validateXsd('consStatServ', xml)   (XSD pre-send gate)
 *       → mTLS POST → SEFAZ-SP
 *       → validateXsd('retConsStatServ', x)  (XSD inbound gate)
 *     → parse('retConsStatServ', x) → typed TRetConsStatServ
 *
 * Replaces the older `soap.homologacao.test.ts` — one smoke test, one
 * pipeline, asserted on the typed return.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  assertCertNotExpired,
  hasNFeCertEnv,
  loadCertificateFromEnv,
  warnIfCertNearExpiry,
  type NFeCertificate,
} from '../../src/cert';
import { logSefaz } from '../helpers/sefaz-log';
import { probeSefazStatus, writeSefazProbeVerdict } from '../helpers/sefaz-status-probe';
import { getEndpoints } from '../../src/endpoints';
import { createSefazAgent, type SefazCall } from '../../src/soap';
import { consultarStatusServico } from '../../src/operations/index';

const HERE = dirname(fileURLToPath(import.meta.url));
const VENDORED_CHAIN = resolve(HERE, '..', '..', 'ca', 'sefaz-sp-homologacao.pem');

/**
 * Set by `ci-nfe.yml`'s `sefaz-probe` step, and ONLY there. It switches this
 * suite into probe mode: retry while SEFAZ looks unavailable, write the
 * verdict to this file, and SKIP (not fail) when SEFAZ stays unavailable — the
 * step then skips every later live suite and emits a warning the gate repeats.
 *
 * Unset (a local run, `nfe-epec-scheduled.yml`), the suite keeps its historic
 * semantics exactly: one status call, a transport error fails, 107/108/109 pass.
 * See `../helpers/sefaz-status-probe.ts` for where the verdict line sits.
 */
const PROBE_FILE = process.env.NFE_SEFAZ_PROBE_FILE || undefined;
const PROBE_ATTEMPTS = 3;
const PROBE_DELAY_MS = 20_000;

// Local run without credentials → skip cleanly (a dev checkout without
// .env.local must not fail `pnpm turbo run test`). In CI the beforeAll
// throw below still fails loud on missing secrets.
const describeOrSkip = !hasNFeCertEnv() && !process.env.CI ? describe.skip : describe;

describeOrSkip('SEFAZ-SP homologação smoke (typed)', () => {
  // One cert load per test file — re-loading per `it()` is wasted PFX
  // parsing and bloats the audit log line count.
  let cert: NFeCertificate;
  beforeAll(() => {
    // Only reachable in CI (locally the suite skips via describeOrSkip):
    // fail loud on missing secrets — never report green with zero coverage.
    if (!hasNFeCertEnv()) {
      throw new Error(
        'Live homologação status gate requires real credentials. Missing ' +
          'NFE_CERT_PATH|NFE_CERT_BASE64 + NFE_CERT_PASSWORD. ' +
          'Refusing to skip a fiscal live lane silently.',
      );
    }
    cert = loadCertificateFromEnv();
  });

  it('loaded certificate is not expired', () => {
    const cert = loadCertificateFromEnv();
    expect(() => assertCertNotExpired(cert)).not.toThrow();
    // Heads-up if renewal is approaching — same observability the
    // apps/nfe boot path will get via loadCertificateFromEnv.
    warnIfCertNearExpiry(cert);
  });

  // Budget: PROBE_ATTEMPTS × the 30 s SOAP timeout + the waits between them.
  it('consultarStatusServico returns a typed TRetConsStatServ with cStat=107', async (ctx) => {
    assertCertNotExpired(cert); // fail fast before any SEFAZ traffic
    // SEFAZ chains through Brazilian CAs that aren't all in Node's bundled
    // Mozilla list. Resolution order:
    //   1. NFE_TLS_CA_PATH env var (explicit override)
    //   2. Vendored chain at packages/integrations/nfe/ca/sefaz-sp-homologacao.pem
    //      (run `pnpm fetch:sefaz-ca` once to populate it)
    //   3. None — relies on Node's default + NODE_OPTIONS=--use-system-ca
    const caPath =
      process.env.NFE_TLS_CA_PATH ?? (existsSync(VENDORED_CHAIN) ? VENDORED_CHAIN : undefined);
    const ca = caPath ? readFileSync(caPath, 'utf8') : undefined;
    if (caPath) {
      // eslint-disable-next-line no-console
      console.log(`[tls] using CA bundle: ${caPath}`);
    }
    const agent = createSefazAgent(cert, { ca });
    const url = getEndpoints('SP', 'homologacao').NfeStatusServico;
    const call: SefazCall = { url, cert, agent, tpAmb: '2', timeoutMs: 30_000 };

    // Only `NFeTransportError` is turned into a verdict; any other throw (XSD
    // gate, produção guard, parse) propagates and fails this test as before.
    const probe = await probeSefazStatus(
      () => consultarStatusServico(call, { cUF: '35' }),
      PROBE_FILE
        ? { attempts: PROBE_ATTEMPTS, delayMs: PROBE_DELAY_MS }
        : { attempts: 1, delayMs: 0 },
    );

    const result = probe.answer;
    if (result) {
      expect(result.tpAmb).toBe('2');
      // 107 (operating) is the happy path; 108/109 (paralisado) is a
      // non-failure outcome that still proves the typed pipeline works.
      expect(['107', '108', '109']).toContain(result.cStat);
      expect(result.xMotivo).toBeTruthy();
      expect(result.cUF).toBe('35');
      logSefaz('SEFAZ-SP homologação', result);
    }
    // A transport error that is not an outage (TLS, 4xx, SOAP Fault, …).
    if (probe.verdict === 'failed') throw probe.error ?? new Error(probe.reason);

    if (PROBE_FILE)
      writeSefazProbeVerdict(PROBE_FILE, { verdict: probe.verdict, reason: probe.reason });
    if (probe.verdict === 'unavailable') {
      // Historic semantics outside the probe step: an unreachable SEFAZ fails.
      if (!PROBE_FILE && probe.error) throw probe.error;
      if (PROBE_FILE) ctx.skip(`SEFAZ-SP homologação unavailable — ${probe.reason}`);
    }
  }, 150_000);
});
