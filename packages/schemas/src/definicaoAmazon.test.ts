import { describe, expect, it } from 'vitest';

import * as modulo from './definicaoAmazon';
import {
  CODIGO_ERRO_DEFINICAO_AMAZON,
  MAX_BUSCA_TIPOS_AMAZON,
  MIN_BUSCA_TIPOS_AMAZON,
  MOTIVO_ERRO_DEFINICAO_AMAZON,
  PARENTESCO_DEFINICAO_AMAZON,
  codigoErroDefinicaoAmazonSchema,
  consultaDefinicaoAmazonSchema,
  consultaTiposAmazonSchema,
  conteudoDefinicaoAmazonSchema,
  definicaoAmazonGuardadaSchema,
  erroDefinicaoAmazonSchema,
  idDefinicaoAmazon,
  motivoErroDefinicaoAmazonSchema,
  parentescoDefinicaoAmazonSchema,
  respostaDefinicaoAmazonSchema,
  respostaTiposAmazonSchema,
} from './definicaoAmazon';
import * as barrel from './index';
import { ALL_DOMAINS } from './registry';

/* Every value here is invented. */
const CONTA = 'conta-amz-teste';
const TIPO = 'TIPO_TESTE';

/** A stored document as the store writes it. */
const GUARDADA = {
  contaId: CONTA,
  productType: TIPO,
  parentesco: PARENTESCO_DEFINICAO_AMAZON.filho,
  parametros: 'MERCADO|LATEST|LISTING|ENFORCED|pt_BR',
  checksum: 'AbC+/teste==',
  versao: 'versao-teste',
  displayName: null,
  conteudo: new Uint8Array([31, 139, 8]),
  bytesRecebidos: 10,
  bytesGuardados: 3,
  buscadoEmMs: 1,
  verificadoEmMs: 2,
};

describe('the closed sets', () => {
  it.each<[string, readonly string[], Record<string, string>]>([
    ['parentesco', parentescoDefinicaoAmazonSchema.options, PARENTESCO_DEFINICAO_AMAZON],
    ['codigoErro', codigoErroDefinicaoAmazonSchema.options, CODIGO_ERRO_DEFINICAO_AMAZON],
    ['motivoErro', motivoErroDefinicaoAmazonSchema.options, MOTIVO_ERRO_DEFINICAO_AMAZON],
  ])('the %s companion constant names exactly the enum’s members', (_nome, opcoes, constante) => {
    expect([...Object.values(constante)].sort()).toEqual([...opcoes].sort());
    expect(new Set(Object.values(constante)).size).toBe(opcoes.length);
  });

  it('pins the parentage values Amazon reads, and every code literal (apps/web keeps a copy)', () => {
    expect(PARENTESCO_DEFINICAO_AMAZON).toEqual({ nenhum: 'NONE', pai: 'PARENT', filho: 'CHILD' });
    for (const codigo of Object.values(CODIGO_ERRO_DEFINICAO_AMAZON)) {
      expect(codigo).toMatch(/^AMAZON_DEFINICAO_[A-Z_]+$/);
    }
    expect(CODIGO_ERRO_DEFINICAO_AMAZON).toEqual({
      CONSULTA_INVALIDA: 'AMAZON_DEFINICAO_CONSULTA_INVALIDA',
      EDITOR_DESLIGADO: 'AMAZON_DEFINICAO_EDITOR_DESLIGADO',
      TIPO_DESCONHECIDO: 'AMAZON_DEFINICAO_TIPO_DESCONHECIDO',
      AMAZON_INDISPONIVEL: 'AMAZON_DEFINICAO_AMAZON_INDISPONIVEL',
      CONTA_INDISPONIVEL: 'AMAZON_DEFINICAO_CONTA_INDISPONIVEL',
    });
  });

  it('pins every motivo slug: the logs and the envelopes carry them, and apps/web reads them', () => {
    expect([...motivoErroDefinicaoAmazonSchema.options].sort()).toEqual(
      [
        'limite',
        'transitorio',
        'http',
        'resposta-ilegivel',
        'ocupado',
        'esquema-url-invalida',
        'esquema-expirado',
        'esquema-http',
        'esquema-grande-demais',
        'esquema-rede',
        'esquema-prazo',
        'esquema-json-invalido',
        'conta-indisponivel',
        'conta-inativa',
        'auth-lwa',
        'auth-sp-api',
      ].sort(),
    );
  });
});

describe('the queries, strictly', () => {
  const definicao = {
    integracaoId: CONTA,
    tipo: TIPO,
    parentesco: PARENTESCO_DEFINICAO_AMAZON.pai,
  };

  it('the definition query: the three keys', () => {
    expect(consultaDefinicaoAmazonSchema.parse(definicao)).toEqual(definicao);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an unknown key', { ...definicao, extra: '1' }],
    ['a lower-case product type', { ...definicao, tipo: 'shirt' }],
    ['a product type with a dot', { ...definicao, tipo: 'TIPO.TESTE' }],
    ['a product type of 65', { ...definicao, tipo: `A${'B'.repeat(64)}` }],
    ['a parentage in lower case', { ...definicao, parentesco: 'child' }],
    ['a conta id with a slash', { ...definicao, integracaoId: 'a/b' }],
    ['no parentage', { integracaoId: CONTA, tipo: TIPO }],
  ])('NEAR-MISS: the definition query refuses %s', (_c, consulta) => {
    expect(consultaDefinicaoAmazonSchema.safeParse(consulta).success).toBe(false);
  });

  it('the search query: the text is trimmed, then held to 2..200', () => {
    expect([MIN_BUSCA_TIPOS_AMAZON, MAX_BUSCA_TIPOS_AMAZON]).toEqual([2, 200]);
    expect(consultaTiposAmazonSchema.parse({ integracaoId: CONTA, busca: '  ab  ' })).toEqual({
      integracaoId: CONTA,
      busca: 'ab',
    });
    const no = (busca: string) =>
      consultaTiposAmazonSchema.safeParse({ integracaoId: CONTA, busca }).success;
    expect(no('x'.repeat(MAX_BUSCA_TIPOS_AMAZON))).toBe(true);
    // NEAR-MISSES: 1 after the trim, 201, an unknown key.
    expect(no(' a ')).toBe(false);
    expect(no('x'.repeat(MAX_BUSCA_TIPOS_AMAZON + 1))).toBe(false);
    expect(
      consultaTiposAmazonSchema.safeParse({ integracaoId: CONTA, busca: 'ab', tipo: TIPO }).success,
    ).toBe(false);
    // NEAR-MISS: a conta id with a slash.
    expect(consultaTiposAmazonSchema.safeParse({ integracaoId: 'a/b', busca: 'ab' }).success).toBe(
      false,
    );
  });
});

