import { randomBytes, randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  InvalidGrantError,
  InvalidRequestError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { z } from 'zod';
import { cachedActiveSuperUser } from '@delfrance/data/admin/cargo-claims';
import { mcpRecords } from '@delfrance/data/admin/collections';
import {
  activeUser,
  authorize,
  controlRef,
  denied,
  digest,
  expiry,
  recent,
  scopes,
  type Principal,
} from './auth';

const clientList = z
  .array(
    z.strictObject({
      clientId: z.string().min(1),
      redirectUri: z.url().refine((raw) => {
        const url = new URL(raw);
        return (
          !url.hash &&
          !url.username &&
          !url.password &&
          ((url.protocol === 'https:' && url.origin === 'https://chatgpt.com') ||
            (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
        );
      }),
    }),
  )
  .min(1);
export function settings() {
  const issuer = new URL(z.url().parse(process.env.ERP_MCP_ISSUER));
  const web = new URL(z.url().parse(process.env.ERP_MCP_WEB_ORIGIN));
  for (const url of [issuer, web])
    if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw denied();
  const clients = clientList.parse(JSON.parse(process.env.ERP_MCP_CLIENTS ?? '[]'));
  return { issuer, web, clients, resource: new URL('/mcp', issuer) };
}
export type Settings = ReturnType<typeof settings>;
/** A deployment can withdraw just one callback without retiring the client ID. */
export function registeredCallback(
  config: Settings,
  grant: { clientId: string; redirectUri: string },
) {
  return config.clients.some(
    (c) => c.clientId === grant.clientId && c.redirectUri === grant.redirectUri,
  );
}
const secret = () => randomBytes(32).toString('base64url');
const failure = () => new InvalidGrantError('Authorization no longer valid.');
const grantSchema = z.object({
  clientId: z.string(),
  redirectUri: z.string(),
  scopes: z.array(z.string()),
  state: z.string(),
  challenge: z.string(),
  resource: z.string(),
  expiresAt: z.number(),
  generation: z.number(),
});
const codeSchema = grantSchema.extend({ uid: z.string(), authTime: z.number(), mask: z.string() });
const sessionSchema = codeSchema.extend({
  accessHash: z.string(),
  refreshHash: z.string(),
  accessUntil: z.number(),
  revoked: z.boolean(),
  createdAt: z.number(),
});
const credentials = (db: Firestore, key: string) =>
  mcpRecords.credentials.docRef(db, {}, digest(key));
const sessionRef = (db: Firestore, id: string) => mcpRecords.sessions.docRef(db, {}, id);
const readSessionId = (token: string) => {
  const id = token.split('.')[0];
  if (!z.uuid().safeParse(id).success || !id || token.length > 150) throw failure();
  return id;
};

function issue(id: string, allowed: string[], until: number) {
  const access = id + '.' + secret(),
    refresh = id + '.' + secret();
  const expires_in = Math.max(1, Math.min(600, Math.floor((until - Date.now()) / 1000)));
  return {
    tokens: {
      access_token: access,
      token_type: 'Bearer',
      expires_in,
      scope: allowed.join(' '),
      ...(allowed.includes('offline_access') ? { refresh_token: refresh } : {}),
    },
    fields: {
      accessHash: digest(access),
      refreshHash: digest(refresh),
      accessUntil: Date.now() + expires_in * 1000,
    },
  };
}

export async function consent(
  db: Firestore,
  actor: Principal,
  requestId: string,
  config: Settings,
  allow?: boolean,
) {
  if (allow) recent(actor);
  return db.runTransaction(async (tx) => {
    const bits = await authorize(db, tx, actor);
    const ref = credentials(db, requestId);
    const info = grantSchema.safeParse((await tx.get(ref)).data());
    const control = await tx.get(controlRef(db));
    if (
      !info.success ||
      !registeredCallback(config, info.data) ||
      info.data.expiresAt <= Date.now() ||
      info.data.resource !== config.resource.href ||
      control.get('enabled') === false ||
      (control.get('generation') ?? 0) !== info.data.generation
    )
      throw denied();
    const { redirectUri, clientId, scopes, state } = info.data;
    if (allow === undefined) return { redirectUri, clientId, scopes };
    tx.delete(ref);
    const dest = new URL(redirectUri);
    if (allow) {
      const code = secret();
      const expiresAt = Date.now() + 60000;
      tx.create(credentials(db, code), {
        ...info.data,
        uid: actor.uid,
        authTime: actor.authTime,
        mask: bits.toString(),
        expiresAt,
        expiraEm: expiry(expiresAt),
      });
      dest.searchParams.set('code', code);
    } else dest.searchParams.set('error', 'access_denied');
    dest.searchParams.set('state', state);
    dest.searchParams.set('iss', config.issuer.href);
    return { redirect: dest.href };
  });
}

/**
 * Opens a request. The session and the MCP switch are read every time, so revoking
 * or switching off answers 401 at once. Only the operator's profile may be up to 60
 * seconds old: every tool reads it again, in the transaction that does the work.
 */
export async function bearer(db: Firestore, token: string, config: Settings): Promise<Principal> {
  const id = readSessionId(token);
  const [session, control] = await Promise.all([sessionRef(db, id).get(), controlRef(db).get()]);
  const parsed = sessionSchema.safeParse(session.data());
  if (!parsed.success) throw failure();
  const s = parsed.data;
  if (
    s.revoked ||
    control.get('enabled') === false ||
    s.generation !== (control.get('generation') ?? 0) ||
    s.accessHash !== digest(token) ||
    s.accessUntil <= Date.now() ||
    s.expiresAt <= Date.now() ||
    s.resource !== config.resource.href ||
    !registeredCallback(config, s)
  )
    throw failure();
  const mask = await activeUser(s.uid, s.authTime, BigInt(s.mask));
  if (!(await cachedActiveSuperUser(db, s.uid))) throw denied();
  return {
    uid: s.uid,
    authTime: s.authTime,
    mask,
    grant: { id, hash: s.accessHash, scopes: s.scopes },
  };
}

/**
 * The session `id` while it is still in force, or null. Checked by id because an
 * upload ticket carries no access token: tokens rotate every ten minutes, while
 * revoking the session, the MCP switch or its client callback ends both.
 */
export async function liveSession(db: Firestore, tx: Transaction, config: Settings, id: string) {
  const control = await tx.get(controlRef(db));
  const session = sessionSchema.safeParse((await tx.get(sessionRef(db, id))).data());
  return session.success &&
    control.get('enabled') !== false &&
    session.data.generation === (control.get('generation') ?? 0) &&
    !session.data.revoked &&
    session.data.expiresAt > Date.now() &&
    session.data.resource === config.resource.href &&
    registeredCallback(config, session.data)
    ? session.data
    : null;
}

export function provider(db: Firestore, config: Settings): OAuthServerProvider {
  const resource = config.resource.href;
  return {
    clientsStore: {
      async getClient(clientId) {
        const registered = config.clients.filter((c) => c.clientId === clientId);
        if (!registered.length) return undefined;
        return {
          client_id: clientId,
          redirect_uris: registered.map((c) => c.redirectUri),
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        };
      },
    },
    async authorize(client, params, res) {
      const requested = params.scopes?.length ? [...new Set(params.scopes)] : ['catalog.read'];
      if (
        params.resource?.href !== resource ||
        !registeredCallback(config, {
          clientId: client.client_id,
          redirectUri: params.redirectUri,
        }) ||
        !params.state ||
        params.state.length > 1024 ||
        requested.some((s) => !scopes.includes(s)) ||
        !requested.includes('catalog.read') ||
        !/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)
      )
        throw new InvalidRequestError('Invalid resource, scope, state or PKCE.');
      const control = await controlRef(db).get();
      if (control.get('enabled') === false) throw failure();
      const id = randomUUID();
      const expiresAt = Date.now() + 300000;
      await credentials(db, id).create({
        resource,
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        state: params.state,
        scopes: requested,
        challenge: params.codeChallenge,
        expiresAt,
        expiraEm: expiry(expiresAt),
        generation: control.get('generation') ?? 0,
      });
      res.redirect(302, new URL('/configuracoes/ia/mcp?requestId=' + id, config.web).href);
    },
    async challengeForAuthorizationCode(client, code) {
      const value = codeSchema.safeParse((await credentials(db, code).get()).data());
      if (
        !value.success ||
        !registeredCallback(config, value.data) ||
        value.data.clientId !== client.client_id ||
        value.data.expiresAt <= Date.now()
      )
        throw failure();
      return value.data.challenge;
    },
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri, audience) {
      // The SDK checks S256 against challengeForAuthorizationCode before entering here.
      const ref = credentials(db, code);
      return db.runTransaction(async (tx) => {
        const grant = codeSchema.safeParse((await tx.get(ref)).data());
        const control = await tx.get(controlRef(db));
        if (
          !grant.success ||
          !registeredCallback(config, grant.data) ||
          grant.data.expiresAt <= Date.now() ||
          grant.data.clientId !== client.client_id ||
          grant.data.redirectUri !== redirectUri ||
          audience?.href !== resource ||
          grant.data.resource !== resource ||
          control.get('enabled') === false ||
          (control.get('generation') ?? 0) !== grant.data.generation
        )
          throw failure();
        const id = randomUUID();
        const expiresAt =
          Date.now() + (grant.data.scopes.includes('offline_access') ? 7 * 86400000 : 600000);
        const result = issue(id, grant.data.scopes, expiresAt);
        tx.delete(ref);
        tx.create(sessionRef(db, id), {
          ...grant.data,
          ...result.fields,
          createdAt: Date.now(),
          expiresAt,
          expiraEm: expiry(expiresAt),
          revoked: false,
        });
        return result.tokens;
      });
    },
    async exchangeRefreshToken(client, token, requested, audience) {
      const id = readSessionId(token),
        ref = sessionRef(db, id);
      const old = credentials(db, token);
      const result = await db.runTransaction(async (tx) => {
        const parsed = sessionSchema.safeParse((await tx.get(ref)).data());
        const control = await tx.get(controlRef(db));
        if (!parsed.success) throw failure();
        const s = parsed.data;
        if (
          s.clientId !== client.client_id ||
          !registeredCallback(config, s) ||
          s.resource !== resource ||
          (audience && audience.href !== resource) ||
          s.revoked ||
          s.expiresAt <= Date.now() ||
          control.get('enabled') === false ||
          (control.get('generation') ?? 0) !== s.generation ||
          (requested?.length && !requested.includes('catalog.read')) ||
          requested?.some((v) => !s.scopes.includes(v))
        )
          throw failure();
        if (s.refreshHash !== digest(token)) {
          if ((await tx.get(old)).get('spent') === id) tx.update(ref, { revoked: true });
          return null;
        }
        const granted = requested?.length ? requested : s.scopes;
        const updated = issue(id, granted, s.expiresAt);
        tx.create(old, { spent: id, expiraEm: expiry(s.expiresAt) });
        tx.update(ref, { ...updated.fields, scopes: granted });
        return updated.tokens;
      });
      if (!result) throw failure();
      return result;
    },
    async verifyAccessToken(token) {
      const actor = await bearer(db, token, config);
      const session = sessionSchema.parse((await sessionRef(db, actor.grant!.id).get()).data());
      return {
        token,
        clientId: session.clientId,
        scopes: session.scopes,
        resource: config.resource,
        expiresAt: session.accessUntil / 1000,
      };
    },
    async revokeToken(client, { token }) {
      const id = token.split('.')[0];
      if (!id || !z.uuid().safeParse(id).success) return;
      const ref = sessionRef(db, id);
      await db.runTransaction(async (tx) => {
        const s = sessionSchema.safeParse((await tx.get(ref)).data());
        if (
          s.success &&
          s.data.clientId === client.client_id &&
          [s.data.accessHash, s.data.refreshHash].includes(digest(token))
        )
          tx.update(ref, { revoked: true });
      });
    },
  };
}
