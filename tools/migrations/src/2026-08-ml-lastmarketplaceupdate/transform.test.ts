import { describe, expect, it } from 'vitest';

import {
  AgrupadorPorPedido,
  CAMPO_ESPELHO,
  CAMPO_PEDIDO,
  PROJECAO_ESPELHO,
  PROJECAO_PEDIDO,
  decidir,
  faixaDosEspelhos,
  pedidoDoEspelho,
  relogioDosEspelhosUs,
  type LeitorDeCampos,
} from './transform';

/** A reader over plain data, recording every field it is asked for. */
function leitor(dados: Record<string, unknown>, lidos?: Set<string>): LeitorDeCampos {
  return {
    get: (campo: string) => {
      lidos?.add(campo);
      return dados[campo];
    },
  };
}

const espelho = (ms: unknown) => leitor({ [CAMPO_ESPELHO]: ms });
const pedido = (us: unknown) => leitor({ [CAMPO_PEDIDO]: us });

const MS = 1_700_000_000_123;
const US = MS * 1000;

describe('relogioDosEspelhosUs', () => {
  it('scales the millisecond mirror clock to microseconds (×1000, never read as µs)', () => {
    expect(relogioDosEspelhosUs([espelho(MS)])).toBe(US);
    expect(relogioDosEspelhosUs([espelho(MS)])).not.toBe(MS);
  });

  it('takes the max across a pack’s mirrors', () => {
    expect(relogioDosEspelhosUs([espelho(MS), espelho(MS + 5), espelho(MS - 9)])).toBe(
      (MS + 5) * 1000,
    );
  });

  it('ignores an absent or unreadable clock, and is null when none is readable', () => {
    expect(relogioDosEspelhosUs([espelho(null), espelho('lixo'), espelho(MS)])).toBe(US);
    expect(relogioDosEspelhosUs([espelho(null), espelho(undefined)])).toBeNull();
    expect(relogioDosEspelhosUs([])).toBeNull();
  });
});

describe('decidir', () => {
  it('equal pair: stored µs equal to the scaled mirror max is `igual` (the idempotence)', () => {
    expect(decidir(pedido(US), [espelho(MS)])).toEqual({
      kind: 'igual',
      armazenadoUs: US,
      alvoUs: US,
    });
  });

  it('equal pair: a legacy MILLISECOND stored value is scaled before comparing', () => {
    expect(decidir(pedido(MS), [espelho(MS)]).kind).toBe('igual');
  });

  it('near-miss: one microsecond ABOVE is the pollution → `gravar`', () => {
    expect(decidir(pedido(US + 1), [espelho(MS)])).toEqual({
      kind: 'gravar',
      armazenadoUs: US + 1,
      alvoUs: US,
    });
  });

  it('near-miss: one microsecond BELOW is `mais-antigo`, never raised', () => {
    expect(decidir(pedido(US - 1), [espelho(MS)])).toEqual({
      kind: 'mais-antigo',
      armazenadoUs: US - 1,
      alvoUs: US,
    });
  });

  it('a wall-clock-polluted value far ahead is lowered to the mirror max', () => {
    const paredeUs = US + 3_600_000_000;
    expect(decidir(pedido(paredeUs), [espelho(MS - 1), espelho(MS)])).toEqual({
      kind: 'gravar',
      armazenadoUs: paredeUs,
      alvoUs: US,
    });
  });

  it('absent or unreadable stored value → `gravar` with `armazenadoUs: null`', () => {
    expect(decidir(pedido(undefined), [espelho(MS)])).toEqual({
      kind: 'gravar',
      armazenadoUs: null,
      alvoUs: US,
    });
    expect(decidir(pedido('não é data'), [espelho(MS)]).kind).toBe('gravar');
  });

  it('no readable mirror clock → `sem-espelho`, whatever is stored', () => {
    expect(decidir(pedido(US), [])).toEqual({ kind: 'sem-espelho', armazenadoUs: US });
    expect(decidir(pedido(US), [espelho(null)]).kind).toBe('sem-espelho');
  });

  it('a missing pedido is `pedido-ausente` even with mirrors (orphan mirror)', () => {
    expect(decidir(null, [espelho(MS)])).toEqual({ kind: 'pedido-ausente' });
  });

  it('reads ONLY the projected fields, and decides correctly from a projected snapshot', () => {
    const lidosPedido = new Set<string>();
    const lidosEspelho = new Set<string>();
    // Data carrying exactly the projection: a field read outside it would come
    // back `undefined` from the masked reads in backfill.ts.
    const so = (campos: readonly string[], fonte: Record<string, unknown>) =>
      Object.fromEntries(campos.map((k) => [k, fonte[k]]));
    const d = decidir(
      leitor(so(PROJECAO_PEDIDO, { [CAMPO_PEDIDO]: US + 7, outro: 1 }), lidosPedido),
      [leitor(so(PROJECAO_ESPELHO, { [CAMPO_ESPELHO]: MS, status: 'paid' }), lidosEspelho)],
    );
    expect(d.kind).toBe('gravar');
    expect([...lidosPedido].every((k) => (PROJECAO_PEDIDO as readonly string[]).includes(k))).toBe(
      true,
    );
    expect(
      [...lidosEspelho].every((k) => (PROJECAO_ESPELHO as readonly string[]).includes(k)),
    ).toBe(true);
    expect(lidosPedido.size).toBeGreaterThan(0);
    expect(lidosEspelho.size).toBeGreaterThan(0);
  });
});

