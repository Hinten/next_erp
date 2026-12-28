import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import {
  CANAL_AVISO,
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  MOTIVO_ENTREGA_COM_PROBLEMA,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  avisoSchema,
} from '@delfrance/schemas';

import { MOTIVO_RESOLUCAO_ENTREGA, sincronizarAvisoEntrega } from './avisoEntregaComProblema';

const PEDIDO_ID = 'ped-1';
const CONTA_ME = 'conta-me';
const CONTA_ME_2 = 'conta-me-2';
const CONTA_ML = 'conta-ml';
const T1 = 1_790_000_000_000_000;
const T2 = T1 + 1_000_000;
const T3 = T2 + 1_000_000;

const CHAVE_FALHA = `entregaComProblema::${PEDIDO_ID}:falhaNaEntrega`;
const CHAVE_SUSPENSO = `entregaComProblema::${PEDIDO_ID}:suspenso`;

type Data = Record<string, unknown>;

function grpc(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/**
 * Only what the REAL `escreverAviso` / `resolverAviso` touch: `create` answering
 * gRPC 6 on an existing doc and `update` honouring `lastUpdateTime` (gRPC 9), so
 * the clock rules under test are the shipped ones, not a copy.
 */
function makeDb() {
  const store = new Map<string, { data: Data; updateTime: number }>();
  const lidos: string[] = [];
  let versao = 1;
  const doc = (path: string) => ({
    path,
    get: () => {
      lidos.push(path);
      const atual = store.get(path);
      return Promise.resolve({
        exists: atual !== undefined,
        updateTime: atual?.updateTime,
        data: () => atual?.data,
      });
    },
    create: (data: Data) => {
      if (store.has(path)) return Promise.reject(grpc(6, 'ALREADY_EXISTS'));
      store.set(path, { data, updateTime: (versao += 1) });
      return Promise.resolve();
    },
    update: (patch: Data, precond?: { lastUpdateTime?: number }) => {
      const atual = store.get(path);
      if (!atual) return Promise.reject(grpc(5, 'NOT_FOUND'));
      if (precond?.lastUpdateTime !== atual.updateTime) {
        return Promise.reject(grpc(9, 'FAILED_PRECONDITION'));
      }
      const { ocorrencias, ...resto } = patch;
      const soma =
        ocorrencias === undefined
          ? {}
          : {
              ocorrencias: (atual.data.ocorrencias as number) + (ocorrencias as { by: number }).by,
            };
      store.set(path, {
        data: { ...atual.data, ...resto, ...soma },
        updateTime: (versao += 1),
      });
      return Promise.resolve();
    },
  });
  const db = {
    collection: (path: string) => ({ doc: (id: string) => doc(`${path}/${id}`) }),
    doc,
  } as unknown as Firestore;

  const semear = (path: string, data: Data) => store.set(path, { data, updateTime: 1 });
  semear(`int_frete/${CONTA_ME}`, { tipo: INTEGRACAO_FRETE.melhorEnvios });
  semear(`int_frete/${CONTA_ME_2}`, { tipo: INTEGRACAO_FRETE.melhorEnvios });
  semear(`int_frete/${CONTA_ML}`, { tipo: INTEGRACAO_FRETE.mercadoLivre });

  return {
    db,
    lidos,
    semear,
    apagar: (path: string) => store.delete(path),
    aviso: (chave: string) => {
      const linha = store.get(`avisos/${chave}`);
      return linha === undefined ? null : avisoSchema.parse(linha.data);
    },
    avisos: () => [...store.keys()].filter((k) => k.startsWith('avisos/')).sort(),
  };
}

function pedido(estado: string | null, conta: string | null = CONTA_ME, over: Data = {}): Data {
  return {
    numero: '101',
    freteInicial: {
      estado,
      integracaoFreteOuterRef: conta === null ? null : `documents/int_frete/${conta}`,
    },
    ...over,
  };
}

function escrita(
  mundo: ReturnType<typeof makeDb>,
  before: Data | undefined,
  after: Data | undefined,
  commitUs: number,
) {
  return sincronizarAvisoEntrega(mundo.db, PEDIDO_ID, before, after, {
    commitUs,
    increment: (by) => ({ by }),
  });
}

describe('sincronizarAvisoEntrega — opening', () => {
  it.each([
    [ESTADO_FRETE.falhaNaEntrega, CHAVE_FALHA],
    [ESTADO_FRETE.suspenso, CHAVE_SUSPENSO],
  ])(
    'a Melhor Envio freight that moves to %s opens one row on the pedido',
    async (estado, chave) => {
      const mundo = makeDb();
      const efeito = await escrita(mundo, pedido(ESTADO_FRETE.postado), pedido(estado), T1);

      expect(efeito).toEqual({ aberto: 'criado', fechou: false });
      expect(mundo.avisos()).toEqual([`avisos/${chave}`]);
      expect(mundo.aviso(chave)).toMatchObject({
        tipo: TIPO_AVISO.entregaComProblema,
        severidade: SEVERIDADE_AVISO.atencao,
        canal: CANAL_AVISO.melhorEnvio,
        params: { pedido: '101', motivo: estado },
        motivo: estado,
        urlInterna: { rota: `/pedidos/${PEDIDO_ID}/editar`, campo: null },
        criadoEm: T1,
        relogioEvento: T1,
        resolvidoEm: null,
      });
    },
  );

  it('reads the bare ref form too, and names a pedido without numero by its id', async () => {
    const mundo = makeDb();
    const semNumero = { estado: null, integracaoFreteOuterRef: `int_frete/${CONTA_ME}` };
    await escrita(
      mundo,
      { numero: null, freteInicial: { ...semNumero, estado: ESTADO_FRETE.aCaminho } },
      { numero: null, freteInicial: { ...semNumero, estado: ESTADO_FRETE.falhaNaEntrega } },
      T1,
    );
    expect(mundo.aviso(CHAVE_FALHA)?.params.pedido).toBe(PEDIDO_ID);
  });

  it('carries no customer data: exactly `pedido` and `motivo`', async () => {
    const mundo = makeDb();
    const comCliente = {
      nomeCliente: 'Cliente Teste',
      clientePedidoOuterRef: 'documents/clientes/c1',
    };
    await escrita(
      mundo,
      pedido(ESTADO_FRETE.postado, CONTA_ME, comCliente),
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ME, comCliente),
      T1,
    );
    expect(Object.keys(mundo.aviso(CHAVE_FALHA)!.params).sort()).toEqual(['motivo', 'pedido']);
  });

  it.each([
    ['a marketplace freight', CONTA_ML],
    ['a freight whose int_frete doc is gone', 'conta-apagada'],
    ['a freight naming no int_frete', null],
  ])('%s opens nothing', async (_nome, conta) => {
    const mundo = makeDb();
    const efeito = await escrita(
      mundo,
      pedido(ESTADO_FRETE.postado, conta),
      pedido(ESTADO_FRETE.falhaNaEntrega, conta),
      T1,
    );
    expect(efeito).toEqual({ aberto: null, fechou: false });
    expect(mundo.avisos()).toEqual([]);
  });
});

