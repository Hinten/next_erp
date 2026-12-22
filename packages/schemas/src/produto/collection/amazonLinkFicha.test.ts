import { describe, expect, it } from 'vitest';
import { bytesArmazenadosFirestore } from '../../shared/bytesFirestore';
import {
  BYTES_VALOR_OPACO_AMAZON,
  FONTE_VALOR_FICHA_AMAZON,
  MAX_BYTES_CAMINHO_CAMPO_FIRESTORE,
  MAX_BYTES_FICHA_AMAZON,
  MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON,
  MAX_BYTES_TEXTO_JSON_FICHA_AMAZON,
  PAPEL_FICHA_AMAZON,
  bytesArmazenadosAmazon,
  cabecalhoFichaAmazonSchema,
  ehMapaFirestoreAmazon,
  fichaAmazonSchema,
  fichaFamiliaAmazonSchema,
  fichaSkuAmazonSchema,
  fonteValorFichaAmazonSchema,
  nomeAtributoFichaAmazonSchema,
  papelFichaAmazonSchema,
  textoJsonFichaAmazonSchema,
  valorFichaAmazonSchema,
} from './amazonLinkFicha';
import * as barrel from '../../index';

/** An invented class instance that holds a cycle, as an SDK document reference holds its client. */
class ReferenciaInventada {
  readonly cliente: { referencia?: ReferenciaInventada } = {};
  constructor() {
    this.cliente.referencia = this;
  }
}

/** Every fixture is invented: product types TIPO_TESTE / OUTRO_TIPO, theme TEMA_TESTE. */
const FICHA_SKU = {
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
};
const FICHA_FAMILIA = {
  papel: PAPEL_FICHA_AMAZON.familia,
  versao: 1,
  productType: 'TIPO_TESTE',
};
const VALOR = { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado };

/** UTF-8 bytes of a string, by the same measure the budgets use (a string stores its bytes + 1). */
const bytesDoTexto = (texto: string) => bytesArmazenadosFirestore(texto) - 1;

describe('ficha: the two papeis and their defaults', () => {
  it('a minimal sku ficha parses with its defaults', () => {
    expect(fichaSkuAmazonSchema.parse(FICHA_SKU)).toEqual({
      ...FICHA_SKU,
      skuProposto: null,
      valores: {},
    });
    expect(fichaAmazonSchema.parse(FICHA_SKU)).toEqual({
      ...FICHA_SKU,
      skuProposto: null,
      valores: {},
    });
  });

  it('a minimal family ficha parses with its defaults', () => {
    expect(fichaAmazonSchema.parse(FICHA_FAMILIA)).toEqual({
      ...FICHA_FAMILIA,
      skuPaiProposto: null,
      paiExistente: false,
      variationTheme: null,
      eixos: {},
      valores: {},
      modelo: {},
    });
  });

  it('NEAR-MISS: another papel, or none, is refused', () => {
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, papel: 'outro' }).success).toBe(false);
    expect(fichaAmazonSchema.safeParse({ versao: 1, productType: 'TIPO_TESTE' }).success).toBe(
      false,
    );
    expect(cabecalhoFichaAmazonSchema.safeParse({ ...FICHA_SKU, papel: 'outro' }).success).toBe(
      false,
    );
  });

  it('versao is an integer from 1 / 0 and 1.5 are refused', () => {
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, versao: 1 }).success).toBe(true);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, versao: 0 }).success).toBe(false);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, versao: 1.5 }).success).toBe(false);
  });

  it('unknown keys pass through at the ficha and at the entry', () => {
    const lido = fichaAmazonSchema.parse({
      ...FICHA_SKU,
      futuro: 1,
      valores: { item_name: { ...VALOR, extra: true } },
    });
    expect(lido).toMatchObject({ futuro: 1, valores: { item_name: { extra: true } } });
    expect(fichaAmazonSchema.parse({ ...FICHA_FAMILIA, futuro: 1 })).toMatchObject({ futuro: 1 });
  });
});

