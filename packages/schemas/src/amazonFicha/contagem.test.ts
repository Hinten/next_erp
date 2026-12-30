/** The numbers of the page and its filters: each number is the length of a list a person can open. */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CalculadosFichaAmazon,
  type FiltroFichaAmazon,
  FILTRO_FICHA_AMAZON as F,
  NIVEL_FICHA_AMAZON as N,
  type ProblemaFichaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  avaliarFichaAmazon,
  avisoNaoVerificadasAmazon,
  contarProblemasAmazon,
  desenharFichaAmazon,
  juntarProblemasAmazon,
  pendentesDoEnvioAmazon,
  problemasDaAmazon,
  problemasLocaisAmazon,
  projetarFichaAmazon,
  resumirSecoesAmazon,
  valoresConferidosAmazon,
} from './index';
import { filtroFichaAmazonSchema } from './contagem';
import { marcadorAmazon, novoProblemaAmazon } from './problemas';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const EN = { language_tag: 'en_US', marketplace_id: BR.marketplace_id };
const frase = {
  type: 'array',
  items: {
    type: 'object',
    properties: { value: texto, language_tag: texto, marketplace_id: texto },
  },
};
const ESQUEMA = {
  properties: {
    nome: texto,
    curto: { ...texto, maxLength: 2 },
    livre: texto,
    escondido: { ...texto, hidden: true },
    caixa: { type: 'object', properties: { a: texto, b: texto }, required: ['a'] },
    frase,
    item_package_weight: texto,
  },
  required: ['nome', 'curto', 'item_package_weight', 'sumido'],
  additionalProperties: false,
};
const GRUPOS = [
  { id: 'g1', titulo: 'Um', descricao: null, atributos: ['nome', 'curto', 'livre', 'escondido'] },
];

/** The page of one draft: its sections, and its rows with those of Amazon. */
function abrir(
  valores: Objeto,
  issues: readonly Objeto[] = [],
  mudados: readonly string[] = [],
  calculados: CalculadosFichaAmazon = {},
) {
  const projecao = projetarFichaAmazon(ESQUEMA, GRUPOS, BR);
  const ficha = { valores, ilegiveis: [] };
  const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
  const avaliacao = avaliarFichaAmazon(ESQUEMA, conferidos, pendentesDoEnvioAmazon(calculados));
  const daAmazon = problemasDaAmazon({
    ...{ chave: 'f1', produtoId: 'p1', principalId: null, donos: { preco: null, foto: null } },
    ...{ projecao, ficha, issues, mudados: new Set(mudados), respostaAntiga: false },
  });
  const secoes = desenharFichaAmazon({
    ...{ projecao, ficha, calculados, avaliacao, aoVivo: null },
    comProblema: new Set<string>(),
  });
  const locais = problemasLocaisAmazon({ chave: 'f1', projecao, ficha, avaliacao });
  return { secoes, problemas: juntarProblemasAmazon(locais, daAmazon) };
}
type Aberta = ReturnType<typeof abrir>;

const resumo = (
  { secoes, problemas }: Aberta,
  filtro: FiltroFichaAmazon,
  achados: readonly string[] | null = null,
) =>
  resumirSecoesAmazon(secoes, problemas, {
    ...{ chave: 'f1', filtro, achados: achados && new Set(achados) },
  }).map(({ id, faltando, comProblema, visiveis }) => [id, faltando, comProblema, ...visiveis]);

