/** From stored entries to values: an unreadable entry is told apart, never taken as missing. */
import { describe, expect, it } from 'vitest';
import type { EntradaFichaAmazon } from '../produto/collection/amazonLinkDocs';
import { FONTE_VALOR_FICHA_AMAZON } from '../produto/collection/amazonLinkFicha';
import { MOTIVO_TEXTO_JSON_AMAZON as M, lerTextoJsonAmazon, valoresDaFichaAmazon } from './index';

type Entrada = EntradaFichaAmazon<{ readonly valor: string | null; readonly base: null }>;

/** As the reader gives it: the parsed entry has the default `base` that the stored one lacks. */
function valida(atributo: string, valor: string | null): Entrada {
  const bruto = { valor, fonte: FONTE_VALOR_FICHA_AMAZON.editado };
  return { atributo, tipo: 'valida', valor: { ...bruto, base: null }, bruto };
}

describe('the values of a stored draft', () => {
  it('each readable entry gives its value', () => {
    const entradas = [valida('frase', '[{"value":"Oi"}]'), valida('pilhas', 'false')];
    expect(valoresDaFichaAmazon(entradas)).toEqual({
      valores: { frase: [{ value: 'Oi' }], pilhas: false },
      ilegiveis: [],
    });
    expect(valoresDaFichaAmazon([])).toEqual({ valores: {}, ilegiveis: [] });
  });

  it('an attribute stored with no value is neither a value nor a problem', () => {
    const { valores, ilegiveis } = valoresDaFichaAmazon([valida('frase', null)]);
    expect(Object.keys(valores)).toEqual([]);
    expect(ilegiveis).toEqual([]);
  });

  it('a bad text is listed with its reason and the whole stored entry, and is not in the values', () => {
    const ruim = valida('frase', '{ "a":1}');
    const { valores, ilegiveis } = valoresDaFichaAmazon([ruim, valida('loja', '1')]);
    expect(valores).toEqual({ loja: 1 });
    expect(Object.hasOwn(valores, 'frase')).toBe(false);
    expect(ilegiveis).toEqual([{ atributo: 'frase', motivo: M.naoCanonico, bruto: ruim.bruto }]);
    // The same object: a writer that carries it back changes nothing.
    expect(ilegiveis[0]?.bruto).toBe(ruim.bruto);
  });

  it('a bad `base` is not listed, and hides nothing: the value itself can be read', () => {
    const comBase = (atributo: string, valor: string | null, base: string) => {
      const guardado = { valor, base: { valor: base } };
      return { atributo, tipo: 'valida', valor: guardado, bruto: guardado } as const;
    };
    const entradas = [comBase('loja', '1', '{ "x":1}'), comBase('frase', null, 'null')];
    expect(valoresDaFichaAmazon(entradas)).toEqual({ valores: { loja: 1 }, ilegiveis: [] });
    // Whoever compares it reads it, and sees that it is bad.
    const lidas = entradas.map(({ valor }) => lerTextoJsonAmazon(valor.base.valor).tipo);
    expect(lidas).toEqual(['malformado', 'malformado']);
  });

  it('a bad entry is listed with no reason of a text', () => {
    const entrada: Entrada = { atributo: 'loja', tipo: 'invalida', bruto: 7, campos: [] };
    expect(valoresDaFichaAmazon([entrada])).toEqual({
      valores: {},
      ilegiveis: [{ atributo: 'loja', motivo: null, bruto: 7 }],
    });
  });

  it('an attribute named like a built-in is a plain key', () => {
    const { valores } = valoresDaFichaAmazon([
      valida('__proto__', '1'),
      valida('constructor', '2'),
    ]);
    expect(Object.entries(valores)).toEqual([
      ['__proto__', 1],
      ['constructor', 2],
    ]);
  });
});
