/**
 * One SEFAZ deadline per route request — and per run of the `functions:nfe`
 * reconciler and sweep, whose 300 s timeout matches this ceiling
 * (`functions/src/timeoutSefaz.ts`).
 *
 * `SEFAZ_SOAP_TIMEOUT_MS` (240 s) bounds ONE SOAP call, and the App Hosting
 * request ceiling is 300 s with CPU throttled outside a request. A route can make
 * several SEFAZ calls in a row — the emit's inline duplicidade recovery, a 573
 * cancelamento/CC-e that reads the events back, the `verificar` loops — and
 * without a shared deadline each would get 240 s of its own, so the request runs
 * past the ceiling and its outcome writes never land.
 *
 * Wrapping a handler starts the clock at request entry (auth, Firestore and
 * signing count too): every SEFAZ call inside it waits at most for what is left
 * of one 240 s budget, and a call with nothing left is refused before it is sent
 * (`comPrazoSefaz` / `timeoutDaChamadaSefaz` in the transport).
 */
import { comPrazoSefaz, SEFAZ_SOAP_TIMEOUT_MS } from '@delfrance/integrations-nfe';

export function comPrazoSefazDaRequisicao<A extends unknown[], R>(
  handler: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args: A) => comPrazoSefaz(Date.now() + SEFAZ_SOAP_TIMEOUT_MS, () => handler(...args));
}
