import { sameCombo } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import {
  CAMPO,
  Censo,
  chaveVariante,
  isNotFound,
  logRowsInInputOrder,
  mesmoDocumento,
  MOTIVO_DOC,
  PLAN_FIELDS,
  planejarVariacoes,
  WRITE_VERDICT,
  type PendingWrite,
  type WriteVerdict,
} from './transform';

const CAN = 'documents/grupoDeVariacoes/G/variacoes/V';
const SEM_DOCS = 'grupoDeVariacoes/G/variacoes/V';
const BARRA = '/documents/grupoDeVariacoes/G/variacoes/V';
const BARRA_SEM_DOCS = '/grupoDeVariacoes/G/variacoes/V';
const DOBRADA = 'documents//grupoDeVariacoes/G/variacoes/V/';
const OUTRA_VAR = 'documents/grupoDeVariacoes/G/variacoes/W';
const COR = 'documents/grupoDeVariacoes/COR/variacoes/AZUL';

const plano = (variacoesUid: unknown) => planejarVariacoes({ [CAMPO]: variacoesUid });

describe('chaveVariante — what "the same variant" means (fold SCOPE, both ways)', () => {
  it('EQUAL: every tolerated spelling of one (grupo, variante) has one key', () => {
    for (const s of [SEM_DOCS, BARRA, BARRA_SEM_DOCS, DOBRADA]) {
      expect(chaveVariante(s)).toBe(chaveVariante(CAN));
    }
  });

  it('EQUAL: an unreadable string repeats only as the exact same string', () => {
    expect(chaveVariante('P')).toBe(chaveVariante('P'));
    expect(chaveVariante('')).toBe(chaveVariante(''));
  });

  it('⚠️ NEAR-MISS: the variant id is not folded — case, surrounding space, another id', () => {
    expect(chaveVariante('documents/grupoDeVariacoes/G/variacoes/v')).not.toBe(chaveVariante(CAN));
    expect(chaveVariante('documents/grupoDeVariacoes/G/variacoes/V ')).not.toBe(chaveVariante(CAN));
    expect(chaveVariante(OUTRA_VAR)).not.toBe(chaveVariante(CAN));
  });

  it('⚠️ NEAR-MISS: the same variant id under ANOTHER grupo is another variant', () => {
    expect(chaveVariante('documents/grupoDeVariacoes/G2/variacoes/V')).not.toBe(chaveVariante(CAN));
  });

  it('⚠️ NEAR-MISS: unreadable strings that differ in spelling stay distinct, and never meet a path', () => {
    expect(chaveVariante('/P')).not.toBe(chaveVariante('P'));
    expect(chaveVariante('G/V')).not.toBe(chaveVariante(CAN));
    // A bare variant id is not the path that ends in it.
    expect(chaveVariante('V')).not.toBe(chaveVariante(CAN));
  });

  it('a non-string has no key, so it is never compared', () => {
    for (const v of [null, undefined, 7, { a: 1 }, ['x']]) expect(chaveVariante(v)).toBeNull();
  });

  it('IS sameCombo’s key: two strings share a key exactly when sameCombo calls them one variant', () => {
    const amostra = [
      CAN,
      SEM_DOCS,
      BARRA,
      BARRA_SEM_DOCS,
      DOBRADA,
      OUTRA_VAR,
      COR,
      'documents/grupoDeVariacoes/G/variacoes/v',
      'documents/grupoDeVariacoes/G2/variacoes/V',
      'documents/produtos/G/variacoes/V',
      'P',
      '/P',
      '',
    ];
    for (const a of amostra) {
      for (const b of amostra) {
        expect(chaveVariante(a) === chaveVariante(b), `${a} vs ${b}`).toBe(sameCombo([a], [b]));
      }
    }
  });
});

