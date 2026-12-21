/**
 * The I/O half of the ASIN repair on the counting fake db: the plan walks the
 * conta's link docs (masked), asks Amazon only for SKUs with a stored ASIN,
 * and keeps a doc whose produto holds a setting under the old key; the write
 * re-reads each doc and updates `asin` alone under its own precondition, and
 * reports a doc that changed, vanished or lost the race instead of writing it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { type ListingAmazon, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';

import type { LeituraSkuListingsAmazon } from '../listings/leituraLoteListings';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { MOTIVO_MANTER_ASIN_AMAZON } from './reparoAsin';
import {
  CAMPOS_VINCULO_REPARO_ASIN_AMAZON,
  DESFECHO_REPARO_ASIN_AMAZON,
  type LeitorListingsReparoAsinAmazon,
  type PlanoReparoAsinAmazon,
  type ResultadoReparoAsinAmazon,
  aplicarReparoAsinAmazon,
  planejarReparoAsinAmazon,
} from './reparoAsinFirestore';

const CONTA = 'conta-reparo';
const CANONICA = `documents/integracao/${CONTA}`;
const NUA = `integracao/${CONTA}`;
const AGORA = 7_000_000;

let db: FakeDb;
let pedidos: string[][];

beforeEach(() => {
  db = new FakeDb();
  db.exigirMascaraEm('prodAmazon');
  db.exigirMascaraEm('produtos');
  pedidos = [];
});

function vinculo(
  produtoId: string,
  linkId: string,
  dados: { sku: unknown; asin?: unknown; conta?: string },
): string {
  const caminho = `produtos/${produtoId}/prodAmazon/${linkId}`;
  db.seed(caminho, {
    contaAmazonOuterRef: dados.conta ?? CANONICA,
    sku: dados.sku,
    asin: dados.asin ?? null,
    productDataJson: { pesado: 'x'.repeat(32) },
  });
  return caminho;
}

function produto(id: string, extra: Record<string, unknown> = {}): void {
  db.seed(`produtos/${id}`, { nome: id, ...extra });
}

function br(asin: string): ListingAmazon {
  return {
    sku: 'x',
    summaries: [{ marketplaceId: MARKETPLACE_ID_BR, asin, status: ['BUYABLE'] }],
    relationships: [{ marketplaceId: MARKETPLACE_ID_BR, relationships: [] }],
  };
}

/** A reader answering from a table, recording every SKU list it is asked. */
function leitor(
  tabela: Readonly<Record<string, LeituraSkuListingsAmazon>>,
): LeitorListingsReparoAsinAmazon {
  return (skus) => {
    pedidos.push([...skus]);
    return Promise.resolve(
      new Map(skus.flatMap((s) => (tabela[s] === undefined ? [] : [[s, tabela[s]] as const]))),
    );
  };
}

const lido = (leitura: ListingAmazon | 'nao-listado'): LeituraSkuListingsAmazon => ({
  tipo: 'lido',
  leitura,
  confirmadoPorGet: false,
});

async function planejar(
  tabela: Readonly<Record<string, LeituraSkuListingsAmazon>>,
  skus: readonly string[] | null = null,
): Promise<PlanoReparoAsinAmazon> {
  return planejarReparoAsinAmazon(
    asDb(db),
    { contaId: CONTA, skus },
    { agora: () => AGORA, lerListings: leitor(tabela) },
  );
}

