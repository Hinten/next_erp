import { describe, expect, it } from 'vitest';
import { skuTemCaminhoAmazon } from '@delfrance/integrations-amazon-sp-api';
import { skuVinculoAmazonSchema } from '@delfrance/schemas';
import { conferirSkuPropostoAmazon } from '@delfrance/schemas/amazon-ficha';
import { FLUXO_AMAZON, alvoValido } from '../core/valvulas';

/**
 * A proposed SKU the editor accepts must not be refused later: by the listings path, by the write
 * valves, or by the conta screen, where a person links a SKU by hand. Those rules live in three packages, so
 * this is the one place that can compare them. One way only: the editor may refuse more.
 */

const OUTRAS_REGRAS: Readonly<Record<string, (sku: string) => boolean>> = {
  caminho: skuTemCaminhoAmazon,
  valvula: (sku) => alvoValido(FLUXO_AMAZON.estoque, sku),
  vinculo: (sku) => skuVinculoAmazonSchema.safeParse(sku).success,
};

/** Every ASCII and Latin-1 character, and at least one of each other kind Unicode has. */
const CARACTERES: readonly string[] = [
  ...Array.from({ length: 0x100 }, (_, codigo) => String.fromCodePoint(codigo)),
  ...[
    0x02b0, 0x0301, 0x034f, 0x0378, 0x0416, 0x0660, 0x0903, 0x115f, 0x1680, 0x1c5, 0x200b, 0x200d,
    0x2028, 0x2029, 0x202e, 0x203f, 0x20ac, 0x20dd, 0x2160, 0x2460, 0x2800, 0x3000, 0x3164, 0x4e00,
    0xd800, 0xdc00, 0xe000, 0xfe0f, 0xfeff, 0xff0f, 0x1f600, 0xe0001,
  ].map((codigo) => String.fromCodePoint(codigo)),
];

const SKUS: readonly string[] = [
  ...CARACTERES.flatMap((c) => [c, `${c}A`, `A${c}`, `A${c}B`, c + c, `${c}.`, `%2${c}`]),
  ...['a', 'ç', '\u20AC', '\u{1F600}'].flatMap((c) =>
    Array.from({ length: 45 }, (_, vezes) => c.repeat(vezes)),
  ),
  '..',
  '...',
  '%2e%2e',
  '%2F',
  'a?b#c',
];

describe('a proposed SKU the editor accepts', () => {
  const aceitos = SKUS.filter((sku) => conferirSkuPropostoAmazon(sku) === null);

  it.each(Object.entries(OUTRAS_REGRAS))('is accepted by the %s rule too', (_nome, aceita) => {
    // Guards the comparison: many are accepted, and many are not.
    expect(aceitos.length).toBeGreaterThan(1_000);
    expect(SKUS.length - aceitos.length).toBeGreaterThan(400);
    expect(aceitos.filter((sku) => !aceita(sku))).toEqual([]);
  });

  it('no other rule is enough alone: each one accepts a SKU the editor refuses', () => {
    const recusados = SKUS.filter((sku) => conferirSkuPropostoAmazon(sku) !== null);
    for (const aceita of Object.values(OUTRAS_REGRAS)) {
      expect(recusados.filter(aceita)).not.toEqual([]);
    }
  });
});
