/**
 * The progress of an "Atualizar preços" request, written by the REAL reconcile: a whole run over the
 * GOLDEN world, its sends counted one by one, and each way a request is dropped. Its situation is
 * read through the same reader the status route uses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  DESFECHO_ENVIO_ATUALIZACAO_LI,
  FASE_RECONCILE_ESTOQUE_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../../core/contaCache';
import { type AmbienteLi, CANARIO_ENV_LI, VALVULA_ENV_LI } from '../../core/valvulas';
import {
  LINHA_ANDAMENTO_NAO_SALVO_LI,
  contarEnvioDaAtualizacaoPrecoLi,
} from '../../preco/andamentoPrecoLi';
import { idExecucaoPrecoLi } from '../../preco/atualizacaoPrecoLi';
import { lerAndamentoAtualizacaoPrecoLi } from '../../preco/situacaoPrecoLi';
import { type DocData, grpc, increment } from '../../testing/fakeDb';
import { filaPrecoGravadora } from '../../testing/filaPrecoReconcileLi';
import { lojaPrecoReconcileLi } from '../../testing/lojaPrecoReconcileLi';
import { linhaPrecoLi } from '../../testing/precoLi';
import {
  AGORA_RECONCILE_MS,
  CAMINHO_RUN_RECONCILE_LI,
  RUN_A,
} from '../../testing/reconcileEstoqueLi';
import {
  AMBIENTE_ESTOQUE_LIGADO_LI,
  CONTA_PRECO_A,
  mundoReconcilePrecoLi,
} from '../../testing/reconcilePrecoLi';
import { type ResultadoReconcileLi, despacharReconcileEstoqueLi } from './despachoReconcile';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_RECONCILE_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('despachoReconcile.progresso.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const PRECO_ON: AmbienteLi = {
  ...AMBIENTE_ESTOQUE_LIGADO_LI,
  [VALVULA_ENV_LI.preco]: 'on',
  [CANARIO_ENV_LI.preco]: '*',
};
const PEDIDO = { contaId: CONTA_PRECO_A, permitirBaixar: false } as const;
const idEm = (agoraMs: number) => idExecucaoPrecoLi({ ...PEDIDO, agoraMs });
const ID = idEm(AGORA_RECONCILE_MS);
const COLECAO = 'atualizacoesPrecoLojaIntegrada/';
const caminho = (id: string) => `${COLECAO}${id}`;

/** The GOLDEN world: five askable children of CONTA_PRECO_A, each shown UNDER its target. */
function mundo(ambiente: AmbienteLi = PRECO_ON) {
  const m = mundoReconcilePrecoLi({
    ambiente,
    passos: { porLeituraMs: 0, porChamadaMs: 0, entreFatiasMs: 0 },
  });
  const loja = lojaPrecoReconcileLi({
    linhas: [1001, 1002, 1003, 1004, 1007, 2001].map(
      (id) => [id, linhaPrecoLi(id, { cheio: '0.0100' })] as const,
    ),
  });
  const preco = filaPrecoGravadora();
  const buscar: typeof fetch = (entrada, init) => {
    const texto =
      typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
    return new URL(texto).pathname.startsWith('/v1/produto_preco')
      ? loja.fetch(entrada, init)
      : m.plataforma.fetch(entrada, init);
  };
  const fatia = (seq: number, o: { id?: string; pedido?: boolean } = {}) =>
    despacharReconcileEstoqueLi(
      m.db,
      {
        tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
        execucaoId: o.id ?? ID,
        seq,
        ...(seq === 0 && o.pedido !== false ? { precoSolicitado: PEDIDO } : {}),
      },
      m.deps({
        inicioMs: m.relogio.agora,
        lerPrecosPorIdLi,
        fetch: buscar,
        agendadorPreco: () => preco.agendador,
      }),
    );
  const andamento = (id = ID, agoraMs = m.relogio.agora) =>
    lerAndamentoAtualizacaoPrecoLi(m.db, { contaId: CONTA_PRECO_A, execucaoId: id, agoraMs });
  const cadeia = async (
    o: { id?: string; pedido?: boolean } = {},
    aposFatia: () => Promise<void> = () => Promise.resolve(),
  ): Promise<ResultadoReconcileLi> => {
    let seq = 0;
    for (let n = 0; n < 80; n += 1) {
      const r = await fatia(seq, o);
      await aposFatia();
      if (r.kind !== 'continua') return r;
      seq = r.seq;
    }
    throw new Error('a cadeia não terminou');
  };
  return { m, preco, fatia, cadeia, andamento };
}

