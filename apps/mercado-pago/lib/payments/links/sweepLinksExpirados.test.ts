/**
 * The daily backstop of the expired-link check: paging, the cheap pre-filter, the
 * per-pedido isolation, and the index its query needs (Enterprise creates none —
 * an undeclared one would silently full-scan `pedidos` every day).
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { ESTADO_PEDIDO, STATUS_LINK_PAGAMENTO } from '@delfrance/schemas';
import {
  deriveRequiredIndex,
  indexSatisfies,
} from '@delfrance/config-eslint/rules/lib/required-index.js';

import { CARENCIA_LINK_EXPIRADO_MS } from './expiracao';
import { AGORA_MS, UM_DIA_MS, docLink, linkId } from './testing/suporte';

const h = vi.hoisted(() => ({ liberar: vi.fn() }));
vi.mock('./linkStore', () => ({ liberarPedidoComLinksExpirados: h.liberar }));

const { MAX_LIBERACOES_NOMEADAS, PAGINA_SWEEP_LINKS_EXPIRADOS, sweepLinksExpirados } =
  await import('./sweepLinksExpirados');

type Doc = Record<string, unknown>;

/** A fake with the ONE query shape the sweep issues, paged by document id. */
class FakeDbSweep {
  readonly pedidos = new Map<string, Doc>();
  readonly links = new Map<string, Map<string, Doc>>();
  readonly consultas: Array<{
    where: unknown[][];
    orderBy: unknown[];
    limit: number;
    apos: string | null;
  }> = [];
  /** Pedido ids whose link read throws. */
  readonly falhas = new Set<string>();

  snap(id: string, data: Doc) {
    return { id, data: () => data, get: (campo: string) => data[campo] };
  }

  collection(path: string) {
    if (path === 'pedidos')
      return this.consulta({ where: [], orderBy: [], limit: Infinity, apos: null });
    const m = /^pedidos\/([^/]+)\/linkPgtoMercadoPago$/.exec(path);
    if (!m) throw new Error(`unexpected collection ${path}`);
    const pedidoId = m[1]!;
    return {
      get: async () => {
        if (this.falhas.has(pedidoId)) throw new Error(`boom ${pedidoId}`);
        const docs = [...(this.links.get(pedidoId) ?? new Map<string, Doc>()).entries()];
        return { docs: docs.map(([id, data]) => this.snap(id, data)) };
      },
    };
  }

  private consulta(q: {
    where: unknown[][];
    orderBy: unknown[];
    limit: number;
    apos: string | null;
  }) {
    return {
      where: (...args: unknown[]) => this.consulta({ ...q, where: [...q.where, args] }),
      orderBy: (...args: unknown[]) => this.consulta({ ...q, orderBy: [...q.orderBy, ...args] }),
      limit: (n: number) => this.consulta({ ...q, limit: n }),
      startAfter: (doc: { id: string }) => this.consulta({ ...q, apos: doc.id }),
      get: async () => {
        this.consultas.push(q);
        const ids = [...this.pedidos.keys()]
          .filter((id) => {
            const d = this.pedidos.get(id)!;
            return (
              d.ehSaida === true && d.estado === ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento
            );
          })
          .sort()
          .filter((id) => q.apos === null || id > q.apos)
          .slice(0, q.limit);
        return { docs: ids.map((id) => this.snap(id, this.pedidos.get(id)!)) };
      },
    };
  }
}

const EXPIROU = AGORA_MS - CARENCIA_LINK_EXPIRADO_MS - 1;

function pedido(): Doc {
  return {
    estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
    ehSaida: true,
    valorCobrado: 100,
    itensDevolvidos: null,
  };
}

let fake: FakeDbSweep;
const db = () => fake as unknown as Firestore;

function comLink(pedidoId: string, link: Doc = {}): void {
  fake.pedidos.set(pedidoId, pedido());
  fake.links.set(pedidoId, new Map([[linkId(1), docLink({ dataExpiracao: EXPIROU, ...link })]]));
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = new FakeDbSweep();
  h.liberar.mockResolvedValue({ kind: 'liberado', simulacao: false });
});

