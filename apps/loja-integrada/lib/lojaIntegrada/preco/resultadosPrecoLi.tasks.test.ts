/**
 * The saved result of a manual price send, against the real emulators (`ci-loja-integrada.yml`).
 *
 *   enfileirarTarefaPrecoLi with the codebase's own producer root   what the push does per child
 *     → the region-qualified `filaPrecoLojaIntegrada` → Cloud Tasks emulator → Functions emulator
 *     → filaPrecoLojaIntegrada                                      the real deployed handler
 *     → the send run stops at its first ERP read: a conta that does not exist
 *     → the result, saved at the id the producer answered
 *     → lerResultadosPrecoLi                                        what the results route answers
 *
 * What this proves that no offline test can: the DISPATCHED handler runs a `manual` task and saves
 * under the key the push already answered (computed twice, in two processes, from one payload); the
 * artifact holds the writer; and the real server gives the two preconditions the writer decides by.
 *
 * Isolation (`vitest.tasks.config.ts`): it seeds NOTHING — no conta, produto, link or stock record —
 * so no trigger fires, and the missing conta is what makes the outcome discriminating. The read
 * switch is off and the price valve `dry-run` in the lane; this run stops long before either
 * matters. The ids are this suite's own, and every value is invented.
 */
import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  COLECAO_RESULTADOS_PRECO_LI,
  type LinhaResultadoPrecoLi,
  ORIGEM_TAREFA_PRECO_LI,
  RETENCAO_RESULTADO_PRECO_LI_DIAS,
  SITUACAO_RESULTADO_PRECO_LI,
  type SituacaoResultadoPrecoLi,
} from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';

import { criarAgendadorPrecoLiDoAmbiente } from '../../../functions/src/agendadorPreco';
import { enfileirarTarefaPrecoLi } from './agendadorPreco';
import { lerResultadosPrecoLi, salvarResultadoPrecoLi } from './resultadosPrecoLi';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const TASKS = Boolean(process.env.CLOUD_TASKS_EMULATOR_HOST);

const CONTA_AUSENTE = 'conta-li-resultado-preco-ci';
const DIA_MS = 86_400_000;
const { enviado, pulado, falha, tentando } = SITUACAO_RESULTADO_PRECO_LI;

const db = () => getAdminFirestore();
const documento = (chave: string) => db().collection(COLECAO_RESULTADOS_PRECO_LI).doc(chave);

/** Poll for the document the dispatched handler writes. */
async function aguardarResultado(chave: string, limiteMs = 45_000): Promise<LinhaResultadoPrecoLi> {
  const prazo = Date.now() + limiteMs;
  for (;;) {
    const [linha] = await lerResultadosPrecoLi(db(), [chave]);
    if (linha !== undefined) return linha;
    if (Date.now() > prazo) {
      throw new Error(
        `nenhum resultado em ${COLECAO_RESULTADOS_PRECO_LI}/${chave} em ${String(limiteMs)}ms: confira que ` +
          'LOJA_INTEGRADA_TASKS_REGION é igual ao FUNCTIONS_REGION embutido no bundle (#1108) e que ' +
          'prepare-deploy.mjs rodou antes do emulators:exec.',
      );
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
  }
}

describe.skipIf(!EMULATED || !TASKS)('the result of a manual price send', () => {
  const usadas: string[] = [];
  beforeAll(() => {
    // The producer root's `getAdminApp()` reuses the default app: open it first.
    db();
  });
  afterEach(async () => {
    await Promise.all(usadas.splice(0).map((chave) => documento(chave).delete()));
  });

  it('producer → queue → deployed handler → the document the push named', async () => {
    const antes = Date.now();
    const chave = await enfileirarTarefaPrecoLi(criarAgendadorPrecoLiDoAmbiente(), Date.now, {
      contaId: CONTA_AUSENTE,
      produtoId: 'li-resultado-preco-ci-1',
      origem: ORIGEM_TAREFA_PRECO_LI.manual,
      geracao: 0,
      baixar: false,
    });
    usadas.push(chave);

    expect(await aguardarResultado(chave)).toMatchObject({
      chave,
      situacao: pulado,
      motivo: 'conta-inexistente',
      precoAnterior: null,
      preco: null,
    });
    const dados = (await documento(chave).get()).data();
    expect(dados).toMatchObject({ contaId: CONTA_AUSENTE, codigo: 'pulado', tentativa: 0 });
    // A real Timestamp: a TTL policy ignores anything else.
    expect(dados?.expiraEm).toBeInstanceOf(Timestamp);
    expect((dados?.expiraEm as Timestamp).toMillis()).toBeGreaterThanOrEqual(
      antes + RETENCAO_RESULTADO_PRECO_LI_DIAS * DIA_MS,
    );
  }, 60_000);

  describe('the writer’s two preconditions, on the server', () => {
    const chave = `preco-${'c1'.repeat(32)}`;
    const salvar = (situacao: SituacaoResultadoPrecoLi, tentativa: number) => {
      usadas.push(chave);
      return salvarResultadoPrecoLi(
        db(),
        chave,
        {
          contaId: CONTA_AUSENTE,
          produtoId: 'li-resultado-preco-ci-2',
          situacao,
          codigo: 'codigo',
          motivo: null,
          mensagem: 'Texto inventado.',
          antes: null,
          alvo: null,
          tentativa,
        },
        Date.now(),
      );
    };

    it('`tentando` is replaced, and then the first final result stands', async () => {
      expect(await salvar(tentando, 0)).toBe('gravado');
      expect(await salvar(enviado, 1)).toBe('gravado');
      expect(await salvar(pulado, 2)).toBe('mantido');
      expect((await documento(chave).get()).data()).toMatchObject({
        situacao: enviado,
        tentativa: 1,
      });
    });

    it('two final results over one `tentando` at once: exactly one is written', async () => {
      await salvar(tentando, 0);
      const desfechos = await Promise.all([salvar(enviado, 1), salvar(falha, 2)]);
      expect([...desfechos].sort()).toEqual(['gravado', 'mantido']);
    });
  });
});