describe('planejarReparoAsinAmazon', () => {
  it('★ the stale doc is planned, every other shape counted, Amazon asked only for SKUs with an ASIN', async () => {
    produto('p-velho');
    vinculo('p-velho', 'B-ANTIGO', { sku: 'SKU-VELHO', asin: 'B-ANTIGO' });
    vinculo('p-ok', 'l', { sku: 'SKU-OK', asin: 'B-OK' });
    vinculo('p-sem-asin', 'l', { sku: 'SKU-SEM-ASIN' });
    vinculo('p-sumiu', 'l', { sku: 'SKU-SUMIU', asin: 'B-SUMIU' });
    vinculo('p-sem-caminho', 'l', { sku: 'SKU-SEM-CAMINHO', asin: 'B-X' });
    vinculo('p-nua', 'l', { sku: 'SKU-NUA', asin: 'B-NUA-ANTIGO', conta: NUA });
    produto('p-nua');
    vinculo('p-outra', 'l', {
      sku: 'SKU-OUTRA',
      asin: 'B-OUTRA',
      conta: 'documents/integracao/outra',
    });
    vinculo('p-sem-sku', 'l', { sku: null, asin: 'B-Z' });

    const plano = await planejar({
      'SKU-VELHO': lido(br('B-NOVO')),
      'SKU-OK': lido(br('B-OK')),
      'SKU-SUMIU': lido('nao-listado'),
      'SKU-SEM-CAMINHO': { tipo: 'sem-caminho' },
      'SKU-NUA': lido(br('B-NUA-NOVO')),
      'SKU-OUTRA': lido(br('B-QUALQUER')),
    });

    // Both ref forms walked; the other conta's doc never.
    expect(pedidos).toEqual([['SKU-NUA', 'SKU-OK', 'SKU-SEM-CAMINHO', 'SKU-SUMIU', 'SKU-VELHO']]);
    expect(plano.vinculosLidos).toBe(7);
    expect(plano.foraDeProdutoOuSemSku).toBe(1);
    expect(plano.semAsin).toBe(1);
    expect(
      plano.reparos.map((r) => [r.produtoId, r.linkId, r.sku, r.asinAntigo, r.decisao]),
    ).toEqual([
      ['p-nua', 'l', 'SKU-NUA', 'B-NUA-ANTIGO', { tipo: 'reparar', asinNovo: 'B-NUA-NOVO' }],
      ['p-velho', 'B-ANTIGO', 'SKU-VELHO', 'B-ANTIGO', { tipo: 'reparar', asinNovo: 'B-NOVO' }],
    ]);
    expect(plano.mantidos.map((m) => [m.sku, m.decisao])).toEqual([
      ['SKU-SEM-CAMINHO', { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.naoLido }],
      ['SKU-SUMIU', { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.naoListado }],
    ]);
    expect(plano.porDesfecho).toEqual({
      reparar: 2,
      confere: 1,
      'nao-listado': 1,
      pai: 0,
      'asins-multiplos': 0,
      'status-no-asin-antigo': 0,
      'nao-lido': 1,
    });
    // Reads only.
    expect(db.escritas).toEqual([]);
  });

  it('★ a produto holding a setting under the OLD key keeps its doc; one under another key does not', async () => {
    produto('p-com-status', {
      statusProdutosMarketplace: { [`${CONTA}_B-ANTIGO`]: { enviarEstoque: false } },
    });
    vinculo('p-com-status', 'l', { sku: 'SKU-A', asin: 'B-ANTIGO' });
    produto('p-outra-chave', { statusProdutosMarketplace: { [`${CONTA}_B-NOVO2`]: {} } });
    vinculo('p-outra-chave', 'l', { sku: 'SKU-B', asin: 'B-ANTIGO2' });

    const plano = await planejar({ 'SKU-A': lido(br('B-NOVO')), 'SKU-B': lido(br('B-NOVO2')) });

    expect(plano.reparos.map((r) => r.sku)).toEqual(['SKU-B']);
    expect(plano.mantidos.map((m) => [m.sku, m.decisao])).toEqual([
      ['SKU-A', { tipo: 'manter', motivo: MOTIVO_MANTER_ASIN_AMAZON.statusNoAsinAntigo }],
    ]);
  });

  it('--sku keeps only those SKUs: the others are counted and never read on Amazon', async () => {
    produto('p1');
    vinculo('p1', 'l', { sku: 'SKU-1', asin: 'B-1' });
    vinculo('p2', 'l', { sku: 'SKU-2', asin: 'B-2' });

    const plano = await planejar({ 'SKU-1': lido(br('B-1N')) }, ['SKU-1']);

    expect(pedidos).toEqual([['SKU-1']]);
    expect(plano.foraDoFiltro).toBe(1);
    expect(plano.reparos.map((r) => r.sku)).toEqual(['SKU-1']);
  });

  it('the link reads are masked to the SKU and the ASIN', async () => {
    vinculo('p1', 'l', { sku: 'SKU-1', asin: 'B-1' });
    await planejar({ 'SKU-1': lido(br('B-1')) });
    const lidas = db.leiturasDetalhadas.filter((l) => l.caminho === 'produtos/p1/prodAmazon/l');
    expect(lidas.map((l) => l.mascara)).toEqual([[...CAMPOS_VINCULO_REPARO_ASIN_AMAZON]]);
  });

  it('a conta id outside the grammar ⇒ RangeError, nothing read', async () => {
    await expect(
      planejarReparoAsinAmazon(
        asDb(db),
        { contaId: 'conta com espaço', skus: null },
        { agora: () => AGORA, lerListings: leitor({}) },
      ),
    ).rejects.toThrow(RangeError);
    expect(db.consultas).toEqual([]);
  });
});

