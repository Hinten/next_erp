import { describe, expect, it } from 'vitest';
import type { ComponentesKit } from '../collection/embedded/kit';
import { DIMENSOES_PADRAO, estimarDimensoes, type ProdutoMedidas } from './dimensoes';
import {
  CAMPOS_DIMENSOES_KIT,
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  PROFUNDIDADE_MAX_KIT,
  componentesCobertos,
  componentesValidosDoKit,
  dimensoesDoKit,
  dimensoesEfetivas,
  faltasDoPacote,
  idsFaltandoParaDimensoes,
  idsPaisParaResolver,
  maisPesadoDaFamilia,
  medidasEfetivasParaMapa,
  paisCobertos,
  precisaDoPaiNoRollup,
  produtoParaDimensoesArmazenado,
  projetarMedidas,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type ProdutoParaDimensoes,
} from './dimensoesKit';
import { KIT_PESO_BRUTO_FALLBACK_KG, KIT_PESO_LIQUIDO_FALLBACK_KG } from './precoCalculo';
import { pesoPedido } from './volumePadrao';

function medidas(over: Partial<ProdutoMedidas> = {}): ProdutoMedidas {
  return {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ...over,
  };
}

const comp = (quantidade = 1): ComponentesKit[string] => ({
  quantidade,
  limitarEstoque: true,
  timestamp: null,
});

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(Object.entries(entries).map(([id, q]) => [id, comp(q)]));

describe('dimensoesDoKit — nothing to derive', () => {
  it('returns all nulls for an absent or empty component map', () => {
    for (const componentes of [null, undefined, {} as ComponentesKit]) {
      expect(dimensoesDoKit(componentes, {})).toEqual({
        pesoBrutoKg: null,
        pesoLiquidoKg: null,
        alturaCm: null,
        larguraCm: null,
        profundidadeCm: null,
      });
    }
  });

  it('leaves the BOX null when no component resolves one, rather than storing DIMENSOES_PADRAO', () => {
    // A fabricated 10x10x11 would read back as a real measurement and be trusted
    // by the freight quote. The weight half still computes, via its fallbacks.
    const r = dimensoesDoKit(kit({ c1: 1 }), { c1: medidas({ pesoBrutoKg: 2 }) });
    expect(r.alturaCm).toBeNull();
    expect(r.larguraCm).toBeNull();
    expect(r.profundidadeCm).toBeNull();
    expect(r.pesoBrutoKg).toBe(2);
    // Guard against the default silently leaking through some other path.
    expect([r.alturaCm, r.larguraCm, r.profundidadeCm]).not.toEqual([
      DIMENSOES_PADRAO.altura,
      DIMENSOES_PADRAO.largura,
      DIMENSOES_PADRAO.comprimento,
    ]);
  });
});

describe('dimensoesDoKit — weight', () => {
  it('sums peso x quantidade over the components', () => {
    const r = dimensoesDoKit(kit({ c1: 2, c2: 1 }), {
      c1: medidas({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 }),
      c2: medidas({ pesoBrutoKg: 1, pesoLiquidoKg: 0.9 }),
    });
    expect(r.pesoBrutoKg).toBe(2);
    expect(r.pesoLiquidoKg).toBe(1.7);
  });

  it('falls back to the parent weight for a component that has none', () => {
    const r = dimensoesDoKit(kit({ filho: 1 }), {
      filho: medidas({ paiId: 'pai' }),
      pai: medidas({ pesoBrutoKg: 3, pesoLiquidoKg: 2.5 }),
    });
    expect(r.pesoBrutoKg).toBe(3);
    expect(r.pesoLiquidoKg).toBe(2.5);
  });

  it('uses the crude per-component defaults when nothing resolves', () => {
    const r = dimensoesDoKit(kit({ c1: 2 }), { c1: medidas() });
    expect(r.pesoBrutoKg).toBe(KIT_PESO_BRUTO_FALLBACK_KG * 2);
    expect(r.pesoLiquidoKg).toBe(KIT_PESO_LIQUIDO_FALLBACK_KG * 2);
  });

  it('treats a stored 0 as a real own weight, not as missing', () => {
    // `resolveComponentPeso`'s rule, and it differs from `pesoPedido`'s.
    const r = dimensoesDoKit(kit({ filho: 1 }), {
      filho: medidas({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'pai' }),
      pai: medidas({ pesoBrutoKg: 9, pesoLiquidoKg: 9 }),
    });
    expect(r.pesoBrutoKg).toBe(0);
  });
});

describe('dimensoesDoKit — box', () => {
  it('boxes the components without the packing allowance', () => {
    const componentes = kit({ c1: 1, c2: 1 });
    const mapa = {
      c1: medidas({ alturaCm: 2, larguraCm: 20, profundidadeCm: 30 }),
      c2: medidas({ alturaCm: 1, larguraCm: 15, profundidadeCm: 20 }),
    };
    const r = dimensoesDoKit(componentes, mapa);
    const esperado = estimarDimensoes(
      [
        { produtoUid: 'c1', quantidade: 1 },
        { produtoUid: 'c2', quantidade: 1 },
      ],
      mapa,
      { fatorOcupacao: 1 },
    );
    expect([r.alturaCm, r.larguraCm, r.profundidadeCm]).toEqual([
      esperado.dimensoes.altura,
      esperado.dimensoes.largura,
      esperado.dimensoes.comprimento,
    ]);
  });

  it('maps the wire comprimento onto produto.profundidadeCm', () => {
    // The axis rename is the easiest thing to get backwards in this area.
    const mapa = { c1: medidas({ alturaCm: 2, larguraCm: 8, profundidadeCm: 40 }) };
    const r = dimensoesDoKit(kit({ c1: 1 }), mapa);
    const esperado = estimarDimensoes([{ produtoUid: 'c1', quantidade: 1 }], mapa, {
      fatorOcupacao: 1,
    });
    expect(r.profundidadeCm).toBe(esperado.dimensoes.comprimento);
    expect(r.alturaCm).toBe(esperado.dimensoes.altura);
  });

  it('falls back to the parent box for a component with no dimensions of its own', () => {
    const r = dimensoesDoKit(kit({ filho: 1 }), {
      filho: medidas({ pesoBrutoKg: 1, paiId: 'pai' }),
      pai: medidas({ alturaCm: 3, larguraCm: 20, profundidadeCm: 25 }),
    });
    expect(r.alturaCm).not.toBeNull();
    expect(r.larguraCm).not.toBeNull();
    expect(r.profundidadeCm).not.toBeNull();
  });

  it('grows with quantidade', () => {
    const mapa = { c1: medidas({ alturaCm: 10, larguraCm: 10, profundidadeCm: 10 }) };
    const um = dimensoesDoKit(kit({ c1: 1 }), mapa);
    const muitos = dimensoesDoKit(kit({ c1: 12 }), mapa);
    const vol = (d: typeof um) => d.alturaCm! * d.larguraCm! * d.profundidadeCm!;
    expect(vol(muitos)).toBeGreaterThan(vol(um));
  });
});

