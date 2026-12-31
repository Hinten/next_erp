import { describe, expect, it } from 'vitest';
import { medidasParaCliente } from './medidasParaCliente';

const TAM = 'documents/grupoDeVariacoes/tam/variacoes/';
const P = [`${TAM}p`];
const M = [`${TAM}m`];

type Attr = Record<string, unknown>;
const cm = (id: string, value_name: string, unit_id: string | null = 'cm'): Attr => ({
  id,
  name: id,
  value_name,
  unit_id,
});
const linha = (varianteUid: string, tamanho: string, ...attributes: Attr[]) => ({
  varianteUid,
  attributes: [{ id: 'SIZE', value_name: tamanho }, ...attributes],
});
const guia = (rows: unknown[], extra: Attr = {}) => ({
  id: '1',
  tipo: 'CLOTHING_MEASURE',
  main_attribute_id: 'SIZE',
  rows,
  ...extra,
});
const contas = (...guias: unknown[]) =>
  Object.fromEntries(guias.map((g, i) => [`c${i}`, { tabelas: [g] }]));
/** The measures of the only row of the only table. */
const medidasDe = (...attrs: Attr[]) =>
  medidasParaCliente(contas(guia([linha(P[0]!, 'P', ...attrs)])), [P])[0]?.linhas[0]?.medidas.map(
    (m) => m.valor,
  );

describe('medidasParaCliente', () => {
  it('answers only the sizes the product has', () => {
    const mapa = contas(guia([linha(P[0]!, 'P', cm('W', '50')), linha(M[0]!, 'M', cm('W', '52'))]));
    expect(medidasParaCliente(mapa, [M])).toEqual([
      {
        medidasDe: 'peca',
        publico: null,
        linhas: [{ tamanho: 'M', medidas: [{ medida: 'W', valor: '52 cm' }] }],
      },
    ]);
  });

  it('needs the group and the option to match, not only the option', () => {
    const outra = guia([linha('documents/grupoDeVariacoes/outro/variacoes/p', 'P', cm('W', '50'))]);
    expect(medidasParaCliente(contas(outra), [P])).toEqual([]);
  });

  it('writes ranges, decimals and units the way a customer reads them', () => {
    expect(medidasDe(cm('C_FROM', '90'), cm('C_TO', '94'))).toEqual(['90 a 94 cm']);
    expect(medidasDe(cm('C_FROM', '90'), cm('C_TO', '90'))).toEqual(['90 cm']);
    expect(medidasDe(cm('C_TO', '94'))).toEqual(['94 cm']);
    expect(medidasDe(cm('C', '10.5'))).toEqual(medidasDe(cm('C', '10,5')));
    // Not a rounding: what was typed stays.
    expect(medidasDe(cm('C', '90,5'))).toEqual(['90,5 cm']);
    expect(medidasDe(cm('C', '90,50'))).toEqual(['90,50 cm']);
    expect(medidasDe(cm('C', '36 "', null))).toEqual(['36 pol.']);
  });

  it('shows only lengths', () => {
    expect(
      medidasDe(
        cm('C', '50'),
        cm('PESO', '2', 'kg'),
        cm('NUMERO', '38', null),
        cm('TEXTO', 'folgado'),
        { ...cm('NA', '10'), value_id: '-1' },
      ),
    ).toEqual(['50 cm']);
  });

  it('leaves out a size with two rows: nothing says which is right', () => {
    const mapa = contas(guia([linha(P[0]!, 'P', cm('W', '50')), linha(P[0]!, 'P', cm('W', '51'))]));
    expect(medidasParaCliente(mapa, [P])).toEqual([]);
  });

  it('shows equal tables of two accounts once, and none when they disagree', () => {
    const g = (w: string, extra?: Attr) => guia([linha(P[0]!, 'P', cm('W', w))], extra);
    expect(medidasParaCliente(contas(g('50'), g('50')), [P])).toHaveLength(1);
    expect(medidasParaCliente(contas(g('50'), g('51')), [P])).toEqual([]);
    // Body and garment are two different tables, not a disagreement.
    expect(
      medidasParaCliente(contas(g('50'), g('90', { tipo: 'BODY_MEASURE' })), [P]),
    ).toHaveLength(2);
  });

  it('joins two accounts when they only differ in what each one has', () => {
    const p = linha(P[0]!, 'P', cm('W', '50'));
    const m = linha(M[0]!, 'M', cm('W', '52'));
    const tamanhos = (...guias: unknown[]) =>
      medidasParaCliente(contas(...guias), [P, M]).map((t) => t.linhas.map((l) => l.tamanho));
    expect(tamanhos(guia([p, m]), guia([p]))).toEqual([['P', 'M']]);
    expect(tamanhos(guia([p, m]), guia([m, p]))).toEqual([['P', 'M']]);
    expect(tamanhos(guia([p, m]), guia([linha(M[0]!, 'M', cm('W', '53'))]))).toEqual([]);
  });

  it('names a measure in Portuguese, and leaves out one it cannot name', () => {
    const nomes = (...attrs: Attr[]) =>
      medidasParaCliente(contas(guia([linha(P[0]!, 'P', ...attrs)])), [P])[0]?.linhas[0]?.medidas;
    const semNome = (id: string) => ({ ...cm(id, '50'), name: undefined });
    expect(
      nomes(
        semNome('CHEST_CIRCUMFERENCE'),
        semNome('GARMENT_CHEST_WIDTH'),
        semNome('GARMENT_LENGTH'),
        semNome('HEIGHT'),
        semNome('ALGO_INTERNO'),
        { ...semNome('OUTRA_FROM'), name: 'Boca da calça de' },
      )?.map((m) => m.medida),
    ).toEqual([
      'Contorno do peito',
      'Largura do peito',
      'Comprimento da peça',
      'Altura',
      'Boca da calça',
    ]);
    expect(nomes(semNome('ALGO_INTERNO'))).toBeUndefined();
  });

  it('prefers a chart already at Mercado Livre, and skips one being deleted', () => {
    const g = (w: string, extra: Attr) => guia([linha(P[0]!, 'P', cm('W', w))], extra);
    const valor = (mapa: unknown) => medidasParaCliente(mapa, [P])[0]?.linhas[0]?.medidas[0]?.valor;
    expect(valor(contas(g('50', { id: null }), g('51', {})))).toBe('51 cm');
    expect(valor(contas(g('50', { id: null })))).toBe('50 cm');
    expect(valor(contas(g('50', { exclusaoSolicitadaEm: 1 })))).toBeUndefined();
  });

  it('answers nothing for anything it cannot read', () => {
    for (const mapa of [null, undefined, 'x', [], { c: 'x' }, { c: { tabelas: [{}] } }])
      expect(medidasParaCliente(mapa, [P])).toEqual([]);
  });
});
