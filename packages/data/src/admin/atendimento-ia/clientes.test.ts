import { describe, expect, it } from 'vitest';
import { banco, type Doc } from '../../testing/bancoDeTeste';
import { ferramentasDoCliente, novaMemoriaDoTurno, RecusaAtendenteError } from '.';

const AGORA = Date.parse('2027-01-20T12:00:00Z');
const us = (iso: string) => Date.parse(iso) * 1000;
const CONTROLE = 'chat/c1/controleIa/atual';

const pedido = (clienteId: string, numero: string, dia: string, extra: Doc = {}): Doc => ({
  ehSaida: true,
  estado: 'pago',
  numero,
  clientePedidoOuterRef: `documents/clientes/${clienteId}`,
  timestamp: us(dia),
  itens: {},
  valorCobrado: 987.65,
  observacoesInternas: 'NOTA-INTERNA',
  ...extra,
});
const entrega = (endereco: string, extra: Doc = {}) => ({
  freteInicial: {
    estado: 'aCaminho',
    enderecoFreteOuterReference: `documents/clientes/${endereco}`,
    custoFinal: 12.34,
    ...extra,
  },
});

/** Maria bought before. The conversa's phone is hers on file, but maybe not in real life. */
const base = (): Record<string, Doc> => ({
  'chat/c1': {
    origem: 'whatsapp',
    clienteOuterRef: 'documents/clientes/maria',
    atendimentoIa: { sessaoId: 's1', status: 'ativa', modo: 'automatica', iniciadoEm: AGORA },
  },
  [CONTROLE]: { sessaoId: 's1', seq: 3, versaoPrompt: 0, modelo: 'm' },
  'clientes/maria': {
    nome: 'Maria da Silva',
    nomeBusca: 'maria da silva',
    email: 'maria@exemplo.test',
    telefone: '5511988887777',
  },
  'clientes/maria/enderecos/casa': { cep: '01310100' },
  'clientes/maria/enderecos/novo': { cep: '04538133' },
  'clientes/joao': {
    nome: 'João Souza',
    nomeBusca: 'joao souza',
    cpf_cnpj: '52998224725',
    email: 'joao@exemplo.test',
  },
  'clientes/joao/enderecos/casa': { cep: '20040002' },
  'pedidos/p1': pedido('maria', '23456', '2027-01-10T12:00:00Z', entrega('maria/enderecos/casa')),
  'pedidos/p2': pedido('joao', '25555', '2027-01-12T12:00:00Z', entrega('joao/enderecos/casa')),
});

function montar(docs: Record<string, Doc>, ...textosDoCliente: string[]) {
  const { db } = banco(docs);
  const ctx = {
    db,
    conversaId: 'c1',
    sessaoId: 's1',
    telefone: '5511988887777',
    textosDoCliente,
    agora: AGORA,
    memoria: novaMemoriaDoTurno(),
  };
  const ferramentas = ferramentasDoCliente(ctx);
  const usar = async (nome: string, args: Doc = {}) => {
    const f = ferramentas[nome]!;
    return f.executar(f.schema.parse(args));
  };
  return { ctx, usar, confirmacao: () => docs[CONTROLE]!.confirmacao as Doc | undefined };
}

