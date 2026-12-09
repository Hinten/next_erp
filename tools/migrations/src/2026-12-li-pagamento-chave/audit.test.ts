import { createHash } from 'node:crypto';
import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';

import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { PAGE_SIZE, run } from './audit';
import { CAMPOS_DO_PAGAMENTO, CAMPOS_DO_PEDIDO } from './predicate';

/**
 * The census, driven against a fake Firestore whose `select()` really projects and whose key
 * walks really page. `predicate.test.ts` covers the decision; this pins HOW the census gets
 * there: the three reads and their projections, the key order, the scope of the group walk, the
 * paging past one page, and that it never writes.
 *
 * Importing `audit.ts` is safe under vitest: its entrypoint guard compares `import.meta.url` to
 * `process.argv[1]`, which is the vitest binary here.
 */

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

interface Doc {
  /** The full relative path: `pedidos/x`, `pedidos/x/pagamentos/y`. */
  path: string;
  data: Record<string, unknown>;
}

function fakeDb(corpus: Doc[]) {
  const reads: Array<{ alvo: string; fields: readonly string[] | null }> = [];
  const orderBys: unknown[] = [];

  interface State {
    alvo: string;
    docs: Doc[];
    fields: readonly string[] | null;
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    select: (...f: string[]) => query({ ...st, fields: f }),
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { ref: { path: string } }) => query({ ...st, after: snap.ref.path }),
    get: async () => {
      reads.push({ alvo: st.alvo, fields: st.fields });
      // Key order: a collection by id, a group by full path — both are the path order here.
      const docs = [...st.docs]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .filter((d) => st.after === null || d.path > st.after)
        .slice(0, st.limit)
        .map((d) => {
          const projected: Record<string, unknown> = {};
          if (st.fields === null) Object.assign(projected, d.data);
          else for (const f of st.fields) if (f in d.data) projected[f] = d.data[f];
          return {
            id: d.path.split('/').at(-1)!,
            data: () => projected,
            ref: { path: d.path },
          };
        });
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });
  const inicio = (alvo: string, docs: Doc[]) =>
    query({ alvo, docs, fields: null, limit: Number.POSITIVE_INFINITY, after: null });

  const write = () => {
    throw new Error('the census never writes');
  };
  const db = {
    collection: (name: string) =>
      inicio(
        `collection:${name}`,
        corpus.filter((d) => d.path.split('/').length === 2 && d.path.startsWith(`${name}/`)),
      ),
    collectionGroup: (name: string) =>
      inicio(
        `group:${name}`,
        corpus.filter((d) => d.path.split('/').at(-2) === name),
      ),
    batch: write,
    doc: write,
  };
  return { db: db as never, reads, orderBys };
}

