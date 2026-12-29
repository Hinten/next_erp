import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { it, expect, vi } from 'vitest';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { z } from 'zod';
import { mcpRecords, usuarioCollection } from '@delfrance/data/admin/collections';
import { getDb } from '../lib/admin';
import { bearer, consent, provider, settings } from './oauth';

it('uses OAuth S256 through HTTP, including metadata, a bad verifier, tool discovery and revocation', async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== 'demo-erp')
    throw new Error('Requires demo-erp emulator');
  const uid = randomUUID();
  const issuer = 'https://mcp.test';
  const redirectUri = 'http://127.0.0.1:1337/callback';
  vi.stubEnv('ERP_MCP_ML_SERVICE_ACCOUNT', 'mcp@demo-erp.iam.gserviceaccount.com');
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  vi.stubEnv('ERP_MCP_ISSUER', issuer);
  vi.stubEnv('ERP_MCP_WEB_ORIGIN', 'https://erp.test');
  vi.stubEnv('ERP_MCP_CLIENTS', JSON.stringify([{ clientId: 'qa', redirectUri }]));
  const { erpMcp } = await import('./http');
  const db = getDb();
  const actor = { uid, mask: (1n << 160n) - 1n, authTime: Math.floor(Date.now() / 1000) };
  await usuarioCollection.docRef(db, {}, uid).set({ ativo: true, isSuperUser: true });
  await mcpRecords.control.docRef(db, {}, 'settings').set({ enabled: true, generation: 1 });
  const account = vi.spyOn(getAuth(), 'getUser').mockResolvedValue({
    uid,
    disabled: false,
    tokensValidAfterTime: new Date(0).toUTCString(),
    customClaims: { permissions: String(actor.mask) },
  } as unknown as UserRecord);
  const app = createMcpExpressApp();
  app.use((req, res) => {
    Object.assign(req, { rawBody: Buffer.from(JSON.stringify(req.body ?? {})) });
    void erpMcp(
      req as unknown as Parameters<typeof erpMcp>[0],
      res as unknown as Parameters<typeof erpMcp>[1],
    );
  });
  const listener = app.listen(0, '127.0.0.1');
  try {
    await once(listener, 'listening');
    const addr = listener.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing bound port');
    const url = 'http://127.0.0.1:' + addr.port;
    const resource = issuer + '/mcp';
    const deny = await fetch(url + '/mcp', { method: 'POST' });
    expect(deny.status).toBe(401);
    expect(deny.headers.get('www-authenticate')).toContain(
      '/.well-known/oauth-protected-resource/mcp',
    );
    expect(deny.headers.get('www-authenticate')).not.toContain('scope=');
    const metadata = await fetch(url + '/.well-known/oauth-protected-resource/mcp');
    expect(await metadata.json()).toMatchObject({
      resource,
      authorization_servers: [issuer + '/'],
      scopes_supported: expect.arrayContaining(['catalog.read', 'catalog.propose']),
    });
    const discovery = await fetch(url + '/.well-known/oauth-authorization-server');
    expect(await discovery.json()).toMatchObject({
      issuer: issuer + '/',
      authorization_response_iss_parameter_supported: true,
      token_endpoint: issuer + '/token',
      authorization_endpoint: issuer + '/authorize',
    });
    const verifier = 'Q'.repeat(70);
    const params = new URLSearchParams({
      client_id: 'qa',
      redirect_uri: redirectUri,
      response_type: 'code',
      state: 'state',
      resource,
      scope: 'catalog.read offline_access',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    const invalid = new URLSearchParams(params);
    invalid.set('scope', 'unregistered');
    const invalidStart = await fetch(url + '/authorize?' + invalid, { redirect: 'manual' });
    const invalidCallback = new URL(invalidStart.headers.get('location')!);
    expect(invalidCallback.searchParams.get('error')).toBe('invalid_request');
    expect(invalidCallback.searchParams.get('iss')).toBe(issuer + '/');
    const start = await fetch(url + '/authorize?' + params, { redirect: 'manual' });
    expect(start.status).toBe(302);
    const requestId = new URL(start.headers.get('location')!).searchParams.get('requestId')!;
    const changed = {
      ...settings(),
      clients: [{ clientId: 'qa', redirectUri: 'http://127.0.0.1:1338/callback' }],
    };
    const withdrawn = provider(db, changed);
    const client = (await withdrawn.clientsStore.getClient('qa'))!;
    await expect(consent(db, actor, requestId, changed, true)).rejects.toThrow();
    const result = z
      .object({ redirect: z.string() })
      .parse(await consent(db, actor, requestId, settings(), true));
    const callback = new URL(result.redirect);
    expect(callback.searchParams.get('iss')).toBe(issuer + '/');
    const code = callback.searchParams.get('code')!;
    await expect(withdrawn.challengeForAuthorizationCode(client, code)).rejects.toThrow();
    await expect(
      withdrawn.exchangeAuthorizationCode(client, code, undefined, redirectUri, changed.resource),
    ).rejects.toThrow();
    const exchange = (code_verifier: string) =>
      fetch(url + '/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: 'qa',
          code,
          redirect_uri: redirectUri,
          resource,
          grant_type: 'authorization_code',
          code_verifier,
        }),
      });
    expect((await exchange('x'.repeat(70))).status).toBe(400);
    const token = z
      .object({ access_token: z.string(), refresh_token: z.string() })
      .parse(await (await exchange(verifier)).json());
    await expect(bearer(db, token.access_token, changed)).rejects.toThrow();
    await expect(
      withdrawn.exchangeRefreshToken(client, token.refresh_token, undefined, changed.resource),
    ).rejects.toThrow();
    const listMessage = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
    const list = (body: unknown = listMessage) =>
      fetch(url + '/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + token.access_token,
        },
        body: JSON.stringify(body),
      });
    const batch = await list([listMessage, { ...listMessage, id: 3 }]);
    expect(batch.status).toBe(400);
    expect(await batch.json()).toMatchObject({ error: { code: -32600 } });
    const response = await list();
    expect(response.status).toBe(200);
    const body = await response.text();
    // Compare tool names: read-tool descriptions may name a proposal tool in their text.
    const names = z
      .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
      .parse(JSON.parse(body))
      .result.tools.map((t) => t.name);
    expect(names).toContain('buscar_produtos');
    expect(names).not.toContain('propor_produto');
    expect(names).not.toContain('retirar_proposta');
    // The login lost the superuser mask: refused when the request opens.
    account.mockResolvedValueOnce({
      uid,
      disabled: false,
      tokensValidAfterTime: new Date(0).toUTCString(),
      customClaims: { permissions: String((1n << 64n) - 1n) },
    } as unknown as UserRecord);
    expect((await list()).status).toBe(401);
    // The option was removed mid-session. Opening may use the answer of up to 60
    // seconds ago, the tool never does.
    await usuarioCollection.docRef(db, {}, uid).update({ isSuperUser: false });
    expect((await list()).status).toBe(200);
    const call = await list({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'buscar_produtos', arguments: { termo: 'Camiseta' } },
    });
    expect(await call.json()).toMatchObject({
      result: { isError: true, content: [{ text: 'Acesso ao MCP indisponível ou revogado.' }] },
    });
    await usuarioCollection.docRef(db, {}, uid).update({ isSuperUser: true });
    // The switch and the revocation are read on every request.
    await mcpRecords.control.docRef(db, {}, 'settings').update({ enabled: false });
    expect((await list()).status).toBe(401);
  } finally {
    listener.close();
    account.mockRestore();
    vi.unstubAllEnvs();
  }
});