describe('CAMPOS_DIMENSOES_KIT', () => {
  it('names exactly the keys dimensoesDoKit produces', () => {
    // Mutating the RESULT rather than iterating the constant, so a field added
    // to `DimensoesKit` and forgotten here fails instead of passing vacuously.
    const produzidos = Object.keys(dimensoesDoKit(kit({ c1: 1 }), { c1: medidas() })).sort();
    expect([...CAMPOS_DIMENSOES_KIT].sort()).toEqual(produzidos);
  });
});

describe('projetarMedidas', () => {
  it('keeps the five finite values and the paiId, and nothing else', () => {
    expect(
      projetarMedidas({
        pesoBrutoKg: 1.5,
        pesoLiquidoKg: 1.2,
        alturaCm: 10,
        larguraCm: 20,
        profundidadeCm: 30,
        paiId: 'pai1',
        nome: 'x',
      }),
    ).toEqual({
      pesoBrutoKg: 1.5,
      pesoLiquidoKg: 1.2,
      alturaCm: 10,
      larguraCm: 20,
      profundidadeCm: 30,
      paiId: 'pai1',
    });
  });

  it('reads anything that is not a finite number as null', () => {
    expect(
      projetarMedidas({
        pesoBrutoKg: null,
        alturaCm: NaN,
        larguraCm: 'x',
        profundidadeCm: Infinity,
      }),
    ).toEqual({
      pesoBrutoKg: null,
      pesoLiquidoKg: null,
      alturaCm: null,
      larguraCm: null,
      profundidadeCm: null,
      paiId: null,
    });
    expect(projetarMedidas(undefined)).toEqual(projetarMedidas({}));
  });

  it('⚠️ NEAR-MISS: a stored 0 is a real value, not a missing one', () => {
    const m = projetarMedidas({ pesoBrutoKg: 0, alturaCm: 0 });
    expect(m.pesoBrutoKg).toBe(0);
    expect(m.alturaCm).toBe(0);
  });
});

describe('precisaDoPaiNoRollup', () => {
  const completo = medidas({
    pesoBrutoKg: 1,
    pesoLiquidoKg: 0.9,
    alturaCm: 5,
    larguraCm: 10,
    profundidadeCm: 10,
  });

  it('is false for a produto carrying both weights and a full box', () => {
    expect(precisaDoPaiNoRollup(completo)).toBe(false);
  });

  it('keeps a stored 0 weight as its own (near miss of a null weight)', () => {
    expect(precisaDoPaiNoRollup({ ...completo, pesoBrutoKg: 0 })).toBe(false);
    expect(precisaDoPaiNoRollup({ ...completo, pesoBrutoKg: null })).toBe(true);
    expect(precisaDoPaiNoRollup({ ...completo, pesoLiquidoKg: null })).toBe(true);
  });

  it('needs the parent when ANY box axis is missing or non-positive', () => {
    expect(precisaDoPaiNoRollup({ ...completo, alturaCm: null })).toBe(true);
    expect(precisaDoPaiNoRollup({ ...completo, larguraCm: 0 })).toBe(true);
    expect(precisaDoPaiNoRollup({ ...completo, profundidadeCm: -1 })).toBe(true);
  });
});

describe('idsPaisParaResolver', () => {
  it('lists the parent of a variation that lacks its box, once', () => {
    const semCaixa = medidas({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'pai' });
    expect(idsPaisParaResolver(['a', 'b'], { a: semCaixa, b: semCaixa })).toEqual(['pai']);
  });

  it('skips a self-sufficient variation, a parent-less produto, a missing and an unloaded id', () => {
    const completo = medidas({
      pesoBrutoKg: 1,
      pesoLiquidoKg: 1,
      alturaCm: 1,
      larguraCm: 1,
      profundidadeCm: 1,
      paiId: 'pai',
    });
    expect(
      idsPaisParaResolver(['ok', 'raiz', 'ausente', 'naoLido'], {
        ok: completo,
        raiz: medidas(),
        ausente: null,
      }),
    ).toEqual([]);
  });
});

