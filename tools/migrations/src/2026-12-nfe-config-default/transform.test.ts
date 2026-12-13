import { describe, expect, it } from 'vitest';

import {
  conferir,
  CONFERENCIA,
  JANELA_ABAIXO,
  LIMITE_NOTAS,
  planejar,
  resumo,
  VEREDITO,
  type DocLido,
} from './transform';

/** Invented numbers: no value here comes from a real filial. */
const LEGADO = { serie: 7, numeracao_atual: 4321, idLote: 88, ambiente: '1' };
/** `default` sits in `nfeconfig`; every other id defaults to the legacy `nfe`. */
const doc = (
  id: string,
  dados: Record<string, unknown>,
  colecao = id === 'default' ? 'nfeconfig' : 'nfe',
): DocLido => ({ colecao, id, dados });

describe('planejar: which document is `default`', () => {
  it('a LEGACY document whose id happens to be `default` is a candidate, not the current one', () => {
    expect(planejar([doc('default', LEGADO, 'nfe')])).toMatchObject({
      acao: 'copiar',
      veredito: VEREDITO.copiar,
    });
  });

  it('a stray non-default document in `nfeconfig` is a candidate too, so a person decides', () => {
    expect(planejar([doc('solto', LEGADO, 'nfeconfig'), doc('auto1', LEGADO)])).toMatchObject({
      acao: 'nada',
      veredito: VEREDITO.variosLegados,
    });
  });
});

describe('planejar without a default document', () => {
  it('copies the one valid produção document, value for value, and names it as the source', () => {
    const legado = doc('auto1', LEGADO);
    const plano = planejar([legado]);
    expect(plano).toMatchObject({
      acao: 'copiar',
      veredito: VEREDITO.copiar,
      conteudo: LEGADO,
      naoCopiados: [],
    });
    expect(plano.acao === 'copiar' && plano.origem).toBe(legado);
  });

  it('writes only what is stored: no defaulted field is invented', () => {
    const plano = planejar([doc('auto1', LEGADO)]);
    if (plano.acao !== 'copiar') throw new Error('expected a copy');
    expect(Object.keys(plano.conteudo).sort()).toEqual(Object.keys(LEGADO).sort());
  });

  it('copies a stored optional field and names the ODM keys it leaves behind', () => {
    const plano = planejar([
      doc('auto1', { ...LEGADO, emitirReformaTributaria: true, docId: 'auto1', createTime: 'x' }),
    ]);
    if (plano.acao !== 'copiar') throw new Error('expected a copy');
    expect(plano.conteudo).toEqual({ ...LEGADO, emitirReformaTributaria: true });
    expect(plano.naoCopiados).toEqual(['createTime', 'docId']);
  });

  it('copies a counter that never issued (zero is a number, not a missing field)', () => {
    const plano = planejar([doc('auto1', { ...LEGADO, numeracao_atual: 0, serie: 0 })]);
    expect(plano.acao).toBe('copiar');
  });

  it('refuses two legacy documents, even identical ones', () => {
    for (const outro of [{ ...LEGADO }, { ...LEGADO, numeracao_atual: 9999 }]) {
      expect(planejar([doc('auto1', LEGADO), doc('auto2', outro)])).toMatchObject({
        acao: 'nada',
        veredito: VEREDITO.variosLegados,
      });
    }
  });

  it.each(['serie', 'numeracao_atual', 'idLote', 'ambiente'])('refuses a missing %s', (campo) => {
    const dados: Record<string, unknown> = { ...LEGADO };
    delete dados[campo];
    const plano = planejar([doc('auto1', dados)]);
    expect(plano).toMatchObject({ acao: 'nada', veredito: VEREDITO.legadoInvalido });
    expect(plano.acao === 'nada' && plano.detalhe).toContain(campo);
  });

  it.each([
    ['a number stored as text', { numeracao_atual: '4321' }],
    ['a fraction', { numeracao_atual: 4321.5 }],
    ['a negative number', { numeracao_atual: -1 }],
    ['null', { numeracao_atual: null }],
    ['a série outside 0..889', { serie: 890 }],
    ['an unknown ambiente', { ambiente: 'producao' }],
    ['a numeric ambiente', { ambiente: 1 }],
  ])('refuses %s', (_nome, troca) => {
    expect(planejar([doc('auto1', { ...LEGADO, ...troca })])).toMatchObject({
      acao: 'nada',
      veredito: VEREDITO.legadoInvalido,
    });
  });

  it('refuses a homologação document', () => {
    expect(planejar([doc('auto1', { ...LEGADO, ambiente: '2' })])).toMatchObject({
      acao: 'nada',
      veredito: VEREDITO.ambienteNaoProducao,
    });
  });

  it('reports a filial with no document at all', () => {
    expect(planejar([])).toMatchObject({ acao: 'nada', veredito: VEREDITO.semConfig });
  });
});

