import { describe, expect, it } from 'vitest';

import { importaNfeSemInvoicePending, shipmentMode } from '../src/shipmentFields';
import type { MlShipment } from '../src/types';

const envio = (over: Record<string, unknown>): MlShipment =>
  ({ id: 1, ...over }) as unknown as MlShipment;

// ML, *Reforma Tributária: Importar Nota Fiscal* (in production 01/01/2027):
// Flex, Turbo and ME1 import "sem aguardar" invoice_pending; Drop Off, Places,
// Coletas and Coleta Rápida still wait for it.
describe('importaNfeSemInvoicePending', () => {
  it.each([
    ['Flex', { logistic: { mode: 'me2', type: 'self_service' } }],
    // Turbo is not a logistic type: ML says it rides self_service + a tag.
    ['Turbo', { logistic: { mode: 'me2', type: 'self_service' }, tags: ['turbo'] }],
    ['ME1', { logistic: { mode: 'me1', type: 'default' } }],
    ['Flex, legacy top-level logistic_type', { logistic_type: 'self_service' }],
    ['ME1, legacy top-level mode', { mode: 'me1', logistic_type: 'default' }],
  ])('%s → true', (_n, over) => {
    expect(importaNfeSemInvoicePending(envio(over))).toBe(true);
  });

  it.each([
    ['drop_off', { logistic: { mode: 'me2', type: 'drop_off' } }],
    ['xd_drop_off (Places)', { logistic: { mode: 'me2', type: 'xd_drop_off' } }],
    ['cross_docking (Coletas)', { logistic: { mode: 'me2', type: 'cross_docking' } }],
    ['xd_same_day (Coleta Rápida)', { logistic: { mode: 'me2', type: 'xd_same_day' } }],
    ['fulfillment (Full)', { logistic: { mode: 'me2', type: 'fulfillment' } }],
    // ME2 with a `default` logistic is not ME1: only the MODE says me1.
    ['ME2 default logistic', { logistic: { mode: 'me2', type: 'default' } }],
    ['custom mode', { logistic: { mode: 'custom', type: 'default' } }],
    ['no logistic block at all', {}],
  ])('near-miss: %s → false', (_n, over) => {
    expect(importaNfeSemInvoicePending(envio(over))).toBe(false);
  });
});

describe('shipmentMode', () => {
  it('prefers the new logistic.mode over the legacy top-level mode', () => {
    expect(shipmentMode(envio({ logistic: { mode: 'me1' }, mode: 'me2' }))).toBe('me1');
    expect(shipmentMode(envio({ mode: 'me2' }))).toBe('me2');
    expect(shipmentMode(envio({}))).toBe(null);
  });
});
