import { createHash, randomUUID } from 'node:crypto';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import sharp from 'sharp';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import {
  buildFotoRefsFromArquivoId,
  firebaseDownloadUrl,
  productAnexoPath,
  productOriginalPath,
  productVideoPath,
  INTEGRACAO_TIPO,
  TIPO_VARIACAO,
} from '@delfrance/schemas';
import { mlStrictChart, UPTIN_CONFIRMATION } from '@delfrance/schemas/mercado-livre';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { getDb } from '../lib/admin';
import {
  authorize,
  consumeBudget,
  controlRef,
  denied,
  digest,
  scopes,
  type Principal,
} from './auth';
import { provider, consent } from './oauth';
import { review, runTool } from './review';
import * as marketplace from './marketplace';
import { prepareUptin } from './mlUptin';
import { editedGuide } from './mlCharts';
import {
  mcpRecords,
  produtoCollection,
  usuarioCollection,
  arquivoCollection,
  fotoReferenciaCollection,
  integracaoCollection,
  migracaoUptinMercadoLivreCollection,
  produtoMercadoLivreLinkCollection,
  produtoShopeeLinkCollection,
  grupoDeVariacoesCollection,
  tabelaDeMedidasCollection,
} from '@delfrance/data/admin/collections';
import { stage, thumbnail } from './photos';
import { stagedFile, stageMedia } from './media';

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

it('approves from an old login, but never for an agent, and still wants a recent login for the switch', async () => {
  vi.stubEnv('ERP_MCP_ML_SERVICE_ACCOUNT', 'mcp@demo-erp.iam.gserviceaccount.com');
  const { erpMcpConsole } = await import('./http');
  const verify = vi.spyOn(getAuth(app), 'verifyIdToken').mockResolvedValue({
    uid,
    auth_time: 1,
    permissions: String(operator.mask),
  } as unknown as DecodedIdToken);
  const call = (data: unknown) =>
    erpMcpConsole.run({
      data,
      auth: { uid, rawToken: 'id-token' },
      rawRequest: { rawBody: Buffer.from('{}') },
    } as unknown as Parameters<typeof erpMcpConsole.run>[0]);
  try {
    const id = randomUUID();
    const product = produtoCollection.docRef(db, {}, id);
    await runTool(db, delegated, 'propor_produto', {
      requestId: id,
      sku: 'QA' + id.slice(0, 8),
      nome: 'Camisa',
    });
    await expect(review(db, delegated, approve(id))).rejects.toThrow(denied().message);
    expect((await product.get()).exists).toBe(false);
    expect(await call(approve(id))).toMatchObject({ status: 'applied', revision: 2 });
    expect((await product.get()).get('nome')).toBe('Camisa');
    const audit = await mcpRecords.audit.docRef(db, {}, id + '-approved-1').get();
    expect(audit.data()).toMatchObject({ action: 'approved', uid });
    // Revocation is still checked on every console call.
    expect(verify).toHaveBeenCalledWith('id-token', true);
    await expect(call({ action: 'switch', enabled: false })).rejects.toThrow('Entre novamente');
    expect((await controlRef(db).get()).data()).toMatchObject({ enabled: true, generation: 1 });
  } finally {
    verify.mockRestore();
  }
});

it('creates a product with its size chart in one approval and refuses a chart changed meanwhile', async () => {
  const integracaoId = randomUUID();
  const grupoId = randomUUID();
  const tabMediId = randomUUID();
  await integracaoCollection.docRef(db, {}, integracaoId).set({
    user_id: 7,
    nome: 'Loja',
    ativo: true,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
  });
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Tamanho',
    tipo: TIPO_VARIACAO.tamanho,
    variacoes: ['p', 'm'].map((id) => ({ id, nome: id.toUpperCase(), codigo: '-' + id })),
  });
  const chart = (sizes: string[], chest = '90') =>
    editedGuide(
      mlStrictChart.parse({
        domain_id: 'MLB-T_SHIRTS',
        nome: 'Guia adulto',
        tipo: 'BODY_MEASURE',
        main_attribute_id: 'SIZE',
        attributes: [],
        rows: sizes.map((varianteId) => ({
          varianteId,
          attributes: [
            { id: 'SIZE', value_name: varianteId.toUpperCase() },
            { id: 'CHEST', value_name: chest, unit_id: 'cm' },
          ],
        })),
      }),
      grupoId,
      null,
      false,
    );
  const table = tabelaDeMedidasCollection.docRef(db, {}, tabMediId);
  await table.set({
    nome: 'Camisetas',
    codigo: null,
    descricao: null,
    tabelasDeMedidasMercadoLivre: { [integracaoId]: { tabelas: [chart(['p', 'm'])] } },
  });
  const propose = (requestId: string) =>
    runTool(db, delegated, 'propor_produto', {
      requestId,
      sku: 'TM' + requestId.slice(0, 8),
      nome: 'Camiseta',
      variacoes: ['p', 'm'].map((varianteId) => ({ grupoId, varianteId })),
      tabelaMedidas: { integracaoId, tabMediId },
    });
  const confirm = (id: string) => ({
    ...approve(id),
    confirmations: ['A tabela vale para todo o produto, inclusive nas outras contas e canais.'],
  });
  const id = randomUUID();
  expect(await propose(id)).toMatchObject({ status: 'review', id });
  expect(await review(db, operator, confirm(id))).toMatchObject({ status: 'applied' });
  const created = await produtoCollection.docRef(db, {}, id).get();
  expect(created.get('tabelaDeMedidasModaUid')).toBe('documents/tabMedi/' + tabMediId);
  expect((await produtoCollection.docRef(db, {}, id + '-v2').get()).exists).toBe(true);

  const stale = randomUUID();
  expect(await propose(stale)).toMatchObject({ status: 'review' });
  await table.update({
    // Same rows and sizes, one measurement changed: still a different chart.
    tabelasDeMedidasMercadoLivre: { [integracaoId]: { tabelas: [chart(['p', 'm'], '120')] } },
  });
  expect(await review(db, operator, confirm(stale))).toMatchObject({ status: 'conflict' });
  expect((await produtoCollection.docRef(db, {}, stale).get()).exists).toBe(false);

  // An existing product with no listing links through the dispatcher without
  // asking Mercado Livre; once it has a listing, the preflight is required again.
  vi.stubEnv('ERP_MCP_ML_URL', '');
  const preflight = vi.spyOn(marketplace, 'marketplaceRemote');
  try {
    await produtoCollection.docRef(db, {}, id).update({ tabelaDeMedidasModaUid: null });
    const target = { integracaoId, produtoId: id, tabMediId: tabMediId };
    await table.update({
      tabelasDeMedidasMercadoLivre: { [integracaoId]: { tabelas: [chart(['p', 'm'])] } },
    });
    const linkId = randomUUID();
    expect(
      await runTool(db, delegated, 'propor_vinculo_tabela', { ...target, requestId: linkId }),
    ).toMatchObject({ status: 'review', blocked: [] });
    expect(await review(db, operator, confirm(linkId))).toMatchObject({ status: 'applied' });
    expect((await produtoCollection.docRef(db, {}, id).get()).get('tabelaDeMedidasModaUid')).toBe(
      'documents/tabMedi/' + tabMediId,
    );
    expect(preflight).not.toHaveBeenCalled();
    await produtoMercadoLivreLinkCollection
      .docRef(db, { produtoId: id }, 'listing')
      .set({ contaOuterRef: 'integracao/' + integracaoId });
    await expect(runTool(db, delegated, 'avaliar_compatibilidade_tabela', target)).rejects.toThrow(
      /desativada/,
    );
    expect(preflight).toHaveBeenCalledTimes(1);
  } finally {
    preflight.mockRestore();
  }
});

