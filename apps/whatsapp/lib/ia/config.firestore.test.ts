import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import {
  configAtendimentoIaCollection,
  integracaoCollection,
  versaoPromptIaCollection,
} from '@delfrance/data/admin/collections';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID as DOC_ID,
  INTEGRACAO_TIPO,
  PROMPT_PADRAO_ATENDIMENTO_IA,
} from '@delfrance/schemas';
import {
  ConfigIaConflitoError,
  publicarPromptIa,
  publicarPromptIaSchema,
  salvarConfigIa,
} from './config';

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp')
  throw new Error('Run only on the local Firestore emulator, project demo-erp.');
const db = new Firestore({ projectId: project, databaseId: 'default' });
afterAll(() => db.terminate());

const ref = configAtendimentoIaCollection.docRef(db, {}, DOC_ID);
const versao = (n: number) =>
  versaoPromptIaCollection.docRef(db, { agenteId: DOC_ID }, String(n)).get();
const salvar = (revisao: number, config: Record<string, unknown>) =>
  salvarConfigIa(db, 'u1', { revisao, config });
const publicar = (pedido: Record<string, unknown>) =>
  publicarPromptIa(db, 'u1', publicarPromptIaSchema.parse({ nota: '', ...pedido }));
const lida = async () => (await ref.get()).data()!;
const prompt = (atendimento: string) => ({ ...PROMPT_PADRAO_ATENDIMENTO_IA, atendimento });

beforeEach(() => db.recursiveDelete(ref));

describe('salvarConfigIa', () => {
  it('creates the document, then changes only what was sent', async () => {
    expect(await salvar(0, { ativo: true, temperatura: 0.5 })).toEqual({ revisao: 1 });
    // Fields the page may not set are ignored.
    await salvar(1, { temperatura: 0.7, versaoPublicada: 9, alteradoPor: 'outro' });
    expect(await lida()).toMatchObject({
      ativo: true,
      temperatura: 0.7,
      versaoPublicada: null,
      revisao: 2,
      alteradoPor: 'u1',
    });
  });

  it('lets one of two people saving over the same revision through', async () => {
    const r = await Promise.allSettled([salvar(0, { temperatura: 1 }), salvar(0, { ativo: true })]);
    const falhas = r.flatMap((x) => (x.status === 'rejected' ? [x.reason as unknown] : []));
    expect(falhas).toEqual([expect.any(ConfigIaConflitoError)]);
    expect((await lida()).revisao).toBe(1);
  });

  it('refuses a value out of range and repairs a broken document', async () => {
    await ref.set({ ativo: true, temperatura: 'quente', revisao: 4 });
    await expect(salvar(4, { temperatura: 9 })).rejects.toThrow('temperatura');
    await salvar(4, { temperatura: 0.4 });
    expect(await lida()).toMatchObject({ ativo: true, temperatura: 0.4, revisao: 5 });
  });

  it('refuses a mode that does not work yet, and always lets one go down', async () => {
    const id = randomUUID();
    await integracaoCollection.set(db, {}, id, { tipo: INTEGRACAO_TIPO.whatsapp, nome: 'Loja' });
    await expect(salvar(0, { contas: { [id]: { modo: 'automatica' } } })).rejects.toThrow(
      'ainda não está disponível',
    );
    await expect(salvar(0, { contas: { [id]: { modo: 'sombra' } } })).rejects.toThrow(
      'sem lista de preços',
    );
    await ref.set({ contas: { [id]: { modo: 'automatica' } }, revisao: 1 });
    // The account has no price list, and turning the AI off still works.
    await salvar(1, { contas: { [id]: { modo: 'desligada' } } });
    expect((await lida()).contas).toMatchObject({ [id]: { modo: 'desligada' } });
  });
});

describe('blanks the analysis leaves', () => {
  it('keeps them out of an active policy and out of a published prompt', async () => {
    const politica = { id: 'p', titulo: 'Troca', texto: 'Em [PRAZO].', ativa: false };
    await salvar(0, { politicas: [politica], rascunho: prompt('Chega em [PRAZO]') });
    await expect(salvar(1, { politicas: [{ ...politica, ativa: true }] })).rejects.toThrow(
      '[PRAZO] na política "Troca"',
    );
    await expect(publicar({ revisao: 1 })).rejects.toThrow('[PRAZO]');
    expect(await lida()).toMatchObject({ revisao: 1, versaoPublicada: null });
  });
});

describe('publicarPromptIa', () => {
  it('numbers each version, clears the draft and never rewrites one', async () => {
    await expect(publicar({ revisao: 0 })).rejects.toThrow('Não há rascunho');
    await salvar(0, { rascunho: prompt('um') });
    expect(await publicar({ revisao: 1, nota: ' primeira ' })).toEqual({ revisao: 2, numero: 1 });
    expect(await lida()).toMatchObject({ versaoPublicada: 1, rascunho: null });
    expect((await versao(1)).data()).toMatchObject({
      prompt: { atendimento: 'um' },
      nota: 'primeira',
      publicadoPor: 'u1',
    });

    await salvar(2, { rascunho: prompt('dois') });
    await publicar({ revisao: 3 });
    // Restoring publishes the old text again and keeps the draft being written.
    await salvar(4, { rascunho: prompt('três') });
    expect(await publicar({ revisao: 5, restaurar: 1 })).toMatchObject({ numero: 3 });
    expect((await versao(3)).data()).toMatchObject({
      prompt: { atendimento: 'um' },
      restauradaDe: 1,
    });
    expect((await lida()).rascunho).toMatchObject({ atendimento: 'três' });
    expect((await versao(2)).data()).toMatchObject({ prompt: { atendimento: 'dois' } });
  });

  it('goes on from the newest version when the document lost its number', async () => {
    await publicar({ revisao: 0, restaurar: 0 });
    await publicar({ revisao: 1, restaurar: 0 });
    await ref.set({ versaoPublicada: '2', revisao: 2 });
    expect(await publicar({ revisao: 2, restaurar: 1 })).toMatchObject({ numero: 3 });
  });

  it('restores the shipped text, and refuses an empty one, a lost one and an old page', async () => {
    await publicar({ revisao: 0, restaurar: 0 });
    expect((await versao(1)).data()).toMatchObject({ prompt: PROMPT_PADRAO_ATENDIMENTO_IA });
    await expect(publicar({ revisao: 1, restaurar: 8 })).rejects.toThrow('não encontrada');
    await expect(publicar({ revisao: 0, restaurar: 0 })).rejects.toThrow(ConfigIaConflitoError);
    await salvar(1, { rascunho: prompt(' ') });
    await expect(publicar({ revisao: 2 })).rejects.toThrow('Como atender');
  });
});
