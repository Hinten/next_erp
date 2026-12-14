import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { NFeTransportError } from '../../src/soap';
import {
  classifySefazStatusAttempt,
  probeSefazStatus,
  writeSefazProbeVerdict,
  type SefazStatusAnswer,
} from './sefaz-status-probe';

/**
 * Offline, synthetic inputs only — this file never opens a socket.
 *
 * ⚠️ Both directions, deliberately, for every rule that yields `unavailable`.
 * That verdict turns a red `CI gate (nfe)` into a green one with a warning, so a
 * fold that is too WIDE is the dangerous failure: a TLS error or a 4xx read as
 * "SEFAZ is down" would hide a real regression behind an outage. Each
 * `unavailable` case is paired with a near-miss that must stay `failed`.
 */

const URL_FICTICIA = 'https://sefaz.example.invalid/ws/nfestatusservico4.asmx';

/** An `NFeTransportError` shaped exactly like `postSoap` builds one. */
function transportError(opts: {
  readonly code?: string;
  readonly status?: number;
  readonly message?: string;
  readonly statusCode?: number;
}): NFeTransportError {
  const detail = [opts.code, opts.status ? `HTTP ${opts.status}` : undefined, opts.message]
    .filter((s) => s != null && s !== '')
    .join(' — ');
  return new NFeTransportError(
    `SOAP request to ${URL_FICTICIA} failed${detail ? ': ' + detail : ''}`,
    opts.statusCode ?? opts.status ?? 0,
    opts.message ?? '',
    { message: opts.message, code: opts.code, status: opts.status },
  );
}

const answer = (cStat: string, xMotivo = 'texto'): SefazStatusAnswer => ({ cStat, xMotivo });

describe('classifySefazStatusAttempt — a SEFAZ answer', () => {
  it('107 is the only `available` answer', () => {
    expect(
      classifySefazStatusAttempt({ answered: answer('107', 'Servico em Operacao') }).verdict,
    ).toBe('available');
  });

  it.each(['108', '109'])('%s (paralisado) is `unavailable`', (cStat) => {
    expect(
      classifySefazStatusAttempt({ answered: answer(cStat, 'Servico Paralisado') }).verdict,
    ).toBe('unavailable');
  });

  // Near-misses: every other code — including the two SVC "not usable" codes
  // that `classifyCStat` folds into `servico-paralisado` — is a failure.
  it.each([
    ['113', 'SVC em desativação — an SVC answer, not SEFAZ-SP being down'],
    ['114', 'SVC desabilitada para a UF — same'],
    ['656', 'Consumo Indevido — our throttle, never an outage'],
    ['100', 'an authorization code, nonsense from a status service'],
    ['280', 'certificate rejection'],
    ['252', 'ambiente diverge'],
    ['1107', 'a 4-digit TStat that merely contains 107'],
    ['0108', 'a 4-digit TStat that merely contains 108'],
    ['107 ', 'not the exact string'],
    ['', 'empty'],
  ])('%s is `failed` (%s)', (cStat) => {
    expect(classifySefazStatusAttempt({ answered: answer(cStat) }).verdict).toBe('failed');
  });

  it('redacts fiscal identifiers in the reason — it lands in a PUBLIC Actions log', () => {
    const { reason } = classifySefazStatusAttempt({
      answered: answer('109', 'Paralisado para CNPJ 11.222.333/0001-44'),
    });
    expect(reason).not.toContain('11.222.333/0001-44');
    expect(reason).toContain('[CNPJ]');
    expect(reason).toContain('cStat=109');
  });
});

describe('classifySefazStatusAttempt — a transport error', () => {
  it.each([
    'ECONNABORTED', // the 2026-12-13 outage: axios `timeout of 30000ms exceeded`
    'ETIMEDOUT',
    'ESOCKETTIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EAI_AGAIN',
  ])('socket/DNS code %s is `unavailable`', (code) => {
    expect(
      classifySefazStatusAttempt({ transportError: transportError({ code, message: 'x' }) })
        .verdict,
    ).toBe('unavailable');
  });

  it('reproduces the 2026-12-13 failure verbatim as `unavailable`', () => {
    const err = transportError({
      code: 'ECONNABORTED',
      message: 'timeout of 30000ms exceeded',
    });
    const { verdict, reason } = classifySefazStatusAttempt({ transportError: err });
    expect(verdict).toBe('unavailable');
    expect(reason).toContain('ECONNABORTED');
  });

  it.each([502, 503, 504])('gateway HTTP %s is `unavailable`', (status) => {
    expect(
      classifySefazStatusAttempt({
        transportError: transportError({ code: 'ERR_BAD_RESPONSE', status }),
      }).verdict,
    ).toBe('unavailable');
  });

  it('reads the HTTP status off `statusCode` when the cause carries none', () => {
    const err = new NFeTransportError(`SOAP request to ${URL_FICTICIA} failed`, 503, '');
    expect(classifySefazStatusAttempt({ transportError: err }).verdict).toBe('unavailable');
  });

  // Near-misses: each of these can be caused by OUR request or OUR config.
  it.each([
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'a stale CA chain'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'a CA chain problem'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'a CA chain problem'],
    ['CERT_HAS_EXPIRED', 'a certificate problem'],
    ['ERR_SSL_SSLV3_ALERT_CERTIFICATE_UNKNOWN', 'the client certificate refused'],
    ['ERR_FR_TOO_MANY_REDIRECTS', 'a redirect we refuse to follow'],
    ['econnaborted', 'not the exact code'],
    ['ECONNABORTED_X', 'not the exact code'],
  ])('code %s is `failed` (%s)', (code) => {
    expect(
      classifySefazStatusAttempt({ transportError: transportError({ code, message: 'x' }) })
        .verdict,
    ).toBe('failed');
  });

  it.each([
    [500, 'a SOAP Fault rides on HTTP 500 — it is an answer about OUR request'],
    [501, 'not a gateway answer'],
    [505, 'not a gateway answer'],
    [400, 'our request'],
    [403, 'the client certificate refused'],
    [404, 'a wrong endpoint'],
    [301, 'a redirect we refuse to follow'],
  ])('HTTP %s is `failed` (%s)', (status) => {
    const code = status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST';
    expect(
      classifySefazStatusAttempt({ transportError: transportError({ code, status }) }).verdict,
    ).toBe('failed');
  });

  it('a SOAP Fault or a malformed 2xx body (no cause, statusCode 200) is `failed`', () => {
    const fault = new NFeTransportError('SEFAZ returned a SOAP Fault (HTTP 200)', 200, '<Fault/>');
    expect(classifySefazStatusAttempt({ transportError: fault }).verdict).toBe('failed');
    const wrapper = new NFeTransportError('SEFAZ response missing the result wrapper', 200, '');
    expect(classifySefazStatusAttempt({ transportError: wrapper }).verdict).toBe('failed');
  });

  it('an error with no code and no status at all is `failed`', () => {
    const bare = new NFeTransportError('SOAP request failed', 0, '', { message: 'boom' });
    expect(classifySefazStatusAttempt({ transportError: bare }).verdict).toBe('failed');
  });

  it('keeps the reason to ONE bounded, redacted line', () => {
    const err = transportError({
      code: 'ECONNRESET',
      message: `socket hang up\nfor CNPJ 11222333000144\r\n${'x'.repeat(1000)}`,
    });
    const { reason } = classifySefazStatusAttempt({ transportError: err });
    expect(reason).not.toMatch(/[\r\n]/);
    expect(reason).not.toContain('11222333000144');
    expect(reason.length).toBeLessThanOrEqual(300);
  });
});