describe('ficha: a live parent keeps its SKU and its theme (one rule, two schemas)', () => {
  const COMPLETO = {
    ...FICHA_FAMILIA,
    paiExistente: true,
    skuPaiProposto: 'SKU-PAI',
    variationTheme: 'TEMA_TESTE',
  };

  it.each([
    ['fichaFamiliaAmazonSchema', fichaFamiliaAmazonSchema],
    ['fichaAmazonSchema', fichaAmazonSchema],
    ['cabecalhoFichaAmazonSchema', cabecalhoFichaAmazonSchema],
  ] as const)('%s: with both it passes / without either one it is refused', (_nome, esquema) => {
    expect(esquema.safeParse(COMPLETO).success).toBe(true);
    for (const falta of ['skuPaiProposto', 'variationTheme'] as const) {
      const r = esquema.safeParse({ ...COMPLETO, [falta]: null });
      expect(r.success, falta).toBe(false);
      expect(
        r.error?.issues.map((i) => i.path.join('.')),
        falta,
      ).toContain('paiExistente');
    }
    // A parent the person did not choose needs neither.
    expect(
      esquema.safeParse({ ...COMPLETO, paiExistente: false, skuPaiProposto: null }).success,
    ).toBe(true);
  });
});

describe('ficha: productType in Amazon’s grammar', () => {
  it('TIPO_TESTE passes / lower case or a trailing space is refused', () => {
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, productType: 'TIPO_TESTE' }).success).toBe(
      true,
    );
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, productType: 'OUTRO_TIPO' }).success).toBe(
      true,
    );
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, productType: 'tipo_teste' }).success).toBe(
      false,
    );
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, productType: 'TIPO_TESTE ' }).success).toBe(
      false,
    );
  });
});

describe('ficha: attribute names are Firestore map keys, nothing more', () => {
  // `a__b__` and `__a__b` hold the reserved pattern but not as the WHOLE name: they pass.
  it.each(['item_name', 'a.b', '__x', 'x__', 'a__b__', '__a__b'])('%s passes', (nome) => {
    expect(nomeAtributoFichaAmazonSchema.safeParse(nome).success).toBe(true);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, valores: { [nome]: VALOR } }).success).toBe(
      true,
    );
  });

  it.each([
    ['the empty name', ''],
    ['a reserved name', '__x__'],
    ['a reserved name holding a newline', '__a\nb__'],
  ])('NEAR-MISS: %s is refused', (_caso, nome) => {
    expect(nomeAtributoFichaAmazonSchema.safeParse(nome).success).toBe(false);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, valores: { [nome]: VALOR } }).success).toBe(
      false,
    );
  });

  it('★ bounded by Firestore’s 1,500-byte FIELD PATH, in UTF-8 bytes: 736 bytes pass / 737 are refused', () => {
    // The deepest path a key sits in is `ficha.valores.<key>.base.valor`; quoted, with every
    // byte escaped, the key weighs twice its bytes plus 2 there.
    expect(MAX_BYTES_CAMINHO_CAMPO_FIRESTORE).toBe(1_500);
    expect(MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON).toBe(736);
    const caminhoMaisFundo =
      'ficha.valores.'.length + 2 + 2 * MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON + '.base.valor'.length;
    expect(caminhoMaisFundo).toBeLessThanOrEqual(MAX_BYTES_CAMINHO_CAMPO_FIRESTORE);
    // NEAR-MISS: one byte more on the key and the deepest path is over the limit.
    expect(caminhoMaisFundo + 2).toBeGreaterThan(MAX_BYTES_CAMINHO_CAMPO_FIRESTORE);
    const noLimite = 'ç'.repeat(368);
    expect(noLimite.length).toBe(368);
    expect(bytesDoTexto(noLimite)).toBe(MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON);
    expect(nomeAtributoFichaAmazonSchema.safeParse(noLimite).success).toBe(true);
    const umAMais = `${noLimite}a`;
    expect(bytesDoTexto(umAMais)).toBe(MAX_BYTES_NOME_ATRIBUTO_FICHA_AMAZON + 1);
    expect(nomeAtributoFichaAmazonSchema.safeParse(umAMais).success).toBe(false);
    // NEAR-MISS: a key at Firestore's field-NAME limit would sit at a path over 1,500 bytes.
    expect(nomeAtributoFichaAmazonSchema.safeParse('a'.repeat(1_500)).success).toBe(false);
    // A family axis key has the same bound.
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, eixos: { [noLimite]: 'color' } }).success,
    ).toBe(true);
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, eixos: { [umAMais]: 'color' } }).success,
    ).toBe(false);
  });

  it('★ an own __proto__ key (from JSON.parse) is dropped, and Object.prototype is untouched', () => {
    const bruto: unknown = JSON.parse(
      '{"papel":"sku","versao":1,"productType":"TIPO_TESTE","valores":' +
        '{"__proto__":{"valor":"\\"x\\"","fonte":"editado"},"item_name":{"valor":"\\"Azul\\"","fonte":"editado"}}}',
    );
    const lido = fichaSkuAmazonSchema.parse(bruto);
    expect(Object.keys(lido.valores)).toEqual(['item_name']);
    expect(Object.getPrototypeOf(lido.valores)).toBe(Object.prototype);
    expect(Object.prototype).not.toHaveProperty('valor');
    expect(Object.prototype).not.toHaveProperty('fonte');
    // ÂNCORA: the stored object did hold that own key, so the drop above is real.
    const valores = (bruto as { valores: object }).valores;
    expect(Object.keys(valores)).toContain('__proto__');
  });
});

