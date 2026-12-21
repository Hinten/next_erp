import { describe, expect, it } from 'vitest';
import {
  DIMENSOES_KIT_INDEFINIDAS,
  type DimensoesEfetivas,
  type DimensoesKit,
} from '@delfrance/schemas';

import type { AlvoFiscal } from './dadosFiscais';
import {
  alvoFiscalComPesosEfetivos,
  issueRecusaDimensoes,
  planejarDimensoesPublicacao,
} from './dimensoesPublicacao';

const d = (peso: number, caixa: [number, number, number] | null): DimensoesKit => ({
  pesoBrutoKg: peso,
  pesoLiquidoKg: peso - 0.1,
  alturaCm: caixa?.[0] ?? null,
  larguraCm: caixa?.[1] ?? null,
  profundidadeCm: caixa?.[2] ?? null,
});
const kit = (x: DimensoesKit): DimensoesEfetivas => ({
  origem: 'kit',
  dimensoes: { ...x, pesoBrutoKg: x.pesoBrutoKg!, pesoLiquidoKg: x.pesoLiquidoKg! },
});
const proprio = (x: DimensoesKit): DimensoesEfetivas => ({ origem: 'proprio', dimensoes: x });
const semCaixa = (...ids: string[]): DimensoesEfetivas => ({
  origem: 'recusado',
  motivo: 'semCaixa',
  ids,
});

const PAI = { id: 'pai', nome: 'Kit Pai', ehKit: null as boolean | null };
const F1 = { id: 'f1', nome: 'Kit M' };
const F2 = { id: 'f2', nome: 'Kit G' };

function plano(
  forma: Parameters<typeof planejarDimensoesPublicacao>[0]['forma'],
  efetivas: Record<string, DimensoesEfetivas>,
  filhos = [F1, F2],
  pai = PAI,
) {
  return planejarDimensoesPublicacao({
    forma,
    pai,
    filhos: forma === 'simples' ? [] : filhos,
    efetiva: (id) => efetivas[id]!,
  });
}

describe('planejarDimensoesPublicacao (#2358)', () => {
  it('simples: the produto’s own effective values; a refusal is an issue that ships nothing', () => {
    expect(plano('simples', { pai: kit(d(1, [1, 2, 3])) })).toEqual({
      issues: [],
      pai: d(1, [1, 2, 3]),
      membros: new Map(),
    });
    const recusado = plano('simples', { pai: semCaixa('c1', 'c2') });
    expect(recusado.pai).toEqual(DIMENSOES_KIT_INDEFINIDAS);
    expect(recusado.issues).toEqual([expect.stringMatching(/kit "Kit Pai".*c1, c2/)]);
  });

  it('near-miss: a non-kit família keeps the PARENT’s own values, not the heaviest child', () => {
    const r = plano('variacoes-legado', {
      pai: proprio(d(1, [1, 1, 1])),
      f1: proprio(d(5, [9, 9, 9])),
      f2: proprio(d(2, null)),
    });
    expect(r).toEqual({ issues: [], pai: d(1, [1, 1, 1]), membros: new Map() });
  });

  it('legacy kit família: the heaviest weight and the largest box, over the MEMBERS', () => {
    const r = plano('variacoes-legado', {
      // The parent's own recipe is not what any variation ships — and its
      // refusal therefore blocks nothing.
      pai: semCaixa('x'),
      f1: kit(d(3, [1, 1, 1])),
      f2: kit(d(1, [10, 10, 10])),
    });
    expect(r.issues).toEqual([]);
    expect(r.pai).toEqual({ ...d(3, null), alturaCm: 10, larguraCm: 10, profundidadeCm: 10 });
  });

  it('⚠️ legacy: a plain NON-kit parent joins the envelope — a non-kit variation ships its measurement', () => {
    // R (2 kg, 30³) on a legacy listing; f1 is a non-kit inheriting R's values
    // (all-null of its own), f2 a kit child computing to 0.5 kg / 10³. The item
    // must declare R's 2 kg / 30³, never the kit child's lighter, smaller box.
    const r = plano('variacoes-legado', {
      pai: proprio(d(2, [30, 30, 30])),
      f1: proprio(DIMENSOES_KIT_INDEFINIDAS),
      f2: kit(d(0.5, [10, 10, 10])),
    });
    expect(r.issues).toEqual([]);
    expect(r.pai).toEqual(d(2, [30, 30, 30]));
  });

  it('⛔ near-miss: an `ehKit` parent with NO recipe (`proprio`) stays out — its stored copy is unmaintained', () => {
    const r = plano(
      'variacoes-legado',
      {
        pai: proprio(d(9.9, [99, 99, 99])),
        f1: kit(d(0.8, [30, 25, 8])),
        f2: kit(d(0.5, [10, 10, 10])),
      },
      [F1, F2],
      { ...PAI, ehKit: true },
    );
    // The per-side envelope: f2's 10 cm shortest side beats f1's 8.
    expect(r.pai).toEqual(d(0.8, [30, 25, 10]));
  });

  it('legacy: a refused member is an issue naming THAT member', () => {
    const r = plano('variacoes-legado', {
      pai: proprio(d(1, [1, 1, 1])),
      f1: kit(d(3, [1, 1, 1])),
      f2: semCaixa('c9'),
    });
    expect(r.issues).toEqual([expect.stringMatching(/kit "Kit G".*c9/)]);
  });

  it('User Products: kit members carry their own values; others inherit the parent’s', () => {
    const r = plano('user-products', {
      pai: proprio(d(1, [1, 1, 1])),
      f1: kit(d(3, [2, 2, 2])),
      f2: proprio(d(7, null)),
    });
    expect(r.issues).toEqual([]);
    expect(r.pai).toEqual(d(1, [1, 1, 1]));
    expect([...r.membros]).toEqual([['f1', d(3, [2, 2, 2])]]);
  });

  it('User Products: a refused parent kit blocks ONLY when a member inherits it', () => {
    const todosKits = plano('user-products', {
      pai: semCaixa('x'),
      f1: kit(d(3, [2, 2, 2])),
      f2: kit(d(4, [2, 2, 2])),
    });
    expect(todosKits.issues).toEqual([]);
    expect(todosKits.pai).toEqual(DIMENSOES_KIT_INDEFINIDAS);

    const algumHerda = plano('user-products', {
      pai: semCaixa('x'),
      f1: kit(d(3, [2, 2, 2])),
      f2: proprio(d(4, null)),
    });
    expect(algumHerda.issues).toEqual([expect.stringMatching(/kit "Kit Pai"/)]);
  });
});

