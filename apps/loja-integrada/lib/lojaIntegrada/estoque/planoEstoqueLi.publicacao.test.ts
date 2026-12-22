import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type EntradaPlanoEstoqueLi, planoEstoqueLi } from './planoEstoqueLi';
import type { DocEstoqueLi } from './quantidadeEstoqueLi';

/**
 * The plan's zero option: a publish's first stock of a variation it holds hidden skips the
 * never-had-stock hold, and nothing else. Every value is invented.
 */

// Per file: nothing here may reach the global `fetch` (the module is pure; no client exists).
beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('planoEstoqueLi.publicacao.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';

const registro = (produtoId: string, estoqueId: string, quantidade: number): DocEstoqueLi => ({
  caminho: `produtos/${produtoId}/estoques/${estoqueId}`,
  dados: { quantidade },
});

const entrada = (e: Partial<EntradaPlanoEstoqueLi> = {}): EntradaPlanoEstoqueLi => ({
  contaId: CONTA,
  produtoId: 'prod-filho-1',
  depositoId: 'dep-1',
  produto: {},
  links: [
    {
      contaLojaIntegrada: `documents/integracao/${CONTA}`,
      id: 501,
      paiProdutoIntegradaId: 500,
      sku: 'SKU-A-1',
    },
  ],
  estoque: { tipo: 'nenhum' },
  componentes: [],
  apagado: false,
  temEstoqueEmQualquerDeposito: false,
  duplicado: false,
  ...e,
});

const ZERO = { tipo: 'enviar', idLi: '501', S: 0, kitNaoVerificavel: false } as const;

/** The plan with the option set, and the same input without it. */
const comESem = (e: Partial<EntradaPlanoEstoqueLi>) => ({
  com: planoEstoqueLi(entrada({ ...e, zeroSeNuncaTeveEstoque: true })),
  sem: planoEstoqueLi(entrada(e)),
});

describe('planoEstoqueLi: the publish’s zero option', () => {
  it('no record anywhere ⇒ the send plan with zero', () => {
    expect(planoEstoqueLi(entrada({ zeroSeNuncaTeveEstoque: true }))).toEqual(ZERO);
  });

  it('NEAR-MISS: the option absent or false ⇒ held (`retido`), alike', () => {
    expect(planoEstoqueLi(entrada())).toEqual({ tipo: 'retido', idLi: '501' });
    expect(planoEstoqueLi(entrada({ zeroSeNuncaTeveEstoque: false }))).toEqual({
      tipo: 'retido',
      idLi: '501',
    });
  });

  it('the any-depósito fact unread ⇒ still zero, with no listing asked', () => {
    expect(
      planoEstoqueLi(entrada({ temEstoqueEmQualquerDeposito: null, zeroSeNuncaTeveEstoque: true })),
    ).toEqual(ZERO);
  });

  it('NEAR-MISS: unread and no option ⇒ the listing is asked', () => {
    expect(planoEstoqueLi(entrada({ temEstoqueEmQualquerDeposito: null }))).toEqual({
      tipo: 'consultar-estoques',
      idLi: '501',
    });
  });

  it('a record at the depósito ⇒ the same plan as without the option', () => {
    const { com, sem } = comESem({
      estoque: { tipo: 'um', registro: registro('prod-filho-1', 'est-1', 3) },
    });
    expect(sem).toEqual({ tipo: 'enviar', idLi: '501', S: 3, kitNaoVerificavel: false });
    expect(com).toEqual(sem);
  });

  it('two non-canonical records ⇒ still `estoque-ambiguo`', () => {
    const { com, sem } = comESem({ estoque: { tipo: 'ambiguo' } });
    expect(sem).toEqual({ tipo: 'estoque-ambiguo', idLi: '501' });
    expect(com).toEqual(sem);
  });

  it('the delete of the last record ⇒ the same plan as without the option', () => {
    const { com, sem } = comESem({ apagado: true });
    expect(sem).toEqual(ZERO);
    expect(com).toEqual(sem);
  });

  it('a kit its components bound ⇒ the same plan as without the option', () => {
    const { com, sem } = comESem({
      produto: {
        ehKit: true,
        componentesKit: { 'prod-comp': { quantidade: 2, limitarEstoque: true, timestamp: null } },
      },
      componentes: [registro('prod-comp', 'est-comp', 9)],
    });
    expect(sem).toEqual({ tipo: 'enviar', idLi: '501', S: 4, kitNaoVerificavel: false });
    expect(com).toEqual(sem);
  });
});