it('keeps the recipe of each kit variation through an operator edit and the approval', async () => {
  const [grupoId, pecaId] = [randomUUID(), randomUUID()];
  const uid = (variante: string) => `documents/grupoDeVariacoes/${grupoId}/variacoes/${variante}`;
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Tamanho',
    tipo: TIPO_VARIACAO.tamanho,
    variacoes: ['p', 'm'].map((id) => ({ id, nome: id.toUpperCase(), codigo: '-' + id })),
  });
  const save = (id: string, data: object) =>
    produtoCollection.docRef(db, {}, id).set(produtoCollection.parse(data));
  // The component has no size M, so the matcher cannot suggest one: only the
  // recipe sent for that variation can fill it.
  await save(pecaId, { nome: 'Peça', sku: 'PC' + pecaId.slice(0, 8), custo: 5 });
  for (const variante of ['p', 'g'])
    await save(pecaId + '-' + variante, {
      nome: 'Peça ' + variante,
      sku: 'PC' + pecaId.slice(0, 8) + variante,
      paiId: pecaId,
      variacoesUid: [uid(variante)],
    });
  const id = randomUUID();
  const detalhesVariacoes = [
    {
      opcoes: [{ grupoId, varianteId: 'm' }],
      componentes: [{ produtoId: pecaId + '-g', quantidade: 3 }],
    },
  ];
  const input = {
    sku: 'KT' + id.slice(0, 8),
    nome: 'Kit',
    componentes: [{ produtoId: pecaId, quantidade: 2 }],
    variacoes: ['p', 'm'].map((varianteId) => ({ grupoId, varianteId })),
    detalhesVariacoes,
  };
  await runTool(db, delegated, 'propor_produto', { requestId: id, ...input });
  const stored = (await runTool(db, delegated, 'consultar_proposta', { id })) as {
    input: Record<string, unknown>;
  };
  expect(stored.input).toMatchObject({ detalhesVariacoes });
  await review(db, operator, {
    action: 'edit',
    id,
    revision: 1,
    input: { ...stored.input, nome: 'Kit revisado' },
  });
  const { confirmations } = (await runTool(db, delegated, 'consultar_proposta', { id })) as {
    confirmations: string[];
  };
  expect(await review(db, operator, { ...approve(id), revision: 2, confirmations })).toMatchObject({
    status: 'applied',
  });
  const filhos = await produtoCollection.ref(db, {}).where('paiId', '==', id).get();
  const receitas = Object.fromEntries(
    filhos.docs.map((d) => [
      (d.get('variacoesUid') as string[])[0],
      { ehKit: d.get('ehKit'), chaves: d.get('componentesKitKeys'), custo: d.get('custo') },
    ]),
  );
  expect(receitas).toEqual({
    [uid('p')]: { ehKit: true, chaves: [pecaId + '-p'], custo: 10 },
    [uid('m')]: { ehKit: true, chaves: [pecaId + '-g'], custo: 15 },
  });
});