describe('sincronizarAvisoEntrega — writes that must stay free', () => {
  it.each([
    ['no freight at all', { numero: '101' }, { numero: '102' }],
    ['an ordinary move', pedido(ESTADO_FRETE.postado), pedido(ESTADO_FRETE.entregue)],
    [
      'NEAR-MISS: still trying to deliver',
      pedido(ESTADO_FRETE.postado),
      pedido(ESTADO_FRETE.tentandoRealizarEntrega),
    ],
    [
      'another field of a pedido ALREADY in the state (the old stuck ones)',
      pedido(ESTADO_FRETE.falhaNaEntrega),
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ME, { observacoesInternas: 'x' }),
    ],
    ['a pedido CREATED in the state', undefined, pedido(ESTADO_FRETE.falhaNaEntrega)],
    [
      'the SAME int_frete ref respelled (bare or `documents/`) in a problem state',
      {
        freteInicial: {
          estado: ESTADO_FRETE.suspenso,
          integracaoFreteOuterRef: `int_frete/${CONTA_ME}`,
        },
      },
      pedido(ESTADO_FRETE.suspenso),
    ],
    ['a malformed block', { freteInicial: 'x' }, { freteInicial: null }],
  ])('%s: no read, no write', async (_nome, before, after) => {
    const mundo = makeDb();
    expect(await escrita(mundo, before, after, T1)).toBeNull();
    expect(mundo.lidos).toEqual([]);
    expect(mundo.avisos()).toEqual([]);
  });
});

