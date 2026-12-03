import { FieldPath } from 'firebase-admin/firestore';
import { INTEGRACAO_TIPO, MODALIDADE_FRETE } from '@delfrance/schemas';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { MigrationArgError, type MigrationContext } from '../runner';
import { CAMPOS_DA_CONTA, NOME_DA_AUDITORIA, run } from './audit';
import type { ContaLida } from './predicate';

/**
 * The walk, driven against a fake Firestore: `--apply` refused, nothing
 * written, the key walk on `integracao(__name__ ASC)`, and a projection that
 * fetches the four audited fields and NOTHING else — an `integracao` doc can
 * carry credentials, and none of them may reach the JSONL.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
}

interface Registro {
  path: string;
  field: string;
  from: unknown;
  to: unknown;
}

interface Leitura {
  path: string;
  orderBy: unknown[];
  limit: number | null;
  select: readonly string[] | null;
}

function fakeDb(docs: FakeDoc[], leituras: Leitura[], omitir?: string) {
  const projetar = (data: Record<string, unknown>, campos: readonly string[] | null) => {
    if (campos === null) return data;
    const out: Record<string, unknown> = {};
    for (const c of campos) if (c !== omitir && c in data) out[c] = data[c];
    return out;
  };
  const consulta = (path: string, estado: Omit<Leitura, 'path'>): Record<string, unknown> => ({
    select: (...campos: string[]) => consulta(path, { ...estado, select: campos }),
    orderBy: (c: unknown) => consulta(path, { ...estado, orderBy: [...estado.orderBy, c] }),
    limit: (n: number) => consulta(path, { ...estado, limit: n }),
    startAfter: () => ({ get: async () => ({ empty: true, size: 0, docs: [] }) }),
    get: async () => {
      leituras.push({ path, ...estado });
      const lista = path === 'integracao' ? docs : [];
      return {
        empty: lista.length === 0,
        size: lista.length,
        docs: lista.map((d) => ({ id: d.id, data: () => projetar(d.data, estado.select) })),
      };
    },
  });
  return {
    collection: (path: string) => consulta(path, { orderBy: [], limit: null, select: null }),
  } as unknown as MigrationContext['db'];
}

const writerProibido = new Proxy(
  {},
  {
    get(_alvo, prop) {
      throw new Error(`a auditoria tocou o writer (${String(prop)})`);
    },
  },
) as MigrationContext['writer'];

function ctx(over: {
  docs?: FakeDoc[];
  apply?: boolean;
  leituras?: Leitura[];
  registros?: Registro[];
  omitir?: string;
}): MigrationContext {
  const registros = over.registros ?? [];
  return {
    db: fakeDb(over.docs ?? [], over.leituras ?? [], over.omitir),
    apply: over.apply ?? false,
    reportOnly: false,
    sink: {
      changes: 0,
      skips: 0,
      change: (path: string, field: string, from: unknown, to: unknown) => {
        registros.push({ path, field, from, to });
      },
      skip: () => {},
    } as unknown as MigrationContext['sink'],
    writer: writerProibido,
    args: { projectId: 'p', apply: over.apply ?? false, reportOnly: false, targets: [] },
  };
}

const conta = (id: string, data: Record<string, unknown>): FakeDoc => ({
  id,
  data: { nome: id, ativo: true, segredo: 'TOKEN-NAO-PODE-VAZAR', ...data },
});

const corpus: FakeDoc[] = [
  conta('ml-cif', { tipo: INTEGRACAO_TIPO.mercadoLivre, modalidadeFreteImportacao: '0' }),
  conta('ml-fob', { tipo: INTEGRACAO_TIPO.mercadoLivre, modalidadeFreteImportacao: '1' }),
  conta('ml-null', { tipo: INTEGRACAO_TIPO.mercadoLivre, modalidadeFreteImportacao: null }),
  conta('ml-ausente', { tipo: INTEGRACAO_TIPO.mercadoLivre }),
  conta('shopee-9', { tipo: INTEGRACAO_TIPO.shopee, modalidadeFreteImportacao: '9' }),
  conta('li-cif', { tipo: INTEGRACAO_TIPO.lojaIntegrada, modalidadeFreteImportacao: '0' }),
  conta('amz-num', { tipo: INTEGRACAO_TIPO.amazon, modalidadeFreteImportacao: 0 }),
  conta('balcao-cif', { tipo: INTEGRACAO_TIPO.balcao, modalidadeFreteImportacao: '0' }),
];

let saida: string[] = [];
beforeEach(() => {
  saida = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    saida.push(args.map(String).join(' '));
  });
});

describe('integracao-modalidade-frete — the --apply promise', () => {
  it('⚠️ REJECTS --apply instead of silently ignoring it, and says why', async () => {
    await expect(run(ctx({ apply: true }))).rejects.toThrow(MigrationArgError);
    await expect(run(ctx({ apply: true }))).rejects.toThrow(/read-only AUDIT \(#1091\)/);
  });

  it('logs under the audit name', () => {
    expect(NOME_DA_AUDITORIA).toBe('integracao-modalidade-frete');
  });
});

describe('integracao-modalidade-frete — the walk', () => {
  it('lists every conta outside null/absent/1/2, the effect in `field`', async () => {
    const registros: Registro[] = [];
    const summary = await run(ctx({ docs: corpus, registros }));
    expect(registros.map((r) => [r.path, r.field])).toEqual([
      ['integracao/ml-cif', 'frete-na-nota'],
      ['integracao/shopee-9', 'modalidade-nao-padrao'],
      ['integracao/li-cif', 'li-sem-efeito'],
      ['integracao/amz-num', 'schema-recusa'],
      ['integracao/balcao-cif', 'sem-importador'],
    ]);
    expect(registros.every((r) => r.from === null)).toBe(true);
    expect(summary).toEqual({ docsScanned: 8, docsChanged: 5 });
  });

  it('is the key walk on integracao(__name__ ASC), projected to the four fields', async () => {
    const leituras: Leitura[] = [];
    await run(ctx({ docs: corpus, leituras }));
    expect(leituras).toHaveLength(1);
    expect(leituras[0]).toEqual({
      path: 'integracao',
      orderBy: [FieldPath.documentId()],
      limit: 300,
      select: ['modalidadeFreteImportacao', 'tipo', 'nome', 'ativo'],
    });
  });

  it('never lets an unaudited field — a credential — reach the JSONL', async () => {
    const registros: Registro[] = [];
    await run(ctx({ docs: corpus, registros }));
    expect(JSON.stringify(registros)).not.toContain('TOKEN-NAO-PODE-VAZAR');
  });

  it('prints the totals, the headline count, and each frete-na-nota conta', async () => {
    await run(ctx({ docs: corpus }));
    const texto = saida.join('\n');
    expect(texto).toContain(
      "8 conta(s): sem valor (null/ausente)=2, '1'/'2' (seguras)=1, listadas=5",
    );
    expect(texto).toContain('frete-na-nota: 1');
    expect(texto).toContain("integracao/ml-cif (Mercado Livre, ml-cif, ativo=true) -> '0'");
    expect(texto).toContain('somente leitura');
  });

  it('prints frete-na-nota: 0 on a clean corpus — the zero is the answer', async () => {
    await run(ctx({ docs: [conta('ok', { tipo: 1, modalidadeFreteImportacao: '1' })] }));
    expect(saida.join('\n')).toContain('frete-na-nota: 0');
  });
});

describe("integracao-modalidade-frete — the projection is the predicate's whole input", () => {
  it('CAMPOS_DA_CONTA is exactly ContaLida minus id/temCampo — type and value', () => {
    expectTypeOf<(typeof CAMPOS_DA_CONTA)[number]>().toEqualTypeOf<
      Exclude<keyof ContaLida, 'id' | 'temCampo'>
    >();
    expect([...CAMPOS_DA_CONTA].sort()).toEqual(
      ['ativo', 'modalidadeFreteImportacao', 'nome', 'tipo'].sort(),
    );
  });

  it.each([...CAMPOS_DA_CONTA])('leaving %s out of the projection changes the rows', async (c) => {
    const completo: Registro[] = [];
    await run(ctx({ docs: corpus, registros: completo }));
    const sem: Registro[] = [];
    await run(ctx({ docs: corpus, registros: sem, omitir: c }));
    expect(sem).not.toEqual(completo);
  });

  it('near-miss: the fake really drops a field outside the projection', async () => {
    const leituras: Leitura[] = [];
    const db = fakeDb([conta('x', { modalidadeFreteImportacao: MODALIDADE_FRETE.cif })], leituras);
    const snap = (await (
      db.collection('integracao').select('tipo') as unknown as {
        get(): Promise<{ docs: Array<{ data(): Record<string, unknown> }> }>;
      }
    ).get()) as { docs: Array<{ data(): Record<string, unknown> }> };
    expect(snap.docs[0]!.data()).not.toHaveProperty('segredo');
    expect(snap.docs[0]!.data()).not.toHaveProperty('modalidadeFreteImportacao');
  });
});