describe('probeSefazStatus', () => {
  const sleep = vi.fn(async (_ms: number) => {});
  afterEach(() => sleep.mockClear());

  /** A status call that replays one scripted outcome per call. */
  function scripted(outcomes: readonly (SefazStatusAnswer | Error)[]) {
    let i = 0;
    const call = vi.fn(async () => {
      const next = outcomes[Math.min(i, outcomes.length - 1)];
      i++;
      if (next instanceof Error) throw next;
      return next as SefazStatusAnswer;
    });
    return call;
  }

  const timeout = () => transportError({ code: 'ECONNABORTED', message: 'timeout' });

  it('`available` on the first call: one call, no wait', async () => {
    const call = scripted([answer('107')]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 20_000, sleep });
    expect(r.verdict).toBe('available');
    expect(r.attempts).toBe(1);
    expect(r.answer?.cStat).toBe('107');
    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('`failed` on the first call is never retried (transport)', async () => {
    const forbidden = transportError({ code: 'ERR_BAD_REQUEST', status: 403 });
    const call = scripted([forbidden, answer('107')]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 1, sleep });
    expect(r.verdict).toBe('failed');
    expect(r.error).toBe(forbidden);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('`failed` on the first call is never retried (answer)', async () => {
    const call = scripted([answer('656'), answer('107')]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 1, sleep });
    expect(r.verdict).toBe('failed');
    expect(r.answer?.cStat).toBe('656');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('a blip then 107 is `available` — the retry rescues a dropped packet', async () => {
    const call = scripted([timeout(), answer('107')]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 20_000, sleep });
    expect(r.verdict).toBe('available');
    expect(r.attempts).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(20_000);
  });

  it('unavailable on EVERY call is `unavailable`, after exactly `attempts` calls', async () => {
    const call = scripted([timeout(), answer('108'), timeout()]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 5, sleep });
    expect(r.verdict).toBe('unavailable');
    expect(r.attempts).toBe(3);
    expect(r.reason).toContain('after 3 status calls');
    expect(r.error).toBeInstanceOf(NFeTransportError);
    expect(call).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('unavailable, then a FAILURE, is `failed` — a retry never softens a failure', async () => {
    const call = scripted([timeout(), answer('280')]);
    const r = await probeSefazStatus(call, { attempts: 3, delayMs: 1, sleep });
    expect(r.verdict).toBe('failed');
    expect(r.answer?.cStat).toBe('280');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('`attempts: 1` makes exactly one call even when SEFAZ is unavailable', async () => {
    const call = scripted([timeout(), answer('107')]);
    const r = await probeSefazStatus(call, { attempts: 1, delayMs: 1, sleep });
    expect(r.verdict).toBe('unavailable');
    expect(r.reason).not.toContain('after');
    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('a NON-transport error propagates untouched and is never retried', async () => {
    const xsd = new Error('XSD validation failed for consStatServ');
    const call = scripted([xsd, answer('107')]);
    await expect(probeSefazStatus(call, { attempts: 3, delayMs: 1, sleep })).rejects.toBe(xsd);
    expect(call).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects attempts=%s', async (attempts) => {
    const call = scripted([answer('107')]);
    await expect(probeSefazStatus(call, { attempts, delayMs: 1, sleep })).rejects.toBeInstanceOf(
      RangeError,
    );
    expect(call).not.toHaveBeenCalled();
  });
});

describe('writeSefazProbeVerdict', () => {
  it('writes the verdict on line 1 and the reason, flattened, on line 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sefaz-probe-'));
    try {
      const file = join(dir, 'probe.txt');
      writeSefazProbeVerdict(file, { verdict: 'unavailable', reason: 'a\nb\r\nc' });
      expect(readFileSync(file, 'utf8')).toBe('unavailable\na b c\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
