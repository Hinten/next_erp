import { describe, expect, it } from 'vitest';
import { bytesArmazenadosFirestore } from '../../shared/bytesFirestore';
import { ESTADO_ENVIO_ANUNCIO_AMAZON } from './amazonLink';
import {
  CLASSE_DOC_AMAZON,
  MOTIVO_DOC_AMAZON_ILEGIVEL,
  PREFIXO_ID_FAMILIA_AMAZON,
  PREFIXO_ID_RASCUNHO_AMAZON,
  classeDocAmazonSchema,
  classificarDocAmazon,
  docFamiliaAmazon,
  docRascunhoAmazon,
  docSemSkuAmazonSchema,
  idFamiliaAmazon,
  idRascunhoAmazon,
  lerFichaAmazon,
  lerPublicacaoAmazon,
  motivoDocAmazonIlegivelSchema,
  type LeituraDocAmazon,
} from './amazonLinkDocs';
import {
  FONTE_VALOR_FICHA_AMAZON,
  MAX_BYTES_FICHA_AMAZON,
  MAX_BYTES_TEXTO_JSON_FICHA_AMAZON,
  PAPEL_FICHA_AMAZON,
  type FichaFamiliaAmazon,
  type FichaSkuAmazon,
  fichaFamiliaAmazonSchema,
  fichaSkuAmazonSchema,
} from './amazonLinkFicha';
import * as barrel from '../../index';

/** An invented class instance that holds a cycle, as an SDK document reference holds its client. */
class ReferenciaInventada {
  readonly cliente: { referencia?: ReferenciaInventada } = {};
  constructor() {
    this.cliente.referencia = this;
  }
}

/** Every fixture is invented: conta c1, SKU-1, product type TIPO_TESTE, theme TEMA_TESTE. */
const REF_C1 = 'documents/integracao/c1';
const AZUL = { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado };
const FICHA_SKU = {
  papel: PAPEL_FICHA_AMAZON.sku,
  versao: 1,
  productType: 'TIPO_TESTE',
  skuProposto: 'SKU-1',
  valores: { item_name: AZUL },
};
const FICHA_FAMILIA = {
  papel: PAPEL_FICHA_AMAZON.familia,
  versao: 1,
  productType: 'TIPO_TESTE',
  variationTheme: 'TEMA_TESTE',
  eixos: { g1: 'color' },
  valores: { item_name: AZUL },
  modelo: { color: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.grupo } },
};
const RASCUNHO = {
  contaAmazonOuterRef: REF_C1,
  name: 'Produto teste',
  sku: null,
  ficha: FICHA_SKU,
};
const FAMILIA = { ...RASCUNHO, ficha: FICHA_FAMILIA };
const LINK = { contaAmazonOuterRef: REF_C1, name: 'Produto teste', sku: 'SKU-1' };
const ENVIO = {
  estado: ESTADO_ENVIO_ANUNCIO_AMAZON.enviando,
  execucaoId: 'exec-1',
  versao: 1,
  emMs: 1_800_000_000_000,
};

const classe = (r: LeituraDocAmazon) => r.classe;

describe('★ the two fixed ids', () => {
  it('familia-<contaId> and rascunho-<contaId>; a 128-character conta id passes', () => {
    expect(idFamiliaAmazon('c1')).toBe('familia-c1');
    expect(idRascunhoAmazon('c1')).toBe('rascunho-c1');
    expect(PREFIXO_ID_FAMILIA_AMAZON).toBe('familia-');
    expect(PREFIXO_ID_RASCUNHO_AMAZON).toBe('rascunho-');
    const longa = 'c'.repeat(128);
    expect(idFamiliaAmazon(longa)).toBe(`familia-${longa}`);
    expect(idRascunhoAmazon(longa)).toBe(`rascunho-${longa}`);
    // NEAR-MISS: the conta id is kept as given (no case fold).
    expect(idFamiliaAmazon('C1')).toBe('familia-C1');
  });

  it.each([
    ['the empty id', ''],
    ['a path', 'a/b'],
    ['a space', 'c 1'],
    ['129 characters', 'c'.repeat(129)],
  ])('NEAR-MISS: %s throws RangeError', (_caso, contaId) => {
    expect(() => idFamiliaAmazon(contaId)).toThrow(RangeError);
    expect(() => idRascunhoAmazon(contaId)).toThrow(RangeError);
  });
});

