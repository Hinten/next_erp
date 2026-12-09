/**
 * The interpreter against ajv 2019 (a dev dependency), on 2,000 generated drafts of 4 invented
 * schemas. It compares the ERROR SETS (value path, rule, key), not only valid / invalid: most drafts
 * break several rules at once, so a rule that stopped working would rarely change the verdict.
 *
 * The other side is written here, apart from the source under test. Amazon's keywords follow the
 * Java example of its meta-schema page (`selectors` = the keys to keep, none = the whole item, an
 * item that is not an object is skipped), and the formats use the platform's own parsers.
 */
import { isDeepStrictEqual } from 'node:util';
import Ajv2019, { type AnySchemaObject, type ErrorObject } from 'ajv/dist/2019';
import { describe, expect, it } from 'vitest';
import { NIVEL_FICHA_AMAZON, REGRA_FICHA_AMAZON, regraFichaAmazonSchema } from './regras';
import { percorrerFichaAmazon } from './validar';

type Objeto = Record<string, unknown>;

/* ---------------------------------- the other side ---------------------------------- */

function existeNoCalendario(texto: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(texto)) return false;
  const data = new Date(`${texto}T00:00:00Z`);
  return !Number.isNaN(data.getTime()) && data.toISOString().startsWith(texto);
}

function criarAjv(): Ajv2019 {
  const ajv = new Ajv2019({
    strict: false,
    allErrors: true,
    ownProperties: true,
    multipleOfPrecision: 6,
  });
  const bytes = (texto: string): number => Buffer.byteLength(texto, 'utf8');
  ajv.addKeyword({
    keyword: 'maxUtf8ByteLength',
    type: 'string',
    validate: (max: number, texto: string) => bytes(texto) <= max,
  });
  ajv.addKeyword({
    keyword: 'minUtf8ByteLength',
    type: 'string',
    validate: (min: number, texto: string) => bytes(texto) >= min,
  });
  ajv.addKeyword({
    keyword: 'maxUniqueItems',
    type: 'array',
    validate: (max: number, itens: unknown[], pai?: AnySchemaObject) => {
      const seletores = new Set<string>(pai?.selectors);
      const contados: { chaves: Map<string, unknown>; vezes: number }[] = [];
      for (const item of itens) {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
        const campos = Object.entries(item).filter(
          ([nome]) => seletores.size === 0 || seletores.has(nome),
        );
        const chaves = new Map(campos);
        const igual = contados.find((contado) => isDeepStrictEqual(contado.chaves, chaves));
        if (igual) igual.vezes += 1;
        else contados.push({ chaves, vezes: 1 });
      }
      return contados.every((contado) => contado.vezes <= max);
    },
  });
  for (const informativa of [
    'selectors',
    'minUniqueItems',
    '$lifecycle',
    'editable',
    'enumNames',
  ]) {
    ajv.addKeyword(informativa);
  }
  ajv.addFormat('date', existeNoCalendario);
  ajv.addFormat(
    'date-time',
    (texto) =>
      /^.{10}T\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(texto) &&
      existeNoCalendario(texto.slice(0, 10)) &&
      !Number.isNaN(Date.parse(texto)),
  );
  ajv.addFormat('uri', (texto) => URL.canParse(texto) && /^[\x21-\x7e]+$/.test(texto));
  return ajv;
}

/** ajv also reports the `if` that led to a `then` / `else` error. We never show it. */
function errosDoAjv(erros: readonly ErrorObject[] | null | undefined): Set<string> {
  return new Set(
    (erros ?? [])
      .filter((erro) => erro.keyword !== 'if')
      .map((erro) => {
        const regra = erro.keyword === 'false schema' ? 'falseSchema' : erro.keyword;
        const { missingProperty, additionalProperty } = erro.params as Objeto;
        return [erro.instancePath, regra, missingProperty ?? additionalProperty ?? ''].join(' | ');
      }),
  );
}

