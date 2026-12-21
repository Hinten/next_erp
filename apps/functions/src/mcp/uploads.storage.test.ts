import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { z } from 'zod';
import {
  grupoDeVariacoesCollection,
  mcpRecords,
  produtoCollection,
  usuarioCollection,
} from '@delfrance/data/admin/collections';
import { getDb } from '../lib/admin';
import { controlRef, digest, scopes, type Principal } from './auth';
import { review, runTool } from './review';

if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== 'demo-erp')
  throw new Error('Run only via firebase emulators:exec --project demo-erp');

const db = getDb();
const issuer = 'https://mcp.test';
const redirectUri = 'http://127.0.0.1:1337/callback';
let uid: string, sessionId: string, agent: Principal, base: string, listener: Server;
const session = () => mcpRecords.sessions.docRef(db, {}, sessionId);
const tickets = z.object({
  envios: z.array(z.object({ ticket: z.string(), tipo: z.string(), nome: z.string().nullable() })),
  comando: z.string(),
});
const prepare = async (...arquivos: { tipo: string; nome?: string }[]) =>
  tickets.parse(await runTool(db, agent, 'preparar_envios', { arquivos }));
const send = (ticket: string, body: Buffer, contentType = 'application/octet-stream') =>
  fetch(base + '/upload', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ticket, 'content-type': contentType },
    body: new Uint8Array(body),
  });
const sent = async (response: Response) => {
  const raw = await response.text();
  expect(response.status, raw).toBe(200);
  return z.object({ uploadId: z.uuid(), tipo: z.string() }).parse(JSON.parse(raw));
};
const photo = (background: string) =>
  sharp({ create: { width: 12, height: 12, channels: 3, background } })
    .png()
    .toBuffer();
const uploads = async (kind?: 'media') =>
  (await mcpRecords.uploads.ref(db, {}).where('uid', '==', uid).get()).docs.filter((d) =>
    kind ? d.get('kind') === kind : typeof d.get('hash') === 'string',
  );

