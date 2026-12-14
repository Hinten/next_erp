import { describe, expect, it } from 'vitest';
import { buscaNumeroPedido } from './buscaNumero';

describe('buscaNumeroPedido', () => {
  it.each([
    'NUL-000002',
    'VEN-000042',
    'DEV-000123',
    'TRO-1000000',
    'Á-000001',
    'OI-000001',
    'E2E-000001',
    '20000',
    '59999',
    '2000018144679512',
    '2000014733850447',
    '123-1234567-1234567',
    '2404098R48U37H',
    '260910KJBHUJDM',
  ])('matches the full ID %s', (value) => {
    expect(buscaNumeroPedido(' ' + value.toLowerCase() + ' ')).toEqual({ op: 'eq', value });
  });
  it.each([
    '123',
    '00042',
    '000002',
    'ven-000',
    'VEN-00004',
    'VEN-000042X',
    'VEND-000042',
    '123-1234567',
    '2000',
    '500000',
    '30000',
    '2A000',
    '200001814467951',
    '20000181446795123',
    '123-1234567-123456',
    '260910KJBHUJD',
    '260910KJBHUJDMX',
    '260910KJBH-JDM',
  ])('keeps %s partial', (value) => {
    expect(buscaNumeroPedido(value)).toEqual({ op: 'contains', value });
  });
});