describe('a section', () => {
  const pagina = abrir({ curto: 'abc', caixa: { b: 'x' } });

  it('counts what is only empty and what is wrong apart, each attribute once', () => {
    expect(resumo(pagina, F.todos)).toEqual([
      ['g1', 1, 1, 'nome', 'curto', 'livre', 'escondido'],
      ['outros', 1, 1, 'item_package_weight', 'sumido', 'caixa', 'frase'],
    ]);
  });

  it.each<[FiltroFichaAmazon, readonly string[]]>([
    // The box is optional, and it was started. What the ERP fills in is not for a person.
    [F.obrigatorios, ['nome', 'curto', 'sumido', 'caixa']],
    // Not the hidden one, nor the one with nowhere to type.
    [F.semValor, ['nome', 'livre', 'frase']],
    [F.faltando, ['nome', 'caixa']],
    [F.comProblema, ['curto', 'sumido']],
  ])('filter %s', (filtro, esperado) => {
    expect(resumo(pagina, filtro).flatMap(([, , , ...visiveis]) => visiveis)).toEqual(esperado);
  });

  it('what the ERP fills in is not for a person, also when it is required', () => {
    const comPeso = abrir({ nome: 'a', curto: 'a' }, [], [], { item_package_weight: 'x' });
    expect(resumo(comPeso, F.obrigatorios)[1]).toEqual(['outros', 0, 1, 'sumido']);
    expect(resumo(comPeso, F.semValor)[1]).toEqual(['outros', 0, 1, 'caixa', 'frase']);
  });

  it('every filter has a name', () => {
    expect(Object.values(F).sort()).toEqual([...filtroFichaAmazonSchema.options].sort());
  });

  it('with nothing left to show is still there, with its numbers', () => {
    expect(resumo(pagina, F.faltando, ['livre', 'caixa'])).toEqual([
      ['g1', 1, 1],
      ['outros', 1, 1, 'caixa'],
    ]);
    expect(resumo(pagina, F.todos, [])).toEqual([
      ['g1', 1, 1],
      ['outros', 1, 1],
    ]);
  });

  it('a value only in another language is a value', () => {
    const { problemas, secoes } = abrir({ frase: [{ value: 'Hi', ...EN }] });
    expect(resumo({ problemas, secoes }, F.semValor).flat()).not.toContain('frase');
    // A blank one is not.
    expect(resumo(abrir({ livre: ' ' }), F.semValor)[0]).toContain('livre');
  });

  it('an old answer of Amazon is in no number', () => {
    const recusa = {
      severity: 'ERROR',
      attributeNames: ['livre'],
      categories: ['INVALID_ATTRIBUTE'],
    };
    const cheia = { nome: 'a', curto: 'a', livre: 'a' };
    expect(resumo(abrir(cheia, [recusa]), F.comProblema)[0]).toEqual(['g1', 0, 1, 'livre']);
    expect(resumo(abrir(cheia, [recusa], ['livre']), F.comProblema)[0]).toEqual(['g1', 0, 0]);
  });

  it('an attribute can be in both numbers', () => {
    const aviso = { severity: 'WARNING', attributeNames: ['nome'], categories: ['PRODUCT'] };
    expect(resumo(abrir({ curto: 'a' }, [aviso]), F.comProblema)[0]).toEqual(['g1', 1, 1, 'nome']);
  });
});

describe('one attribute of a section', () => {
  const ver = (esquema: Objeto, valores: Objeto, calculados: CalculadosFichaAmazon = {}) => {
    const projecao = projetarFichaAmazon(esquema, [], BR);
    const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
    const avaliacao = avaliarFichaAmazon(esquema, conferidos, pendentesDoEnvioAmazon(calculados));
    return desenharFichaAmazon({
      ...{ projecao, ficha: { valores, ilegiveis: [] }, calculados, avaliacao, aoVivo: null },
      comProblema: new Set<string>(),
    });
  };
  const quais = (secoes: ReturnType<typeof ver>, filtro: FiltroFichaAmazon) =>
    resumirSecoesAmazon(secoes, [], { chave: 'f1', filtro, achados: null }).flatMap(
      ({ visiveis }) => visiveis,
    );

  it('that only a condition requires is required, also when it is filled in', () => {
    const esquema = {
      properties: { a: texto, b: texto },
      ...{ if: { required: ['a'] }, then: { required: ['b'] } },
    };
    expect(quais(ver(esquema, { a: 'x', b: 'y' }), F.obrigatorios)).toEqual(['b']);
    expect(quais(ver(esquema, { b: 'y' }), F.obrigatorios)).toEqual([]);
  });

  it('has something to fill in when one of its fields does, folded or not', () => {
    const caixa = (a: Objeto) => ({
      properties: {
        caixa: {
          ...{ type: 'object', properties: { a }, required: ['sumido'] },
          additionalProperties: false,
        },
      },
    });
    expect(quais(ver(caixa(texto), {}), F.semValor)).toEqual(['caixa']);
    expect(quais(ver(caixa({ ...texto, hidden: true }), {}), F.semValor)).toEqual(['caixa']);
  });

  it('the ERP computes is empty while its value is not known, whatever is stored under its name', () => {
    const esquema = { properties: { item_package_weight: texto } };
    const vazio = (...partes: [Objeto, CalculadosFichaAmazon?]) =>
      ver(esquema, ...partes)[0]?.atributos[0]?.vazio;
    expect(vazio({}, { item_package_weight: 'x' })).toBe(false);
    expect(vazio({ item_package_weight: 'x' })).toBe(true);
  });
});