describe('★ the classifier: a link first, whatever its id', () => {
  it('a doc with a SKU is a link under any id, a fixed one included', () => {
    for (const id of ['a'.repeat(64), 'familia-c1', 'rascunho-c1', 'qualquer']) {
      expect(classe(classificarDocAmazon(id, LINK)), id).toBe(CLASSE_DOC_AMAZON.vinculo);
      expect(classe(classificarDocAmazon(id, { ...FAMILIA, sku: 'SKU-1' })), id).toBe(
        CLASSE_DOC_AMAZON.vinculo,
      );
    }
  });

  it('NEAR-MISS: the same family doc with sku null is a family doc', () => {
    expect(classificarDocAmazon('familia-c1', FAMILIA)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.familia,
      contaId: 'c1',
    });
  });

  it('a doc with no SKU at another id is outro: an old id, or a 64-hex one', () => {
    expect(classificarDocAmazon('docAntigo1', RASCUNHO)).toEqual({
      classe: CLASSE_DOC_AMAZON.outro,
    });
    expect(classificarDocAmazon('f'.repeat(64), { ...LINK, sku: null })).toEqual({
      classe: CLASSE_DOC_AMAZON.outro,
    });
    expect(classificarDocAmazon('f'.repeat(64), null)).toEqual({ classe: CLASSE_DOC_AMAZON.outro });
    // NEAR-MISS: a prefix that is not at the start of the id is no prefix.
    for (const id of ['x-familia-c1', 'xrascunho-c1']) {
      expect(classificarDocAmazon(id, FAMILIA), id).toEqual({ classe: CLASSE_DOC_AMAZON.outro });
    }
  });
});

