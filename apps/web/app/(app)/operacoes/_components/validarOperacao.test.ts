/**
 * The operação form's finalidade/tipo validation (#330) — the shared
 * `violacoesDaOperacao` rules, each routed to the field the operator fixes.
 */
import { describe, expect, it } from 'vitest';

import {
  validarAuditoriaDaOperacao,
  validarFormularioDaOperacao,
  validarOperacao,
} from './operacaoFields';

const paths = (values: Record<string, unknown>) => validarOperacao(values).map((i) => i.path);

describe('validarOperacao', () => {
  it('a normal operação, a débito 04 saída and a crédito 01 entrada are clean', () => {
    expect(validarOperacao({ tipo: 1, finNFe: 1, tpNFDebito: null, tpNFCredito: null })).toEqual(
      [],
    );
    expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: '04' })).toEqual([]);
    expect(validarOperacao({ tipo: 0, finNFe: 5, tpNFCredito: '01' })).toEqual([]);
  });

  it('a nota de débito without its tipo points at tpNFDebito, with the SEFAZ code', () => {
    expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: null })).toEqual([
      { path: 'tpNFDebito', message: 'Informe o tipo da nota de débito. (SEFAZ 1009)' },
    ]);
  });

  it('débito 03 and 08, which SEFAZ blocks (1289), point at tpNFDebito; 07 does not', () => {
    for (const tp of ['03', '08']) {
      expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: tp })).toEqual([
        { path: 'tpNFDebito', message: expect.stringMatching(/bloqueou.*\(SEFAZ 1289\)$/) },
      ]);
    }
    // Near-miss: the neighbouring tipos stay clean.
    expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: '07' })).toEqual([]);
    expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: '02' })).toEqual([]);
  });

  it('débito 09 (recusa parcial, by the destinatário) saves as a saída, not as an entrada', () => {
    expect(validarOperacao({ tipo: 1, finNFe: 6, tpNFDebito: '09' })).toEqual([]);
    expect(paths({ tipo: 0, finNFe: 6, tpNFDebito: '09' })).toEqual(['tipo']);
  });

  it('a stale tipo after switching the finalidade points at that tipo', () => {
    expect(paths({ tipo: 1, finNFe: 1, tpNFDebito: '04', tpNFCredito: '01' })).toEqual([
      'tpNFDebito',
      'tpNFCredito',
    ]);
  });

  it('the wrong direction points at the tipo de operação', () => {
    expect(paths({ tipo: 1, finNFe: 5, tpNFCredito: '01' })).toEqual(['tipo']);
    expect(paths({ tipo: 0, finNFe: 6, tpNFDebito: '06' })).toEqual(['tipo']);
  });

  it('an absent finalidade is a normal nota, and crédito 02 is not judged without a date', () => {
    expect(validarOperacao({ tipo: 1, finNFe: null })).toEqual([]);
    expect(validarOperacao({ tipo: 0, finNFe: 5, tpNFCredito: '02' })).toEqual([]);
  });
});

describe('validarAuditoriaDaOperacao', () => {
  it('accepts the audit on an entrada, fiscal or not, and ignores it when off', () => {
    expect(validarAuditoriaDaOperacao({ tipo: 0, auditarDevolucaoMarketplace: true })).toEqual([]);
    expect(
      validarAuditoriaDaOperacao({ tipo: 0, ehFiscal: false, auditarDevolucaoMarketplace: true }),
    ).toEqual([]);
    expect(validarAuditoriaDaOperacao({ tipo: 1, auditarDevolucaoMarketplace: false })).toEqual([]);
    expect(validarAuditoriaDaOperacao({ tipo: 1 })).toEqual([]);
  });

  it('refuses it on a saída, on the switch itself', () => {
    expect(validarAuditoriaDaOperacao({ tipo: 1, auditarDevolucaoMarketplace: true })).toEqual([
      {
        path: 'auditarDevolucaoMarketplace',
        message: 'A auditoria de devolução só se aplica a operações de entrada.',
      },
    ]);
  });

  it('is part of the form-level validate', () => {
    expect(
      validarFormularioDaOperacao({ tipo: 1, finNFe: 1, auditarDevolucaoMarketplace: true }).map(
        (i) => i.path,
      ),
    ).toContain('auditarDevolucaoMarketplace');
  });
});
