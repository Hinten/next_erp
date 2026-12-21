import { describe, expect, it } from 'vitest';
import { alternativasBuscaPedido, buscaInteligentePedido, buscaNumeroPedido } from './buscaNumero';
import { formatPedidoNumero } from './numeroErp';

describe('buscaInteligentePedido', () => {
  it('keeps the live number lookup and accelerates only full shipping identifiers', () => {
    expect(buscaInteligentePedido('ven-42')).toEqual({ op: 'eq', value: 'VEN-000042' });
    expect(alternativasBuscaPedido('VEN-000042')).toEqual([]);
    expect(buscaInteligentePedido(' 41602594503 ')).toMatchObject({
      op: 'eq',
      predicate: {
        and: [
          { field: 'freteInicial.externalId', op: 'eq', value: '41602594503' },
          { field: 'freteInicial.externalOptionIntegracao', op: 'eq', value: 'mercadoLivre' },
        ],
      },
    });
    expect(buscaInteligentePedido('ab123456789br')).toMatchObject({
      op: 'eq',
      predicate: { field: 'freteInicial.codRastreio', op: 'eq', value: 'AB123456789BR' },
    });
  });

  it.each(['4160259450', 'AB123456789B', '00042', 'ven', 'Other-123'])(
    'keeps %s exact on shipping branches only',
    (value) => {
      const result = buscaInteligentePedido(value);
      expect(result).toMatchObject({
        op: 'between',
        predicate: {
          or: [
            {
              and: [
                { field: 'numero', op: 'gte', value: buscaNumeroPedido(value).value },
                { field: 'numero', op: 'lte' },
              ],
            },
            { and: [{ op: 'eq', value }, { value: 'mercadoLivre' }] },
            { field: 'freteInicial.codRastreio', op: 'eq', value },
          ],
        },
      });
      expect(buscaInteligentePedido(result.value)).toEqual(result);
      expect(alternativasBuscaPedido(value)).toEqual([]);
    },
  );
  it.each(['41602594503', 'AB123456789BR'])('broadens %s once', (value) => {
    expect(alternativasBuscaPedido(value)).toMatchObject([
      { op: 'between', predicate: { or: expect.any(Array) } },
    ]);
  });
});

const prefixo = (value: string) => ({ op: 'between', value, valueTo: value + '\uf8ff' });

const FULL_IDS = [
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
  // TikTok: 18–20 digits (`ehNumeroPedidoTikTok`).
  '576461413890232320',
  '5764614138902323201',
  '57646141389023232012',
];

const PARTIALS = [
  '123',
  '00042',
  '000002',
  'VEN-000',
  'VEN-00004',
  'VEN-0004',
  'VEN-000042X',
  'VEND-000042',
  'VEND-42',
  '123-1234567',
  '123-45',
  '2000',
  '500000',
  '30000',
  '2A000',
  '200001814467951',
  '20000181446795123',
  // One digit short of / past TikTok's 18–20.
  '57646141389023232',
  '576461413890232320123',
  '123-1234567-123456',
  '260910KJBHUJD',
  '260910KJBHUJDMX',
  '260910KJBH-JDM',
];

describe('buscaNumeroPedido', () => {
  it.each(FULL_IDS)('matches the full ID %s', (value) => {
    expect(buscaNumeroPedido(' ' + value.toLowerCase() + ' ')).toEqual({ op: 'eq', value });
  });

  it.each([
    ['VEN-42', 'VEN-000042'],
    ['ven-42', 'VEN-000042'],
    ['VEN-4', 'VEN-000004'],
    ['dev-12345', 'DEV-012345'],
    ['E2E-7', 'E2E-000007'],
  ])('pads the short ERP number %s to %s', (input, value) => {
    expect(buscaNumeroPedido(input)).toEqual({ op: 'eq', value });
  });

  it('pads exactly as the numbering minter formats', () => {
    for (const n of [1, 42, 12345]) {
      expect(buscaNumeroPedido(`VEN-${n}`)).toEqual({
        op: 'eq',
        value: formatPedidoNumero('VEN', n),
      });
    }
  });

  it.each(PARTIALS)('searches %s as a prefix', (value) => {
    expect(buscaNumeroPedido(value)).toEqual(prefixo(value));
  });

  it.each([
    ['ven-0004', 'VEN-0004'],
    ['ven-', 'VEN-'],
    ['ven', 'VEN'],
    ['2404098r48', '2404098R48'],
  ])(
    'uppercases the ERP/Shopee-shaped prefix %s, as those are stored uppercase',
    (input, value) => {
      expect(buscaNumeroPedido(' ' + input + ' ')).toEqual(prefixo(value));
    },
  );

  it.each(['e2e-123-w0-filtro', 'copia ven-000042', 'vend-42', 'abcd'])(
    'keeps any other prefix (%s) in the case it was typed',
    (value) => {
      expect(buscaNumeroPedido(value)).toEqual(prefixo(value));
    },
  );

  it('never falls back to a substring scan', () => {
    for (const input of [...FULL_IDS, ...PARTIALS, 'COPIA VEN-000042', 'a', '-', '%']) {
      expect(buscaNumeroPedido(input).op).not.toBe('contains');
    }
  });

  it('is idempotent on its own value, which is what the URL stores', () => {
    for (const input of [...FULL_IDS, ...PARTIALS, 'VEN-42', 'ven-0004', '2404098r48u37h']) {
      const first = buscaNumeroPedido(input);
      expect(buscaNumeroPedido(first.value)).toEqual(first);
    }
  });
});
