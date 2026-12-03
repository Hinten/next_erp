import { INTEGRACAO_TIPO, MODALIDADE_FRETE, integracaoSchema } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';
import {
  classificarValor,
  efeitoNaImportacao,
  ehAchado,
  montarLinhaDaConta,
  resumir,
  type ContaLida,
} from './predicate';

describe('classificarValor — #1091 lists anything but null, 1 and 2', () => {
  it('absent and null are the importer default, not listed', () => {
    expect(classificarValor(false, undefined).classe).toBe('sem-valor');
    expect(classificarValor(true, null).classe).toBe('sem-valor');
    expect(ehAchado('sem-valor')).toBe(false);
  });

  it("'1' and '2' are safe — declared, never charged", () => {
    expect(classificarValor(true, MODALIDADE_FRETE.fob).classe).toBe('segura');
    expect(classificarValor(true, MODALIDADE_FRETE.terceiros).classe).toBe('segura');
    expect(ehAchado('segura')).toBe(false);
  });

  it("'0' is CIF — listed", () => {
    expect(classificarValor(true, MODALIDADE_FRETE.cif)).toEqual({
      classe: 'cif',
      modalidade: MODALIDADE_FRETE.cif,
    });
    expect(ehAchado('cif')).toBe(true);
  });

  it.each([
    MODALIDADE_FRETE.proprioRemetente,
    MODALIDADE_FRETE.proprioDestinatario,
    MODALIDADE_FRETE.semTransporte,
  ])("'%s' is another modalidade — listed", (m) => {
    expect(classificarValor(true, m).classe).toBe('outra-modalidade');
  });

  // Near-misses of '0': the NUMBER 0 (and the other look-alikes) is not CIF to
  // the importer — it is a value the conta's schema rejects.
  it.each([0, 1, '', 'CIF', '00', ' 0', true])('%j is invalid, never CIF and never safe', (v) => {
    expect(classificarValor(true, v).classe).toBe('valor-invalido');
  });
});

describe('the classes predict the REAL integracaoSchema', () => {
  const conta = (modalidadeFreteImportacao: unknown) => ({ nome: 'c', modalidadeFreteImportacao });

  it.each([null, ...Object.values(MODALIDADE_FRETE)])('%j parses', (v) => {
    expect(integracaoSchema.safeParse(conta(v)).success).toBe(true);
  });

  it.each([0, '', 'CIF'])('an invalid %j fails the conta parse', (v) => {
    expect(integracaoSchema.safeParse(conta(v)).success).toBe(false);
  });

  it('an absent key reads null', () => {
    expect(integracaoSchema.parse({ nome: 'c' }).modalidadeFreteImportacao).toBeNull();
  });
});

describe('efeitoNaImportacao — four importers, one of them different', () => {
  it.each([INTEGRACAO_TIPO.mercadoLivre, INTEGRACAO_TIPO.shopee, INTEGRACAO_TIPO.amazon])(
    "'0' on tipo %i puts freight in the nota",
    (tipo) => {
      expect(efeitoNaImportacao('cif', tipo)).toBe('frete-na-nota');
      expect(efeitoNaImportacao('outra-modalidade', tipo)).toBe('modalidade-nao-padrao');
    },
  );

  it("Loja Integrada: '0' has no effect; another value decides freight-free orders only", () => {
    expect(efeitoNaImportacao('cif', INTEGRACAO_TIPO.lojaIntegrada)).toBe('li-sem-efeito');
    expect(efeitoNaImportacao('outra-modalidade', INTEGRACAO_TIPO.lojaIntegrada)).toBe(
      'li-so-pedido-sem-frete',
    );
  });

  it.each([
    INTEGRACAO_TIPO.nenhuma,
    INTEGRACAO_TIPO.balcao,
    INTEGRACAO_TIPO.whatsapp,
    INTEGRACAO_TIPO.magalu,
    INTEGRACAO_TIPO.facebook,
    undefined,
  ])('tipo %j has no importer — inert', (tipo) => {
    expect(efeitoNaImportacao('cif', tipo)).toBe('sem-importador');
  });

  // Near-miss: the STRING '1' is not Mercado Livre — the importers dispatch on
  // the parsed (numeric) tipo.
  it("near-miss: a string tipo '1' is not Mercado Livre", () => {
    expect(efeitoNaImportacao('cif', '1')).toBe('sem-importador');
  });

  it('an invalid value is a schema refusal whatever the tipo', () => {
    expect(efeitoNaImportacao('valor-invalido', INTEGRACAO_TIPO.mercadoLivre)).toBe(
      'schema-recusa',
    );
  });
});

describe('montarLinhaDaConta / resumir', () => {
  const conta = (over: Partial<ContaLida>): ContaLida => ({
    id: 'i1',
    temCampo: true,
    modalidadeFreteImportacao: MODALIDADE_FRETE.cif,
    tipo: INTEGRACAO_TIPO.mercadoLivre,
    nome: 'Loja X',
    ativo: true,
    ...over,
  });

  it('carries the tipo label, the effect and the raw value', () => {
    expect(montarLinhaDaConta(conta({}), 'cif')).toEqual({
      integracaoId: 'i1',
      nome: 'Loja X',
      tipo: INTEGRACAO_TIPO.mercadoLivre,
      tipoRotulo: 'Mercado Livre',
      ativo: true,
      classe: 'cif',
      efeito: 'frete-na-nota',
      valorArmazenado: MODALIDADE_FRETE.cif,
      tipoDoValor: 'string',
    });
  });

  it('a number 0 and an unknown tipo read as what they are', () => {
    const linha = montarLinhaDaConta(
      conta({ modalidadeFreteImportacao: 0, tipo: 99 }),
      'valor-invalido',
    );
    expect([linha.valorArmazenado, linha.tipoDoValor, linha.tipoRotulo]).toEqual([
      0,
      'number',
      null,
    ]);
  });

  it('totals by class and by effect', () => {
    const linhas = [
      montarLinhaDaConta(conta({}), 'cif'),
      montarLinhaDaConta(conta({ tipo: INTEGRACAO_TIPO.lojaIntegrada }), 'cif'),
    ];
    expect(resumir(['sem-valor', 'sem-valor', 'segura', 'cif', 'cif'], linhas)).toEqual({
      total: 5,
      semValor: 2,
      segura: 1,
      porEfeito: { 'frete-na-nota': 1, 'li-sem-efeito': 1 },
    });
  });
});
