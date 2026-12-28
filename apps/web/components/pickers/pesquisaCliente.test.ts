import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { planoBuscaCliente, pesquisarClientes } from './pesquisaCliente';

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  execute: vi.fn(),
  pipelineSupported: true,
}));
vi.mock('@/lib/data/clienteCollection', () => ({
  clienteCollection: { resolvePath: () => 'clientes' },
}));
vi.mock('@/lib/data/lookupByValue', () => ({
  lookupByValue: (_db: unknown, spec: unknown) => mocks.lookup(spec) as unknown,
}));
vi.mock('firebase/firestore/pipelines', () => ({
  execute: (pipe: unknown) => mocks.execute(pipe) as unknown,
}));
vi.mock('@delfrance/data', async (load) => ({
  ...(await load<typeof import('@delfrance/data')>()),
  isPipelineSupported: () => mocks.pipelineSupported,
  buildPipeline: (_db: unknown, spec: unknown) => spec,
}));

type Passo = ReturnType<typeof planoBuscaCliente>[number];

describe('planoBuscaCliente — one indexed lookup per term class', () => {
  it('answers a valid CPF/CNPJ by both stored shapes and nothing else', () => {
    // Nothing else: a CPF's eleven digits would also read as a phone.
    for (const term of ['529.982.247-25', '52998224725']) {
      expect(planoBuscaCliente(term)).toEqual([
        {
          tipo: 'valor',
          where: { field: 'cpf_cnpj', op: 'in', value: ['52998224725', '529.982.247-25'] },
        },
      ]);
    }
  });

  it('answers an e-mail exactly, then by its lowercase prefix', () => {
    expect(planoBuscaCliente(' Ana@Example.com ')).toEqual([
      {
        tipo: 'valor',
        where: { field: 'email', op: 'in', value: ['Ana@Example.com', 'ana@example.com'] },
      },
      {
        tipo: 'pipeline',
        filters: [
          { field: 'email', op: 'gte', value: 'ana@example.com' },
          { field: 'email', op: 'lte', value: 'ana@example.com\uf8ff' },
        ],
        orderBy: { field: 'email', direction: 'asc' },
      },
    ]);
    // An already lowercase address asks once, not twice.
    expect(planoBuscaCliente('ana@')[0]).toEqual({
      tipo: 'valor',
      where: { field: 'email', op: 'in', value: ['ana@'] },
    });
  });

  it('answers a full phone exactly (principal and history), by term and as a partial document', () => {
    const plano = planoBuscaCliente('(11) 99999-8888');
    expect(plano.slice(0, 2)).toEqual([
      {
        tipo: 'valor',
        where: { field: 'telefone', op: 'in', value: ['11999998888', '5511999998888'] },
      },
      {
        tipo: 'valor',
        where: {
          field: 'telefonesAdicionais',
          op: 'array-contains-any',
          value: ['11999998888', '5511999998888'],
        },
      },
    ]);
    expect(plano.slice(2)).toEqual([
      {
        tipo: 'pipeline',
        filters: [{ field: 'telefoneBuscaTermos', op: 'array-contains', value: '11999998888' }],
        orderBy: { field: 'ultimaModificacao', direction: 'desc' },
      },
      expect.objectContaining({ orderBy: { field: 'cpf_cnpj', direction: 'asc' } }),
      // The typed, punctuated form too: legacy rows may store it so.
      {
        tipo: 'pipeline',
        filters: [
          { field: 'cpf_cnpj', op: 'gte', value: '(11) 99999-8888' },
          { field: 'cpf_cnpj', op: 'lte', value: '(11) 99999-8888\uf8ff' },
        ],
        orderBy: { field: 'cpf_cnpj', direction: 'asc' },
      },
    ]);
  });

  it('answers a partial number by phone term and document prefix only', () => {
    expect(planoBuscaCliente('52998')).toEqual([
      {
        tipo: 'pipeline',
        filters: [{ field: 'telefoneBuscaTermos', op: 'array-contains', value: '52998' }],
        orderBy: { field: 'ultimaModificacao', direction: 'desc' },
      },
      {
        tipo: 'pipeline',
        filters: [
          { field: 'cpf_cnpj', op: 'gte', value: '52998' },
          { field: 'cpf_cnpj', op: 'lte', value: '52998\uf8ff' },
        ],
        orderBy: { field: 'cpf_cnpj', direction: 'asc' },
      },
    ]);
    // An invalid 11-digit "CPF" is a partial number, not a document lookup.
    expect(
      planoBuscaCliente('52998224726').some(
        (p) => p.tipo === 'valor' && p.where.field === 'cpf_cnpj',
      ),
    ).toBe(false);
  });

  it('answers a name by its trigram plus literal, and the foreign id exactly', () => {
    expect(planoBuscaCliente('Mária  Silva')).toEqual([
      { tipo: 'valor', where: { field: 'idEstrangeiro', op: '==', value: 'Mária  Silva' } },
      {
        tipo: 'pipeline',
        filters: [
          { field: 'nomeBuscaFragmentos', op: 'array-contains', value: 'mar' },
          { field: 'nomeBusca', op: 'literalContains', value: 'maria silva' },
        ],
        orderBy: { field: 'ultimaModificacao', direction: 'desc' },
      },
    ]);
    // One character: too short for a name, still a possible foreign id.
    expect(planoBuscaCliente('M')).toEqual([
      { tipo: 'valor', where: { field: 'idEstrangeiro', op: '==', value: 'M' } },
    ]);
  });

  it.each([
    // The review's three: a typed `/`, and an alphanumeric CNPJ, both of
    // which the phone class rejects.
    ['12.345.678/0001', ['123456780001', '12.345.678/0001']],
    ['12345678/0001', ['123456780001', '12345678/0001']],
    ['abcdefgh0001', ['ABCDEFGH0001']],
    ['12.abc.345/01', ['12ABC34501', '12.ABC.345/01']],
  ])('answers the partial CNPJ %s by document prefix, beside the name', (term, prefixos) => {
    const plano = planoBuscaCliente(term);
    const documento = plano.flatMap((p) =>
      p.tipo === 'pipeline' && p.orderBy.field === 'cpf_cnpj' ? [p.filters[0]!.value] : [],
    );
    expect(documento).toEqual(prefixos);
    expect(plano[0]).toEqual({
      tipo: 'valor',
      where: { field: 'idEstrangeiro', op: '==', value: term },
    });
    expect(plano.at(-1)).toMatchObject({ filters: [{ field: 'nomeBuscaFragmentos' }, {}] });
  });

  it.each(['Maria', 'Ana-Paula', 'a/b', 'ab1 cd'])(
    'leaves %s without a document prefix (no digit, or not document-shaped)',
    (term) => {
      expect(
        planoBuscaCliente(term).some(
          (p) => p.tipo === 'pipeline' && p.orderBy.field === 'cpf_cnpj',
        ),
      ).toBe(false);
    },
  );

  it.each(['', '   ', '12', '+5'])('asks nothing for %j', (term) => {
    expect(planoBuscaCliente(term)).toEqual([]);
  });
});

