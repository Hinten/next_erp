/**
 * Which filial a legacy note is given, and — the half that matters — every case
 * where it must NOT be given one. All CNPJs are synthetic.
 */
import { describe, expect, it } from 'vitest';

import { extrairTotaisNFe } from '@delfrance/integrations-nfe/http-provider';
import { dvChaveAcesso } from '@delfrance/schemas';

import { Resumo } from './resumo';
import {
  cnpjCanonico,
  cnpjDoEmitente,
  indexarFiliais,
  planejarFilial,
  planejarNota,
  type FilialLida,
} from './transform';

const MATRIZ = '11222333000181';
/** Same root as MATRIZ, another establishment. */
const IRMA = '11222333000262';
/** The alphanumeric example of RFB IN 2.229/2024. */
const ALFA = '12ABC34501DE35';
const OUTRO = '99888777000166';

const FILIAIS: FilialLida[] = [
  { id: 'f-matriz', cnpj: MATRIZ, razaoSocial: 'Empresa Teste' },
  { id: 'f-irma', cnpj: IRMA, razaoSocial: 'Empresa Teste Filial' },
  { id: 'f-alfa', cnpj: ALFA, razaoSocial: 'Empresa Alfa' },
];
const INDICE = indexarFiliais(FILIAIS);

function proc(o: { emit?: string; tpAmb?: string; vProd?: string } = {}): string {
  return (
    `<nfeProc><NFe><infNFe><ide><tpNF>1</tpNF><tpAmb>${o.tpAmb ?? '1'}</tpAmb><finNFe>1</finNFe>` +
    `<NFref><refNF><CNPJ>${OUTRO}</CNPJ></refNF></NFref></ide>` +
    `<emit>${o.emit ?? `<CNPJ>${MATRIZ}</CNPJ>`}<xNome>Empresa Teste</xNome></emit>` +
    `<dest><CNPJ>${OUTRO}</CNPJ></dest>` +
    `<total><ICMSTot><vProd>${o.vProd ?? '10.00'}</vProd><vNF>10.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe></nfeProc>`
  );
}

function chaveDe(cnpj: string): string {
  const chave43 = `352401${cnpj}55001000000123112345678`;
  return `${chave43}${dvChaveAcesso(chave43)}`;
}

describe('cnpjCanonico', () => {
  it('EQUAL pair: punctuation and case are the only things folded', () => {
    expect(cnpjCanonico('11.222.333/0001-81')).toBe(MATRIZ);
    expect(cnpjCanonico('12.abc.345/01de-35')).toBe(ALFA);
  });

  it('⚠️ NEAR-MISS: a lost leading zero, a CPF, a truncated alfa or a non-string is no CNPJ', () => {
    for (const v of [
      '1222333000181',
      '12345678909',
      '123450135',
      '',
      null,
      undefined,
      11222333000181,
    ]) {
      expect(cnpjCanonico(v), String(v)).toBeNull();
    }
  });
});

describe('cnpjDoEmitente', () => {
  it('⚠️ reads <emit>, never the NFref before it nor the dest after it', () => {
    expect(cnpjDoEmitente(proc())).toBe(MATRIZ);
    // With a CPF emitter the other CNPJs of the document must not stand in.
    expect(cnpjDoEmitente(proc({ emit: '<CPF>12345678909</CPF>' }))).toBeNull();
  });

  it('accepts a namespace prefix', () => {
    expect(cnpjDoEmitente(`<n:emit><n:CNPJ>${ALFA}</n:CNPJ></n:emit>`)).toBe(ALFA);
  });
});