function errosNossos(esquema: Objeto, valores: Objeto): Set<string> {
  const { erros, regrasNaoVerificadas } = percorrerFichaAmazon(esquema, valores, false);
  expect(regrasNaoVerificadas).toEqual([]);
  return new Set(
    erros
      .filter((erro) => erro.nivel === NIVEL_FICHA_AMAZON.erro)
      .map((erro) => {
        const ponteiro = erro.caminho.map((passo) => `/${passo}`).join('');
        const { faltando, chave } = erro.parametros;
        return [ponteiro, erro.regra, faltando ?? chave ?? ''].join(' | ');
      }),
  );
}

/* --------------------------------- invented schemas --------------------------------- */

/** An attribute as Amazon shapes it: a list of objects, one per shop and language. */
function atributo(value: unknown, extras: Objeto = {}): Objeto {
  return {
    type: 'array',
    minItems: 1,
    minUniqueItems: 1,
    maxUniqueItems: 1,
    selectors: ['loja', 'idioma'],
    items: {
      type: 'object',
      required: ['value'],
      properties: { value, loja: { enum: ['L1', 'L2'] }, idioma: { $ref: '#/$defs/idioma' } },
      additionalProperties: false,
    },
    ...extras,
  };
}

const DEFS = { $defs: { idioma: { type: 'string', enum: ['pt', 'en'], enumNames: ['A', 'B'] } } };

/** "The attribute has an item with this value": the shape of a condition. */
function temValor(nome: string, valor: unknown): Objeto {
  return {
    required: [nome],
    properties: {
      [nome]: { contains: { required: ['value'], properties: { value: { const: valor } } } },
    },
  };
}