describe('the classifier: the fixed ids, by exact bytes', () => {
  it('familia-c1 with conta c1 and a family ficha is a family doc, in both stored ref forms', () => {
    for (const ref of [REF_C1, 'integracao/c1']) {
      const r = classificarDocAmazon('familia-c1', { ...FAMILIA, contaAmazonOuterRef: ref });
      expect(r, ref).toMatchObject({ classe: CLASSE_DOC_AMAZON.familia, contaId: 'c1' });
    }
  });

  it('NEAR-MISS: no case fold, on the suffix nor on the prefix', () => {
    expect(classificarDocAmazon('familia-C1', FAMILIA)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      papel: CLASSE_DOC_AMAZON.familia,
      contaId: 'C1',
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente,
    });
    expect(classificarDocAmazon('Familia-c1', FAMILIA)).toEqual({
      classe: CLASSE_DOC_AMAZON.outro,
    });
    expect(classificarDocAmazon('Rascunho-c1', RASCUNHO)).toEqual({
      classe: CLASSE_DOC_AMAZON.outro,
    });
  });

  it('rascunho-c1 with a sku ficha is a draft / with a family ficha it is papel-diferente', () => {
    expect(classificarDocAmazon('rascunho-c1', RASCUNHO)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.rascunho,
      contaId: 'c1',
    });
    expect(classificarDocAmazon('rascunho-c1', FAMILIA)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      papel: CLASSE_DOC_AMAZON.rascunho,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.papelDiferente,
    });
    expect(classificarDocAmazon('familia-c1', RASCUNHO)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      papel: CLASSE_DOC_AMAZON.familia,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.papelDiferente,
    });
  });

  it('nao-objeto: an array is not a map, both maps ausente / {} passes that step (conta-diferente)', () => {
    expect(classificarDocAmazon('familia-c1', [FAMILIA])).toEqual({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      papel: CLASSE_DOC_AMAZON.familia,
      contaId: 'c1',
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.naoObjeto,
      ficha: { tipo: 'ausente' },
      publicacao: { tipo: 'ausente' },
    });
    for (const dados of [null, 'x', 1, new Date(0)]) {
      expect(classificarDocAmazon('rascunho-c1', dados), String(dados)).toMatchObject({
        motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.naoObjeto,
      });
    }
    // nao-objeto is checked before the id's suffix.
    expect(classificarDocAmazon('familia-', null)).toMatchObject({
      contaId: null,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.naoObjeto,
    });
    expect(classificarDocAmazon('familia-c1', {})).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente,
    });
  });

  it('conta-invalida: an empty or bad suffix, contaId null / familia-c1 passes that step', () => {
    for (const id of ['familia-', 'familia-c 1', `familia-${'c'.repeat(129)}`]) {
      expect(classificarDocAmazon(id, FAMILIA), id).toMatchObject({
        classe: CLASSE_DOC_AMAZON.ilegivel,
        contaId: null,
        motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaInvalida,
      });
    }
    expect(classe(classificarDocAmazon('familia-c1', FAMILIA))).toBe(CLASSE_DOC_AMAZON.familia);
  });

  it('conta-diferente: another conta, or none / the same conta passes', () => {
    for (const ref of ['documents/integracao/c2', null, 'produtos/c1']) {
      expect(
        classificarDocAmazon('rascunho-c1', { ...RASCUNHO, contaAmazonOuterRef: ref }),
        String(ref),
      ).toMatchObject({ motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente, contaId: 'c1' });
    }
    const { contaAmazonOuterRef: _c, ...semConta } = RASCUNHO;
    expect(classificarDocAmazon('rascunho-c1', semConta)).toMatchObject({
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente,
    });
  });

  it('sku-inesperado: a sku that is neither null nor a SKU the backends count / null or absent passes that step', () => {
    for (const sku of ['', 123, false, ['SKU-1'], {}]) {
      expect(
        classificarDocAmazon('rascunho-c1', { ...RASCUNHO, sku }),
        JSON.stringify(sku),
      ).toEqual({
        classe: CLASSE_DOC_AMAZON.ilegivel,
        papel: CLASSE_DOC_AMAZON.rascunho,
        contaId: 'c1',
        motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.skuInesperado,
        ficha: lerFichaAmazon(FICHA_SKU),
        publicacao: { tipo: 'ausente' },
      });
      expect(
        classificarDocAmazon('familia-c1', { ...FAMILIA, sku }),
        JSON.stringify(sku),
      ).toMatchObject({ motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.skuInesperado });
    }
    const { sku: _s, ...semSku } = RASCUNHO;
    expect(classe(classificarDocAmazon('rascunho-c1', semSku))).toBe(CLASSE_DOC_AMAZON.rascunho);
    expect(classe(classificarDocAmazon('rascunho-c1', RASCUNHO))).toBe(CLASSE_DOC_AMAZON.rascunho);
    // A SKU the backends count, a blank one included, makes the doc a link (step 1).
    expect(classe(classificarDocAmazon('rascunho-c1', { ...RASCUNHO, sku: ' ' }))).toBe(
      CLASSE_DOC_AMAZON.vinculo,
    );
    // Another conta is checked first.
    expect(
      classificarDocAmazon('rascunho-c1', {
        ...RASCUNHO,
        sku: '',
        contaAmazonOuterRef: 'documents/integracao/c2',
      }),
    ).toMatchObject({ motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente });
  });

  it('sem-ficha: ficha null or absent / ficha {} is ficha-invalida', () => {
    const { ficha: _f, ...semFicha } = RASCUNHO;
    for (const dados of [{ ...RASCUNHO, ficha: null }, semFicha]) {
      expect(classificarDocAmazon('rascunho-c1', dados)).toMatchObject({
        classe: CLASSE_DOC_AMAZON.ilegivel,
        motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.semFicha,
        ficha: { tipo: 'ausente' },
      });
    }
    expect(classificarDocAmazon('rascunho-c1', { ...RASCUNHO, ficha: {} })).toMatchObject({
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.fichaInvalida,
      ficha: { tipo: 'invalida' },
    });
  });
});

