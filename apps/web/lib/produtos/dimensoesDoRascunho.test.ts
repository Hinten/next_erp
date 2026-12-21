import { describe, expect, it, vi } from 'vitest';
import { dimensoesDoKit, type ComponentesKit } from '@delfrance/schemas';
import {
  carregarDimensoesDoRascunho,
  descreverRecusaDimensoes,
  dimensoesDoRascunho,
  ID_RASCUNHO_SEM_DOCUMENTO,
  idsParaDimensoesDoRascunho,
  memoizarLeituraDeProdutos,
  rascunhoParaDimensoes,
} from './dimensoesDoRascunho';

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

const produto = (over: Record<string, unknown> = {}) => ({
  pesoBrutoKg: 0.5,
  pesoLiquidoKg: 0.4,
  alturaCm: 4,
  larguraCm: 10,
  profundidadeCm: 15,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...over,
});

/** A reader over one catalogue that records every batch it was asked for. */
function leitor(docs: Record<string, Record<string, unknown>>) {
  return vi.fn(async (ids: string[]) => {
    const out = new Map<string, Record<string, unknown>>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out;
  });
}

/** The draft's STORED values, deliberately wrong — nothing may read them. */
const ERRADO = {
  pesoBrutoKg: 99,
  pesoLiquidoKg: 98,
  alturaCm: 97,
  larguraCm: 96,
  profundidadeCm: 95,
};

describe('rascunhoParaDimensoes', () => {
  it('drops staged removals and keys the draft by its id', () => {
    const r = rascunhoParaDimensoes({
      id: 'k1',
      ehKit: true,
      componentesKit: { a: { quantidade: 1 }, b: { quantidade: 2, _delete: true } },
    });
    expect(r.raizId).toBe('k1');
    expect(Object.keys(r.produto.componentesKit ?? {})).toEqual(['a']);
    expect(idsParaDimensoesDoRascunho(r.produto)).toEqual(['a']);
  });

  it('keys a create-mode draft by a reserved id no produto can have', () => {
    expect(rascunhoParaDimensoes({ ehKit: true }).raizId).toBe(ID_RASCUNHO_SEM_DOCUMENTO);
    expect(rascunhoParaDimensoes({ id: '' }).raizId).toBe(ID_RASCUNHO_SEM_DOCUMENTO);
  });

  it('reads nothing for a non-kit or a kit without components', () => {
    expect(idsParaDimensoesDoRascunho(rascunhoParaDimensoes({ ehKit: false }).produto)).toEqual([]);
    expect(
      idsParaDimensoesDoRascunho(
        rascunhoParaDimensoes({
          ehKit: true,
          componentesKit: { a: { quantidade: 1, _delete: true } },
        }).produto,
      ),
    ).toEqual([]);
  });
});

