import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANAL_AVISO,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  TIPO_AVISO_LABELS,
  avisoSchema,
  chaveDeAviso,
  tipoAvisoSchema,
} from './index';

/**
 * The two avisos of the Loja Integrada listing job (master plan step 11), the Enviar's and the
 * Pausar's or Reativar's: named, labelled, with their key and machine resolvers in the docblock (the
 * collection is `serverOwned`: an aviso nothing resolves stands until retention), and parseable as
 * their producer stores them.
 */

const AGORA_US = 1_800_000_000_000_000;

describe('the listing tipo (Loja Integrada step 11)', () => {
  it('is named and labelled, right after the price ones', () => {
    expect(TIPO_AVISO.lojaIntegradaAnuncio).toBe('lojaIntegradaAnuncio');
    const opcoes = tipoAvisoSchema.options;
    expect(opcoes[opcoes.indexOf('lojaIntegradaPrecoParado') + 1]).toBe('lojaIntegradaAnuncio');
    expect(TIPO_AVISO_LABELS.lojaIntegradaAnuncio).toBe('Anúncio na Loja Integrada');
  });

  it('⚠️ NEAR-MISS: another spelling is another tipo — refused, never folded', () => {
    expect(tipoAvisoSchema.safeParse('lojaIntegradaAnuncio').success).toBe(true);
    for (const outro of ['lojaIntegradaAnuncios', 'LojaIntegradaAnuncio', 'lojaIntegradaAnúncio']) {
      expect(tipoAvisoSchema.safeParse(outro).success, outro).toBe(false);
    }
  });

  it('its docblock entry names its key and its machine resolvers', () => {
    const FONTE = readFileSync(join(import.meta.dirname, 'aviso.ts'), 'utf8');
    const fim = FONTE.indexOf('export const tipoAvisoSchema');
    const inicio = FONTE.indexOf('**`lojaIntegradaAnuncio`**');
    expect(inicio).toBeGreaterThan(-1);
    expect(inicio).toBeLessThan(fim);
    const bloco = FONTE.slice(inicio, fim);
    expect(bloco).toMatch(/\*\*Key\*\*/);
    expect(bloco).toMatch(/\*\*Machine resolvers?\*\*/);
  });

  it('a row is per conta and root produto, apart from another produto’s and another conta’s', () => {
    const chave = (conta: string, entidade: string) =>
      chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaAnuncio, conta, entidade });
    expect(chave('conta-1', 'prod-pai')).toBe(chave('conta-1', 'prod-pai'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(chave('conta-1', 'prod-outro'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(chave('conta-2', 'prod-pai'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(
      chaveDeAviso({
        tipo: TIPO_AVISO.lojaIntegradaPrecoRecusado,
        conta: 'conta-1',
        entidade: 'prod-pai',
      }),
    );
  });

  it('parses as the listing job stores it', () => {
    const linha = avisoSchema.parse({
      tipo: TIPO_AVISO.lojaIntegradaAnuncio,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: {
        loja: 'Loja A',
        produto: 'prod-pai',
        acao: 'pausar',
        codigo: 'loja-nao-respondeu',
        mensagem: 'A loja não respondeu.',
      },
      urlInterna: { rota: ROTAS_AVISO.produto.build('prod-pai'), campo: null },
      relogioEvento: AGORA_US,
      criadoEm: AGORA_US,
      atualizadoEm: AGORA_US,
    });
    expect(linha.tipo).toBe('lojaIntegradaAnuncio');
    expect(linha.params).toMatchObject({ acao: 'pausar', codigo: 'loja-nao-respondeu' });
  });
});

describe('the status tipo (Loja Integrada step 11)', () => {
  const FONTE = readFileSync(join(import.meta.dirname, 'aviso.ts'), 'utf8');
  const MARCA_ENVIAR = '**`lojaIntegradaAnuncio`**';
  const MARCA_STATUS = '**`lojaIntegradaAnuncioStatus`**';

  it('is named and labelled, right after the listing one', () => {
    expect(TIPO_AVISO.lojaIntegradaAnuncioStatus).toBe('lojaIntegradaAnuncioStatus');
    const opcoes = tipoAvisoSchema.options;
    expect(opcoes[opcoes.indexOf('lojaIntegradaAnuncio') + 1]).toBe('lojaIntegradaAnuncioStatus');
    expect(TIPO_AVISO_LABELS.lojaIntegradaAnuncioStatus).toBe(
      'Pausa ou reativação do anúncio na Loja Integrada',
    );
  });

  it('⚠️ NEAR-MISS: another spelling is another tipo — refused, never folded', () => {
    expect(tipoAvisoSchema.safeParse('lojaIntegradaAnuncioStatus').success).toBe(true);
    for (const outro of [
      'lojaIntegradaAnuncioStatu',
      'LojaIntegradaAnuncioStatus',
      'lojaIntegradaStatusAnuncio',
    ]) {
      expect(tipoAvisoSchema.safeParse(outro).success, outro).toBe(false);
    }
  });

  it('its docblock entry names its key and its machine resolvers; so does the Enviar’s alone', () => {
    const fim = FONTE.indexOf('export const tipoAvisoSchema');
    const enviar = FONTE.indexOf(MARCA_ENVIAR);
    const status = FONTE.indexOf(MARCA_STATUS);
    expect(enviar).toBeGreaterThan(-1);
    expect(status).toBeGreaterThan(enviar);
    expect(status).toBeLessThan(fim);
    for (const bloco of [FONTE.slice(enviar, status), FONTE.slice(status, fim)]) {
      expect(bloco).toMatch(/\*\*Key\*\*/);
      expect(bloco).toMatch(/\*\*Machine resolvers?\*\*/);
    }
  });

  it('a row is per conta and root produto, apart from the Enviar’s for the same pair', () => {
    const chave = (conta: string, entidade: string) =>
      chaveDeAviso({ tipo: TIPO_AVISO.lojaIntegradaAnuncioStatus, conta, entidade });
    expect(chave('conta-1', 'prod-pai')).toBe(chave('conta-1', 'prod-pai'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(chave('conta-1', 'prod-outro'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(chave('conta-2', 'prod-pai'));
    expect(chave('conta-1', 'prod-pai')).not.toBe(
      chaveDeAviso({
        tipo: TIPO_AVISO.lojaIntegradaAnuncio,
        conta: 'conta-1',
        entidade: 'prod-pai',
      }),
    );
  });

  it('parses as a failed Reativar stores it', () => {
    const linha = avisoSchema.parse({
      tipo: TIPO_AVISO.lojaIntegradaAnuncioStatus,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: {
        loja: 'Loja A',
        produto: 'prod-pai',
        acao: 'reativar',
        codigo: 'credencial',
        mensagem: 'A conta está sem credencial válida.',
      },
      urlInterna: { rota: ROTAS_AVISO.produto.build('prod-pai'), campo: null },
      relogioEvento: AGORA_US,
      criadoEm: AGORA_US,
      atualizadoEm: AGORA_US,
    });
    expect(linha.tipo).toBe('lojaIntegradaAnuncioStatus');
    expect(linha.params).toEqual({
      loja: 'Loja A',
      produto: 'prod-pai',
      acao: 'reativar',
      codigo: 'credencial',
      mensagem: 'A conta está sem credencial válida.',
    });
  });
});
