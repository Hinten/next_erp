import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { LiNotFoundError } from '@delfrance/integrations-loja-integrada';
import {
  COLECAO_PEDIDOS_MANUAIS_LI,
  NOTIFICACAO_RESILIENCIA_STATUS,
  STATUS_PEDIDO_MANUAL_LI,
  TIPO_TAREFA_PEDIDO_MANUAL_LI,
} from '@delfrance/schemas';
import {
  TASK_MAX_ATTEMPTS,
  reprocessarNotificacoesLi,
  type DepsTarefaLi,
} from '../notificacoes/notificacao';
import { FakeDb, arrayUnion, asDb, grpc, increment } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_LIGADO,
  gravadorDeLog,
  loggerEspiao,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import { COLECAO_NOTIFICACOES_LI } from '../testing/notificacoes';
import { despacharPedidoManualLi } from './despacharPedidoManualLi';
import { idPedidoLi } from './orderIdsLi';
import { registrarPedidoManualLi } from './solicitacaoPedidoManualLi';

const CONTA = 'conta-li';
const SOLICITACAO = '1ab4a591-4d63-4e29-b917-d659fc8a7684';
const PATH = `${COLECAO_PEDIDOS_MANUAIS_LI}/${SOLICITACAO}`;
const TAREFA = { tipo: TIPO_TAREFA_PEDIDO_MANUAL_LI, solicitacaoId: SOLICITACAO };

function deps(importador: DepsTarefaLi['importador'], tentativa: number): DepsTarefaLi {
  return {
    ambiente: AMBIENTE_LIGADO,
    importador,
    increment,
    arrayUnion,
    viaCep: { buscarCep: () => Promise.reject(new Error('consulta de CEP inesperada')) },
    agoraMs: () => AGORA_MS,
    esperar: () => Promise.resolve(),
    logger: loggerEspiao().logger,
    registro: { fluxo: 'pedido-manual', tentativa, escrever: gravadorDeLog().escrever },
  };
}

async function bancoComSolicitacao() {
  const fake = new FakeDb();
  seedConta(fake, CONTA);
  seedCredencial(fake, CONTA);
  const db = asDb(fake);
  await registrarPedidoManualLi(
    db,
    CONTA,
    'operador',
    { solicitacaoId: SOLICITACAO, numero: '123' },
    AGORA_MS,
  );
  return { db, fake };
}

beforeEach(() => __resetAllReadCaches());

