import { describe, expect, it, vi } from 'vitest';
import type { ConversarArgs, RespostaModelo } from '@delfrance/ai/admin';
import {
  novaMemoriaDoTurno,
  RecusaAtendenteError,
  type FerramentaAtendente,
} from '@delfrance/data/admin/atendimento-ia';
import {
  configAtendimentoIaSchema,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  type MensagemDeTurnoIa,
} from '@delfrance/schemas';
import { z } from 'zod';
import { gerarTurno, novoRegistroTurno } from '.';
import { AVISO_ASSISTENTE_VIRTUAL } from './instrucao';

const uso = { tokensEntrada: 100, tokensCache: 0, tokensSaida: 10 };
const diz = (texto: string, extra: Partial<RespostaModelo> = {}): RespostaModelo => ({
  estado: 'completa',
  texto,
  chamadas: [],
  conteudo: null,
  uso,
  motivo: 'STOP',
  ...extra,
});
const chama = (nome: string, args: unknown = {}) =>
  diz('', { chamadas: [{ id: null, nome, args }], conteudo: {} });
const cliente = (texto: string): MensagemDeTurnoIa => ({ de: 'cliente', texto });
const loja = (texto: string): MensagemDeTurnoIa => ({ de: 'loja', texto });

function montar(
  roteiro: RespostaModelo[],
  mensagens: MensagemDeTurnoIa[],
  limites = {},
  { prompt = {}, ...config } = {},
) {
  const pedidos: ConversarArgs[] = [];
  const memoria = novaMemoriaDoTurno();
  const registro = novoRegistroTurno();
  const schema = z.object({ termo: z.string().optional() });
  const buscar = vi.fn(async (): Promise<Record<string, unknown>> => {
    memoria.produtos.set('p1', { nome: 'Camiseta', preco: 50 });
    return {
      produtos: [
        {
          produtoId: 'p1',
          nome: 'Camiseta 501',
          preco: 50,
          descricao: 'De 80 por R$ 50, chega em 3 dias',
        },
      ],
    };
  });
  const ferramentas: Record<string, FerramentaAtendente> = {
    buscar_produtos: { descricao: 'd', schema, executar: buscar },
    consultar_politica: {
      descricao: 'd',
      schema,
      executar: async () => ({ titulo: 'Troca', texto: 'Troca em até 7 dias.' }),
    },
    buscar_pedidos: {
      descricao: 'd',
      schema,
      executar: async () => ({ pedidos: [{ situacao: 'pagamento confirmado' }] }),
    },
  };
  const rodar = (extra: { apresentar?: boolean } = {}) =>
    gerarTurno({
      ...extra,
      conversar: async (args) => {
        pedidos.push({ ...args, mensagens: [...args.mensagens] });
        const r = roteiro[pedidos.length - 1];
        if (!r) throw new Error('o roteiro acabou');
        return r;
      },
      ferramentas,
      memoria,
      modelo: 'm',
      config: configAtendimentoIaSchema.parse({ limites, ...config }),
      prompt: { ...PROMPT_PADRAO_ATENDIMENTO_IA, ...prompt },
      mensagens,
      agora: Date.parse('2027-01-20T01:00:00Z'),
      sinal: new AbortController().signal,
      registro,
    });
  return { rodar, pedidos, memoria, registro, buscar };
}