function ctxFor(db: never, modo: { apply: boolean } = { apply: false }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply,
    reportOnly: false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const CONTA = 'li1';
const REF = `documents/integracao/${CONTA}`;
const pedidoId = (numero: number) => sha256(`lojaIntegrada${CONTA}-${numero}`);
const pagamentoId = (id: number) => sha256(`integracao/${CONTA}-${id}`);
const CHAVE_NULA = sha256(`integracao/${CONTA}-null`);
const AUTO = sha256('operador-auto-id');

function pedidoLi(numero: number, estado = 'pago'): Doc {
  return {
    path: `pedidos/${pedidoId(numero)}`,
    data: {
      integracaoPedidoOuterRef: REF,
      numero: String(numero),
      estado,
      valorCobrado: 100,
      itens: { P1: [{ quantidade: 1 }] },
    },
  };
}
function pagamento(pedido: string, docId: string, id: unknown): Doc {
  return {
    path: `pedidos/${pedido}/pagamentos/${docId}`,
    data: { id, valor: 100, status_pagamento: 1, cartao: { cAut: 'x' } },
  };
}

/** Clean pedidos: one full page of each walk and 5 more, so both walks page past one page. */
const LIMPOS = PAGE_SIZE + 5;

/** {@link LIMPOS} clean pedidos (two pages of each walk), plus one of every case. */
function corpus(): Doc[] {
  const docs: Doc[] = [
    { path: `integracao/${CONTA}`, data: { tipo: INTEGRACAO_TIPO.lojaIntegrada, nome: 'loja' } },
    { path: 'integracao/ml1', data: { tipo: INTEGRACAO_TIPO.mercadoLivre } },
  ];
  for (let n = 1; n <= LIMPOS; n += 1) {
    docs.push(pedidoLi(n), pagamento(pedidoId(n), pagamentoId(1000 + n), String(1000 + n)));
  }
  // 9001: the legacy importer's id-less payment — a risk, on an open pedido.
  docs.push(pedidoLi(9001), pagamento(pedidoId(9001), CHAVE_NULA, null));
  // 9002: an operator payment beside the canonical one — already coexisting.
  docs.push(
    pedidoLi(9002, 'finalizado'),
    pagamento(pedidoId(9002), pagamentoId(9002), '9002'),
    pagamento(pedidoId(9002), AUTO, null),
  );
  // 9003: only an operator payment — a risk, on a finished pedido.
  docs.push(pedidoLi(9003, 'finalizado'), pagamento(pedidoId(9003), AUTO, null));
  // 9005: its own canonical payment, plus another payment's usable id at the wrong key — a risk
  // (the re-import reads 9006's own key, whatever else the pedido holds).
  docs.push(
    pedidoLi(9005),
    pagamento(pedidoId(9005), pagamentoId(9005), '9005'),
    pagamento(pedidoId(9005), AUTO, '9006'),
  );
  // A Mercado Livre pedido with an id-less payment: not this census's.
  docs.push(
    { path: 'pedidos/ml-pedido', data: { integracaoPedidoOuterRef: 'documents/integracao/ml1' } },
    pagamento('ml-pedido', AUTO, null),
  );
  // A manual pedido of the Loja Integrada conta: the importer never reaches it.
  docs.push(
    { path: 'pedidos/manual', data: { integracaoPedidoOuterRef: REF, numero: '9004' } },
    pagamento('manual', AUTO, null),
  );
  // Out of scope for the group walk: an orphan, two nested paths (one under a REAL Loja Integrada
  // pedido, so a scope check reading only the second segment would wrongly attach it), and the
  // legacy singular.
  docs.push(
    pagamento(pedidoId(9999), CHAVE_NULA, null),
    { path: `outros/x/pedidos/${pedidoId(1)}/pagamentos/${AUTO}`, data: { id: null } },
    { path: `pedidos/${pedidoId(1)}/historico/h1/pagamentos/${AUTO}`, data: { id: null } },
    { path: `pedidos/${pedidoId(1)}/pagamento/${AUTO}`, data: { id: null } },
  );
  return docs;
}

describe('li-pagamento-chave run()', () => {
  it('reads integracao once, then key-walks pedidos and the pagamentos GROUP, each projected', async () => {
    const f = fakeDb(corpus());
    await run(ctxFor(f.db).ctx);

    expect(f.reads[0]).toEqual({ alvo: 'collection:integracao', fields: ['tipo'] });
    const alvos = [...new Set(f.reads.map((r) => r.alvo))];
    expect(alvos).toEqual(['collection:integracao', 'collection:pedidos', 'group:pagamentos']);
    for (const r of f.reads.filter((x) => x.alvo === 'collection:pedidos')) {
      expect(r.fields).toEqual([...CAMPOS_DO_PEDIDO]);
    }
    for (const r of f.reads.filter((x) => x.alvo === 'group:pagamentos')) {
      expect(r.fields).toEqual([...CAMPOS_DO_PAGAMENTO]);
    }
    // Both walks page past one full page, ordered by the document key.
    expect(f.reads.filter((r) => r.alvo === 'collection:pedidos')).toHaveLength(2);
    expect(f.reads.filter((r) => r.alvo === 'group:pagamentos')).toHaveLength(2);
    expect(f.orderBys).toHaveLength(4);
    for (const fp of f.orderBys)
      expect((fp as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('reports exactly the pedidos that are not ok, each with its pagamentos and classes', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const resumo = await run(ctx);

    const pedidosDocs = LIMPOS + 4 + 2;
    // The two nested paths are group members too; the singular is not.
    const pagamentosDocs = LIMPOS + 1 + 2 + 1 + 2 + 1 + 1 + 1 + 2;
    expect(resumo).toEqual({ docsScanned: pedidosDocs + pagamentosDocs, docsChanged: 4 });

    const porPath = new Map(lines.map((l) => [l.path, l]));
    expect([...porPath.keys()].sort()).toEqual(
      [9001, 9002, 9003, 9005].map((n) => `pedidos/${pedidoId(n)}`).sort(),
    );
    expect(porPath.get(`pedidos/${pedidoId(9001)}`)).toMatchObject({
      kind: 'change',
      field: 'risco-duplicacao',
      from: null,
      to: {
        contaId: CONTA,
        numero: '9001',
        estado: 'pago',
        encerrado: false,
        pagamentos: [{ docId: CHAVE_NULA, classe: 'chave-nula-legada', idArmazenado: null }],
      },
    });
    expect(porPath.get(`pedidos/${pedidoId(9002)}`)).toMatchObject({
      field: 'ja-coexistem',
      to: { encerrado: true },
    });
    const classes9002 = (
      porPath.get(`pedidos/${pedidoId(9002)}`)!.to as { pagamentos: Array<{ classe: string }> }
    ).pagamentos.map((p) => p.classe);
    expect(classes9002.sort()).toEqual(['canonico', 'sem-id']);
    expect(porPath.get(`pedidos/${pedidoId(9005)}`)).toMatchObject({
      field: 'risco-duplicacao',
      to: { encerrado: false },
    });
    expect(porPath.get(`pedidos/${pedidoId(9003)}`)).toMatchObject({
      field: 'risco-duplicacao',
      to: { encerrado: true, pagamentos: [{ docId: AUTO, classe: 'sem-id' }] },
    });

    const saida = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(saida).toContain(`pedidos do importador: ${LIMPOS + 4}`);
    expect(saida).toContain('fora do importador (não reimportados): 1');
    expect(saida).toContain(`canonico=${LIMPOS + 2}`);
    expect(saida).toContain('risco-duplicacao: abertos=2, encerrados (finalizado/cancelado)=1');
    log.mockRestore();
  });

  it('a corpus with nothing to dedupe says so, with no line', async () => {
    const limpo = fakeDb(
      corpus().filter((d) => ![9001, 9002, 9003, 9005].some((n) => d.path.includes(pedidoId(n)))),
    );
    const { ctx, lines } = ctxFor(limpo.db);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(run(ctx)).resolves.toMatchObject({ docsChanged: 0 });
    expect(lines).toEqual([]);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'nenhuma escrita de dedupe necessária',
    );
    log.mockRestore();
  });

  it('⚠️ NEAR-MISS: no risk but a `ja-coexistem` pedido never says "no write needed" — it asks for the review', async () => {
    const soCoexistem = fakeDb(
      corpus().filter((d) => ![9001, 9003, 9005].some((n) => d.path.includes(pedidoId(n)))),
    );
    const { ctx, lines } = ctxFor(soCoexistem.db);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(run(ctx)).resolves.toMatchObject({ docsChanged: 1 });
    expect(lines.map((l) => l.field)).toEqual(['ja-coexistem']);
    const saida = log.mock.calls.map((c) => String(c[0])).join('\n');
    expect(saida).not.toContain('nenhuma escrita de dedupe necessária');
    expect(saida).toContain('revisar os 1 pedidos ja-coexistem');
    log.mockRestore();
  });

  it('refuses --apply before reading anything', async () => {
    const f = fakeDb(corpus());
    await expect(run(ctxFor(f.db, { apply: true }).ctx)).rejects.toBeInstanceOf(MigrationArgError);
    expect(f.reads).toEqual([]);
  });
});
