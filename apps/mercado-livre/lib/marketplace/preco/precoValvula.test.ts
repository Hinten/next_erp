import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CANARIO_PRECO_ENV,
  MODO_PRECO,
  MODO_PRECO_ENV,
  VARIACAO_MAX_PCT_ENV,
  VARIACAO_MAX_PCT_PADRAO,
  avaliarVariacao,
  canarioAdmite,
  canarioPreco,
  lerValvulaPreco,
  modoPreco,
  variacaoMaxPct,
  variacaoPct,
} from './precoValvula';

// The warning goes through the structured logger (one JSON line on Cloud Run).
const logSpy = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('firebase-functions/logger', () => ({ ...logSpy, logger: logSpy }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('modoPreco — only the two exact values open the valve', () => {
  it.each([
    ['on', MODO_PRECO.on],
    ['dry-run', MODO_PRECO.dryRun],
  ])('%j → %j', (valor, esperado) => {
    vi.stubEnv(MODO_PRECO_ENV, valor);
    expect(modoPreco()).toBe(esperado);
  });

  it('unset is off, silently', () => {
    vi.stubEnv(MODO_PRECO_ENV, undefined);
    expect(modoPreco()).toBe(MODO_PRECO.off);
    expect(logSpy.warn).not.toHaveBeenCalled();
  });

  // Near-misses: every one of these is somebody MEANING to open the valve. A
  // typo must close it, never guess — and must say so in the log.
  it.each([
    ['ON'],
    ['On'],
    [' on'],
    ['on '],
    ['true'],
    ['1'],
    ['dryrun'],
    ['dry_run'],
    ['DRY-RUN'],
  ])('the near-miss %j is OFF and warns', (valor) => {
    vi.stubEnv(MODO_PRECO_ENV, valor);
    expect(modoPreco()).toBe(MODO_PRECO.off);
    expect(logSpy.warn).toHaveBeenCalledTimes(1);
    expect(logSpy.warn).toHaveBeenCalledWith(expect.stringContaining('tratado como off'), {
      variavel: MODO_PRECO_ENV,
      valor,
    });
  });

  it('the literal "off" is off', () => {
    vi.stubEnv(MODO_PRECO_ENV, 'off');
    expect(modoPreco()).toBe(MODO_PRECO.off);
  });
});

describe('canarioPreco', () => {
  it('unset admits NOTHING — `on` without a canary list sends nothing', () => {
    vi.stubEnv(CANARIO_PRECO_ENV, undefined);
    const c = canarioPreco();
    expect(c).toEqual({ todos: false, ids: new Set() });
    expect(canarioAdmite(c, { itemId: 'MLB1', produtoId: 'p1', variacaoProdutoId: null })).toBe(
      false,
    );
  });

  it('"*" admits every listing', () => {
    vi.stubEnv(CANARIO_PRECO_ENV, ' * ');
    expect(canarioPreco()).toEqual({ todos: true });
  });

  it('a list is trimmed and blank entries dropped', () => {
    vi.stubEnv(CANARIO_PRECO_ENV, ' MLB1 ,, prod-2 ,');
    expect(canarioPreco()).toEqual({ todos: false, ids: new Set(['MLB1', 'prod-2']) });
  });

  it('"*" inside a list is NOT a wildcard — the list means exactly its entries', () => {
    vi.stubEnv(CANARIO_PRECO_ENV, 'MLB1,*');
    const c = canarioPreco();
    expect(c.todos).toBe(false);
    expect(canarioAdmite(c, { itemId: 'MLB9', produtoId: 'p9', variacaoProdutoId: null })).toBe(
      false,
    );
  });
});

describe('canarioAdmite', () => {
  const lista = { todos: false as const, ids: new Set(['MLB1', 'anchor-2', 'child-3']) };

  it.each([
    ['the ML item id', { itemId: 'MLB1', produtoId: 'x', variacaoProdutoId: null }],
    ['the anchor produto id', { itemId: 'MLB9', produtoId: 'anchor-2', variacaoProdutoId: null }],
    ['the variation child id', { itemId: 'MLB9', produtoId: 'x', variacaoProdutoId: 'child-3' }],
  ])('admits by %s', (_nome, draft) => {
    expect(canarioAdmite(lista, draft)).toBe(true);
  });

  it('is exact — no prefix or case folding (near-miss)', () => {
    expect(
      canarioAdmite(lista, { itemId: 'MLB10', produtoId: 'anchor-20', variacaoProdutoId: null }),
    ).toBe(false);
    expect(canarioAdmite(lista, { itemId: 'mlb1', produtoId: 'x', variacaoProdutoId: null })).toBe(
      false,
    );
  });
});

describe('variacaoMaxPct', () => {
  it('defaults to 30 %', () => {
    vi.stubEnv(VARIACAO_MAX_PCT_ENV, undefined);
    expect(variacaoMaxPct()).toBe(VARIACAO_MAX_PCT_PADRAO);
    expect(VARIACAO_MAX_PCT_PADRAO).toBe(30);
  });

  it('takes a positive integer', () => {
    vi.stubEnv(VARIACAO_MAX_PCT_ENV, '50');
    expect(variacaoMaxPct()).toBe(50);
  });

  // There is no value that switches the bound off.
  it.each([['0'], ['-5'], ['abc'], ['']])('%j falls back to the default', (valor) => {
    vi.stubEnv(VARIACAO_MAX_PCT_ENV, valor);
    expect(variacaoMaxPct()).toBe(VARIACAO_MAX_PCT_PADRAO);
  });
});

describe('lerValvulaPreco', () => {
  it('reads all three together', () => {
    vi.stubEnv(MODO_PRECO_ENV, 'dry-run');
    vi.stubEnv(CANARIO_PRECO_ENV, 'MLB1');
    vi.stubEnv(VARIACAO_MAX_PCT_ENV, '20');
    expect(lerValvulaPreco()).toEqual({
      modo: MODO_PRECO.dryRun,
      canario: { todos: false, ids: new Set(['MLB1']) },
      variacaoMaxPct: 20,
    });
  });
});

describe('variacaoPct', () => {
  it('is signed, in percent of the current price, to one decimal', () => {
    expect(variacaoPct(40, 50)).toBe(25);
    expect(variacaoPct(60, 50)).toBe(-16.7);
    expect(variacaoPct(100, 130.04)).toBe(30);
  });
});

describe('avaliarVariacao — limits DECREASES only', () => {
  it('a rise of any size passes', () => {
    expect(avaliarVariacao([100], 130.04, 30)).toEqual({ ok: true, pior: 30 });
    expect(avaliarVariacao([40], 90, 30)).toEqual({ ok: true, pior: 125 });
    expect(avaliarVariacao([49.9], 4990, 30)).toEqual({ ok: true, pior: 9900 });
  });

  it('a decrease exactly at the bound passes', () => {
    expect(avaliarVariacao([100], 70, 30)).toEqual({ ok: true, pior: -30 });
    expect(avaliarVariacao([100], 50, 50)).toEqual({ ok: true, pior: -50 });
    // In floats this drop is 30.000000000000004 % — compared in centavos it is 30 %.
    expect(avaliarVariacao([1], 0.7, 30)).toEqual({ ok: true, pior: -30 });
  });

  it('refuses a decrease just past it, though the reported figure rounds to the bound', () => {
    expect(avaliarVariacao([100], 69.96, 30)).toEqual({
      ok: false,
      code: 'VARIACAO_SUSPEITA',
      pior: -30,
    });
    // One centavo past.
    expect(avaliarVariacao([100], 69.99, 30)).toMatchObject({ ok: false });
  });

  // Target 50: the 20 rises 150 %, the 80 falls 37.5 %. By absolute size the rise
  // is the bigger move, so a guard that kept "the largest move" would pass this.
  it.each([[[20, 80]], [[80, 20]], [[48, 80, 20]]])(
    'MIXED %j: a big rise on one price never hides a too-large drop on another',
    (referencias) => {
      expect(avaliarVariacao(referencias, 50, 30)).toEqual({
        ok: false,
        code: 'VARIACAO_SUSPEITA',
        pior: -37.5,
      });
    },
  );

  it('MIXED, near-miss: with the drop inside the bound, the big rise is no reason to refuse', () => {
    expect(avaliarVariacao([20, 60], 50, 30)).toEqual({ ok: true, pior: -16.7 });
  });

  it('refuses a target that is not a positive, finite price, whatever the bound', () => {
    for (const alvo of [0, 0.004, -10, Number.NaN, Infinity, -Infinity]) {
      expect(avaliarVariacao([100], alvo, 30)).toEqual({
        ok: false,
        code: 'VARIACAO_SUSPEITA',
        pior: null,
      });
      // A bound of 100 % or more allows any drop, but never a price of zero.
      expect(avaliarVariacao([100], alvo, 1000)).toMatchObject({ ok: false });
    }
    expect(avaliarVariacao([100], 0.01, 1000)).toMatchObject({ ok: true });
  });

  it('ignores a zero, negative or non-finite reference, but refuses when none is left', () => {
    expect(avaliarVariacao([0, -1, Number.NaN, 45], 50, 30)).toEqual({ ok: true, pior: 11.1 });
    expect(avaliarVariacao([], 50, 30)).toEqual({
      ok: false,
      code: 'PRECO_ATUAL_DESCONHECIDO',
      pior: null,
    });
    expect(avaliarVariacao([0], 50, 30)).toMatchObject({ code: 'PRECO_ATUAL_DESCONHECIDO' });
  });
});