describe('★ a stored ficha is read entry by entry', () => {
  it('one bad attribute is one invalida entry; the draft still reads, with every stored key', () => {
    const ficha = {
      ...FICHA_SKU,
      valores: {
        item_name: AZUL,
        color: { valor: '"Azul"', fonte: 'Amazon' },
        size: { ...AZUL, base: { valor: null } },
      },
    };
    const r = classificarDocAmazon('rascunho-c1', { ...RASCUNHO, ficha });
    expect(r.classe).toBe(CLASSE_DOC_AMAZON.rascunho);
    if (r.classe !== CLASSE_DOC_AMAZON.rascunho) return;
    expect(r.ficha.valores).toEqual([
      { atributo: 'item_name', tipo: 'valida', valor: { ...AZUL, base: null }, bruto: AZUL },
      {
        atributo: 'color',
        tipo: 'invalida',
        bruto: { valor: '"Azul"', fonte: 'Amazon' },
        campos: ['fonte'],
      },
      {
        atributo: 'size',
        tipo: 'valida',
        valor: { ...AZUL, base: { valor: null } },
        bruto: { ...AZUL, base: { valor: null } },
      },
    ]);
  });

  it('NEAR-MISS: a bad HEADER makes the whole ficha invalida, with its fields', () => {
    const { papel: _p, ...semPapel } = FICHA_SKU;
    expect(lerFichaAmazon(semPapel)).toEqual({ tipo: 'invalida', campos: ['papel'] });
    expect(lerFichaAmazon({ ...FICHA_SKU, versao: 0 })).toEqual({
      tipo: 'invalida',
      campos: ['versao'],
    });
    expect(
      classificarDocAmazon('rascunho-c1', { ...RASCUNHO, ficha: { ...FICHA_SKU, versao: 0 } }),
    ).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.fichaInvalida,
    });
    expect(lerFichaAmazon({ ...FICHA_FAMILIA, eixos: { 'a/b': 'color' } }).tipo).toBe('invalida');
    // A field that fails two checks (reserved AND too long) is named once.
    expect(lerFichaAmazon({ ...FICHA_FAMILIA, eixos: { g1: `__${'x'.repeat(800)}__` } })).toEqual({
      tipo: 'invalida',
      campos: ['eixos.g1'],
    });
    expect(lerFichaAmazon({ ...FICHA_FAMILIA, paiExistente: true, skuPaiProposto: null })).toEqual({
      tipo: 'invalida',
      campos: ['paiExistente'],
    });
  });

  it('a reserved key is one invalida entry with no field to blame', () => {
    const r = lerFichaAmazon({ ...FICHA_SKU, valores: { __x__: AZUL, item_name: AZUL } });
    expect(r.tipo).toBe('lida');
    if (r.tipo !== 'lida') return;
    expect(r.valores.map((e) => [e.atributo, e.tipo])).toEqual([
      ['__x__', 'invalida'],
      ['item_name', 'valida'],
    ]);
    expect(r.valores[0]).toMatchObject({ campos: [], bruto: AZUL });
  });

  it('an own __proto__ key (from JSON.parse) is REPORTED here, never dropped in silence', () => {
    const ficha: unknown = JSON.parse(
      '{"papel":"sku","versao":1,"productType":"TIPO_TESTE","valores":' +
        '{"__proto__":{"valor":"\\"x\\"","fonte":"editado"},"item_name":{"valor":"\\"Azul\\"","fonte":"editado"}}}',
    );
    const r = lerFichaAmazon(ficha);
    expect(r.tipo).toBe('lida');
    if (r.tipo !== 'lida') return;
    expect(r.valores.map((e) => [e.atributo, e.tipo])).toEqual([
      ['__proto__', 'invalida'],
      ['item_name', 'valida'],
    ]);
    expect(Object.prototype).not.toHaveProperty('valor');
  });

  it('a value that is not a map is one invalida entry with no field to blame', () => {
    const r = lerFichaAmazon({ ...FICHA_SKU, valores: { item_name: '"Azul"', color: AZUL } });
    expect(r.tipo).toBe('lida');
    if (r.tipo !== 'lida') return;
    expect(r.valores[0]).toEqual({
      atributo: 'item_name',
      tipo: 'invalida',
      bruto: '"Azul"',
      campos: [],
    });
    expect(r.valores[1]?.tipo).toBe('valida');
  });

  it('valores (or a family modelo) that is not a map ⇒ ficha invalida naming it', () => {
    expect(lerFichaAmazon({ ...FICHA_SKU, valores: [] })).toEqual({
      tipo: 'invalida',
      campos: ['valores'],
    });
    expect(lerFichaAmazon({ ...FICHA_SKU, valores: null })).toEqual({
      tipo: 'invalida',
      campos: ['valores'],
    });
    expect(lerFichaAmazon({ ...FICHA_FAMILIA, modelo: 'x' })).toEqual({
      tipo: 'invalida',
      campos: ['modelo'],
    });
    expect(lerFichaAmazon({ ...FICHA_FAMILIA, valores: 1, modelo: [] })).toEqual({
      tipo: 'invalida',
      campos: ['valores', 'modelo'],
    });
    // NEAR-MISS: absent maps read as empty ones.
    const { valores: _v, modelo: _m, ...semMapas } = FICHA_FAMILIA;
    expect(lerFichaAmazon(semMapas)).toMatchObject({ tipo: 'lida', valores: [], modelo: [] });
  });

  it('a family’s bad modelo entry is reported in modelo, never in valores', () => {
    const r = lerFichaAmazon({
      ...FICHA_FAMILIA,
      modelo: { color: { fonte: FONTE_VALOR_FICHA_AMAZON.grupo }, size: AZUL },
    });
    expect(r.tipo).toBe('lida');
    if (r.tipo !== 'lida' || !('modelo' in r)) throw new Error('esperava uma ficha de família');
    expect(r.valores.map((e) => e.tipo)).toEqual(['valida']);
    expect(r.modelo).toEqual([
      {
        atributo: 'color',
        tipo: 'invalida',
        bruto: { fonte: FONTE_VALOR_FICHA_AMAZON.grupo },
        campos: ['valor'],
      },
      { atributo: 'size', tipo: 'valida', valor: AZUL, bruto: AZUL },
    ]);
  });

  it('the header keeps unknown keys and never carries valores or modelo', () => {
    const r = lerFichaAmazon({ ...FICHA_FAMILIA, futuro: 1 });
    expect(r.tipo).toBe('lida');
    if (r.tipo !== 'lida') return;
    expect(r.cabecalho).toMatchObject({ futuro: 1, variationTheme: 'TEMA_TESTE' });
    expect('valores' in r.cabecalho).toBe(false);
    expect('modelo' in r.cabecalho).toBe(false);
  });

  it('a sku ficha keeps a stray modelo key in its header, so a writer carries it back as it was', () => {
    for (const modelo of ['x', { color: AZUL }]) {
      const r = lerFichaAmazon({ ...FICHA_SKU, modelo });
      expect(r, JSON.stringify(modelo)).toMatchObject({ tipo: 'lida', cabecalho: { modelo } });
      expect('modelo' in r).toBe(false);
    }
  });
});