beforeEach(async () => {
  uid = randomUUID();
  sessionId = randomUUID();
  const mask = (1n << 180n) - 1n;
  const authTime = Math.floor(Date.now() / 1000);
  agent = { uid, mask, authTime, grant: { id: sessionId, scopes, hash: 'h' } };
  vi.stubEnv('ERP_MCP_UID', uid);
  vi.stubEnv('ERP_MCP_ML_SERVICE_ACCOUNT', 'mcp@demo-erp.iam.gserviceaccount.com');
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  vi.stubEnv('ERP_MCP_ISSUER', issuer);
  vi.stubEnv('ERP_MCP_WEB_ORIGIN', 'https://erp.test');
  vi.stubEnv('ERP_MCP_CLIENTS', JSON.stringify([{ clientId: 'qa', redirectUri }]));
  vi.spyOn(getAuth(), 'getUser').mockResolvedValue({
    uid,
    disabled: false,
    tokensValidAfterTime: new Date(0).toUTCString(),
    customClaims: { permissions: String(mask) },
  } as unknown as UserRecord);
  await usuarioCollection.docRef(db, {}, uid).set({ ativo: true, isSuperUser: true });
  await controlRef(db).set({ generation: 1, enabled: true });
  await session().set({
    uid,
    mask: String(mask),
    authTime,
    clientId: 'qa',
    redirectUri,
    scopes,
    state: 's',
    challenge: 'c',
    resource: issuer + '/mcp',
    revoked: false,
    generation: 1,
    accessHash: 'h',
    refreshHash: 'r',
    createdAt: Date.now(),
    accessUntil: Date.now() + 600000,
    expiresAt: Date.now() + 600000,
  });
  const { erpMcp } = await import('./http');
  const app = createMcpExpressApp();
  // The Functions runtime hands the handler the unparsed bytes as `rawBody`.
  app.use((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      Object.assign(req, { rawBody: Buffer.concat(chunks) });
      await erpMcp(
        req as unknown as Parameters<typeof erpMcp>[0],
        res as unknown as Parameters<typeof erpMcp>[1],
      );
    })();
  });
  listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const addr = listener.address();
  if (!addr || typeof addr === 'string') throw new Error('Missing bound port');
  base = 'http://127.0.0.1:' + addr.port;
});
afterEach(() => {
  listener.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('receives one file per ticket, answers a repeat with the same upload and refuses other bytes', async () => {
  const { envios, comando } = await prepare(
    { tipo: 'foto', nome: 'azul.png' },
    { tipo: 'anexo', nome: 'ficha.pdf' },
  );
  expect(comando).toContain(issuer + '/upload');
  // The secret is only ever in the answer: the stored key is its digest.
  expect((await mcpRecords.credentials.docRef(db, {}, envios[0]!.ticket).get()).exists).toBe(false);
  const blue = await photo('blue');
  const first = await sent(await send(envios[0]!.ticket, blue));
  expect(await sent(await send(envios[0]!.ticket, blue))).toEqual(first);
  const other = await send(envios[0]!.ticket, await photo('red'));
  expect(other.status).toBe(422);
  expect(await other.text()).toContain('outro arquivo');
  expect(await uploads()).toHaveLength(1);
  const pdf = await sent(await send(envios[1]!.ticket, Buffer.from('%PDF-1.7 ficha')));
  const meta = await mcpRecords.uploads.docRef(db, {}, pdf.uploadId).get();
  expect(meta.data()).toMatchObject({ kind: 'media', tipo: 'anexo', nome: 'ficha.pdf' });
  // A ticket outlives the access token that asked for it, which rotates every ten minutes.
  const [next] = (await prepare({ tipo: 'foto' })).envios;
  await session().update({ accessHash: 'rotated', accessUntil: 0 });
  await sent(await send(next!.ticket, await photo('green')));
});

it('leaves exactly one file when two requests race for one ticket', async () => {
  const [ticket] = (await prepare({ tipo: 'video' })).envios;
  const box = Buffer.from('....ftypisom0000isommp41');
  box.writeUInt32BE(box.length, 0);
  const video = Buffer.concat([box, Buffer.from('....mdat')]);
  const [a, b] = await Promise.all([send(ticket!.ticket, video), send(ticket!.ticket, video)]);
  expect(await sent(a)).toEqual(await sent(b));
  expect(await uploads('media')).toHaveLength(1);
});

it('refuses wrong types, expired or unknown tickets and ended sessions without using the ticket', async () => {
  const blue = await photo('blue');
  const [video, foto] = (await prepare({ tipo: 'video' }, { tipo: 'foto' })).envios;
  expect((await send(video!.ticket, blue)).status).toBe(422);
  expect((await send(foto!.ticket, blue, 'application/x-www-form-urlencoded')).status).toBe(415);
  expect((await send(foto!.ticket, Buffer.alloc(0))).status).toBe(400);
  expect((await send('x'.repeat(43), blue)).status).toBe(401);
  expect((await send('short', blue)).status).toBe(401);
  // The access token is not a ticket, and a ticket is not an access token.
  const asToken = await fetch(base + '/mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + foto!.ticket },
  });
  expect(asToken.status).toBe(401);

  await session().update({ revoked: true });
  expect((await send(foto!.ticket, blue)).status).toBe(401);
  await session().update({ revoked: false, scopes: ['catalog.read'] });
  expect((await send(foto!.ticket, blue)).status).toBe(401);
  await session().update({ scopes });
  await controlRef(db).set({ generation: 2, enabled: true });
  expect((await send(foto!.ticket, blue)).status).toBe(401);
  await controlRef(db).set({ generation: 1, enabled: false });
  expect((await send(foto!.ticket, blue)).status).toBe(401);
  await controlRef(db).set({ generation: 1, enabled: true });
  await usuarioCollection.docRef(db, {}, uid).update({ ativo: false });
  expect((await send(foto!.ticket, blue)).status).toBe(422);
  await usuarioCollection.docRef(db, {}, uid).update({ ativo: true });
  expect(await uploads()).toHaveLength(0);

  const ref = mcpRecords.credentials.docRef(db, {}, digest(foto!.ticket));
  await ref.update({ expiresAt: Date.now() - 1 });
  expect((await send(foto!.ticket, blue)).status).toBe(401);
  await ref.update({ expiresAt: Date.now() + 60000 });
  // Every refusal above left the ticket usable.
  await sent(await send(foto!.ticket, blue));
});

it('registers a complete product in one round: upload by ticket, one proposal, one approval', async () => {
  const grupoId = randomUUID();
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Cor',
    variacoes: ['azul', 'rosa'].map((id) => ({ id, nome: id, codigo: '-' + id })),
  });
  const { envios } = await prepare({ tipo: 'foto' }, { tipo: 'foto' }, { tipo: 'anexo' });
  const [cover, blue, pdf] = [
    await sent(await send(envios[0]!.ticket, await photo('white'))),
    await sent(await send(envios[1]!.ticket, await photo('blue'))),
    await sent(await send(envios[2]!.ticket, Buffer.from('%PDF-1.7 ficha'))),
  ];
  const id = randomUUID();
  const sku = 'ONE' + id.slice(0, 8);
  const option = (varianteId: string) => ({ grupoId, varianteId });
  expect(
    await runTool(db, agent, 'propor_produto', {
      requestId: id,
      nome: 'Camisa',
      sku,
      extraData: { descricao: 'Algodão.', marca: 'Marca' },
      variacoes: [option('azul'), option('rosa')],
      detalhesVariacoes: [{ opcoes: [option('rosa')], sku: sku + '-FORN', gtin: '7891234567895' }],
      fotos: [{ uploadId: cover.uploadId }, { uploadId: blue.uploadId, variacao: option('azul') }],
      anexos: [{ uploadId: pdf.uploadId }],
    }),
  ).toMatchObject({ id, status: 'review' });
  const operator: Principal = { uid, mask: agent.mask, authTime: agent.authTime };
  expect(
    await review(db, operator, {
      action: 'review',
      id,
      revision: 1,
      decision: 'approve',
      confirmations: [],
    }),
  ).toMatchObject({ status: 'applied' });
  const parent = (await produtoCollection.docRef(db, {}, id).get()).data();
  const path = (v: string) => `documents/grupoDeVariacoes/${grupoId}/variacoes/${v}`;
  expect(parent).toMatchObject({
    sku,
    grupoDeVariacoesUid: [grupoId],
    variacoesUid: [path('azul'), path('rosa')],
    fotos: [{ variantePath: null }, { variantePath: path('azul') }],
    anexos: [{ arquivoOuterRef: expect.any(String) }],
  });
  const children = await produtoCollection.ref(db, {}).where('paiId', '==', id).get();
  const bySku = new Map(children.docs.map((d) => [d.get('sku') as string, d.data()]));
  expect([...bySku.keys()].sort()).toEqual([sku + '-FORN', sku + '-azul'].sort());
  expect(bySku.get(sku + '-FORN')).toMatchObject({
    gtin: '7891234567895',
    variacoesUid: [path('rosa')],
  });
  expect(bySku.get(sku + '-azul')?.gtin ?? null).toBeNull();
});

