import { describe, expect, it } from 'vitest';
import {
  DIMENSOES_PADRAO,
  KIT_PESO_BRUTO_FALLBACK_KG,
  KIT_PESO_LIQUIDO_FALLBACK_KG,
  type ProdutoMedidas,
} from '@delfrance/schemas';
import {
  AVISO,
  CAMPOS_DO_KIT,
  LEITURA_KIT,
  RECUSA,
  VEREDITO,
  idsDeComponentesALer,
  lerKit,
  linhasDeAviso,
  linhasDoVeredito,
  ordenarKits,
  planejarKit,
  planejarTodos,
  type KitLido,
  type PlanoKit,
} from './transform';

/* ---------------------------------------------------------------- fixtures */

const medidas = (over: Partial<ProdutoMedidas> = {}): ProdutoMedidas => ({
  pesoBrutoKg: null,
  pesoLiquidoKg: null,
  alturaCm: null,
  larguraCm: null,
  profundidadeCm: null,
  paiId: null,
  ...over,
});

/** A component that resolves everything on its own: 1 kg / 0.9 kg, 10×10×10. */
const camiseta = medidas({
  pesoBrutoKg: 1,
  pesoLiquidoKg: 0.9,
  alturaCm: 10,
  larguraCm: 10,
  profundidadeCm: 10,
});

const entrada = (quantidade: number) => ({ quantidade, limitarEstoque: true, timestamp: null });

/** A raw projected kit document, the way the walk hands it to `lerKit`. */
function kitDoc(
  componentes: Record<string, number>,
  armazenado: Partial<ProdutoMedidas> = {},
): Record<string, unknown> {
  return {
    ehKit: true,
    componentesKit: Object.fromEntries(
      Object.entries(componentes).map(([id, q]) => [id, entrada(q)]),
    ),
    ...medidas(armazenado),
  };
}

function kit(
  id: string,
  componentes: Record<string, number>,
  armazenado: Partial<ProdutoMedidas> = {},
): KitLido {
  const lido = lerKit(id, kitDoc(componentes, armazenado));
  if (lido.tipo !== LEITURA_KIT.kit) throw new Error(`fixture ${id} is not a kit`);
  return lido.kit;
}

function calcular(plano: PlanoKit) {
  if (plano.acao !== 'calcular') throw new Error(`expected a computed plan, got ${plano.acao}`);
  return plano;
}

/** Plan a single kit the way the run does. */
const planoDe = (k: KitLido, mapa: Record<string, ProdutoMedidas | null>) =>
  planejarKit(k, mapa, new Map());

/* ------------------------------------------------------------------ lerKit */

describe('lerKit', () => {
  it('reads a kit with components', () => {
    const lido = lerKit('k', kitDoc({ c1: 2 }, { pesoBrutoKg: 3 }));
    expect(lido.tipo).toBe(LEITURA_KIT.kit);
    if (lido.tipo !== LEITURA_KIT.kit) return;
    expect(lido.kit.valores.pesoBrutoKg).toBe(3);
    expect(lido.kit.componentes.c1?.quantidade).toBe(2);
  });

  it('ignores a produto that is not a kit — even one still carrying a component map', () => {
    expect(lerKit('p', { ...kitDoc({ c1: 1 }), ehKit: false }).tipo).toBe(LEITURA_KIT.naoKit);
    expect(lerKit('p', { ...kitDoc({ c1: 1 }), ehKit: 'true' }).tipo).toBe(LEITURA_KIT.naoKit);
  });

  it('reports a kit with no components rather than computing anything', () => {
    expect(lerKit('k', { ehKit: true }).tipo).toBe(LEITURA_KIT.semComponentes);
    expect(lerKit('k', { ehKit: true, componentesKit: {} }).tipo).toBe(LEITURA_KIT.semComponentes);
  });

  it('refuses a component map it cannot read (a quantidade below 1 or not a number)', () => {
    for (const quantidade of [0, '2', 1.5]) {
      const lido = lerKit('k', { ehKit: true, componentesKit: { c1: { quantidade } } });
      expect(lido.tipo, String(quantidade)).toBe(LEITURA_KIT.invalido);
    }
  });

  it('reads ONLY the projected fields — an unprojected read would see a hole as "absent"', () => {
    const lidos = new Set<string>();
    const doc = new Proxy(kitDoc({ c1: 1 }, { pesoBrutoKg: 1 }), {
      get(alvo, chave, recv) {
        if (typeof chave === 'string') lidos.add(chave);
        return Reflect.get(alvo, chave, recv) as unknown;
      },
    });
    lerKit('k', doc);
    expect([...lidos].filter((c) => !(CAMPOS_DO_KIT as readonly string[]).includes(c))).toEqual([]);
  });
});

