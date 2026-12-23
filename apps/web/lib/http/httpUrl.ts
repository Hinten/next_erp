/**
 * URL scheme guard for any address that did not originate in this app — a link
 * inside a message body, a referral card, a legacy attachment URL, or a URL a
 * backend answered with that the browser is about to navigate to. Only an
 * absolute `http:`/`https:` URL is allowed through; every other scheme, and
 * every relative or unparseable string, is refused.
 */

/** True only for an absolute `http:`/`https:` URL; false for any other scheme,
 * a relative/garbage string, or a non-string. */
export function isHttpUrl(u: string | null | undefined): boolean {
  if (typeof u !== 'string' || u.trim() === '') return false;
  try {
    const { protocol } = new URL(u);
    return protocol === 'http:' || protocol === 'https:';
  } catch (err) {
    // An unparseable input (relative / malformed) makes `new URL` throw a
    // TypeError → treat as not-http(s); rethrow anything else (repo rule 6).
    if (err instanceof TypeError) return false;
    throw err;
  }
}
