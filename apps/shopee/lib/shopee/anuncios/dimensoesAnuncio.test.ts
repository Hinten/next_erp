import { describe, expect, it } from 'vitest';
import { dimensoesEfetivas, produtoParaDimensoesArmazenado } from '@delfrance/schemas';

import {
  aplicarDimensoesShopee,
  dimensoesDaListagemShopee,
  mensagemDeMedidasDoKit,
  planoDeDimensoesShopee,
  type DimensoesCalculadasShopee,
} from './dimensoesAnuncio';
import { FakeDb, asDb } from '../testing/fakeDb';
import { dimensaoParaPublicar, pesoParaPublicar } from './montagemAnuncio';
import { carregarDimensoesDoAnuncio, produtoParaPublicar } from './publicarAnuncio';

/* -------------------------------------------------------------------------- */
/*  Fixtures — invented ids only.                                             */
/* -------------------------------------------------------------------------- */

type Json = Record<string, unknown>;
type MapaParaDimensoes = Parameters<typeof dimensoesEfetivas>[1];

const CANECA: Json = {
  nome: 'Caneca',
  paiId: null,
  pesoBrutoKg: 0.4,
  pesoLiquidoKg: 0.35,
  alturaCm: 10,
  larguraCm: 12,
  profundidadeCm: 9,
};
const PIRES: Json = {
  nome: 'Pires',
  paiId: null,
  pesoBrutoKg: 0.2,
  pesoLiquidoKg: 0.18,
  alturaCm: 2,
  larguraCm: 15,
  profundidadeCm: 15,
};
/** A kit whose STORED parcel is wrong on every axis — nothing may read it. */
const KIT_ERRADO: Json = {
  nome: 'Kit caneca e pires',
  paiId: null,
  ehKit: true,
  componentesKit: { caneca: { quantidade: 2 }, pires: { quantidade: 1 } },
  pesoBrutoKg: 9.9,
  pesoLiquidoKg: 9.5,
  alturaCm: 99,
  larguraCm: 99,
  profundidadeCm: 99,
};

function mapaDe(docs: Record<string, Json>): MapaParaDimensoes {
  return Object.fromEntries(
    Object.entries(docs).map(([id, raw]) => [id, produtoParaDimensoesArmazenado(raw)]),
  );
}

/** What the loader would answer, over a complete in-memory map. */
function calcular(
  fonte: 'kit' | 'familia',
  membros: readonly string[],
  docs: Record<string, Json>,
): DimensoesCalculadasShopee {
  const mapa = mapaDe(docs);
  return dimensoesDaListagemShopee(
    fonte,
    membros.map((id) => dimensoesEfetivas(id, mapa)),
    membros.map((id) => dimensoesEfetivas(id, mapa, { exigirCaixa: true })),
  );
}

/* ========================================================================== */

