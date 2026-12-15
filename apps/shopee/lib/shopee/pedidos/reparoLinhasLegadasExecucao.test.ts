import { describe, expect, it } from 'vitest';

import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { makeItemEnsureUniqueId, makePedidoIdShopee } from './orderIds';
import {
  executarReparoLinhasLegadas,
  type EventoReparo,
  type OpcoesReparo,
} from './reparoLinhasLegadasExecucao';

const CONTA = 'int-shopee';
const DESDE_US = 1_765_508_400_000_000; // 2026-12-12 00:00 BRT
const NOW_US = DESDE_US + 3 * 86_400_000_000;

function linhas(orderSn: string, ordem = 0): Record<string, Record<string, unknown>[]> {
  const mktplaceId = '12984093';
  return {
    'prod-a': [
      {
        produtoUid: 'prod-a',
        ordem,
        ensureUniqueId: null,
        mktplaceId: '846056136',
        quantidade: 2,
        precoDeVenda: 30,
        custo: 7,
      },
      {
        produtoUid: 'prod-a',
        ordem,
        ensureUniqueId: makeItemEnsureUniqueId(orderSn, mktplaceId, ordem),
        mktplaceId,
        quantidade: 2,
        precoDeVenda: 28,
        custo: null,
      },
    ],
  };
}

/** A doubled Shopee pedido, written by the importer after the cutover. */
function semearDuplicado(db: FakeDb, orderSn: string, extra: Record<string, unknown> = {}): string {
  const id = makePedidoIdShopee(CONTA, orderSn);
  db.seed(`pedidos/${id}`, {
    numero: orderSn,
    integracaoPedidoOuterRef: `documents/integracao/${CONTA}`,
    estado: 'pago',
    marketplace: { tipo: 'shopee', status: 'READY_TO_SHIP' },
    itens: linhas(orderSn),
    itensIds: ['prod-a'],
    valorCobrado: 60,
    estoqueAplicado: { depositoId: 'dep', removido: { 'prod-a': 4 } },
    ultimaModificacao: DESDE_US + 1_000_000,
    ...extra,
  });
  return id;
}

function rodar(db: FakeDb, opcoes: Partial<OpcoesReparo> = {}) {
  const eventos: EventoReparo[] = [];
  const resumo = executarReparoLinhasLegadas(asDb(db), {
    apply: false,
    desdeUs: DESDE_US,
    nowUs: NOW_US,
    pedidoIds: null,
    aoEvento: (e) => eventos.push(e),
    ...opcoes,
  });
  return { resumo, eventos };
}