describe('sincronizarAvisoEntrega — closing', () => {
  async function comFalhaAberta() {
    const mundo = makeDb();
    await escrita(mundo, pedido(ESTADO_FRETE.postado), pedido(ESTADO_FRETE.falhaNaEntrega), T1);
    return mundo;
  }

  it.each([
    ['delivered after all', ESTADO_FRETE.entregue],
    ['on the way again', ESTADO_FRETE.postado],
    ['marked as returned by the operator', ESTADO_FRETE.devolvido],
    ['a new label bought over it', ESTADO_FRETE.aguardandoPostagem],
    ['marked as a wrong address by the operator', ESTADO_FRETE.enderecoNaoEncontrado],
  ])('%s closes the row', async (_nome, estado) => {
    const mundo = await comFalhaAberta();
    const efeito = await escrita(mundo, pedido(ESTADO_FRETE.falhaNaEntrega), pedido(estado), T2);
    expect(efeito).toEqual({ aberto: null, fechou: true });
    expect(mundo.aviso(CHAVE_FALHA)).toMatchObject({
      resolvidoEm: T2,
      resolucaoMotivo: MOTIVO_RESOLUCAO_ENTREGA,
      relogioEvento: T2,
    });
  });

  it('deleting the pedido closes the row: nothing else ever would', async () => {
    const mundo = await comFalhaAberta();
    await escrita(mundo, pedido(ESTADO_FRETE.falhaNaEntrega), undefined, T2);
    expect(mundo.aviso(CHAVE_FALHA)?.resolvidoEm).toBe(T2);
  });

  it('removing the freight block closes the row', async () => {
    const mundo = await comFalhaAberta();
    await escrita(mundo, pedido(ESTADO_FRETE.falhaNaEntrega), { numero: '101' }, T2);
    expect(mundo.aviso(CHAVE_FALHA)?.resolvidoEm).toBe(T2);
  });

  it('closes even when the Melhor Envio conta was deleted since', async () => {
    const mundo = await comFalhaAberta();
    mundo.apagar(`int_frete/${CONTA_ME}`);
    await escrita(mundo, pedido(ESTADO_FRETE.falhaNaEntrega), pedido(ESTADO_FRETE.entregue), T2);
    expect(mundo.aviso(CHAVE_FALHA)?.resolvidoEm).toBe(T2);
  });

  it('a marketplace freight leaving the state writes nothing', async () => {
    const mundo = makeDb();
    const efeito = await escrita(
      mundo,
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ML),
      pedido(ESTADO_FRETE.entregue, CONTA_ML),
      T1,
    );
    expect(efeito).toEqual({ aberto: null, fechou: false });
    expect(mundo.avisos()).toEqual([]);
  });

  it('another Melhor Envio conta, same state: the row stays open and untouched', async () => {
    const mundo = await comFalhaAberta();
    const efeito = await escrita(
      mundo,
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ME),
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ME_2),
      T2,
    );
    // Two DIFFERENT contas: both docs are read, unlike the respelled ref above.
    expect(mundo.lidos.filter((c) => c.startsWith('int_frete/')).sort()).toEqual([
      `int_frete/${CONTA_ME}`,
      `int_frete/${CONTA_ME}`,
      `int_frete/${CONTA_ME_2}`,
    ]);
    expect(efeito).toEqual({ aberto: null, fechou: false });
    expect(mundo.aviso(CHAVE_FALHA)).toMatchObject({ resolvidoEm: null, ocorrencias: 1 });
  });

  it('the freight moved off Melhor Envio in the same state: the row closes', async () => {
    const mundo = await comFalhaAberta();
    const efeito = await escrita(
      mundo,
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ME),
      pedido(ESTADO_FRETE.falhaNaEntrega, CONTA_ML),
      T2,
    );
    expect(efeito).toEqual({ aberto: null, fechou: true });
  });
});