describe('sweepLinksExpirados', () => {
  it('queries ONE shape: saídas in aguardando, ordered by document id, in pages', async () => {
    await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(fake.consultas).toEqual([
      {
        where: [
          ['ehSaida', '==', true],
          ['estado', '==', ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento],
        ],
        orderBy: [FieldPath.documentId()],
        limit: PAGINA_SWEEP_LINKS_EXPIRADOS,
        apos: null,
      },
    ]);
  });

  it('releases a lapsed pedido through the transaction, in the valve’s mode', async () => {
    comLink('p1');
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'simulacao' });
    expect(h.liberar).toHaveBeenCalledWith(db(), {
      pedidoId: 'p1',
      agoraMs: AGORA_MS,
      modo: 'simulacao',
    });
    expect(r).toEqual({
      examinados: 1,
      veredictos: { liberado: 1 },
      liberacoes: [{ pedidoId: 'p1', numero: null }],
      truncado: false,
      erros: [],
    });
  });

  it('never opens a transaction for a pedido with no link, or one still payable', async () => {
    fake.pedidos.set('semLink', pedido());
    comLink('pagavel', { dataExpiracao: AGORA_MS + UM_DIA_MS });
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(h.liberar).not.toHaveBeenCalled();
    expect(r.veredictos).toEqual({ semLinks: 1, aguardar: 1 });
  });

  it('near-miss: a CONCLUDED link counts as lapsed, whatever its deadline (the VEN-000033 shape)', async () => {
    comLink('p1', { dataExpiracao: AGORA_MS + UM_DIA_MS, status: STATUS_LINK_PAGAMENTO.concluido });
    await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(h.liberar).toHaveBeenCalledTimes(1);
  });

  it('reports what the transaction decided (a payment it saw keeps the sale)', async () => {
    comLink('p1');
    comLink('p2');
    h.liberar
      .mockResolvedValueOnce({ kind: 'manter', motivo: 'pago' })
      .mockResolvedValueOnce({ kind: 'liberado', simulacao: true });
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'simulacao' });
    expect(r.veredictos).toEqual({ 'manter:pago': 1, simulado: 1 });
  });

  it('NAMES every pedido it would release, with its numero — the list simulacao exists for', async () => {
    comLink('p1');
    fake.pedidos.set('p1', { ...pedido(), numero: 'VEN-000101' });
    comLink('p2');
    fake.pedidos.set('p2', { ...pedido(), numero: 42 }); // not a string → null, never coerced
    h.liberar.mockResolvedValue({ kind: 'liberado', simulacao: true });
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'simulacao' });
    expect(r.veredictos).toEqual({ simulado: 2 });
    expect(r.liberacoes).toEqual([
      { pedidoId: 'p1', numero: 'VEN-000101' },
      { pedidoId: 'p2', numero: null },
    ]);
  });

  it('near-miss: a kept, waiting, link-less or failing pedido is counted but NEVER named', async () => {
    comLink('mantido');
    comLink('liberado');
    comLink('falha');
    comLink('pagavel', { dataExpiracao: AGORA_MS + UM_DIA_MS });
    fake.pedidos.set('semLink', pedido());
    fake.falhas.add('falha');
    h.liberar
      .mockResolvedValueOnce({ kind: 'liberado', simulacao: false })
      .mockResolvedValueOnce({ kind: 'manter', motivo: 'pago' });
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    // Ids sort: falha, liberado, mantido, pagavel, semLink.
    expect(r.veredictos).toEqual({ liberado: 1, 'manter:pago': 1, aguardar: 1, semLinks: 1 });
    expect(r.erros.map((e) => e.pedidoId)).toEqual(['falha']);
    expect(r.liberacoes).toEqual([{ pedidoId: 'liberado', numero: null }]);
  });

  it('caps the NAMED list, never the counts', async () => {
    const n = MAX_LIBERACOES_NOMEADAS + 2;
    for (let i = 0; i < n; i += 1) comLink(`p${String(i).padStart(5, '0')}`);
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(r.veredictos).toEqual({ liberado: n });
    expect(r.liberacoes).toHaveLength(MAX_LIBERACOES_NOMEADAS);
    expect(r.liberacoes[0]).toEqual({ pedidoId: 'p00000', numero: null });
  });

  it('pages with a document cursor until a short page', async () => {
    const n = PAGINA_SWEEP_LINKS_EXPIRADOS + 3;
    for (let i = 0; i < n; i += 1) comLink(`p${String(i).padStart(4, '0')}`);
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(r.examinados).toBe(n);
    expect(r.truncado).toBe(false);
    expect(fake.consultas.map((q) => q.apos)).toEqual([
      null,
      `p${String(PAGINA_SWEEP_LINKS_EXPIRADOS - 1).padStart(4, '0')}`,
    ]);
    expect(h.liberar).toHaveBeenCalledTimes(n);
  });

  it('stops at the page cap and says so', async () => {
    for (let i = 0; i < PAGINA_SWEEP_LINKS_EXPIRADOS * 2; i += 1) {
      fake.pedidos.set(`p${String(i).padStart(4, '0')}`, pedido());
    }
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo', maxPaginas: 1 });
    expect(r.truncado).toBe(true);
    expect(r.examinados).toBe(PAGINA_SWEEP_LINKS_EXPIRADOS);
  });

  it('isolates a failing pedido and carries on', async () => {
    comLink('p1');
    comLink('p2');
    fake.falhas.add('p1');
    const r = await sweepLinksExpirados(db(), { agoraMs: AGORA_MS, modo: 'ativo' });
    expect(r.erros).toEqual([{ pedidoId: 'p1', message: 'boom p1' }]);
    expect(r.veredictos).toEqual({ liberado: 1 });
  });
});