describe('the stored document', () => {
  it('★ the id: a PARENT and a CHILD of one type are two documents, and so are two contas of one type', () => {
    expect(idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.filho, TIPO, CONTA)).toBe(
      `CHILD.${TIPO}.${CONTA}`,
    );
    const ids = new Set([
      idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.filho, TIPO, CONTA),
      idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.pai, TIPO, CONTA),
      idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.filho, TIPO, 'outra-conta'),
    ]);
    expect(ids.size).toBe(3);
  });

  it('reads a stored document; an unknown extra key is dropped, never refused; a Buffer is bytes', () => {
    expect(definicaoAmazonGuardadaSchema.parse(GUARDADA)).toEqual(GUARDADA);
    expect(definicaoAmazonGuardadaSchema.parse({ ...GUARDADA, novo: 1 })).toEqual(GUARDADA);
    const comBuffer = { ...GUARDADA, conteudo: Buffer.from([1, 2]) };
    expect(definicaoAmazonGuardadaSchema.safeParse(comBuffer).success).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['bytes as a number list', { conteudo: [31, 139] }],
    ['bytes as text', { conteudo: 'H4sI' }],
    ['an empty checksum', { checksum: '' }],
    ['another parentage', { parentesco: 'child' }],
    ['no verification stamp', { verificadoEmMs: undefined }],
    ['a fractional verification stamp', { verificadoEmMs: 2.5 }],
    ['a conta id with a slash', { contaId: 'a/b' }],
    ['a lower-case product type', { productType: 'shirt' }],
    ['empty parameters', { parametros: '' }],
    ['a negative received size', { bytesRecebidos: -1 }],
    ['a fractional stored size', { bytesGuardados: 1.5 }],
  ])('NEAR-MISS: refuses %s', (_c, mudanca) => {
    expect(definicaoAmazonGuardadaSchema.safeParse({ ...GUARDADA, ...mudanca }).success).toBe(
      false,
    );
  });

  it('the content: an object schema and an ordered group list; an array schema is refused', () => {
    const grupos = [{ id: 'g', titulo: null, descricao: null, atributos: ['a'] }];
    expect(conteudoDefinicaoAmazonSchema.parse({ esquema: { type: 'object' }, grupos })).toEqual({
      esquema: { type: 'object' },
      grupos,
    });
    expect(conteudoDefinicaoAmazonSchema.safeParse({ esquema: [], grupos }).success).toBe(false);
  });
});

describe('the answers', () => {
  it('the definition 200 and the search 200 parse; the envelope keeps a motivo it does not know', () => {
    const resposta = {
      productType: TIPO,
      displayName: 'Tipo de teste',
      parentesco: PARENTESCO_DEFINICAO_AMAZON.nenhum,
      versao: null,
      checksum: 'AbC+/teste==',
      esquema: { type: 'object' },
      grupos: [{ id: 'g', titulo: 'Grupo', descricao: null, atributos: ['a', 'b'] }],
      verificadoEmMs: 1,
      desatualizada: false,
    };
    expect(respostaDefinicaoAmazonSchema.parse(resposta)).toEqual(resposta);
    // A type with no label is answered as such; NEAR-MISSES: another parentage, a fractional stamp.
    expect(
      respostaDefinicaoAmazonSchema.safeParse({ ...resposta, displayName: null }).success,
    ).toBe(true);
    expect(
      respostaDefinicaoAmazonSchema.safeParse({ ...resposta, parentesco: 'child' }).success,
    ).toBe(false);
    expect(
      respostaDefinicaoAmazonSchema.safeParse({ ...resposta, verificadoEmMs: 1.5 }).success,
    ).toBe(false);
    expect(respostaTiposAmazonSchema.parse({ tipos: [{ productType: TIPO, nome: TIPO }] })).toEqual(
      { tipos: [{ productType: TIPO, nome: TIPO }] },
    );
    const erro = { error: 'x', code: 'AMAZON_DEFINICAO_FUTURO', motivo: 'motivo-futuro' };
    expect(erroDefinicaoAmazonSchema.parse(erro)).toEqual(erro);
  });
});

describe('the module', () => {
  it('every export reaches the package barrel', () => {
    for (const [nome, valor] of Object.entries(modulo)) {
      expect(Reflect.get(barrel, nome), nome).toBe(valor);
    }
  });

  it('is NOT registered in ALL_DOMAINS (no rules block, no client access)', () => {
    expect(ALL_DOMAINS.map((d) => d.schema)).not.toContain(definicaoAmazonGuardadaSchema);
    expect(ALL_DOMAINS.map((d) => d.meta.collectionPath)).not.toContain('definicoesAmazon');
  });
});
