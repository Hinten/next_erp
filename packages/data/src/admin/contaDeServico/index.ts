/**
 * Who may call a route that only another service of this ERP uses: the caller sends a Google ID
 * token of its own service account, minted for that exact URL.
 */

interface TokenIdentity {
  readonly aud: string;
  readonly iss: string;
  readonly email?: string;
  readonly email_verified?: boolean;
}

export interface ServiceGate {
  /** The route's own URL, as deployed: the token must be minted for it. */
  readonly audience: string;
  readonly serviceAccounts: readonly string[];
  /** google-auth-library's `OAuth2Client.verifyIdToken`: this package does not have it. */
  readonly verifyIdToken: (options: {
    idToken: string;
    audience: string;
  }) => Promise<{ getPayload(): TokenIdentity | undefined }>;
}

/** 401: not configured, or no token. 403: a token of somebody else. */
export async function checkServiceIdentity(
  request: Request,
  { audience, serviceAccounts, verifyIdToken }: ServiceGate,
): Promise<200 | 401 | 403> {
  const idToken = request.headers.get('authorization')?.match(/^Bearer ([\w.-]{20,8192})$/)?.[1];
  const accepted = serviceAccounts.filter((s) => s.endsWith('.gserviceaccount.com'));
  if (!idToken || accepted.length === 0) return 401;
  // google-auth-library exposes no common typed token rejection. Fail closed for any refusal.
  const identity = await verifyIdToken({ idToken, audience }).then(
    (ticket) => ticket.getPayload(),
    () => null,
  );
  return identity &&
    identity.aud === audience &&
    identity.email_verified === true &&
    identity.email !== undefined &&
    accepted.includes(identity.email) &&
    ['accounts.google.com', 'https://accounts.google.com'].includes(identity.iss)
    ? 200
    : 403;
}
