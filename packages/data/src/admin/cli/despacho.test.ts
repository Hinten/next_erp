import { describe, expect, it } from 'vitest';

import {
  ArgumentoDespachoInvalidoError,
  DIAS_MAXIMO_DESPACHO,
  DIAS_PADRAO_DESPACHO,
  contarAplicacao,
  lerArgumentosDespacho,
  linhaDoPlano,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
  type PedidoDoProvedor,
} from './despacho';

const ESCRITA = { somenteLeitura: false } as const;
const LEITURA = { somenteLeitura: true } as const;

describe('lerArgumentosDespacho', () => {
  it('defaults to a dry run over every conta and the default window', () => {
    expect(lerArgumentosDespacho(['--project', 'proj-teste'], ESCRITA)).toEqual({
      ajuda: false,
      projeto: 'proj-teste',
      apply: false,
      contas: null,
      dias: DIAS_PADRAO_DESPACHO,
    });
  });

  it('reads --apply, repeated --conta (deduplicated) and --dias, in either flag form', () => {
    expect(
      lerArgumentosDespacho(
        [
          '--project=proj-teste',
          '--apply',
          '--conta',
          'c1',
          '--conta=c2',
          '--conta',
          'c1',
          '--dias',
          '7',
        ],
        ESCRITA,
      ),
    ).toEqual({ ajuda: false, projeto: 'proj-teste', apply: true, contas: ['c1', 'c2'], dias: 7 });
  });

  it('refuses a missing --project before anything else', () => {
    expect(() => lerArgumentosDespacho(['--apply'], ESCRITA)).toThrow(/--project/);
  });

  it('refuses unknown, repeated and valueless flags', () => {
    expect(() => lerArgumentosDespacho(['--project', 'p', '--aply'], ESCRITA)).toThrow(
      ArgumentoDespachoInvalidoError,
    );
    expect(() => lerArgumentosDespacho(['--project', 'p', '--project', 'q'], ESCRITA)).toThrow(
      /mais de uma vez/,
    );
    expect(() => lerArgumentosDespacho(['--project'], ESCRITA)).toThrow(/exige um valor/);
    expect(() => lerArgumentosDespacho(['--project', '--apply'], ESCRITA)).toThrow(
      /exige um valor/,
    );
    expect(() => lerArgumentosDespacho(['--project', 'p', '--apply=sim'], ESCRITA)).toThrow(
      /não recebe valor/,
    );
  });

  it('accepts --dias at both bounds and refuses just past them', () => {
    const dias = (v: string) => {
      const a = lerArgumentosDespacho(['--project', 'p', '--dias', v], ESCRITA);
      return a.ajuda ? null : a.dias;
    };
    expect(dias('1')).toBe(1);
    expect(dias(String(DIAS_MAXIMO_DESPACHO))).toBe(DIAS_MAXIMO_DESPACHO);
    for (const ruim of ['0', String(DIAS_MAXIMO_DESPACHO + 1), '07', '-3', '2.5', ' 5']) {
      expect(
        () => lerArgumentosDespacho(['--project', 'p', '--dias', ruim], ESCRITA),
        ruim,
      ).toThrow(/--dias/);
    }
  });

  it('refuses --apply on a read-only report instead of ignoring it', () => {
    expect(() => lerArgumentosDespacho(['--project', 'p', '--apply'], LEITURA)).toThrow(
      /somente leitura/,
    );
    // Near miss: the same report without --apply parses.
    expect(lerArgumentosDespacho(['--project', 'p'], LEITURA)).toMatchObject({ apply: false });
  });

  it('answers --help even beside an invalid flag', () => {
    expect(lerArgumentosDespacho(['--nada', '--help'], ESCRITA)).toEqual({ ajuda: true });
    expect(lerArgumentosDespacho(['-h'], LEITURA)).toEqual({ ajuda: true });
  });
});

const despachar = (chave: string, pedidoId: string): PedidoDoProvedor => ({
  chave,
  pedidoId,
  decisao: { despachar: true },
});
const fora = (chave: string, pedidoId: string, motivo: string): PedidoDoProvedor => ({
  chave,
  pedidoId,
  decisao: { despachar: false, motivo },
});

