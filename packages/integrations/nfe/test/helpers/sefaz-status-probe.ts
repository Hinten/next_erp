/**
 * The `nfe-live` CI job's SEFAZ availability probe: one status call (retried a
 * few times only while SEFAZ looks unavailable), classified into one verdict.
 *
 * ## Why this exists
 *
 * On 2026-12-13 SEFAZ-SP went down — homologação and produção both. Every PR
 * that reached `ci-nfe.yml`'s `nfe-live` job failed on its first SEFAZ call
 * (`consultarStatusServico`, `ECONNABORTED — timeout of 30000ms exceeded`),
 * and `CI gate (nfe)` turned that red, so nothing touching the NF-e paths could
 * merge until a third party came back. An outage is not a defect in the PR,
 * but silently passing would be worse than blocking: so the job ends with a
 * visible WARNING that says nothing live was verified, and the gate repeats it.
 *
 * ## The three verdicts, and why the line sits where it does
 *
 * - `available` — SEFAZ answered `cStat=107` (Serviço em Operação). The live
 *   suites run, and ANY failure after this point fails exactly as before.
 * - `unavailable` — SEFAZ answered 108/109 (paralisado, momentâneo / sem
 *   previsão), or the call never reached a SEFAZ answer for a reason that
 *   cannot be ours: a timeout, a refused/reset/unroutable connection, a DNS
 *   failure, or a 502/503/504 from SEFAZ's front end.
 * - `failed` — everything else. A TLS/certificate error, an HTTP 4xx, a SOAP
 *   Fault, a malformed reply, any other cStat (656 Consumo Indevido included) —
 *   each of those can be caused by OUR code or OUR configuration, so treating
 *   it as "SEFAZ is down" would turn a real regression into a warning.
 *
 * ⚠️ Deliberately NOT `classifyCStat`'s `servico-paralisado` category: that
 * also folds in 113/114, which are SVC answers (em desativação / desabilitada
 * para a UF). This probe asks SEFAZ-SP's own status service, where those codes
 * would mean something is wrong with the request, not that SP is down.
 *
 * ⚠️ Only `NFeTransportError` is caught. Any other exception — an XSD gate, a
 * produção guard, a parse failure — propagates untouched, so nothing outside
 * the transport layer can be softened into a verdict here.
 */
import { writeFileSync } from 'node:fs';

import { NFeTransportError } from '../../src/soap';
import { descreverSefaz, redigirIdentificadores } from './sefaz-log';

export type SefazProbeVerdict = 'available' | 'unavailable' | 'failed';

/** The fields of a `retConsStatServ` this probe reads. */
export interface SefazStatusAnswer {
  readonly cStat: string;
  readonly xMotivo: string;
}

/** One status call's outcome: SEFAZ answered, or the transport failed. */
export type SefazStatusAttempt<A extends SefazStatusAnswer = SefazStatusAnswer> =
  | { readonly answered: A }
  | { readonly transportError: NFeTransportError };

export interface SefazProbeClassification {
  readonly verdict: SefazProbeVerdict;
  /** One redacted line saying why — safe for a PUBLIC Actions log. */
  readonly reason: string;
}

/** The only "in operation" answer. */
const EM_OPERACAO = '107';
/** 108 = paralisado momentaneamente, 109 = paralisado sem previsão. */
const PARALISADO: ReadonlySet<string> = new Set(['108', '109']);

/**
 * Socket/DNS error codes meaning "SEFAZ never answered". Each is about the
 * network path or the peer, never about the request we sent.
 *
 * ⚠️ `ECONNRESET` is the one judgement call here: a peer can also RST a TLS
 * handshake it dislikes. SEFAZ-SP answers a bad client certificate with an
 * HTTP 403 or a TLS alert instead, and the certificate's expiry is asserted by
 * the same suite before this call, so it is counted as unreachability.
 *
 * TLS verification codes (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`,
 * `SELF_SIGNED_CERT_IN_CHAIN`, `CERT_HAS_EXPIRED`, …) are deliberately absent:
 * a stale CA chain is OUR problem, and the job has a cached-chain fallback for
 * exactly that.
 */
const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED', // axios timeout (the 2026-12-13 outage)
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/** Gateway answers from SEFAZ's front end — the service behind it is down. */
const UNAVAILABLE_HTTP: ReadonlySet<number> = new Set([502, 503, 504]);

/** Longest reason written for the workflow; it lands in an annotation. */
const MAX_REASON = 300;

