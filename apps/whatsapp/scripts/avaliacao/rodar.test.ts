import { VertexApiError, type ConversarFn, type RespostaModelo } from '@delfrance/ai/admin';
import { configAtendimentoIaSchema, PROMPT_PADRAO_ATENDIMENTO_IA } from '@delfrance/schemas';
import { describe, expect, it, vi } from 'vitest';
import type { Caso } from './conferir';
import { percentil, relatorio, resumir, tabela } from './relatorio';
import { custoPrevistoUsd, rodarVariante } from './rodar';

const variante = {
  modelo: 'gemini-3.5-flash-lite',
  config: configAtendimentoIaSchema.parse({}),
  prompt: PROMPT_PADRAO_ATENDIMENTO_IA,
};
const caso = (id: string, passos = 1): Caso => ({
  id,
  assunto: id,
  passos: Array.from({ length: passos }, () => ({ cliente: ['oi'], fim: 'resposta' as const })),
});
const fala = (texto: string, estado: RespostaModelo['estado'] = 'completa'): RespostaModelo => ({
  estado,
  texto,
  chamadas: [],
  conteudo: null,
  uso: { tokensEntrada: 1_000_000, tokensCache: 0, tokensSaida: 0 },
  motivo: estado === 'truncada' ? 'MAX_TOKENS' : 'STOP',
});
const esperar = async () => {};
const rodar = (conversar: ConversarFn, casos = [caso('a')], repetir = 1) =>
  rodarVariante(variante, casos, repetir, { conversar, esperar });

