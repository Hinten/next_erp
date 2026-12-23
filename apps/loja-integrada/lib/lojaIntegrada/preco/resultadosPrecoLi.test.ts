/**
 * The saved results of the manual price sends: the writer's rule (the FIRST final result wins, a
 * `tentando` one is replaced) with its races, and the reader. Against the fake Firestore, whose
 * preconditions are the server's. Every price is invented.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_CHAVES_RESULTADO_PRECO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  RETENCAO_RESULTADO_PRECO_LI_DIAS,
  SITUACAO_RESULTADO_PRECO_LI,
  type SituacaoResultadoPrecoLi,
  chaveResultadoPrecoLiSchema,
} from '@delfrance/schemas';

import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { idDaTarefaPrecoLi } from './agendadorPreco';
import { MAX_ALVOS_ENVIO_PRECO_LI } from './envioManualPrecoLi';
import { lerResultadosPrecoLi, salvarResultadoPrecoLi } from './resultadosPrecoLi';

const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const { enviado, pulado, falha, tentando } = SITUACAO_RESULTADO_PRECO_LI;
const chaveDe = (produtoId: string) =>
  idDaTarefaPrecoLi({
    origem: ORIGEM_TAREFA_PRECO_LI.manual,
    contaId: 'C1',
    produtoId,
    baixar: false,
    janela: 30_000_000,
  });
const CHAVE = chaveDe('p1');
const CAMINHO = `resultadosPrecoLojaIntegrada/${CHAVE}`;

const resultado = (situacao: SituacaoResultadoPrecoLi, tentativa = 0) => ({
  contaId: 'C1',
  produtoId: 'p1',
  situacao,
  codigo: 'codigo',
  motivo: null,
  mensagem: `mensagem ${situacao}`,
  antes: { cheioCentavos: 1000, promocionalCentavos: null },
  alvo: { cheioCentavos: 1250, promocionalCentavos: 1199 },
  tentativa,
});

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
});
const salvar = (situacao: SituacaoResultadoPrecoLi, tentativa = 0) =>
  salvarResultadoPrecoLi(asDb(db), CHAVE, resultado(situacao, tentativa), AGORA);

describe('the key', () => {
  it('a price task’s id IS a valid key, and one push’s rows fit one question', () => {
    expect(chaveResultadoPrecoLiSchema.safeParse(CHAVE).success).toBe(true);
    expect(MAX_ALVOS_ENVIO_PRECO_LI).toBeLessThanOrEqual(MAX_CHAVES_RESULTADO_PRECO_LI);
  });
});

describe('salvarResultadoPrecoLi', () => {
  it('the common case is ONE create and no read, with an expiry 30 days later', async () => {
    expect(await salvar(enviado)).toBe('gravado');
    expect(db.leituras).toEqual([]);
    expect(db.escritas).toHaveLength(1);
    const doc = db.ler(CAMINHO);
    expect(doc).toMatchObject({ ...resultado(enviado), atualizadoEmMs: AGORA });
    expect(doc?.expiraEm).toEqual(new Date(AGORA + RETENCAO_RESULTADO_PRECO_LI_DIAS * 86_400_000));
  });

  it('a later attempt replaces `tentando`', async () => {
    await salvar(tentando);
    expect(await salvar(enviado, 1)).toBe('gravado');
    expect(db.ler(CAMINHO)).toMatchObject({ situacao: enviado, tentativa: 1 });
  });

  it.each([enviado, pulado, falha])(
    '⚠️ a stored `%s` stands: a duplicate dispatch never hides what was sent',
    async (primeiro) => {
      await salvar(primeiro);
      expect(await salvar(primeiro === pulado ? enviado : pulado)).toBe('mantido');
      expect(db.ler(CAMINHO)).toMatchObject({ situacao: primeiro });
      expect(db.escritas).toHaveLength(1);
    },
  );

  it('⚠️ a final result that lands between the read and the update wins', async () => {
    await salvar(tentando);
    // The refused `create` first, then the `update`: the other writer lands right before it.
    db.antesDaProximaEscrita(CAMINHO, () => {});
    db.antesDaProximaEscrita(CAMINHO, () => {
      db.seed(CAMINHO, { ...resultado(enviado), atualizadoEmMs: AGORA, expiraEm: null });
    });
    expect(await salvar(pulado, 1)).toBe('mantido');
    expect(db.ler(CAMINHO)).toMatchObject({ situacao: enviado });
  });

  it('gives up after its attempts instead of looping, and rejects any other failure as thrown', async () => {
    await salvar(tentando);
    const outro = () => {
      db.seed(CAMINHO, { ...resultado(tentando), atualizadoEmMs: AGORA, expiraEm: null });
    };
    // Every write meets a document another writer has just replaced.
    for (let n = 0; n < 3; n += 1) db.antesDaProximaEscrita(CAMINHO, outro);
    expect(await salvar(pulado, 1)).toBe('em-conflito');
    expect(db.ler(CAMINHO)).toMatchObject({ situacao: tentando });

    const indisponivel = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(CAMINHO, indisponivel);
    await expect(salvar(pulado, 1)).rejects.toBe(indisponivel);
  });
});

describe('lerResultadosPrecoLi', () => {
  it('answers only the keys that have a result; prices, in reais, only for a landed write', async () => {
    await salvar(enviado);
    const outra = chaveDe('p2');
    await salvarResultadoPrecoLi(asDb(db), outra, resultado(pulado), AGORA);

    const linhas = await lerResultadosPrecoLi(asDb(db), [CHAVE, chaveDe('p3'), outra, CHAVE]);

    expect(linhas).toEqual([
      {
        chave: CHAVE,
        situacao: enviado,
        motivo: 'codigo',
        mensagem: 'mensagem enviado',
        precoAnterior: 10,
        preco: 12.5,
      },
      {
        chave: outra,
        situacao: pulado,
        motivo: 'codigo',
        mensagem: 'mensagem pulado',
        precoAnterior: null,
        preco: null,
      },
    ]);
    expect(db.consultas).toEqual([]);
  });
});
