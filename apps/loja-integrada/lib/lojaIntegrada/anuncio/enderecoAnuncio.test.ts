/**
 * The main product's public address: which jobs store it, from the read each already makes; what is
 * no address; and whose it is after an unlink. Through the Enviar and the Pausar rigs, with the
 * production steps, up to what the card shows. Every value is invented; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { ACAO_ANUNCIO_LI, ESTADO_ANUNCIO_LI, ETAPA_ANUNCIO_LI } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import {
  CONTA_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  PRECO_DA_RAIZ_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  ateOPassoLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { lerCartaoAnuncioLi } from './cartaoAnuncio';
import { desvincularAnuncioLi } from './desvincularAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enderecoAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const { pausar, reativar } = ACAO_ANUNCIO_LI;
const E = ESTADO_ANUNCIO_LI;
const ENDERECO = 'https://loja.invalid/produto-500';
const ANTIGO = 'https://loja.invalid/antigo';
const ALVO = { contaId: CONTA_ENVIAR_LI, produtoId: RAIZ_ENVIAR_LI };

const montar = (pai: DocData = {}): RigEnviarLi =>
  montarEnviarLi({ filas: 'abertas', familia: { raiz: PRECO_DA_RAIZ_ENVIAR_LI }, pai });

const relogioDe = (rig: RigEnviarLi) => () => rig.relogio.agoraMs;

/** The address the card shows. */
async function urlNoCartao(rig: RigEnviarLi): Promise<string | null> {
  const deps = { agoraMs: relogioDe(rig), ambiente: rig.ambiente };
  const r = await lerCartaoAnuncioLi(asDb(rig.db), ALVO, deps);
  if (r.kind !== 'cartao') throw new Error(`enderecoAnuncio.test: ${r.kind}`);
  return r.resposta.url;
}

const guardado = (rig: RigEnviarLi) => {
  const { url, urlDe } = rig.lido();
  return { url, urlDe };
};

/** A Pausar click and its tasks. */
async function rodarPausar(rig: RigEnviarLi): Promise<void> {
  expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
  await rig.rodarTudo();
  expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
}

describe('the jobs that store it', () => {
  it.each([
    ['a Pausar', {}, rodarPausar],
    ['a Pausar of a product already hidden', { ativo: false }, rodarPausar],
    [
      'a Reativar',
      { ativo: false },
      async (rig: RigEnviarLi) => {
        expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
        await rig.rodarTudo();
      },
    ],
    [
      'an Enviar over a linked family',
      {},
      async (rig: RigEnviarLi) => {
        await rig.iniciarEnviar();
        await rig.rodarTudo();
      },
    ],
  ])('%s ⇒ stored and shown, by the same calls and writes as without one', async (_c, pai, job) => {
    const rig = montar({ ...pai, url: ENDERECO });
    const sem = montar({ ...pai, url: null });
    await job(rig);
    await job(sem);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(guardado(rig)).toEqual({ url: ENDERECO, urlDe: ID_PAI_ANUNCIO_LI });
    expect(await urlNoCartao(rig)).toBe(ENDERECO);
    expect(guardado(sem)).toEqual({ url: null, urlDe: null });
    expect(rig.p.chamadas()).toEqual(sem.p.chamadas());
    expect(rig.db.escritas.map((w) => w.caminho)).toEqual(sem.db.escritas.map((w) => w.caminho));
  });

  it('an Enviar that creates the family, with no photo to send ⇒ the new product’s', async () => {
    const rig = montarEnviarLi({
      filas: 'abertas',
      familia: { semVinculos: true, raiz: PRECO_DA_RAIZ_ENVIAR_LI },
    });
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA_ANUNCIO_LI.foto);
    Object.assign(rig.p.estado.produtos.get(ID_NOVO_ENVIAR_LI) ?? {}, { url: ENDERECO });
    await rig.rodarTudo();
    expect(rig.lido().estado).toBe(E.concluido);
    expect(guardado(rig)).toEqual({ url: ENDERECO, urlDe: ID_NOVO_ENVIAR_LI });
    expect(await urlNoCartao(rig)).toBe(ENDERECO);
  });

  it('⚠️ NEAR-MISS: a variation’s address is never the product’s', async () => {
    const rig = montar({ url: null });
    Object.assign(rig.p.estado.produtos.get(ID_FILHO_ANUNCIO_LI) ?? {}, { url: ENDERECO });
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.p.chamadas()).toContain(`GET /v1/produto/${String(ID_FILHO_ANUNCIO_LI)}/`);
    expect(guardado(rig)).toEqual({ url: null, urlDe: null });
  });

  it('⚠️ an answer that is not the main product’s ⇒ nothing stored', async () => {
    const rig = montar({ url: ENDERECO, tipo: 'normal' });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    await rig.rodarTudo();
    expect(rig.lido().estado).toBe(E.erro);
    expect(guardado(rig)).toEqual({ url: null, urlDe: null });
  });
});

