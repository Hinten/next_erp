import { describe, expect, it } from 'vitest';
import {
  attributeName,
  attributeRows,
  attributeValue,
  hiddenDifference,
  type AttributeRow,
} from './listingAttributes';

/** An imported attribute: named, and with its group. */
const stored = (id: string, name: string, value_name: string, value_id?: string) => ({
  id,
  name,
  value_name,
  ...(value_id ? { value_id } : {}),
  attribute_group_id: 'OTHERS',
  attribute_group_name: 'Outros',
});
const one = (before: object, after: object): AttributeRow =>
  attributeRows([{ id: 'X', ...before }], [{ id: 'X', ...after }])![0]!;

describe('attributeRows', () => {
  it('finds only what changed between an imported listing and an edited one', () => {
    const brand = stored('BRAND', 'Marca', 'Marca Teste', '10');
    const rows = attributeRows(
      [
        brand,
        stored('COMPOSITION', 'Composição', '100% Algodão penteado'),
        stored('FABRIC_TYPE', 'Tipo de tecido', 'Poliéster', '20'),
        stored('MODEL', 'Modelo', 'Manga Curta'),
        stored('OLD', 'Antigo', 'Sim'),
      ],
      [
        brand,
        // Edited to the same value: stored again without name and group.
        { id: 'MODEL', value_name: 'Manga Curta' },
        { id: 'FABRIC_TYPE', value_name: 'Algodão' },
        { id: 'COMPOSITION', value_name: '100% Algodão' },
        { id: 'UNITS_PER_PACK', value_name: '1' },
      ],
    )!;
    expect(rows.map((r) => [r.id, r.change])).toEqual([
      ['BRAND', 'igual'],
      ['COMPOSITION', 'alterado'],
      ['FABRIC_TYPE', 'alterado'],
      ['MODEL', 'igual'],
      ['OLD', 'removido'],
      ['UNITS_PER_PACK', 'novo'],
    ]);
  });

  it('treats a missing key and null as the same, and nothing else', () => {
    expect(one({ value_name: 'A', value_id: null }, { value_name: 'A' }).change).toBe('igual');
    for (const [before, after] of [
      [
        { value_name: 'A', value_id: '1' },
        { value_name: 'A', value_id: '2' },
      ],
      [{ value_name: 'A', value_id: '1' }, { value_name: 'A' }],
      [
        { value_name: '10', unit_id: 'cm' },
        { value_name: '10', unit_id: 'mm' },
      ],
      [{ value_name: '1' }, { value_name: '01' }],
      [{ value_name: 'Algodão' }, { value_name: 'algodão' }],
      [{ value_name: '100% Algodão penteado' }, { value_name: '100% Algodão' }],
    ] as const)
      expect(one(before, after).change).toBe('alterado');
  });

  it('reads an absent side as empty', () => {
    expect(attributeRows(null, undefined)).toEqual([]);
    expect(attributeRows(null, [{ id: 'A', value_name: '1' }])![0]!.change).toBe('novo');
  });

  it.each<[string, unknown]>([
    ['is not a list', { id: 'A' }],
    ['has a row without an id', [{ value_name: '1' }]],
    [
      'repeats an id',
      [
        { id: 'A', value_name: '1' },
        { id: 'A', value_name: '2' },
      ],
    ],
  ])('gives up when a side %s, so no row is lost', (_, bad) => {
    expect(attributeRows(bad, [])).toBeNull();
    expect(attributeRows([], bad)).toBeNull();
  });
});

describe('attributeValue', () => {
  it.each<[string, object | null, string]>([
    ['the text', { value_id: '7', value_name: 'Algodão' }, 'Algodão'],
    ['a value with its unit', { value_name: '10', unit_id: 'cm' }, '10 cm'],
    ['a unit already in the text, once', { value_name: '55 cm', unit_id: 'cm' }, '55 cm'],
    ['another unit than the text ends in', { value_name: '55 cm', unit_id: 'm' }, '55 cm m'],
    ['not applicable', { value_id: '-1', value_name: 'N/A' }, 'Não se aplica'],
    ['the code when there is no text', { value_id: '7' }, '7'],
    ['nothing stored', {}, '(vazio)'],
    ['no attribute', null, '—'],
  ])('reads %s', (_, attribute, expected) => {
    expect(attributeValue(attribute && { id: 'X', ...attribute })).toBe(expected);
  });
});

describe('attributeName', () => {
  it('prefers the stored name, then the category, and never invents one', () => {
    expect(attributeName(one({ name: 'Marca' }, {}), 'Outra')).toBe('Marca');
    expect(attributeName(one({}, { name: 'Marca' }))).toBe('Marca');
    expect(attributeName(one({}, {}), 'Da categoria')).toBe('Da categoria');
    expect(attributeName(one({ name: ' ' }, {}), null)).toBeNull();
  });
});

describe('hiddenDifference', () => {
  it('explains a change whose two sides read the same', () => {
    expect(hiddenDifference(one({ value_name: 'A', value_id: '1' }, { value_name: 'A' }))).toEqual({
      before: 'Código: 1',
      after: 'Código: —',
    });
    expect(
      hiddenDifference(one({ value_name: '55 cm' }, { value_name: '55', unit_id: 'cm' })),
    ).toEqual({ before: 'Texto: 55 cm · Unidade: —', after: 'Texto: 55 · Unidade: cm' });
  });
  it('stays quiet when the text already differs or nothing changed', () => {
    expect(hiddenDifference(one({ value_name: 'A' }, { value_name: 'B' }))).toBeNull();
    expect(hiddenDifference(one({ value_name: 'A' }, { value_name: 'A' }))).toBeNull();
  });
});