describe('componentesCobertos', () => {
  it('counts an id mapped to null (read, does not exist) as covered', () => {
    expect(componentesCobertos(kit({ c1: 1 }), { c1: null })).toBe(true);
  });

  it('refuses an id absent from the map (never loaded)', () => {
    expect(componentesCobertos(kit({ c1: 1, c2: 1 }), { c1: medidas() })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                        on-demand reader (#2358)                            */
/* -------------------------------------------------------------------------- */

function prod(over: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes {
  return { ...medidas(), ehKit: false, componentesKit: null, ...over };
}

const caixa = (a: number, l: number, p: number) => ({
  alturaCm: a,
  larguraCm: l,
  profundidadeCm: p,
});

/** A kit whose STORED five fields are deliberately wrong — nothing may read them. */
const ERRADO = { pesoBrutoKg: 99, pesoLiquidoKg: 98, ...caixa(97, 96, 95) };

/** The five values of a medidas-shaped object — no `paiId`, no kit fields. */
function soDimensoes(m: ProdutoMedidas) {
  return {
    pesoBrutoKg: m.pesoBrutoKg,
    pesoLiquidoKg: m.pesoLiquidoKg,
    alturaCm: m.alturaCm,
    larguraCm: m.larguraCm,
    profundidadeCm: m.profundidadeCm,
  };
}

describe('temComposicaoDeKit', () => {
  it('is a kit: ehKit with a valid recipe, or a variation (paiId) with one', () => {
    expect(temComposicaoDeKit(prod({ ehKit: true, componentesKit: kit({ c: 1 }) }))).toBe(true);
    // A kit-variation child: recipe, `ehKit` never written.
    expect(temComposicaoDeKit(prod({ paiId: 'k', componentesKit: kit({ c: 1 }) }))).toBe(true);
  });

  it('is NOT a kit: a parent-less non-kit with a stale recipe (near miss of the paiId arm)', () => {
    expect(temComposicaoDeKit(prod({ componentesKit: kit({ c: 1 }) }))).toBe(false);
  });

  it('is NOT a kit: ehKit with no valid component (owner decision 4)', () => {
    for (const componentesKit of [null, {} as ComponentesKit]) {
      expect(temComposicaoDeKit(prod({ ehKit: true, componentesKit }))).toBe(false);
    }
    const lixo = { c: { quantidade: 0 }, d: { quantidade: Number.NaN }, e: null };
    expect(
      temComposicaoDeKit(prod({ ehKit: true, componentesKit: lixo as unknown as ComponentesKit })),
    ).toBe(false);
    expect(temComposicaoDeKit(null)).toBe(false);
  });
});

describe('componentesValidosDoKit', () => {
  it('drops malformed entries and non-positive or non-finite quantities, keeps the rest in order', () => {
    const misto = {
      a: comp(2),
      b: null,
      c: { quantidade: 'x' },
      d: { quantidade: Number.POSITIVE_INFINITY },
      e: comp(0),
      f: comp(1),
    } as unknown as ComponentesKit;
    expect(componentesValidosDoKit(misto).map(([id]) => id)).toEqual(['a', 'f']);
    expect(componentesValidosDoKit('lixo' as unknown as ComponentesKit)).toEqual([]);
  });
});

describe('dimensoesEfetivas — parity with dimensoesDoKit', () => {
  // The acceptance: for the same components, the on-demand value is EXACTLY what
  // `dimensoesDoKit` computed (and the deleted stored rollup used to store).
  const casos: Array<[string, ComponentesKit, Record<string, ProdutoMedidas | null>]> = [
    [
      'two boxed components',
      kit({ c1: 2, c2: 1 }),
      {
        c1: medidas({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4, ...caixa(2, 20, 30) }),
        c2: medidas({ pesoBrutoKg: 1, pesoLiquidoKg: 0.9, ...caixa(1, 15, 20) }),
      },
    ],
    [
      'parent weight and box fallback',
      kit({ filho: 3 }),
      {
        filho: medidas({ paiId: 'pai' }),
        pai: medidas({ pesoBrutoKg: 3, pesoLiquidoKg: 2.5, ...caixa(3, 20, 25) }),
      },
    ],
    [
      'a missing component (null) takes the crude fallback',
      kit({ c1: 2, sumiu: 1 }),
      { c1: medidas({ pesoBrutoKg: 0.2, ...caixa(5, 10, 10) }), sumiu: null },
    ],
    [
      'a stored 0 weight stays its own',
      kit({ filho: 1 }),
      {
        filho: medidas({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'pai' }),
        pai: medidas({ pesoBrutoKg: 9, pesoLiquidoKg: 9, ...caixa(1, 1, 1) }),
      },
    ],
    ['no box anywhere', kit({ c1: 1 }), { c1: medidas({ pesoBrutoKg: 2 }) }],
  ];

  for (const [nome, componentes, mapa] of casos) {
    it(nome, () => {
      const kitMapa: Record<string, ProdutoParaDimensoes | null> = {
        k: prod({ ehKit: true, componentesKit: componentes, ...ERRADO }),
      };
      for (const [id, m] of Object.entries(mapa)) kitMapa[id] = m === null ? null : prod(m);
      const r = dimensoesEfetivas('k', kitMapa);
      expect(r).toEqual({ origem: 'kit', dimensoes: dimensoesDoKit(componentes, mapa) });
    });
  }
});

describe('dimensoesEfetivas — what is a kit, and what is not', () => {
  it('⭐ ignores a kit’s WRONG stored weight and box', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ c: 2 }), ...ERRADO }),
      c: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 0.8, ...caixa(10, 10, 10) }),
    });
    expect(r.origem).toBe('kit');
    if (r.origem !== 'kit') return;
    expect(r.dimensoes.pesoBrutoKg).toBe(2);
    expect(r.dimensoes.pesoLiquidoKg).toBe(1.6);
    expect(r.dimensoes.alturaCm).not.toBe(ERRADO.alturaCm);
  });

  it('near miss: a non-kit returns EXACTLY its stored values, without the parent fallback', () => {
    const r = dimensoesEfetivas('v', {
      v: prod({ pesoBrutoKg: null, pesoLiquidoKg: 0.5, paiId: 'pai' }),
      pai: prod({ pesoBrutoKg: 7, ...caixa(1, 2, 3) }),
    });
    expect(r).toEqual({
      origem: 'proprio',
      dimensoes: {
        pesoBrutoKg: null,
        pesoLiquidoKg: 0.5,
        alturaCm: null,
        larguraCm: null,
        profundidadeCm: null,
      },
    });
  });

  it('near miss: an EMPTY kit keeps its stored values (owner decision 4)', () => {
    const r = dimensoesEfetivas('k', { k: prod({ ehKit: true, componentesKit: {}, ...ERRADO }) });
    expect(r).toEqual({ origem: 'proprio', dimensoes: soDimensoes(prod(ERRADO)) });
  });

  it('a kit-variation child (paiId, no ehKit) is computed from its own recipe', () => {
    const r = dimensoesEfetivas('filho', {
      filho: prod({ paiId: 'kitPai', componentesKit: kit({ c: 1 }), ...ERRADO }),
      c: prod({ pesoBrutoKg: 0.4, pesoLiquidoKg: 0.3, ...caixa(5, 10, 12) }),
    });
    expect(r.origem).toBe('kit');
  });

  it('skips a malformed entry instead of returning NaN', () => {
    const componentesKit = {
      c: comp(2),
      ruim: { quantidade: 'dois', limitarEstoque: true, timestamp: null },
    } as unknown as ComponentesKit;
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit }),
      c: prod({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.5 }),
    });
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(1);
  });
});