describe('planoDeDimensoesShopee — quem é calculado (#2358)', () => {
  it('um kit COM componentes ⇒ a própria receita', () => {
    expect(planoDeDimensoesShopee({ id: 'kit', raw: KIT_ERRADO }, [])).toEqual({
      fonte: 'kit',
      membros: ['kit'],
    });
  });

  it('⚠️ NEAR-MISS: um não-kit e um ehKit SEM componentes ⇒ null (os valores armazenados valem)', () => {
    expect(planoDeDimensoesShopee({ id: 'caneca', raw: CANECA }, [])).toBeNull();
    expect(
      planoDeDimensoesShopee({ id: 'kit', raw: { ...KIT_ERRADO, componentesKit: {} } }, []),
    ).toBeNull();
    expect(
      planoDeDimensoesShopee({ id: 'kit', raw: { ...KIT_ERRADO, componentesKit: null } }, []),
    ).toBeNull();
    // A non-kit parent of non-kit children: still nothing computed.
    expect(
      planoDeDimensoesShopee({ id: 'pai', raw: CANECA }, [
        { id: 'filho', raw: { ...CANECA, paiId: 'pai' } },
      ]),
    ).toBeNull();
  });

  it('uma família de kits sob um pai ehKit SEM receita ⇒ só os filhos; sob um pai NÃO-kit ⇒ o pai entra', () => {
    const filhos = [
      {
        id: 'k-1',
        raw: { paiId: 'k', ehKit: true, componentesKit: { caneca: { quantidade: 1 } } },
      },
      {
        id: 'k-2',
        raw: { paiId: 'k', ehKit: true, componentesKit: { caneca: { quantidade: 3 } } },
      },
    ];
    expect(
      planoDeDimensoesShopee({ id: 'k', raw: { ...KIT_ERRADO, componentesKit: null } }, filhos),
    ).toEqual({ fonte: 'familia', membros: ['k-1', 'k-2'] });
    expect(planoDeDimensoesShopee({ id: 'k', raw: CANECA }, filhos)).toEqual({
      fonte: 'familia',
      membros: ['k', 'k-1', 'k-2'],
    });
  });

  it('⚠️ uma família kitVariacoes cujo PAI tem receita (os pais NUS, sem caixa) ⇒ só os filhos — sem recusa', () => {
    // K's recipe names the bare parents camiseta/estampa (no box, no paiId);
    // each child uses their variations, which DO have a box.
    const docs: Record<string, Json> = {
      camiseta: { nome: 'Camiseta', paiId: null },
      estampa: { nome: 'Estampa', paiId: null },
      'camiseta-P': {
        paiId: 'camiseta',
        pesoBrutoKg: 0.2,
        pesoLiquidoKg: 0.2,
        alturaCm: 2,
        larguraCm: 20,
        profundidadeCm: 25,
      },
      'estampa-P': {
        paiId: 'estampa',
        pesoBrutoKg: 0.1,
        pesoLiquidoKg: 0.1,
        alturaCm: 1,
        larguraCm: 10,
        profundidadeCm: 10,
      },
      'camiseta-G': {
        paiId: 'camiseta',
        pesoBrutoKg: 0.3,
        pesoLiquidoKg: 0.3,
        alturaCm: 3,
        larguraCm: 30,
        profundidadeCm: 35,
      },
      'estampa-G': {
        paiId: 'estampa',
        pesoBrutoKg: 0.1,
        pesoLiquidoKg: 0.1,
        alturaCm: 1,
        larguraCm: 10,
        profundidadeCm: 10,
      },
      K: {
        ...KIT_ERRADO,
        componentesKit: { camiseta: { quantidade: 1 }, estampa: { quantidade: 1 } },
      },
      'K-P': {
        paiId: 'K',
        componentesKit: { 'camiseta-P': { quantidade: 1 }, 'estampa-P': { quantidade: 1 } },
      },
      'K-G': {
        paiId: 'K',
        componentesKit: { 'camiseta-G': { quantidade: 1 }, 'estampa-G': { quantidade: 1 } },
      },
    };
    const plano = planoDeDimensoesShopee({ id: 'K', raw: docs.K! }, [
      { id: 'K-P', raw: docs['K-P']! },
      { id: 'K-G', raw: docs['K-G']! },
    ]);
    expect(plano).toEqual({ fonte: 'familia', membros: ['K-P', 'K-G'] });

    const d = calcular('familia', plano!.membros, docs);
    expect(d.recusa).toBeNull();
    // The largest child's box (K-G), never a refusal naming camiseta/estampa.
    const kg = dimensoesEfetivas('K-G', mapaDe(docs), { exigirCaixa: true });
    expect(kg.origem).toBe('kit');
    if (kg.origem !== 'kit') return;
    expect(d).toMatchObject({
      alturaCm: kg.dimensoes.alturaCm,
      larguraCm: kg.dimensoes.larguraCm,
      profundidadeCm: kg.dimensoes.profundidadeCm,
      pesoBrutoKg: kg.dimensoes.pesoBrutoKg,
    });
  });
});