/**
 * A raw `sku` ficha that weighs EXACTLY `alvo` bytes as Firestore sizes it, each text a JSON string
 * of at most 64 KiB.
 */
function fichaComBytes(alvo: number) {
  const valores: Record<string, { valor: string; fonte: string }> = {};
  const ficha = { ...FICHA_SKU, valores };
  const maxExtra = MAX_BYTES_TEXTO_JSON_FICHA_AMAZON - 3;
  for (let i = 0; i < 100; i += 1) {
    const entrada = { valor: '"x"', fonte: FONTE_VALOR_FICHA_AMAZON.editado };
    valores[`atributo_${String(i)}`] = entrada;
    const falta = alvo - bytesArmazenadosFirestore(ficha);
    if (falta < 0) throw new Error('fichaComBytes: alvo pequeno demais');
    entrada.valor = JSON.stringify('x'.repeat(1 + (falta <= maxExtra ? falta : maxExtra - 200)));
    if (bytesArmazenadosFirestore(ficha) === alvo) return ficha;
  }
  throw new Error('fichaComBytes: não chegou ao alvo');
}

describe('lerFichaAmazon alone', () => {
  it('exactly 512 KiB reads / one byte more is invalida as a whole', () => {
    const noLimite = fichaComBytes(MAX_BYTES_FICHA_AMAZON);
    expect(bytesArmazenadosFirestore(noLimite)).toBe(MAX_BYTES_FICHA_AMAZON);
    expect(lerFichaAmazon(noLimite).tipo).toBe('lida');
    const umAMais = fichaComBytes(MAX_BYTES_FICHA_AMAZON + 1);
    expect(lerFichaAmazon(umAMais)).toEqual({ tipo: 'invalida', campos: [] });
  });

  it('null and undefined are ausente / anything else that is not a map is invalida', () => {
    expect(lerFichaAmazon(null)).toEqual({ tipo: 'ausente' });
    expect(lerFichaAmazon(undefined)).toEqual({ tipo: 'ausente' });
    for (const bruto of ['x', 0, false, [], [FICHA_SKU], new Date(0)]) {
      expect(lerFichaAmazon(bruto), String(bruto)).toEqual({ tipo: 'invalida', campos: [] });
    }
  });

  it('⛔ never throws, with any field of either ficha replaced by a bad value', () => {
    const ruins: unknown[] = [
      null,
      undefined,
      0,
      '',
      [],
      {},
      'x',
      true,
      new Date(0),
      [[]],
      new ReferenciaInventada(),
    ];
    for (const ficha of [FICHA_SKU, FICHA_FAMILIA] as Record<string, unknown>[]) {
      for (const campo of Object.keys(ficha)) {
        for (const v of ruins) {
          expect(() => lerFichaAmazon({ ...ficha, [campo]: v })).not.toThrow();
          expect(() =>
            classificarDocAmazon('familia-c1', { ...FAMILIA, ficha: { ...ficha, [campo]: v } }),
          ).not.toThrow();
        }
      }
    }
    for (const v of ruins) {
      expect(() => classificarDocAmazon('rascunho-c1', v)).not.toThrow();
      expect(() => lerPublicacaoAmazon(v)).not.toThrow();
    }
  });
});