it('edits an existing product in one round: parent, new option with its photo, existing variation', async () => {
  const grupoId = randomUUID();
  const path = (v: string) => `documents/grupoDeVariacoes/${grupoId}/variacoes/${v}`;
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Cor',
    variacoes: ['azul', 'verde', 'rosa'].map((id) => ({ id, nome: id, codigo: '-' + id })),
  });
  const id = randomUUID();
  const sku = 'EDIT' + id.slice(0, 8);
  const product = (key: string) => produtoCollection.docRef(db, {}, key);
  await product(id).set({
    nome: 'Camisa',
    sku,
    custo: 10,
    grupoDeVariacoesUid: [grupoId],
    variacoesUid: [path('azul'), path('verde')],
    // Written by another screen, unknown to the proposal: an update must keep it.
    campoLegado: 'intacto',
  });
  for (const [ordem, cor] of ['azul', 'verde'].entries())
    await product(id + '-' + cor).set({
      nome: 'Camisa ' + cor,
      sku: sku + '-' + cor,
      paiId: id,
      ordem,
      grupoDeVariacoesUid: [grupoId],
      variacoesUid: [path(cor)],
    });
  const { envios } = await prepare({ tipo: 'foto' });
  const { uploadId } = await sent(await send(envios[0]!.ticket, await photo('pink')));
  const request = {
    produtoId: id,
    alteracoes: { pesoBrutoKg: 0.4 },
    variacoes: ['azul', 'verde', 'rosa'].map((varianteId) => ({ grupoId, varianteId })),
    edicoesVariacoes: [{ produtoId: id + '-azul', gtin: '7891234567895' }],
    fotos: { novas: [{ uploadId, variacao: { grupoId, varianteId: 'rosa' } }] },
  };
  const propose = async (requestId: string) =>
    runTool(db, agent, 'propor_edicao_completa', { requestId, ...request });
  const approve = (key: string) =>
    review(
      db,
      { uid, mask: agent.mask, authTime: agent.authTime },
      { action: 'review', id: key, revision: 1, decision: 'approve', confirmations: [] },
    );
  const [first, stale] = [randomUUID(), randomUUID()];
  expect(await propose(first)).toMatchObject({ status: 'review' });
  await runTool(db, agent, 'propor_edicao_completa', {
    requestId: stale,
    produtoId: id,
    alteracoes: { pesoBrutoKg: 0.9 },
  });
  expect((await product(id).get()).get('fotos')).toBeUndefined();
  expect(await approve(first)).toMatchObject({ status: 'applied' });
  const parent = (await product(id).get()).data();
  expect(parent).toMatchObject({
    custo: 10,
    pesoBrutoKg: 0.4,
    campoLegado: 'intacto',
    variacoesUid: [path('azul'), path('verde'), path('rosa')],
    fotos: [{ variantePath: path('rosa') }],
  });
  expect((await product(id + '-azul').get()).data()).toMatchObject({
    nome: 'Camisa azul',
    gtin: '7891234567895',
  });
  const family = await produtoCollection.ref(db, {}).where('paiId', '==', id).get();
  expect(family.docs.map((d) => d.get('sku') as string).sort()).toEqual([
    sku + '-azul',
    sku + '-rosa',
    sku + '-verde',
  ]);
  // A second proposal planned over the old product never overwrites the new state.
  expect(await approve(stale)).toMatchObject({ status: 'conflict' });
  expect((await product(id).get()).get('pesoBrutoKg')).toBe(0.4);
  expect((await produtoCollection.ref(db, {}).where('paiId', '==', id).get()).size).toBe(3);
});