describe('buscar_cliente', () => {
  it('says what to ask for, and nothing that is on file', async () => {
    const { usar } = montar(base());
    expect(await usar('buscar_cliente')).toEqual({
      confirmado: false,
      cadastro: 'um',
      pedirDois: ['número do pedido', 'CEP de entrega', 'e-mail', 'nome completo'],
    });
  });

  it.each([
    ['e-mail', 'é joao@exemplo.test', {}],
    ['CPF', 'cpf 529.982.247-25', {}],
    ['full name', 'João Souza', { nome: 'João Souza' }],
    ['order number', 'pedido 25555', { numeroPedido: '25555' }],
  ])('widens the search with the %s the customer wrote', async (_, texto, args) => {
    expect(await montar(base(), texto).usar('buscar_cliente', args)).toMatchObject({
      cadastro: 'varios',
    });
    // Not written by the customer: not searched.
    if (Object.keys(args).length > 0)
      expect(await montar(base(), 'oi').usar('buscar_cliente', args)).toMatchObject({
        cadastro: 'um',
      });
  });

  it('finds a customer by an additional phone, and nobody when there is nobody', async () => {
    const docs = base();
    docs['chat/c1']!.clienteOuterRef = null;
    docs['clientes/maria']!.telefone = null;
    expect(await montar(docs).usar('buscar_cliente')).toMatchObject({ cadastro: 'nenhum' });
    docs['clientes/maria']!.telefonesAdicionais = ['5511988887777'];
    expect(await montar(docs).usar('buscar_cliente')).toMatchObject({ cadastro: 'um' });
    // WhatsApp sends an old number without the ninth digit.
    const antigo = montar(docs);
    antigo.ctx.telefone = '551188887777';
    expect(await antigo.usar('buscar_cliente')).toMatchObject({ cadastro: 'um' });
  });
});

