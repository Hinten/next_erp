import { describe, expect, it } from 'vitest';
import { cellText, sizeList, sizeName } from './GuideGrids';

describe('cellText', () => {
  it('reads a value with its unit, a list by name, and a missing cell', () => {
    expect(cellText({ id: 'CHEST', value_name: '90,5', unit_id: 'cm' })).toBe('90,5 cm');
    expect(cellText({ id: 'CHEST', value_name: '90,5 cm', unit_id: 'cm' })).toBe('90,5 cm');
    expect(
      cellText({
        id: 'FILTRABLE_SIZE',
        valueList: [{ value_id: '1', value_name: 'P' }, { value_id: '2' }],
      }),
    ).toBe('P, 2');
    expect(cellText(undefined)).toBe('—');
  });

  it('shows a list it cannot read in full as raw data instead of dropping an option', () => {
    const valueList = [{ value_name: 'P' }, { other: 'M' }];
    expect(cellText({ id: 'FILTRABLE_SIZE', valueList })).toBe(JSON.stringify(valueList));
  });
});

describe('cellText with option names', () => {
  const options = new Map([
    ['1', 'Feminino'],
    ['2', 'Masculino'],
  ]);

  it('names a code alone, in a single and in a multiple choice', () => {
    expect(cellText({ id: 'GENDER', value_id: '1' }, options)).toBe('Feminino');
    const valueList = [{ value_id: '1' }, { value_id: '2' }];
    expect(cellText({ id: 'GENDER', valueList }, options)).toBe('Feminino, Masculino');
  });

  it('keeps the stored text, an unknown code and the N/A answer', () => {
    expect(cellText({ id: 'GENDER', value_id: '1', value_name: 'Meninas' }, options)).toBe(
      'Meninas',
    );
    expect(cellText({ id: 'GENDER', value_id: '3' }, options)).toBe('3');
    expect(cellText({ id: 'GENDER', value_id: '-1' }, options)).toBe('Não se aplica');
  });
});

describe('sizeName', () => {
  const sizes = [{ id: 'p', nome: 'Pequeno' }];

  it('names a size of the guide group', () => {
    expect(sizeName('/grupoDeVariacoes/g1/variante/p', 'g1', sizes)).toBe('Pequeno');
  });

  it('keeps the path of a size of another group, an unknown size and a plain text', () => {
    const other = '/grupoDeVariacoes/g2/variante/p';
    const unknown = '/grupoDeVariacoes/g1/variante/m';
    expect(sizeName(other, 'g1', sizes)).toBe(other);
    expect(sizeName(unknown, 'g1', sizes)).toBe(unknown);
    expect(sizeName('P', 'g1', sizes)).toBe('P');
    expect(sizeName(null, 'g1', sizes)).toBeNull();
  });
});

describe('sizeList', () => {
  it('lists the names, or the raw list when a size has none', () => {
    expect(
      sizeList([
        { id: 'p', nome: 'P' },
        { id: 'm', nome: 'M' },
      ]),
    ).toBe('P, M');
    const incomplete = [{ id: 'p', nome: 'P' }, { id: 'm' }];
    expect(sizeList(incomplete)).toBe(incomplete);
  });
});