describe('what is no address leaves the stored one', () => {
  async function pausarCom(pai: DocData): Promise<RigEnviarLi> {
    const rig = montar(pai);
    rig.db.seed(rig.caminhos.doc, {
      ...ALVO,
      acao: pausar,
      estado: E.concluido,
      execucao: 'exec-0',
      seq: 1,
      atualizadoEm: AGORA_MS - 3_600_000,
      url: ANTIGO,
      urlDe: ID_PAI_ANUNCIO_LI,
    });
    await rodarPausar(rig);
    return rig;
  }

  it.each([
    ['a script', { url: 'javascript:alert(1)' }],
    ['a path', { url: '/produto-500' }],
    ['a host with no scheme', { url: 'loja.invalid/produto-500' }],
    ['a number', { url: 500 }],
    ['a list of one', { url: [ENDERECO] }],
    ['an empty text', { url: '' }],
    ['`null`', { url: null }],
    // JSON drops it: the answer has no such key.
    ['no key', { url: undefined }],
  ])('%s', async (_caso, pai) => {
    const rig = await pausarCom(pai);
    expect(guardado(rig)).toEqual({ url: ANTIGO, urlDe: ID_PAI_ANUNCIO_LI });
    expect(await urlNoCartao(rig)).toBe(ANTIGO);
  });

  it.each([ENDERECO, 'http://loja.invalid/produto-500'])(
    'NEAR-MISS: %s takes its place',
    async (url) => {
      expect(guardado(await pausarCom({ url }))).toEqual({ url, urlDe: ID_PAI_ANUNCIO_LI });
    },
  );
});

describe('it is of ONE store product', () => {
  it('unlinked, then published as another product ⇒ no address until that one’s is read', async () => {
    const rig = montar({ url: ANTIGO });
    await rodarPausar(rig);
    expect(await urlNoCartao(rig)).toBe(ANTIGO);
    const entrada = { ...ALVO, loja: 'Loja 1', alvo: 'familia' } as const;
    const r = await desvincularAnuncioLi(asDb(rig.db), entrada, { agoraMs: relogioDe(rig) });
    expect(r.kind).toBe('desvinculado');
    expect(await urlNoCartao(rig)).toBeNull();
    rig.p.estado.produtos.delete(ID_PAI_ANUNCIO_LI);
    rig.p.estado.produtos.delete(ID_FILHO_ANUNCIO_LI);

    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, RAIZ_ENVIAR_LI, ETAPA_ANUNCIO_LI.foto);
    // Linked to the new product, whose address no job has read yet.
    expect(guardado(rig)).toEqual({ url: ANTIGO, urlDe: ID_PAI_ANUNCIO_LI });
    expect(await urlNoCartao(rig)).toBeNull();
    Object.assign(rig.p.estado.produtos.get(ID_NOVO_ENVIAR_LI) ?? {}, { url: ENDERECO });
    await rig.rodarTudo();
    expect(await urlNoCartao(rig)).toBe(ENDERECO);
  });
});