it('chooses and links a size chart with no account, no integration permission and no Mercado Livre call', async () => {
  const [conta, outra, grupoId, tabMediId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await grupoDeVariacoesCollection.docRef(db, {}, grupoId).set({
    nome: 'Tamanho',
    tipo: TIPO_VARIACAO.tamanho,
    variacoes: ['p', 'm'].map((id) => ({ id, nome: id.toUpperCase(), codigo: '-' + id })),
  });
  const chart = (sizes: string[]) =>
    editedGuide(
      mlStrictChart.parse({
        domain_id: 'MLB-T_SHIRTS',
        nome: 'Guia adulto',
        tipo: 'BODY_MEASURE',
        main_attribute_id: 'SIZE',
        attributes: [],
        rows: sizes.map((varianteId) => ({
          varianteId,
          attributes: [{ id: 'SIZE', value_name: varianteId.toUpperCase() }],
        })),
      }),
      grupoId,
      null,
      false,
    );
  // Neither account document exists, as in a project not connected to Mercado Livre.
  await tabelaDeMedidasCollection.docRef(db, {}, tabMediId).set({
    nome: 'Camisetas ' + tabMediId,
    codigo: null,
    descricao: null,
    ultimaModificacao: Date.now(),
    tabelasDeMedidasMercadoLivre: {
      [conta]: { tabelas: [chart(['p', 'm'])] },
      [outra]: { tabelas: [chart(['p'])] },
    },
  });
  const agent = delegated;
  const reviewer = operator;
  const confirm = (id: string) => ({
    ...approve(id),
    confirmations: ['A tabela vale para todo o produto, inclusive nas outras contas e canais.'],
  });
  const preflight = vi.spyOn(marketplace, 'marketplaceRemote');
  try {
    expect(
      await runTool(db, agent, 'buscar_tabelas_medidas', { nome: 'Camisetas ' + tabMediId }),
    ).toMatchObject({
      preview: { tabelas: [{ tabMediId, guias: [{ chartIndex: 0 }, { chartIndex: 0 }] }] },
    });
    expect(await runTool(db, agent, 'obter_tabela_medidas', { tabMediId })).toMatchObject({
      preview: { tabMediId, integracaoId: null },
    });
    const id = randomUUID();
    expect(
      await runTool(db, agent, 'propor_produto', {
        requestId: id,
        sku: 'SC' + id.slice(0, 8),
        nome: 'Camiseta',
        variacoes: ['p', 'm'].map((varianteId) => ({ grupoId, varianteId })),
        tabelaMedidas: { tabMediId },
      }),
    ).toMatchObject({ status: 'review', blocked: [] });
    expect(await review(db, reviewer, confirm(id))).toMatchObject({ status: 'applied' });
    const product = produtoCollection.docRef(db, {}, id);
    expect((await product.get()).get('tabelaDeMedidasModaUid')).toBe(
      'documents/tabMedi/' + tabMediId,
    );

    await product.update({ tabelaDeMedidasModaUid: null });
    const target = { produtoId: id, tabMediId };
    const linkId = randomUUID();
    expect(
      await runTool(db, agent, 'propor_vinculo_tabela', { ...target, requestId: linkId }),
    ).toMatchObject({ status: 'review', blocked: [] });
    expect(await review(db, reviewer, confirm(linkId))).toMatchObject({ status: 'applied' });

    // A listing in any account blocks the account-free link.
    await product.update({ tabelaDeMedidasModaUid: null });
    await produtoMercadoLivreLinkCollection
      .docRef(db, { produtoId: id }, 'listing')
      .set({ contaOuterRef: 'documents/integracao/' + conta });
    const blockedId = randomUUID();
    expect(
      await runTool(db, agent, 'propor_vinculo_tabela', { ...target, requestId: blockedId }),
    ).toMatchObject({ status: 'draft', blocked: [expect.stringContaining(conta)] });
    // No call above got further than the check that finds nothing to ask.
    for (const { value } of preflight.mock.settledResults) expect(value).toBeUndefined();
  } finally {
    preflight.mockRestore();
  }

  // The same proposal can still name an account.
  await integracaoCollection.docRef(db, {}, conta).set({
    user_id: 7,
    nome: 'Loja',
    ativo: true,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
  });
  const other = randomUUID();
  await produtoCollection.docRef(db, {}, other).set({ nome: 'Sem anúncio' });
  const named = randomUUID();
  await runTool(db, delegated, 'propor_vinculo_tabela', {
    requestId: named,
    integracaoId: conta,
    produtoId: other,
    tabMediId,
  });
  expect(await review(db, operator, { action: 'get', id: named })).toMatchObject({ id: named });
});

it('lists the known proposals when one was stored by a newer version of the functions', async () => {
  const known = randomUUID();
  const newer = randomUUID();
  await runTool(db, delegated, 'propor_produto', {
    requestId: known,
    sku: 'ROL' + known.slice(0, 8),
    nome: 'Camisa',
  });
  const stored = await mcpRecords.proposals.docRef(db, {}, known).get();
  const row = JSON.parse(z.string().parse(stored.get('json'))) as Record<string, unknown>;
  await mcpRecords.proposals.docRef(db, {}, newer).set({
    uid: operator.uid,
    updatedAt: Date.now(),
    json: JSON.stringify({ ...row, id: newer, tool: 'propor_do_futuro' }),
  });
  for (const actor of [operator, delegated]) {
    const listed = z
      .object({ items: z.array(z.object({ id: z.string() })) })
      .parse(await review(db, actor, { action: 'list' }));
    const ids = listed.items.map((item) => item.id);
    expect(ids).toContain(known);
    expect(ids).not.toContain(newer);
  }
  await expect(review(db, operator, { action: 'get', id: newer })).rejects.toThrow(
    'Ferramenta desconhecida.',
  );
});

it('lets the agent replace its own pending proposal: twin warning, full read-back and a withdrawal that loses every race', async () => {
  const sku = 'DUP' + randomUUID().slice(0, 8);
  const first = randomUUID();
  const second = randomUUID();
  const file = (requestId: string, extra: Record<string, unknown> = {}) =>
    runTool(db, delegated, 'propor_produto', { requestId, sku, nome: 'Camisa', ...extra });
  const original = await file(first);
  expect(original).toMatchObject({ id: first, status: 'review', revision: 1 });
  expect(original).not.toHaveProperty('propostasPendentesMesmoSku');
  // The corrected proposal is filed whole, under a new requestId, and names its pending twin.
  expect(await file(second, { extraData: { descricao: 'Camisa de algodão.' } })).toMatchObject({
    id: second,
    propostasPendentesMesmoSku: [{ id: first, revision: 1, status: 'review' }],
  });
  // The agent can read back what it sent, and see the SKU in the list.
  expect(await runTool(db, delegated, 'consultar_proposta', { id: first })).toMatchObject({
    produtoId: first,
    revision: 1,
    input: { sku, nome: 'Camisa' },
    reviewPath: '/produtos/revisoes?id=' + first,
  });
  const listed = z
    .object({ items: z.array(z.record(z.string(), z.unknown())) })
    .parse(await runTool(db, delegated, 'listar_propostas', {}));
  expect(listed.items).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: second, sku, produtoId: second })]),
  );
  // A follow-up on the still-pending product explains why it fails.
  await expect(
    runTool(db, delegated, 'propor_alteracao_produto', {
      requestId: randomUUID(),
      produtoId: first,
      alteracoes: { nome: 'Blusa' },
    }),
  ).rejects.toThrow(/só existe depois de aprovado/);
  const withdraw = (id: string, revision: number, actor = delegated) =>
    runTool(db, actor, 'retirar_proposta', { id, revision, motivo: 'Substituída por ' + second });
  const reader: Principal = {
    ...delegated,
    grant: { ...delegated.grant!, scopes: ['catalog.read'] },
  };
  await expect(withdraw(first, 1, reader)).rejects.toThrow();
  const ref = mcpRecords.proposals.docRef(db, {}, first);
  await ref.update({ uid: 'different-owner' });
  await expect(withdraw(first, 1)).rejects.toThrow();
  await ref.update({ uid });
  await expect(withdraw(first, 2)).rejects.toThrow(/revisão 1/);
  expect(await withdraw(first, 1)).toEqual({ id: first, status: 'withdrawn', revision: 2 });
  expect((await mcpRecords.audit.docRef(db, {}, first + '-2').get()).data()).toMatchObject({
    status: 'withdrawn',
    source: 'mcp',
    proposalId: first,
  });
  await expect(review(db, operator, approve(first))).rejects.toThrow();
  await expect(withdraw(first, 2)).rejects.toThrow(/withdrawn/);
  expect((await produtoCollection.docRef(db, {}, first).get()).exists).toBe(false);
  // Approval and withdrawal of one revision: exactly one wins, and the record agrees with the catalog.
  const raced = randomUUID();
  await runTool(db, delegated, 'propor_produto', {
    requestId: raced,
    sku: 'RACE' + raced.slice(0, 8),
    nome: 'Camisa',
  });
  const race = await Promise.allSettled([review(db, operator, approve(raced)), withdraw(raced, 1)]);
  expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const settled = z
    .object({ status: z.string() })
    .parse(await review(db, operator, { action: 'get', id: raced }));
  expect(['applied', 'withdrawn']).toContain(settled.status);
  expect((await produtoCollection.docRef(db, {}, raced).get()).exists).toBe(
    settled.status === 'applied',
  );
  // An applied proposal is never withdrawn.
  expect(await review(db, operator, approve(second))).toMatchObject({ status: 'applied' });
  await expect(withdraw(second, 2)).rejects.toThrow(/applied/);
  // `conflict` has two origins. Found at approval (nothing approved), it is withdrawable.
  // Reached from a send receipt after approval (a size-chart upload), it stays with the operator.
  const asConflict = async (key: string, revision: number) => {
    const doc = mcpRecords.proposals.docRef(db, {}, key);
    const json = z.string().parse((await doc.get()).get('json'));
    await doc.update({
      json: JSON.stringify({ ...JSON.parse(json), status: 'conflict', revision }),
    });
  };
  const unapproved = randomUUID();
  await file(unapproved, { sku: 'C1' + unapproved.slice(0, 8) });
  await asConflict(unapproved, 2);
  expect(await withdraw(unapproved, 2)).toMatchObject({ status: 'withdrawn', revision: 3 });
  const sent = randomUUID();
  await file(sent, { sku: 'C2' + sent.slice(0, 8) });
  await mcpRecords.audit.docRef(db, {}, sent + '-approved-1').set({ action: 'approved', uid });
  await asConflict(sent, 3);
  await expect(withdraw(sent, 3)).rejects.toThrow(/já foi aprovada/);
  expect(
    z.string().parse((await mcpRecords.proposals.docRef(db, {}, sent).get()).get('json')),
  ).toMatch(/"status":"conflict"/);
});

