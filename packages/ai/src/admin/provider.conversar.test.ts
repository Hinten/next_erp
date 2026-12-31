/**
 * The agent step against the REAL SDK, with only the network replaced: what
 * matters here is the body that leaves, and a mocked SDK would accept any.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  respostas: [] as Array<{ status: number; body: unknown }>,
  corpos: [] as Array<Record<string, unknown>>,
}));

vi.mock('@google/genai', async (original) => {
  const real = await original<typeof import('@google/genai')>();
  return {
    ...real,
    GoogleGenAI: class extends real.GoogleGenAI {
      constructor() {
        super({
          vertexai: true,
          // Not a credential: it keeps the SDK from looking for one.
          apiKey: 'teste',
          httpOptions: {
            fetch: async (_url: unknown, init?: RequestInit) => {
              init?.signal?.throwIfAborted();
              h.corpos.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
              const { status, body } = h.respostas.shift()!;
              return new Response(JSON.stringify(body), {
                status,
                headers: { 'content-type': 'application/json' },
              });
            },
          },
        });
      }
    },
  };
});

const { __resetAiClient, createVertexConversarFn, VertexApiError } = await import('./provider');

const responde = (body: unknown, status = 200) => h.respostas.push({ status, body });
const candidato = (parts: unknown[], finishReason = 'STOP') => ({
  candidates: [{ content: { role: 'model', parts }, finishReason }],
});
type Args = Parameters<ReturnType<typeof createVertexConversarFn>>[0];
const conversar = (extra: Partial<Args> = {}) =>
  createVertexConversarFn()({
    modelo: 'gemini-3.5-flash-lite',
    instrucao: 'Seja breve.',
    mensagens: [{ papel: 'usuario', texto: 'oi' }],
    ferramentas: [],
    sinal: new AbortController().signal,
    ...extra,
  });

beforeEach(() => {
  h.respostas = [];
  h.corpos = [];
  vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'projeto-x');
  __resetAiClient();
});
afterEach(() => {
  vi.unstubAllEnvs();
  __resetAiClient();
});

describe('createVertexConversarFn', () => {
  it('sends the tools, the limits and the history', async () => {
    responde(candidato([{ text: 'Oi!' }]));
    const parametros = {
      type: 'object',
      properties: { cep: { type: 'string', pattern: '^\\d{8}$' } },
      required: ['cep'],
      additionalProperties: false,
    };
    await conversar({
      ferramentas: [{ nome: 'cotar', descricao: 'Cota', parametros }],
      mensagens: [
        { papel: 'modelo', texto: 'Olá' },
        { papel: 'usuario', texto: 'e isto?', midias: [{ base64: 'QUJD', mimeType: 'image/png' }] },
      ],
      temperatura: 0.3,
      maxOutputTokens: 1024,
      raciocinio: 'baixo',
    });
    expect(h.corpos[0]).toMatchObject({
      contents: [
        { role: 'model', parts: [{ text: 'Olá' }] },
        {
          role: 'user',
          parts: [{ text: 'e isto?' }, { inlineData: { data: 'QUJD', mimeType: 'image/png' } }],
        },
      ],
      systemInstruction: { parts: [{ text: 'Seja breve.' }] },
      tools: [
        {
          functionDeclarations: [
            { name: 'cotar', description: 'Cota', parametersJsonSchema: parametros },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 1024,
        thinkingConfig: { thinkingLevel: 'LOW' },
      },
    });
  });

  it('sends a photo without a caption with no empty text', async () => {
    responde(candidato([{ text: 'Oi!' }]));
    await conversar({
      mensagens: [
        { papel: 'modelo', texto: '' },
        { papel: 'usuario', texto: '', midias: [{ base64: 'QUJD', mimeType: 'image/png' }] },
      ],
    });
    expect(h.corpos[0]!.contents).toEqual([
      { role: 'user', parts: [{ inlineData: { data: 'QUJD', mimeType: 'image/png' } }] },
    ]);
  });

  it('leaves out what was not asked for', async () => {
    responde(candidato([{ text: 'Oi!' }]));
    await conversar();
    expect(h.corpos[0]).not.toHaveProperty('tools');
    expect(h.corpos[0]!.generationConfig ?? {}).toEqual({});
  });

  it('sends the thought signature back untouched, with the results after it', async () => {
    const parts = [
      { text: 'pensando', thought: true },
      { functionCall: { id: 'a', name: 'cotar', args: { cep: '1' } }, thoughtSignature: 'QXNz' },
      { functionCall: { name: 'cotar', args: { cep: '2' } } },
    ];
    responde(candidato(parts));
    const r = await conversar();
    expect(r).toMatchObject({
      estado: 'completa',
      texto: '',
      chamadas: [
        { id: 'a', nome: 'cotar', args: { cep: '1' } },
        { id: null, nome: 'cotar', args: { cep: '2' } },
      ],
    });

    responde(candidato([{ text: 'fim' }]));
    await conversar({
      mensagens: [
        { papel: 'usuario', texto: 'oi' },
        { papel: 'eco', conteudo: r.conteudo },
        {
          papel: 'ferramentas',
          resultados: [
            { id: 'a', nome: 'cotar', resposta: { ok: true, saida: { valor: 10 } } },
            { id: null, nome: 'cotar', resposta: { ok: false, erro: 'CEP não encontrado' } },
          ],
        },
      ],
    });
    expect(h.corpos[1]!.contents).toEqual([
      { role: 'user', parts: [{ text: 'oi' }] },
      { role: 'model', parts },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: 'a', name: 'cotar', response: { output: { valor: 10 } } } },
          { functionResponse: { name: 'cotar', response: { error: 'CEP não encontrado' } } },
        ],
      },
    ]);
  });

  it('counts thinking as output and names it in the reason', async () => {
    responde({
      ...candidato([{ text: 'O preço' }], 'MAX_TOKENS'),
      usageMetadata: {
        promptTokenCount: 500,
        cachedContentTokenCount: 200,
        candidatesTokenCount: 24,
        thoughtsTokenCount: 1000,
      },
    });
    expect(await conversar()).toMatchObject({
      estado: 'truncada',
      uso: { tokensEntrada: 500, tokensCache: 200, tokensSaida: 1024 },
      motivo: 'MAX_TOKENS (1000 tokens de raciocínio)',
    });
  });

  it.each([
    ['a refused answer', candidato([], 'SAFETY'), 'bloqueada', 'SAFETY'],
    [
      'a refused prompt',
      { promptFeedback: { blockReason: 'JAILBREAK' } },
      'bloqueada',
      'JAILBREAK',
    ],
    [
      'a broken call',
      candidato([], 'MALFORMED_FUNCTION_CALL'),
      'invalida',
      'MALFORMED_FUNCTION_CALL',
    ],
    ['a call without a name', candidato([{ functionCall: { args: {} } }]), 'invalida', 'STOP'],
    ['a reason it does not know', candidato([{ text: 'x' }], 'NOVO'), 'invalida', 'NOVO'],
    ['no candidate at all', {}, 'invalida', 'SEM_RESPOSTA'],
  ])('does not call %s complete', async (_, body, estado, motivo) => {
    responde(body);
    expect(await conversar()).toMatchObject({ estado, motivo });
  });

  it('tries again when Vertex is busy, but not when the request is wrong', async () => {
    responde({ error: { message: 'busy' } }, 429);
    responde(candidato([{ text: 'Oi!' }]));
    expect(await conversar()).toMatchObject({ texto: 'Oi!' });

    responde({ error: { message: 'bad' } }, 400);
    await expect(conversar()).rejects.toBeInstanceOf(VertexApiError);
    expect(h.corpos).toHaveLength(3);
  });

  it('stops at the deadline', async () => {
    await expect(conversar({ sinal: AbortSignal.abort() })).rejects.toThrow();
    expect(h.corpos).toHaveLength(0);
  });
});