/* ------------------------------------------------------------- planejarKit */

describe('planejarKit — already correct (the idempotence pair)', () => {
  it('writes NOTHING for a kit whose stored values equal the derivation', () => {
    const k = kit('k', { c1: 2 }, { pesoBrutoKg: 2, pesoLiquidoKg: 1.8 });
    const primeiro = calcular(planoDe(k, { c1: camiseta }));
    const corrigido = kit('k', { c1: 2 }, { ...primeiro.derivado });
    expect(calcular(planoDe(corrigido, { c1: camiseta })).patch).toEqual({});
  });

  it('writes ONLY the one field that is off — near miss of the case above', () => {
    const k = kit('k', { c1: 2 }, {});
    const derivado = calcular(planoDe(k, { c1: camiseta })).derivado;
    const quase = kit('k', { c1: 2 }, { ...derivado, pesoBrutoKg: derivado.pesoBrutoKg! + 0.01 });
    expect(calcular(planoDe(quase, { c1: camiseta })).patch).toEqual({
      pesoBrutoKg: derivado.pesoBrutoKg,
    });
  });

  it('treats a stored 0 as a value to correct, not as already-absent', () => {
    const k = kit('k', { c1: 1 }, { pesoBrutoKg: 0 });
    expect(calcular(planoDe(k, { c1: camiseta })).patch.pesoBrutoKg).toBe(1);
  });
});

describe('planejarKit — the legacy import (nothing stored)', () => {
  it('fills weight AND box, and the box is a real one, not the 10×10×11 default', () => {
    const plano = calcular(planoDe(kit('k', { c1: 2 }), { c1: camiseta }));
    expect(plano.patch.pesoBrutoKg).toBe(2);
    expect(plano.patch.pesoLiquidoKg).toBe(1.8);
    expect(plano.patch.alturaCm).toEqual(expect.any(Number));
    expect(plano.patch.larguraCm).toEqual(expect.any(Number));
    expect(plano.patch.profundidadeCm).toEqual(expect.any(Number));
    expect(plano.semCaixa).toBe(false);
  });
});

