import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  idProblemaAnuncio,
  problemaAnuncioSchema,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import { MAX_LINHAS_LIDAS } from './listingProblems';
import { runTool } from './review';

/** Through `runTool`, with only the two auth calls replaced. All data is invented. */
const auth = vi.hoisted(() => ({ authorize: vi.fn(), consumeBudget: vi.fn() }));
vi.mock('./auth', async (original) => ({ ...(await original<object>()), ...auth }));

const actor = {
  uid: 'operator',
  authTime: 0,
  mask: (1n << 180n) - 1n,
  grant: { id: randomUUID(), hash: 'h', scopes: ['catalog.read'] },
};
beforeEach(() => auth.authorize.mockResolvedValue(actor.mask));

const problema = (anuncioId: string, over: Partial<ProblemaAnuncio> = {}): ProblemaAnuncio =>
  problemaAnuncioSchema.parse({
    canal: CANAL_PROBLEMA_ANUNCIO.mercadoLivre,
    contaId: 'c1',
    anuncioId,
    produtoId: 'p1',
    linkDocId: 'l1',
    efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
    codigos: ['GENDER'],
    problemas: [{ codigo: 'GENDER', motivo: 'Fotos', remedio: 'Troque', evidencias: ['foto'] }],
    situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
    detectadoEm: 1_000,
    atualizadoEm: 1_000,
    ...over,
  });

const INDICES = (
  JSON.parse(
    readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
  ) as { indexes: { collectionGroup: string; fields: { fieldPath: string }[] }[] }
).indexes
  .filter((i) => i.collectionGroup === 'problemasAnuncio')
  .map((i) => i.fields.map((f) => f.fieldPath).join(','));

function setup(rows: ProblemaAnuncio[]) {
  const consultas: string[] = [];
  const query = (filtros: [string, unknown][], ordem: string[] = [], max = Infinity) => ({
    where: (campo: string, _op: string, valor: unknown) =>
      query([...filtros, [campo, valor]], ordem, max),
    orderBy: (campo: string) => query(filtros, [...ordem, campo], max),
    limit: (n: number) => query(filtros, ordem, n),
    get: async () => {
      consultas.push([...filtros.map(([campo]) => campo), ...ordem].join(','));
      const docs = rows
        .filter((row) => filtros.every(([c, v]) => row[c as keyof ProblemaAnuncio] === v))
        .slice(0, max)
        .map((row) => ({ id: idProblemaAnuncio(row), data: () => row }));
      return { docs, size: docs.length };
    },
  });
  const db = {
    collection: () => query([]),
    runTransaction: (run: (tx: object) => Promise<unknown>) => run({}),
  } as unknown as Firestore;
  const call = async (input: Record<string, unknown> = {}) =>
    (await runTool(db, actor, 'listar_problemas_anuncios', input)) as unknown as {
      preview: {
        total: number;
        proxima: string | null;
        problemas: { anuncioId: string }[];
      } & Record<string, unknown>;
      warnings: string[];
    };
  const ids = async (input?: Record<string, unknown>) =>
    (await call(input)).preview.problemas.map((p) => p.anuncioId);
  return { call, ids, consultas };
}

const corpus = [
  problema('A', { detectadoEm: 3_000 }),
  problema('B', {
    canal: CANAL_PROBLEMA_ANUNCIO.shopee,
    contaId: 'c2',
    produtoId: 'p2',
    efeito: EFEITO_PROBLEMA_ANUNCIO.penalizado,
    codigos: ['deboost'],
    detectadoEm: 2_000,
  }),
  problema('C', { efeito: EFEITO_PROBLEMA_ANUNCIO.removido, codigos: ['GENDER', 'IP'] }),
  problema('D', {
    situacao: SITUACAO_PROBLEMA_ANUNCIO.ignorado,
    ignorado: { motivo: 'Antigo', por: 'uid-de-alguem', em: 1, assinatura: 'x' },
  }),
];

