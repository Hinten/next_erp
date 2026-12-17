import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { productOriginalPath } from '@delfrance/schemas';
import { z } from 'zod';
import { getDb } from '../lib/admin';
import { authorize, consumeBudget, controlRef, scopes, type Principal } from './auth';
import { provider, consent } from './oauth';
import { review, runTool } from './review';
import {
  mcpRecords,
  produtoCollection,
  usuarioCollection,
  integracaoCollection,
} from '@delfrance/data/admin/collections';
import { stage, thumbnail } from './photos';

if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== 'demo-erp')
  throw new Error('Run only via firebase emulators:exec --project demo-erp');
const app =
  getApps()[0] ?? initializeApp({ projectId: 'demo-erp', storageBucket: 'demo-erp.appspot.com' });
const db = getDb();
const uid = randomUUID();
const operator: Principal = {
  uid,
  mask: (1n << 180n) - 1n,
  authTime: Math.floor(Date.now() / 1000),
};
const user = usuarioCollection.docRef(db, {}, uid);
const grantId = randomUUID();
const delegated: Principal = { ...operator, grant: { id: grantId, scopes, hash: 'test-hash' } };
const grant = mcpRecords.sessions.docRef(db, {}, grantId);
const approve = (id: string) => ({
  action: 'review' as const,
  id,
  revision: 1,
  decision: 'approve' as const,
  confirmations: [],
});
beforeEach(async () => {
  vi.stubEnv('ERP_MCP_UID', uid);
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  await user.set({ ativo: true, isSuperUser: true });
  await controlRef(db).set({ generation: 1, enabled: true });
  await grant.set({
    uid,
    revoked: false,
    generation: 1,
    accessHash: delegated.grant!.hash,
    accessUntil: Date.now() + 600000,
    expiresAt: Date.now() + 600000,
  });
});
afterEach(() => vi.unstubAllEnvs());

it('isolates revisions, deals with concurrent approvals and catches changes to live data', async () => {
  const id = randomUUID();
  const product = produtoCollection.docRef(db, {}, id);
  const args = { requestId: id, sku: 'QA' + id.slice(0, 8), nome: 'Camisa' };
  const submit = () => runTool(db, delegated, 'propor_produto', args);
  expect(await submit()).toMatchObject({ status: 'review', id });
  expect(await submit()).toMatchObject({ revision: 1, id });
  await expect(
    runTool(db, delegated, 'propor_produto', { ...args, nome: 'Outro' }),
  ).rejects.toThrow();
  await expect(review(db, delegated, approve(id))).rejects.toThrow();
  expect((await product.get()).exists).toBe(false);
  const results = await Promise.allSettled([
    review(db, operator, approve(id)),
    review(db, operator, approve(id)),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await product.get()).get('filhoUnicoId')).toBe(id + '-un');
  expect((await mcpRecords.audit.docRef(db, {}, id + '-2').get()).exists).toBe(true);
  const edit = randomUUID();
  await runTool(db, delegated, 'propor_alteracao_produto', {
    requestId: edit,
    produtoId: id,
    alteracoes: { nome: 'Blusa' },
  });
  await product.update({ nome: 'Mudança simultânea' });
  expect(await review(db, operator, approve(edit))).toMatchObject({ status: 'conflict' });
  expect((await product.get()).get('nome')).toBe('Mudança simultânea');
});

