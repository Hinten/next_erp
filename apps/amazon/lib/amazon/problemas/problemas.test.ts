import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  idProblemaAnuncio,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import { listingAmazonSchema } from '@delfrance/integrations-amazon-sp-api';
import { produtoAmazonLinkCollection } from '@delfrance/data/admin/collections';
import { beforeEach, describe, expect, it } from 'vitest';

import { MOTIVO_GATE_LISTING_AMAZON } from '../listings/gateListing';
import { FakeDb, asDb } from '../testing/fakeDb';
import { encerrarProblemaDoLinkAmazon } from './encerrarProblema';
import { type SkuLidoAmazon, registrarProblemasAmazon } from './registrarProblemas';

const CONTA = 'conta-problemas';
const SKU = 'AZ/01'; // A slash: the row's id must hold it.
const AGORA = 1_790_000_000_000;

const link = (over: Record<string, unknown> = {}) => ({
  contaAmazonOuterRef: `documents/integracao/${CONTA}`,
  sku: SKU,
  ...over,
});
const LINK = 'produtos/filho/prodAmazon/l1';
const apagarLink = () =>
  produtoAmazonLinkCollection.docRef(asDb(db), { produtoId: 'filho' }, 'l1').delete();

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.seed('produtos/filho', { nome: 'Filho', paiId: 'pai' });
  db.seed('produtos/pai', { nome: 'Pai' });
  db.seed(LINK, link());
});

const suprimido = {
  code: '18027',
  message: 'Falta a imagem principal.',
  severity: 'ERROR',
  attributeNames: ['main_product_image_locator'],
  // Undeclared in the package's schema: its parse must let it through.
  enforcements: {
    actions: [{ action: 'SEARCH_SUPPRESSED' }],
    exemption: { status: 'NOT_EXEMPT' },
  },
};
const lido = (issues: unknown, over: Partial<SkuLidoAmazon> = {}): SkuLidoAmazon => ({
  sku: SKU,
  donoId: 'filho',
  linkDocId: 'l1',
  leitura: listingAmazonSchema.parse({ sku: SKU, issues }),
  ...over,
});
const registrar = (...lidos: SkuLidoAmazon[]) =>
  registrarProblemasAmazon(asDb(db), CONTA, lidos, AGORA);
const linha = (sku = SKU) =>
  db.ler(
    `problemasAnuncio/${idProblemaAnuncio({
      canal: CANAL_PROBLEMA_ANUNCIO.amazon,
      contaId: CONTA,
      anuncioId: sku,
    })}`,
  ) as ProblemaAnuncio | undefined;

describe('registrarProblemasAmazon', () => {
  it('opens a row under the family’s parent, with Amazon’s reason and fields', async () => {
    expect(await registrar(lido([suprimido]))).toBe(1);
    expect(linha()).toMatchObject({
      anuncioId: SKU,
      produtoId: 'pai',
      produtoNome: 'Pai',
      linkDocId: 'l1',
      efeito: EFEITO_PROBLEMA_ANUNCIO.penalizado,
      codigos: ['18027'],
      situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
    });
    // The next day, the same answer: nothing is written.
    expect(await registrar(lido([suprimido]))).toBe(0);
  });

  it('a warning Amazon has not acted on opens nothing', async () => {
    expect(await registrar(lido([{ code: '1', severity: 'WARNING' }]))).toBe(0);
    expect(linha()).toBeUndefined();
  });

  it('closes the row of a SKU that came back clean, and of one Amazon no longer lists', async () => {
    await registrar(lido([suprimido]));
    await registrar(lido([]));
    expect(linha()?.situacao).toBe(SITUACAO_PROBLEMA_ANUNCIO.resolvido);

    await registrar(lido([suprimido]));
    await registrar(lido(null, { leitura: MOTIVO_GATE_LISTING_AMAZON.naoListado }));
    expect(linha()?.situacao).toBe(SITUACAO_PROBLEMA_ANUNCIO.resolvido);
  });

  it('a SKU this page did not read keeps its row', async () => {
    await registrar(lido([suprimido]));
    await registrar(lido([], { sku: 'OUTRO' }));
    expect(linha()?.situacao).toBe(SITUACAO_PROBLEMA_ANUNCIO.aberto);
  });

  it('a link deleted after the page read it leaves no open row behind', async () => {
    // The deletion's own trigger ran first and found no row to close.
    await apagarLink();
    await registrar(lido([suprimido]));
    expect(linha()?.situacao).toBe(SITUACAO_PROBLEMA_ANUNCIO.resolvido);
  });

  it('healthy SKUs cost two queries for the whole page, and no document read', async () => {
    const lidos = Array.from({ length: 50 }, (_, i) => lido([], { sku: `S${String(i)}` }));
    expect(await registrar(...lidos)).toBe(0);
    expect(db.consultas).toHaveLength(2);
    expect(db.leituras).toEqual([]);
  });
});

describe('encerrarProblemaDoLinkAmazon', () => {
  const encerrar = (antes: Record<string, unknown>, depois: Record<string, unknown> | null) =>
    encerrarProblemaDoLinkAmazon(() => asDb(db), antes, depois, AGORA);
  const situacao = () => linha()?.situacao;

  it('closes the row when the link is deleted, or names another SKU', async () => {
    for (const depois of [null, link({ sku: 'OUTRO' })]) {
      db.seed(LINK, link());
      await registrar(lido([suprimido]));
      expect(situacao()).toBe(SITUACAO_PROBLEMA_ANUNCIO.aberto);
      if (depois === null) await apagarLink();
      else db.seed(LINK, depois);
      await encerrar(link(), depois);
      expect(situacao()).toBe(SITUACAO_PROBLEMA_ANUNCIO.resolvido);
    }
  });

  it('a duplicate link going away keeps the row, though both links share one id', async () => {
    // `idVinculoAmazon` depends on the conta and the SKU only: the deleted twin, under
    // another produto, was `l1` as well.
    await registrar(lido([suprimido]));
    await encerrar(link(), null);
    expect(situacao()).toBe(SITUACAO_PROBLEMA_ANUNCIO.aberto);
  });

  it('a link of another conta, or of another SKU, does not keep the row', async () => {
    await registrar(lido([suprimido]));
    await apagarLink();
    db.seed('produtos/pai/prodAmazon/l1', link({ contaAmazonOuterRef: 'integracao/outra' }));
    db.seed('produtos/pai/prodAmazon/l2', link({ sku: 'az/01' }));
    await encerrar(link(), null);
    expect(situacao()).toBe(SITUACAO_PROBLEMA_ANUNCIO.resolvido);
  });

  it('opens no handle for a write that keeps the SKU and the conta', async () => {
    const proibido = () => {
      throw new Error('getDb');
    };
    // The conta in its other stored form, beside a stock write-back.
    const depois = link({ contaAmazonOuterRef: `integracao/${CONTA}`, envioEstoqueAmazon: {} });
    await encerrarProblemaDoLinkAmazon(proibido, link(), depois, AGORA);
    await encerrarProblemaDoLinkAmazon(proibido, link({ sku: null }), null, AGORA);
  });

  it('a SKU with no row: one read, no write', async () => {
    await encerrar(link(), null);
    expect(db.leituras).toHaveLength(1);
    expect(db.escritas).toEqual([]);
  });
});