describe('planejarKit — a component with no dimensions', () => {
  const semCaixa = medidas({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 });

  it('writes the weight but NO box axis — never a null, never DIMENSOES_PADRAO', () => {
    const plano = calcular(planoDe(kit('k', { c1: 1 }), { c1: semCaixa }));
    expect(plano.patch).toEqual({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 });
    expect(Object.values(plano.patch)).not.toContain(null);
    expect(plano.semCaixa).toBe(true);
  });

  it('leaves a box typed by hand in place when none is derivable', () => {
    const k = kit('k', { c1: 1 }, { alturaCm: 7, larguraCm: 8, profundidadeCm: 9 });
    const plano = calcular(planoDe(k, { c1: semCaixa }));
    expect('alturaCm' in plano.patch).toBe(false);
    expect('larguraCm' in plano.patch).toBe(false);
    expect('profundidadeCm' in plano.patch).toBe(false);
  });

  it('never writes the default box even across a whole corpus of box-less kits', () => {
    const kits = ['a', 'b', 'c'].map((id) => kit(id, { c1: 1 }));
    const escritos = planejarTodos(kits, { a: null, b: null, c: null, c1: semCaixa });
    for (const { plano } of escritos) {
      const p = calcular(plano).patch;
      expect([p.alturaCm, p.larguraCm, p.profundidadeCm]).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      expect(p).not.toMatchObject({
        alturaCm: DIMENSOES_PADRAO.altura,
        larguraCm: DIMENSOES_PADRAO.largura,
      });
    }
  });

  it('logs the box-less kit for a human, with its component ids', () => {
    const k = kit('k', { c1: 1, c2: 1 });
    const linhas = linhasDeAviso(k, planoDe(k, { c1: semCaixa, c2: semCaixa }));
    expect(linhas).toContainEqual({
      kind: 'skip',
      field: 'alturaCm,larguraCm,profundidadeCm',
      value: ['c1', 'c2'],
      reason: AVISO.semCaixa,
    });
  });

  it('near miss: ONE component with a box gives the kit a box, and no box warning', () => {
    const k = kit('k', { c1: 1, c2: 1 });
    const plano = calcular(planoDe(k, { c1: semCaixa, c2: camiseta }));
    expect(plano.semCaixa).toBe(false);
    expect(plano.patch.alturaCm).toEqual(expect.any(Number));
    expect(linhasDeAviso(k, plano)).toEqual([]);
  });
});

describe('planejarKit — a missing component', () => {
  it('follows the trigger: the missing one weighs the legacy fallback, and it is logged', () => {
    const k = kit('k', { c1: 1, sumiu: 2 });
    const plano = calcular(planoDe(k, { c1: camiseta, sumiu: null }));
    expect(plano.patch.pesoBrutoKg).toBe(1 + 2 * KIT_PESO_BRUTO_FALLBACK_KG);
    expect(plano.patch.pesoLiquidoKg).toBe(0.9 + 2 * KIT_PESO_LIQUIDO_FALLBACK_KG);
    expect(plano.componentesInexistentes).toEqual(['sumiu']);
    expect(linhasDeAviso(k, plano)).toContainEqual({
      kind: 'skip',
      field: 'componentesKit',
      value: ['sumiu'],
      reason: AVISO.inexistente,
    });
  });

  it('near miss: the same kit with every component present logs nothing', () => {
    const k = kit('k', { c1: 1, c2: 2 });
    const plano = calcular(planoDe(k, { c1: camiseta, c2: camiseta }));
    expect(plano.componentesInexistentes).toEqual([]);
    expect(linhasDeAviso(k, plano)).toEqual([]);
  });

  it('REFUSES a component that was never loaded — distinct from one that does not exist', () => {
    // `null` = read, does not exist (legacy fallback, as the trigger does).
    // Absent = never read: computing would fabricate the same fallback weight
    // over a component that may well have a real one.
    const k = kit('k', { c1: 1, naoLido: 1 });
    const plano = planoDe(k, { c1: camiseta });
    expect(plano).toEqual({
      acao: 'recusar',
      motivo: RECUSA.componentesNaoCarregados,
      ids: ['naoLido'],
    });
    expect(linhasDeAviso(k, plano)).toEqual([
      { kind: 'skip', field: 'componentesKit', value: ['naoLido'], reason: AVISO.naoCarregados },
    ]);
  });
});

describe('planejarKit — a variation component leaning on its parent', () => {
  const pai = medidas({
    pesoBrutoKg: 2,
    pesoLiquidoKg: 1.5,
    alturaCm: 20,
    larguraCm: 20,
    profundidadeCm: 5,
  });

  it('resolves weight through the parent when the variation has none', () => {
    const plano = calcular(
      planoDe(kit('k', { filho: 1 }), { filho: medidas({ paiId: 'pai' }), pai }),
    );
    expect(plano.patch.pesoBrutoKg).toBe(2);
    expect(plano.semCaixa).toBe(false);
  });

  it('near miss: a parent-less variation with no values falls back and has no box', () => {
    const plano = calcular(planoDe(kit('k', { filho: 1 }), { filho: medidas() }));
    expect(plano.patch.pesoBrutoKg).toBe(KIT_PESO_BRUTO_FALLBACK_KG);
    expect(plano.semCaixa).toBe(true);
  });
});