describe('a run that serves the request', () => {
  it(
    '⭐ reading, then sending over a total that never grows, then done — each send counted once',
    { timeout: 60_000 },
    async () => {
      const { m, preco, cadeia, andamento } = mundo();
      const totais: number[] = [];
      const situacoes = new Set<string>();
      const fim = await cadeia({}, async () => {
        const a = await andamento();
        situacoes.add(a?.situacao ?? 'nada');
        if (a?.envios != null) totais.push(a.envios.total);
      });
      expect(fim).toEqual({ kind: 'encerrado' });
      expect(situacoes).toEqual(new Set(['lendo', 'enviando']));

      const enviadas = preco.enviadas.map((e) => e.tarefa);
      expect(enviadas.length).toBeGreaterThan(1);
      expect(new Set(totais)).toEqual(new Set([enviadas.length]));
      expect(await andamento()).toMatchObject({
        situacao: 'enviando',
        etapa: 'fim',
        modo: 'on',
        interrompida: false,
        leitura: { diferentes: enviadas.length },
        envios: { total: enviadas.length, enviados: 0, pendentes: enviadas.length },
      });

      // The queue delivers each send twice; the last one is refused for good.
      for (const [i, tarefa] of enviadas.entries()) {
        const ultima = i === enviadas.length - 1;
        for (let vez = 0; vez < 2; vez += 1) {
          await contarEnvioDaAtualizacaoPrecoLi(
            m.db,
            tarefa,
            {
              situacao: SITUACAO_RESULTADO_PRECO_LI.enviado,
              codigo: 'escrito',
              motivo: null,
              mensagem: 'x',
              antes: null,
              alvo: null,
              tentativa: vez,
            },
            ultima ? DESFECHO_ENVIO_ATUALIZACAO_LI.falhas : DESFECHO_ENVIO_ATUALIZACAO_LI.enviados,
            { agoraMs: m.relogio.agora, increment },
          );
        }
      }
      expect(await andamento()).toMatchObject({
        situacao: 'concluida',
        envios: { enviados: enviadas.length - 1, falhas: 1, pendentes: 0 },
      });
    },
  );

  it(
    '⚠️ the take’s own progress write is lost ⇒ the next checkpoint says the run began, and it reads as running to its sends',
    { timeout: 60_000 },
    async () => {
      const { m, preco, cadeia, andamento } = mundo();
      // One lost write: the outage ends with the WARNING it leaves.
      m.fake.falharEscrita(caminho(ID), grpc(14, 'UNAVAILABLE'));
      const avisos: string[] = [];
      vi.spyOn(m.deps().logger, 'warn').mockImplementation((msg) => {
        if (msg !== LINHA_ANDAMENTO_NAO_SALVO_LI) return;
        avisos.push(msg);
        m.fake.falharEscrita(caminho(ID), null);
      });
      const situacoes = new Set<string>();
      expect(
        await cadeia({}, async () => {
          situacoes.add((await andamento())?.situacao ?? 'nada');
        }),
      ).toEqual({ kind: 'encerrado' });
      // It was the take's: the first write that landed rode a checkpoint.
      expect(avisos).toHaveLength(1);
      expect(m.fake.escritas.find((e) => e.caminho === caminho(ID))?.lote).toBeDefined();
      expect(situacoes).toEqual(new Set(['lendo', 'enviando']));
      expect(await andamento()).toMatchObject({
        situacao: 'enviando',
        iniciadaEmMs: AGORA_RECONCILE_MS,
        envios: { total: preco.enviadas.length },
      });
    },
  );

  it(
    'each checkpoint writes the progress in its OWN batch, beside the run document',
    { timeout: 60_000 },
    async () => {
      const { m, cadeia } = mundo();
      await cadeia();
      const doPedido = m.fake.escritas.filter((e) => e.caminho === caminho(ID));
      const emLote = doPedido.filter((e) => e.lote !== undefined);
      expect(emLote.length).toBeGreaterThan(1);
      for (const e of emLote) {
        expect(
          m.fake.escritas.some((o) => o.lote === e.lote && o.caminho === CAMINHO_RUN_RECONCILE_LI),
        ).toBe(true);
      }
    },
  );

  it(
    '⚠️ NEAR-MISS: the same run with no request writes no progress at all',
    { timeout: 60_000 },
    async () => {
      const { m, cadeia } = mundo();
      expect(await cadeia({ id: RUN_A, pedido: false })).toEqual({ kind: 'encerrado' });
      expect(m.fake.escritas.filter((e) => e.caminho.startsWith(COLECAO))).toEqual([]);
    },
  );
});

