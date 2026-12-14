/**
 * The run's orchestration over FAKE ports: what a dry run reads and never
 * imports, what an apply imports and how each outcome is tallied, the history
 * fallback, and which failures stay inside one conta or one order and which
 * abort the run. Synthetic contas, numeros and outcomes only. The real
 * bindings (`portasDaProducaoLi`) are glue over the context loader, the
 * pipeline and a masked `getAll`, each pinned by its own suite.
 */
import { LiConfigError, type PedidoBuscaLinhaLi } from '@delfrance/integrations-loja-integrada';
import { describe, expect, it } from 'vitest';

import { LiContaParadaError, LiCredencialAusenteError } from '../core/erros';
import type { ResultadoNotificacaoLi } from '../notificacoes/notificacao';
import { grpc } from '../testing/fakeDb';
import type { ModoHistoricoLi } from './estadoPedidoLi';
import { LiHistoricoIncompletoError } from './importarPedido';
import { limiteDeBootstrapLi } from './janelaPoll';
import { idPedidoLi } from './orderIdsLi';
import { LiPedidoPagoSemEnderecoError } from './pedidoPagoSemEndereco';
import {
  type PortasPedidosADespacharLi,
  executarPedidosADespacharLi,
} from './pedidosADespacharExecucao';

const AGORA_MS = Date.UTC(2026, 0, 20, 12, 0, 0);

type Resposta = ResultadoNotificacaoLi | Error;

interface Cenario {
  readonly contas: readonly { readonly integracaoId: string; readonly ativo: boolean }[];
  /** Rows per conta, or the error its listing throws. */
  readonly linhas: Readonly<Record<string, readonly PedidoBuscaLinhaLi[] | Error>>;
  /** Pedido ids that already exist (built with `idPedidoLi`). */
  readonly existentes?: readonly string[];
  /** The error the existence read throws, if any. */
  readonly falhaNaExistencia?: Error;
  /** `<conta>:<numero>` → one answer per call, in order. */
  readonly respostas?: Readonly<Record<string, readonly Resposta[]>>;
}

function montar(c: Cenario) {
  const chamadas = {
    listarLinhas: [] as { integracaoId: string; since: string }[],
    importar: [] as { integracaoId: string; numero: string; modo: ModoHistoricoLi }[],
  };
  const restantes = new Map(Object.entries(c.respostas ?? {}).map(([k, v]) => [k, [...v]]));
  const portas: PortasPedidosADespacharLi = {
    listarContas: () =>
      Promise.resolve(
        c.contas.map((conta) => ({
          ...conta,
          nome: conta.integracaoId,
          depositoId: null,
          tabelaNormalId: null,
          tabelaPromocionalId: null,
        })),
      ),
    listarLinhas(integracaoId, since) {
      chamadas.listarLinhas.push({ integracaoId, since });
      const linhas = c.linhas[integracaoId] ?? [];
      return linhas instanceof Error ? Promise.reject(linhas) : Promise.resolve(linhas);
    },
    pedidosExistentes(ids) {
      if (c.falhaNaExistencia) return Promise.reject(c.falhaNaExistencia);
      const existentes = new Set(c.existentes ?? []);
      return Promise.resolve(new Set(ids.filter((id) => existentes.has(id))));
    },
    importar(integracaoId, numero, modo) {
      chamadas.importar.push({ integracaoId, numero, modo });
      const fila = restantes.get(`${integracaoId}:${numero}`);
      const proxima = fila?.shift();
      if (proxima === undefined) {
        return Promise.reject(new TypeError(`no scripted answer for ${integracaoId}:${numero}`));
      }
      return proxima instanceof Error ? Promise.reject(proxima) : Promise.resolve(proxima);
    },
  };
  const linhasDeSaida: string[] = [];
  const evidencia: Record<string, unknown>[] = [];
  const saida = {
    linha: (t: string) => linhasDeSaida.push(t),
    evidencia: (r: Record<string, unknown>) => evidencia.push(r),
  };
  return { portas, saida, chamadas, linhasDeSaida, evidencia };
}