describe('planejarFilial', () => {
  const plano = (dados: Record<string, unknown>, indice = INDICE) => planejarFilial(dados, indice);

  it('fills a note with no filialId from the XML emitter, with or without a chave', () => {
    const gravar = { acao: 'gravar', motivo: 'ausente', filialId: 'f-matriz' };
    expect(plano({ xml_nfe_proc: proc(), chave: chaveDe(MATRIZ) })).toEqual(gravar);
    expect(plano({ xml_nfe_proc: proc() })).toEqual(gravar);
    expect(plano({ xml_nfe_proc: proc(), filialId: null })).toEqual(gravar);
    expect(plano({ xml_nfe_proc: proc(), filialId: '' })).toEqual(gravar);
  });

  it('EQUAL pair: a punctuated filial CNPJ and an alphanumeric one match', () => {
    const pontuada = indexarFiliais([{ id: 'x', cnpj: '11.222.333/0001-81', razaoSocial: null }]);
    expect(plano({ xml_nfe_proc: proc() }, pontuada)).toMatchObject({ filialId: 'x' });
    const alfa = proc({ emit: `<CNPJ>${ALFA}</CNPJ>` });
    expect(plano({ xml_nfe_proc: alfa, chave: chaveDe(ALFA) })).toMatchObject({
      filialId: 'f-alfa',
    });
  });

  it('⚠️ NEAR-MISS: the same root is another establishment — never the sibling', () => {
    const soIrma = indexarFiliais([FILIAIS[1]!]);
    expect(plano({ xml_nfe_proc: proc() }, soIrma)).toMatchObject({
      acao: 'pular',
      motivo: 'cnpj-sem-filial',
      emitente: MATRIZ,
    });
  });

  it('⚠️ two filiais with one CNPJ are ambiguous, however each is written', () => {
    const dupla = indexarFiliais([
      { id: 'a', cnpj: MATRIZ, razaoSocial: null },
      { id: 'b', cnpj: '11.222.333/0001-81', razaoSocial: null },
    ]);
    expect(plano({ xml_nfe_proc: proc() }, dupla)).toMatchObject({
      motivo: 'cnpj-ambiguo',
      detalhe: `CNPJ ${MATRIZ} em a, b`,
    });
    // One that is already stored is one of them, so nothing contradicts it.
    expect(plano({ xml_nfe_proc: proc(), filialId: 'b' }, dupla)).toMatchObject({
      motivo: 'ja-preenchida',
    });
  });

  it('⚠️ a stored filialId is never overwritten; only a contradiction is reported', () => {
    const com = (filialId: string, xml: string | null = proc()) =>
      plano({ xml_nfe_proc: xml, filialId });
    expect(com('f-matriz')).toMatchObject({ motivo: 'ja-preenchida', detalhe: null });
    expect(com('f-qualquer', null)).toMatchObject({ motivo: 'ja-preenchida', detalhe: null });
    for (const id of ['f-irma', 'f-inexistente']) {
      const p = com(id);
      expect(p).toMatchObject({ acao: 'pular', motivo: 'divergente' });
      expect(p.acao === 'pular' && p.detalhe).toContain(MATRIZ);
    }
  });

  it('⚠️ a valid chave naming another emitter is a skip; a damaged one has no opinion', () => {
    expect(plano({ xml_nfe_proc: proc(), chave: chaveDe(IRMA) })).toMatchObject({
      motivo: 'chave-divergente',
    });
    const certa = chaveDe(IRMA);
    const dvErrado = `${certa.slice(0, 43)}${(Number(certa[43]) + 1) % 10}`;
    expect(plano({ xml_nfe_proc: proc(), chave: dvErrado })).toMatchObject({ acao: 'gravar' });
  });

  it('⚠️ homologação, or no readable tpAmb, is withheld: the apuração would sum it', () => {
    expect(plano({ xml_nfe_proc: proc({ tpAmb: '2' }) })).toMatchObject({ motivo: 'homologacao' });
    expect(plano({ xml_nfe_proc: proc({ tpAmb: '' }) })).toMatchObject({
      motivo: 'tpamb-ilegivel',
    });
  });

  it('⚠️ no XML, no filial — even with a chave that names one', () => {
    for (const xml of [null, undefined, '']) {
      expect(plano({ xml_nfe_proc: xml, chave: chaveDe(MATRIZ) })).toMatchObject({
        acao: 'pular',
        motivo: 'sem-xml',
      });
    }
  });

  it('an emitter without CNPJ is reported, never read from the chave', () => {
    expect(
      plano({ xml_nfe_proc: proc({ emit: '<CPF>12345678909</CPF>' }), chave: chaveDe(MATRIZ) }),
    ).toMatchObject({ motivo: 'emitente-ilegivel' });
  });
});