describe('a listing', () => {
  const marca = marcadorAmazon(null)(['x']);
  const linha = (mudancas: Partial<ProblemaFichaAmazon>, vez: number) =>
    novoProblemaAmazon({
      ...{ chaves: ['f1'], tipo: T.regra, nivel: N.erro, titulo: 'X', comoCorrigir: null },
      ...{ destino: { tipo: 'anuncio' }, marca, mesma: [String(vez)], ...mudancas },
    });

  it('counts rows, each in one number', () => {
    const linhas = [
      ...[{ falta: true }, { falta: true, nivel: N.aviso }, {}, {}, {}, { nivel: N.aviso }],
      ...[{ superado: true }, { superado: true, nivel: N.aviso }],
    ].map(linha);
    expect(contarProblemasAmazon(linhas, 'f1')).toEqual({ faltando: 2, erros: 3, avisos: 1 });
    expect(contarProblemasAmazon([], 'f1')).toEqual({ faltando: 0, erros: 0, avisos: 0 });
  });

  it('counts a shared row only when it speaks of this listing', () => {
    const { secoes } = abrir({ nome: 'a', curto: 'a' });
    const doPeso = marcadorAmazon(null)(['item_package_weight']);
    const deVarios = (chaves: readonly string[], vez: number) =>
      linha(
        { ...({ chaves, daFamilia: true, marca: doPeso } as Partial<ProblemaFichaAmazon>) },
        vez,
      );
    const linhas = [deVarios(['f2'], 1), deVarios(['f3', 'f1'], 2), linha({}, 3)];
    expect(linhas.map(({ chave }) => chave)).toEqual([null, null, 'f1']);
    expect(contarProblemasAmazon(linhas, 'f1').erros).toBe(2);
    expect(contarProblemasAmazon(linhas, 'f2').erros).toBe(1);
    expect(contarProblemasAmazon(linhas, 'f4').erros).toBe(0);
    expect(contarProblemasAmazon(linhas, null).erros).toBe(3);
    const doPacote = (chave: string) =>
      resumirSecoesAmazon(secoes, linhas, { chave, filtro: F.comProblema, achados: null })[1];
    expect(doPacote('f1')?.visiveis).toEqual(['item_package_weight']);
    expect(doPacote('f4')?.visiveis).toEqual([]);
  });
});

describe('rules nobody checked', () => {
  const avisar = (esquema: Objeto, valores: Objeto = {}, calculados: CalculadosFichaAmazon = {}) =>
    avisoNaoVerificadasAmazon(
      avaliarFichaAmazon(esquema, valores, pendentesDoEnvioAmazon(calculados)),
    );
  const seTemPreco = (then: Objeto) => ({ if: { required: ['purchasable_offer'] }, then });

  it('are one line, and none when they only wait for the send', () => {
    const texto =
      'Algumas regras deste anúncio só a Amazon confere. Valide na Amazon antes de publicar.';
    expect(avisar({ properties: { x: { type: 'string', pattern: '(?<=a)(' } } }, { x: 'a' })).toBe(
      texto,
    );
    expect(avisar(seTemPreco({ required: ['garantia'] }))).toBe(texto);
    expect(avisar(seTemPreco({ required: ['fulfillment_availability'] }))).toBeNull();
    expect(avisar({ required: ['x'] })).toBeNull();
    expect(avisar({ not: { required: ['purchasable_offer'] } })).toBeNull();
    const $defs = { so: { required: ['fulfillment_availability'] } };
    const espera = seTemPreco({ $ref: '#/$defs/so' });
    expect(avisar({ $defs, ...espera })).toBeNull();
    // One that waits, and one that asks for something a person fills in.
    expect(avisar({ $defs, allOf: [espera, seTemPreco({ required: ['garantia'] })] })).toBe(texto);
    // The theme is known to be none, so the rule waits for the price and asks for the theme.
    const pedeTema = seTemPreco({ required: ['variation_theme'] });
    expect(avisar(pedeTema)).toBeNull();
    expect(avisar(pedeTema, {}, { variation_theme: undefined })).toBe(texto);
  });
});