it('replaces its own pending proposal in one call, or changes nothing', async () => {
  const sku = 'SUB' + randomUUID().slice(0, 8);
  const file = (requestId: string, extra: Record<string, unknown> = {}) =>
    runTool(db, delegated, 'propor_produto', { requestId, sku, nome: 'Camisa', ...extra });
  const status = async (id: string) => {
    const doc = await mcpRecords.proposals.docRef(db, {}, id).get();
    return doc.exists
      ? z.object({ status: z.string() }).parse(JSON.parse(z.string().parse(doc.get('json')))).status
      : null;
  };
  const [first, second] = [randomUUID(), randomUUID()];
  const original = await file(first);
  // Advice for the agent only: the operator's record never carries it.
  expect(original).toMatchObject({ faltando: expect.arrayContaining([expect.any(String)]) });
  expect(
    z.string().parse((await mcpRecords.proposals.docRef(db, {}, first).get()).get('json')),
  ).not.toContain('faltando');

  // A stale revision, an unknown proposal or a reused key create nothing.
  for (const substitui of [
    { id: first, revision: 2 },
    { id: randomUUID(), revision: 1 },
  ])
    await expect(file(second, { substitui })).rejects.toThrow(/não foi criada/);
  await expect(file(first, { substitui: { id: first, revision: 1 } })).rejects.toThrow(/novo/);
  expect(await status(second)).toBeNull();
  expect(await status(first)).toBe('review');

  const change = { nome: 'Camisa polo', substitui: { id: first, revision: 1, motivo: 'Nome' } };
  const replaced = await file(second, change);
  expect(replaced).toMatchObject({
    id: second,
    status: 'review',
    substituida: { id: first, status: 'withdrawn' },
  });
  expect(replaced).not.toHaveProperty('propostasPendentesMesmoSku');
  expect(replaced).toMatchObject({ input: { sku, nome: 'Camisa polo' } });
  expect(await runTool(db, delegated, 'consultar_proposta', { id: first })).toMatchObject({
    status: 'withdrawn',
    revision: 2,
    comment: expect.stringContaining(second),
  });
  // A lost answer is repeated as is: same proposal, nothing withdrawn twice.
  expect(await file(second, change)).toMatchObject({ id: second, revision: 1 });
  expect(await status(first)).toBe('withdrawn');
  // The same key cannot claim a replacement the first call never made.
  const other = randomUUID();
  await file(other, { sku: 'OTHER' + other.slice(0, 8) });
  await expect(
    file(second, { nome: 'Camisa polo', substitui: { id: other, revision: 1 } }),
  ).rejects.toThrow(/não substituiu/);
  expect(await status(other)).toBe('review');

  // An operator approving the old one while the agent replaces it: exactly one wins.
  const third = randomUUID();
  const race = await Promise.allSettled([
    review(db, operator, approve(second)),
    file(third, { sku: 'X' + sku, substitui: { id: second, revision: 1 } }),
  ]);
  expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  const approved = (await status(second)) === 'applied';
  expect(await status(second)).toBe(approved ? 'applied' : 'withdrawn');
  expect(await status(third)).toBe(approved ? null : 'review');
  expect((await produtoCollection.docRef(db, {}, second).get()).exists).toBe(approved);
});

it('keeps a generated SKU from proposal to approval and re-reviews when it was taken meanwhile', async () => {
  const skuOf = (row: unknown) =>
    z.object({ preview: z.object({ depois: z.object({ sku: z.string() }) }) }).parse(row).preview
      .depois.sku;
  const id = randomUUID();
  const args = { requestId: id, nome: 'Camisa sem SKU' };
  const proposed = await runTool(db, delegated, 'propor_produto', args);
  const sku = skuOf(proposed);
  expect(sku).toMatch(/^\d{1,9}$/u);
  // The omitted weight and box took the ERP defaults, which approval must reproduce too.
  expect(proposed).toMatchObject({
    status: 'review',
    warnings: [expect.stringContaining(sku), expect.stringContaining('Valores padrão do ERP')],
  });
  // A retry with the same key is the same proposal: the stored input carries no SKU nor defaults.
  expect(skuOf(await runTool(db, delegated, 'propor_produto', args))).toBe(sku);
  expect(await review(db, operator, approve(id))).toMatchObject({ status: 'applied' });
  expect((await produtoCollection.docRef(db, {}, id).get()).get('sku')).toBe(sku);
  expect((await produtoCollection.docRef(db, {}, id).get()).get('pesoBrutoKg')).toBe(1);

  const other = randomUUID();
  const taken = skuOf(
    await runTool(db, delegated, 'propor_produto', { requestId: other, nome: 'Outra camisa' }),
  );
  await produtoCollection.docRef(db, {}, randomUUID()).set({ nome: 'Concorrente', sku: taken });
  expect(await review(db, operator, approve(other))).toMatchObject({ status: 'conflict' });
  expect((await produtoCollection.docRef(db, {}, other).get()).exists).toBe(false);
});