describe('planejarNota', () => {
  const planejar = (dados: Record<string, unknown>) =>
    planejarNota(dados, INDICE, extrairTotaisNFe);
  const XML = proc();

  it('writes both fields at once on an untouched legacy note', () => {
    expect(Object.keys(planejar({ xml_nfe_proc: XML }).patch ?? {})).toEqual([
      'totais',
      'filialId',
    ]);
  });

  it('⚠️ after a totais-only --apply, the re-run writes filialId and nothing else', () => {
    const totais = extrairTotaisNFe(XML);
    expect(planejar({ xml_nfe_proc: XML, totais }).patch).toEqual({ filialId: 'f-matriz' });
  });

  it('⚠️ IDEMPOTENCE: applying the patch leaves nothing to write', () => {
    const dados = { xml_nfe_proc: XML, chave: chaveDe(MATRIZ) };
    const { patch } = planejar(dados);
    expect(patch).not.toBeNull();
    expect(planejar({ ...dados, ...patch }).patch).toBeNull();
  });

  it('unreadable totals do not stop the attribution, nor the reverse', () => {
    expect(planejar({ xml_nfe_proc: proc({ vProd: '1,50' }) }).patch).toEqual({
      filialId: 'f-matriz',
    });
    expect(Object.keys(planejar({ xml_nfe_proc: proc({ tpAmb: '2' }) }).patch ?? {})).toEqual([
      'totais',
    ]);
  });
});

describe('Resumo', () => {
  const ESTADO = { estado: 'a' };
  const dia = (iso: string) => Date.parse(`${iso}T12:00:00Z`);

  function linhasDe(notas: Record<string, unknown>[]): string {
    const resumo = new Resumo(FILIAIS, INDICE);
    for (const d of notas) resumo.somar(d, planejarNota(d, INDICE, extrairTotaisNFe));
    // Runs of spaces are alignment.
    return resumo.linhas().join('\n').replace(/ +/g, ' ');
  }

  it('counts per outcome, per filial and per unmatched CNPJ', () => {
    const texto = linhasDe([
      { ...ESTADO, xml_nfe_proc: proc() },
      { ...ESTADO, xml_nfe_proc: proc() },
      { ...ESTADO, xml_nfe_proc: proc(), filialId: 'f-matriz' },
      { ...ESTADO, xml_nfe_proc: proc({ emit: `<CNPJ>${OUTRO}</CNPJ>` }) },
    ]);
    expect(texto).toContain('4 NF-e no grupo, 4 a gravar');
    expect(texto).toContain(`f-matriz ${MATRIZ} 2 / 1 Empresa Teste`);
    expect(texto).toContain('cnpj-sem-filial 1');
    expect(texto).toContain(`${OUTRO} 1`);
  });

  it('⚠️ says what STILL blocks afterwards, with the newest date — approved notes only', () => {
    const homologacao = { xml_nfe_proc: proc({ tpAmb: '2' }) };
    const texto = linhasDe([
      { ...ESTADO, xml_nfe_proc: proc(), data_emissao: dia('2026-11-30') },
      { ...ESTADO, ...homologacao, data_emissao: dia('2021-03-05') },
      { ...ESTADO, ...homologacao, data_emissao: dia('2020-01-02') },
      { estado: 'c', ...homologacao, data_emissao: dia('2026-11-01') },
      { ...ESTADO, xml_nfe_proc: null, data_emissao: dia('2022-07-08') },
      { estado: 'n', xml_nfe_proc: null, data_emissao: dia('2026-11-02') },
    ]);
    expect(texto).toContain('antes da passada 3 mais recente: 2026-11-30');
    expect(texto).toContain('sem filialId 2 mais recente: 2021-03-05');
    expect(texto).toContain('sem totais 1 mais recente: 2022-07-08');
  });
});
