/**
 * `timeoutSeconds` of the two functions that call SEFAZ, `reconciliarNfe` and
 * `nfeReconcileSweep` — the App Hosting backend's own request ceiling, so both
 * surfaces run SEFAZ work under one rule: every SEFAZ call of a run shares ONE
 * `SEFAZ_SOAP_TIMEOUT_MS` (240 s) deadline from the handler's entry
 * (`comPrazoSefazDaRequisicao`), which leaves 60 s to write the outcome.
 *
 * gen2's default is 60 s, a quarter of one SOAP call's own timeout, so a SEFAZ
 * reply slower than that came back to nobody. On 2026-12-18 (15:32–15:46 UTC)
 * all five attempts of one lote's consult hung on `connect ETIMEDOUT`; each
 * ended as a platform 504 at 60 s while its run went on with the CPU throttled,
 * and only the next sweep tick recovered the lote.
 *
 * A module of its own, with no side effects, because `options.ts` throws on
 * import without a build-time region. Pinned by `globalOptions.test.ts`.
 */
export const SEFAZ_FUNCTION_TIMEOUT_SECONDS = 300;
