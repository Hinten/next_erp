/**
 * The writes behind an "Atualizar preços" request's progress: the run id they read, the contained
 * merge, and the count of its sends — once per send, whatever the queue repeats.
 */
import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  DESFECHO_ENVIO_ATUALIZACAO_LI,
  ORIGEM_TAREFA_PRECO_LI,
  SITUACAO_RESULTADO_PRECO_LI,
  TIPO_TAREFA_PRECO_LI,
  type TarefaPrecoLi,
} from '@delfrance/schemas';

import { FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import {
  LINHA_ANDAMENTO_NAO_SALVO_LI,
  anotarAtualizacaoPrecoLi,
  chaveContagemEnvioPrecoLi,
  contarEnvioDaAtualizacaoPrecoLi,
  ehIdExecucaoPrecoLi,
  escritaDoAndamentoPrecoLi,
  lerIdExecucaoPrecoLi,
} from './andamentoPrecoLi';
import { idExecucaoPrecoLi } from './atualizacaoPrecoLi';

const AGORA = Date.UTC(2027, 0, 15, 15, 0, 10);
const MINUTO = Date.UTC(2027, 0, 15, 15, 0);
const idDe = (contaId: string, permitirBaixar = false) =>
  idExecucaoPrecoLi({ contaId, permitirBaixar, agoraMs: AGORA });

describe('the run id', () => {
  it.each([true, false])('reads back what the request built (permitirBaixar %s)', (baixar) => {
    expect(lerIdExecucaoPrecoLi(idDe('C1', baixar), 'C1')).toEqual({
      pedidoEmMs: MINUTO,
      permitirBaixar: baixar,
    });
  });

  it('⚠️ NEAR-MISS: another conta, the nightly’s id, the stock button’s id, a longer or shorter id ⇒ null', () => {
    expect(lerIdExecucaoPrecoLi(idDe('C1'), 'C2')).toBeNull();
    for (const id of [
      'estoque-reconcile-20270115',
      `estoque-reconcile-manual-${String(MINUTO)}`,
      `${idDe('C1')}0`,
      idDe('C1').slice(0, -1),
      `x${idDe('C1')}`,
      `${idDe('C1')}\n`,
    ]) {
      expect(ehIdExecucaoPrecoLi(id), id).toBe(false);
      expect(lerIdExecucaoPrecoLi(id, 'C1'), id).toBeNull();
    }
  });
});

describe('one progress write', () => {
  const pedido = { execucaoId: idDe('C1'), contaId: 'C1' };
  const caminho = `atualizacoesPrecoLojaIntegrada/${pedido.execucaoId}`;

  it('merges only its own fields: whichever writer lands first, the other’s fields stay', async () => {
    const db = new FakeDb();
    const deps = { agoraMs: AGORA, avisar: vi.fn() };
    await anotarAtualizacaoPrecoLi(asDb(db), pedido, { iniciadaEmMs: AGORA }, deps);
    await anotarAtualizacaoPrecoLi(asDb(db), pedido, {}, deps);
    expect(db.ler(caminho)).toMatchObject({
      contaId: 'C1',
      permitirBaixar: false,
      pedidoEmMs: MINUTO,
      iniciadaEmMs: AGORA,
    });
    expect(deps.avisar).not.toHaveBeenCalled();
  });

  it('an id that is not this conta’s request writes nothing', async () => {
    const db = new FakeDb();
    const outro = { ...pedido, contaId: 'C2' };
    expect(escritaDoAndamentoPrecoLi(asDb(db), outro, {}, AGORA)).toBeNull();
    await anotarAtualizacaoPrecoLi(asDb(db), outro, {}, { agoraMs: AGORA, avisar: vi.fn() });
    expect(db.escritas).toEqual([]);
  });

  it('⚠️ a Firestore or schema failure is ONE warning; anything else is a bug and is thrown', async () => {
    const db = new FakeDb();
    const avisar = vi.fn();
    db.falharEscrita(caminho, grpc(14, 'UNAVAILABLE'));
    await anotarAtualizacaoPrecoLi(asDb(db), pedido, {}, { agoraMs: AGORA, avisar });
    expect(avisar.mock.calls).toEqual([[LINHA_ANDAMENTO_NAO_SALVO_LI, { ...pedido, erro: 14 }]]);

    avisar.mockClear();
    await anotarAtualizacaoPrecoLi(asDb(db), pedido, { aEnviar: -1 }, { agoraMs: AGORA, avisar });
    expect(avisar.mock.calls).toEqual([
      [LINHA_ANDAMENTO_NAO_SALVO_LI, { ...pedido, erro: 'ZodError' }],
    ]);

    const bug = new TypeError('bug');
    const quebrado = new FakeDb();
    quebrado.falharEscrita(caminho, bug);
    await expect(
      anotarAtualizacaoPrecoLi(asDb(quebrado), pedido, {}, { agoraMs: AGORA, avisar }),
    ).rejects.toBe(bug);
  });
});

describe('the count of the sends', () => {
  const tarefa: TarefaPrecoLi = {
    tipo: TIPO_TAREFA_PRECO_LI,
    contaId: 'C1',
    produtoId: 'p1',
    origem: ORIGEM_TAREFA_PRECO_LI.atualizacao,
    janela: 30_000_000,
    geracao: 0,
    baixar: false,
    tabelaNormalId: 'tab-n',
    tabelaPromocionalId: null,
  };
  const RESULTADO = {
    situacao: SITUACAO_RESULTADO_PRECO_LI.enviado,
    codigo: 'escrito',
    motivo: null,
    mensagem: 'Enviado.',
    antes: null,
    alvo: null,
    tentativa: 0,
  };
  const D = DESFECHO_ENVIO_ATUALIZACAO_LI;
  const contar = (db: FakeDb, t = tarefa, d: (typeof D)[keyof typeof D] = D.enviados) =>
    contarEnvioDaAtualizacaoPrecoLi(asDb(db), t, RESULTADO, d, { agoraMs: AGORA, increment });
  const contagem = (db: FakeDb, t = tarefa) =>
    db.ler(`contagensEnvioPrecoLojaIntegrada/${chaveContagemEnvioPrecoLi(t)}`);

  it('⭐ the same send counted again — even with another outcome — adds nothing', async () => {
    const db = new FakeDb();
    expect(await contar(db)).toBe('contado');
    expect(await contar(db)).toBe('ja-contado');
    expect(await contar(db, tarefa, D.falhas)).toBe('ja-contado');
    expect(contagem(db)).toMatchObject({ contaId: 'C1', enviados: 1 });
    expect(contagem(db)).not.toHaveProperty('falhas');
  });

  it('two writes per send and no read; the outcomes add up per field', async () => {
    const db = new FakeDb();
    await contar(db);
    await contar(db, { ...tarefa, produtoId: 'p2' });
    await contar(db, { ...tarefa, produtoId: 'p3' }, D.iguais);
    expect(contagem(db)).toMatchObject({ enviados: 2, iguais: 1 });
    expect(db.escritas).toHaveLength(6);
    expect(db.leituras).toEqual([]);
    expect(db.consultas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: another conta, or a run of another minute, is another counter', () => {
    const chaves = [tarefa, { ...tarefa, contaId: 'C2' }, { ...tarefa, janela: 30_000_001 }].map(
      chaveContagemEnvioPrecoLi,
    );
    expect(new Set(chaves).size).toBe(3);
  });

  it('all or nothing: a failed commit saves neither the result nor the count, and rejects as thrown', async () => {
    const db = new FakeDb();
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(
      `contagensEnvioPrecoLojaIntegrada/${chaveContagemEnvioPrecoLi(tarefa)}`,
      falha,
    );
    await expect(contar(db)).rejects.toBe(falha);
    expect(db.escritas).toEqual([]);
  });

  it('a result off its schema is refused before any write', async () => {
    const db = new FakeDb();
    await expect(
      contarEnvioDaAtualizacaoPrecoLi(
        asDb(db),
        tarefa,
        { ...RESULTADO, tentativa: -1 },
        D.enviados,
        { agoraMs: AGORA, increment },
      ),
    ).rejects.toBeInstanceOf(ZodError);
    expect(db.escritas).toEqual([]);
  });
});
