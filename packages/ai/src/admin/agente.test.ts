import { describe, expect, it, vi } from 'vitest';
import { ferramentaTurnoIaSchema, usoTurnoIaSchema } from '@delfrance/schemas';
import { z } from 'zod';
import {
  FERRAMENTA_DESCONHECIDA,
  FerramentaRecusouError,
  executarAgente,
  ferramentaIa,
  novoRegistroAgente,
  type ChamadaFerramenta,
  type ConversarArgs,
  type ExecutarAgenteArgs,
  type RespostaModelo,
} from './agente';

const uso = { tokensEntrada: 100, tokensCache: 40, tokensSaida: 10 };

function diz(texto: string, extra: Partial<RespostaModelo> = {}): RespostaModelo {
  return { estado: 'completa', texto, chamadas: [], conteudo: null, uso, motivo: 'STOP', ...extra };
}
function chama(...chamadas: Array<[nome: string, args?: unknown]>): RespostaModelo {
  const lista = chamadas.map(
    ([nome, args = {}], i): ChamadaFerramenta => ({ id: `c${i}`, nome, args }),
  );
  return diz('', { chamadas: lista, conteudo: { eco: lista } });
}

/** Runs the loop over a script of model answers and keeps what the model was sent. */
function montar(respostas: RespostaModelo[], extra: Partial<ExecutarAgenteArgs> = {}) {
  const pedidos: ConversarArgs[] = [];
  const registro = novoRegistroAgente();
  const buscar = vi.fn(async ({ texto }: { texto: string }, _sinal: AbortSignal) => ({
    achados: [texto],
  }));
  const rodar = () =>
    executarAgente({
      conversar: async (args) => {
        pedidos.push({ ...args, mensagens: [...args.mensagens] });
        const proxima = respostas[pedidos.length - 1];
        if (!proxima) throw new Error('o roteiro acabou');
        return proxima;
      },
      modelo: 'm',
      instrucao: 'i',
      mensagens: [{ papel: 'usuario', texto: 'tem camiseta?' }],
      ferramentas: {
        buscar: ferramentaIa({
          descricao: 'Busca produtos',
          schema: z.strictObject({ texto: z.string().min(2) }),
          executar: buscar,
        }),
        transferir: ferramentaIa({
          descricao: 'Chama uma pessoa',
          schema: z.strictObject({ motivo: z.enum(['reembolso', 'outro']) }),
          encerra: true,
          executar: async ({ motivo }) => ({ motivo }),
        }),
      },
      registro,
      sinal: new AbortController().signal,
      ...extra,
    });
  return { rodar, pedidos, registro, buscar };
}
const nomes = (r: ReturnType<typeof novoRegistroAgente>) =>
  r.ferramentas.map(({ nome, ok }) => [nome, ok]);