const pago = (numero: number): PedidoBuscaLinhaLi => ({
  numero,
  situacao: { codigo: 'pedido_pago' },
});
const comCodigo = (numero: number, codigo: string): PedidoBuscaLinhaLi => ({
  numero,
  situacao: { codigo },
});

const opcoes = (o: Partial<{ apply: boolean; contas: string[] | null; dias: number }> = {}) => ({
  apply: o.apply ?? false,
  contas: o.contas ?? null,
  dias: o.dias ?? 15,
  agoraMs: AGORA_MS,
});

const pedidoSemEndereco = (numero: string) =>
  new LiPedidoPagoSemEnderecoError({
    integracaoId: 'conta-a',
    lojaNome: 'Loja A',
    pedidoId: 'p',
    numero,
    relogioUs: 1,
  });

describe('executarPedidosADespacharLi — the dry run', () => {
  const cenario: Cenario = {
    contas: [
      { integracaoId: 'conta-a', ativo: true },
      { integracaoId: 'conta-b', ativo: false },
      { integracaoId: 'conta-c', ativo: true },
    ],
    linhas: {
      'conta-a': [
        pago(1),
        comCodigo(2, 'faturado'),
        comCodigo(3, 'pedido_enviado'),
        comCodigo(2, 'faturado'),
        comCodigo(4, 'pronto_para_retirada'),
        { numero: 0, situacao: { codigo: 'pedido_pago' } },
        { numero: 5 },
      ],
      'conta-c': [],
    },
    existentes: [idPedidoLi('conta-a', 1)],
  };

  it('lists every ACTIVE conta from now − dias, plans each, and imports nothing', async () => {
    const m = montar(cenario);
    const resumo = await executarPedidosADespacharLi(opcoes(), m.portas, m.saida);

    const since = limiteDeBootstrapLi(AGORA_MS, 15 * 24);
    expect(m.chamadas.listarLinhas).toEqual([
      { integracaoId: 'conta-a', since },
      { integracaoId: 'conta-c', since },
    ]);
    expect(m.chamadas.importar).toEqual([]);
    expect(resumo).toEqual({
      contas: 2,
      contasComErro: 0,
      encontrados: 6,
      aDespachar: 2,
      pedidos: 2,
      criar: 1,
      atualizar: 1,
      aplicacao: null,
    });
  });

  it('writes the plan with its motivos and its targets (ids only) to the evidence and the console', async () => {
    const m = montar(cenario);
    await executarPedidosADespacharLi(opcoes(), m.portas, m.saida);

    const plano = m.evidencia.find((r) => r.kind === 'plano' && r.integracaoId === 'conta-a');
    expect(plano).toEqual({
      kind: 'plano',
      integracaoId: 'conta-a',
      encontrados: 6,
      aDespachar: 2,
      pedidos: 2,
      criar: 1,
      atualizar: 1,
      ignoradosPorMotivo: {
        'numero-invalido': 1,
        'situacao-desconhecida': 1,
        'situacao-pedido_enviado': 1,
        'situacao-pronto_para_retirada': 1,
      },
      alvos: [
        { numero: '1', pedidoId: idPedidoLi('conta-a', 1), acao: 'atualizar' },
        { numero: '2', pedidoId: idPedidoLi('conta-a', 2), acao: 'criar' },
      ],
    });
    expect(m.evidencia[0]).toMatchObject({ kind: 'contas', inativasFora: 1, dias: 15 });
    expect(m.linhasDeSaida.some((l) => l.startsWith('conta conta-a: 6 encontrados'))).toBe(true);
    expect(m.linhasDeSaida.some((l) => l.includes('1 inativa(s) fora'))).toBe(true);
    expect(m.evidencia.some((r) => r.kind === 'resultado')).toBe(false);
  });

  it('--dias moves the search’s lower bound', async () => {
    const m = montar(cenario);
    await executarPedidosADespacharLi(opcoes({ dias: 3 }), m.portas, m.saida);
    expect(m.chamadas.listarLinhas[0]?.since).toBe(limiteDeBootstrapLi(AGORA_MS, 72));
  });
});

