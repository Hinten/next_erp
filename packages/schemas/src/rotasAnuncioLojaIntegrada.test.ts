import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { MAX_DESCRICAO_FICHA_LI } from './anuncioLojaIntegrada';
import { erroContaLojaIntegradaSchema } from './contaLojaIntegrada';
import {
  codigoAnuncioLiSchema,
  codigoRecusaAnuncioLiSchema,
} from './mensagensAnuncioLojaIntegrada';
import { RESULTADO_ENVIO_PRECO_LI } from './precoManualLojaIntegrada';
import {
  CODIGO_ANUNCIO_ILEGIVEL_LI,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MAX_VARIACOES_DESVINCULAR_LI,
  MODO_LI,
  MOTIVO_SEM_CONFIRMACAO_LI,
  corpoAnuncioStatusLiSchema,
  corpoDesvincularLiSchema,
  corpoPublicarLiSchema,
  respostaAnuncioLiSchema,
  respostaAnuncioStatusLiSchema,
  respostaDesvincularLiSchema,
  respostaPublicarLiSchema,
} from './rotasAnuncioLojaIntegrada';

const FICHA = { categorias: [1, 2], marca: 5, destaque: true, usado: false, descricao: 'Texto' };
const VAZIA = { categorias: null, marca: null, destaque: null, usado: null, descricao: null };
const PUBLICAR = {
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  ficha: FICHA,
  fichaVistaEm: null,
  opcoes: { mostrar: true, baixarPreco: false },
};
const STATUS = { contaId: 'conta-1', acao: 'pausar', produtoIds: ['prod-pai'] };
const DESVINCULAR = { contaId: 'conta-1', produtoId: 'prod-pai', alvo: 'familia' };

const sem = (o: Record<string, unknown>, chave: string) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== chave));

describe('the requests', () => {
  it('a full card and an empty one parse', () => {
    expect(corpoPublicarLiSchema.parse(PUBLICAR)).toEqual({ ...PUBLICAR, confirmouAusencia: null });
    const vazia = { ...PUBLICAR, ficha: VAZIA, fichaVistaEm: 7, confirmouAusencia: 'SKU-A' };
    expect(corpoPublicarLiSchema.parse(vazia)).toEqual(vazia);
  });

  it.each(Object.keys(FICHA))('a card without `%s` is refused, never read as empty', (campo) => {
    const corpo = { ...PUBLICAR, ficha: sem(FICHA, campo) };
    expect(corpoPublicarLiSchema.safeParse(corpo).success).toBe(false);
  });

  it.each<[string, unknown]>([
    ['an unknown key', { ...PUBLICAR, preco: 1 }],
    ['an unknown card key', { ...PUBLICAR, ficha: { ...FICHA, nome: 'x' } }],
    ['an unknown option', { ...PUBLICAR, opcoes: { ...PUBLICAR.opcoes, x: true } }],
    ['no option at all', sem(PUBLICAR, 'opcoes')],
    ['a click that does not say "baixarPreco"', { ...PUBLICAR, opcoes: { mostrar: true } }],
    ['a click that does not say "mostrar"', { ...PUBLICAR, opcoes: { baixarPreco: false } }],
    ['a conta path', { ...PUBLICAR, contaId: 'integracao/conta-1' }],
    ['a produto path', { ...PUBLICAR, produtoId: 'produtos/prod-pai' }],
    ['no `fichaVistaEm`', sem(PUBLICAR, 'fichaVistaEm')],
    ['a stamp below zero', { ...PUBLICAR, fichaVistaEm: -1 }],
    ['a stamp that is no integer', { ...PUBLICAR, fichaVistaEm: 1.5 }],
    ['an empty category list', { ...PUBLICAR, ficha: { ...FICHA, categorias: [] } }],
    [
      'a text over the limit',
      { ...PUBLICAR, ficha: { ...FICHA, descricao: 'x'.repeat(MAX_DESCRICAO_FICHA_LI + 1) } },
    ],
    ['an empty confirmed SKU', { ...PUBLICAR, confirmouAusencia: '' }],
    ['a confirmed SKU of 256 letters', { ...PUBLICAR, confirmouAusencia: 'a'.repeat(256) }],
  ])('publicar refuses %s', (_r, corpo) => {
    expect(corpoPublicarLiSchema.safeParse(corpo).success).toBe(false);
  });

  it('the longest SKU can be confirmed', () => {
    const corpo = { ...PUBLICAR, confirmouAusencia: 'a'.repeat(255) };
    expect(corpoPublicarLiSchema.safeParse(corpo).success).toBe(true);
  });

  const ids = (n: number) => Array.from({ length: n }, (_, i) => `prod-${String(i)}`);

  it('a status change takes a pause or a resume, for 1 to 50 products', () => {
    const ok = (mudanca: Record<string, unknown>) =>
      corpoAnuncioStatusLiSchema.safeParse({ ...STATUS, ...mudanca }).success;
    expect(ok({})).toBe(true);
    expect(ok({ acao: 'reativar' })).toBe(true);
    expect(MAX_PRODUTOS_ANUNCIO_STATUS_LI).toBe(50);
    expect(ok({ produtoIds: ids(50) })).toBe(true);
    expect(ok({ produtoIds: ids(51) })).toBe(false);
    expect(ok({ produtoIds: [] })).toBe(false);
    expect(ok({ produtoIds: ['produtos/prod-a'] })).toBe(false);
    expect(ok({ acao: 'enviar' })).toBe(false);
    expect(ok({ ficha: FICHA })).toBe(false);
  });

  it('an unlink names the whole family or some of its members', () => {
    const ok = (mudanca: Record<string, unknown>) =>
      corpoDesvincularLiSchema.safeParse({ ...DESVINCULAR, ...mudanca }).success;
    expect(ok({})).toBe(true);
    expect(ok({ alvo: ['prod-a'] })).toBe(true);
    expect(ok({ alvo: [] })).toBe(false);
    expect(ok({ alvo: ['produtos/prod-a'] })).toBe(false);
    expect(MAX_VARIACOES_DESVINCULAR_LI).toBe(200);
    expect(ok({ alvo: ids(200) })).toBe(true);
    expect(ok({ alvo: ids(201) })).toBe(false);
    expect(ok({ alvo: 'tudo' })).toBe(false);
    expect(ok({ motivo: 'x' })).toBe(false);
  });
});

