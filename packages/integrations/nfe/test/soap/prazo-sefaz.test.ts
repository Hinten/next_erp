/**
 * One SEFAZ deadline shared by every SOAP call of a unit of work
 * (`comPrazoSefaz`): a request that makes two calls in a row must not give each
 * its own 240 s, or it runs past the 300 s App Hosting ceiling (review on PR
 * #2453). `soap`'s `HttpClient` is a spy, so nothing reaches the network and the
 * timeout handed to it is observable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.hoisted(() => vi.fn());
vi.mock('soap', () => ({
  HttpClient: class {
    request(...args: unknown[]): unknown {
      return request(...args);
    }
  },
}));

import { getConsultaCadastroEndpoint } from '../../src/endpoints/index';
import {
  comPrazoSefaz,
  nfeConsultaCadastro,
  NFeTransportError,
  SEFAZ_SOAP_TIMEOUT_MS,
  timeoutDaChamadaSefaz,
  type SefazCall,
} from '../../src/soap/index';

const URL_HOMOLOGACAO = getConsultaCadastroEndpoint('SP', 'homologacao')!;
const CALL: SefazCall = {
  url: URL_HOMOLOGACAO,
  tpAmb: '2',
  cert: {} as never,
  agent: {} as never,
};

type Callback = (err: unknown) => void;
/** The axios `timeout` the transport handed to the HTTP client on call `i`. */
function timeoutDaChamada(i: number): unknown {
  return (request.mock.calls[i]![4] as { timeout?: unknown }).timeout;
}

describe('timeoutDaChamadaSefaz', () => {
  it('outside any deadline, a call keeps its own budget', () => {
    expect(timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS, 1_000)).toBe(SEFAZ_SOAP_TIMEOUT_MS);
  });

  it('under a deadline, a call waits only for what is left of it', async () => {
    const restante = await comPrazoSefaz(1_000 + 100_000, async () =>
      timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS, 1_000),
    );
    expect(restante).toBe(100_000);
  });

  it('a call whose own budget is smaller than the remainder keeps its own', async () => {
    const restante = await comPrazoSefaz(1_000 + 100_000, async () =>
      timeoutDaChamadaSefaz(30_000, 1_000),
    );
    expect(restante).toBe(30_000);
  });

  it('a spent deadline — exactly reached or passed — is null', async () => {
    const [noLimite, passado] = await comPrazoSefaz(5_000, async () => [
      timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS, 5_000),
      timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS, 9_000),
    ]);
    expect(noLimite).toBeNull();
    expect(passado).toBeNull();
  });

  it('the deadline does not leak out of comPrazoSefaz', async () => {
    await comPrazoSefaz(5_000, async () => undefined);
    expect(timeoutDaChamadaSefaz(SEFAZ_SOAP_TIMEOUT_MS, 9_000)).toBe(SEFAZ_SOAP_TIMEOUT_MS);
  });
});

describe('postSoap under a shared deadline', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  });

  afterEach(() => {
    request.mockReset();
    vi.useRealTimers();
  });

  it('outside any deadline, the HTTP client gets the per-call timeout', async () => {
    request.mockImplementation((_u: string, _b: string, cb: Callback) => cb(new Error('offline')));
    await expect(nfeConsultaCadastro(CALL, '<ConsCad/>', '35')).rejects.toThrow(NFeTransportError);
    expect(timeoutDaChamada(0)).toBe(SEFAZ_SOAP_TIMEOUT_MS);
  });

  it('a spent deadline throws NFeTransportError and never calls the HTTP client', async () => {
    const erro = await comPrazoSefaz(Date.now() - 1, () =>
      nfeConsultaCadastro(CALL, '<ConsCad/>', '35'),
    ).catch((err: unknown) => err);
    expect(erro).toBeInstanceOf(NFeTransportError);
    expect((erro as NFeTransportError).message).toMatch(/not sent: .*deadline is spent/);
    expect((erro as NFeTransportError).statusCode).toBe(0);
    expect((erro as NFeTransportError).responseBody).toBe('');
    expect(request).not.toHaveBeenCalled();
  });

  it('the review scenario: a first call that eats 180 s leaves the second only 60 s, and a third none', async () => {
    // Each call "waits" 180 s on the clock, then fails like a dropped connection.
    request.mockImplementation((_u: string, _b: string, cb: Callback) => {
      vi.setSystemTime(Date.now() + 180_000);
      cb(new Error('offline'));
    });

    const desfechos = await comPrazoSefaz(Date.now() + SEFAZ_SOAP_TIMEOUT_MS, async () => {
      const resultados: unknown[] = [];
      for (let i = 0; i < 3; i++) {
        resultados.push(
          await nfeConsultaCadastro(CALL, '<ConsCad/>', '35').catch((err: unknown) => err),
        );
      }
      return resultados;
    });

    // The send got the whole budget; the read-back only what was left of it.
    expect(request).toHaveBeenCalledTimes(2);
    expect(timeoutDaChamada(0)).toBe(SEFAZ_SOAP_TIMEOUT_MS);
    expect(timeoutDaChamada(1)).toBe(SEFAZ_SOAP_TIMEOUT_MS - 180_000);
    // The third would start past the deadline: refused before the wire.
    expect(desfechos[2]).toBeInstanceOf(NFeTransportError);
    expect((desfechos[2] as Error).message).toMatch(/deadline is spent/);
  });
});