describe('confirmar_cliente', () => {
  const NAO = { confirmado: false };

  it.each([
    ['number and CEP', 'pedido 23456, cep 01310-100', { numeroPedido: '23456', cep: '01310-100' }],
    ['number and e-mail', '23456 maria@exemplo.test', { numeroPedido: '23456' }],
    ['CEP and name', 'Maria da Silva 01310100', { nome: 'Maria da Silva', cep: '01310100' }],
  ])('confirms with %s', async (_, texto, args) => {
    const { usar, confirmacao } = montar(base(), texto);
    expect(await usar('confirmar_cliente', args)).toEqual({ confirmado: true });
    expect(confirmacao()).toEqual({
      clienteDaConversaId: 'maria',
      clienteIds: ['maria'],
      falhas: 0,
      tentativas: [],
    });
    expect(await usar('buscar_cliente')).toEqual({ confirmado: true });
  });

  it('confirms who the data is about, not whose phone it is', async () => {
    const { usar, confirmacao } = montar(base(), '25555 João Souza');
    await usar('confirmar_cliente', { numeroPedido: '25555', nome: 'João Souza' });
    expect(confirmacao()).toMatchObject({ clienteDaConversaId: 'maria', clienteIds: ['joao'] });
  });

  it.each([
    ['one right fact', '23456 e 99999-999', { numeroPedido: '23456', cep: '99999-999' }],
    // The number is Maria's and the CEP is João's.
    ['facts of two people', '23456 e 20040-002', { numeroPedido: '23456', cep: '20040-002' }],
    // On file, but no order ever went there: the attendant itself may have added it.
    [
      'an address no order used',
      '04538-133 Maria da Silva',
      { cep: '04538133', nome: 'Maria da Silva' },
    ],
  ])('refuses %s, without saying which was wrong', async (_, texto, args) => {
    const { usar, confirmacao } = montar(base(), texto);
    const resposta = await usar('confirmar_cliente', args);
    expect(resposta).toMatchObject(NAO);
    expect(confirmacao()).toMatchObject({ clienteIds: [], falhas: 1 });
    const errado = montar(base(), '11111 e 99999-999');
    expect(
      await errado.usar('confirmar_cliente', { numeroPedido: '11111', cep: '99999-999' }),
    ).toEqual(resposta);
  });

  it('finds by name a customer who left out the "de", with no phone on file', async () => {
    const docs = base();
    Object.assign(docs['clientes/joao']!, { nome: 'João de Souza', nomeBusca: 'joao de souza' });
    const { usar, confirmacao } = montar(docs, 'João Souza 20040-002');
    await usar('confirmar_cliente', { nome: 'João Souza', cep: '20040-002' });
    expect(confirmacao()).toMatchObject({ clienteIds: ['joao'], falhas: 0 });
  });

  it('counts a wrong guess about someone else, sent beside the customer’s own data', async () => {
    const docs = base();
    const tentar = async (numeroPedido: string) => {
      const m = montar(docs, `João Souza joao@exemplo.test 01310-100 ${numeroPedido}`);
      return m.usar('confirmar_cliente', { nome: 'João Souza', cep: '01310100', numeroPedido });
    };
    for (const n of ['23453', '23454', '23455'])
      expect(await tentar(n)).toEqual({ confirmado: true });
    // Maria's number and CEP, too late.
    expect(await tentar('23456')).toMatchObject(NAO);
    expect(docs[CONTROLE]!.confirmacao).toMatchObject({ clienteIds: ['joao'], falhas: 3 });
  });

  it('takes no draft as proof', async () => {
    const docs = base();
    docs['pedidos/p1']!.estado = 'iniciado';
    const { usar } = montar(docs, '23456 01310-100 maria@exemplo.test');
    expect(
      await usar('confirmar_cliente', { numeroPedido: '23456', cep: '01310100' }),
    ).toMatchObject(NAO);
  });

  it('does not count an attempt without two facts', async () => {
    const { usar, confirmacao } = montar(base(), '23456');
    await expect(
      usar('confirmar_cliente', { numeroPedido: '23456', cep: '01310100', nome: 'Maria da Silva' }),
    ).rejects.toThrow(RecusaAtendenteError);
    expect(confirmacao()).toBeUndefined();
  });

  it('counts the same wrong data once, however many turns read it', async () => {
    const docs = base();
    const texto = '11111, 22222, 99999-999 e 88888-888';
    const tentar = async (args: Doc) => {
      const m = montar(docs, texto);
      expect(await m.usar('confirmar_cliente', args)).toMatchObject(NAO);
      return (m.confirmacao() as Doc).falhas;
    };
    expect(await tentar({ numeroPedido: '11111', cep: '99999-999' })).toBe(1);
    expect(await tentar({ numeroPedido: '11111', cep: '99999999' })).toBe(1);
    expect(await tentar({ numeroPedido: '22222', cep: '88888-888' })).toBe(2);
    // Each half was tried, but not together: it may be right, so it is a guess.
    expect(await tentar({ numeroPedido: '11111', cep: '88888-888' })).toBe(3);
  });

  it('compares once per answer, and calls a person after three failures', async () => {
    const docs = base();
    const errar = async (numeroPedido: string) => {
      const m = montar(docs, `${numeroPedido} e 99999-999`);
      const r = await m.usar('confirmar_cliente', { numeroPedido, cep: '99999999' });
      return { ...m, r };
    };
    const primeira = await errar('11111');
    // Asked again in the same turn: the same answer, and nothing is counted.
    expect(
      await primeira.usar('confirmar_cliente', { numeroPedido: '11111', cep: '99999999' }),
    ).toEqual(primeira.r);
    expect(primeira.confirmacao()).toMatchObject({ falhas: 1 });
    expect((await errar('11112')).ctx.memoria.transferencia).toBeNull();
    const terceira = await errar('11113');
    expect(terceira.ctx.memoria.transferencia).toBe('clienteNaoConfirmado');
    expect(terceira.confirmacao()).toMatchObject({ falhas: 3 });
    // The right data does not reopen it.
    const certa = montar(docs, '23456 01310-100');
    const args = { numeroPedido: '23456', cep: '01310100' };
    expect(await certa.usar('confirmar_cliente', args)).toMatchObject(NAO);
    expect(certa.confirmacao()).toMatchObject({ clienteIds: [], falhas: 3 });
  });
});