describe('planejar with a default document', () => {
  it('never copies over it, whatever the legacy side holds', () => {
    for (const legados of [
      [],
      [doc('auto1', LEGADO)],
      [doc('auto1', { ...LEGADO, numeracao_atual: 9999 })],
      [doc('auto1', LEGADO), doc('auto2', LEGADO)],
    ]) {
      for (const dados of [LEGADO, { ...LEGADO, ambiente: '2' }, {}]) {
        expect(planejar([doc('default', dados), ...legados]).acao).not.toBe('copiar');
      }
    }
  });

  it('agrees when the four fiscal fields match, and only the legacy copy is left to delete', () => {
    const legado = doc('auto1', { ...LEGADO, docId: 'auto1' });
    expect(planejar([legado, doc('default', { ...LEGADO, timestamp: 1 })])).toEqual({
      acao: 'remover-legado',
      veredito: VEREDITO.jaIgual,
      emVigor: expect.objectContaining(LEGADO),
      origem: legado,
    });
  });

  it("a legacy copy that DIFFERS is kept: which number is right is a person's call", () => {
    for (const dados of [
      { ...LEGADO, numeracao_atual: 4322 },
      { ...LEGADO, serie: 8 },
    ]) {
      expect(planejar([doc('default', dados), doc('auto1', LEGADO)]).acao).toBe('nada');
    }
  });

  it('names exactly the fields that differ', () => {
    const plano = planejar([
      doc('default', { ...LEGADO, numeracao_atual: 4322, idLote: 89 }),
      doc('auto1', LEGADO),
    ]);
    expect(plano).toMatchObject({ veredito: VEREDITO.divergeDoLegado });
    expect(plano.acao === 'nada' && plano.detalhe).toMatch(/in numeracao_atual, idLote$/);
  });

  it('a default with no legacy document left is the finished move', () => {
    expect(planejar([doc('default', LEGADO)])).toMatchObject({
      acao: 'nada',
      veredito: VEREDITO.migrado,
    });
  });

  it('says so when there are several documents to compare with', () => {
    expect(planejar([doc('default', LEGADO), doc('a', LEGADO), doc('b', LEGADO)])).toMatchObject({
      veredito: VEREDITO.semComparacao,
    });
  });

  it('reports a default the services cannot read, and cross-checks nothing', () => {
    expect(planejar([doc('default', { serie: 7 }), doc('auto1', LEGADO)])).toMatchObject({
      veredito: VEREDITO.defaultInvalido,
      emVigor: null,
    });
  });
});

describe('conferir', () => {
  const config = { serie: 7, numeracao_atual: 100 };
  const nota = (numeracao: unknown, serie: unknown = 7) => ({ numeracao, serie });

  it('agrees when the last invoice carries the counter', () => {
    expect(conferir(config, [nota(98), nota(100)])).toEqual({
      resultado: CONFERENCIA.confere,
      maior: 100,
    });
  });

  it('is behind as soon as ONE invoice is above it', () => {
    expect(conferir(config, [nota(100), nota(101)])).toEqual({
      resultado: CONFERENCIA.atrasado,
      maior: 101,
    });
  });

  it('accepts a counter ahead of the last invoice', () => {
    expect(conferir(config, [nota(97)])).toEqual({
      resultado: CONFERENCIA.semNotaAcima,
      maior: 97,
    });
  });

  it('ignores another série, in both directions', () => {
    expect(conferir(config, [nota(100), nota(500, 8)]).resultado).toBe(CONFERENCIA.confere);
    expect(conferir(config, [nota(500, 8)])).toEqual({
      resultado: CONFERENCIA.naoVerificado,
      maior: null,
    });
    // The série is compared as stored: text is not a number.
    expect(conferir(config, [nota(500, '7')]).resultado).toBe(CONFERENCIA.naoVerificado);
  });

  it('never reads an empty answer as an ok', () => {
    expect(conferir(config, [])).toEqual({ resultado: CONFERENCIA.naoVerificado, maior: null });
  });

  it('a full page proves nothing, unless it already holds a contradiction', () => {
    const cheia = Array.from({ length: LIMITE_NOTAS - 1 }, (_, i) => nota(200 + i, 8));
    expect(conferir(config, [nota(100), ...cheia]).resultado).toBe(CONFERENCIA.naoVerificado);
    expect(conferir(config, [nota(101), ...cheia]).resultado).toBe(CONFERENCIA.atrasado);
    expect(conferir(config, [nota(100), ...cheia.slice(1)]).resultado).toBe(CONFERENCIA.confere);
  });

  it('leaves room for the window below the counter inside one page', () => {
    expect(JANELA_ABAIXO).toBeLessThan(LIMITE_NOTAS);
  });
});

describe('resumo', () => {
  it('shows a missing field as missing and keeps text distinct from a number', () => {
    expect(resumo({ serie: 1, numeracao_atual: '5', ambiente: '1' })).toBe(
      'serie=1 numeracao_atual="5" idLote=(missing) ambiente="1"',
    );
  });
});