/** One line, no control characters, bounded — it is echoed into `$GITHUB_OUTPUT`. */
function oneLine(text: string): string {
  const flat = text
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > MAX_REASON ? `${flat.slice(0, MAX_REASON - 1)}…` : flat;
}

/** The sanitized `{ code, status }` `postSoap` stores as the error's `cause`. */
function transportDetail(err: NFeTransportError): { code?: string; status?: number } {
  const cause: unknown = err.cause;
  const out: { code?: string; status?: number } = {};
  if (typeof cause === 'object' && cause !== null) {
    const { code, status } = cause as { code?: unknown; status?: unknown };
    if (typeof code === 'string' && code !== '') out.code = code;
    if (typeof status === 'number' && status > 0) out.status = status;
  }
  if (out.status === undefined && typeof err.statusCode === 'number' && err.statusCode > 0) {
    out.status = err.statusCode;
  }
  return out;
}

/** Classify ONE status call. Pure: no clock, no network, no I/O. */
export function classifySefazStatusAttempt(attempt: SefazStatusAttempt): SefazProbeClassification {
  if ('answered' in attempt) {
    const { cStat } = attempt.answered;
    const reason = oneLine(descreverSefaz('SEFAZ-SP status', attempt.answered));
    if (cStat === EM_OPERACAO) return { verdict: 'available', reason };
    if (PARALISADO.has(cStat)) return { verdict: 'unavailable', reason };
    return { verdict: 'failed', reason };
  }

  const err = attempt.transportError;
  const reason = oneLine(redigirIdentificadores(`NFeTransportError: ${err.message}`));
  const { code, status } = transportDetail(err);
  if (code !== undefined && UNREACHABLE_CODES.has(code)) return { verdict: 'unavailable', reason };
  if (status !== undefined && UNAVAILABLE_HTTP.has(status)) {
    return { verdict: 'unavailable', reason };
  }
  return { verdict: 'failed', reason };
}

export interface SefazProbeOptions {
  /** Total status calls allowed while SEFAZ looks unavailable. At least 1. */
  readonly attempts: number;
  /** Wait between two calls. */
  readonly delayMs: number;
  /** Injected for tests; defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface SefazProbeResult<A extends SefazStatusAnswer> extends SefazProbeClassification {
  /** How many status calls were made. */
  readonly attempts: number;
  /** The LAST answer, when the last call reached SEFAZ. */
  readonly answer?: A;
  /** The LAST transport error, when the last call did not. */
  readonly error?: NFeTransportError;
}

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/**
 * Call SEFAZ's status service, retrying ONLY while the verdict is
 * `unavailable`. `available` and `failed` return on the spot: a retry can
 * rescue a blip, but it must never turn a failure into a pass.
 *
 * The retry is what keeps one dropped packet on a healthy SEFAZ from
 * downgrading a PR's live verification to a warning.
 */
export async function probeSefazStatus<A extends SefazStatusAnswer>(
  call: () => Promise<A>,
  options: SefazProbeOptions,
): Promise<SefazProbeResult<A>> {
  const { attempts, delayMs, sleep = realSleep } = options;
  if (!Number.isInteger(attempts) || attempts < 1) {
    throw new RangeError(`probeSefazStatus: attempts must be a positive integer, got ${attempts}`);
  }

  for (let n = 1; ; n++) {
    let attempt: SefazStatusAttempt<A>;
    try {
      attempt = { answered: await call() };
    } catch (err) {
      // Transport only. Anything else is a defect and must fail as it always did.
      if (!(err instanceof NFeTransportError)) throw err;
      attempt = { transportError: err };
    }

    const { verdict, reason } = classifySefazStatusAttempt(attempt);
    if (verdict !== 'unavailable' || n >= attempts) {
      return {
        verdict,
        reason: n > 1 ? `${reason} (after ${n} status calls)` : reason,
        attempts: n,
        ...('answered' in attempt
          ? { answer: attempt.answered }
          : { error: attempt.transportError }),
      };
    }
    await sleep(delayMs);
  }
}

/**
 * Write the verdict where `ci-nfe.yml`'s probe step reads it: line 1 the
 * verdict, line 2 the redacted reason.
 *
 * Only `available` and `unavailable` are ever written — a `failed` probe
 * throws instead, so the step fails on vitest's exit code before it reads
 * anything, and an absent file can never be mistaken for a skip.
 */
export function writeSefazProbeVerdict(
  file: string,
  result: SefazProbeClassification & { readonly verdict: 'available' | 'unavailable' },
): void {
  writeFileSync(file, `${result.verdict}\n${oneLine(result.reason)}\n`, 'utf8');
}
