import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, expect, it } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import {
  ferramentasDoCliente,
  novaMemoriaDoTurno,
  type FerramentaAtendente,
} from '@delfrance/data/admin/atendimento-ia';
import {
  clienteCollection,
  controleIaCollection,
  conversaCollection,
  enderecoCollection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import { CONTROLE_IA_DOC_ID, freteDoPedidoSchema } from '@delfrance/schemas';

// The rules have unit tests in `packages/data`. Here: the queries on a real Firestore,
// and two attempts at the same time.
const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp')
  throw new Error('Run only on the local Firestore emulator, project demo-erp.');
const db = new Firestore({ projectId: project, databaseId: 'default' });
afterAll(() => db.terminate());

const AGORA = Date.parse('2027-01-20T12:00:00Z');
let id: string;
let numero: string;

/** One turn: what the customer wrote so far, and a memory of its own. */
function turno(...textosDoCliente: string[]) {
  const ferramentas: Record<string, FerramentaAtendente> = ferramentasDoCliente({
    db,
    conversaId: id,
    sessaoId: 's1',
    telefone: null,
    textosDoCliente,
    agora: AGORA,
    memoria: novaMemoriaDoTurno(),
  });
  return async (nome: string, args: Record<string, unknown> = {}) => {
    const f = ferramentas[nome]!;
    return f.executar(f.schema.parse(args));
  };
}
const confirmacao = async () =>
  (await controleIaCollection.docRef(db, { conversaId: id }, CONTROLE_IA_DOC_ID).get()).get(
    'confirmacao',
  ) as unknown;

beforeEach(async () => {
  id = randomUUID();
  numero = `T-${id}`;
  await clienteCollection.set(db, {}, id, {
    nome: 'Maria da Silva',
    nomeBusca: 'maria da silva',
    email: `${id}@exemplo.test`,
    telefonesAdicionais: ['5511988887777'],
  });
  await enderecoCollection.set(db, { clienteId: id }, 'casa', {
    cep: '01310100',
    logradouro: 'Rua de Teste',
    numero: '1',
    cidade: 'São Paulo',
    estado: 'SP',
  });
  await pedidoCollection.set(db, {}, id, {
    ehSaida: true,
    estado: 'pago',
    numero,
    clientePedidoOuterRef: `documents/clientes/${id}`,
    timestamp: AGORA * 1000,
    freteInicial: freteDoPedidoSchema.parse({
      estado: 'postado',
      enderecoFreteOuterReference: `documents/clientes/${id}/enderecos/casa`,
    }),
  });
  await conversaCollection.docRef(db, {}, id).set({
    origem: 'whatsapp',
    clienteOuterRef: `documents/clientes/${id}`,
    atendimentoIa: { sessaoId: 's1', status: 'ativa', modo: 'automatica', iniciadoEm: AGORA },
  });
  await controleIaCollection.set(db, { conversaId: id }, CONTROLE_IA_DOC_ID, {
    sessaoId: 's1',
    versaoPrompt: 0,
    modelo: 'm',
  });
});

it('finds, confirms and shows the order', async () => {
  const usar = turno(
    `Maria da Silva, 11 98888-7777, ${id}@exemplo.test, 529.982.247-25, ${numero}, 01310-100`,
  );
  const dados = { numeroPedido: numero, nome: 'Maria da Silva', telefone: '11 98888-7777' };
  expect(await usar('buscar_cliente', dados)).toMatchObject({ confirmado: false });
  await expect(usar('buscar_pedidos')).rejects.toThrow('ainda não foi confirmado');
  expect(await usar('confirmar_cliente', { ...dados, cep: '01310-100' })).toMatchObject({
    confirmado: true,
  });
  expect(await confirmacao()).toMatchObject({
    clienteDaConversaId: id,
    clienteIds: [id],
    falhas: 0,
  });
  for (const args of [{}, { numeroPedido: numero }])
    expect(await usar('buscar_pedidos', args)).toMatchObject({
      pedidos: [{ pedidoId: id, numero, entrega: { situacao: 'enviado' } }],
    });
});

it('counts two failed attempts made at the same time', async () => {
  const errar = (numeroPedido: string) =>
    turno(`99999-999 e ${numeroPedido}`)('confirmar_cliente', { numeroPedido, cep: '99999-999' });
  await Promise.all([errar('88888'), errar('88889')]);
  expect(await confirmacao()).toMatchObject({ clienteIds: [], falhas: 2 });
});