describe('dimensoesEfetivas — never a fabricated number', () => {
  it('a component ABSENT from the map → naoCarregado, naming it', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ c1: 1, c2: 1 }) }),
      c1: prod({ pesoBrutoKg: 1 }),
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'naoCarregado', ids: ['c2'] });
  });

  it('near miss: a component mapped to null (read, does not exist) takes the 0.3/0.25 fallback', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ c: 2 }) }),
      c: null,
    });
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(KIT_PESO_BRUTO_FALLBACK_KG * 2);
    expect(r.origem === 'kit' && r.dimensoes.pesoLiquidoKg).toBe(KIT_PESO_LIQUIDO_FALLBACK_KG * 2);
  });

  it('⭐ a component that needs its parent, with the parent NOT loaded → naoCarregado', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ v: 1 }) }),
      v: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'pai' }), // no box → needs the parent
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'naoCarregado', ids: ['pai'] });
  });

  it('near miss: a self-sufficient variation computes with its parent unloaded', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ v: 1 }) }),
      v: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(5, 10, 12), paiId: 'pai' }),
    });
    expect(r.origem).toBe('kit');
  });

  it('a root that is absent or does not exist → naoCarregado', () => {
    expect(dimensoesEfetivas('x', {})).toEqual({
      origem: 'recusado',
      motivo: 'naoCarregado',
      ids: ['x'],
    });
    expect(dimensoesEfetivas('x', { x: null })).toEqual({
      origem: 'recusado',
      motivo: 'naoCarregado',
      ids: ['x'],
    });
  });
});

describe('ids that collide with Object.prototype', () => {
  // Firestore ids are free text: nothing stops a produto from being called
  // `constructor` or `toString`. On a plain `{}` map, `'constructor' in m` is
  // true and `m.toString` is a function — an absent component would read as
  // loaded and the kit would come out `kit` instead of `naoCarregado`.
  const ids = ['constructor', 'toString', 'hasOwnProperty', 'valueOf'];

  it.each(ids)('a component named %s that is NOT loaded → naoCarregado', (id) => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ [id]: 1 }) }),
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'naoCarregado', ids: [id] });
    expect(componentesCobertos(kit({ [id]: 1 }), {})).toBe(false);
  });

  it.each(ids)(
    'a root named %s that is NOT loaded → naoCarregado, and the loader asks for it',
    (id) => {
      expect(dimensoesEfetivas(id, {})).toEqual({
        origem: 'recusado',
        motivo: 'naoCarregado',
        ids: [id],
      });
      expect(idsFaltandoParaDimensoes([id], {})).toEqual([id]);
    },
  );

  it('near miss: a component named constructor that IS loaded computes from its own values', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ constructor: 2 }) }),
      constructor: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 0.8, ...caixa(4, 10, 15) }),
    });
    expect(r.origem).toBe('kit');
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(2);
    expect(r.origem === 'kit' && r.dimensoes.pesoLiquidoKg).toBe(1.6);
  });

  it('a component’s parent named toString that is NOT loaded → naoCarregado, naming it', () => {
    const r = dimensoesEfetivas('k', {
      k: prod({ ehKit: true, componentesKit: kit({ v: 1 }) }),
      v: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'toString' }),
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'naoCarregado', ids: ['toString'] });
  });

  it('medidasEfetivasParaMapa hands back maps with no prototype to collide with', () => {
    const { medidas: m, recusas } = medidasEfetivasParaMapa({ a: prod() });
    expect('constructor' in m).toBe(false);
    expect('toString' in recusas).toBe(false);
  });
});

describe('dimensoesEfetivas — nested kits', () => {
  const folha = prod({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4, ...caixa(4, 10, 15) });

  it('computes a sub-kit first and ignores its stored values', () => {
    const mapa = {
      A: prod({ ehKit: true, componentesKit: kit({ B: 2 }), ...ERRADO }),
      B: prod({ ehKit: true, componentesKit: kit({ c: 3 }), ...ERRADO, paiId: 'paiDeB' }),
      c: folha,
    };
    const b = dimensoesEfetivas('B', mapa);
    const a = dimensoesEfetivas('A', mapa);
    expect(b.origem).toBe('kit');
    expect(a.origem).toBe('kit');
    if (a.origem !== 'kit' || b.origem !== 'kit') return;
    expect(b.dimensoes.pesoBrutoKg).toBe(1.5);
    expect(a.dimensoes.pesoBrutoKg).toBe(3);
    // A's box is the box of two B's, B entering with its COMPUTED box and no parent.
    expect(a.dimensoes).toEqual(
      dimensoesDoKit(kit({ B: 2 }), { B: { ...b.dimensoes, paiId: null } }),
    );
  });

  it('a sub-kit’s missing component surfaces in the root’s naoCarregado', () => {
    const r = dimensoesEfetivas('A', {
      A: prod({ ehKit: true, componentesKit: kit({ B: 1, x: 1 }) }),
      B: prod({ ehKit: true, componentesKit: kit({ y: 1 }) }),
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'naoCarregado', ids: ['y', 'x'] });
  });

  it('refuses a cycle, direct or through a sub-kit', () => {
    expect(
      dimensoesEfetivas('A', { A: prod({ ehKit: true, componentesKit: kit({ A: 1 }) }) }),
    ).toEqual({
      origem: 'recusado',
      motivo: 'ciclo',
      ids: ['A', 'A'],
    });
    const r = dimensoesEfetivas('A', {
      A: prod({ ehKit: true, componentesKit: kit({ B: 1 }) }),
      B: prod({ ehKit: true, componentesKit: kit({ A: 1 }) }),
    });
    expect(r).toEqual({ origem: 'recusado', motivo: 'ciclo', ids: ['A', 'B', 'A'] });
  });

  it(`nests to PROFUNDIDADE_MAX_KIT (${PROFUNDIDADE_MAX_KIT}) levels below the root, refuses one more`, () => {
    const cadeia = (niveis: number) => {
      const mapa: Record<string, ProdutoParaDimensoes> = { folha };
      for (let i = 0; i <= niveis; i++) {
        const filho = i === niveis ? 'folha' : `K${i + 1}`;
        mapa[`K${i}`] = prod({ ehKit: true, componentesKit: kit({ [filho]: 1 }) });
      }
      return mapa;
    };
    expect(dimensoesEfetivas('K0', cadeia(PROFUNDIDADE_MAX_KIT)).origem).toBe('kit');
    const fundo = dimensoesEfetivas('K0', cadeia(PROFUNDIDADE_MAX_KIT + 1));
    expect(fundo.origem === 'recusado' && fundo.motivo).toBe('profundidade');
  });
});

