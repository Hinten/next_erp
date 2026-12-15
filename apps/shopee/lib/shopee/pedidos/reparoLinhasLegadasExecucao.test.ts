import { describe, expect, it } from 'vitest';

import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import {
  SUBTIPO_NAO_VINCULADO,
  SUBTIPO_PAGAMENTO_DIVERGENTE,
  idIncidenteLinhaSemProduto,
} from './incidentesProduto';
import { makeItemEnsureUniqueId, makePedidoIdShopee } from './orderIds';
import {
  COMENTARIO_INCIDENTE_FECHADO,
  executarReparoLinhasLegadas,
  type EventoReparo,
  type OpcoesReparo,
} from './reparoLinhasLegadasExecucao';

/**
 * The shared `FakeDb` plus the ONE thing the repair needs that it does not model
 * (extended here, and only here): `db.batch()` with
 * `update(ref, patch, { lastUpdateTime })`. Atomic like Firestore's: every
 * injected failure, existence and precondition is checked at COMMIT before
 * anything applies, so a stale one refuses the whole batch. Each applied write
 * gets a fresh `updateTime` and lands in `writes`, like the double's own `update`.
 */
class FakeDbComLote extends FakeDb {
  /** The paths of each batch that COMMITTED, in write order. */
  readonly lotes: string[][] = [];

  batch() {
    const escritas: { path: string; patch: Record<string, unknown>; lastUpdateTime?: unknown }[] =
      [];
    const lote = {
      update: (
        ref: { path: string },
        patch: Record<string, unknown>,
        precond?: { lastUpdateTime?: unknown },
      ) => {
        escritas.push({ path: ref.path, patch, lastUpdateTime: precond?.lastUpdateTime });
        return lote;
      },
      commit: async () => {
        for (const e of escritas) {
          const falha = this.falhasDeUpdate.get(e.path);
          if (falha) throw falha;
          const atual = this.store[e.path];
          if (atual === undefined) throw grpc(5, 'NOT_FOUND');
          if (e.lastUpdateTime !== undefined && !atual.updateTime.isEqual(e.lastUpdateTime)) {
            throw grpc(9, 'FAILED_PRECONDITION');
          }
        }
        this.lotes.push(escritas.map((e) => e.path));
        // `update` semantics for the top-level keys these patches use: each named
        // field is replaced, every other field stays.
        for (const e of escritas) {
          this.seed(e.path, { ...this.store[e.path]!.data, ...e.patch });
          this.writes.push({ path: e.path, patch: e.patch });
        }
      },
    };
    return lote;
  }
}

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
function semearDuplicado(
  db: FakeDbComLote,
  orderSn: string,
  extra: Record<string, unknown> = {},
): string {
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

function rodar(db: FakeDbComLote, opcoes: Partial<OpcoesReparo> = {}) {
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
    const db = new FakeDbComLote();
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
        incidentes: [],
        desfecho: 'dry-run',
      },
    ]);
  });

  it('APPLY: grava SÓ itens, itensIds e ultimaModificacao — o resto do pedido fica', async () => {
    const db = new FakeDbComLote();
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
    // the legacy money stays (30), never the copy's possibly provisional 28
    expect(linhasGravadas[0]).toMatchObject({ custo: 7, mktplaceId: '12984093', precoDeVenda: 30 });
    expect(doc.ultimaModificacao).toBe(NOW_US);
    // stock is the trigger's job: the snapshot is untouched here
    expect(doc.estoqueAplicado).toEqual({ depositoId: 'dep', removido: { 'prod-a': 4 } });
    expect(doc.valorCobrado).toBe(60);
  });

  it('uma segunda rodada não acha mais nada (a checagem de idempotência)', async () => {
    const db = new FakeDbComLote();
    semearDuplicado(db, '261210AAA');
    await rodar(db, { apply: true }).resumo;
    const segunda = await rodar(db, { apply: true }).resumo;

    expect(segunda).toMatchObject({ shopee: 1, reparados: 0 });
    expect(segunda.porMotivo['sem-duplicata']).toBe(1);
    expect(db.writes).toHaveLength(1);
  });

  it('⚠️ um pedido que NÃO é da Shopee (a prova de identidade falha) é lido e ignorado', async () => {
    const db = new FakeDbComLote();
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
    const db = new FakeDbComLote();
    semearDuplicado(db, '261210AAA', { ultimaModificacao: 1_765_000_000_000 }); // ms
    semearDuplicado(db, '261210BBB', { ultimaModificacao: DESDE_US - 1 });
    const { resumo } = rodar(db, { apply: true });
    expect(await resumo).toMatchObject({ lidos: 0, reparados: 0 });
  });

  it('pagina pelo cursor e lê todos — inclusive carimbos iguais', async () => {
    const db = new FakeDbComLote();
    for (const sn of ['A1', 'A2', 'A3']) {
      semearDuplicado(db, sn, { ultimaModificacao: DESDE_US + 5 });
    }
    const { resumo } = rodar(db, { apply: true, tamanhoPagina: 1 });
    expect(await resumo).toMatchObject({ lidos: 3, reparados: 3, paginas: 4 });
  });

  it('⚠️ uma escrita concorrente entre a leitura e o reparo ⇒ conflito, nada sobrescrito', async () => {
    const db = new FakeDbComLote();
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
    const db = new FakeDbComLote();
    const id = semearDuplicado(db, '261210AAA');
    db.falhasDeUpdate.set(`pedidos/${id}`, grpc(14, 'UNAVAILABLE'));
    await expect(rodar(db, { apply: true }).resumo).rejects.toThrow('UNAVAILABLE');
  });

  it('⚠️ linhas reparadas que o schema recusa ⇒ invalido, nada escrito, e a rodada SEGUE', async () => {
    const db = new FakeDbComLote();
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
    const db = new FakeDbComLote();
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
    const db = new FakeDbComLote();
    semearDuplicado(db, '261210AAA', { estoqueAplicado: null });
    const { eventos, resumo } = rodar(db);
    await resumo;
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({ devolveEstoque: false });
  });
});