describe('lerPublicacaoAmazon', () => {
  it('null and undefined are ausente; a valid map is lida with its defaults', () => {
    expect(lerPublicacaoAmazon(null)).toEqual({ tipo: 'ausente' });
    expect(lerPublicacaoAmazon(undefined)).toEqual({ tipo: 'ausente' });
    expect(lerPublicacaoAmazon({ envio: ENVIO })).toMatchObject({
      tipo: 'lida',
      publicacao: { envio: { ...ENVIO, submissionId: null }, problemas: [], pausa: null },
    });
  });

  it('NEAR-MISS: a bad field is invalida with its path; a non-map is invalida with none', () => {
    expect(lerPublicacaoAmazon({ versaoEnviada: 0 })).toEqual({
      tipo: 'invalida',
      campos: ['versaoEnviada'],
    });
    expect(lerPublicacaoAmazon({ envio: { ...ENVIO, submissionId: 's1' } })).toEqual({
      tipo: 'invalida',
      campos: ['envio.submissionId'],
    });
    expect(lerPublicacaoAmazon('x')).toEqual({ tipo: 'invalida', campos: [] });
  });

  it('NEAR-MISS: a Date or a class instance is not a map ⇒ invalida, never lida with no lock', () => {
    for (const bruto of [new Date(0), new ReferenciaInventada()]) {
      expect(lerPublicacaoAmazon(bruto)).toEqual({ tipo: 'invalida', campos: [] });
    }
    expect(
      classificarDocAmazon('rascunho-c1', { ...RASCUNHO, publicacao: new Date(0) }),
    ).toMatchObject({
      classe: CLASSE_DOC_AMAZON.rascunho,
      publicacao: { tipo: 'invalida', campos: [] },
    });
    // A map with no prototype is still a map.
    const semPrototipo: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    semPrototipo.envio = ENVIO;
    expect(lerPublicacaoAmazon(semPrototipo)).toMatchObject({
      tipo: 'lida',
      publicacao: { envio: ENVIO },
    });
  });
});

describe('⛔ an SDK object or any class instance is never walked: every reader stays total', () => {
  const referencia = new ReferenciaInventada();
  const ficha = {
    ...FICHA_SKU,
    quem: referencia,
    valores: { item_name: { ...AZUL, ref: referencia }, color: referencia },
  };

  it('in an entry, as an entry and in the header: the ficha reads, and keeps each one', () => {
    const r = lerFichaAmazon(ficha);
    expect(r).toMatchObject({ tipo: 'lida', cabecalho: { quem: referencia } });
    if (r.tipo !== 'lida') return;
    const [comRef, ref] = r.valores;
    expect(comRef).toMatchObject({ atributo: 'item_name', tipo: 'valida' });
    expect((comRef?.bruto as { ref?: unknown }).ref).toBe(referencia);
    expect(ref).toMatchObject({ atributo: 'color', tipo: 'invalida' });
    expect(ref?.bruto).toBe(referencia);
  });

  it('in publicacao, and through the classifier at every kind of id', () => {
    expect(lerPublicacaoAmazon({ envio: ENVIO, quem: referencia })).toMatchObject({
      tipo: 'lida',
      publicacao: { quem: referencia },
    });
    const publicacao = { quem: referencia };
    expect(classe(classificarDocAmazon('a'.repeat(64), { ...LINK, ficha, publicacao }))).toBe(
      CLASSE_DOC_AMAZON.vinculo,
    );
    expect(classe(classificarDocAmazon('rascunho-c1', { ...RASCUNHO, ficha, publicacao }))).toBe(
      CLASSE_DOC_AMAZON.rascunho,
    );
    expect(
      classificarDocAmazon('familia-c1', {
        ...FAMILIA,
        ficha: { ...FICHA_FAMILIA, quem: referencia },
        publicacao,
      }),
    ).toMatchObject({ classe: CLASSE_DOC_AMAZON.familia, publicacao: { tipo: 'lida' } });
  });

  it('a builder given one keeps it, and its doc classifies as its own kind', () => {
    const rascunho = docRascunhoAmazon({
      contaId: 'c1',
      nome: 'Produto teste',
      ficha: { ...fichaSkuAmazonSchema.parse(FICHA_SKU), quem: referencia },
    });
    expect(rascunho.dados.ficha.quem).toBe(referencia);
    expect(classe(classificarDocAmazon(rascunho.id, rascunho.dados))).toBe(
      CLASSE_DOC_AMAZON.rascunho,
    );
  });
});