describe('mesmoDocumento — a repeat that differs only in spelling', () => {
  it('EQUAL: documents/, a leading slash, doubled and trailing separators', () => {
    for (const s of [SEM_DOCS, BARRA, BARRA_SEM_DOCS, DOBRADA]) {
      expect(mesmoDocumento(CAN, s)).toBe(true);
    }
  });

  it('⚠️ NEAR-MISS: another collection, another subcollection, a deeper path, a doubled documents/', () => {
    for (const s of [
      'documents/produtos/G/variacoes/V',
      'documents/grupoDeVariacoes/G/variantes/V',
      'documents/x/y/grupoDeVariacoes/G/variacoes/V',
      'documents/documents/grupoDeVariacoes/G/variacoes/V',
    ]) {
      // Every reader folds these onto the same variant...
      expect(chaveVariante(s)).toBe(chaveVariante(CAN));
      // ...but they name another document, so a person decides.
      expect(mesmoDocumento(CAN, s)).toBe(false);
    }
  });
});

describe('planejarVariacoes', () => {
  it('removes a later spelling of the same variant, keeping order and the FIRST spelling', () => {
    const p = plano([SEM_DOCS, COR, CAN]);
    expect(p.acao).toBe('reescrever');
    expect(p.para).toEqual([SEM_DOCS, COR]);
    expect(p.removidas).toEqual([
      { indice: 2, valor: CAN, primeiroIndice: 0, primeiroValor: SEM_DOCS },
    ]);
    expect(p.divergentes).toEqual([]);
  });

  it('removes an exact duplicate, readable or not', () => {
    expect(plano([CAN, CAN]).para).toEqual([CAN]);
    expect(plano(['P', COR, 'P']).para).toEqual(['P', COR]);
  });

  it('removes every later repeat, each pointing at the first', () => {
    const p = plano([CAN, BARRA, COR, SEM_DOCS]);
    expect(p.para).toEqual([CAN, COR]);
    expect(p.removidas.map((r) => [r.indice, r.primeiroIndice])).toEqual([
      [1, 0],
      [3, 0],
    ]);
  });

  it('⚠️ NEAR-MISS: distinct variants, a case change and the same id under two grupos all stay', () => {
    const v2 = 'documents/grupoDeVariacoes/G2/variacoes/V';
    const minusc = 'documents/grupoDeVariacoes/G/variacoes/v';
    const p = plano([CAN, OUTRA_VAR, minusc, v2]);
    expect(p.acao).toBe('pular');
    expect(p.motivo).toBe(MOTIVO_DOC.semRepeticao);
    expect(p.removidas).toEqual([]);
    // Reported for a person, never removed.
    expect(p.emDoisGrupos).toEqual(['V']);
  });

  it('never compares or removes non-strings, and keeps them in place', () => {
    const p = plano([null, CAN, null, 7, 7, SEM_DOCS]);
    expect(p.para).toEqual([null, CAN, null, 7, 7]);
  });

  it('a repeat naming ANOTHER document skips the whole produto for a person', () => {
    const outra = 'documents/produtos/G/variacoes/V';
    const p = plano([CAN, BARRA, outra]);
    expect(p.acao).toBe('pular');
    expect(p.motivo).toBe(MOTIVO_DOC.repeticaoDivergente);
    expect(p.para).toBeNull();
    expect(p.divergentes).toEqual([
      { indice: 2, valor: outra, primeiroIndice: 0, primeiroValor: CAN },
    ]);
    // The spelling-only repeat is reported too, so the person sees all of it.
    expect(p.removidas.map((r) => r.indice)).toEqual([1]);
  });

  it('the produto-level outcomes: absent, null, not an array, nothing to do', () => {
    expect(planejarVariacoes({ nome: 'x' }).motivo).toBe(MOTIVO_DOC.ausente);
    expect(plano(null).motivo).toBe(MOTIVO_DOC.nulo);
    expect(plano(CAN).motivo).toBe(MOTIVO_DOC.naoLista);
    expect(plano({ 0: CAN }).motivo).toBe(MOTIVO_DOC.naoLista);
    expect(plano([]).motivo).toBe(MOTIVO_DOC.semRepeticao);
    expect(plano([CAN, COR]).motivo).toBe(MOTIVO_DOC.semRepeticao);
  });

  it('is idempotent: a second plan over its own result writes nothing', () => {
    for (const entrada of [
      [SEM_DOCS, COR, CAN],
      ['P', 'P', 'P'],
      [null, CAN, BARRA, DOBRADA, COR, BARRA_SEM_DOCS],
    ]) {
      const primeiro = plano(entrada);
      expect(primeiro.acao).toBe('reescrever');
      expect(plano(primeiro.para).acao).toBe('pular');
    }
  });

  it('what breaks, and that the pass fixes it: sameCombo misses and falsely matches a child with a repeat', () => {
    const filho = [CAN, SEM_DOCS];
    // A one-grupo child never matches its own combo: the lengths differ.
    expect(sameCombo(filho, [CAN])).toBe(false);
    // And it matches a combo of the same length that it is not.
    expect(sameCombo(filho, [CAN, COR])).toBe(true);

    const depois = plano(filho).para as string[];
    expect(sameCombo(depois, [CAN])).toBe(true);
    expect(sameCombo(depois, [CAN, COR])).toBe(false);
  });

  it('reads only PLAN_FIELDS', () => {
    const lidos = new Set<string>();
    const espiao = new Proxy<Record<string, unknown>>(
      { [CAMPO]: [CAN, CAN], grupoDeVariacoesUid: ['G'], nome: 'n', fotos: [] },
      {
        get: (t, k) => {
          if (typeof k === 'string') lidos.add(k);
          return Reflect.get(t, k);
        },
        has: (t, k) => {
          if (typeof k === 'string') lidos.add(k);
          return Reflect.has(t, k);
        },
      },
    );
    planejarVariacoes(espiao);
    expect([...lidos]).toEqual([...PLAN_FIELDS]);
  });
});

