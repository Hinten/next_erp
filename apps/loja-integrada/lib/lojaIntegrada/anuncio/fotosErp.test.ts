/**
 * What the ERP offers the store for the main product's photos (master plan step 11), against the
 * fake Firestore. Every id, address and token is invented; nothing here may reach a store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { varianteFakePath } from '@delfrance/schemas';

import { type DocData, FakeDb, asDb } from '../testing/fakeDb';
import {
  FILHO_2_ENVIAR_LI as FILHO_2,
  GRUPO_ENVIAR_LI,
  type OpcoesFamiliaEnviarLi,
  RAIZ_ENVIAR_LI as RAIZ,
  TOKEN_DA_FOTO_LI,
  enderecoDaFotoLi,
  fotoErpLi,
  seedFamiliaEnviarLi,
} from '../testing/rigEnviarLi';
import { type FotosDoErpLi, lerFotosDoErpLi } from './fotosErp';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('fotosErp.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function ler(o: OpcoesFamiliaEnviarLi, antes: (db: FakeDb) => void = () => undefined) {
  const db = new FakeDb();
  seedFamiliaEnviarLi(db, o);
  antes(db);
  db.leituras.length = 0;
  const lidas = await lerFotosDoErpLi(asDb(db), RAIZ);
  if (lidas === null) throw new Error('fotosErp.test: sem produto');
  return { db, lidas };
}

const jpeg = (id: string, tabela = false) => ({
  arquivoId: `${id}_jpeg`,
  mime: 'image/jpeg',
  tabela,
});
const ofertados = (f: FotosDoErpLi) => f.oferta.lista.map((x) => x.arquivoId);

describe('lerFotosDoErpLi', () => {
  it('each variation’s first photo, the main product’s, the chart’s last: the JPEG copies, at their addresses', async () => {
    const { lidas } = await ler({
      segundoFilho: {},
      fotos: {
        filho: ['arq-1', 'arq-8'],
        segundoFilho: ['arq-2'],
        raiz: ['arq-3', 'arq-1', 'arq-4'],
        tabela: ['arq-5', 'arq-9'],
      },
    });
    expect(lidas.oferta).toEqual({
      lista: [jpeg('arq-1'), jpeg('arq-2'), jpeg('arq-3'), jpeg('arq-4'), jpeg('arq-5', true)],
      naoOferecidas: [],
      totalFotos: 4,
    });
    expect(lidas.tabelaEncontrada).toBe(true);
    expect([...lidas.enderecos]).toEqual(
      ['arq-1', 'arq-2', 'arq-3', 'arq-4', 'arq-5'].map((id) => [
        `${id}_jpeg`,
        enderecoDaFotoLi(`${id}_jpeg`),
      ]),
    );
  });

  it('the variations in `ordem`, not by id', async () => {
    const { lidas } = await ler({
      filho: { ordem: 2 },
      segundoFilho: { ordem: 1 },
      fotos: { filho: ['arq-1'], segundoFilho: ['arq-2'] },
    });
    expect(ofertados(lidas)).toEqual(['arq-2_jpeg', 'arq-1_jpeg']);
  });

  it('a variation with no photo of its own ⇒ the main product’s photo of ITS option comes first', async () => {
    const DO_VAR_1 = varianteFakePath(GRUPO_ENVIAR_LI, 'var-1');
    const { lidas } = await ler({
      fotos: { raiz: ['arq-1', 'arq-2'] },
      raiz: { fotos: [fotoErpLi('arq-1'), fotoErpLi('arq-2', { variantePath: DO_VAR_1 })] },
    });
    expect(ofertados(lidas)).toEqual(['arq-2_jpeg', 'arq-1_jpeg']);
  });

  it('the documents read by id: the root, the chart, then each file once', async () => {
    const { db } = await ler({
      fotos: { filho: ['arq-1'], raiz: ['arq-1', 'arq-2'], tabela: ['arq-3'] },
    });
    expect(db.leituras).toEqual([
      `produtos/${RAIZ}`,
      'tabMedi/tab-1',
      'arquivos/arq-1_jpeg',
      'arquivos/arq-1',
      'arquivos/arq-2_jpeg',
      'arquivos/arq-2',
      'arquivos/arq-3_jpeg',
      'arquivos/arq-3',
    ]);
  });

  it('a family with no photo ⇒ nothing offered, and no file read', async () => {
    const { db, lidas } = await ler({});
    expect(lidas.oferta).toEqual({ lista: [], naoOferecidas: [], totalFotos: 0 });
    expect(lidas.naoOferecidas).toEqual({ 'sem-arquivo': [], 'nao-e-imagem': [] });
    expect(lidas.tabelaEncontrada).toBe(true);
    expect(db.leituras).toEqual([`produtos/${RAIZ}`]);
  });

  it('the root produto gone ⇒ `null`', async () => {
    expect(await lerFotosDoErpLi(asDb(new FakeDb()), RAIZ)).toBeNull();
  });

  describe('the size chart', () => {
    it.each([
      ['a document that does not exist', 'tabMedi/tab-9'],
      ['a ref outside the charts', 'produtos/tab-1'],
    ])('%s ⇒ not found, the product photos still offered', async (_c, ref) => {
      const { lidas } = await ler({
        fotos: { raiz: ['arq-1'] },
        raiz: { tabelaDeMedidasModaUid: ref },
      });
      expect(lidas.tabelaEncontrada).toBe(false);
      expect(lidas.oferta.lista).toEqual([jpeg('arq-1')]);
    });

    it('⚠️ NEAR-MISS: a chart that is there with no photo ⇒ found, nothing of it offered', async () => {
      const { lidas } = await ler({ fotos: { raiz: ['arq-1'], tabela: [] } });
      expect(lidas.tabelaEncontrada).toBe(true);
      expect(lidas.oferta.lista).toEqual([jpeg('arq-1')]);
    });
  });

  describe('a file the store cannot download', () => {
    /** One photo whose copy does not exist; its original as `original` says. */
    const comOriginal = (original: DocData | null) =>
      ler({
        fotos: { raiz: ['arq-1', 'arq-2'] },
        arquivos: { 'arq-1_jpeg': null, 'arq-1': original },
      });

    it('no copy yet ⇒ the original, with its own type', async () => {
      const { lidas } = await comOriginal({ contentType: 'image/webp' });
      expect(lidas.oferta.lista[0]).toEqual({
        arquivoId: 'arq-1',
        mime: 'image/webp',
        tabela: false,
      });
      expect(lidas.enderecos.get('arq-1')).toBe(enderecoDaFotoLi('arq-1'));
    });

    it.each([
      ['a `null` type', null],
      ['no type at all', undefined],
    ])('⚠️ NEAR-MISS: %s ⇒ still offered, as a JPEG', async (_c, tipo) => {
      const original: DocData = { url: enderecoDaFotoLi('arq-1'), contentType: tipo };
      if (tipo === undefined) delete original.contentType;
      const { lidas } = await ler(
        { fotos: { raiz: ['arq-1'] }, arquivos: { 'arq-1_jpeg': null, 'arq-1': null } },
        (db) => {
          db.seed('arquivos/arq-1', original);
        },
      );
      expect(lidas.oferta.lista).toEqual([
        { arquivoId: 'arq-1', mime: 'image/jpeg', tabela: false },
      ]);
    });

    it.each<[string, DocData | null]>([
      ['no document', null],
      ['no address', { url: null }],
      ['an address that is no text', { url: 7 }],
      ['an address that is not https', { url: 'http://fotos.invalid/arq-1' }],
      ['an address with a space', { url: 'https://fotos.invalid/arq 1' }],
      ['a type that does not read', { contentType: 7 }],
    ])('%s ⇒ `sem-arquivo`, named, its neighbour still offered', async (_c, original) => {
      const { lidas } = await comOriginal(original);
      expect(lidas.oferta.lista).toEqual([jpeg('arq-2')]);
      expect(lidas.oferta.totalFotos).toBe(2);
      expect(lidas.naoOferecidas).toEqual({ 'sem-arquivo': ['nº 1'], 'nao-e-imagem': [] });
      expect([...lidas.enderecos.keys()]).toEqual(['arq-2_jpeg']);
    });

    it('a file that is no image ⇒ `nao-e-imagem`, named apart', async () => {
      const { lidas } = await ler({
        segundoFilho: {},
        fotos: { filho: ['arq-1'], segundoFilho: ['arq-2'], raiz: ['arq-3'], tabela: ['arq-4'] },
        arquivos: {
          'arq-1_jpeg': null,
          'arq-1': { contentType: 'application/pdf' },
          'arq-2_jpeg': null,
          'arq-2': null,
          'arq-4_jpeg': null,
          'arq-4': null,
        },
      });
      expect(lidas.naoOferecidas).toEqual({
        'sem-arquivo': ['de SKU-A-2', 'da tabela de medidas'],
        'nao-e-imagem': ['de SKU-A-1'],
      });
      expect(lidas.oferta.lista).toEqual([jpeg('arq-3')]);
    });

    it('photos whose refs do not read ⇒ each one named by its place', async () => {
      const { lidas } = await ler({
        fotos: { raiz: ['arq-1'] },
        raiz: { fotos: [{ arquivoOuterRef: 7 }, fotoErpLi('arq-1'), null] },
      });
      expect(lidas.oferta).toMatchObject({ lista: [jpeg('arq-1')], totalFotos: 3 });
      expect(lidas.naoOferecidas).toEqual({ 'sem-arquivo': ['nº 1', 'nº 3'], 'nao-e-imagem': [] });
    });
  });

  it.each([
    [
      'two originals that do not read, one copy usable',
      [fotoErpLi('arq-1', { arquivoOuterRef: 7 }), fotoErpLi('arq-9', { arquivoOuterRef: 7 })],
      'arq-1_jpeg',
    ],
    [
      'two photos with no copy ref, one original usable',
      [
        fotoErpLi('arq-1', { arquivoJpegOuterRef: null }),
        fotoErpLi('arq-9', { arquivoJpegOuterRef: null }),
      ],
      'arq-1',
    ],
  ])('⚠️ NEAR-MISS: %s ⇒ only the other one is named', async (_c, fotos, oferecida) => {
    const { lidas } = await ler({ fotos: { raiz: ['arq-1'] }, raiz: { fotos } });
    expect(ofertados(lidas)).toEqual([oferecida]);
    expect(lidas.naoOferecidas).toEqual({ 'sem-arquivo': ['nº 2'], 'nao-e-imagem': [] });
  });

  describe('how a note names a photo', () => {
    const familia: OpcoesFamiliaEnviarLi = {
      segundoFilho: { fotos: [] },
      fotos: { filho: ['arq-1'], raiz: ['arq-2', 'arq-3'], tabela: ['arq-4'] },
    };

    it.each([
      ['a variation’s own photo, by its JPEG copy', 'arq-1_jpeg', 'de SKU-A-1'],
      ['the same photo by its original', 'arq-1', 'de SKU-A-1'],
      ['a main product photo a variation falls back to', 'arq-2_jpeg', 'nº 1'],
      ['another main product photo', 'arq-3_jpeg', 'nº 2'],
      ['the size chart’s', 'arq-4_jpeg', 'da tabela de medidas'],
    ])('%s ⇒ “%s” is “%s”', async (_c, id, nome) => {
      const { lidas } = await ler(familia);
      expect(lidas.nomeDaFoto(id, [])).toBe(nome);
    });

    it('a file the ERP no longer has ⇒ its place in the list that was sent', async () => {
      const { lidas } = await ler(familia);
      const lista = [
        { arquivoId: 'arq-1_jpeg', tabela: false },
        { arquivoId: 'arq-7_jpeg', tabela: false },
      ];
      expect(lidas.nomeDaFoto('arq-7_jpeg', lista)).toBe('nº 2 da lista enviada');
    });

    it('a variation with neither SKU nor name ⇒ its id', async () => {
      const { lidas } = await ler({
        fotos: { segundoFilho: ['arq-1'] },
        segundoFilho: { sku: null, nome: null },
      });
      expect(lidas.nomeDaFoto('arq-1', [])).toBe(`de ${FILHO_2}`);
    });
  });

  it('⚠️ the address stays out of everything but `enderecos`', async () => {
    const { lidas } = await ler({
      fotos: { filho: ['arq-1'], raiz: ['arq-2'] },
      arquivos: { 'arq-2_jpeg': null, 'arq-2': { contentType: 'text/plain' } },
    });
    const { enderecos, nomeDaFoto, ...resto } = lidas;
    expect(JSON.stringify([...enderecos])).toContain(TOKEN_DA_FOTO_LI);
    expect(JSON.stringify([resto, nomeDaFoto('arq-1', [])])).not.toContain(TOKEN_DA_FOTO_LI);
  });
});
