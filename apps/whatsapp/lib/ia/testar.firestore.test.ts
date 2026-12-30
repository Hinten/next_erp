import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { VertexApiError, type RespostaModelo } from '@delfrance/ai/admin';
import { integracaoCollection, produtoCollection } from '@delfrance/data/admin/collections';
import {
  CLIENTE_DE_TESTE_IA,
  INTEGRACAO_TIPO,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  testarIaPedidoSchema,
  testarIaRespostaSchema,
  type TestarIaPedido,
} from '@delfrance/schemas';
import { ConfigIaRecusadaError, IaIndisponivelError } from './config';
import { testarIa } from './testar';

// The turn has unit tests with fake tools. Here: the real catalogue, the test customer,
// and that nothing is written.
const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.FIREBASE_PROJECT_ID ?? process.env.GCLOUD_PROJECT;
if (!host || !/^(127\.0\.0\.1|localhost):\d+$/.test(host) || project !== 'demo-erp')
  throw new Error('Run only on the local Firestore emulator, project demo-erp.');
const db = new Firestore({ projectId: project, databaseId: 'default' });
afterAll(() => db.terminate());

const id = randomUUID();
const lista = `lista-${id}`;
const sku = `SKU-${id}`;

beforeAll(async () => {
  await integracaoCollection.set(db, {}, id, {
    tipo: INTEGRACAO_TIPO.whatsapp,
    nome: 'Loja',
    tabelaNormalOuterRef: `documents/tabelasDePreco/${lista}`,
  });
  await produtoCollection.set(db, {}, id, {
    nome: 'Camiseta de teste',
    sku,
    precos: { [lista]: { valor: 59.9 } },
  });
});

const diz = (texto: string): RespostaModelo => ({
  estado: 'completa',
  texto,
  chamadas: [],
  conteudo: null,
  uso: { tokensEntrada: 1_000, tokensCache: 0, tokensSaida: 100 },
  motivo: 'STOP',
});
const chama = (nome: string, args: unknown): RespostaModelo => ({
  ...diz(''),
  chamadas: [{ id: null, nome, args }],
  conteudo: {},
});
const testar = async (roteiro: RespostaModelo[], pedido: Partial<TestarIaPedido>) => {
  let i = 0;
  const saida = await testarIa(
    db,
    testarIaPedidoSchema.parse({
      contaId: id,
      config: {},
      prompt: PROMPT_PADRAO_ATENDIMENTO_IA,
      mensagens: [{ de: 'cliente', texto: 'oi' }],
      ...pedido,
    }),
    {
      conversar: async () => roteiro[i++]!,
      modelo: async (escolhido) => ({ modelo: escolhido ?? 'gemini-3.5-flash-lite' }),
    },
  );
  // The page validates it with this same schema.
  return testarIaRespostaSchema.parse(saida);
};
const contar = async () => {
  const colecoes = await db.listCollections();
  const totais = await Promise.all(colecoes.map(async (c) => (await c.count().get()).data().count));
  return totais.reduce((a, b) => a + b, 0);
};

it('answers with the price of the account, and shows how it got there', async () => {
  const antes = await contar();
  const r = await testar(
    [chama('buscar_produtos', { termo: sku }), diz(`Temos {{produto:${id}}}.`)],
    {},
  );
  expect(r.resposta).toContain('Temos Camiseta de teste por R$\u00a059,90.');
  expect(r.ferramentas).toMatchObject([{ nome: 'buscar_produtos', ok: true }]);
  expect(r.ferramentas[0]!.argumentos).toContain(sku);
  expect(r.ferramentas[0]!.resultado).toContain('59.9');
  expect(r.uso).toMatchObject({ chamadas: 2, tokensEntrada: 2_000 });
  expect(r.custoUsd).toBeCloseTo(0.0011);
  expect(await contar()).toBe(antes);
});

it('confirms the test customer over two turns', async () => {
  const { numeroPedido, cep } = CLIENTE_DE_TESTE_IA;
  const texto = `pedido ${numeroPedido}, cep ${cep}`;
  const um = await testar(
    [chama('confirmar_cliente', { numeroPedido, cep }), diz('Obrigado, já localizei.')],
    { mensagens: [{ de: 'cliente', texto }] },
  );
  expect(um.cliente).toEqual({ confirmado: true, falhas: 0 });
  const dois = await testar(
    [chama('buscar_pedidos', {}), diz(`O pedido ${numeroPedido} está a caminho.`)],
    {
      mensagens: [
        { de: 'cliente', texto },
        { de: 'loja', texto: um.resposta! },
        { de: 'cliente', texto: 'cadê?' },
      ],
      cliente: um.cliente,
    },
  );
  expect(dois.resposta).toBe(`O pedido ${numeroPedido} está a caminho.`);
});

it('uses the policies, the words and the model of the page', async () => {
  const config = {
    modelo: 'gemini-3.6-flash',
    politicas: [{ id: 'p', titulo: 'Troca', texto: 'Em até 7 dias.', ativa: true }],
    limites: { palavrasParaHumano: ['atacado'] },
  };
  const r = await testar(
    [chama('consultar_politica', { politicaId: 'p' }), diz('Troca em até 7 dias.')],
    { config },
  );
  expect(r).toMatchObject({ modelo: 'gemini-3.6-flash', transferencia: null });
  expect(r.resposta).toContain('Troca em até 7 dias.');
  const atacado = [{ de: 'cliente' as const, texto: 'vende no atacado?' }];
  expect((await testar([], { config, mensagens: atacado })).transferencia).toMatchObject({
    motivo: 'pediuPessoa',
  });
});

it('says when the account or the model is not there', async () => {
  await expect(testar([], { contaId: 'nenhuma' })).rejects.toThrow(ConfigIaRecusadaError);
  const pedido = testarIaPedidoSchema.parse({
    contaId: id,
    config: {},
    prompt: {},
    mensagens: [{ de: 'cliente', texto: 'oi' }],
  });
  const falhar = (err: Error) =>
    testarIa(db, pedido, {
      conversar: () => Promise.reject(err),
      modelo: async () => ({ modelo: 'm' }),
    });
  await expect(falhar(new VertexApiError({ message: 'x', status: 429 }))).rejects.toThrow(
    IaIndisponivelError,
  );
  // Trying again does not fix a setting the model refuses.
  await expect(falhar(new VertexApiError({ message: 'x', status: 400 }))).rejects.toThrow(
    ConfigIaRecusadaError,
  );
  await expect(
    falhar(new TypeError('fetch failed', { cause: new Error('ECONNRESET') })),
  ).rejects.toThrow(IaIndisponivelError);
  await expect(falhar(new TypeError('bug'))).rejects.toThrow('bug');
});