describe('Censo', () => {
  it('counts outcomes, removable and for-a-person repeats separately', () => {
    const c = new Censo();
    c.somar(plano([CAN, SEM_DOCS]));
    c.somar(plano([CAN, BARRA, BARRA_SEM_DOCS]));
    c.somar(plano([CAN, 'documents/produtos/G/variacoes/V']));
    c.somar(plano([CAN, 'documents/grupoDeVariacoes/G2/variacoes/V']));
    c.somar(plano([null, null]));
    c.somar(planejarVariacoes({}));

    expect(c.docs).toBe(6);
    expect(c.comRepeticao).toBe(3);
    expect(c.repeticoesRemovidas).toBe(3);
    expect(c.emDoisGrupos).toBe(1);
    expect(c.naoTextoRepetido).toBe(1);
    const linhas = c.linhas();
    expect(linhas).toContain(
      'variacoesUid — produtos com variante repetida: 3 (2 removíveis, 1 para uma pessoa)',
    );
    // Counts only, never a value.
    expect(linhas.join('\n')).not.toContain('grupoDeVariacoes/');
  });

  it('reports 0 once the pass ran', () => {
    const c = new Censo();
    c.somar(plano(plano([CAN, SEM_DOCS]).para));
    expect(c.comRepeticao).toBe(0);
  });
});

describe('logRowsInInputOrder', () => {
  const ok = (value: WriteVerdict): PromiseFulfilledResult<WriteVerdict> => ({
    status: 'fulfilled',
    value,
  });
  const w = (path: string): PendingWrite => ({
    path,
    de: [CAN, CAN],
    para: [CAN],
    removidas: [],
  });

  it('a landed write is a change; a lost guard or a deleted produto a skip; a failure nothing', () => {
    const pending = [w('produtos/a'), w('produtos/b'), w('produtos/c'), w('produtos/d')];
    expect(
      logRowsInInputOrder(pending, [
        ok(WRITE_VERDICT.landed),
        ok(WRITE_VERDICT.changedSinceRead),
        { status: 'rejected', reason: new Error('x') },
        undefined,
      ]),
    ).toEqual([
      { kind: 'change', path: 'produtos/a', from: [CAN, CAN], to: [CAN] },
      { kind: 'skip', path: 'produtos/b', value: [CAN], reason: 'changed-since-read' },
    ]);
  });
});

describe('isNotFound', () => {
  it('is a NUMERIC gRPC 5 only', () => {
    expect(isNotFound({ code: 5 })).toBe(true);
    expect(isNotFound({ code: '5' })).toBe(false);
    expect(isNotFound({ code: 9 })).toBe(false);
    expect(isNotFound(null)).toBe(false);
  });
});