describe('executarReparoLinhasLegadas — por id (--pedido)', () => {
  it('lê só os ids pedidos, sem consulta, e relata o inexistente', async () => {
    const db = new FakeDbComLote();
    const id = semearDuplicado(db, '261210AAA');
    semearDuplicado(db, '261210BBB');
    const { resumo, eventos } = rodar(db, { apply: true, pedidoIds: [id, 'nao-existe'] });

    expect(await resumo).toMatchObject({ lidos: 1, reparados: 1, inexistentes: 1, paginas: 0 });
    expect(db.consultas).toEqual([]);
    expect(eventos).toContainEqual({ kind: 'inexistente', pedidoId: 'nao-existe' });
    expect(db.writes.map((w) => w.path)).toEqual([`pedidos/${id}`]);
  });
});

describe('executarReparoLinhasLegadas — os incidentes "não vinculado" que o bug levantou', () => {
  const SN = '261210AAA';
  const COPIA_ID = makeItemEnsureUniqueId(SN, '12984093', 0);
  const INCIDENTE_ID = idIncidenteLinhaSemProduto(COPIA_ID);

  /** The copy resolved to NO produto (`NONE`); the legacy twin is bound, or not. */
  function semearComCopiaSemProduto(db: FakeDbComLote, legadaVinculada = true): string {
    const [legada, copia] = linhas(SN)['prod-a']!;
    const grupoDaLegada = legadaVinculada ? 'prod-a' : 'NONE';
    return semearDuplicado(db, SN, {
      itens: legadaVinculada
        ? {
            'prod-a': [legada],
            NONE: [{ ...copia, produtoUid: null }],
          }
        : {
            NONE: [
              { ...legada, produtoUid: null },
              { ...copia, produtoUid: null },
            ],
          },
      itensIds: legadaVinculada ? [grupoDaLegada, 'NONE'] : ['NONE'],
    });
  }

  function semearIncidente(
    db: FakeDbComLote,
    pedidoId: string,
    extra: Record<string, unknown> = {},
  ) {
    const caminho = `pedidos/${pedidoId}/incidentes/${INCIDENTE_ID}`;
    db.seed(caminho, {
      origem: 99,
      tipo: 'o',
      subtipo: SUBTIPO_NAO_VINCULADO,
      motivoDoIncidente: 'Produto não vinculado',
      timestamp: DESDE_US + 1,
      ultimaModificacao: DESDE_US + 1,
      externalId: '12984093',
      resolucao: null,
      ...extra,
    });
    return caminho;
  }

  it('⚠️ APPLY fecha o incidente NO MESMO lote do pedido — só resolucao e ultimaModificacao', async () => {
    const db = new FakeDbComLote();
    const id = semearComCopiaSemProduto(db);
    const caminho = semearIncidente(db, id);
    const { resumo, eventos } = rodar(db, { apply: true });

    expect(await resumo).toMatchObject({ reparados: 1, incidentes: 1 });
    expect(db.lotes).toEqual([[`pedidos/${id}`, caminho]]);
    const incidente = db.store[caminho]!.data;
    expect(incidente.resolucao).toEqual({
      data: NOW_US,
      valor: 0,
      tipo: 7,
      comentarios: COMENTARIO_INCIDENTE_FECHADO,
      frete: null,
    });
    expect(incidente.ultimaModificacao).toBe(NOW_US);
    expect(incidente).toMatchObject({ subtipo: SUBTIPO_NAO_VINCULADO, timestamp: DESDE_US + 1 });
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({
      incidentes: [INCIDENTE_ID],
      desfecho: 'reparado',
    });
    // the copy's NONE group is gone; the bound legacy line carries the copy's id
    const itens = db.store[`pedidos/${id}`]!.data.itens as Record<string, unknown[]>;
    expect(Object.keys(itens)).toEqual(['prod-a']);
    expect(itens['prod-a']).toEqual([expect.objectContaining({ ensureUniqueId: COPIA_ID })]);
  });

  it('DRY-RUN lê o incidente, relata e não grava nada', async () => {
    const db = new FakeDbComLote();
    const id = semearComCopiaSemProduto(db);
    semearIncidente(db, id);
    const { resumo, eventos } = rodar(db);

    expect(await resumo).toMatchObject({ reparados: 1, incidentes: 1 });
    expect(db.writes).toEqual([]);
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({ incidentes: [INCIDENTE_ID] });
  });

  it('⚠️ NEAR-MISS: a linha legada também SEM produto ⇒ o incidente é verdadeiro e fica aberto', async () => {
    const db = new FakeDbComLote();
    const id = semearComCopiaSemProduto(db, false);
    const caminho = semearIncidente(db, id);
    const { resumo } = rodar(db, { apply: true });

    expect(await resumo).toMatchObject({ reparados: 1, incidentes: 0 });
    expect(db.lotes).toEqual([[`pedidos/${id}`]]);
    expect(db.store[caminho]!.data.resolucao).toBeNull();
  });

  it('⚠️ NEAR-MISS: um incidente JÁ resolvido, ou de outro subtipo, não é tocado', async () => {
    for (const extra of [
      { resolucao: { tipo: 6, valor: 0, data: DESDE_US, comentarios: 'operador', frete: null } },
      { subtipo: SUBTIPO_PAGAMENTO_DIVERGENTE },
    ]) {
      const db = new FakeDbComLote();
      const id = semearComCopiaSemProduto(db);
      const caminho = semearIncidente(db, id, extra);
      const antes = structuredClone(db.store[caminho]!.data);
      const { resumo } = rodar(db, { apply: true });

      expect(await resumo).toMatchObject({ reparados: 1, incidentes: 0 });
      expect(db.lotes).toEqual([[`pedidos/${id}`]]);
      expect(db.store[caminho]!.data).toEqual(antes);
    }
  });

  it('⚠️ o incidente mudou desde a leitura ⇒ o LOTE INTEIRO é recusado: nem pedido, nem incidente', async () => {
    const db = new FakeDbComLote();
    const id = semearComCopiaSemProduto(db);
    const caminho = semearIncidente(db, id);
    const { resumo, eventos } = rodar(db, {
      apply: true,
      // page 1 holds the pedido, so page 2's event fires AFTER pass 1 read the
      // incidente: an operator comments on it then, leaving it open
      tamanhoPagina: 1,
      aoEvento: (e) => {
        eventos.push(e);
        if (e.kind === 'pagina' && e.numero === 2) {
          db.seed(caminho, { ...db.store[caminho]!.data, comentarios: 'vendo isso' });
        }
      },
    });

    expect(await resumo).toMatchObject({ reparados: 0, conflitos: 1, incidentes: 0 });
    expect(db.writes).toEqual([]);
    expect(eventos.find((e) => e.kind === 'reparo')).toMatchObject({ desfecho: 'conflito' });

    // …so the re-run still finds the pedido doubled and closes both together,
    // keeping the operator's comment
    expect(await rodar(db, { apply: true }).resumo).toMatchObject({ reparados: 1, incidentes: 1 });
    expect(db.store[caminho]!.data.comentarios).toBe('vendo isso');
  });

  it('sem incidente gravado (a cópia tinha produto, ou ninguém o criou) ⇒ só o pedido', async () => {
    const db = new FakeDbComLote();
    const id = semearComCopiaSemProduto(db);
    const { resumo } = rodar(db, { apply: true });

    expect(await resumo).toMatchObject({ reparados: 1, incidentes: 0 });
    expect(db.lotes).toEqual([[`pedidos/${id}`]]);
  });
});