const ESQUEMAS: Readonly<Record<string, Objeto>> = {
  textos: {
    ...DEFS,
    type: 'object',
    required: ['nome', 'cor'],
    additionalProperties: false,
    properties: {
      nome: atributo({ type: 'string', minLength: 2, maxLength: 6, examples: ['Vela', 'Copo'] }),
      slogan: atributo({
        type: 'string',
        minUtf8ByteLength: 3,
        maxUtf8ByteLength: 6,
        examples: ['luz', 'maçã'],
      }),
      cor: atributo({
        type: 'string',
        enum: ['azul', 'verde', 'roxo'],
        $lifecycle: { enumDeprecated: ['roxo'] },
      }),
      material: atributo({ anyOf: [{ type: 'string', maxLength: 5 }, { enum: ['porcelana', 7] }] }),
      foto: atributo({
        type: 'string',
        format: 'uri',
        pattern: '^(https?|s3)://',
        examples: ['https://a.test/x', 's3://b/y'],
      }),
      notas: {
        type: 'array',
        maxItems: 2,
        uniqueItems: true,
        maxUniqueItems: 1,
        items: { type: ['string', 'object'], examples: ['a', 'b'] },
      },
    },
  },
  condicoes: {
    ...DEFS,
    type: 'object',
    required: ['nivel'],
    properties: {
      nivel: atributo({ enum: ['mae', 'filha', 'avulsa'] }),
      mae: atributo({ type: 'string', examples: ['M-1'] }),
      tema: atributo({ enum: ['cor', 'tamanho'] }),
      lote: atributo({ type: 'string', examples: ['K1'] }),
      peso: atributo({ type: 'number', examples: [2] }, { items: { $ref: '#/$defs/medida' } }),
    },
    $defs: {
      ...DEFS.$defs,
      medida: {
        type: 'object',
        properties: { value: { type: 'number', examples: [2] }, unidade: { enum: ['g', 'kg'] } },
        if: { required: ['value'] },
        then: { required: ['unidade'] },
        else: { not: { required: ['unidade'] } },
      },
    },
    allOf: [
      {
        if: temValor('nivel', 'filha'),
        then: { required: ['mae'] },
        else: {
          properties: { mae: { maxItems: 0 } },
          if: temValor('nivel', 'mae'),
          then: { required: ['tema'], properties: { lote: false } },
          else: { not: temValor('tema', 'cor') },
        },
      },
      { if: { not: { required: ['peso'] } }, else: { required: ['lote'] } },
      { properties: { tema: { contains: { properties: { loja: { const: 'L1' } } } } } },
    ],
  },
  numeros: {
    type: 'object',
    properties: {
      quantidade: { type: 'integer', minimum: 1, maximum: 50, examples: [1, 7, 50, 3.0] },
      preco: {
        type: 'number',
        exclusiveMinimum: 0,
        multipleOf: 0.01,
        examples: [19.99, 0.07, 1.1],
      },
      fator: { exclusiveMaximum: 10, multipleOf: 2.5, examples: [5, 7.5, 'livre', null] },
      inicio: {
        oneOf: [
          { type: 'string', format: 'date' },
          { type: 'string', format: 'date-time' },
        ],
        examples: [
          '2026-12-08',
          '2028-02-29',
          '2026-12-08T10:00:00Z',
          '2026-12-08T10:00:00.5-03:00',
        ],
      },
      moeda: { const: 'BRL' },
      faixa: { const: { de: 1, ate: [2, 3] } },
      vazio: { type: ['null', 'boolean'], examples: [null, true] },
    },
    required: ['quantidade', 'inicio'],
  },
  estrutura: {
    type: 'object',
    anyOf: [{ required: ['codigo'] }, { required: ['modelo', 'fabricante'] }],
    oneOf: [{ required: ['codigo'] }, { required: ['reserva'] }, { required: ['antigo'] }],
    properties: {
      codigo: { type: 'string', minLength: 1, examples: ['C1'] },
      modelo: { type: 'string', examples: ['X'] },
      fabricante: true,
      antigo: false,
      reserva: { const: true },
      arvore: { $ref: '#/$defs/no' },
      pares: {
        type: 'array',
        minItems: 1,
        maxUniqueItems: 2,
        items: {
          oneOf: [{ required: ['a'] }, { required: ['b'] }],
          properties: {
            a: { type: 'integer', examples: [1] },
            b: { type: 'integer', examples: [1] },
          },
        },
      },
    },
    additionalProperties: { type: 'string', maxLength: 3, examples: ['ok'] },
    $defs: {
      no: {
        type: 'object',
        required: ['rotulo'],
        properties: {
          rotulo: { type: 'string', examples: ['r'] },
          filhos: { type: 'array', items: { $ref: '#/$defs/no' } },
        },
        additionalProperties: false,
      },
    },
  },
};

/* ------------------------------------- generator ------------------------------------- */

const SEMENTE = 20_261_208;
const POR_ESQUEMA = 500;