describe('dimensoesEfetivas — exigirCaixa', () => {
  const semCaixa = {
    k: prod({ ehKit: true, componentesKit: kit({ c1: 1, c2: 2 }), ...ERRADO }),
    c1: prod({ pesoBrutoKg: 1 }),
    c2: null,
  };

  it('a kit with no derivable box is refused semCaixa, naming its components — never its stored box', () => {
    expect(dimensoesEfetivas('k', semCaixa, { exigirCaixa: true })).toEqual({
      origem: 'recusado',
      motivo: 'semCaixa',
      ids: ['c1', 'c2'],
    });
  });

  it('near miss: without exigirCaixa the same kit computes with a null box', () => {
    const r = dimensoesEfetivas('k', semCaixa);
    expect(r.origem === 'kit' && [r.dimensoes.alturaCm, r.dimensoes.pesoBrutoKg]).toEqual([
      null,
      1 + KIT_PESO_BRUTO_FALLBACK_KG * 2,
    ]);
  });

  it('never refuses a non-kit — its consumer owns that rule', () => {
    expect(
      dimensoesEfetivas('p', { p: prod({ pesoBrutoKg: 1 }) }, { exigirCaixa: true }).origem,
    ).toBe('proprio');
  });
});

describe('idsFaltandoParaDimensoes — the loaders loop on it', () => {
  /** Simulates a loader: read what is asked, ask again, until nothing is. */
  function carregar(banco: Record<string, ProdutoParaDimensoes>, raizes: string[]) {
    const mapa: Record<string, ProdutoParaDimensoes | null> = {};
    const ondas: string[][] = [];
    for (let i = 0; i < 20; i++) {
      const ids = idsFaltandoParaDimensoes(raizes, mapa);
      if (ids.length === 0) return { mapa, ondas };
      ondas.push(ids);
      for (const id of ids) mapa[id] = banco[id] ?? null;
    }
    throw new Error('não convergiu');
  }

  it('roots → components → their parents, then nothing', () => {
    const { mapa, ondas } = carregar(
      {
        k: prod({ ehKit: true, componentesKit: kit({ v: 1, c: 1 }) }),
        v: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'pai' }),
        c: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(1, 1, 1) }),
        pai: prod(caixa(2, 3, 4)),
      },
      ['k'],
    );
    expect(ondas).toEqual([['k'], ['v', 'c'], ['pai']]);
    expect(dimensoesEfetivas('k', mapa).origem).toBe('kit');
  });

  it('follows sub-kits, and a missing doc ends as null rather than looping', () => {
    const { mapa, ondas } = carregar(
      {
        A: prod({ ehKit: true, componentesKit: kit({ B: 1 }) }),
        B: prod({ ehKit: true, componentesKit: kit({ fantasma: 1 }) }),
      },
      ['A'],
    );
    expect(ondas).toEqual([['A'], ['B'], ['fantasma']]);
    expect(mapa.fantasma).toBeNull();
  });

  it('a NON-kit root’s parent under the PEDIDO rule only — weight or box', () => {
    const banco = {
      zeros: prod({ pesoBrutoKg: 0, pesoLiquidoKg: 0, ...caixa(1, 1, 1), paiId: 'p1' }), // no weight
      semCaixa: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'p2' }), // no box
      // Near miss: lacks ONLY its net weight. The kit-component rule
      // (`precisaDoPaiNoRollup`) would want the parent; nothing reads a non-kit
      // root's parent under it (the reader answers `proprio`, and `pesoPedido`
      // takes the gross weight), so the parent must cost no wave.
      soBruto: prod({ pesoBrutoKg: 1, pesoLiquidoKg: null, ...caixa(1, 1, 1), paiId: 'p3' }),
      ok: prod({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(1, 1, 1), paiId: 'p4' }),
      p1: prod(),
      p2: prod(),
      p3: prod(),
      p4: prod(),
    };
    const { ondas } = carregar(banco, ['zeros', 'semCaixa', 'soBruto', 'ok']);
    expect(ondas).toEqual([
      ['zeros', 'semCaixa', 'soBruto', 'ok'],
      ['p1', 'p2'],
    ]);
  });

  it('near miss: a kit COMPONENT lacking only its net weight still loads its parent', () => {
    const { mapa, ondas } = carregar(
      {
        k: prod({ ehKit: true, componentesKit: kit({ v: 1 }) }),
        v: prod({ pesoBrutoKg: 1, pesoLiquidoKg: null, ...caixa(1, 1, 1), paiId: 'pai' }),
        pai: prod({ pesoBrutoKg: 2, pesoLiquidoKg: 2 }),
      },
      ['k'],
    );
    expect(ondas).toEqual([['k'], ['v'], ['pai']]);
    expect(dimensoesEfetivas('k', mapa).origem).toBe('kit');
  });

  it('a kit root never asks for its parent; a root’s KIT parent gets its components loaded', () => {
    const { ondas } = carregar(
      {
        filho: prod({ paiId: 'kitPai', componentesKit: kit({ c: 1 }) }),
        v: prod({ paiId: 'kitPai' }),
        kitPai: prod({ ehKit: true, componentesKit: kit({ d: 1 }) }),
        c: prod(caixa(1, 1, 1)),
        d: prod(caixa(1, 1, 1)),
      },
      ['filho'],
    );
    expect(ondas).toEqual([['filho'], ['c']]);
    const viaVariacao = carregar(
      {
        v: prod({ paiId: 'kitPai' }),
        kitPai: prod({ ehKit: true, componentesKit: kit({ d: 1 }) }),
        d: prod(caixa(1, 1, 1)),
      },
      ['v'],
    );
    expect(viaVariacao.ondas).toEqual([['v'], ['kitPai'], ['d']]);
  });
});

