/**
 * `comPrazoSefazDaRequisicao` starts ONE SEFAZ deadline at request entry, so
 * time spent before the first SOAP call (auth, Firestore, signing) counts, and
 * every route request gets its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEFAZ_SOAP_TIMEOUT_MS, timeoutDaChamadaSefaz } from '@delfrance/integrations-nfe';

import { comPrazoSefazDaRequisicao } from '@/lib/nfe/prazo-sefaz';

describe('comPrazoSefazDaRequisicao', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the clock at request entry and passes the arguments through', async () => {
    const handler = comPrazoSefazDaRequisicao(async (req: Request, extra: number) => {
      vi.setSystemTime(Date.now() + 20_000); // auth + Firestore + signing
      return { url: req.url, extra, timeout: timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS) };
    });

    const res = await handler(new Request('https://nfe.test/api/nfe/emitir'), 7);

    expect(res).toEqual({
      url: 'https://nfe.test/api/nfe/emitir',
      extra: 7,
      timeout: SEFAZ_SOAP_TIMEOUT_MS - 20_000,
    });
  });

  it('gives every request its own deadline', async () => {
    const handler = comPrazoSefazDaRequisicao(async () =>
      timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS),
    );
    await handler();
    vi.setSystemTime(Date.now() + 10 * SEFAZ_SOAP_TIMEOUT_MS);
    expect(await handler()).toBe(SEFAZ_SOAP_TIMEOUT_MS);
  });

  it('leaves code outside a request on the per-call timeout', () => {
    expect(timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS)).toBe(SEFAZ_SOAP_TIMEOUT_MS);
  });
});