it('rechecks UPtin proposals and verifies the actual receipt even when the original link is gone', async () => {
  const id = randomUUID();
  const target = { integracaoId: randomUUID(), produtoId: randomUUID(), linkDocId: 'legacy' };
  const item = {
    ...target,
    itemId: 'MLB321',
    sellerId: 123,
    estado: 'elegivel',
    status: 'active',
    variacoes: [{ id: '81', produtoId: 'child', linkDocId: 'v', sku: 'CAM-P' }],
    bloqueios: [],
    versao: 'a'.repeat(64),
  };
  const source = produtoMercadoLivreLinkCollection.docRef(db, target, target.linkDocId);
  await integracaoCollection.docRef(db, {}, target.integracaoId).set({
    user_id: item.sellerId,
    nome: 'Loja',
    ativo: true,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
  });
  await source.set({ id: item.itemId, contaOuterRef: 'integracao/' + target.integracaoId });
  const preflight = vi.spyOn(marketplace, 'marketplaceRemote').mockImplementation(async () => ({
    sellerId: item.sellerId,
    modeloUP: true,
    uptin: item,
  }));
  try {
    const request = (requestId: string) =>
      runTool(db, delegated, prepareUptin, {
        ...target,
        requestId,
        motivo: 'Preço por variação',
      });
    const confirm = (proposalId: string) => ({
      ...approve(proposalId),
      confirmations: [UPTIN_CONFIRMATION],
    });
    const stale = randomUUID();
    await request(stale);
    item.versao = 'b'.repeat(64);
    expect(await review(db, operator, confirm(stale))).toMatchObject({ status: 'conflict' });
    const proposal = await request(id);
    expect(proposal).toMatchObject({ id, status: 'review' });
    expect(proposal).not.toHaveProperty('send');
    await expect(review(db, operator, approve(id))).rejects.toThrow();
    await expect(review(db, delegated, confirm(id))).rejects.toThrow(denied().message);
    const results = await Promise.allSettled([
      review(db, operator, confirm(id)),
      review(db, operator, confirm(id)),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const approved = await review(db, operator, { action: 'get', id });
    expect(approved).toMatchObject({
      status: 'sending',
      revision: 2,
      send: { attempt: id, uptin: item },
    });
    const ref = mcpRecords.proposals.docRef(db, {}, id);
    const op = migracaoUptinMercadoLivreCollection.docRef(
      db,
      {},
      digest(target.integracaoId + '|' + item.itemId),
    );
    expect((await op.get()).exists).toBe(false);
    // Emulate the ML backend claiming the approved revision and losing the HTTP response.
    await ref.update({
      json: JSON.stringify({ ...approved, send: { attempt: id, uptin: item, consumed: true } }),
    });
    await op.set({
      produtoId: target.produtoId,
      linkDocId: target.linkDocId,
      sellerUserId: item.sellerId,
      attempt: id,
      claimedAt: Date.now(),
      dispatching: true,
      previousState: null,
      variations: item.variacoes,
    });
    const sent = { action: 'sent', id, revision: 2, status: 'applied' } as const;
    await expect(review(db, delegated, sent)).rejects.toThrow();
    expect(await review(db, operator, sent)).toMatchObject({ status: 'unconfirmed' });
    await source.delete();
    const destinos = [{ id: '81', itemId: 'MLB322' }];
    await op.update({ completed: true, destinos, variations: [] });
    const before = await ref.get();
    const status = await runTool(db, delegated, 'consultar_migracao_uptin', { id });
    expect(status).toMatchObject({ preview: { status: 'applied', destinos, itemId: item.itemId } });
    expect((await ref.get()).updateTime).toEqual(before.updateTime);
    expect(
      await review(db, operator, { ...sent, revision: 3, status: 'unconfirmed' }),
    ).toMatchObject({ status: 'applied', preview: { destinos } });
    await expect(review(db, operator, sent)).rejects.toThrow();
    await ref.update({ uid: 'different-owner' });
    await expect(runTool(db, delegated, 'consultar_migracao_uptin', { id })).rejects.toThrow();
  } finally {
    preflight.mockRestore();
  }
});

it('approves a Shopee edit once, and refuses one whose listing changed meanwhile', async () => {
  const [integracaoId, produtoId, linkDocId] = [randomUUID(), randomUUID(), 'A'.repeat(20)];
  await integracaoCollection.docRef(db, {}, integracaoId).set({
    shop_id: 555,
    nome: 'Loja',
    ativo: true,
    tipo: INTEGRACAO_TIPO.shopee,
  });
  await produtoCollection.docRef(db, {}, produtoId).set({ nome: 'Camisa', sku: 'QA' + produtoId });
  const link = produtoShopeeLinkCollection.docRef(db, { produtoId }, linkDocId);
  // A legacy field the edit does not know about must survive it.
  await link.set({
    contaProdutoShopeeOuterRef: 'integracao/' + integracaoId,
    item_id: 987,
    item_name: 'Camisa',
    campoAntigo: 'fica',
  });
  const preflight = vi.spyOn(marketplace, 'marketplaceRemote').mockImplementation(async () => ({
    shopId: 555,
    raizes: null,
    busca: null,
    recomendacoes: null,
    categorias: [],
    anuncios: [{ linkDocId, itemId: 987, aoVivo: null }],
  }));
  try {
    const request = (requestId: string, item_name: string) =>
      runTool(db, delegated, 'propor_anuncio_shopee', {
        requestId,
        integracaoId,
        produtoId,
        linkDocId,
        motivo: 'Título mais claro',
        item_name,
      });
    const stale = randomUUID();
    await request(stale, 'Camisa azul');
    await link.update({ item_name: 'Editado na tela' });
    expect(await review(db, operator, approve(stale))).toMatchObject({ status: 'conflict' });
    expect((await link.get()).get('item_name')).toBe('Editado na tela');

    const id = randomUUID();
    expect(await request(id, 'Camisa azul')).toMatchObject({ status: 'review' });
    expect((await link.get()).get('item_name')).toBe('Editado na tela');
    const before = Date.now();
    expect(await review(db, operator, approve(id))).toMatchObject({ status: 'applied' });
    const saved = (await link.get()).data()!;
    expect(saved).toMatchObject({
      item_name: 'Camisa azul',
      item_id: 987,
      campoAntigo: 'fica',
      edicaoErpRevisao: 1,
    });
    expect(saved.edicaoErpPendenteEm).toBeGreaterThanOrEqual(before);
  } finally {
    preflight.mockRestore();
  }
});

it('lets in only an active superuser, whatever other permissions the login has', async () => {
  const verify = (person: Principal) => db.runTransaction((tx) => authorize(db, tx, person));
  await verify(delegated);
  // A login made before the promotion: the profile says yes, the mask does not.
  const everyday = PERM.produto.read | PERM.produto.write | PERM.integracao.write;
  await expect(verify({ ...delegated, mask: everyday })).rejects.toThrow();
  // An employee with every role, whose login would still carry the old mask.
  await user.set({ ativo: true, colaborador: true, isSuperUser: false, cargos: ['todos'] });
  await expect(verify(delegated)).rejects.toThrow();
  await user.set({ ativo: true, isSuperUser: true, externalId: 'contato' });
  await expect(verify(delegated)).rejects.toThrow();
  await user.delete();
  await expect(verify(delegated)).rejects.toThrow();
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
  await expect(consent(db, { ...operator, authTime: 1 }, id, config, true)).rejects.toThrow(
    'Entre novamente',
  );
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
  // The catalog photo is readable with catalog.read alone, by its index only.
  const reader: Principal = {
    ...delegated,
    grant: { ...delegated.grant!, scopes: ['catalog.read'] },
  };
  const seen = z
    .object({ base64: z.string().min(10) })
    .parse(await runTool(db, reader, 'ver_foto_produto', { id, indice: 0 }));
  expect((await sharp(Buffer.from(seen.base64, 'base64')).metadata()).format).toBe('jpeg');
  await expect(runTool(db, reader, 'ver_foto_produto', { id, indice: 1 })).rejects.toThrow(
    /inexistente/,
  );
  await expect(runTool(db, reader, 'obter_foto', { uploadId })).rejects.toThrow();
  // Removing a photo is a reviewed proposal too.
  const removal = randomUUID();
  await runTool(db, delegated, 'organizar_fotos', {
    requestId: removal,
    id,
    owner: 'product',
    uploadIds: [],
    remover: [0],
  });
  expect((await product.get()).get('fotos')).toHaveLength(1);
  expect(await review(db, operator, approve(removal))).toMatchObject({ status: 'applied' });
  expect((await product.get()).get('fotos')).toEqual([]);
  // The removed photo is kept, readable in full size and restorable.
  const arquivoId = id + '_' + hash;
  const archive = fotoReferenciaCollection.docRef(db, { produtoId: id }, arquivoId);
  expect((await archive.get()).data()).toMatchObject({ origem: 'mcp', propostaId: removal });
  expect(await runTool(db, reader, 'listar_fotos_referencia', { id })).toMatchObject({
    preview: { fotos: [{ arquivoId, propostaId: removal }], proxima: null },
  });
  const original = z
    .object({
      preview: z.object({ url: z.url(), tamanhoBytes: z.number(), contentType: z.string() }),
    })
    .parse(
      await runTool(db, reader, 'baixar_foto_original', { id, referencia: arquivoId }),
    ).preview;
  expect(original.contentType).toBe('image/jpeg');
  expect(original.tamanhoBytes).toBe((await file.download())[0].length);
  await runTool(db, reader, 'ver_foto_produto', { id, referencia: arquivoId });
  const restore = randomUUID();
  await runTool(db, delegated, 'organizar_fotos', {
    requestId: restore,
    id,
    owner: 'product',
    uploadIds: [],
    restaurar: [{ arquivoId }],
  });
  expect(await review(db, operator, approve(restore))).toMatchObject({ status: 'applied' });
  expect((await product.get()).get('fotos')).toMatchObject([
    { arquivoOuterRef: 'documents/arquivos/' + arquivoId, variantePath: null },
  ]);
  expect((await archive.get()).exists).toBe(true);
});
it('serves a photo migrated from the legacy ERP, and never the file an edited url names', async () => {
  const id = randomUUID();
  const bucket = getStorage(app).bucket();
  const bytes = await sharp({ create: { width: 30, height: 30, channels: 3, background: 'red' } })
    .jpeg()
    .toBuffer();
  // The legacy record: `media/` is in the object's name and url, not in `filepath`.
  const arquivo = async (name: string, object: string) => {
    // The bucket is shared by every file of this suite, and one of them lists `media/`.
    onTestFinished(async () => {
      await bucket.file(object).delete({ ignoreNotFound: true });
    });
    await bucket.file(object).save(bytes, { contentType: 'image/jpeg', resumable: false });
    await arquivoCollection.docRef(db, {}, name).set({
      filetype: 'image',
      filepath: 'produtos',
      filename: name,
      url: firebaseDownloadUrl(bucket.name, object, 'token'),
    });
    return { arquivoOuterRef: 'documents/arquivos/' + name, variantePath: null };
  };
  const [good, other, hidden] = ['a', 'b', 'c'].map((n) => id + n) as [string, string, string];
  await produtoCollection.docRef(db, {}, id).set({
    nome: 'Fixture',
    sku: 'LEG' + id.slice(0, 6),
    fotos: [
      await arquivo(good, 'media/produtos/' + good),
      await arquivo(other, 'media/chat/' + other),
      await arquivo(hidden, 'mcp-staging/' + uid + '/' + hidden),
    ],
  });
  const seen = z
    .object({ base64: z.string() })
    .parse(await runTool(db, delegated, 'ver_foto_produto', { id, indice: 0 }));
  expect((await sharp(Buffer.from(seen.base64, 'base64')).metadata()).width).toBe(30);
  expect(await runTool(db, delegated, 'baixar_foto_original', { id, indice: 0 })).toMatchObject({
    preview: { arquivoId: good, tamanhoBytes: bytes.length },
  });
  for (const indice of [1, 2])
    for (const tool of ['ver_foto_produto', 'baixar_foto_original'])
      await expect(runTool(db, delegated, tool, { id, indice })).rejects.toThrow(
        /não tem arquivo disponível/,
      );
});
it('archives only photos that leave every gallery, on approval, and serves only its own references', async () => {
  const id = randomUUID();
  const other = randomUUID();
  const product = produtoCollection.docRef(db, {}, id);
  const foto = (arquivoId: string, variantePath: string | null = null) => ({
    ...buildFotoRefsFromArquivoId(arquivoId),
    variantePath,
  });
  // Another photo whose id differs only in case stays in the gallery: it is a different file.
  const [shared, plain, kept] = ['shared', 'plain', 'PLAIN'].map((n) => id + '_' + n) as [
    string,
    string,
    string,
  ];
  const references = fotoReferenciaCollection.ref(db, { produtoId: id });
  const fotos = [
    foto(shared),
    foto(shared, 'grupoDeVariacoes/g/variacoes/a'),
    foto(plain),
    foto(kept),
  ];
  await product.set({ nome: 'Fixture', sku: 'REF' + id.slice(0, 6), fotos });
  await produtoCollection
    .docRef(db, {}, other)
    .set({ nome: 'Outro', sku: 'REF' + other.slice(0, 6) });
  const organize = (input: object, requestId: string = randomUUID()) =>
    runTool(db, delegated, 'organizar_fotos', {
      requestId,
      id,
      owner: 'product',
      uploadIds: [],
      ...input,
    });
  // Neither proposing nor rejecting moves anything.
  const refused = randomUUID();
  await organize({ remover: [0, 2] }, refused);
  await review(db, operator, { ...approve(refused), decision: 'reject', comment: 'Não' });
  expect((await references.get()).size).toBe(0);
  expect((await product.get()).get('fotos')).toHaveLength(4);
  const requestId = randomUUID();
  expect(await organize({ remover: [0, 2] }, requestId)).toMatchObject({
    preview: { removidas: [0, 2], arquivadas: [2] },
  });
  expect(await review(db, operator, approve(requestId))).toMatchObject({ status: 'applied' });
  expect((await references.get()).docs.map((d) => d.id)).toEqual([plain]);
  // A photo of another product, a missing one, and an ambiguous request are refused.
  await expect(
    runTool(db, delegated, 'baixar_foto_original', { id: other, referencia: plain }),
  ).rejects.toThrow(/referência inexistente/);
  await expect(organize({ id: other, restaurar: [{ arquivoId: plain }] })).rejects.toThrow(
    /referência inexistente/,
  );
  await expect(
    runTool(db, delegated, 'ver_foto_produto', { id, indice: 0, referencia: plain }),
  ).rejects.toThrow(/só um/);
  await expect(runTool(db, delegated, 'ver_foto_produto', { id })).rejects.toThrow(/só um/);
  // The file must still exist, and a gallery never holds the same photo twice.
  await expect(organize({ restaurar: [{ arquivoId: plain }] })).rejects.toThrow(/não tem mais/);
  await arquivoCollection.docRef(db, {}, plain).set({ url: 'https://example.com/plain.jpg' });
  await expect(
    organize({ restaurar: [{ arquivoId: plain }, { arquivoId: plain }] }),
  ).rejects.toThrow(/já está/);
  await expect(
    organize({ restaurar: [{ arquivoId: plain, variacao: 'grupoDeVariacoes/g/variacoes/z' }] }),
  ).rejects.toThrow(/fora deste produto/);
});
it('still deletes a size chart photo: charts have no references', async () => {
  const id = randomUUID();
  const chart = tabelaDeMedidasCollection.docRef(db, {}, id);
  await chart.set({ nome: 'Tabela', fotos: [buildFotoRefsFromArquivoId(id + '_x')] });
  const requestId = randomUUID();
  const base = { id, owner: 'chart', uploadIds: [] };
  const proposal = z
    .object({ confirmations: z.array(z.string()), preview: z.looseObject({}) })
    .parse(await runTool(db, delegated, 'organizar_fotos', { ...base, requestId, remover: [0] }));
  expect(proposal.preview).toMatchObject({ removidas: [0], arquivadas: [] });
  const { confirmations } = proposal;
  expect(await review(db, operator, { ...approve(requestId), confirmations })).toMatchObject({
    status: 'applied',
  });
  expect((await chart.get()).get('fotos')).toEqual([]);
  expect((await fotoReferenciaCollection.ref(db, { produtoId: id }).get()).size).toBe(0);
  await expect(
    runTool(db, delegated, 'organizar_fotos', {
      ...base,
      requestId: randomUUID(),
      restaurar: [{ arquivoId: id + '_x' }],
    }),
  ).rejects.toThrow(/Só produtos/);
});
it('stages videos and attachments privately and attaches them only on approval', async () => {
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error('Storage emulator required');
  const id = randomUUID();
  const product = produtoCollection.docRef(db, {}, id);
  await product.set({ nome: 'Fixture', sku: 'MEDIA' + id.slice(0, 6) });
  const pdf = Buffer.from('%PDF-1.4\n%fixture ' + id + '\n%%EOF');
  await expect(
    runTool(db, delegated, 'enviar_arquivo', {
      tipo: 'anexo',
      base64: Buffer.from('<html>x</html>').toString('base64'),
    }),
  ).rejects.toThrow(/PDF/);
  await expect(
    runTool(db, delegated, 'enviar_arquivo', { tipo: 'video', base64: pdf.toString('base64') }),
  ).rejects.toThrow(/MP4/);
  const staged = z.object({ uploadId: z.uuid(), contentType: z.literal('application/pdf') }).parse(
    await runTool(db, delegated, 'enviar_arquivo', {
      tipo: 'anexo',
      nome: 'ficha.pdf',
      base64: pdf.toString('base64'),
    }),
  );
  await expect(
    runTool(db, delegated, 'organizar_fotos', {
      requestId: randomUUID(),
      id,
      owner: 'product',
      uploadIds: [staged.uploadId],
    }),
  ).rejects.toThrow(/organizar_midia/);
  const hash = createHash('sha512').update(pdf).digest('hex');
  const file = getStorage(app)
    .bucket()
    .file(productAnexoPath(id, hash, 'pdf'));
  const requestId = randomUUID();
  await runTool(db, delegated, 'organizar_midia', {
    requestId,
    id,
    tipo: 'anexo',
    uploadIds: [staged.uploadId],
  });
  expect((await file.exists())[0]).toBe(false);
  expect(await review(db, operator, approve(requestId))).toMatchObject({ status: 'applied' });
  expect((await file.exists())[0]).toBe(true);
  // The entry holds no name, so the file's own record is what names it from now on.
  expect((await arquivoCollection.docRef(db, {}, id + '_' + hash).get()).data()).toMatchObject({
    originalFilename: 'ficha.pdf',
    contentType: 'application/pdf',
  });
  expect((await product.get()).get('anexos')).toEqual([
    { arquivoOuterRef: 'documents/arquivos/' + id + '_' + hash },
  ]);
  const video = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom0000mp41' + id)]);
  const clip = z.object({ uploadId: z.uuid(), contentType: z.literal('video/mp4') }).parse(
    await runTool(db, delegated, 'enviar_arquivo', {
      tipo: 'video',
      base64: video.toString('base64'),
    }),
  );
  const second = randomUUID();
  const proposal = await runTool(db, delegated, 'organizar_midia', {
    requestId: second,
    id,
    tipo: 'video',
    uploadIds: [clip.uploadId],
  });
  expect(proposal).toMatchObject({ warnings: [expect.stringMatching(/Vídeos/)] });
  expect(await review(db, operator, approve(second))).toMatchObject({ status: 'applied' });
  expect((await product.get()).get('videos')).toMatchObject([
    { usarMercadoLivre: false, usarShopee: false, formato: null },
  ]);
});
it('serves a staged file to its owner in parts, and to nobody else', async () => {
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error('Storage emulator required');
  const parte = 8 * 1024 * 1024;
  // One byte past the first part: the last byte must arrive, in a part of its own.
  const pdf = Buffer.alloc(parte + 1, 7);
  pdf.write('%PDF-1.4');
  pdf[parte] = 9;
  const { uploadId } = await stageMedia(db, operator, {
    tipo: 'anexo',
    nome: 'arte.pdf',
    base64: pdf.toString('base64'),
  });
  const read = (n: number, person = operator) => stagedFile(db, person, { uploadId, parte: n });
  const [first, last] = [await read(0), await read(1)];
  expect([first, last]).toMatchObject(
    [0, 1].map(() => ({ contentType: 'application/pdf', partes: 2 })),
  );
  const joined = Buffer.concat([first, last].map((p) => Buffer.from(p.base64, 'base64')));
  expect(joined.equals(pdf)).toBe(true);
  await expect(read(2)).rejects.toThrow(/Parte do arquivo/);
  const stranger = randomUUID();
  await usuarioCollection.docRef(db, {}, stranger).set({ ativo: true, isSuperUser: true });
  await expect(read(0, { ...operator, uid: stranger })).rejects.toThrow(/ausente ou expirado/);
  await mcpRecords.uploads.docRef(db, {}, uploadId).update({ expiresAt: Date.now() - 1 });
  await expect(read(0)).rejects.toThrow(/ausente ou expirado/);
});
it('creates a new product with its photos, videos and attachments in a single approval', async () => {
  if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw new Error('Storage emulator required');
  const bucket = getStorage(app).bucket();
  const base64 = (
    await sharp({ create: { width: 120, height: 90, channels: 3, background: 'green' } })
      .png()
      .toBuffer()
  ).toString('base64');
  const photo = await stage(db, operator, { base64 });
  const pdf = Buffer.from('%PDF-1.4\n%novo ' + randomUUID() + '\n%%EOF');
  const mp4 = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypisom0000mp41' + randomUUID()),
  ]);
  const staged = z.object({ uploadId: z.uuid() });
  const anexo = staged.parse(
    await runTool(db, delegated, 'enviar_arquivo', {
      tipo: 'anexo',
      nome: 'ficha.pdf',
      base64: pdf.toString('base64'),
    }),
  );
  const clip = staged.parse(
    await runTool(db, delegated, 'enviar_arquivo', {
      tipo: 'video',
      base64: mp4.toString('base64'),
    }),
  );
  const sha = (b: Buffer) => createHash('sha512').update(b).digest('hex');
  const id = randomUUID();
  const media = {
    fotos: [{ uploadId: photo.uploadId }],
    videos: [{ uploadId: clip.uploadId }],
    anexos: [{ uploadId: anexo.uploadId }],
  };
  const proposal = await runTool(db, delegated, 'propor_produto', {
    requestId: id,
    sku: 'NEW' + id.slice(0, 8),
    nome: 'Camisa com fotos',
    ...media,
  });
  expect(proposal).toMatchObject({
    status: 'review',
    preview: { fotos: { fotosNovas: [{ uploadId: photo.uploadId }] } },
  });
  const objects = [
    bucket.file(productOriginalPath(id, photo.hash, 'jpg')),
    bucket.file(productAnexoPath(id, sha(pdf), 'pdf')),
    bucket.file(productVideoPath(id, sha(mp4), 'mp4')),
  ];
  // Nothing reaches the catalog bucket before approval.
  for (const file of objects) expect((await file.exists())[0]).toBe(false);
  const product = produtoCollection.docRef(db, {}, id);
  const races = await Promise.allSettled([
    review(db, operator, approve(id)),
    review(db, operator, approve(id)),
  ]);
  expect(races.filter((r) => r.status === 'fulfilled')).toMatchObject([
    { value: { status: 'applied' } },
  ]);
  for (const file of objects) expect((await file.exists())[0]).toBe(true);
  const created = (await product.get()).data();
  expect(created).toMatchObject({
    filhoUnicoId: id + '-un',
    fotos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_' + photo.hash, variantePath: null }],
    anexos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_' + sha(pdf) }],
    videos: [{ arquivoOuterRef: 'documents/arquivos/' + id + '_' + sha(mp4) }],
  });
  expect((await produtoCollection.docRef(db, {}, id + '-un').get()).get('fotos') ?? []).toEqual([]);
  const lock = (key: string) =>
    mcpRecords.credentials.docRef(db, {}, 'photos-' + digest(JSON.stringify(['product', key])));
  expect((await lock(id).get()).exists).toBe(false);

  // An approval refused before the copy promotes nothing and creates nothing.
  const other = randomUUID();
  const sku = 'TAKEN' + other.slice(0, 8);
  await runTool(db, delegated, 'propor_produto', {
    requestId: other,
    sku,
    nome: 'Outra camisa',
    ...media,
  });
  await produtoCollection.docRef(db, {}, randomUUID()).set({ nome: 'Concorrente', sku });
  await expect(review(db, operator, approve(other))).rejects.toThrow(/SKU/);
  expect((await produtoCollection.docRef(db, {}, other).get()).exists).toBe(false);
  expect((await bucket.file(productOriginalPath(other, photo.hash, 'jpg')).exists())[0]).toBe(
    false,
  );
  expect((await lock(other).get()).exists).toBe(false);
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
