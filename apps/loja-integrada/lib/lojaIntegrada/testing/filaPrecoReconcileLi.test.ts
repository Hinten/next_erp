/**
 * `testing/filaPrecoReconcileLi.ts` (master plan step 13, PR 13-f3): the recording price queue
 * behind the REAL producer — it records, a repeated name is the SDK's already-exists (success to
 * the producer), `falhar` fires, the closed valve refuses — and the run seeded at `fila-preco`.
 * Invented values only; no call to Loja Integrada (the global `fetch` throws).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ORIGEM_TAREFA_PRECO_LI,
  type TarefaPrecoLi,
  reconcileEstoqueLojaIntegradaSchema,
  sincPrecoLojaIntegradaSchema,
  snapshotPrecoLiSchema,
} from '@delfrance/schemas';

import { LiTarefasDesligadasError, enfileirarTarefaPrecoLi } from '../preco/agendadorPreco';
import { FakeDb } from './fakeDb';
import {
  baldePrecoLi,
  entradaValidaPrecoLi,
  filaPrecoGravadora,
  raizPrecoLi,
  semearNaFilaPrecoLi,
} from './filaPrecoReconcileLi';
import { AGORA_RECONCILE_MS, CAMINHO_RUN_RECONCILE_LI, RUN_A } from './reconcileEstoqueLi';

beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('filaPrecoReconcileLi.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const tarefa = (produtoId: string) => ({
  contaId: 'C1',
  produtoId,
  origem: ORIGEM_TAREFA_PRECO_LI.reconcile,
  geracao: 0 as const,
  baixar: false,
  tabelaNormalId: 'tab-n',
  tabelaPromocionalId: null,
});

describe('filaPrecoGravadora', () => {
  it('records each task through the REAL producer, named and scheduled; a repeat is already-exists — success, recorded once', async () => {
    const g = filaPrecoGravadora();
    const agora = () => AGORA_RECONCILE_MS;
    await enfileirarTarefaPrecoLi(g.agendador, agora, tarefa('p1'), { janela: 7 });
    await enfileirarTarefaPrecoLi(g.agendador, agora, tarefa('p1'), { janela: 7 });
    await enfileirarTarefaPrecoLi(g.agendador, agora, tarefa('p2'), { janela: 7 });
    expect(g.tentativas).toHaveLength(3);
    expect(g.tentativas[0]).toBe(g.tentativas[1]);
    expect(g.enviadas.map((e) => e.tarefa.produtoId)).toEqual(['p1', 'p2']);
    expect(g.enviadas[0]?.tarefa).toMatchObject({ tipo: 'preco', janela: 7 });
  });

  it('`falhar` fires for the task it names, as thrown', async () => {
    const erro = new TypeError('falha injetada');
    const g = filaPrecoGravadora({
      falhar: (t: TarefaPrecoLi) => (t.produtoId === 'p2' ? erro : null),
    });
    await enfileirarTarefaPrecoLi(g.agendador, () => AGORA_RECONCILE_MS, tarefa('p1'));
    await expect(
      enfileirarTarefaPrecoLi(g.agendador, () => AGORA_RECONCILE_MS, tarefa('p2')),
    ).rejects.toBe(erro);
    expect(g.enviadas.map((e) => e.tarefa.produtoId)).toEqual(['p1']);
  });

  it('the closed sweep-only valve refuses every enqueue, the transport never reached', async () => {
    const g = filaPrecoGravadora({ desligado: true });
    await expect(
      enfileirarTarefaPrecoLi(g.agendador, () => AGORA_RECONCILE_MS, tarefa('p1')),
    ).rejects.toBeInstanceOf(LiTarefasDesligadasError);
    expect(g.tentativas).toEqual([]);
  });
});

describe('semearNaFilaPrecoLi', () => {
  it('a price-only run at fila-preco: the run document, each conta, its root of this run and its 32 buckets, each one its schema reads', () => {
    const fake = new FakeDb();
    semearNaFilaPrecoLi(fake, {
      contas: [
        {
          contaId: 'C1',
          candidatos: [{ i: '1001', p: 'p1', d: 5, h: '1111:0:2222:0' }],
          enviadosPreco: [{ i: '1001', h: '1111:0:2222:0', n: 1 }],
        },
      ],
    });
    expect(
      reconcileEstoqueLojaIntegradaSchema.parse(fake.ler(CAMINHO_RUN_RECONCILE_LI)),
    ).toMatchObject({ execucaoId: RUN_A, fase: 'fila', fasePreco: 'fila-preco', seq: 5 });
    expect(fake.ler('integracao/C1')).toMatchObject({
      ativo: true,
      tabelaNormalOuterRef: 'documents/listaDePrecos/tab-C1',
    });
    expect(sincPrecoLojaIntegradaSchema.parse(fake.ler(raizPrecoLi('C1')))).toMatchObject({
      execucaoPreco: { execucaoId: RUN_A, candidatos: [{ i: '1001' }] },
      enviadosPreco: [{ i: '1001', n: 1 }],
    });
    // 1001 → bucket 09, holding the candidate's valid entry.
    expect(snapshotPrecoLiSchema.parse(fake.ler(baldePrecoLi('C1', '09')))).toMatchObject({
      execucaoId: RUN_A,
      e: { '1001': entradaValidaPrecoLi('p1') },
    });
    expect(fake.idsEm('sincPrecoLojaIntegrada/C1/snapshot')).toHaveLength(32);
  });
});