describe('executarPedidosADespacharLi — the apply', () => {
  const linhas = [pago(1), pago(2), pago(5), pago(6), pago(7), pago(8), pago(9)];
  const cenario: Cenario = {
    contas: [{ integracaoId: 'conta-a', ativo: true }],
    linhas: { 'conta-a': linhas },
    existentes: [idPedidoLi('conta-a', 1), idPedidoLi('conta-a', 5)],
    respostas: {
      'conta-a:1': [{ kind: 'importado' }],
      'conta-a:2': [{ kind: 'importado' }],
      'conta-a:5': [{ kind: 'sem-mudanca' }],
      'conta-a:6': [
        new LiHistoricoIncompletoError('conta-a', 6, ['numero-divergente']),
        { kind: 'importado' },
      ],
      'conta-a:7': [pedidoSemEndereco('7')],
      'conta-a:8': [{ kind: 'adiado', motivo: 'conta-parada' }],
      'conta-a:9': [grpc(14, 'UNAVAILABLE')],
    },
  };

  it('imports each order through the pipeline once, strict — degraded only after a history hole', async () => {
    const m = montar(cenario);
    await executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida);
    expect(m.chamadas.importar.map((c) => `${c.numero}:${c.modo}`)).toEqual([
      '1:estrito',
      '2:estrito',
      '5:estrito',
      '6:estrito',
      '6:degradado',
      '7:estrito',
      '8:estrito',
      '9:estrito',
    ]);
  });

  it('tallies each outcome: criado/atualizado by the plan, the rest by the pipeline’s kind', async () => {
    const m = montar(cenario);
    const resumo = await executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida);

    const porNumero = Object.fromEntries(
      m.evidencia
        .filter((r) => r.kind === 'resultado')
        .map((r) => [r.numero, `${String(r.desfecho)}:${String(r.detalhe)}`]),
    );
    expect(porNumero).toEqual({
      '1': 'atualizado:importado',
      '2': 'criado:importado',
      '5': 'sem-mudanca:sem-mudanca',
      '6': 'criado:importado',
      '7': 'falha:LiPedidoPagoSemEnderecoError',
      '8': 'ignorado:adiado/conta-parada',
      '9': 'falha:grpc/14',
    });
    expect(m.evidencia.find((r) => r.numero === '6')).toMatchObject({
      modoHistorico: 'degradado',
    });
    expect(resumo.aplicacao).toEqual({
      criado: 2,
      atualizado: 1,
      'sem-mudanca': 1,
      ignorado: 1,
      falha: 2,
    });
    expect(
      m.linhasDeSaida.includes(
        'conta conta-a: criados 2 · atualizados 1 · sem mudança 1 · ignorados 1 · falhas 2',
      ),
    ).toBe(true);
  });

  it('a history hole that survives the degraded run too is a falha, not a third import', async () => {
    const m = montar({
      ...cenario,
      linhas: { 'conta-a': [pago(6)] },
      respostas: {
        'conta-a:6': [
          new LiHistoricoIncompletoError('conta-a', 6, ['numero-divergente']),
          new LiHistoricoIncompletoError('conta-a', 6, ['numero-divergente']),
        ],
      },
    });
    const resumo = await executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida);
    expect(m.chamadas.importar).toHaveLength(2);
    expect(resumo.aplicacao?.falha).toBe(1);
  });

  it('⚠️ an error no containment names aborts the run: our own LiConfigError', async () => {
    const m = montar({
      ...cenario,
      linhas: { 'conta-a': [pago(1), pago(2)] },
      respostas: {
        'conta-a:1': [new LiConfigError('maxPaginas', { operacao: 'x', refCredencial: null })],
        'conta-a:2': [{ kind: 'importado' }],
      },
    });
    await expect(
      executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida),
    ).rejects.toBeInstanceOf(LiConfigError);
    expect(m.chamadas.importar).toHaveLength(1);
  });

  it('⚠️ an unknown error aborts the run too (a TypeError)', async () => {
    const m = montar({
      ...cenario,
      linhas: { 'conta-a': [pago(1)] },
      respostas: { 'conta-a:1': [new TypeError('bug')] },
    });
    await expect(
      executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('executarPedidosADespacharLi — which contas, and conta-wide failures', () => {
  it('a conta the context refuses is reported with its hint, and the next conta still runs', async () => {
    const m = montar({
      contas: [
        { integracaoId: 'conta-a', ativo: true },
        { integracaoId: 'conta-c', ativo: true },
      ],
      linhas: {
        'conta-a': new LiContaParadaError('conta-a', 401, 0),
        'conta-c': [pago(1)],
      },
      respostas: { 'conta-c:1': [{ kind: 'importado' }] },
    });
    const resumo = await executarPedidosADespacharLi(opcoes({ apply: true }), m.portas, m.saida);

    expect(m.evidencia).toContainEqual({
      kind: 'conta-erro',
      integracaoId: 'conta-a',
      erro: 'LiContaParadaError',
    });
    expect(
      m.linhasDeSaida.some((l) => l.startsWith('conta conta-a: NÃO LIDA') && l.includes('token')),
    ).toBe(true);
    expect(m.chamadas.importar.map((c) => c.integracaoId)).toEqual(['conta-c']);
    expect(resumo).toMatchObject({ contas: 2, contasComErro: 1, aDespachar: 1 });
  });

  it('a gRPC failure of the existence read is that conta’s, by its code', async () => {
    const m = montar({
      contas: [{ integracaoId: 'conta-a', ativo: true }],
      linhas: { 'conta-a': [pago(1)] },
      falhaNaExistencia: grpc(14, 'UNAVAILABLE'),
    });
    const resumo = await executarPedidosADespacharLi(opcoes(), m.portas, m.saida);
    expect(m.evidencia).toContainEqual({
      kind: 'conta-erro',
      integracaoId: 'conta-a',
      erro: 'grpc/14',
    });
    expect(resumo.contasComErro).toBe(1);
  });

  it('⚠️ an unknown error while listing aborts the run', async () => {
    const m = montar({
      contas: [{ integracaoId: 'conta-a', ativo: true }],
      linhas: { 'conta-a': new TypeError('bug') },
    });
    await expect(executarPedidosADespacharLi(opcoes(), m.portas, m.saida)).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it('--conta: an unknown id is an error line, an inactive one is still asked (the context refuses it)', async () => {
    const m = montar({
      contas: [
        { integracaoId: 'conta-a', ativo: true },
        { integracaoId: 'conta-b', ativo: false },
      ],
      linhas: { 'conta-b': new LiCredencialAusenteError('conta-b') },
    });
    const resumo = await executarPedidosADespacharLi(
      opcoes({ contas: ['conta-b', 'conta-x'] }),
      m.portas,
      m.saida,
    );
    expect(m.chamadas.listarLinhas.map((c) => c.integracaoId)).toEqual(['conta-b']);
    expect(m.evidencia.filter((r) => r.kind === 'conta-erro')).toEqual([
      { kind: 'conta-erro', integracaoId: 'conta-x', erro: 'conta-inexistente' },
      { kind: 'conta-erro', integracaoId: 'conta-b', erro: 'LiCredencialAusenteError' },
    ]);
    expect(resumo).toMatchObject({ contas: 2, contasComErro: 2 });
  });
});