describe('planejarKit — the composition memo (ADR 0014)', () => {
  it('computes a shared composition once, and kits differing only in quantidade apart', () => {
    const memo = new Map();
    const mapa = { c1: camiseta };
    const a = calcular(planejarKit(kit('a', { c1: 2 }), mapa, memo));
    const b = calcular(planejarKit(kit('b', { c1: 2 }), mapa, memo));
    const c = calcular(planejarKit(kit('c', { c1: 3 }), mapa, memo));
    expect(memo.size).toBe(2);
    expect(b.derivado).toBe(a.derivado);
    expect(c.derivado.pesoBrutoKg).toBe(3);
  });
});

/* -------------------------------------------------------- nested kits */

describe('ordenarKits', () => {
  it('puts an inner kit before the kit that lists it, whatever the key order', () => {
    const externo = kit('a-externo', { 'z-interno': 1 });
    const interno = kit('z-interno', { c1: 1 });
    expect(ordenarKits([externo, interno], {}).ordem.map((k) => k.id)).toEqual([
      'z-interno',
      'a-externo',
    ]);
  });

  it('keeps input order for independent kits', () => {
    const kits = ['b', 'a', 'c'].map((id) => kit(id, { c1: 1 }));
    expect(ordenarKits(kits, {}).ordem.map((k) => k.id)).toEqual(['b', 'a', 'c']);
  });

  it('blocks a 2-cycle, a self-reference and whatever depends on them — and nothing else', () => {
    const kits = [
      kit('a', { b: 1 }),
      kit('b', { a: 1 }),
      kit('eu', { eu: 1 }),
      kit('depende', { a: 1, c1: 1 }),
      kit('livre', { c1: 1 }),
    ];
    const { ordem, bloqueados } = ordenarKits(kits, {});
    expect(ordem.map((k) => k.id)).toEqual(['livre']);
    expect(bloqueados.map((k) => k.id)).toEqual(['a', 'b', 'eu', 'depende']);
  });

  describe('a component whose PARENT is a kit of the set', () => {
    // Kit `a` lists variation `v`; `v` has no weight of its own and its parent
    // `z` is a kit being backfilled. `a` reads `z` without listing it.
    const pai = kit('z', { c1: 2 }); // imported: nothing stored
    const leitor = kit('a', { v: 1 });
    const mapaCom = (v: ProdutoMedidas) => ({ c1: camiseta, v, z: pai.medidas, a: leitor.medidas });

    it('plans the parent kit first — the dependency the components alone do not show', () => {
      const mapa = mapaCom(medidas({ paiId: 'z' }));
      const { ordem } = ordenarKits([leitor, pai], mapa);
      expect(ordem.map((k) => k.id)).toEqual(['z', 'a']);
      const [, segundo] = planejarTodos(ordem, mapa);
      // z's NEW weight (2 × 1 kg), not its stale stored null → the 0.3 kg fallback.
      expect(calcular(segundo!.plano).patch.pesoBrutoKg).toBe(2);
    });

    it('near miss: a variation with its own weight and box adds no edge', () => {
      const { ordem } = ordenarKits([leitor, pai], mapaCom({ ...camiseta, paiId: 'z' }));
      expect(ordem.map((k) => k.id)).toEqual(['a', 'z']);
    });

    it('blocks a kit that leans on ITSELF through a component’s parent', () => {
      const eu = kit('eu', { filho: 1 });
      const { bloqueados } = ordenarKits([eu], { filho: medidas({ paiId: 'eu' }), eu: eu.medidas });
      expect(bloqueados.map((k) => k.id)).toEqual(['eu']);
    });
  });
});

