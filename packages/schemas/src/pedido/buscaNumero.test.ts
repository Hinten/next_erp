import { describe, expect, it } from 'vitest';
import { buscaNumeroPedido } from './buscaNumero';

describe('buscaNumeroPedido', () => {
  it.each([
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
    'VEN-000042',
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
