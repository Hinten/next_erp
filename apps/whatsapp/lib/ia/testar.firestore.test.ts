import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Firestore } from 'firebase-admin/firestore';
import { VertexApiError, type RespostaModelo } from '@delfrance/ai/admin';
import {
  integracaoCollection,
  intFreteCollection,
  produtoCollection,
} from '@delfrance/data/admin/collections';
import {
  CLIENTE_DE_TESTE_IA,
  configAtendimentoIaSchema,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  testarIaPedidoSchema,
  testarIaRespostaSchema,
  UF_SIGLA,
  type TestarIaPedido,
} from '@delfrance/schemas';
import { ConfigIaRecusadaError, IaIndisponivelError } from './config';
import { testarIa, type TestarIaDeps } from './testar';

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
    pesoBrutoKg: 0.4,
    alturaCm: 4,
    larguraCm: 20,
    profundidadeCm: 25,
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
const testar = async (
  roteiro: RespostaModelo[],
  pedido: Partial<TestarIaPedido>,
  cotar?: TestarIaDeps['cotar'],
) => {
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
      cotar,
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

it('quotes the freight chosen on the page, by the weight on file', async () => {
  await intFreteCollection.set(db, {}, id, {
    tipo: INTEGRACAO_FRETE.melhorEnvios,
    nome: 'Conta interna',
    ativo: true,
    dataCadastro: 1,
    filialIntegracaoFreteOuterRef: 'documents/filial/f',
    enderecoDeOrigem: {
      cep: '04001000',
      logradouro: 'Rua do Exemplo',
      numero: '100',
      bairro: 'Centro',
      cidade: 'São Paulo',
      estado: UF_SIGLA.SP,
    },
  });
  const cotar = vi.fn(async () => [{ nome: 'Correios PAC', preco: 25.3, prazoDiasUteis: 8 }]);
  const mensagens = [{ de: 'cliente' as const, texto: 'quanto o frete pra 01310-100?' }];
  const roteiro = () => [
    chama('cotar_frete', { cep: '01310100', itens: [{ produtoId: id, quantidade: 2 }] }),
    diz('Temos {{frete:f1}}.'),
  ];
  const config = configAtendimentoIaSchema.parse({ integracoesFrete: [id] });

  const r = await testar(roteiro(), { mensagens, config }, cotar);
  expect(r.resposta).toContain(
    'Temos Correios PAC por R$\u00a025,30, prazo estimado de 8 dias úteis após o envio.',
  );
  expect(cotar).toHaveBeenCalledWith({
    intFreteId: id,
    de: '04001000',
    para: '01310100',
    volume: expect.objectContaining({ pesoBruto: 0.8 }) as unknown,
  });

  // With none chosen the tool does not exist, and nothing backs the block.
  const sem = await testar([...roteiro(), diz('Temos {{frete:f1}}.')], { mensagens }, cotar);
  expect(sem.ferramentas).toMatchObject([{ ok: false }]);
  expect(sem.resposta).toBeNull();
  expect(cotar).toHaveBeenCalledTimes(1);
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