describe('aplicarReparoAsinAmazon', () => {
  let relatados: ResultadoReparoAsinAmazon[];
  beforeEach(() => {
    relatados = [];
  });

  /** The write, with every outcome the callback reports kept in `relatados`. */
  async function aplicar(plano: PlanoReparoAsinAmazon) {
    const resultados = await aplicarReparoAsinAmazon(asDb(db), plano.reparos, {
      aoDesfecho: (r) => {
        relatados.push(r);
      },
    });
    expect(relatados).toEqual(resultados);
    return resultados;
  }

  async function planoDeDois() {
    produto('p1');
    produto('p2');
    const c1 = vinculo('p1', 'l', { sku: 'SKU-1', asin: 'B-1' });
    const c2 = vinculo('p2', 'l', { sku: 'SKU-2', asin: 'B-2' });
    const plano = await planejar({ 'SKU-1': lido(br('B-1N')), 'SKU-2': lido(br('B-2N')) });
    return { plano, c1, c2 };
  }

  it('★ a failure mid-run throws only AFTER the committed write before it was reported', async () => {
    const { plano, c1, c2 } = await planoDeDois();
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(c2, falha);
    await expect(
      aplicarReparoAsinAmazon(asDb(db), plano.reparos, {
        aoDesfecho: (r) => {
          relatados.push(r);
        },
      }),
    ).rejects.toBe(falha);
    expect(relatados.map((r) => [r.reparo.sku, r.desfecho])).toEqual([
      ['SKU-1', DESFECHO_REPARO_ASIN_AMAZON.reparado],
    ]);
    expect(db.ler(c1)).toMatchObject({ asin: 'B-1N' });
    expect(db.ler(c2)).toMatchObject({ asin: 'B-2' });
  });

  it('each outcome is reported before the next doc is written', async () => {
    const { plano, c2 } = await planoDeDois();
    let antesDoSegundo: string[] = [];
    db.antesDaProximaEscrita(c2, () => {
      antesDoSegundo = relatados.map((r) => r.reparo.sku);
    });
    await aplicar(plano);
    expect(antesDoSegundo).toEqual(['SKU-1']);
    expect(relatados.map((r) => r.reparo.sku)).toEqual(['SKU-1', 'SKU-2']);
  });

  async function planoDeUm(): Promise<{ plano: PlanoReparoAsinAmazon; caminho: string }> {
    produto('p1');
    const caminho = vinculo('p1', 'l', { sku: 'SKU-1', asin: 'B-ANTIGO' });
    const plano = await planejar({ 'SKU-1': lido(br('B-NOVO')) });
    return { plano, caminho };
  }

  it('★ writes `asin` alone, under a precondition, and keeps every other field', async () => {
    const { plano, caminho } = await planoDeUm();
    const resultados = await aplicar(plano);
    expect(resultados.map((r) => r.desfecho)).toEqual([DESFECHO_REPARO_ASIN_AMAZON.reparado]);
    expect(db.escritas.map((e) => [e.verbo, e.caminho, e.dados, e.comPrecondicao])).toEqual([
      ['update', caminho, { asin: 'B-NOVO' }, true],
    ]);
    expect(db.ler(caminho)).toMatchObject({
      sku: 'SKU-1',
      asin: 'B-NOVO',
      contaAmazonOuterRef: CANONICA,
    });
  });

  it('★ a doc whose ASIN changed since the plan ⇒ mudou, nothing written', async () => {
    const { plano, caminho } = await planoDeUm();
    db.seed(caminho, { contaAmazonOuterRef: CANONICA, sku: 'SKU-1', asin: 'B-OUTRO' });
    const resultados = await aplicar(plano);
    expect(resultados.map((r) => r.desfecho)).toEqual([DESFECHO_REPARO_ASIN_AMAZON.mudou]);
    expect(db.escritas).toEqual([]);
  });

  it('NEAR-MISS: a doc whose SKU changed (same ASIN) ⇒ mudou too', async () => {
    const { plano, caminho } = await planoDeUm();
    db.seed(caminho, { contaAmazonOuterRef: CANONICA, sku: 'SKU-OUTRO', asin: 'B-ANTIGO' });
    const resultados = await aplicar(plano);
    expect(resultados.map((r) => r.desfecho)).toEqual([DESFECHO_REPARO_ASIN_AMAZON.mudou]);
    expect(db.escritas).toEqual([]);
  });

  it('a doc gone since the plan ⇒ sumido, nothing written', async () => {
    const { plano, caminho } = await planoDeUm();
    db.apagar(caminho);
    const resultados = await aplicar(plano);
    expect(resultados.map((r) => r.desfecho)).toEqual([DESFECHO_REPARO_ASIN_AMAZON.sumido]);
    expect(db.escritas).toEqual([]);
  });

  it('★ another writer between the re-read and the update ⇒ conflito, theirs kept', async () => {
    const { plano, caminho } = await planoDeUm();
    db.antesDaProximaEscrita(caminho, () => {
      db.seed(caminho, { contaAmazonOuterRef: CANONICA, sku: 'SKU-1', asin: 'B-DE-OUTRO' });
    });
    const resultados = await aplicar(plano);
    expect(resultados.map((r) => r.desfecho)).toEqual([DESFECHO_REPARO_ASIN_AMAZON.conflito]);
    expect(db.ler(caminho)).toMatchObject({ asin: 'B-DE-OUTRO' });
  });
});