// ── Index coverage ──────────────────────────────────────────────────────────

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type IndexEntry = { collectionGroup: string; queryScope?: string; fields: IndexField[] };
const INDEXES = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: IndexEntry[];
  }
).indexes;

const ORDEM = { asc: 'ASCENDING', desc: 'DESCENDING' } as const;
/** Fields a residual filter checks on rows an indexed field already narrowed. */
const RESIDUAIS = new Set(['literalContains']);

/** The index fields a plan step seeks on, in order. */
function camposDoPasso(passo: Passo): string[] {
  if (passo.tipo === 'valor') {
    const { field, op } = passo.where;
    return [op === 'array-contains-any' ? `${field}:CONTAINS` : `${field}:ASCENDING`];
  }
  const campos: string[] = [];
  for (const f of passo.filters) {
    if (RESIDUAIS.has(f.op)) continue;
    if (f.op === 'array-contains') campos.push(`${f.field}:CONTAINS`);
    else if (f.op === 'eq') campos.push(`${f.field}:ASCENDING`);
    // A range rides the sort field it must equal.
    else if ((f.op === 'gte' || f.op === 'lte') && f.field === passo.orderBy.field) continue;
    else campos.push(`unindexable ${f.field} ${f.op}`);
  }
  campos.push(`${passo.orderBy.field}:${ORDEM[passo.orderBy.direction]}`);
  return campos;
}

function declarado(campos: string[], indexes: IndexEntry[] = INDEXES): boolean {
  return indexes.some((idx) => {
    if (idx.collectionGroup !== 'clientes' || (idx.queryScope ?? 'COLLECTION') !== 'COLLECTION')
      return false;
    const fields =
      idx.fields.at(-1)?.fieldPath === '__name__' ? idx.fields.slice(0, -1) : idx.fields;
    return (
      fields.length === campos.length &&
      fields.every((f, i) => `${f.fieldPath}:${f.arrayConfig ?? f.order}` === campos[i])
    );
  });
}

const AMOSTRAS = [
  '529.982.247-25',
  '11.222.333/0001-81',
  'Ana@Example.com',
  '(11) 99999-8888',
  '+55 11 99999-8888',
  '52998',
  '52998224726',
  '12.345.678/0001',
  'abcdefgh0001',
  'Maria',
  'EXT-1234',
  'M',
];

