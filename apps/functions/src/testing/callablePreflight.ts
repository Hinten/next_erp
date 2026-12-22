import { EventEmitter } from 'node:events';

/**
 * A browser CORS preflight driven through the INSTALLED firebase-functions +
 * `cors`, for the callables that answer `apps/web` (`ADMIN_ORIGINS`,
 * `../lib/adminOrigins.ts`): what a test asserts is what the deployed wrapper
 * would send, not what the option says.
 *
 * ⚠️ TEST-ONLY, like `emulatorWaits.ts` beside it: nothing production imports may
 * reach this file. It ships nowhere because the deploy artifact is the esbuild
 * bundle of `src/index.ts`, and living under `src/` is what keeps it typechecked
 * and linted.
 */

/** Minimal Express-ish response: what `cors` and the callable wrapper touch. */
class RespostaFalsa extends EventEmitter {
  statusCode = 200;
  readonly headers = new Map<string, unknown>();
  setHeader(name: string, value: unknown) {
    this.headers.set(name.toLowerCase(), value);
    return this;
  }
  getHeader(name: string) {
    return this.headers.get(name.toLowerCase());
  }
  status(code: number) {
    this.statusCode = code;
    return this;
  }
  send() {
    return this.end();
  }
  write() {
    return true;
  }
  end() {
    this.emit('finish');
    return this;
  }
}

/** Sends one preflight from `origin` and answers its `Access-Control-Allow-Origin`. */
export async function preflight(callable: unknown, origin: string): Promise<unknown> {
  const headers: Record<string, string> = {
    origin,
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'authorization,content-type',
  };
  const request = { method: 'OPTIONS', headers, header: (name: string) => headers[name] };
  const response = new RespostaFalsa();
  await (callable as (req: unknown, res: unknown) => Promise<void>)(request, response);
  return response.headers.get('access-control-allow-origin');
}