describe('manual order task', () => {
  it('uses the account and order from the request and skips terminal redeliveries', async () => {
    const { db, fake } = await bancoComSolicitacao();
    const importar = vi
      .fn<NonNullable<DepsTarefaLi['importador']>>()
      .mockResolvedValue({ kind: 'importado' });
    const esperado = { solicitacaoId: SOLICITACAO, status: STATUS_PEDIDO_MANUAL_LI.sincronizado };
    expect(await despacharPedidoManualLi(db, TAREFA, 0, deps(importar, 0))).toEqual(esperado);
    expect(await despacharPedidoManualLi(db, TAREFA, 1, deps(importar, 1))).toEqual(esperado);
    expect(importar).toHaveBeenCalledExactlyOnceWith(
      db,
      expect.objectContaining({ integracaoId: CONTA }),
      expect.objectContaining({ contaId: CONTA, numero: '123', origem: 'manual' }),
      expect.objectContaining({ tentativa: 0 }),
    );
    expect(fake.ler(PATH)?.status).toBe(esperado.status);
    expect(idPedidoLi(CONTA, 123)).not.toBe(idPedidoLi('outra-conta', 123));
  });

  it('returns a missing order as a terminal result', async () => {
    const { db, fake } = await bancoComSolicitacao();
    const erro = new LiNotFoundError({
      status: 404,
      operacao: 'buscarPedido',
      caminho: '/v1/pedido/123/',
      correlationId: 'correlacao',
      refCredencial: 'a.1',
    });
    const importar = vi.fn<NonNullable<DepsTarefaLi['importador']>>().mockRejectedValue(erro);
    await despacharPedidoManualLi(db, TAREFA, 0, deps(importar, 0));
    expect(fake.ler(PATH)?.status).toBe(STATUS_PEDIDO_MANUAL_LI.pedidoInexistente);
  });

  it('keeps the request pending through transient retries and reports exhaustion', async () => {
    const { db, fake } = await bancoComSolicitacao();
    const erro = grpc(14, 'Firestore temporariamente indisponível');
    const importar = vi.fn<NonNullable<DepsTarefaLi['importador']>>().mockRejectedValue(erro);
    await expect(despacharPedidoManualLi(db, TAREFA, 0, deps(importar, 0))).rejects.toBe(erro);
    expect(fake.ler(PATH)?.status).toBe(STATUS_PEDIDO_MANUAL_LI.pendente);
    const ultima = TASK_MAX_ATTEMPTS - 1;
    await despacharPedidoManualLi(db, TAREFA, ultima, deps(importar, ultima));
    expect(fake.ler(PATH)?.status).toBe(STATUS_PEDIDO_MANUAL_LI.tentativasEsgotadas);
  });

  it('re-drives a later request even when a previous request for the same order was parked', async () => {
    const { db, fake } = await bancoComSolicitacao();
    const novoId = '1ab4a591-4d63-4e29-b917-d659fc8a7685';
    await registrarPedidoManualLi(
      db,
      CONTA,
      'operador',
      { solicitacaoId: novoId, numero: '123' },
      AGORA_MS,
    );
    const importar = vi
      .fn<NonNullable<DepsTarefaLi['importador']>>()
      .mockRejectedValueOnce(
        new LiNotFoundError({
          status: 404,
          operacao: 'buscarPedido',
          caminho: '/v1/pedido/123/',
          correlationId: 'correlacao',
          refCredencial: 'a.1',
        }),
      )
      .mockRejectedValueOnce(grpc(14, 'Firestore temporariamente indisponível'))
      .mockResolvedValue({ kind: 'importado' });

    await despacharPedidoManualLi(db, TAREFA, 0, deps(importar, 0));
    const ultima = TASK_MAX_ATTEMPTS - 1;
    await despacharPedidoManualLi(
      db,
      { ...TAREFA, solicitacaoId: novoId },
      ultima,
      deps(importar, ultima),
    );

    const notificacaoAntiga = `${CONTA}:123:manual:-:${SOLICITACAO}`;
    const notificacaoNova = `${CONTA}:123:manual:-:${novoId}`;
    expect(fake.idsEm(COLECAO_NOTIFICACOES_LI)).toEqual([notificacaoAntiga, notificacaoNova]);
    expect(fake.ler(`${COLECAO_NOTIFICACOES_LI}/${notificacaoNova}`)).toMatchObject({
      status: NOTIFICACAO_RESILIENCIA_STATUS.failed,
      solicitacaoId: novoId,
    });

    const sweep = await reprocessarNotificacoesLi(
      db,
      { now: Date.now() + 1_000, olderThanMs: 0 },
      deps(importar, 0),
    );
    expect(sweep.processed).toBe(1);
    expect(importar).toHaveBeenLastCalledWith(
      db,
      expect.objectContaining({ integracaoId: CONTA }),
      expect.objectContaining({ solicitacaoId: novoId }),
      expect.anything(),
    );
    expect(fake.idsEm(COLECAO_NOTIFICACOES_LI)).toEqual([notificacaoAntiga]);
  });

  it('preserves a terminal result written by another dispatch', async () => {
    const { db, fake } = await bancoComSolicitacao();
    const importar: NonNullable<DepsTarefaLi['importador']> = () => {
      fake.seed(PATH, { ...fake.ler(PATH), status: STATUS_PEDIDO_MANUAL_LI.sincronizado });
      return Promise.resolve({ kind: 'sem-mudanca' });
    };
    const resultado = await despacharPedidoManualLi(db, TAREFA, 0, deps(importar, 0));
    expect(resultado.status).toBe(STATUS_PEDIDO_MANUAL_LI.sincronizado);
    expect(fake.ler(PATH)?.status).toBe(resultado.status);
  });
});
