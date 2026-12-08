/**
 * The walk and its guarded writes, against a fake Firestore. The decisions are
 * in `transform.test.ts` and `filial.test.ts`; this covers what they cannot see:
 * the projection, the precondition, and what reaches the `out/` log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { CAMPOS, run } from './migrate';

const CNPJ = '11222333000181';
const XML =
  `<nfeProc><NFe><infNFe><ide><tpNF>1</tpNF><tpAmb>1</tpAmb><finNFe>1</finNFe></ide>` +
  `<emit><CNPJ>${CNPJ}</CNPJ></emit><total><ICMSTot><vProd>10.00</vProd><vNF>10.00</vNF></ICMSTot>` +
  `</total></infNFe></NFe></nfeProc>`;

interface Nota {
  id: string;
  data: Record<string, unknown>;
  falha?: unknown;
}

function montar(
  notas: Nota[],
  modo: { apply?: boolean; reportOnly?: boolean; filiais?: unknown[] } = {},
) {
  const selects: string[][] = [];
  const updates: { path: string; data: Record<string, unknown>; pre: unknown }[] = [];
  const docs = notas.map((nota) => ({
    id: nota.id,
    updateTime: `lido:${nota.id}`,
    data: () => nota.data,
    ref: {
      path: `pedidos/${nota.id}/nfev4/s1`,
      update: (data: Record<string, unknown>, pre: unknown) => {
        updates.push({ path: nota.id, data, pre });

        return nota.falha === undefined ? Promise.resolve() : Promise.reject(nota.falha);
      },
    },
  }));
  const consulta = {
    select: (...campos: string[]) => {
      selects.push(campos);
      return consulta;
    },
    orderBy: () => consulta,
    limit: () => consulta,
    get: () => Promise.resolve({ empty: docs.length === 0, size: docs.length, docs }),
  };
  const filiais = (modo.filiais ?? [{ cnpj: CNPJ, razaoSocial: 'Empresa Teste' }]).map((f, i) => ({
    id: `f${i + 1}`,
    get: (campo: string) => (f as Record<string, unknown>)[campo],
  }));
  const db = {
    collectionGroup: () => consulta,
    collection: () => ({ select: () => ({ get: () => Promise.resolve({ docs: filiais }) }) }),
  } as never;

  const linhas: Record<string, unknown>[] = [];
  const stream = { write: (s: string) => linhas.push(JSON.parse(s) as Record<string, unknown>) };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply ?? false,
    reportOnly: modo.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply ?? false),
    args: {} as never,
  };
  return { ctx, linhas, selects, updates };
}

const grpc = (code: number) => Object.assign(new Error(`grpc ${code}`), { code });

describe('nfe-totais run()', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes both fields in ONE field-scoped update guarded by the read it came from', async () => {
    const t = montar([{ id: 'p1', data: { xml_nfe_proc: XML } }], { apply: true });
    expect(await run(t.ctx)).toEqual({ docsScanned: 1, docsChanged: 1 });

    expect(t.selects).toEqual([[...CAMPOS]]);
    expect(t.updates).toHaveLength(1);
    expect(Object.keys(t.updates[0]!.data)).toEqual(['totais', 'filialId']);
    expect(t.updates[0]!.data.filialId).toBe('f1');
    expect(t.updates[0]!.pre).toEqual({ lastUpdateTime: 'lido:p1' });
    expect(t.linhas.map((l) => [l.kind, l.field])).toEqual([
      ['change', 'totais (ausente)'],
      ['change', 'filialId'],
    ]);
  });

  it('⚠️ a lost race or a deleted note is a logged skip, and the rest still lands', async () => {
    const t = montar(
      [
        { id: 'p1', data: { xml_nfe_proc: XML }, falha: grpc(9) },
        { id: 'p2', data: { xml_nfe_proc: XML }, falha: grpc(5) },
        { id: 'p3', data: { xml_nfe_proc: XML } },
      ],
      { apply: true },
    );
    expect(await run(t.ctx)).toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(t.linhas.filter((l) => l.kind === 'skip').map((l) => l.reason)).toEqual([
      'changed-since-read',
      'deleted',
    ]);
    expect(t.linhas.filter((l) => l.kind === 'change')).toHaveLength(2);
  });

  it('any other fault is rethrown, and its write is not logged as a change', async () => {
    const falha = grpc(7);
    const t = montar([{ id: 'p1', data: { xml_nfe_proc: XML }, falha }], { apply: true });
    await expect(run(t.ctx)).rejects.toBe(falha);
    expect(t.linhas).toEqual([]);
  });

  it('dry-run logs the plan and the skips a human must see, and issues no write', async () => {
    const t = montar([
      { id: 'p1', data: { xml_nfe_proc: XML } },
      { id: 'p2', data: { xml_nfe_proc: XML, filialId: 'outra' } },
      { id: 'p3', data: { xml_nfe_proc: null } },
    ]);
    expect(await run(t.ctx)).toEqual({ docsScanned: 3, docsChanged: 2 });
    expect(t.updates).toEqual([]);
    const pulos = t.linhas.filter((l) => l.kind === 'skip');
    expect(pulos).toHaveLength(1);
    expect(pulos[0]).toMatchObject({ field: 'filialId', value: 'outra' });
    expect(pulos[0]!.reason).toMatch(/^divergente: /);
  });

  it('--report-only writes nothing and logs no row', async () => {
    const t = montar([{ id: 'p1', data: { xml_nfe_proc: XML } }], { reportOnly: true });
    expect(await run(t.ctx)).toEqual({ docsScanned: 1, docsChanged: 0 });
    expect(t.updates).toEqual([]);
    expect(t.linhas).toEqual([]);
  });

  it('refuses to start the walk when no filial has a readable CNPJ', async () => {
    const t = montar([{ id: 'p1', data: { xml_nfe_proc: XML } }], {
      apply: true,
      filiais: [{ cnpj: '', razaoSocial: 'Empresa Teste' }],
    });
    await expect(run(t.ctx)).rejects.toThrow(/nenhuma filial com CNPJ legível/);
    expect(t.selects).toEqual([]);
  });
});