describe('the words of the answers', () => {
  it('the three modes, word for word', () => {
    expect(MODO_LI).toEqual({ off: 'off', dryRun: 'dry-run', on: 'on' });
  });

  it('the reason of a row nobody could confirm is no refusal', () => {
    expect(MOTIVO_SEM_CONFIRMACAO_LI).toBe('sem-confirmacao');
    const recusas: readonly string[] = codigoRecusaAnuncioLiSchema.options;
    expect(recusas).not.toContain(MOTIVO_SEM_CONFIRMACAO_LI);
  });

  it('the code of a document that cannot be read is no job code and no refusal', () => {
    const codigos: readonly string[] = [
      ...codigoAnuncioLiSchema.options,
      ...codigoRecusaAnuncioLiSchema.options,
    ];
    expect(CODIGO_ANUNCIO_ILEGIVEL_LI).toBe('documento-ilegivel');
    expect(codigos).not.toContain(CODIGO_ANUNCIO_ILEGIVEL_LI);
  });
});

describe('the answers drop what they do not know, at every level', () => {
  /** The same value with an unknown key in every object. */
  const comExtra = (v: unknown): unknown => {
    if (Array.isArray(v)) return (v as readonly unknown[]).map(comExtra);
    if (typeof v !== 'object' || v === null) return v;
    const campos = Object.entries(v).map(([k, filho]) => [k, comExtra(filho)]);
    return { ...Object.fromEntries(campos), deAmanha: { x: 1 } };
  };
  const problema = { produtoId: 'prod-a', codigo: 'codigo-de-amanha', mensagem: 'x' };
  const linha = {
    produtoId: 'prod-pai',
    solicitadoId: 'prod-a',
    produtoNome: null,
    idLi: '1000',
    resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
    motivo: null,
    mensagem: 'x',
  };

  it.each<[string, z.ZodType, unknown]>([
    ['publicar', respostaPublicarLiSchema, { execucao: 'exec-1', modo: 'on', fichaEm: 7 }],
    [
      'anuncio-status',
      respostaAnuncioStatusLiSchema,
      {
        contaId: 'conta-1',
        acao: 'pausar',
        modo: 'on',
        listings: [linha],
        produtosSemEnvio: [
          { produtoId: 'prod-b', produtoNome: 'B', motivo: 'nao-vinculado', mensagem: 'x' },
        ],
      },
    ],
    ['desvincular', respostaDesvincularLiSchema, { apagados: 2 }],
    [
      'the card',
      respostaAnuncioLiSchema,
      {
        modo: 'on',
        chaveCanario: null,
        emAndamento: false,
        estado: 'estado-de-amanha',
        acao: 'acao-de-amanha',
        codigo: null,
        codigoDe: 'acao-de-amanha',
        mensagem: null,
        problemas: [problema],
        avisos: [{ codigo: 'x', mensagem: 'x' }],
        progresso: { feitos: 1, total: 2 },
        pausado: false,
        primeiraTerminada: true,
        skuIncerto: null,
        ficha: FICHA,
        fichaEm: null,
        fichaEnviadaEm: 7,
        url: null,
        atualizadoEm: null,
        vinculos: [{ produtoId: 'prod-a', tipo: 'tipo-de-amanha', idLi: null, removido: false }],
        fotosErp: 3,
        descricaoErp: null,
        tabela: { tipo: 'tipo-de-amanha', texto: null },
      },
    ],
    [
      'the error envelope',
      erroContaLojaIntegradaSchema,
      {
        error: 'x',
        code: 'LI_X',
        recusas: [problema, { ...problema, produtoId: null }],
        fichaEm: 7,
      },
    ],
  ])('%s', (_r, schema, resposta) => {
    expect(schema.parse(comExtra(resposta))).toEqual(resposta);
  });

  it('an error of another route has neither refusals nor a card stamp', () => {
    expect(erroContaLojaIntegradaSchema.parse({ error: 'x', code: 'LI_X' })).toEqual({
      error: 'x',
      code: 'LI_X',
    });
  });

  it('an error with both of them null still parses', () => {
    const erro = { error: 'x', code: 'LI_X', recusas: null, fichaEm: null };
    expect(erroContaLojaIntegradaSchema.parse(erro)).toEqual(erro);
  });
});