describe('the sweep’s index is declared', () => {
  const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
  const INDICES = (
    JSON.parse(readFileSync(resolve(RAIZ, 'firestore.indexes.json'), 'utf8')) as {
      indexes: Array<{
        collectionGroup?: string;
        fields?: Array<{ fieldPath?: string; order?: string }>;
      }>;
    }
  ).indexes;

  it('(ehSaida ASC, estado ASC, __name__ ASC) sits in firestore.indexes.json, __name__ explicit', () => {
    // `deriveRequiredIndex` derives from `where` + a FIELD `orderBy`; the document
    // id order is the trailing `__name__`, which `indexSatisfies` tolerates.
    const requerido = deriveRequiredIndex('pedidos', {
      where: [{ field: 'ehSaida' }, { field: 'estado' }],
      orderBy: [],
    });
    const candidatos = INDICES.filter((i) => indexSatisfies(i, requerido));
    expect(candidatos).toHaveLength(1);
    // ...and it must be the one whose trailing field IS the document id: an
    // Enterprise index without it cannot serve `orderBy(documentId())`.
    expect(candidatos[0]!.fields).toEqual([
      { fieldPath: 'ehSaida', order: 'ASCENDING' },
      { fieldPath: 'estado', order: 'ASCENDING' },
      { fieldPath: '__name__', order: 'ASCENDING' },
    ]);
  });

  it('near-miss: the existing (ehSaida, estado, timestamp DESC) does NOT satisfy it', () => {
    const requerido = deriveRequiredIndex('pedidos', {
      where: [{ field: 'ehSaida' }, { field: 'estado' }],
      orderBy: [],
    });
    expect(
      indexSatisfies(
        {
          collectionGroup: 'pedidos',
          queryScope: 'COLLECTION',
          fields: [
            { fieldPath: 'ehSaida', order: 'ASCENDING' },
            { fieldPath: 'estado', order: 'ASCENDING' },
            { fieldPath: 'timestamp', order: 'DESCENDING' },
          ],
        },
        requerido,
      ),
    ).toBe(false);
  });
});
