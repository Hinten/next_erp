import { describe, expect, it } from 'vitest';
import type { MlAttribute } from '@delfrance/integrations-mercado-livre';

import {
  type VariacaoPublicada,
  alinharVariacaoNova,
  mesmaCombinacao,
  problemaDeTamanhoVivo,
} from './combinacoesVivas';

const cor = (value_name: string, value_id?: string): MlAttribute => ({
  id: 'COLOR',
  value_name,
  ...(value_id ? { value_id } : {}),
});
const tam = (value_name: string): MlAttribute => ({ id: 'SIZE', value_name });

/** A published variation: the ERP value, and the one ML shows. */
const publicada = (
  doErp: MlAttribute[],
  vivas: MlAttribute[],
  nome = 'publicada',
): VariacaoPublicada => ({ nome, doErp, vivas });

function alinhar(combos: MlAttribute[], publicadas: VariacaoPublicada[]) {
  const issues: string[] = [];
  return { combos: alinharVariacaoNova({ nome: 'nova', combos }, publicadas, issues), issues };
}

describe('alinharVariacaoNova', () => {
  it("EQUAL pair: the importer's loose spelling reuses the live value", () => {
    const r = alinhar(
      [cor('Branco'), tam('G')],
      [publicada([cor('Branco'), tam('M')], [cor('Branca', '52055'), tam('M')])],
    );
    expect(r).toEqual({ combos: [cor('Branca', '52055'), tam('G')], issues: [] });
  });

  it('⚠️ NEAR-MISS: a sibling whose live value is another colour is refused, never copied', () => {
    // The sibling was moved to another option in the ERP: copying its live value
    // would publish a blue shirt as black.
    const r = alinhar(
      [cor('Azul'), tam('G')],
      [publicada([cor('Azul'), tam('M')], [cor('Preto'), tam('M')], 'Camiseta M')],
    );
    expect(r.combos).toBeNull();
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatch(/COLOR "Azul".*"Camiseta M".*"Preto"/);
  });

  it('a value ML already shows wins over a sibling that moved', () => {
    const r = alinhar(
      [cor('Azul'), tam('G')],
      [
        publicada([cor('Azul'), tam('M')], [cor('Preto'), tam('M')]),
        publicada([cor('Azul'), tam('P')], [cor('AZUL'), tam('P')]),
      ],
    );
    expect(r).toEqual({ combos: [cor('AZUL'), tam('G')], issues: [] });
  });

  it("a colour no sibling has goes out as the ERP's own", () => {
    const r = alinhar(
      [cor('Verde'), tam('M')],
      [publicada([cor('Branco'), tam('M')], [cor('Branca'), tam('M')])],
    );
    expect(r).toEqual({ combos: [cor('Verde'), tam('M')], issues: [] });
  });

  it("a custom characteristic keeps ML's own name", () => {
    const r = alinhar(
      [{ name: 'sabor', value_name: 'Uva' }],
      [
        publicada(
          [{ name: 'sabor', value_name: 'Limão' }],
          [{ name: 'Sabor', value_name: 'Limão' }],
        ),
      ],
    );
    expect(r).toEqual({ combos: [{ name: 'Sabor', value_name: 'Uva' }], issues: [] });
  });

  it('names a missing and an extra attribute', () => {
    const r = alinhar(
      [cor('Branco'), { name: 'Estampa', value_name: 'Lisa' }],
      [publicada([cor('Branco')], [cor('Branca'), tam('M')])],
    );
    expect(r.combos).toBeNull();
    expect(r.issues[0]).toMatch(/falta SIZE; sobra Estampa/);
  });
});

describe('problemaDeTamanhoVivo', () => {
  it.each([
    ['another case', { value_name: 'm' }],
    ['the same name under another id', { value_id: '9', value_name: 'M' }],
    ['the same id under another name', { value_id: '1', value_name: 'Médio' }],
  ])('EQUAL pair: %s is the same size', (_caso, guia) => {
    expect(
      problemaDeTamanhoVivo('c', [{ id: 'SIZE', value_id: '1', value_name: 'M' }], guia),
    ).toBeNull();
  });

  it.each([
    ['M', 'M (38-40)'],
    ['P', 'PP'],
    ['38', '38,5'],
  ])('⚠️ NEAR-MISS: %s vs %s is a different size', (vivo, guia) => {
    expect(problemaDeTamanhoVivo('c', [tam(vivo)], { value_name: guia })).toContain(`"${guia}"`);
  });

  it('proves nothing without two names, or on a listing that does not vary by size', () => {
    expect(problemaDeTamanhoVivo('c', [tam('M')], { value_id: '7' })).toBeNull();
    expect(problemaDeTamanhoVivo('c', [cor('Azul')], { value_name: 'M' })).toBeNull();
  });
});

describe('mesmaCombinacao', () => {
  it('EQUAL pair: case and order do not make another combination', () => {
    expect(mesmaCombinacao([cor('Azul'), tam('M')], [tam('m'), cor('azul')])).toBe(true);
  });

  it('⚠️ NEAR-MISS: one different value is another combination', () => {
    expect(mesmaCombinacao([cor('Azul'), tam('P')], [cor('Azul'), tam('PP')])).toBe(false);
    expect(mesmaCombinacao([cor('Azul')], [cor('Azul'), tam('M')])).toBe(false);
  });
});