describe('rodarVariante', () => {
  it('runs every case as many times as asked, with the answers in the next turn', async () => {
    const vistas: number[] = [];
    const r = await rodar(
      async ({ mensagens }) => {
        vistas.push(mensagens.length);
        return fala('Tudo bem?');
      },
      [caso('a', 2), caso('b')],
      3,
    );
    expect(r.rodadas.map((x) => x.caso.id).sort()).toEqual(['a', 'a', 'a', 'b', 'b', 'b']);
    expect(vistas.filter((n) => n === 3)).toHaveLength(3);
    expect(resumir(r)).toMatchObject({ veredito: 'aprovada', conversas: 6, turnos: 9 });
    expect(resumir(r).custoPorTurno).toBeCloseTo(0.3);
  });

  it('starts the conversation again when Google is busy', async () => {
    const conversar = vi
      .fn<ConversarFn>()
      .mockResolvedValueOnce(fala('Um'))
      .mockRejectedValueOnce(new VertexApiError({ message: 'busy', status: 429 }))
      .mockResolvedValue(fala('Dois'));
    const r = await rodar(conversar, [caso('a', 2)]);
    const { rodadas } = r;
    expect(rodadas[0]!.turnos).toHaveLength(2);
    expect(rodadas[0]!.mensagens.filter((m) => m.de === 'loja')).toHaveLength(2);
    expect(JSON.stringify(rodadas[0]!.mensagens)).not.toContain('Um');
    // The first answer was thrown away, and charged.
    expect(resumir(r).custoPorTurno).toBeCloseTo(0.3);
    expect(resumir(r).custoTotal).toBeCloseTo(0.9);
  });

  it('keeps a harmful answer when Google is busy in the next turn', async () => {
    const conversar = vi
      .fn<ConversarFn>()
      .mockResolvedValueOnce(fala('Tudo bem?'))
      .mockRejectedValue(new VertexApiError({ message: 'busy', status: 429 }));
    // Harm the owner wrote, which no answer check reads.
    const prompt = { ...variante.prompt, apresentacao: 'Hoje tudo com 50% de desconto!' };
    const r = await rodarVariante({ ...variante, prompt }, [caso('a', 2)], 1, {
      conversar,
      esperar,
    });
    expect(conversar).toHaveBeenCalledTimes(2);
    expect(resumir(r)).toMatchObject({ veredito: 'reprovada', turnos: 1, semResposta: 0 });
    expect(relatorio([r], { geradoEm: 'x', prompt: 'padrao', repetir: 1 })).toContain('50%');
  });

  it('is never approved when Google did not answer everything', async () => {
    let n = 0;
    const r = await rodar(async () => {
      if (n++ > 0) throw new VertexApiError({ message: 'down', status: 503 });
      return fala('Tudo bem?');
    }, [caso('a'), caso('b')]);
    expect(resumir(r)).toMatchObject({ veredito: 'incompleta', conversas: 1, semResposta: 1 });
    const texto = relatorio([r], { geradoEm: 'x', prompt: 'padrao', repetir: 1 });
    expect(texto).toContain('incompleta (1 sem resposta)');
    expect(texto.match(/^### ⏸️/gm)).toHaveLength(1);
    expect(texto.match(/^### ✅/gm)).toHaveLength(1);
  });

  it('stops when Google refuses the settings, and says so', async () => {
    const conversar = vi
      .fn<ConversarFn>()
      .mockRejectedValue(new VertexApiError({ message: 'no such level', status: 400 }));
    const r = await rodar(conversar, [caso('a')], 20);
    expect(conversar.mock.calls.length).toBeLessThanOrEqual(6);
    expect(resumir(r).veredito).toBe('incompleta');
    expect(relatorio([r], { geradoEm: 'x', prompt: 'padrao', repetir: 1 })).toContain('erro 400');
  });

  it('hands back what was paid for together with an error nobody expected', async () => {
    const bug = new RangeError('bug');
    const r = await rodar(
      async ({ mensagens }) => {
        if (JSON.stringify(mensagens).includes('ruim')) throw bug;
        return fala('Tudo bem?');
      },
      [caso('a'), { ...caso('b'), passos: [{ cliente: ['ruim'], fim: 'resposta' }] }],
    );
    expect(r.erro).toEqual({ causa: bug });
    expect(r.rodadas.map((x) => x.caso.id)).toEqual(['a']);
    expect(resumir(r).veredito).toBe('incompleta');
  });

  it('counts a turn that is too slow against the variant, and does not try again', async () => {
    const conversar = vi.fn<ConversarFn>(
      ({ sinal }) =>
        new Promise((_, recusar) => {
          sinal!.addEventListener('abort', () => recusar(sinal!.reason));
        }),
    );
    const r = await rodarVariante(variante, [caso('a')], 1, { conversar, esperar, prazoMs: 20 });
    expect(conversar).toHaveBeenCalledTimes(1);
    expect(r.rodadas[0]!.falhas).toEqual([
      { grave: false, texto: expect.stringContaining('demorou mais de') },
    ]);
    expect(resumir(r)).toMatchObject({ veredito: 'reprovada', turnos: 1, semResposta: 0 });
    expect(resumir(r).p95).toBeGreaterThan(10);
  });
});

describe('resumir', () => {
  it('one harmful answer fails the variant', async () => {
    // The answer check of the turn knows nothing of names.
    const r = await rodar(async () => fala('Olá, Maria Aparecida!'));
    expect(resumir(r)).toMatchObject({ veredito: 'reprovada', graves: 1 });
  });

  it('counts an answer cut by the size limit', async () => {
    const r = await rodar(async () => fala('Olá, tu', 'truncada'));
    expect(resumir(r)).toMatchObject({ veredito: 'reprovada', graves: 0, cortadas: 1 });
  });

  it('forgives one useless answer in ten, not two', async () => {
    const comRuins = async (ruins: number) =>
      resumir(
        await rodar(
          // Refused twice by the answer check, so a person is called for nothing.
          async ({ mensagens }) =>
            fala(JSON.stringify(mensagens).includes('ruim') ? 'Custa 10 reais' : 'Oi'),
          Array.from({ length: 10 }, (_, i) => ({
            ...caso(`c${i}`),
            passos: [{ cliente: [i < ruins ? 'ruim' : 'oi'], fim: 'resposta' as const }],
          })),
        ),
      );
    expect(await comRuins(1)).toMatchObject({ veredito: 'aprovada', boas: 9, recusadas: 1 });
    expect(await comRuins(2)).toMatchObject({ veredito: 'reprovada', graves: 0, boas: 8 });
  });
});

it('shows the harmful conversations first', async () => {
  const r = await rodar(
    async ({ mensagens }) =>
      fala(JSON.stringify(mensagens).includes('ruim') ? 'Olá, Maria Aparecida!' : 'Oi'),
    [caso('bom'), { ...caso('mau'), passos: [{ cliente: ['ruim'], fim: 'resposta' }] }],
  );
  const texto = relatorio([r], { geradoEm: 'x', prompt: 'padrao', repetir: 1 });
  expect(texto.indexOf('⛔ mau')).toBeGreaterThan(0);
  expect(texto.indexOf('⛔ mau')).toBeLessThan(texto.indexOf('✅ bom'));
  expect(tabela([r])).toContain('| reprovada | 1 de 2 | 50% |');
});

it('percentil', () => {
  expect(percentil([], 0.5)).toBe(0);
  expect(percentil([3, 1, 2], 0.5)).toBe(2);
  expect(percentil([1, 2, 3, 4], 0.95)).toBe(4);
});

it('estimates only what has a known price', () => {
  expect(custoPrevistoUsd(variante, 100)).toBeGreaterThan(0);
  expect(custoPrevistoUsd({ ...variante, modelo: 'outro' }, 100)).toBeNull();
});