describe('buscar_pedidos', () => {
  const confirmado = (docs = base(), clienteIds = ['maria']) => {
    docs[CONTROLE]!.confirmacao = { clienteDaConversaId: 'maria', clienteIds, falhas: 0 };
    return docs;
  };

  it('needs a confirmation of this session and of this cliente', async () => {
    const recusa = async (docs: Record<string, Doc>) =>
      expect(montar(docs).usar('buscar_pedidos')).rejects.toThrow(RecusaAtendenteError);
    await recusa(base());
    const trocado = confirmado();
    trocado['chat/c1']!.clienteOuterRef = 'documents/clientes/joao';
    await recusa(trocado);
    const outraSessao = confirmado();
    outraSessao['chat/c1']!.atendimentoIa = { sessaoId: 's2' };
    await recusa(outraSessao);
    const controleVelho = confirmado();
    controleVelho[CONTROLE]!.sessaoId = 's0';
    await recusa(controleVelho);
  });

  it('shows the order as a customer reads it, and nothing else', async () => {
    const docs = confirmado();
    docs['produtos/cam-p'] = { nome: 'Camiseta P', paiId: 'cam', precoDeCusto: 11.11 };
    docs['pedidos/p1'] = pedido('maria', '23456', '2027-01-11T01:30:00Z', {
      itens: {
        'cam-p': [
          {
            produtoUid: 'documents/produtos/cam-p',
            ordem: 2,
            quantidade: 2,
            custo: 11.11,
            precoDeVenda: 50,
          },
        ],
        x: [
          {
            produtoUid: null,
            ordem: 1,
            quantidade: 1,
            sku: 'SKU-SECRETO',
            nomeDeVenda: 'Boné azul',
          },
        ],
        y: [
          { produtoUid: 'documents/produtos/sumiu', ordem: 3, quantidade: 1, sku: 'SKU-SECRETO' },
        ],
      },
      ...entrega('maria/enderecos/casa', {
        transportadora: { nome: 'Correios' },
        codRastreio: 'AA123456789BR',
        rastreiosPacotes: ['AA123456789BR', 'AA987654321BR'],
        dataPrevisaoEntrega: us('2027-01-22T12:00:00Z'),
      }),
    });
    const { usar, ctx } = montar(docs);
    const esperado = {
      pedidoId: 'p1',
      numero: '23456',
      data: '10/01/2027',
      situacao: 'pagamento confirmado',
      itens: [
        { nome: 'Boné azul', quantidade: 1 },
        { nome: 'Camiseta P', quantidade: 2 },
        { nome: 'Produto', quantidade: 1 },
      ],
      entrega: {
        situacao: 'a caminho',
        transportadora: 'Correios',
        rastreios: ['AA123456789BR', 'AA987654321BR'],
        previsao: '22/01/2027',
        entregueEm: null,
      },
    };
    expect(await usar('buscar_pedidos')).toEqual({ pedidos: [esperado] });
    expect(ctx.memoria.pedidos.get('p1')).toEqual(esperado);
  });

  it('answers the same for an order of someone else and one that does not exist', async () => {
    const pedir = (numeroPedido: string) =>
      montar(confirmado()).usar('buscar_pedidos', { numeroPedido });
    const erro = async (n: string) =>
      pedir(n).then(
        () => 'mostrou',
        (e: unknown) => (e instanceof RecusaAtendenteError ? e.message : String(e)),
      );
    expect(await pedir('#23456')).toMatchObject({ pedidos: [{ pedidoId: 'p1' }] });
    expect(await erro('25555')).toBe(await erro('29999'));
  });

  it('sorts the orders of duplicated records, limits them and filters by period', async () => {
    const docs = confirmado(base(), ['maria', 'joao']);
    for (let i = 1; i <= 5; i += 1)
      docs[`pedidos/v${i}`] = pedido('maria', `2100${i}`, `2026-0${i}-01T12:00:00Z`);
    docs['pedidos/rascunho'] = pedido('maria', 'VEN-000001', '2027-01-19T12:00:00Z', {
      estado: 'iniciado',
    });
    docs['pedidos/entrada'] = pedido('maria', 'COM-000001', '2027-01-19T12:00:00Z', {
      ehSaida: false,
    });
    const { usar } = montar(docs);
    const ids = (r: Doc) => (r.pedidos as Doc[]).map((p) => p.pedidoId);
    const todos = await usar('buscar_pedidos');
    expect(ids(todos)).toEqual(['p2', 'p1', 'v5', 'v4', 'v3']);
    expect(todos.haMais).toBe(true);
    const recentes = await usar('buscar_pedidos', { ultimosDias: 9 });
    expect(ids(recentes)).toEqual(['p2']);
    expect(recentes).not.toHaveProperty('haMais');
  });
});