describe('executarAgente', () => {
  it('answers without tools', async () => {
    const t = montar([diz('  Oi!  ')]);
    expect(await t.rodar()).toEqual({ fim: 'resposta', texto: 'Oi!' });
    expect(t.registro).toEqual({ uso: { chamadas: 1, ...uso }, ferramentas: [] });
  });

  it('runs the tool, echoes the model untouched and adds up the usage', async () => {
    const pedido = chama(['buscar', { texto: 'camiseta' }]);
    const { signal: sinal } = new AbortController();
    const t = montar([pedido, diz('Temos.')], { sinal });
    expect(await t.rodar()).toEqual({ fim: 'resposta', texto: 'Temos.' });
    expect(t.pedidos[0]!.ferramentas).toEqual([
      {
        nome: 'buscar',
        descricao: 'Busca produtos',
        parametros: expect.objectContaining({ required: ['texto'] }) as unknown,
      },
      {
        nome: 'transferir',
        descricao: 'Chama uma pessoa',
        parametros: expect.objectContaining({ required: ['motivo'] }) as unknown,
      },
    ]);
    expect(t.pedidos[0]!.sinal).toBe(sinal);
    expect(t.buscar.mock.calls[0]).toEqual([{ texto: 'camiseta' }, sinal]);
    const [, eco, resultados] = t.pedidos[1]!.mensagens;
    expect(eco).toEqual({ papel: 'eco', conteudo: pedido.conteudo });
    expect((eco as { conteudo: unknown }).conteudo).toBe(pedido.conteudo);
    expect(resultados).toEqual({
      papel: 'ferramentas',
      resultados: [
        { id: 'c0', nome: 'buscar', resposta: { ok: true, saida: { achados: ['camiseta'] } } },
      ],
    });
    expect(t.registro.uso).toEqual({
      chamadas: 2,
      tokensEntrada: 200,
      tokensCache: 80,
      tokensSaida: 20,
    });
    expect(nomes(t.registro)).toEqual([['buscar', true]]);
  });

  it('does not take the text beside a call for the answer', async () => {
    const t = montar([
      { ...chama(['buscar', { texto: 'boné' }]), texto: 'Vou verificar…' },
      diz('Não temos.'),
    ]);
    expect(await t.rodar()).toEqual({ fim: 'resposta', texto: 'Não temos.' });
  });

  it('gives one result per call, in order, when some fail', async () => {
    const t = montar([
      chama(['buscar', { texto: 'ok' }], ['buscar', { texto: 'x' }], ['toString'], ['apagar_tudo']),
      diz('fim'),
    ]);
    await t.rodar();
    const ultima = t.pedidos[1]!.mensagens.at(-1);
    if (ultima?.papel !== 'ferramentas') throw new Error('esperava os resultados');
    expect(ultima.resultados.map((r) => [r.id, r.nome, r.resposta.ok])).toEqual([
      ['c0', 'buscar', true],
      ['c1', 'buscar', false],
      ['c2', 'toString', false],
      ['c3', 'apagar_tudo', false],
    ]);
    expect(ultima.resultados[1]!.resposta).toMatchObject({
      erro: expect.stringMatching(/^Argumentos inválidos\. texto: /) as string,
    });
    expect(t.buscar).toHaveBeenCalledTimes(1);
    // The model's invented names stay out of the log.
    expect(nomes(t.registro)).toEqual([
      ['buscar', true],
      ['buscar', false],
      [FERRAMENTA_DESCONHECIDA, false],
      [FERRAMENTA_DESCONHECIDA, false],
    ]);
    // What the turn log will be asked to hold.
    expect(ferramentaTurnoIaSchema.array().parse(t.registro.ferramentas)).toHaveLength(4);
    expect(usoTurnoIaSchema.parse(t.registro.uso)).toEqual(t.registro.uso);
  });

  it('refuses an argument the tool does not declare', async () => {
    const t = montar([chama(['buscar', { texto: 'ok', clienteId: 'outro' }]), diz('fim')]);
    await t.rodar();
    expect(t.buscar).not.toHaveBeenCalled();
  });

  it('tells the model why a tool refused', async () => {
    const t = montar([chama(['buscar', { texto: 'ok' }]), diz('fim')]);
    t.buscar.mockRejectedValueOnce(new FerramentaRecusouError('Conta sem lista de preços.'));
    await t.rodar();
    expect(t.pedidos[1]!.mensagens.at(-1)).toMatchObject({
      resultados: [{ resposta: { ok: false, erro: 'Conta sem lista de preços.' } }],
    });
  });

  it('ends the turn on any other failure of a tool, keeping what was spent', async () => {
    const t = montar([chama(['buscar', { texto: 'ok' }])]);
    t.buscar.mockRejectedValueOnce(new TypeError('quebrou'));
    await expect(t.rodar()).rejects.toThrow(TypeError);
    expect(t.registro.uso.chamadas).toBe(1);
    expect(t.registro.uso.tokensEntrada).toBe(100);
    expect(nomes(t.registro)).toEqual([['buscar', false]]);
  });

  describe('a tool that ends the turn', () => {
    it('stops there, without the calls after it', async () => {
      const t = montar([
        chama(['transferir', { motivo: 'reembolso' }], ['buscar', { texto: 'ok' }]),
      ]);
      expect(await t.rodar()).toEqual({
        fim: 'ferramenta',
        nome: 'transferir',
        saida: { motivo: 'reembolso' },
      });
      expect(t.buscar).not.toHaveBeenCalled();
      expect(t.pedidos).toHaveLength(1);
    });

    it('does not end it when its arguments were wrong', async () => {
      const t = montar([
        chama(['transferir', { motivo: 'cansei' }]),
        chama(['transferir', { motivo: 'outro' }]),
      ]);
      expect(await t.rodar()).toMatchObject({ fim: 'ferramenta', saida: { motivo: 'outro' } });
    });

    it('still runs on the last call to the model', async () => {
      const t = montar([chama(['transferir', { motivo: 'outro' }])], { maxChamadasModelo: 1 });
      expect(await t.rodar()).toMatchObject({ fim: 'ferramenta' });
    });
  });

  describe('limits', () => {
    it.each<[string, Array<[string, unknown]>, string]>([
      [
        'refused',
        [
          ['transferir', { motivo: 'cansei' }],
          ['buscar', { texto: 'ok' }],
        ],
        'limite',
      ],
      [
        'accepted',
        [
          ['buscar', { texto: 'ok' }],
          ['transferir', { motivo: 'outro' }],
        ],
        'ferramenta',
      ],
    ])('runs only the ending tool on the last call, %s', async (_, chamadas, fim) => {
      const t = montar([chama(...chamadas)], { maxChamadasModelo: 1 });
      expect(await t.rodar()).toMatchObject({ fim });
      expect(t.buscar).not.toHaveBeenCalled();
    });

    it('stops at the last call to the model without running its tools', async () => {
      const sempre = chama(['buscar', { texto: 'ok' }]);
      const t = montar([sempre, sempre, sempre], { maxChamadasModelo: 3 });
      expect(await t.rodar()).toMatchObject({ fim: 'limite' });
      expect(t.pedidos).toHaveLength(3);
      expect(t.buscar).toHaveBeenCalledTimes(2);
    });

    it('allows exactly the maximum of tool calls, and runs none past it', async () => {
      const duas = chama(['buscar', { texto: 'aa' }], ['buscar', { texto: 'bb' }]);
      const cabe = montar([duas, diz('fim')], { maxChamadasFerramenta: 2 });
      expect(await cabe.rodar()).toMatchObject({ fim: 'resposta' });
      const passa = montar([duas, duas], { maxChamadasFerramenta: 3 });
      expect(await passa.rodar()).toMatchObject({ fim: 'limite' });
      expect(passa.buscar).toHaveBeenCalledTimes(2);
    });
  });

  describe('an answer that cannot be used', () => {
    it('never uses a truncated or blocked one, text and calls included', async () => {
      for (const estado of ['truncada', 'bloqueada'] as const) {
        const meia = { ...chama(['buscar', { texto: 'ok' }]), texto: 'O preço é R$ 1', estado };
        const t = montar([{ ...meia, motivo: 'X' }]);
        expect(await t.rodar()).toEqual({ fim: estado, detalhe: 'X' });
        expect(t.buscar).not.toHaveBeenCalled();
      }
    });

    it.each([
      ['a broken call', diz('', { estado: 'invalida', motivo: 'MALFORMED_FUNCTION_CALL' })],
      ['nothing', diz('  ')],
    ])('asks once more after %s, then gives up', async (_, ruim) => {
      const melhora = montar([ruim, diz('Oi')]);
      expect(await melhora.rodar()).toEqual({ fim: 'resposta', texto: 'Oi' });
      expect(melhora.pedidos[1]!.mensagens).toEqual(melhora.pedidos[0]!.mensagens);
      expect(melhora.registro.uso.chamadas).toBe(2);
      expect(await montar([ruim, ruim]).rodar()).toEqual({ fim: 'invalida', detalhe: ruim.motivo });
    });
  });

  it('does not run the calls of an answer it cannot trust', async () => {
    const ruim = { ...chama(['buscar', { texto: 'ok' }]), texto: 'R$ 1', estado: 'invalida' };
    const t = montar([ruim as RespostaModelo, diz('Oi')]);
    expect(await t.rodar()).toEqual({ fim: 'resposta', texto: 'Oi' });
    expect(t.buscar).not.toHaveBeenCalled();
  });

  it('counts a model call that fails, and keeps what came before', async () => {
    const t = montar([chama(['buscar', { texto: 'ok' }])]);
    await expect(t.rodar()).rejects.toThrow('o roteiro acabou');
    expect(t.registro.uso).toEqual({ chamadas: 2, ...uso });
  });

  describe('the deadline', () => {
    it('stops waiting for the model at once, with the reason it was given', async () => {
      class PerdeuAVez extends Error {}
      const prazo = new AbortController();
      const motivo = new PerdeuAVez();
      const t = montar([], {
        sinal: prazo.signal,
        // Deaf to the signal, as the SDK is between two retries.
        conversar: () => new Promise(() => {}),
      });
      const turno = t.rodar();
      prazo.abort(motivo);
      await expect(turno).rejects.toBe(motivo);
      expect(t.registro.uso.chamadas).toBe(1);
    });

    it('does not call the model after it', async () => {
      const t = montar([diz('Oi')], { sinal: AbortSignal.abort() });
      await expect(t.rodar()).rejects.toThrow(DOMException);
      expect(t.registro.uso.chamadas).toBe(0);
    });

    it('does not start another tool after it', async () => {
      const prazo = new AbortController();
      const t = montar([chama(['buscar', { texto: 'aa' }], ['buscar', { texto: 'bb' }])], {
        sinal: prazo.signal,
      });
      t.buscar.mockImplementationOnce(async () => {
        prazo.abort();
        return { achados: [] };
      });
      await expect(t.rodar()).rejects.toThrow(DOMException);
      expect(t.buscar).toHaveBeenCalledTimes(1);
      expect(nomes(t.registro)).toEqual([['buscar', true]]);
    });
  });

  it('shows each call to whoever asks, and logs only name, result and time', async () => {
    const usos: unknown[] = [];
    const t = montar(
      [
        chama(['buscar', { texto: 'ok' }], ['buscar', { texto: 'x' }], ['inventada', 1]),
        diz('fim'),
      ],
      { aoUsar: (u) => usos.push(u) },
    );
    await t.rodar();
    expect(usos).toMatchObject([
      { nome: 'buscar', args: { texto: 'ok' }, resposta: { ok: true, saida: { achados: ['ok'] } } },
      { nome: 'buscar', args: { texto: 'x' }, resposta: { ok: false } },
      { nome: FERRAMENTA_DESCONHECIDA, args: 1, resposta: { ok: false } },
    ]);
    expect(Object.keys(t.registro.ferramentas[0]!)).toEqual(['nome', 'ok', 'duracaoMs']);
  });

  it('leaves the history of the caller alone', async () => {
    const mensagens = [{ papel: 'usuario' as const, texto: 'oi' }];
    await montar([chama(['buscar', { texto: 'ok' }]), diz('fim')], { mensagens }).rodar();
    expect(mensagens).toHaveLength(1);
  });
});

describe('ferramentaIa', () => {
  it('describes what the model must send, before defaults', () => {
    const f = ferramentaIa({
      descricao: 'd',
      schema: z.strictObject({
        cep: z.string().describe('CEP de entrega'),
        limite: z.number().int().default(5),
      }),
      executar: async (args) => args,
    });
    expect(f.parametros).toEqual({
      type: 'object',
      properties: {
        cep: { type: 'string', description: 'CEP de entrega' },
        limite: expect.objectContaining({ type: 'integer', default: 5 }) as unknown,
      },
      required: ['cep'],
      additionalProperties: false,
    });
    expect(f.encerra).toBe(false);
  });

  it('hands over the parsed arguments, transformed once', async () => {
    const f = ferramentaIa({
      descricao: 'd',
      schema: z.strictObject({ n: z.number().overwrite((n) => n + 1) }),
      executar: async (args) => args,
    });
    const pronta = f.preparar({ n: 1 });
    if (!pronta.ok) throw new Error(pronta.erro);
    expect(await pronta.executar(new AbortController().signal)).toEqual({ n: 2 });
  });
});