describe('planejarTodos', () => {
  it('lets an outer kit read its inner kit’s NEW values, not the stale stored ones', () => {
    const interno = kit('z-interno', { c1: 2 }); // imported: nothing stored
    const externo = kit('a-externo', { 'z-interno': 1, c1: 1 });
    const { ordem } = ordenarKits([externo, interno], {});
    const mapa = { c1: camiseta, 'z-interno': interno.medidas, 'a-externo': externo.medidas };
    const [primeiro, segundo] = planejarTodos(ordem, mapa);
    expect(primeiro!.kit.id).toBe('z-interno');
    expect(calcular(segundo!.plano).patch.pesoBrutoKg).toBe(2 + 1);
  });

  it('converges in ONE pass: re-planning the patched corpus yields zero patches', () => {
    // The staging verification (third run reports zero changes), as a test.
    const kits = [
      kit('a-externo', { 'z-interno': 1, c1: 1 }),
      kit('m', { c1: 2, sumiu: 1 }),
      kit('n', { semCaixa: 1 }),
      kit('b-por-pai', { variacao: 1 }), // reads y-pai-kit through `variacao.paiId`
      kit('y-pai-kit', { c1: 3 }),
      kit('z-interno', { c1: 2 }),
    ];
    const componentes: Record<string, ProdutoMedidas | null> = {
      c1: camiseta,
      variacao: medidas({ paiId: 'y-pai-kit' }),
      sumiu: null,
      semCaixa: medidas({ pesoBrutoKg: 0.2, pesoLiquidoKg: 0.1 }),
    };
    const mapaDe = (ks: KitLido[]) => ({
      ...componentes,
      ...Object.fromEntries(ks.map((k) => [k.id, k.medidas])),
    });

    const primeira = planejarTodos(ordenarKits(kits, mapaDe(kits)).ordem, mapaDe(kits));
    expect(primeira.some(({ plano }) => Object.keys(calcular(plano).patch).length > 0)).toBe(true);

    const aplicados = primeira.map(({ kit: k, plano }) =>
      kit(
        k.id,
        Object.fromEntries(Object.entries(k.componentes).map(([id, e]) => [id, e.quantidade])),
        { ...k.medidas, ...calcular(plano).patch },
      ),
    );
    const segunda = planejarTodos(
      ordenarKits(aplicados, mapaDe(aplicados)).ordem,
      mapaDe(aplicados),
    );
    for (const { kit: k, plano } of segunda) {
      expect(calcular(plano).patch, k.id).toEqual({});
    }
  });
});

describe('idsDeComponentesALer', () => {
  it('reads every distinct component except the kits the walk already holds', () => {
    const kits = [kit('a', { c1: 1, b: 1 }), kit('b', { c1: 2, c2: 1 })];
    expect(idsDeComponentesALer(kits).sort()).toEqual(['c1', 'c2']);
  });
});

/* ---------------------------------------------------------------- log rows */

describe('linhasDoVeredito', () => {
  const k = kit('k', { c1: 1 }, { pesoBrutoKg: 5 });
  const patch = { pesoBrutoKg: 1, alturaCm: 10 };

  it('logs one change per field that landed, from the stored value', () => {
    expect(linhasDoVeredito(k, patch, VEREDITO.gravado)).toEqual([
      { kind: 'change', field: 'pesoBrutoKg', from: 5, to: 1 },
      { kind: 'change', field: 'alturaCm', from: null, to: 10 },
    ]);
  });

  it('logs a lost race or a deleted kit as ONE skip and no change', () => {
    for (const v of [VEREDITO.alteradoDesdeLeitura, VEREDITO.apagado]) {
      expect(linhasDoVeredito(k, patch, v)).toEqual([
        { kind: 'skip', field: '*', value: patch, reason: v },
      ]);
    }
  });
});
