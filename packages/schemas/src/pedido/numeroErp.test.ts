import { describe, expect, it } from 'vitest';

import { ehNumeroPedidoErp, formatPedidoNumero, pedidoCriadoNoErp } from './numeroErp';

describe('ehNumeroPedidoErp', () => {
  it.each([
    'VEN-000107',
    'DEV-000001',
    'ÓLE-000042',
    // Operações whose first three characters are not all letters.
    'E-C-000042',
    'À V-000042',
    'NF--000042',
    '510-000042',
    formatPedidoNumero('NUL', 1),
    formatPedidoNumero('VEN', 1_234_567),
  ])('accepts the ERP number %s', (numero) => {
    expect(ehNumeroPedidoErp(numero)).toBe(true);
  });

  it.each([
    ['Mercado Livre', '2000006701726464'],
    ['Shopee', '261230ABCD1234'],
    ['Amazon', '701-1234567-1234567'],
    ['Magalu, as the legacy app stored it', 'LU-1234567890123456'],
    ['Magalu, with its suffix', 'LU-1234567890123456-1'],
    ['a padded sequence wider than the width', 'VEN-0000107'],
    ['a prefix longer than three characters', 'VEND-000107'],
    ['Loja Integrada', '25123'],
    ['TikTok', '576461413038785752'],
    ['an ERP number without its zero padding', 'VEN-42'],
    ['an ERP number with something after it', 'VEN-000107-1'],
    ['blank', ''],
    ['null', null],
    ['absent', undefined],
    ['not a string', 107],
  ])('NEAR-MISS: rejects %s', (_caso, numero) => {
    expect(ehNumeroPedidoErp(numero)).toBe(false);
  });
});

describe('pedidoCriadoNoErp', () => {
  const manual = { numero: 'VEN-000107', lastMarketplaceUpdate: null, marketplace: null };

  it('an ERP number with no importer mark was created here, null or absent alike', () => {
    expect(pedidoCriadoNoErp(manual)).toBe(true);
    expect(
      pedidoCriadoNoErp({
        numero: 'VEN-000107',
        lastMarketplaceUpdate: undefined,
        marketplace: undefined,
      }),
    ).toBe(true);
  });

  it.each([
    ['the marketplace clock is filled', { lastMarketplaceUpdate: 1_790_000_000_000_000 }],
    ['the marketplace block is filled', { marketplace: { tipo: 'tiktok' } }],
    ['the number is a marketplace one', { numero: '25123' }],
    ['there is no number', { numero: null }],
  ])('NEAR-MISS: not when %s', (_caso, sobra) => {
    expect(pedidoCriadoNoErp({ ...manual, ...sobra })).toBe(false);
  });
});