describe('ficha: a value is bounded text; the root does not judge JSON', () => {
  it.each(['"a"', 'não json', 'null', '{"a":1}'])('%s passes the root', (texto) => {
    expect(textoJsonFichaAmazonSchema.safeParse(texto).success).toBe(true);
  });

  it('NEAR-MISS: the empty text and a non-string are refused', () => {
    expect(textoJsonFichaAmazonSchema.safeParse('').success).toBe(false);
    expect(textoJsonFichaAmazonSchema.safeParse(1).success).toBe(false);
  });

  it('65,536 bytes pass / 65,537 are refused, counted in UTF-8 bytes', () => {
    const noLimite = 'ç'.repeat(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON / 2);
    expect(bytesDoTexto(noLimite)).toBe(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON);
    expect(textoJsonFichaAmazonSchema.safeParse(noLimite).success).toBe(true);
    const umAMais = `${noLimite}a`;
    expect(umAMais.length).toBeLessThan(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON);
    expect(textoJsonFichaAmazonSchema.safeParse(umAMais).success).toBe(false);
  });
});

describe('ficha: one entry', () => {
  it('★ valor: null passes / a missing valor key is refused', () => {
    expect(valorFichaAmazonSchema.safeParse({ ...VALOR, valor: null }).success).toBe(true);
    const { valor: _v, ...semValor } = VALOR;
    expect(valorFichaAmazonSchema.safeParse(semValor).success).toBe(false);
  });

  it('★ base absent reads null, and base { valor: null } stays distinct from base null', () => {
    expect(valorFichaAmazonSchema.parse(VALOR).base).toBeNull();
    expect(valorFichaAmazonSchema.parse({ ...VALOR, base: null }).base).toBeNull();
    const semValorAntes = valorFichaAmazonSchema.parse({ ...VALOR, base: { valor: null } });
    expect(semValorAntes.base).toEqual({ valor: null });
    expect(semValorAntes.base).not.toBeNull();
    expect(valorFichaAmazonSchema.parse({ ...VALOR, base: { valor: '"Verde"' } }).base).toEqual({
      valor: '"Verde"',
    });
    // An unknown key of the base is kept, as at the entry.
    expect(
      valorFichaAmazonSchema.parse({ ...VALOR, base: { valor: null, futuro: 1 } }).base,
    ).toEqual({ valor: null, futuro: 1 });
    // NEAR-MISS: a base must say its value, even when it is null.
    expect(valorFichaAmazonSchema.safeParse({ ...VALOR, base: {} }).success).toBe(false);
    expect(valorFichaAmazonSchema.safeParse({ ...VALOR, base: { valor: '' } }).success).toBe(false);
  });

  it('fonte amazon passes / Amazon (case) is refused', () => {
    expect(
      valorFichaAmazonSchema.safeParse({ ...VALOR, fonte: FONTE_VALOR_FICHA_AMAZON.amazon })
        .success,
    ).toBe(true);
    expect(valorFichaAmazonSchema.safeParse({ ...VALOR, fonte: 'Amazon' }).success).toBe(false);
  });

  it('a family modelo entry is { valor, fonte } with no base default / a missing valor is refused', () => {
    const lido = fichaFamiliaAmazonSchema.parse({ ...FICHA_FAMILIA, modelo: { cor: VALOR } });
    expect(lido.modelo.cor).toEqual(VALOR);
    // `valor: null` passes, and an unknown key of the entry is kept.
    const semValor = { ...VALOR, valor: null, futuro: 1 };
    expect(
      fichaFamiliaAmazonSchema.parse({ ...FICHA_FAMILIA, modelo: { cor: semValor } }).modelo.cor,
    ).toEqual(semValor);
    expect(
      fichaFamiliaAmazonSchema.safeParse({ ...FICHA_FAMILIA, modelo: { cor: { fonte: 'grupo' } } })
        .success,
    ).toBe(false);
  });
});