describe('dimensoesDaListagemShopee + aplicarDimensoesShopee — a parcela enviada', () => {
  it('um kit que armazena peso e caixa ERRADOS envia os CALCULADOS', () => {
    const docs = { kit: KIT_ERRADO, caneca: CANECA, pires: PIRES };
    const d = calcular('kit', ['kit'], docs);
    const esperado = dimensoesEfetivas('kit', mapaDe(docs), { exigirCaixa: true });
    if (esperado.origem !== 'kit') throw new Error('fixture: o kit deveria ser calculado');

    const produto = aplicarDimensoesShopee(produtoParaPublicar('kit', KIT_ERRADO), d);

    expect(d.recusa).toBeNull();
    expect(pesoParaPublicar(produto)).toBe(esperado.dimensoes.pesoBrutoKg);
    expect(pesoParaPublicar(produto)).not.toBe(9.9);
    expect(dimensaoParaPublicar(produto)).toEqual({
      package_height: Math.ceil(esperado.dimensoes.alturaCm!),
      package_width: Math.ceil(esperado.dimensoes.larguraCm!),
      package_length: Math.ceil(esperado.dimensoes.profundidadeCm!),
    });
    expect(Object.values(dimensaoParaPublicar(produto) ?? {})).not.toContain(99);
  });

  it('⚠️ NEAR-MISS: sem parcela calculada (null) o produto é o MESMO objeto, valores armazenados', () => {
    const produto = produtoParaPublicar('caneca', CANECA);
    expect(aplicarDimensoesShopee(produto, null)).toBe(produto);
    expect(pesoParaPublicar(produto)).toBe(0.4);
    expect(dimensaoParaPublicar(produto)).toEqual({
      package_height: 10,
      package_width: 12,
      package_length: 9,
    });
  });

  it('uma família envia o filho MAIS PESADO e a MAIOR caixa (decisão 5)', () => {
    const docs = {
      'k-1': { paiId: 'k', ehKit: true, componentesKit: { caneca: { quantidade: 1 } } },
      'k-3': { paiId: 'k', ehKit: true, componentesKit: { caneca: { quantidade: 3 } } },
      caneca: CANECA,
    };
    const d = calcular('familia', ['k-1', 'k-3'], docs);
    const tres = dimensoesEfetivas('k-3', mapaDe(docs), { exigirCaixa: true });
    if (tres.origem !== 'kit') throw new Error('fixture: k-3 deveria ser calculado');

    expect(d.pesoBrutoKg).toBe(tres.dimensoes.pesoBrutoKg);
    expect(d.pesoBrutoKg).toBeCloseTo(1.2);
    expect([d.alturaCm, d.larguraCm, d.profundidadeCm]).toEqual([
      tres.dimensoes.alturaCm,
      tres.dimensoes.larguraCm,
      tres.dimensoes.profundidadeCm,
    ]);
  });

  it('componentes sem caixa ⇒ o PESO é calculado (fallback aceito) e a caixa recusa semCaixa nomeando os componentes', () => {
    const semCaixa = { nome: 'Sem caixa', paiId: null, pesoBrutoKg: null, pesoLiquidoKg: null };
    const docs = {
      kit: { ...KIT_ERRADO, componentesKit: { 'sem-caixa': { quantidade: 1 } } },
      'sem-caixa': semCaixa,
    };
    const d = calcular('kit', ['kit'], docs);

    expect(d.pesoBrutoKg).toBeGreaterThan(0);
    expect(d.pesoBrutoKg).not.toBe(9.9);
    expect([d.alturaCm, d.larguraCm, d.profundidadeCm]).toEqual([null, null, null]);
    expect(d.recusa).toEqual({ origem: 'recusado', motivo: 'semCaixa', ids: ['sem-caixa'] });

    const produto = aplicarDimensoesShopee(produtoParaPublicar('kit', docs.kit), d);
    expect(dimensaoParaPublicar(produto)).toBeNull();
    expect(mensagemDeMedidasDoKit(produto.dimensoesCalculadas, 'caixa')).toContain('sem-caixa');
    expect(mensagemDeMedidasDoKit(produto.dimensoesCalculadas, 'caixa')).toContain('aba Kit');
  });

  it('um ciclo recusa as duas leituras, e a frase nomeia a cadeia', () => {
    const docs = {
      a: { paiId: null, ehKit: true, componentesKit: { b: { quantidade: 1 } } },
      b: { paiId: null, ehKit: true, componentesKit: { a: { quantidade: 1 } } },
    };
    const d = calcular('kit', ['a'], docs);
    expect(d.pesoBrutoKg).toBeNull();
    expect(d.recusa?.motivo).toBe('ciclo');
    expect(mensagemDeMedidasDoKit(d, 'peso')).toContain('(a → b)');
    expect(mensagemDeMedidasDoKit(d, 'peso')).toMatch(/^a composição do kit /);
  });
});

describe('mensagemDeMedidasDoKit', () => {
  it('⚠️ NEAR-MISS: sem parcela calculada ⇒ null (o chamador mantém a sua frase)', () => {
    expect(mensagemDeMedidasDoKit(null, 'peso')).toBeNull();
    expect(mensagemDeMedidasDoKit(undefined, 'caixa')).toBeNull();
  });
});

describe('carregarDimensoesDoAnuncio — the loader is seeded with what the publish already read', () => {
  it('reads ONLY the components: the kit document in hand is never re-read (one billed read each)', async () => {
    const db = new FakeDb();
    db.seed('produtos/caneca', CANECA);
    db.seed('produtos/pires', PIRES);
    const d = await carregarDimensoesDoAnuncio(asDb(db), { id: 'kit', raw: KIT_ERRADO }, []);
    expect(d?.recusa).toBeNull();
    expect(d?.pesoBrutoKg).toBeCloseTo(1, 6); // 2 × 0.4 + 0.2 — never the stored 9.9
    const lidos = db.leiturasEmGetAll.flatMap((l) => l.caminhos);
    expect(lidos.sort()).toEqual(['produtos/caneca', 'produtos/pires']);
  });
});