describe('carregarDimensoesDoRascunho', () => {
  it('computes the recipe ON SCREEN from the components, equal to dimensoesDoKit', async () => {
    const ler = leitor({ a: produto(), b: produto({ pesoBrutoKg: 1, pesoLiquidoKg: 0.8 }) });
    const rascunho = rascunhoParaDimensoes({
      id: 'k1',
      ...ERRADO,
      ehKit: true,
      componentesKit: kit({ a: 2, b: 1 }),
    });

    const r = await carregarDimensoesDoRascunho(rascunho, ler);

    expect(r).toEqual({
      origem: 'kit',
      dimensoes: dimensoesDoKit(kit({ a: 2, b: 1 }), {
        a: { ...produto(), paiId: null },
        b: { ...produto({ pesoBrutoKg: 1, pesoLiquidoKg: 0.8 }), paiId: null },
      }),
    });
    expect(ler.mock.calls).toEqual([[['a', 'b']]]);
  });

  it('pulls the parent of a component variation that lacks its own weight', async () => {
    const ler = leitor({
      v: produto({ paiId: 'pai', pesoBrutoKg: null, pesoLiquidoKg: null }),
      pai: produto({ pesoBrutoKg: 2, pesoLiquidoKg: 1.5 }),
    });
    const r = await carregarDimensoesDoRascunho(
      rascunhoParaDimensoes({ ehKit: true, componentesKit: kit({ v: 1 }) }),
      ler,
    );
    expect(r.origem === 'kit' && r.dimensoes.pesoLiquidoKg).toBe(1.5);
    expect(ler.mock.calls).toEqual([[['v']], [['pai']]]);
  });

  it('takes the 0.3/0.25 kg fallback for a component that does not exist — never the draft value', async () => {
    const r = await carregarDimensoesDoRascunho(
      rascunhoParaDimensoes({ ...ERRADO, ehKit: true, componentesKit: kit({ sumiu: 2 }) }),
      leitor({}),
    );
    expect(r).toEqual({
      origem: 'kit',
      dimensoes: {
        pesoBrutoKg: 0.6,
        pesoLiquidoKg: 0.5,
        alturaCm: null,
        larguraCm: null,
        profundidadeCm: null,
      },
    });
  });

  it('near-miss: a non-kit answers its own values and reads nothing', async () => {
    const ler = leitor({});
    const r = await carregarDimensoesDoRascunho(
      rascunhoParaDimensoes({ ...ERRADO, ehKit: false, componentesKit: kit({ a: 1 }) }),
      ler,
    );
    expect(r).toEqual({ origem: 'proprio', dimensoes: ERRADO });
    expect(ler).not.toHaveBeenCalled();
  });

  it('refuses a draft whose recipe contains itself (`ciclo`), even though its stored copy does not', async () => {
    const ler = leitor({
      k1: produto({ ehKit: true, componentesKit: kit({ a: 1 }) }),
      a: produto(),
    });
    const r = await carregarDimensoesDoRascunho(
      rascunhoParaDimensoes({ id: 'k1', ehKit: true, componentesKit: kit({ k1: 1 }) }),
      ler,
    );
    expect(r).toEqual({ origem: 'recusado', motivo: 'ciclo', ids: ['k1', 'k1'] });
  });

  it('computes a nested sub-kit from ITS components, not from its stored copy', async () => {
    const ler = leitor({
      sub: produto({ ...ERRADO, ehKit: true, componentesKit: kit({ a: 3 }) }),
      a: produto(),
    });
    const r = await carregarDimensoesDoRascunho(
      rascunhoParaDimensoes({ ehKit: true, componentesKit: kit({ sub: 1 }) }),
      ler,
    );
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(1.5);
    expect(ler.mock.calls).toEqual([[['sub']], [['a']]]);
  });

  it('refuses semCaixa only when asked to', async () => {
    const docs = { a: produto({ alturaCm: null }) };
    const rascunho = rascunhoParaDimensoes({ ehKit: true, componentesKit: kit({ a: 1 }) });
    expect((await carregarDimensoesDoRascunho(rascunho, leitor(docs))).origem).toBe('kit');
    expect(
      await carregarDimensoesDoRascunho(rascunho, leitor(docs), { exigirCaixa: true }),
    ).toEqual({ origem: 'recusado', motivo: 'semCaixa', ids: ['a'] });
  });
});

describe('dimensoesDoRascunho', () => {
  it('lets the draft win over its own stored copy in the loaded map', () => {
    const rascunho = rascunhoParaDimensoes({
      id: 'k1',
      ehKit: true,
      componentesKit: kit({ a: 1 }),
    });
    const r = dimensoesDoRascunho(rascunho, {
      k1: { ...produto({ ehKit: true, componentesKit: kit({ b: 1 }) }) },
      a: produto(),
    });
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(0.5);
  });

  it('refuses naoCarregado for a component the map does not hold', () => {
    const rascunho = rascunhoParaDimensoes({ ehKit: true, componentesKit: kit({ a: 1 }) });
    expect(dimensoesDoRascunho(rascunho, {})).toEqual({
      origem: 'recusado',
      motivo: 'naoCarregado',
      ids: ['a'],
    });
  });
});

describe('memoizarLeituraDeProdutos', () => {
  it('reads each id once and keeps a miss a miss', async () => {
    const ler = leitor({ a: produto() });
    const memo = memoizarLeituraDeProdutos(ler);
    expect([...(await memo(['a', 'x'])).keys()]).toEqual(['a']);
    expect([...(await memo(['x', 'a'])).keys()]).toEqual(['a']);
    expect(ler.mock.calls).toEqual([[['a', 'x']]]);
  });
});

describe('descreverRecusaDimensoes', () => {
  it('names what to fix for each motivo', () => {
    expect(
      descreverRecusaDimensoes({ origem: 'recusado', motivo: 'semCaixa', ids: ['a', 'b'] }),
    ).toBe(
      'nenhum componente tem altura, largura e profundidade cadastradas — meça um destes: a, b.',
    );
    expect(
      descreverRecusaDimensoes({ origem: 'recusado', motivo: 'profundidade', ids: ['k', 's'] }),
    ).toBe('há kits dentro de kits além de 4 níveis (k → s).');
    expect(
      descreverRecusaDimensoes({ origem: 'recusado', motivo: 'naoCarregado', ids: ['a'] }),
    ).toBe('não foi possível ler os produtos a.');
  });
});