describe('medidasEfetivasParaMapa', () => {
  it('⭐ a kit entry carries its COMPUTED values and paiId:null', () => {
    const { medidas: m, recusas } = medidasEfetivasParaMapa({
      filho: prod({ paiId: 'kitPai', componentesKit: kit({ c: 2 }), ...ERRADO }),
      kitPai: prod({ ehKit: true, componentesKit: null, ...ERRADO }),
      c: prod({ pesoBrutoKg: 0, pesoLiquidoKg: 0, ...caixa(5, 10, 12) }),
    });
    expect(recusas).toEqual({});
    expect(m.filho?.paiId).toBeNull();
    expect(m.filho?.pesoBrutoKg).toBe(0);
    // Why paiId:null matters — the computed weight is 0, so with the paiId kept
    // `pesoPedido` would fall back to the kit parent's stale stored 99.
    expect(pesoPedido([{ produtoUid: 'filho', quantidade: 1 }], m)).toBe(1); // 0 → 1 kg floor
    expect(
      pesoPedido([{ produtoUid: 'filho', quantidade: 1 }], {
        ...m,
        filho: { ...m.filho!, paiId: 'kitPai' },
      }),
    ).toBe(99);
  });

  it('near miss: a NON-kit variation keeps its paiId and still falls back to its parent', () => {
    const { medidas: m } = medidasEfetivasParaMapa({
      v: prod({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'pai' }),
      pai: prod({ pesoBrutoKg: 2 }),
    });
    expect(m.v?.paiId).toBe('pai');
    expect(pesoPedido([{ produtoUid: 'v', quantidade: 1 }], m)).toBe(2);
  });

  it('a refused kit reads all-null (never its stored copy) and is reported', () => {
    const { medidas: m, recusas } = medidasEfetivasParaMapa({
      k: prod({ ehKit: true, componentesKit: kit({ ausente: 1 }), ...ERRADO }),
      nada: null,
    });
    expect(m.k).toEqual({ ...soDimensoes(prod()), paiId: null });
    expect(m.nada).toBeNull();
    expect(recusas).toEqual({
      k: { origem: 'recusado', motivo: 'naoCarregado', ids: ['ausente'] },
    });
  });

  it('a kit with no box keeps a null box (the estimator warns), not a semCaixa refusal', () => {
    const { medidas: m, recusas } = medidasEfetivasParaMapa({
      k: prod({ ehKit: true, componentesKit: kit({ c: 1 }), ...ERRADO }),
      c: prod({ pesoBrutoKg: 1 }),
    });
    expect(recusas).toEqual({});
    expect(m.k?.alturaCm).toBeNull();
    expect(m.k?.pesoBrutoKg).toBe(1);
  });
});

describe('maisPesadoDaFamilia', () => {
  const membro = (d: Partial<ProdutoMedidas>, origem: 'kit' | 'proprio' = 'kit') =>
    ({ origem, dimensoes: soDimensoes(medidas(d)) }) as DimensoesEfetivas;

  it('the heaviest weights and the largest-volume box — the envelope of every member', () => {
    const r = maisPesadoDaFamilia([
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 0.9, ...caixa(10, 10, 10) }),
      membro({ pesoBrutoKg: 2, pesoLiquidoKg: 0.5, ...caixa(5, 5, 5) }),
    ]);
    expect(r).toEqual({
      origem: 'kit',
      dimensoes: { pesoBrutoKg: 2, pesoLiquidoKg: 0.9, ...caixa(10, 10, 10) },
    });
  });

  it('near miss: the larger-VOLUME box is not the envelope when another member is longer', () => {
    // A 60×10×10 member (6,000 cm³) against a 30×30×15 one (13,500 cm³): the
    // family must declare the 60 cm side, never the bigger-volume 30×30×15.
    const r = maisPesadoDaFamilia([
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(10, 10, 60) }),
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(15, 30, 30) }),
    ]);
    expect(r?.origem).toBe('kit');
    const d = r?.origem !== 'recusado' ? r?.dimensoes : null;
    const lados = [d?.alturaCm, d?.larguraCm, d?.profundidadeCm].sort(
      (x, y) => (y ?? 0) - (x ?? 0),
    );
    expect(lados).toEqual([60, 30, 15]);
    // Oriented as the largest-volume member (15 tall): its longest field grows.
    expect(d).toMatchObject({ alturaCm: 15, larguraCm: 60, profundidadeCm: 30 });
  });

  it('a family of one keeps its box exactly, orientation included', () => {
    const r = maisPesadoDaFamilia([
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(30, 10, 20) }),
    ]);
    expect(r?.origem !== 'recusado' && r?.dimensoes).toMatchObject(caixa(30, 10, 20));
  });

  it('a member without a box does not erase the others’ box', () => {
    const r = maisPesadoDaFamilia([
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 1 }),
      membro({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.5, ...caixa(1, 2, 3) }),
    ]);
    expect(r?.origem !== 'recusado' && r?.dimensoes.alturaCm).toBe(1);
  });

  it('any refused member refuses the family, merging same-motivo ids', () => {
    const r = maisPesadoDaFamilia([
      membro({ pesoBrutoKg: 1, pesoLiquidoKg: 1 }),
      { origem: 'recusado', motivo: 'semCaixa', ids: ['a'] },
      { origem: 'recusado', motivo: 'ciclo', ids: ['z'] },
      { origem: 'recusado', motivo: 'semCaixa', ids: ['b', 'a'] },
    ]);
    expect(r).toEqual({ origem: 'recusado', motivo: 'semCaixa', ids: ['a', 'b'] });
  });

  it('proprio-only families stay proprio; no members → null', () => {
    expect(maisPesadoDaFamilia([membro({ pesoBrutoKg: 1 }, 'proprio')])?.origem).toBe('proprio');
    expect(maisPesadoDaFamilia([])).toBeNull();
  });
});