describe('pedidoDoEspelho', () => {
  it('maps a root pedido mirror to its pedido', () => {
    expect(pedidoDoEspelho('pedidos/P1/orderML/2000001')).toBe('pedidos/P1');
  });

  it('near-misses stay outside the population', () => {
    expect(pedidoDoEspelho('e2e_x/y/pedidos/P1/orderML/1')).toBeNull();
    expect(pedidoDoEspelho('pedidosx/P1/orderML/1')).toBeNull();
    expect(pedidoDoEspelho('pedidos/P1/orderMLx/1')).toBeNull();
    expect(pedidoDoEspelho('pedidos/P1/orderML/1/sub/S/orderML/2')).toBeNull();
    expect(pedidoDoEspelho('clientes/C1/orderML/1')).toBeNull();
  });
});

/** Firestore document-key order: segment by segment, then shorter first. */
function compararChaves(a: string, b: string): number {
  const sa = a.split('/');
  const sb = b.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i += 1) {
    if (sa[i] !== sb[i]) return sa[i]! < sb[i]! ? -1 : 1;
  }
  return sa.length - sb.length;
}

describe('faixaDosEspelhos', () => {
  const { inicio, fim } = faixaDosEspelhos('pedidos/P1');
  const dentro = (k: string) => compararChaves(k, inicio) >= 0 && compararChaves(k, fim) < 0;

  it('contains every mirror of the pedido', () => {
    for (const id of ['0', '2000001', 'zzz', '~', '\uf8ff']) {
      expect(dentro(`pedidos/P1/orderML/${id}`), id).toBe(true);
    }
  });

  it('excludes every other pedido’s mirrors, including id prefixes either side', () => {
    for (const p of ['P0', 'P10', 'P1-1', 'P1 ', 'P2', 'Q']) {
      expect(dentro(`pedidos/${p}/orderML/1`), p).toBe(false);
    }
  });

  it('bounds are even-segment document paths (a collection-group cursor needs one)', () => {
    expect(inicio.split('/').length % 2).toBe(0);
    expect(fim.split('/').length % 2).toBe(0);
  });
});

describe('AgrupadorPorPedido', () => {
  it('carries a pedido across page boundaries and closes it only when another pedido starts', () => {
    const g = new AgrupadorPorPedido<string>();
    // page 1 ends inside P2
    expect(g.adicionar('pedidos/P1', 'a')).toBeNull();
    expect(g.adicionar('pedidos/P2', 'b')).toEqual({ pedidoPath: 'pedidos/P1', espelhos: ['a'] });
    // page 2 continues P2
    expect(g.adicionar('pedidos/P2', 'c')).toBeNull();
    expect(g.adicionar('pedidos/P3', 'd')).toEqual({
      pedidoPath: 'pedidos/P2',
      espelhos: ['b', 'c'],
    });
    expect(g.encerrar()).toEqual({ pedidoPath: 'pedidos/P3', espelhos: ['d'] });
    expect(g.encerrar()).toBeNull();
  });

  it('near-miss ids are distinct groups', () => {
    const g = new AgrupadorPorPedido<string>();
    g.adicionar('pedidos/P1', 'a');
    expect(g.adicionar('pedidos/P10', 'b')).toEqual({ pedidoPath: 'pedidos/P1', espelhos: ['a'] });
  });

  it('nothing added → nothing to close', () => {
    expect(new AgrupadorPorPedido<string>().encerrar()).toBeNull();
  });
});