describe('every step of every class is served by a declared index', () => {
  const passos = AMOSTRAS.flatMap((term) =>
    planoBuscaCliente(term).map((p) => [term, camposDoPasso(p).join(', ')] as const),
  );

  it('covers every class (guards the sample list itself)', () => {
    const tipos = new Set(passos.map(([, campos]) => campos.split(':')[0]));
    for (const campo of [
      'cpf_cnpj',
      'email',
      'telefone',
      'telefonesAdicionais',
      'telefoneBuscaTermos',
      'nomeBuscaFragmentos',
      'idEstrangeiro',
    ])
      expect(tipos).toContain(campo);
  });

  it.each(passos)('%s → (%s)', (_term, campos) => {
    expect(declarado(campos.split(', ')), `missing clientes index (${campos})`).toBe(true);
  });

  it('never plans a regex, a substring scan or an OR', () => {
    const ops = AMOSTRAS.flatMap((t) =>
      planoBuscaCliente(t).flatMap((p) =>
        p.tipo === 'valor' ? [p.where.op] : p.filters.map((f) => f.op),
      ),
    );
    expect(
      ops.filter(
        (op) =>
          ![
            '==',
            'in',
            'array-contains-any',
            'array-contains',
            'gte',
            'lte',
            'literalContains',
          ].includes(op),
      ),
    ).toEqual([]);
  });

  it('refuses a near-miss index (matcher is not vacuous)', () => {
    const nome = ['nomeBuscaFragmentos:CONTAINS', 'ultimaModificacao:DESCENDING'];
    const exato: IndexEntry = {
      collectionGroup: 'clientes',
      fields: [
        { fieldPath: 'nomeBuscaFragmentos', arrayConfig: 'CONTAINS' },
        { fieldPath: 'ultimaModificacao', order: 'DESCENDING' },
        { fieldPath: '__name__', order: 'ASCENDING' },
      ],
    };
    expect(declarado(nome, [exato])).toBe(true);
    const ascendente = structuredClone(exato);
    ascendente.fields[1]!.order = 'ASCENDING';
    expect(declarado(nome, [ascendente])).toBe(false);
    expect(declarado(nome, [{ ...exato, queryScope: 'COLLECTION_GROUP' }])).toBe(false);
    // A step with an unindexable filter can never be satisfied.
    expect(
      camposDoPasso({
        tipo: 'pipeline',
        filters: [{ field: 'nome', op: 'contains', value: 'x' }],
        orderBy: { field: 'nome', direction: 'asc' },
      }),
    ).toContain('unindexable nome contains');
  });
});

// ── Runner ──────────────────────────────────────────────────────────────────

const db = {} as Firestore;
const row = (id: string) => ({ id, data: { nome: id } });

describe('pesquisarClientes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pipelineSupported = true;
  });

  it('merges every step by id, first step first, honouring excludes and the limit', async () => {
    mocks.lookup.mockImplementation((spec: { where: { field: string } }) =>
      Promise.resolve(
        spec.where.field === 'telefone'
          ? [
              { ...row('a'), ref: {} },
              { ...row('x'), ref: {} },
            ]
          : [
              { ...row('b'), ref: {} },
              { ...row('a'), ref: {} },
            ],
      ),
    );
    mocks.execute.mockResolvedValue({
      results: [
        { ref: { id: 'c' }, data: () => ({ nome: 'c' }) },
        { ref: { id: 'b' }, data: () => ({ nome: 'b' }) },
      ],
    });
    const { rows } = await pesquisarClientes(db, '(11) 99999-8888', {
      limit: 3,
      excludeIds: ['x'],
      signal: new AbortController().signal,
    });
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    // Each lookup asks for the limit plus the excluded ids, so an excluded
    // row cannot crowd a real one out.
    expect(mocks.lookup).toHaveBeenCalledWith(expect.objectContaining({ limit: 4 }));
    expect(mocks.execute).toHaveBeenCalledWith(expect.objectContaining({ limit: 4 }));
  });

  it('runs only the exact lookups without the Pipelines API', async () => {
    mocks.pipelineSupported = false;
    mocks.lookup.mockResolvedValue([]);
    await pesquisarClientes(db, 'Maria', { limit: 5, signal: new AbortController().signal });
    expect(mocks.lookup).toHaveBeenCalledOnce();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('refuses a filter it cannot honour, and an aborted search', async () => {
    await expect(
      pesquisarClientes(db, 'Maria', {
        limit: 5,
        filters: [{ field: 'tipo', op: 'eq', value: 'PF' }],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('Filtro de cliente não suportado.');
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      pesquisarClientes(db, 'Maria', { limit: 5, signal: aborted.signal }),
    ).rejects.toThrow();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
});
