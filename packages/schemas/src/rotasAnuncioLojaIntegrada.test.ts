import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { MAX_DESCRICAO_FICHA_LI } from './anuncioLojaIntegrada';
import { erroContaLojaIntegradaSchema } from './contaLojaIntegrada';
import { RESULTADO_ENVIO_PRECO_LI } from './precoManualLojaIntegrada';
import {
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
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
    ['no `fichaVistaEm`', sem(PUBLICAR, 'fichaVistaEm')],
    ['an empty category list', { ...PUBLICAR, ficha: { ...FICHA, categorias: [] } }],
    [
      'a text over the limit',
      { ...PUBLICAR, ficha: { ...FICHA, descricao: 'x'.repeat(MAX_DESCRICAO_FICHA_LI + 1) } },
    ],
    ['an empty confirmed SKU', { ...PUBLICAR, confirmouAusencia: '' }],
  ])('publicar refuses %s', (_r, corpo) => {
    expect(corpoPublicarLiSchema.safeParse(corpo).success).toBe(false);
  });

  it('a status change takes a pause or a resume, for 1 to 50 products', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `prod-${String(i)}`);
    const ok = (mudanca: Record<string, unknown>) =>
      corpoAnuncioStatusLiSchema.safeParse({ ...STATUS, ...mudanca }).success;
    expect(ok({})).toBe(true);
    expect(ok({ acao: 'reativar' })).toBe(true);
    expect(MAX_PRODUTOS_ANUNCIO_STATUS_LI).toBe(50);
    expect(ok({ produtoIds: ids(50) })).toBe(true);
    expect(ok({ produtoIds: ids(51) })).toBe(false);
    expect(ok({ produtoIds: [] })).toBe(false);
    expect(ok({ acao: 'enviar' })).toBe(false);
    expect(ok({ ficha: FICHA })).toBe(false);
  });

  it('an unlink names the whole family or some of its members', () => {
    const ok = (mudanca: Record<string, unknown>) =>
      corpoDesvincularLiSchema.safeParse({ ...DESVINCULAR, ...mudanca }).success;
    expect(ok({})).toBe(true);
    expect(ok({ alvo: ['prod-a'] })).toBe(true);
    expect(ok({ alvo: [] })).toBe(false);
    expect(ok({ alvo: 'tudo' })).toBe(false);
    expect(ok({ motivo: 'x' })).toBe(false);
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
        acao: null,
        codigo: null,
        codigoDe: null,
        mensagem: null,
        problemas: [problema],
        avisos: [{ codigo: 'x', mensagem: 'x' }],
        progresso: { feitos: 1, total: 2 },
        pausado: false,
        primeiraTerminada: true,
        skuIncerto: null,
        ficha: FICHA,
        fichaEm: null,
        url: null,
        atualizadoEm: null,
        vinculos: [{ produtoId: 'prod-a', idLi: null, removido: false }],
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

  it('a status answer is what the manual send screen reads', () => {
    /** The part of an answer that screen reads (`apps/web/lib/loja-integrada/envioManual.ts`). */
    interface Lida {
      readonly listings: readonly {
        readonly produtoId: string;
        readonly solicitadoId: string;
        readonly produtoNome: string | null;
        readonly idLi: string | null;
        readonly resultado: 'enfileirado' | 'pulado' | 'falha';
        readonly motivo: string | null;
        readonly mensagem: string;
      }[];
      readonly produtosSemEnvio: readonly {
        readonly produtoId: string;
        readonly produtoNome: string | null;
        readonly motivo: string;
        readonly mensagem: string;
      }[];
    }
    const lida: Lida = respostaAnuncioStatusLiSchema.parse({
      contaId: 'conta-1',
      acao: 'pausar',
      modo: 'on',
      listings: [linha],
      produtosSemEnvio: [],
    });
    expect(lida.listings).toEqual([linha]);
  });
});