describe('executarReparoLinhasLegadas — a varredura', () => {
  it('DRY-RUN: planeja e não grava nada', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA');
    const { resumo, eventos } = rodar(db);

    expect(await resumo).toMatchObject({
      lidos: 1,
      shopee: 1,
      reparados: 1,
      pares: 1,
      conflitos: 0,
    });
    expect(db.writes).toEqual([]);
    expect(eventos.filter((e) => e.kind === 'reparo')).toEqual([
      {
        kind: 'reparo',
        pedidoId: id,
        orderSn: '261210AAA',
        integracaoId: CONTA,
        estado: 'pago',
        statusShopee: 'READY_TO_SHIP',
        pares: [{ ordem: 0, grupoDaCopia: 'prod-a', quantidade: 2 }],
        ordensARevisar: [],
        devolveEstoque: true,
        desfecho: 'dry-run',
      },
    ]);
  });

  it('APPLY: grava SÓ itens, itensIds e ultimaModificacao — o resto do pedido fica', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA');
    const { resumo } = rodar(db, { apply: true });

    expect(await resumo).toMatchObject({ reparados: 1, pares: 1 });
    expect(db.writes).toHaveLength(1);
    expect(Object.keys(db.writes[0]!.patch).sort()).toEqual([
      'itens',
      'itensIds',
      'ultimaModificacao',
    ]);
    const doc = db.store[`pedidos/${id}`]!.data;
    const linhasGravadas = (doc.itens as Record<string, Record<string, unknown>[]>)['prod-a']!;
    expect(linhasGravadas).toHaveLength(1);
    expect(linhasGravadas[0]).toMatchObject({ custo: 7, mktplaceId: '12984093', precoDeVenda: 28 });
    expect(doc.ultimaModificacao).toBe(NOW_US);
    // stock is the trigger's job: the snapshot is untouched here
    expect(doc.estoqueAplicado).toEqual({ depositoId: 'dep', removido: { 'prod-a': 4 } });
    expect(doc.valorCobrado).toBe(60);
  });

  it('uma segunda rodada não acha mais nada (a checagem de idempotência)', async () => {
    const db = new FakeDb();
    semearDuplicado(db, '261210AAA');
    await rodar(db, { apply: true }).resumo;
    const segunda = await rodar(db, { apply: true }).resumo;

    expect(segunda).toMatchObject({ shopee: 1, reparados: 0 });
    expect(segunda.porMotivo['sem-duplicata']).toBe(1);
    expect(db.writes).toHaveLength(1);
  });

  it('⚠️ um pedido que NÃO é da Shopee (a prova de identidade falha) é lido e ignorado', async () => {
    const db = new FakeDb();
    db.seed('pedidos/manual-1', {
      numero: '261210AAA',
      integracaoPedidoOuterRef: `documents/integracao/${CONTA}`,
      itens: linhas('261210AAA'),
      ultimaModificacao: DESDE_US + 1,
    });
    const { resumo } = rodar(db, { apply: true });
    expect(await resumo).toMatchObject({ lidos: 1, shopee: 0, reparados: 0 });
    expect(db.writes).toEqual([]);
  });

  it('⚠️ um pedido não escrito desde o cutover (carimbo em ms, ou antigo) não é alcançado', async () => {
    const db = new FakeDb();
    semearDuplicado(db, '261210AAA', { ultimaModificacao: 1_765_000_000_000 }); // ms
    semearDuplicado(db, '261210BBB', { ultimaModificacao: DESDE_US - 1 });
    const { resumo } = rodar(db, { apply: true });
    expect(await resumo).toMatchObject({ lidos: 0, reparados: 0 });
  });

  it('pagina pelo cursor e lê todos — inclusive carimbos iguais', async () => {
    const db = new FakeDb();
    for (const sn of ['A1', 'A2', 'A3']) {
      semearDuplicado(db, sn, { ultimaModificacao: DESDE_US + 5 });
    }
    const { resumo } = rodar(db, { apply: true, tamanhoPagina: 1 });
    expect(await resumo).toMatchObject({ lidos: 3, reparados: 3, paginas: 4 });
  });

  it('⚠️ uma escrita concorrente entre a leitura e o reparo ⇒ conflito, nada sobrescrito', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA');
    const { resumo, eventos } = rodar(db, {
      apply: true,
      aoEvento: (e) => {
        eventos.push(e);
        // another writer lands after the page was read
        if (e.kind === 'pagina') {
          db.seed(`pedidos/${id}`, { ...db.store[`pedidos/${id}`]!.data, valorCobrado: 61 });
        }
      },
    });

    expect(await resumo).toMatchObject({ reparados: 0, conflitos: 1 });
    expect(db.writes).toEqual([]);
    expect(db.store[`pedidos/${id}`]!.data.valorCobrado).toBe(61);
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({ desfecho: 'conflito' });
  });

  it('⚠️ um erro que não é de precondição PROPAGA — nunca vira um conflito silencioso', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA');
    db.falhasDeUpdate.set(`pedidos/${id}`, grpc(14, 'UNAVAILABLE'));
    await expect(rodar(db, { apply: true }).resumo).rejects.toThrow('UNAVAILABLE');
  });

  it('⚠️ linhas reparadas que o schema recusa ⇒ invalido, nada escrito, e a rodada SEGUE', async () => {
    const db = new FakeDb();
    const ruim = semearDuplicado(db, '261210AAA', {
      ultimaModificacao: DESDE_US + 2_000_000,
      itens: {
        'prod-a': [
          { ...linhas('261210AAA')['prod-a']![0], custo: 'não é número' },
          linhas('261210AAA')['prod-a']![1],
        ],
      } as never,
    });
    const bom = semearDuplicado(db, '261210BBB');
    const { resumo, eventos } = rodar(db, { apply: true });

    expect(await resumo).toMatchObject({ reparados: 1, invalidos: 1 });
    expect(db.writes.map((w) => w.path)).toEqual([`pedidos/${bom}`]);
    expect(eventos.find((e) => e.kind === 'reparo' && e.pedidoId === ruim)).toMatchObject({
      desfecho: 'invalido',
    });
  });

  it('um pedido recusado pelo plano é relatado e não é escrito', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA', { hasUserInteraction: true });
    const { resumo, eventos } = rodar(db, { apply: true });

    expect((await resumo).porMotivo['interacao-humana']).toBe(1);
    expect(db.writes).toEqual([]);
    expect(eventos).toContainEqual({
      kind: 'sem-reparo',
      pedidoId: id,
      orderSn: '261210AAA',
      integracaoId: CONTA,
      motivo: 'interacao-humana',
      ordens: [0],
    });
  });

  it('devolveEstoque é false num pedido só com marcadores legados (nada a devolver)', async () => {
    const db = new FakeDb();
    semearDuplicado(db, '261210AAA', { estoqueAplicado: null });
    const { eventos, resumo } = rodar(db);
    await resumo;
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({ devolveEstoque: false });
  });
});

describe('executarReparoLinhasLegadas — por id (--pedido)', () => {
  it('lê só os ids pedidos, sem consulta, e relata o inexistente', async () => {
    const db = new FakeDb();
    const id = semearDuplicado(db, '261210AAA');
    semearDuplicado(db, '261210BBB');
    const { resumo, eventos } = rodar(db, { apply: true, pedidoIds: [id, 'nao-existe'] });

    expect(await resumo).toMatchObject({ lidos: 1, reparados: 1, inexistentes: 1, paginas: 0 });
    expect(db.consultas).toEqual([]);
    expect(eventos).toContainEqual({ kind: 'inexistente', pedidoId: 'nao-existe' });
    expect(db.writes.map((w) => w.path)).toEqual([`pedidos/${id}`]);
  });
});