describe('issueRecusaDimensoes', () => {
  it('names the produto and the ids for every motivo', () => {
    for (const motivo of ['semCaixa', 'ciclo', 'profundidade', 'naoCarregado'] as const) {
      const msg = issueRecusaDimensoes('Kit X', { origem: 'recusado', motivo, ids: ['a', 'b'] });
      expect(msg).toContain('Kit X');
      expect(msg).toContain('a');
      expect(msg).toContain('b');
    }
  });
});

describe('alvoFiscalComPesosEfetivos (#2358)', () => {
  const alvo: AlvoFiscal = {
    produtoId: 'f1',
    produto: { sku: 'S', pesoBrutoKg: 99, pesoLiquidoKg: 99, custo: 5 },
    pai: { sku: 'P', pesoBrutoKg: 98, pesoLiquidoKg: 98, custo: 7 },
    titulo: null,
    itemId: 'MLB1',
    variationId: null,
    link: { colecao: 'variacaoMercadoLivre', produtoId: 'f1', docId: 'v' },
    registrado: { sku: null, itemId: null, variationId: null },
  };

  it('a computed kit: its computed weights replace the stored copy', () => {
    const r = alvoFiscalComPesosEfetivos(alvo, kit(d(0.5, [1, 1, 1])), null);
    expect(r.produto).toMatchObject({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4, custo: 5 });
    expect(r.pai).toBe(alvo.pai);
  });

  it('a non-kit child falls back to the parent’s EFFECTIVE weights', () => {
    const r = alvoFiscalComPesosEfetivos(
      { ...alvo, produto: { sku: 'S', pesoBrutoKg: null, pesoLiquidoKg: null } },
      proprio(DIMENSOES_KIT_INDEFINIDAS),
      kit(d(2, [1, 1, 1])),
    );
    expect(r.produto).toMatchObject({ pesoBrutoKg: null, pesoLiquidoKg: null });
    expect(r.pai).toMatchObject({ pesoBrutoKg: 2, pesoLiquidoKg: 1.9, custo: 7 });
  });

  it('a refused kit sends NO weight — not even the parent’s — but keeps the cost fallback', () => {
    const r = alvoFiscalComPesosEfetivos(alvo, semCaixa('c'), kit(d(2, [1, 1, 1])));
    expect(r.produto).toMatchObject({ pesoBrutoKg: null, pesoLiquidoKg: null, custo: 5 });
    expect(r.pai).toMatchObject({ pesoBrutoKg: null, pesoLiquidoKg: null, custo: 7 });
  });
});