describe('planejarDespachoDaConta', () => {
  it('splits the orders to dispatch into pedidos to create and to update', () => {
    const plano = planejarDespachoDaConta(
      [
        despachar('o1', 'p1'),
        despachar('o2', 'p2'),
        fora('o3', 'p3', 'envio-shipped'),
        fora('o4', 'p4', 'envio-shipped'),
        fora('o5', 'p5', 'pedido-cancelled'),
      ],
      new Set(['p2', 'p3']),
    );
    expect(plano).toEqual({
      encontrados: 5,
      aDespachar: 2,
      pedidos: 2,
      criar: 1,
      atualizar: 1,
      ignoradosPorMotivo: { 'envio-shipped': 2, 'pedido-cancelled': 1 },
      alvos: [
        { chave: 'o1', pedidoId: 'p1', acao: 'criar' },
        { chave: 'o2', pedidoId: 'p2', acao: 'atualizar' },
      ],
    });
  });

  it('counts an order listed twice ONCE, and the first occurrence wins', () => {
    const plano = planejarDespachoDaConta(
      [despachar('o1', 'p1'), fora('o1', 'p1', 'envio-shipped'), despachar('o1', 'p1')],
      new Set(),
    );
    expect(plano.encontrados).toBe(1);
    expect(plano.alvos).toEqual([{ chave: 'o1', pedidoId: 'p1', acao: 'criar' }]);
    expect(plano.ignoradosPorMotivo).toEqual({});
  });

  it('folds two orders of one cart into ONE pedido, but keeps both orders as targets', () => {
    const plano = planejarDespachoDaConta(
      [despachar('o1', 'pack'), despachar('o2', 'pack')],
      new Set(),
    );
    expect(plano.aDespachar).toBe(2);
    expect(plano.pedidos).toBe(1);
    expect(plano.criar).toBe(1);
    expect(plano.alvos.map((a) => a.chave)).toEqual(['o1', 'o2']);
  });

  it('near miss: a pedido that exists but whose order is NOT to dispatch counts nowhere', () => {
    const plano = planejarDespachoDaConta([fora('o1', 'p1', 'envio-shipped')], new Set(['p1']));
    expect(plano).toMatchObject({ aDespachar: 0, pedidos: 0, criar: 0, atualizar: 0 });
  });

  it('near miss: an existing id of ANOTHER pedido does not turn a create into an update', () => {
    const plano = planejarDespachoDaConta([despachar('o1', 'p1')], new Set(['p10', 'P1']));
    expect(plano).toMatchObject({ criar: 1, atualizar: 0 });
  });

  it('an empty listing is an empty plan', () => {
    expect(planejarDespachoDaConta([], new Set())).toEqual({
      encontrados: 0,
      aDespachar: 0,
      pedidos: 0,
      criar: 0,
      atualizar: 0,
      ignoradosPorMotivo: {},
      alvos: [],
    });
  });
});

describe('pedidoIdsParaConferir', () => {
  it('asks only for the pedidos of orders to dispatch, each once', () => {
    expect(
      pedidoIdsParaConferir([
        despachar('o1', 'p1'),
        despachar('o2', 'p1'),
        fora('o3', 'p3', 'x'),
        despachar('o4', 'p4'),
      ]),
    ).toEqual(['p1', 'p4']);
  });
});

describe('contarAplicacao / linhaDoPlano', () => {
  it('tallies every outcome, zero included', () => {
    expect(
      contarAplicacao([
        { chave: 'a', pedidoId: 'p', desfecho: 'criado', detalhe: 'created' },
        { chave: 'b', pedidoId: 'p', desfecho: 'falha', detalhe: 'SomeError' },
        { chave: 'c', pedidoId: null, desfecho: 'falha', detalhe: 'SomeError' },
      ]),
    ).toEqual({ criado: 1, atualizado: 0, 'sem-mudanca': 0, ignorado: 0, falha: 2 });
  });

  it('prints counts and motivos only, in a stable order', () => {
    const plano = planejarDespachoDaConta(
      [despachar('o1', 'p1'), fora('o2', 'p2', 'z-motivo'), fora('o3', 'p3', 'a-motivo')],
      new Set(),
    );
    expect(linhaDoPlano('conta-1', plano)).toBe(
      'conta conta-1: 3 encontrados · 1 a despachar (1 pedidos) · criaria 1 · atualizaria 0 · fora: a-motivo=1, z-motivo=1',
    );
  });
});
