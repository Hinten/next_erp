/** How much of a product type is a form, and how much is a JSON box. */
import { describe, expect, it } from 'vitest';
import { LIMITE, casos, desenhar } from './fichasGeradas';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  MOTIVO_JSON_FICHA_AMAZON as M,
  camposDoDesenhoAmazon,
  coberturaDaFichaAmazon,
  idDoCampoAmazon,
  projetarFichaAmazon,
} from './index';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
/** Two types: no control can show it. */
const caixa = { type: ['string', 'null'] };
const objeto = (properties: Objeto, required: readonly string[] = [], resto: Objeto = {}) => ({
  ...{ type: 'object', properties, required, ...resto },
});
const lista = (items: Objeto) => ({ type: 'array', items });

/** The number of fields, and each box: its path, with `!` when it is always required. */
function cobertura(properties: Objeto, raiz: Objeto = {}) {
  const projecao = projetarFichaAmazon({ properties, ...raiz }, [], BR);
  const { campos, caixas } = coberturaDaFichaAmazon(projecao);
  const nomes = caixas.map(
    ({ caminho, sempreObrigatorio }) =>
      `${idDoCampoAmazon(caminho)}${sempreObrigatorio ? '!' : ''}`,
  );
  return [campos, nomes];
}

describe('the fields', () => {
  it('each leaf is one, a number with its unit too, and a selector of ours is none', () => {
    const unidade = { type: 'string', enum: ['g', 'kg'] };
    const properties = {
      titulo: lista(objeto({ value: texto, marketplace_id: texto, language_tag: texto })),
      peso: objeto({ value: { type: 'number' }, unit: unidade }),
      manga: objeto({ tipo: texto, medida: objeto({ altura: { type: 'number' }, nota: texto }) }),
    };
    expect(cobertura(properties)).toEqual([5, []]);
    expect(cobertura({})).toEqual([0, []]);
  });

  it('what the ERP computes is not one, however many fields it has', () => {
    const properties = {
      cor: texto,
      variation_theme: lista(objeto({ name: texto })),
      purchasable_offer: lista(objeto({ our_price: texto, agenda: caixa }, ['agenda'])),
    };
    const required = ['purchasable_offer'];
    expect(cobertura(properties, { required })).toEqual([1, []]);
  });

  it('a box says why', () => {
    const projecao = projetarFichaAmazon(
      { properties: { a: objeto({ b: caixa }), c: texto } },
      [],
      BR,
    );
    expect(coberturaDaFichaAmazon(projecao)).toEqual({
      campos: 2,
      caixas: [{ caminho: ['a', 'b'], motivo: M.variosTipos, sempreObrigatorio: false }],
    });
  });
});

describe('always required', () => {
  it('needs every step from the attribute down', () => {
    const properties = {
      todos: objeto({ x: caixa, y: texto }, ['x']),
      soDentro: objeto({ x: caixa, y: texto }, ['x']),
      soFora: objeto({ x: caixa, y: texto }),
      naLista: lista(objeto({ x: caixa, y: texto }, ['x'])),
    };
    expect(cobertura(properties, { required: ['todos', 'soFora', 'naLista'] })).toEqual([
      8,
      ['/todos/x!', '/soDentro/x', '/soFora/x', '/naLista/0/x!'],
    ]);
  });

  it('the one field of a required object is', () => {
    const properties = {
      so: objeto({ x: caixa }),
      // The selector is ours, and nobody can answer a name with no schema.
      quase: objeto({ x: caixa, marketplace_id: texto }, ['sumido']),
      dois: objeto({ x: caixa, y: caixa }),
      opcional: objeto({ x: caixa }),
    };
    const [, caixas] = cobertura(properties, { required: ['so', 'quase', 'dois'] });
    expect(caixas).toEqual([
      ...['/so/x!', '/quase/x!', '/quase/sumido!', '/dois/x', '/dois/y', '/opcional/x'],
    ]);
  });

  it('a condition does not count', () => {
    const raiz = { if: { required: ['b'] }, then: { required: ['a'] } };
    expect(cobertura({ a: caixa, b: texto }, raiz)).toEqual([2, ['/a']]);
  });
});

describe('beside the drawing', LIMITE, () => {
  it('on an empty draft, a box that is always required has the mark on the page', () => {
    const vistos = new Set<unknown>();
    let sempre = 0;
    for (const caso of casos()) {
      if (vistos.has(caso.esquema)) continue;
      vistos.add(caso.esquema);
      const { atributos } = desenhar(caso, {});
      const campos = [...atributos.values()].flatMap(({ pecas }) => camposDoDesenhoAmazon(pecas));
      const marcados = new Map(campos.map((campo) => [campo.id, campo]));
      for (const { caminho, sempreObrigatorio } of coberturaDaFichaAmazon(caso.projecao).caixas) {
        if (!sempreObrigatorio) continue;
        sempre += 1;
        const campo = marcados.get(idDoCampoAmazon(caminho));
        expect([campo?.controle.tipo, campo?.obrigatorio], idDoCampoAmazon(caminho)).toEqual([
          ...['json', true],
        ]);
      }
    }
    expect(sempre).toBeGreaterThan(5);
  });
});