describe('paisCobertos', () => {
  it('refuses a component that needs its parent while the parent is unloaded', () => {
    const v = medidas({ pesoBrutoKg: 1, pesoLiquidoKg: 1, paiId: 'pai' });
    expect(paisCobertos(kit({ v: 1 }), { v })).toBe(false);
    expect(paisCobertos(kit({ v: 1 }), { v, pai: null })).toBe(true);
  });

  it('near miss: a self-sufficient component, a null and an absent one need no parent', () => {
    const ok = medidas({ pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa(1, 1, 1), paiId: 'pai' });
    expect(paisCobertos(kit({ ok: 1, nulo: 1, ausente: 1 }), { ok, nulo: null })).toBe(true);
  });
});

describe('produtoParaDimensoesArmazenado', () => {
  it('reads exactly CAMPOS_PRODUTO_PARA_DIMENSOES, tolerantly', () => {
    const p = produtoParaDimensoesArmazenado({
      nome: 'ignorado',
      pesoBrutoKg: '1',
      pesoLiquidoKg: 0.5,
      alturaCm: Number.NaN,
      larguraCm: 2,
      profundidadeCm: 3,
      paiId: 'produtos/pai',
      ehKit: 'true',
      componentesKit: kit({ c: 1 }),
    });
    expect(p).toEqual({
      pesoBrutoKg: null,
      pesoLiquidoKg: 0.5,
      alturaCm: null,
      larguraCm: 2,
      profundidadeCm: 3,
      paiId: 'pai',
      ehKit: false,
      componentesKit: kit({ c: 1 }),
    });
    expect(Object.keys(p).sort()).toEqual([...CAMPOS_PRODUTO_PARA_DIMENSOES].sort());
    expect(produtoParaDimensoesArmazenado({ componentesKit: [] }).componentesKit).toBeNull();
    expect(produtoParaDimensoesArmazenado(undefined).ehKit).toBe(false);
  });
});