/** mulberry32: the same seed gives the same drafts on every machine. */
function criarSorteio(semente: number): () => number {
  let estado = semente;
  return () => {
    estado = (estado + 0x6d2b79f5) | 0;
    let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const ESTRANHOS: readonly unknown[] = [
  ...[
    null,
    true,
    false,
    0,
    -1,
    1.5,
    19.995,
    60,
    12.5,
    '',
    ' ',
    'x',
    'açãoção',
    '😀😀',
    'a b c d e',
  ],
  ...['BRL ', 'brl', '1', '2026-02-30', '08/12/2026', '2026-12-08T25:00:00Z', 'ftp://a.test/x'],
  ...['a.test/x', 'https://a.test/ç', 's3://b/y', 'roxo', 'filha', [], [1, 1], ['a', 'a'], {}],
  ...[
    { value: 1 },
    [{ value: 'x' }, { value: 'x' }],
    { ate: [2, 3], de: 1 },
    { ate: [3, 2], de: 1 },
  ],
  ...[[{ a: 1 }, { a: 1 }, { a: 1 }], [{ a: 1, b: 2 }], { rotulo: 'r', filhos: [{}] }],
];

/** Mostly follows the schema; `ruido` is the chance of something else (a fifth for a container). */
function gerar(sorteio: () => number, raiz: Objeto, no: unknown, ruido: number): unknown {
  const um = (lista: readonly unknown[]): unknown => lista[Math.floor(sorteio() * lista.length)];
  if (typeof no === 'boolean') return structuredClone(um(ESTRANHOS));
  const esquema = no as Objeto & { properties?: Objeto; required?: string[] };
  const exemplos = esquema.examples ?? esquema.enum;
  if (sorteio() < (Array.isArray(exemplos) ? ruido : ruido / 5)) {
    // Half of the time a value of the right type, or the checks of one type are rarely reached.
    const tipo = Array.isArray(exemplos) && sorteio() < 0.5 ? typeof exemplos[0] : null;
    return structuredClone(um(ESTRANHOS.filter((e) => tipo === null || typeof e === tipo)));
  }
  if (typeof esquema.$ref === 'string') {
    const nome = esquema.$ref.replace('#/$defs/', '');
    return gerar(sorteio, raiz, (raiz.$defs as Objeto)[nome], ruido);
  }
  if ('const' in esquema) return structuredClone(esquema.const);
  if (Array.isArray(exemplos)) return structuredClone(um(exemplos));
  if (esquema.type === 'array') {
    const tamanho = sorteio() < 0.75 ? 1 : Math.floor(sorteio() * 4);
    return Array.from({ length: tamanho }, () => gerar(sorteio, raiz, esquema.items, ruido));
  }
  if (esquema.properties) {
    const objeto: Objeto = {};
    for (const [nome, sub] of Object.entries(esquema.properties)) {
      const chance = esquema.required?.includes(nome) ? 1 - ruido / 5 : 0.3;
      if (sorteio() < chance) objeto[nome] = gerar(sorteio, raiz, sub, ruido);
    }
    if (sorteio() < ruido / 5) objeto[String(um(['sobra', 'toString']))] = um(['ok', 'longo', 1]);
    return objeto;
  }
  return um(['azul', 'porcelana', 7]);
}

describe('the interpreter finds the same errors as ajv 2019', () => {
  it('2,000 generated drafts, error sets compared', { timeout: 30_000 }, () => {
    const sorteio = criarSorteio(SEMENTE);
    const regrasVistas = new Set<string>();
    for (const [nome, esquema] of Object.entries(ESQUEMAS)) {
      // ajv checks the schema itself too: one that is not legal 2019-09 throws here.
      const validar = criarAjv().compile(esquema);
      let validos = 0;
      for (let i = 0; i < POR_ESQUEMA; i += 1) {
        const ruido = [0, 0, 0.1, 0.5][i % 4] ?? 0;
        const valores = gerar(sorteio, esquema, esquema, ruido) as Objeto;
        if (validar(valores)) validos += 1;
        const esperados = errosDoAjv(validar.errors);
        const onde = `semente ${SEMENTE}, ${nome} #${i}: ${JSON.stringify(valores)}`;
        expect([...errosNossos(esquema, valores)].sort(), onde).toEqual([...esperados].sort());
        for (const erro of esperados) regrasVistas.add(erro.split(' | ')[1] ?? '');
      }
      // Both sides must be exercised, in each schema.
      expect(validos, nome).toBeGreaterThan(POR_ESQUEMA * 0.1);
      expect(POR_ESQUEMA - validos, nome).toBeGreaterThan(POR_ESQUEMA * 0.1);
    }
    // Every rule ajv can express was broken at least once. The two others are warnings of ours.
    const soNossas: string[] = [
      REGRA_FICHA_AMAZON.minUniqueItems,
      REGRA_FICHA_AMAZON.enumDeprecated,
    ];
    const comparaveis = regraFichaAmazonSchema.options.filter((r) => !soNossas.includes(r));
    expect(comparaveis.filter((regra) => !regrasVistas.has(regra))).toEqual([]);
  });
});