describe('a request no run served', () => {
  const RUN_NO_CAMINHO = (over: DocData = {}): DocData => ({
    execucaoId: RUN_A,
    iniciadoEmMs: AGORA_RECONCILE_MS - 3_600_000,
    emExecucaoAteMs: AGORA_RECONCILE_MS + 3_600_000,
    seq: 4,
    fase: FASE_RECONCILE_ESTOQUE_LI.li,
    contas: [CONTA_PRECO_A],
    idxConta: 0,
    walk: { ultimoDocPath: 'produtos/a/produtolojaintegrada/l1', concluida: true },
    candidatos: [],
    proximoSlotMs: null,
    contadores: {},
    ...over,
  });

  it('⭐ another run started first ⇒ descartada, and the one write is the request’s own', async () => {
    const { m, fatia, andamento } = mundo();
    m.fake.seed(CAMINHO_RUN_RECONCILE_LI, RUN_NO_CAMINHO());
    expect(await fatia(0)).toEqual({ kind: 'ocupado' });
    expect(await andamento()).toMatchObject({
      situacao: 'descartada',
      causaDescarte: 'outra-execucao',
    });
    expect(m.fake.escritas.map((e) => e.caminho)).toEqual([caminho(ID)]);
  });

  it('that write failing drops the request all the same: no retry, no throw', async () => {
    const { m, fatia } = mundo();
    m.fake.seed(CAMINHO_RUN_RECONCILE_LI, RUN_NO_CAMINHO());
    m.fake.falharEscrita(caminho(ID), grpc(14, 'UNAVAILABLE'));
    expect(await fatia(0)).toEqual({ kind: 'ocupado' });
  });

  it('⚠️ NEAR-MISS: the run in the way serves the SAME request ⇒ it follows that run, not a drop', async () => {
    const { m, fatia, andamento } = mundo();
    const anterior = idEm(AGORA_RECONCILE_MS - 60_000);
    m.fake.seed(
      CAMINHO_RUN_RECONCILE_LI,
      RUN_NO_CAMINHO({
        execucaoId: anterior,
        precoSolicitado: { execucaoId: anterior, ...PEDIDO },
        contadores: { precoNoRun: 1 },
      }),
    );
    expect(await fatia(0)).toEqual({ kind: 'ocupado' });
    expect(m.fake.ler(caminho(ID))).toMatchObject({ atendidaPorExecucaoId: anterior });
    expect((await andamento())?.situacao).toBe('aguardando');
  });

  it('the price sending off in the functions ⇒ descartada for preco-inativo', async () => {
    const { fatia, andamento } = mundo(AMBIENTE_ESTOQUE_LIGADO_LI);
    await fatia(0);
    expect(await andamento()).toMatchObject({
      situacao: 'descartada',
      causaDescarte: 'preco-inativo',
    });
  });
});