describe('faltasDoPacote', () => {
  const caixa = { alturaCm: 10, larguraCm: 10, profundidadeCm: 10 };
  const cheio = { pesoBrutoKg: 1, pesoLiquidoKg: 1, ...caixa };
  const nada = { semPeso: [], semMedidas: [], semCalculo: null };
  const p = (over: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes => ({
    ...medidas(over),
    ehKit: false,
    componentesKit: null,
    ...over,
  });
  const k = (ids: readonly string[], over: Partial<ProdutoParaDimensoes> = {}) =>
    p({ ehKit: true, componentesKit: kit(Object.fromEntries(ids.map((id) => [id, 1]))), ...over });

  it('an ordinary produto: its own weight and its whole box', () => {
    expect(faltasDoPacote('a', { a: p(cheio) })).toEqual(nada);
    expect(faltasDoPacote('a', { a: p() })).toEqual({
      ...{ semPeso: ['a'], semMedidas: ['a'], semCalculo: null },
    });
    // A net weight is a weight; a zero is none, and neither is a box without one side.
    expect(faltasDoPacote('a', { a: p({ pesoLiquidoKg: 1, ...caixa }) })).toEqual(nada);
    const zero = { ...cheio, pesoBrutoKg: 0, pesoLiquidoKg: 0, larguraCm: null };
    expect(faltasDoPacote('a', { a: p(zero) })).toMatchObject({
      ...{ semPeso: ['a'], semMedidas: ['a'] },
    });
  });

  it('a variation takes what it lacks from its parent, and only that', () => {
    const raiz = p(cheio);
    expect(faltasDoPacote('a', { a: p({ paiId: 'raiz' }), raiz })).toEqual(nada);
    const semCaixa = p({ paiId: 'raiz', pesoBrutoKg: 2 });
    expect(faltasDoPacote('a', { a: semCaixa, raiz })).toEqual(nada);
    expect(faltasDoPacote('a', { a: semCaixa, raiz: p() })).toMatchObject({
      ...{ semPeso: [], semMedidas: ['a'] },
    });
    // Two halves of a box are not a box.
    const meia = p({ paiId: 'raiz', pesoBrutoKg: 2, alturaCm: 1 });
    const outraMeia = p({ larguraCm: 1, profundidadeCm: 1 });
    expect(faltasDoPacote('a', { a: meia, raiz: outraMeia })?.semMedidas).toEqual(['a']);
    // Neither has one: the variation is named, and not its parent.
    expect(faltasDoPacote('a', { a: p({ paiId: 'raiz' }), raiz: p() })).toMatchObject({
      ...{ semPeso: ['a'], semMedidas: ['a'] },
    });
    // Its parent was read, and is not there.
    expect(faltasDoPacote('a', { a: semCaixa, raiz: null })?.semMedidas).toEqual(['a']);
  });

  it('a variation of a kit with no recipe of its own: what the kit lacks', () => {
    const v = p({ paiId: 'k' });
    const semPeso = { v, k: k(['a', 'b']), a: p(caixa), b: p(cheio) };
    // The weight it would take from the parent has 0.3 kg nobody typed.
    expect(dimensoesEfetivas('k', semPeso)).toMatchObject({ dimensoes: { pesoBrutoKg: 1.3 } });
    expect(faltasDoPacote('v', semPeso)).toEqual({ ...nada, semPeso: ['a'] });
    expect(faltasDoPacote('x', { ...semPeso, x: k(['v']) })).toEqual({ ...nada, semPeso: ['a'] });
    const semCaixa = { v, k: k(['a']), a: p({ pesoBrutoKg: 1 }) };
    expect(faltasDoPacote('v', semCaixa)).toEqual({ ...nada, semMedidas: ['a'] });
    expect(faltasDoPacote('x', { ...semCaixa, x: k(['v']) })).toEqual({
      ...{ ...nada, semMedidas: ['a'] },
    });
    // The parent has all of it, or the variation does.
    expect(faltasDoPacote('v', { ...semPeso, a: p(cheio) })).toEqual(nada);
    expect(faltasDoPacote('v', { ...semPeso, v: p({ ...cheio, paiId: 'k' }) })).toEqual(nada);
    // What is stored in a kit is an old copy.
    const velha = { v, k: k(['a'], cheio), a: p() };
    expect(faltasDoPacote('v', velha)).toEqual({ ...nada, semPeso: ['a'], semMedidas: ['a'] });
  });

  it('a variation of a kit nobody can compute: that kit, and why', () => {
    const v = p({ paiId: 'k' });
    const doKit = (motivo: string) => ({ ...nada, semCalculo: { kitId: 'k', motivo } });
    expect(faltasDoPacote('v', { v, k: k(['k']) })).toEqual(doKit('ciclo'));
    expect(faltasDoPacote('v', { v, k: k(['v']) })).toEqual(doKit('ciclo'));
    const semUm = { k: k(['a']), a: null };
    expect(faltasDoPacote('v', { v, ...semUm })).toEqual(doKit('inexistente'));
    // It needs the kit while it lacks one of the two, and not when it has both.
    const soPeso = p({ paiId: 'k', pesoBrutoKg: 1 });
    expect(faltasDoPacote('v', { v: soPeso, ...semUm })).toEqual(doKit('inexistente'));
    const soCaixa = p({ paiId: 'k', ...caixa });
    expect(faltasDoPacote('v', { v: soCaixa, ...semUm })).toEqual(doKit('inexistente'));
    expect(faltasDoPacote('v', { v: p({ ...cheio, paiId: 'k' }), ...semUm })).toEqual(nada);
    // As the component of another kit, its own gross weight is enough: it is the one to fix.
    expect(faltasDoPacote('x', { x: k(['v']), v: soCaixa, ...semUm })).toEqual({
      ...{ ...nada, semPeso: ['v'] },
    });
    // The sum reads the stored zeros and never looks at the parent, so there is no loop to find.
    const zero = p({ ...cheio, pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'k' });
    expect(faltasDoPacote('v', { v: zero, k: k(['v']) })).toEqual({ ...nada, semPeso: ['v'] });
    expect(faltasDoPacote('k', { v: zero, k: k(['v']) })).toEqual({ ...nada, semPeso: ['v'] });
  });

  it('a kit names the components with no weight, which its own sum hides', () => {
    const mapa = {
      k: k(['a', 'b', 'c']),
      a: p(cheio),
      b: p(caixa),
      // The sum reads the zero, and not the parent.
      c: p({ ...cheio, pesoBrutoKg: 0, paiId: 'raiz' }),
      raiz: p(cheio),
    };
    expect(faltasDoPacote('k', mapa)).toEqual({ ...nada, semPeso: ['b', 'c'] });
    expect(dimensoesEfetivas('k', mapa)).toMatchObject({ origem: 'kit' });
    // The parent of a component counts, and a net weight does not: the sum never reads it.
    const daVariacao = { k: k(['a']), a: p({ paiId: 'raiz', ...caixa }), raiz: p(cheio) };
    expect(faltasDoPacote('k', daVariacao)).toEqual(nada);
    const soLiquido = { k: k(['a']), a: p({ pesoLiquidoKg: 1, ...caixa }) };
    expect(faltasDoPacote('k', soLiquido)?.semPeso).toEqual(['a']);
    const doPaiLiquido = { ...daVariacao, raiz: p({ pesoLiquidoKg: 1 }) };
    expect(faltasDoPacote('k', doPaiLiquido)?.semPeso).toEqual(['a']);
  });

  it('a kit whose sum rounds to nothing has no weight', () => {
    const pena = p({ pesoBrutoKg: 0.004, pesoLiquidoKg: 0.004, ...caixa });
    expect(faltasDoPacote('k', { k: k(['a']), a: pena })).toEqual({ ...nada, semPeso: ['a'] });
    expect(faltasDoPacote('k', { k: k(['a', 'b']), a: pena, b: p(cheio) })).toEqual(nada);
  });

  it('a kit lacks a box only when no component has one; its own stored values say nothing', () => {
    const leve = p({ pesoBrutoKg: 1, pesoLiquidoKg: 1 });
    expect(faltasDoPacote('k', { k: k(['a', 'b']), a: p(cheio), b: leve })).toEqual(nada);
    expect(faltasDoPacote('k', { k: k(['a', 'b'], cheio), a: leve, b: leve })).toEqual({
      ...{ ...nada, semMedidas: ['a', 'b'] },
    });
  });

  it('a kit inside a kit: the components at the bottom', () => {
    const mapa = { k: k(['sub', 'a']), sub: k(['b', 'c']), a: p(cheio), b: p(cheio), c: p() };
    expect(faltasDoPacote('k', mapa)).toEqual({ ...nada, semPeso: ['c'] });
    const semNada = { ...mapa, a: p(), b: p() };
    expect(faltasDoPacote('k', semNada)).toEqual({
      ...{ ...nada, semPeso: ['b', 'c', 'a'], semMedidas: ['b', 'c', 'a'] },
    });
  });

  it('a kit nobody can compute says why, and nothing else', () => {
    const dele = (kitId: string, motivo: string) => ({ ...nada, semCalculo: { kitId, motivo } });
    expect(faltasDoPacote('k', { k: k(['k']) })).toEqual(dele('k', 'ciclo'));
    const fundo: Record<string, ProdutoParaDimensoes> = { fim: p() };
    for (let i = 0; i <= PROFUNDIDADE_MAX_KIT + 1; i += 1) {
      fundo[`k${i}`] = k([i > PROFUNDIDADE_MAX_KIT ? 'fim' : `k${i + 1}`]);
    }
    expect(faltasDoPacote('k0', fundo)).toEqual(dele('k0', 'profundidade'));
    // A component that was read, and is not there, also at the bottom: it must leave the kit.
    const semUm = { k: k(['a', 'sub']), a: p(), sub: k(['b']), b: null };
    expect(faltasDoPacote('k', semUm)).toEqual(dele('k', 'inexistente'));
  });

  it('is not known while something is not loaded', () => {
    expect(faltasDoPacote('a', {})).toBeNull();
    expect(faltasDoPacote('a', { a: null })).toBeNull();
    expect(faltasDoPacote('a', { a: p({ paiId: 'raiz' }) })).toBeNull();
    expect(faltasDoPacote('k', { k: k(['a']) })).toBeNull();
    // The parent of a variation with everything is not needed.
    expect(faltasDoPacote('a', { a: p({ paiId: 'raiz', ...cheio }) })).toEqual(nada);
  });
});
