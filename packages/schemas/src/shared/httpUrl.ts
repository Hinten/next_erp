/**
 * Whether an address that did not originate in this app may be shown as a link: one inside a
 * message, a legacy attachment, or one a provider or a backend answered with. Only an absolute
 * `http:`/`https:` URL passes; every other scheme, and every relative or unparseable string, is
 * refused.
 */
export function isHttpUrl(u: string | null | undefined): boolean {
  if (typeof u !== 'string' || u.trim() === '') return false;
  try {
    const { protocol } = new URL(u);
    return protocol === 'http:' || protocol === 'https:';
  } catch (err) {
    // A relative or malformed input makes `new URL` throw a TypeError.
    if (err instanceof TypeError) return false;
    throw err;
  }
}