describe('ficha: the family axes', () => {
  it('a grupo id key passes / a path or a relative name is refused; so is an empty attribute', () => {
    expect(fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, eixos: { g1: 'color' } }).success).toBe(
      true,
    );
    for (const chave of ['a/b', '..', '.', '__g__']) {
      expect(
        fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, eixos: { [chave]: 'color' } }).success,
        chave,
      ).toBe(false);
    }
    expect(fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, eixos: { g1: '' } }).success).toBe(
      false,
    );
  });

  it('the theme is 1 to 200 units of text', () => {
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, variationTheme: 'TEMA_TESTE' }).success,
    ).toBe(true);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, variationTheme: '' }).success).toBe(
      false,
    );
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_FAMILIA, variationTheme: 'T'.repeat(201) }).success,
    ).toBe(false);
  });

  it('the proposed SKU is bounded text (the SKU rule is not here)', () => {
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, skuProposto: 'SKU-1' }).success).toBe(true);
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_SKU, skuProposto: 'S'.repeat(200) }).success,
    ).toBe(true);
    expect(fichaAmazonSchema.safeParse({ ...FICHA_SKU, skuProposto: '' }).success).toBe(false);
    expect(
      fichaAmazonSchema.safeParse({ ...FICHA_SKU, skuProposto: 'S'.repeat(201) }).success,
    ).toBe(false);
  });
});

/**
 * A `sku` ficha that weighs EXACTLY `alvo` bytes as Firestore sizes it, every default spelled out
 * (so the parsed output weighs the same), each text a JSON string of at most 64 KiB.
 */
function fichaSkuComBytes(alvo: number) {
  const valores: Record<string, { valor: string; fonte: string; base: null }> = {};
  const ficha = { ...FICHA_SKU, skuProposto: null, valores };
  // '"x"' is 3 bytes; each added 'x' adds one. A text that is not the last leaves 200 bytes, more
  // than one more entry's own weight, so the next entry always fits.
  const maxExtra = MAX_BYTES_TEXTO_JSON_FICHA_AMAZON - 3;
  for (let i = 0; i < 100; i += 1) {
    const entrada = { valor: '"x"', fonte: FONTE_VALOR_FICHA_AMAZON.editado, base: null };
    valores[`atributo_${String(i)}`] = entrada;
    const falta = alvo - bytesArmazenadosFirestore(ficha);
    if (falta < 0) throw new Error('fichaSkuComBytes: alvo pequeno demais');
    entrada.valor = JSON.stringify('x'.repeat(1 + (falta <= maxExtra ? falta : maxExtra - 200)));
    if (bytesArmazenadosFirestore(ficha) === alvo) return ficha;
  }
  throw new Error('fichaSkuComBytes: não chegou ao alvo');
}