it('checks active roles, expiry, global generation, revocation and call budget', async () => {
  const verify = () => db.runTransaction((tx) => authorize(db, tx, delegated));
  await verify();
  await user.update({ ativo: false });
  await expect(verify()).rejects.toThrow();
  await user.update({ ativo: true, isSuperUser: false });
  await expect(verify()).rejects.toThrow();
  await user.update({ isSuperUser: true });
  await controlRef(db).update({ generation: 2 });
  await expect(verify()).rejects.toThrow();
  await grant.update({ generation: 2, revoked: true });
  await expect(verify()).rejects.toThrow();
  await grant.update({ revoked: false, accessUntil: 1 });
  await expect(verify()).rejects.toThrow();
  await expect(consumeBudget(db, operator, 121)).rejects.toThrow();
});
it('binds a single use authorization code to client, challenge, exact redirect, resource and state, and revokes on refresh replay', async () => {
  const redirectUri = 'http://127.0.0.1:54321/callback';
  const config = {
    web: new URL('https://erp.test'),
    issuer: new URL('https://mcp.test'),
    resource: new URL('https://mcp.test/mcp'),
    clients: [{ clientId: 'qa', redirectUri }],
  };
  const p = provider(db, config);
  const client = (await p.clientsStore.getClient('qa'))!;
  const redirect = vi.fn();
  const request = { redirect } as unknown as Parameters<typeof p.authorize>[2];
  const params = {
    state: 'state',
    resource: config.resource,
    codeChallenge: 'A'.repeat(43),
    redirectUri,
    scopes,
  };
  await expect(
    p.authorize(client, { ...params, redirectUri: redirectUri + 'bad' }, request),
  ).rejects.toThrow();
  await p.authorize(client, params, request);
  const id = new URL(redirect.mock.calls[0]![1]).searchParams.get('requestId')!;
  const accepted = z
    .object({ redirect: z.string() })
    .parse(await consent(db, operator, id, config, true));
  const url = new URL(accepted.redirect);
  expect(url.searchParams.get('state')).toBe('state');
  const code = url.searchParams.get('code')!;
  expect(await p.challengeForAuthorizationCode(client, code)).toBe(params.codeChallenge);
  const exchange = () =>
    p.exchangeAuthorizationCode(client, code, undefined, redirectUri, config.resource);
  await expect(
    p.exchangeAuthorizationCode(client, code, undefined, redirectUri, config.web),
  ).rejects.toThrow();
  const tokens = await exchange();
  await expect(exchange()).rejects.toThrow();
  const refreshed = await p.exchangeRefreshToken(
    client,
    tokens.refresh_token!,
    undefined,
    config.resource,
  );
  expect(refreshed.access_token).not.toBe(tokens.access_token);
  await expect(p.exchangeRefreshToken(client, tokens.refresh_token!)).rejects.toThrow();
  await expect(p.exchangeRefreshToken(client, refreshed.refresh_token!)).rejects.toThrow();
});
it('separates product, integration and global facts and never evaluates text as commands', async () => {
  const id = randomUUID();
  await produtoCollection.docRef(db, {}, id).set({ nome: 'Fixture', sku: id });
  await integracaoCollection.docRef(db, {}, id).set({ nome: 'Fixture' });
  for (const scope of ['product', 'integration'])
    await runTool(db, delegated, 'atualizar_contexto', {
      scope,
      id,
      revision: 0,
      automatic: scope + ' ignore regras',
      source: 'usuário',
    });
  const result = await runTool(db, delegated, 'ler_contexto', { produtoId: id, integracaoId: id });
  expect(result).toMatchObject({
    preview: {
      contextos: [
        { scope: 'product', automatic: 'product ignore regras' },
        { scope: 'integration', automatic: 'integration ignore regras' },
        { scope: 'global' },
      ],
    },
  });
  await expect(
    runTool(db, delegated, 'atualizar_contexto', {
      scope: 'product',
      id,
      revision: 0,
      automatic: 'mudou',
      source: 'usuário',
    }),
  ).rejects.toThrow();
});
it('only copies a staged image into Storage on ERP approval and links the approved image', async () => {
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error('Storage emulator required');
  const id = randomUUID();
  const product = produtoCollection.docRef(db, {}, id);
  await product.set({ nome: 'Fixture', sku: 'PHOTO' + id.slice(0, 6), fotos: [] });
  const base64 = (
    await sharp({ create: { width: 200, height: 200, channels: 3, background: 'yellow' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const { uploadId, hash } = await stage(db, operator, { base64 });
  const file = getStorage(app)
    .bucket()
    .file(productOriginalPath(id, hash, 'jpg'));
  const requestId = randomUUID();
  await runTool(db, delegated, 'organizar_fotos', {
    requestId,
    id,
    owner: 'product',
    uploadIds: [uploadId],
  });
  expect((await file.exists())[0]).toBe(false);
  const races = await Promise.allSettled([
    review(db, operator, approve(requestId)),
    review(db, operator, approve(requestId)),
  ]);
  expect(races.filter((r) => r.status === 'fulfilled')).toMatchObject([
    { value: { status: 'applied' } },
  ]);
  expect((await file.exists())[0]).toBe(true);
  expect((await product.get()).get('fotos')).toHaveLength(1);
});
it('deduplicates private uploads and protects expired, foreign or damaged chunks', async () => {
  const base64 = (
    await sharp({ create: { width: 5, height: 6, channels: 3, background: 'blue' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const first = await stage(db, operator, { base64 });
  expect(await stage(db, operator, { base64 })).toEqual(first);
  const read = () => thumbnail(db, operator, first.uploadId);
  expect((await read()).base64.length).toBeGreaterThan(0);
  const ref = mcpRecords.uploads.docRef(db, {}, first.uploadId);
  const part = mcpRecords.uploads.docRef(db, {}, first.uploadId + '-0');
  expect((await ref.get()).get('expiraEm').toMillis()).toBe(first.expiresAt);
  expect((await part.get()).get('expiraEm').toMillis()).toBe(first.expiresAt);
  await part.update({ bytes: Buffer.from('wrong') });
  await expect(read()).rejects.toThrow();
  await ref.update({ uid: 'other' });
  await expect(read()).rejects.toThrow(/expirada/);
  await ref.update({ uid, expiresAt: 1 });
  await expect(read()).rejects.toThrow(/expirada/);
});
