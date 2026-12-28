/** One walk gives the errors and the required set. Expected answers are written out by hand. */
import { describe, expect, it } from 'vitest';
import {
  MOTIVO_OBRIGATORIO_AMAZON as M,
  REGRA_FICHA_AMAZON as R,
  avaliarFichaAmazon,
} from './index';
import * as entrada from './index';
import { atributosObrigatoriosAmazon } from './obrigatorios';
import { validarFichaAmazon } from './validar';

/** How many times a call reads the root `required`: once per walk. */
function leiturasDoRequired(chamar: (esquema: Record<string, unknown>) => void): number {
  let leituras = 0;
  chamar({
    get required() {
      leituras += 1;
      return ['frase'];
    },
  });
  return leituras;
}

describe('the whole answer about a draft', () => {
  it('takes one walk', () => {
    const umaPassada = leiturasDoRequired((esquema) => validarFichaAmazon(esquema, {}));
    expect(umaPassada).toBeGreaterThan(0);
    expect(leiturasDoRequired((esquema) => avaliarFichaAmazon(esquema, {}))).toBe(umaPassada);
    // Asking apart costs the double, so the entry of the package offers only the one call.
    const separadas = leiturasDoRequired((esquema) => {
      validarFichaAmazon(esquema, {});
      atributosObrigatoriosAmazon(esquema, {});
    });
    expect(separadas).toBe(2 * umaPassada);
    expect(Object.keys(entrada)).toContain('avaliarFichaAmazon');
    expect(Object.keys(entrada)).not.toContain('validarFichaAmazon');
    expect(Object.keys(entrada)).not.toContain('atributosObrigatoriosAmazon');
  });

  const esquema = {
    required: ['frase'],
    properties: { frase: { type: 'string', maxLength: 3 }, usaPilha: { type: 'boolean' } },
    if: { required: ['usaPilha'], properties: { usaPilha: { const: true } } },
    then: { required: ['pilhas'] },
  };

  it.each<[string, Record<string, unknown>, unknown[], Record<string, unknown>]>([
    [
      'nothing filled in',
      {},
      [{ regra: R.required, parametros: { faltando: 'frase' } }],
      { frase: { motivo: M.sempre, porCausaDe: [] } },
    ],
    [
      'a condition that asks for one more',
      { frase: 'oi', usaPilha: true },
      [{ regra: R.required, parametros: { faltando: 'pilhas' }, porCausaDe: ['usaPilha'] }],
      {
        frase: { motivo: M.sempre, porCausaDe: [] },
        pilhas: { motivo: M.condicao, porCausaDe: ['usaPilha'] },
      },
    ],
    [
      'the condition off, and a value too long',
      { frase: 'longa', usaPilha: false },
      [{ regra: R.maxLength, caminho: ['frase'] }],
      { frase: { motivo: M.sempre, porCausaDe: [] } },
    ],
  ])('%s', (_caso, valores, erros, obrigatorios) => {
    const avaliacao = avaliarFichaAmazon(esquema, valores);
    expect(avaliacao.erros).toMatchObject(erros);
    expect(avaliacao.erros).toHaveLength(erros.length);
    expect(Object.fromEntries(avaliacao.obrigatorios)).toEqual(obrigatorios);
    expect(avaliacao.regrasNaoVerificadas).toEqual([]);
  });

  it('a rule that could not be checked is in the answer too', () => {
    const { regrasNaoVerificadas } = avaliarFichaAmazon({ $ref: 'https://exemplo.com/x' }, {});
    expect(regrasNaoVerificadas).toMatchObject([{ regra: '$ref' }]);
  });
});