describe('ficha: at most 512 KiB as Firestore sizes it', () => {
  it('★ exactly 512 KiB passes / one byte more is refused', () => {
    const noLimite = fichaSkuComBytes(MAX_BYTES_FICHA_AMAZON);
    expect(bytesArmazenadosFirestore(noLimite)).toBe(MAX_BYTES_FICHA_AMAZON);
    const lido = fichaAmazonSchema.parse(noLimite);
    expect(bytesArmazenadosFirestore(lido)).toBe(MAX_BYTES_FICHA_AMAZON);

    const umAMais = fichaSkuComBytes(MAX_BYTES_FICHA_AMAZON + 1);
    const r = fichaAmazonSchema.safeParse(umAMais);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toEqual(['ficha acima de 512 KiB']);
  });

  it('the cap is 512 KiB', () => {
    expect(MAX_BYTES_FICHA_AMAZON).toBe(512 * 1024);
    expect(MAX_BYTES_TEXTO_JSON_FICHA_AMAZON).toBe(64 * 1024);
  });
});

describe('★ an object that is neither a map nor an array is sized as opaque, never walked', () => {
  it('a class instance holding a cycle weighs the fixed figure, and the ficha schema keeps it', () => {
    const referencia = new ReferenciaInventada();
    // ANCHOR: the cycle is real, so the plain walk never ends on it.
    expect(() => bytesArmazenadosFirestore(referencia)).toThrow(RangeError);
    expect(bytesArmazenadosAmazon(referencia)).toBe(BYTES_VALOR_OPACO_AMAZON);
    expect(bytesArmazenadosAmazon(new Date(0))).toBe(BYTES_VALOR_OPACO_AMAZON);
    expect(BYTES_VALOR_OPACO_AMAZON).toBe(6 * 1024);
    const lido = fichaAmazonSchema.parse({
      ...FICHA_SKU,
      quem: referencia,
      valores: { item_name: { ...VALOR, ref: referencia } },
    });
    expect(lido.quem).toBe(referencia);
  });

  it('NEAR-MISS: a map (either prototype), an array and bytes are still sized as Firestore does', () => {
    const semPrototipo: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    semPrototipo.b = null;
    const valor = { a: [1, 'x', { b: true }], c: semPrototipo, d: new Uint8Array(5) };
    expect(bytesArmazenadosAmazon(valor)).toBe(bytesArmazenadosFirestore(valor));
    expect(bytesArmazenadosAmazon(new Uint8Array(5))).toBe(5);
    expect([{}, semPrototipo].map(ehMapaFirestoreAmazon)).toEqual([true, true]);
    expect(
      [[], new Date(0), new ReferenciaInventada(), null, 'x', 1].map(ehMapaFirestoreAmazon),
    ).toEqual([false, false, false, false, false, false]);
  });
});

/** Do a companion constant's values equal the enum's options, both ways? */
function mesmoConjunto(constante: Record<string, string>, opcoes: readonly string[]): boolean {
  const valores = Object.values(constante);
  return (
    valores.length === opcoes.length &&
    valores.every((v) => opcoes.includes(v)) &&
    opcoes.every((o) => valores.includes(o))
  );
}

describe('ficha: the closed vocabularies and their prefer-schema-enum companions', () => {
  it('PAPEL_FICHA_AMAZON and FONTE_VALOR_FICHA_AMAZON equal their enums, both ways', () => {
    expect(papelFichaAmazonSchema.options).toEqual(['familia', 'sku']);
    expect(mesmoConjunto(PAPEL_FICHA_AMAZON, papelFichaAmazonSchema.options)).toBe(true);
    expect(fonteValorFichaAmazonSchema.options).toEqual([
      'modelo',
      'grupo',
      'produto',
      'editado',
      'amazon',
    ]);
    expect(mesmoConjunto(FONTE_VALOR_FICHA_AMAZON, fonteValorFichaAmazonSchema.options)).toBe(true);
  });

  it('NEAR-MISS: a constant missing an option, or with an extra one, fails the same comparison', () => {
    const { sku: _s, ...semSku } = PAPEL_FICHA_AMAZON;
    expect(mesmoConjunto(semSku, papelFichaAmazonSchema.options)).toBe(false);
    expect(
      mesmoConjunto(
        { ...FONTE_VALOR_FICHA_AMAZON, outra: 'outra' },
        fonteValorFichaAmazonSchema.options,
      ),
    ).toBe(false);
  });

  it('is exported from the package barrel', () => {
    expect(barrel.fichaAmazonSchema).toBe(fichaAmazonSchema);
    expect(barrel.PAPEL_FICHA_AMAZON).toBe(PAPEL_FICHA_AMAZON);
  });
});