describe('★ every class but outro carries a read of BOTH maps', () => {
  it('a link with a valid ficha returns it lida, and its publicacao too', () => {
    const r = classificarDocAmazon('a'.repeat(64), {
      ...LINK,
      ficha: FICHA_SKU,
      publicacao: { versaoEnviada: 1 },
    });
    expect(r).toMatchObject({
      classe: CLASSE_DOC_AMAZON.vinculo,
      ficha: { tipo: 'lida', cabecalho: { papel: PAPEL_FICHA_AMAZON.sku } },
      publicacao: { tipo: 'lida', publicacao: { versaoEnviada: 1 } },
    });
  });

  it('NEAR-MISS: a link whose publicacao is invalid is still a link, its ficha intact', () => {
    const r = classificarDocAmazon('a'.repeat(64), {
      ...LINK,
      ficha: FICHA_SKU,
      publicacao: { verificadoEmMs: -1 },
    });
    expect(r).toMatchObject({
      classe: CLASSE_DOC_AMAZON.vinculo,
      ficha: { tipo: 'lida' },
      publicacao: { tipo: 'invalida', campos: ['verificadoEmMs'] },
    });
    // A step-9 link (no maps) reads both as ausente.
    expect(classificarDocAmazon('a'.repeat(64), LINK)).toEqual({
      classe: CLASSE_DOC_AMAZON.vinculo,
      ficha: { tipo: 'ausente' },
      publicacao: { tipo: 'ausente' },
    });
  });

  it('a family doc with a send lock returns its publicacao lida / with none, ausente', () => {
    expect(
      classificarDocAmazon('familia-c1', { ...FAMILIA, publicacao: { envio: ENVIO } }),
    ).toMatchObject({
      classe: CLASSE_DOC_AMAZON.familia,
      publicacao: { tipo: 'lida', publicacao: { envio: ENVIO } },
    });
    expect(classificarDocAmazon('familia-c1', FAMILIA)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.familia,
      publicacao: { tipo: 'ausente' },
    });
  });

  it('an ilegivel doc still returns both reads, so a discard can see the lock', () => {
    expect(
      classificarDocAmazon('familia-c1', {
        ...FAMILIA,
        contaAmazonOuterRef: 'documents/integracao/c2',
        publicacao: { envio: ENVIO },
      }),
    ).toMatchObject({
      classe: CLASSE_DOC_AMAZON.ilegivel,
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaDiferente,
      ficha: { tipo: 'lida' },
      publicacao: { tipo: 'lida', publicacao: { envio: ENVIO } },
    });
    expect(
      classificarDocAmazon('rascunho-', { ...RASCUNHO, publicacao: { envio: ENVIO } }),
    ).toMatchObject({
      motivo: MOTIVO_DOC_AMAZON_ILEGIVEL.contaInvalida,
      publicacao: { tipo: 'lida' },
    });
  });
});