describe('listar_problemas_anuncios', () => {
  it('lists the open rows of every product, newest first, with totals', async () => {
    const { preview, warnings } = await setup(corpus).call();
    expect(preview).toMatchObject({
      total: 3,
      porEfeito: { parado: 1, penalizado: 1, removido: 1 },
      porCanal: { mercadoLivre: 2, shopee: 1 },
      porCodigo: [
        { codigo: 'GENDER', total: 2 },
        { codigo: 'deboost', total: 1 },
        { codigo: 'IP', total: 1 },
      ],
      proxima: null,
    });
    expect(preview.problemas[0]).toMatchObject({
      anuncioId: 'A',
      integracaoId: 'c1',
      linkDocId: 'l1',
      produtoId: 'p1',
      motivos: [{ motivo: 'Fotos', remedio: 'Troque', evidencias: ['foto'] }],
      detectadoEm: '1970-01-01T00:00:03.000Z',
    });
    expect(warnings).toEqual([]);
  });

  it.each([
    [{ canal: 'shopee' }, ['B']],
    [{ integracaoId: 'c1' }, ['A', 'C']],
    [{ efeito: 'removido' }, ['C']],
    [{ codigo: 'GENDER' }, ['A', 'C']],
    [{ codigo: 'gender' }, []],
    [{ produtoId: 'p1' }, ['A', 'C']],
    [{ situacao: 'ignorado' }, ['D']],
    [{ produtoId: 'p1', efeito: 'parado', canal: 'mercadoLivre' }, ['A']],
    [{ integracaoId: 'c1', efeito: 'penalizado' }, []],
  ])('filters by %j, on a declared index', async (input, expected) => {
    const { ids, consultas } = setup(corpus);
    expect(await ids(input)).toEqual(expected);
    expect(INDICES).toContain(consultas[0]);
  });

  it('pages through rows detected at the same instant without losing or repeating one', async () => {
    const rows = ['1', '2', '3', '4', '5'].map((id) => problema(id));
    const first = (await setup(rows).call({ limite: 2 })).preview;
    expect(first.problemas.map((p) => p.anuncioId)).toEqual(['1', '2']);
    // The last row shown is resolved meanwhile: its place still holds.
    const { ids } = setup(rows.filter((row) => row.anuncioId !== '2'));
    expect(await ids({ limite: 50, cursor: first.proxima })).toEqual(['3', '4', '5']);
    await expect(ids({ cursor: 'abc' })).rejects.toThrow('Cursor inválido');
  });

  it('shows why a row was hidden, never who hid it', async () => {
    const answer = await setup(corpus).call({ situacao: 'ignorado' });
    expect(answer.preview.problemas[0]).toMatchObject({ ignoradoPorque: 'Antigo' });
    expect(JSON.stringify(answer)).not.toContain('uid-de-alguem');
  });

  it('says so when there are more rows than one call reads', async () => {
    const rows = Array.from({ length: MAX_LINHAS_LIDAS + 1 }, (_, i) => problema(String(i)));
    const { preview, warnings } = await setup(rows).call();
    expect(preview.total).toBe(MAX_LINHAS_LIDAS);
    expect(warnings).toHaveLength(1);
  });

  it('keeps the most frequent codes first when other codes are numbers', async () => {
    const numericos = Array.from({ length: 20 }, (_, i) => String(8541 + i));
    const rows = [
      ...numericos.map((codigo) => problema(codigo, { codigos: [codigo] })),
      ...['X', 'Y', 'Z'].map((id) => problema(id)),
      ...['V', 'W'].map((id) => problema(id, { codigos: ['90220'] })),
    ];
    const { preview, warnings } = await setup(rows).call();
    expect(preview.porCodigo).toHaveLength(20);
    expect(preview.porCodigo).toMatchObject([
      { codigo: 'GENDER', total: 3 },
      { codigo: '90220', total: 2 },
      { codigo: '8541', total: 1 },
      ...Array.from({ length: 17 }, () => ({ total: 1 })),
    ]);
    expect(warnings).toEqual(['porCodigo mostra só os 20 códigos mais frequentes, de 22.']);
  });

  it('needs access to integrations only when an account is named', async () => {
    const { ids } = setup(corpus);
    auth.authorize.mockResolvedValue(PERM.produto.read);
    expect(await ids()).toHaveLength(3);
    await expect(ids({ integracaoId: 'c1' })).rejects.toThrow('integrações');
  });
});