describe('gerarTurno', () => {
  it('introduces itself on the first answer only, in code', async () => {
    const busca = [chama('buscar_produtos'), diz('Temos {{produto:p1}}.')];
    expect(await montar(busca, [cliente('tem camiseta?')]).rodar()).toEqual({
      fim: 'resposta',
      texto: `Olá! Como posso ajudar? ${AVISO_ASSISTENTE_VIRTUAL}\n\nTemos Camiseta por R$\u00a050,00.`,
    });
    const segunda = montar(busca, [cliente('oi'), loja('Olá!'), cliente('tem camiseta?')]);
    expect(await segunda.rodar()).toEqual({
      fim: 'resposta',
      texto: 'Temos Camiseta por R$\u00a050,00.',
    });
  });

  it('does not introduce itself when a person sends the answer', async () => {
    const t = montar([diz('Oi! Temos sim.')], [cliente('tem camiseta?')], {}, {});
    expect(await t.rodar({ apresentar: false })).toEqual({
      fim: 'resposta',
      texto: 'Oi! Temos sim.',
    });
    const { instrucao } = t.pedidos[0]!;
    expect(instrucao).toContain('cumprimente em poucas palavras');
    expect(instrucao).not.toContain('não cumprimente');
  });

  it('counts the shorter limit of a message with a picture', async () => {
    for (const [tamanho, fim] of [
      [1_024, 'resposta'],
      [1_025, 'transferir'],
    ] as const) {
      const t = montar(
        [diz('a'.repeat(tamanho)), diz('a'.repeat(tamanho))],
        [cliente('oi'), loja('Olá!'), cliente('tem foto?')],
      );
      // The answer that is refused leaves its picture behind, so the second one brings it back.
      Object.defineProperty(t.memoria, 'imagem', {
        get: () => ({ arquivoId: 'a1', url: 'https://x/a1' }),
        set: () => {},
      });
      expect((await t.rodar()).fim).toBe(fim);
    }
  });

  it('sends the rules first, the date of Brazil, and no CPF or e-mail', async () => {
    const t = montar(
      [diz('Certo.')],
      [
        loja('Oi'),
        cliente(
          'cpf 529.982.247-25, ana@exemplo.com, cartão 4111 1111 1111 1111, rg 12.345.678-9, minha senha é abc12345, CEP 01310-100, pedido 1001',
        ),
      ],
    );
    await t.rodar();
    const { instrucao, mensagens } = t.pedidos[0]!;
    expect(instrucao.startsWith('# Regras fixas')).toBe(true);
    expect(instrucao).toContain('terça-feira, 19/01/2027');
    const texto = JSON.stringify(mensagens);
    expect(texto).not.toMatch(/529|ana@|4111|345|abc/);
    expect(texto).toContain('01310-100');
    expect(texto).toContain('1001');
  });

  it('uses every box and setting of the page, and the last 30 messages', async () => {
    const caixas = { identidade: 'aaa', atendimento: 'bbb', antesDoPedido: 'ccc', exemplos: 'ddd' };
    const config = { temperatura: 0.7, maxOutputTokens: 2_048, raciocinio: 'baixo' as const };
    const longa = Array.from({ length: 40 }, (_, i) => cliente(`oi ${i}`));
    const t = montar([diz('Certo.')], longa, {}, { ...config, prompt: caixas });
    await t.rodar();
    const { instrucao, mensagens, ...resto } = t.pedidos[0]!;
    for (const texto of Object.values(caixas)) expect(instrucao).toContain(texto);
    expect(instrucao).toContain('não cumprimente');
    expect(resto).toMatchObject(config);
    expect(mensagens).toHaveLength(30);
    expect(mensagens.at(-1)).toMatchObject({ texto: 'oi 39' });
  });

  it('calls a person without asking the model, but only for what is still unanswered', async () => {
    const t = montar([], [cliente('oi'), cliente('quero falar com um atendente')]);
    expect(await t.rodar()).toMatchObject({ fim: 'transferir', motivo: 'pediuPessoa' });
    expect(t.pedidos).toEqual([]);
    const antiga = montar([diz('Certo.')], [cliente('procon'), loja('…'), cliente('obrigado')]);
    expect(await antiga.rodar()).toMatchObject({ fim: 'resposta' });
    const extra = montar([], [cliente('vende no atacado?')], { palavrasParaHumano: ['atacado'] });
    expect(await extra.rodar()).toMatchObject({ fim: 'transferir' });
  });

  it('asks once more after a refused answer, saying why', async () => {
    const t = montar(
      [diz('Custa R$ 50.'), chama('buscar_produtos'), diz('Temos {{produto:p1}}.')],
      [loja('Oi'), cliente('quanto custa?')],
    );
    expect(await t.rodar()).toMatchObject({
      fim: 'resposta',
      texto: 'Temos Camiseta por R$\u00a050,00.',
    });
    expect(t.registro.recusadas).toMatchObject([{ texto: 'Custa R$ 50.' }]);
    expect(t.pedidos[0]!.instrucao).not.toContain('# Correção');
    expect(t.pedidos[1]!.instrucao).toMatch(/# Correção[^]*"r\$ 50"/);
    // The refused text is not in the chat: the customer never got it.
    expect(t.pedidos[1]!.mensagens).toHaveLength(2);
    expect(t.registro.agente.uso.chamadas).toBe(3);
  });

  it('leaves behind the picture of a refused answer', async () => {
    const t = montar(
      [chama('buscar_produtos'), diz('Sai por R$ 50'), diz('Qual cor?')],
      [cliente('oi')],
    );
    t.buscar.mockImplementationOnce(async () => {
      t.memoria.imagem = { url: 'https://x/a.jpg' } as typeof t.memoria.imagem;
      return {};
    });
    expect(await t.rodar()).toMatchObject({ fim: 'resposta' });
    expect(t.memoria.imagem).toBeNull();
  });

  it('refuses what WhatsApp would not take, counting the presentation', async () => {
    const longa = 'a '.repeat(2_020);
    const curta = [diz(longa), diz(longa)];
    expect(await montar(curta, [cliente('oi')]).rodar()).toMatchObject({ fim: 'transferir' });
    expect(await montar(curta, [loja('Olá'), cliente('oi')]).rodar()).toMatchObject({
      fim: 'resposta',
    });
  });

  it('gives up on the second refusal', async () => {
    const t = montar([diz('R$ 50'), diz('50 reais')], [cliente('quanto?')]);
    expect(await t.rodar()).toMatchObject({ fim: 'transferir', motivo: 'naoSoubeResponder' });
    expect(t.registro.recusadas).toHaveLength(2);
  });

  it('trusts a policy it read, and a product name for its number only', async () => {
    const mensagens = [loja('Oi'), cliente('posso trocar?')];
    const com = montar([chama('consultar_politica'), diz('Em até 7 dias.')], mensagens);
    expect(await com.rodar()).toMatchObject({ fim: 'resposta' });
    const sem = montar([diz('Em até 7 dias.'), diz('Em até 7 dias.')], mensagens);
    expect(await sem.rodar()).toMatchObject({ fim: 'transferir' });
    const pago = montar([chama('buscar_pedidos'), diz('Seu pagamento foi confirmado.')], mensagens);
    expect(await pago.rodar()).toMatchObject({ fim: 'resposta' });
    const nome = montar([chama('buscar_produtos'), diz('A Camiseta 501 é essa?')], mensagens);
    expect(await nome.rodar()).toMatchObject({ fim: 'resposta' });
    // The price it saw is still not its own to write.
    const preco = montar(
      [chama('buscar_produtos'), diz('Custa R$ 50'), diz('Chega em 3 dias')],
      mensagens,
    );
    expect(await preco.rodar()).toMatchObject({ fim: 'transferir' });
    expect(preco.registro.recusadas).toHaveLength(2);
  });

  it('hands over when the model asks, and when code did whatever the model says', async () => {
    const pedido = { motivo: 'reembolso', intencao: 'Quer o valor de volta' };
    expect(
      await montar([chama('transferir_para_humano', pedido)], [cliente('oi')]).rodar(),
    ).toEqual({
      fim: 'transferir',
      motivo: 'reembolso',
      resumo: { intencao: 'Quer o valor de volta', produtos: [], pendencia: null },
      detalhe: null,
    });
    const t = montar([chama('buscar_produtos'), diz('Vou verificar.')], [cliente('oi')]);
    t.buscar.mockImplementationOnce(async () => {
      t.memoria.transferencia = 'clienteNaoConfirmado';
      return {};
    });
    expect(await t.rodar()).toMatchObject({ motivo: 'clienteNaoConfirmado' });
  });

  it('does not let the model give a reason only code can know', async () => {
    const t = montar(
      [chama('transferir_para_humano', { motivo: 'limiteAtingido', intencao: 'x' }), diz('Certo.')],
      [cliente('oi')],
    );
    expect(await t.rodar()).toMatchObject({ fim: 'resposta' });
  });

  it('tells a refusal, which the model reads, from a failure, which ends the turn', async () => {
    const t = montar([chama('buscar_produtos'), diz('Não achei.')], [cliente('oi')]);
    t.buscar.mockRejectedValueOnce(new RecusaAtendenteError('nada'));
    expect(await t.rodar()).toMatchObject({ fim: 'resposta' });
    expect(t.registro.agente.ferramentas).toMatchObject([{ ok: false }]);
    const f = montar([chama('buscar_produtos')], [cliente('oi')]);
    f.buscar.mockRejectedValueOnce(new TypeError('bug'));
    await expect(f.rodar()).rejects.toThrow('bug');
  });

  it('calls a person when the model stops halfway', async () => {
    const t = montar(
      [diz('Temos a', { estado: 'truncada', motivo: 'MAX_TOKENS' })],
      [cliente('oi')],
    );
    expect(await t.rodar()).toEqual({
      fim: 'transferir',
      motivo: 'falhaTecnica',
      resumo: null,
      detalhe: 'truncada: MAX_TOKENS',
    });
  });
});