describe('sincronizarAvisoEntrega — from one problem to the other, and back', () => {
  it('a paused delivery that then FAILS closes the first row and opens a new, unread one', async () => {
    const mundo = makeDb();
    await escrita(mundo, pedido(ESTADO_FRETE.postado), pedido(ESTADO_FRETE.suspenso), T1);
    const efeito = await escrita(
      mundo,
      pedido(ESTADO_FRETE.suspenso),
      pedido(ESTADO_FRETE.falhaNaEntrega),
      T2,
    );
    expect(efeito).toEqual({ aberto: 'criado', fechou: true });
    expect(mundo.aviso(CHAVE_SUSPENSO)?.resolvidoEm).toBe(T2);
    expect(mundo.aviso(CHAVE_FALHA)).toMatchObject({
      criadoEm: T2,
      resolvidoEm: null,
      motivo: MOTIVO_ENTREGA_COM_PROBLEMA.falhaNaEntrega,
    });
  });

  it('a second failure of the same pedido re-opens its row as unread', async () => {
    const mundo = makeDb();
    const postado = pedido(ESTADO_FRETE.postado);
    const falhou = pedido(ESTADO_FRETE.falhaNaEntrega);
    await escrita(mundo, postado, falhou, T1);
    await escrita(mundo, falhou, postado, T2);
    expect(await escrita(mundo, postado, falhou, T3)).toEqual({
      aberto: 'reaberto',
      fechou: false,
    });
    expect(mundo.aviso(CHAVE_FALHA)).toMatchObject({
      criadoEm: T3,
      resolvidoEm: null,
      ocorrencias: 2,
    });
  });
});

describe('sincronizarAvisoEntrega — deliveries repeated or out of order (rule 7)', () => {
  const postado = pedido(ESTADO_FRETE.postado);
  const falhou = pedido(ESTADO_FRETE.falhaNaEntrega);
  const entregue = pedido(ESTADO_FRETE.entregue);

  it('a redelivery of the opening event changes nothing', async () => {
    const mundo = makeDb();
    await escrita(mundo, postado, falhou, T1);
    expect(await escrita(mundo, postado, falhou, T1)).toEqual({
      aberto: 'ignorado',
      fechou: false,
    });
    expect(mundo.aviso(CHAVE_FALHA)?.ocorrencias).toBe(1);
  });

  it('the closing event arriving FIRST: the late opening one cannot open the row', async () => {
    const mundo = makeDb();
    await escrita(mundo, falhou, entregue, T2);
    expect(await escrita(mundo, postado, falhou, T1)).toEqual({
      aberto: 'ignorado',
      fechou: false,
    });
    expect(mundo.aviso(CHAVE_FALHA)?.resolvidoEm).toBe(T2);
  });

  it('a late closing event cannot close a row a newer failure opened', async () => {
    const mundo = makeDb();
    await escrita(mundo, postado, falhou, T3);
    expect(await escrita(mundo, falhou, postado, T2)).toEqual({ aberto: null, fechou: false });
    expect(mundo.aviso(CHAVE_FALHA)?.resolvidoEm).toBeNull();
  });
});