describe('★ the builders of a new draft and a new family doc', () => {
  const fichaSku: FichaSkuAmazon = fichaSkuAmazonSchema.parse(FICHA_SKU);
  const fichaFamilia: FichaFamiliaAmazon = fichaFamiliaAmazonSchema.parse(FICHA_FAMILIA);

  it('what each builder returns classifies as its own kind, with no pointer and no publicacao', () => {
    const rascunho = docRascunhoAmazon({ contaId: 'c1', nome: 'Produto teste', ficha: fichaSku });
    expect(rascunho.id).toBe('rascunho-c1');
    expect(rascunho.dados).toMatchObject({
      contaAmazonOuterRef: REF_C1,
      name: 'Produto teste',
      sku: null,
      ficha: fichaSku,
    });
    expect(classificarDocAmazon(rascunho.id, rascunho.dados)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.rascunho,
      contaId: 'c1',
    });

    const familia = docFamiliaAmazon({ contaId: 'c1', nome: 'Produto teste', ficha: fichaFamilia });
    expect(familia.id).toBe('familia-c1');
    expect(classificarDocAmazon(familia.id, familia.dados)).toMatchObject({
      classe: CLASSE_DOC_AMAZON.familia,
      contaId: 'c1',
    });

    for (const { dados } of [rascunho, familia]) {
      expect('produtoAmazonPaiOuterRef' in dados).toBe(false);
      expect('publicacao' in dados).toBe(false);
    }
  });

  it('NEAR-MISS: the write shape refuses a sku, and the classifier calls that doc a link', () => {
    const { dados, id } = docRascunhoAmazon({
      contaId: 'c1',
      nome: 'Produto teste',
      ficha: fichaSku,
    });
    expect(docSemSkuAmazonSchema.safeParse({ ...dados, sku: 'X' }).success).toBe(false);
    expect(docSemSkuAmazonSchema.safeParse({ ...dados, ficha: null }).success).toBe(false);
    expect(classe(classificarDocAmazon(id, { ...dados, sku: 'X' }))).toBe(
      CLASSE_DOC_AMAZON.vinculo,
    );
  });

  it('NEAR-MISS: the write shape refuses a parent pointer and a publicacao, null included', () => {
    const { dados } = docRascunhoAmazon({ contaId: 'c1', nome: 'Produto teste', ficha: fichaSku });
    expect(docSemSkuAmazonSchema.safeParse(dados).success).toBe(true);
    for (const extra of [
      { produtoAmazonPaiOuterRef: 'produtos/p1/prodAmazon/l1' },
      { produtoAmazonPaiOuterRef: null },
      { publicacao: { versaoEnviada: 1 } },
      { publicacao: null },
    ]) {
      expect(
        docSemSkuAmazonSchema.safeParse({ ...dados, ...extra }).success,
        JSON.stringify(extra),
      ).toBe(false);
    }
  });

  it('a ficha of the other papel throws RangeError; so does a bad conta id', () => {
    expect(() =>
      docRascunhoAmazon({
        contaId: 'c1',
        nome: 'Produto teste',
        ficha: fichaFamilia as unknown as FichaSkuAmazon,
      }),
    ).toThrow(RangeError);
    expect(() =>
      docFamiliaAmazon({
        contaId: 'c1',
        nome: 'Produto teste',
        ficha: fichaSku as unknown as FichaFamiliaAmazon,
      }),
    ).toThrow(RangeError);
    expect(() => docRascunhoAmazon({ contaId: 'a/b', nome: 'X', ficha: fichaSku })).toThrow(
      RangeError,
    );
    expect(() => docFamiliaAmazon({ contaId: '', nome: 'X', ficha: fichaFamilia })).toThrow(
      RangeError,
    );
  });

  it('an empty nome or a refused ficha throws the schema’s own error', () => {
    expect(() => docRascunhoAmazon({ contaId: 'c1', nome: '', ficha: fichaSku })).toThrow(
      /too_small|>=1/,
    );
    expect(() =>
      docRascunhoAmazon({ contaId: 'c1', nome: 'X', ficha: { ...fichaSku, versao: 0 } }),
    ).toThrow();
  });
});

describe('the closed vocabularies and their prefer-schema-enum companions', () => {
  const mesmoConjunto = (constante: Record<string, string>, opcoes: readonly string[]) => {
    const valores = Object.values(constante);
    return (
      valores.length === opcoes.length &&
      valores.every((v) => opcoes.includes(v)) &&
      opcoes.every((o) => valores.includes(o))
    );
  };

  it('CLASSE_DOC_AMAZON and MOTIVO_DOC_AMAZON_ILEGIVEL equal their enums, both ways', () => {
    expect(classeDocAmazonSchema.options).toEqual([
      'vinculo',
      'familia',
      'rascunho',
      'ilegivel',
      'outro',
    ]);
    expect(mesmoConjunto(CLASSE_DOC_AMAZON, classeDocAmazonSchema.options)).toBe(true);
    expect(motivoDocAmazonIlegivelSchema.options).toEqual([
      'nao-objeto',
      'conta-invalida',
      'conta-diferente',
      'sku-inesperado',
      'sem-ficha',
      'ficha-invalida',
      'papel-diferente',
    ]);
    expect(mesmoConjunto(MOTIVO_DOC_AMAZON_ILEGIVEL, motivoDocAmazonIlegivelSchema.options)).toBe(
      true,
    );
  });

  it('NEAR-MISS: a constant missing an option, or with an extra one, fails the same comparison', () => {
    const { outro: _o, ...semOutro } = CLASSE_DOC_AMAZON;
    expect(mesmoConjunto(semOutro, classeDocAmazonSchema.options)).toBe(false);
    expect(
      mesmoConjunto(
        { ...MOTIVO_DOC_AMAZON_ILEGIVEL, outro: 'outro' },
        motivoDocAmazonIlegivelSchema.options,
      ),
    ).toBe(false);
  });

  it('is exported from the package barrel', () => {
    expect(barrel.classificarDocAmazon).toBe(classificarDocAmazon);
    expect(barrel.docRascunhoAmazon).toBe(docRascunhoAmazon);
  });
});
