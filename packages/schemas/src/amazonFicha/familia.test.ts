/** What only the family can tell: repeated SKUs, a missing value of the theme, a repeated combination. */
import { describe, expect, it } from 'vitest';
import { PARENTESCO_DEFINICAO_AMAZON as P } from '../definicaoAmazon';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type MembroFamiliaAmazon,
  avaliarFichaAmazon,
  conferirFamiliaAmazon,
  juntarProblemasAmazon,
  parentescoAmazon,
  pendentesDoEnvioAmazon,
  problemasLocaisAmazon,
  projetarFichaAmazon,
  valoresConferidosAmazon,
} from './index';

type Objeto = Record<string, unknown>;

const texto = { type: 'string' };
const SELETORES = {
  language_tag: texto,
  marketplace_id: { type: 'string', enum: [BR.marketplace_id] },
};
const EN = { language_tag: 'en_US', marketplace_id: BR.marketplace_id };
const lista = (properties: Objeto, title?: string) => ({
  ...(title && { title }),
  ...{ type: 'array', items: { type: 'object', properties: { ...properties, ...SELETORES } } },
});
const TRES = {
  parentage_level: lista({ value: texto }),
  child_parent_sku_relationship: lista({ child_relationship_type: texto, parent_sku: texto }),
  variation_theme: lista({ name: texto }),
};
const EIXOS = {
  cor: lista({ value: texto }, 'Cor'),
  tamanho: lista({ value: { type: ['string', 'number'] }, sistema: texto }, 'Tamanho'),
};
const ESQUEMA = {
  properties: { ...TRES, ...EIXOS, codigo: lista({ value: texto }, 'Código') },
  // Whatever the theme, this type also wants a code.
  if: { required: ['variation_theme'] },
  then: { required: ['cor', 'tamanho', 'codigo'] },
};
const TEMA = 'COR/TAMANHO';

interface Opcoes {
  readonly aoVivo?: boolean;
  readonly esquema?: Objeto;
  readonly tema?: string | null;
  readonly ilegiveis?: readonly string[];
  readonly sku?: string | null;
}

/** One variation with these values, evaluated as the page does. Its SKU is its key. */
function filho(chave: string, valores: Objeto, opcoes: Opcoes = {}): MembroFamiliaAmazon {
  const { aoVivo = false, esquema = ESQUEMA, tema = TEMA, ilegiveis = [], sku = chave } = opcoes;
  const projecao = projetarFichaAmazon(esquema, [], BR);
  const { calculados } = parentescoAmazon(projecao, P.filho, { tema, skuPai: 'PAI' });
  const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
  const avaliacao = avaliarFichaAmazon(esquema, conferidos, pendentesDoEnvioAmazon(calculados));
  const naoLidos = ilegiveis.map((atributo) => ({ atributo, motivo: null, bruto: 1 }));
  return {
    ...{ chave, rotulo: chave.toUpperCase(), papel: P.filho, sku, aoVivo },
    ficha: { projecao, conferidos, ilegiveis: naoLidos, avaliacao },
  };
}
/** The parent, of a type with these attributes. */
const paiDe = (properties: Objeto, mudancas: Partial<MembroFamiliaAmazon> = {}) =>
  pai({ ...mudancas, ficha: filho('x', {}, { esquema: { properties } }).ficha });
const pai = (mudancas: Partial<MembroFamiliaAmazon> = {}): MembroFamiliaAmazon => ({
  ...{ chave: 'pai', rotulo: 'Pai', papel: P.pai, sku: 'PAI', aoVivo: false, ficha: null },
  ...mudancas,
});
const de = (cor: string, tamanho: unknown, codigo = '1') => ({
  cor: [{ value: cor }],
  tamanho: [{ value: tamanho }],
  codigo: [{ value: codigo }],
});

const conferir = (
  membros: readonly MembroFamiliaAmazon[],
  {
    tema = TEMA,
    eixos = ['cor', 'tamanho'],
  }: { tema?: string | null; eixos?: (string | null)[] } = {},
) => conferirFamiliaAmazon({ tema, eixos, membros });
/** `chave kind level text` of each row. */
const linhas = (...parametros: Parameters<typeof conferir>) =>
  conferir(...parametros).problemas.map(
    ({ chave, comoCorrigir, nivel, tipo }) => `${chave} ${tipo} ${nivel} ${comoCorrigir}`,
  );

describe('the SKU', () => {
  const novo = (chave: string, sku: string | null) => pai({ chave, sku, papel: P.nenhum });

  it('of a new listing must be usable', () => {
    expect(conferir([novo('a', null)], { tema: null, eixos: [] })).toEqual({
      naoComparados: [],
      problemas: [
        expect.objectContaining({
          ...{ chave: 'a', tipo: 'sku-recusado', nivel: 'erro', falta: false, titulo: 'SKU' },
          ...{ comoCorrigir: 'Informe o SKU.', atributos: [], secao: null },
          destino: { tipo: 'cabecalho', campo: 'sku' },
        }),
      ],
    });
    expect(linhas([novo('a', 'A/B')])).toHaveLength(1);
    expect(linhas([novo('a', 'AB')])).toEqual([]);
    expect(linhas([pai({ sku: 'A/B', aoVivo: true })])).toEqual([]);
  });

  it('must be the only one in the family: a row on each new listing, naming the others', () => {
    const vivo = pai({ chave: 'b', rotulo: 'Azul P', sku: 'ABC', aoVivo: true });
    expect(linhas([novo('a', 'ABC'), vivo, novo('c', 'abc')])).toEqual([
      'a sku-repetido erro «ABC» também é o SKU de: Azul P. Cada anúncio precisa do seu.',
    ]);
    const cinco = ['a', 'b', 'c', 'd', 'e'].map((chave) => ({
      ...novo(chave, 'X'),
      rotulo: chave,
    }));
    expect(linhas(cinco)[1]).toContain('de: a, c, d e mais 1.');
    expect(linhas([novo('a', null), novo('b', null)])).toEqual([
      'a sku-recusado erro Informe o SKU.',
      'b sku-recusado erro Informe o SKU.',
    ]);
  });
});

describe('the theme', () => {
  it('is asked for once, when some variation is new', () => {
    const [a, b] = [filho('a', {}, { tema: null }), filho('b', {}, { tema: null })];
    const semTema = conferir([pai(), a, b], { tema: null });
    expect(semTema.problemas).toEqual([
      expect.objectContaining({
        ...{ chave: null, chaves: ['pai', 'a', 'b'], tipo: 'tema-ausente', nivel: 'erro' },
        ...{ titulo: 'Tema da variação', atributos: ['variation_theme'], ordem: 2 },
        secao: { id: 'outros', titulo: 'Outros' },
        ...{ comoCorrigir: 'Escolha o tema da variação.', falta: false },
        destino: { tipo: 'cabecalho', campo: 'tema' },
      }),
    ]);
    expect(semTema.naoComparados).toEqual(['a', 'b']);
    // At the send nothing waits any more, and the validator says it too: still one row.
    const { projecao } = a.ficha!;
    const esquema = { properties: ESQUEMA.properties, required: ['variation_theme'] };
    const noServidor = avaliarFichaAmazon(esquema, {});
    const daRegra = problemasLocaisAmazon({
      ...{ chave: 'a', projecao, avaliacao: noServidor, ficha: { valores: {}, ilegiveis: [] } },
    });
    expect(daRegra).toHaveLength(1);
    expect(juntarProblemasAmazon(daRegra, semTema.problemas)).toMatchObject([
      { chaves: ['a', 'pai', 'b'], comoCorrigir: 'Escolha o tema da variação.' },
    ]);
    expect(linhas([pai(), a], { tema: '' })).toHaveLength(1);
    expect(conferir([pai(), filho('a', {})], { tema: ' ' })).toMatchObject({
      ...{ problemas: [{ tipo: 'tema-ausente' }], naoComparados: ['a'] },
    });
  });

  it('is asked of the new ones only, and a new parent of live variations is one', () => {
    const vivo = filho('v', {}, { tema: null, aoVivo: true });
    const chaves = (...membros: MembroFamiliaAmazon[]) =>
      conferir(membros, { tema: null }).problemas.map((problema) => problema.chaves);
    expect(chaves(pai(), vivo)).toEqual([['pai']]);
    expect(chaves(pai({ aoVivo: true }), vivo, filho('a', {}, { tema: null }))).toEqual([['a']]);
    // A listing with no family in the same page is asked for none.
    const sozinho = pai({ chave: 'n', papel: P.nenhum });
    expect(chaves(sozinho, filho('a', {}, { tema: null }))).toEqual([['a']]);
  });

  it('of a family that is all live, and of a listing alone, is not', () => {
    const vivo = filho('a', {}, { tema: null, aoVivo: true });
    expect(conferir([pai({ aoVivo: true }), vivo], { tema: null })).toEqual({
      problemas: [],
      naoComparados: ['a'],
    });
    expect(linhas([pai({ papel: P.nenhum })], { tema: null })).toEqual([]);
    expect(linhas([pai()], { tema: null })).toEqual([]);
    // Loaded, of a type that takes no variation: it is no part of a family.
    const { ficha } = filho('a', de('Azul', 'P'), { esquema: { properties: EIXOS } });
    expect(linhas([pai({ papel: P.nenhum, ficha })])).toEqual([]);
  });

  it('a type that takes no variation is one row, and there is no theme to ask for', () => {
    const esquema = { properties: EIXOS };
    const novo = filho('a', de('Azul', 'P'), { esquema });
    const vivo = filho('b', de('Azul', 'M'), { esquema, aoVivo: true });
    const texto = 'Escolha outro tipo de produto: este não aceita variações.';
    expect(linhas([novo, vivo])).toEqual([`null sem-parentesco erro ${texto}`]);
    expect(linhas([novo, vivo], { tema: null })).toEqual([`null sem-parentesco erro ${texto}`]);
    expect(linhas([vivo])).toEqual([`null sem-parentesco aviso ${texto}`]);
    // The new one is of a type that does.
    const outro = filho('c', de('Azul', 'G'));
    expect(linhas([vivo, outro])).toEqual([`null sem-parentesco aviso ${texto}`]);
    expect(linhas([filho('a', {}, { esquema })])).toEqual([`null sem-parentesco erro ${texto}`]);
    expect(conferir([pai(), novo, vivo]).problemas[0]?.chaves).toEqual(['a', 'b']);
    // The parent is not loaded, and is of the same type.
    expect(linhas([pai(), novo], { tema: null })).toEqual([`null sem-parentesco erro ${texto}`]);
    // Also when only the parent is of such a type.
    expect(conferir([paiDe(EIXOS), filho('c', de('Azul', 'G'))]).problemas).toMatchObject([
      { tipo: 'sem-parentesco', nivel: 'erro', chaves: ['pai'] },
    ]);
  });

  it('one listing of such a type hides nothing of the others', () => {
    const esquema = { properties: { ...EIXOS, codigo: texto } };
    const estranho = filho('v', de('Azul', 'P'), { esquema, aoVivo: true });
    const semTema = [estranho, paiDe(ESQUEMA.properties), filho('a', {}, { tema: null })];
    expect(conferir(semTema, { tema: null }).problemas).toMatchObject([
      { tipo: 'sem-parentesco', nivel: 'aviso', chaves: ['v'] },
      { tipo: 'tema-ausente', nivel: 'erro', chaves: ['pai', 'a'], ordem: 2 },
    ]);
    const semCor = filho('a', { ...de('', 'P'), cor: undefined });
    const semNada = filho('w', {}, { esquema });
    expect(conferir([estranho, semNada, semCor]).problemas).toMatchObject([
      { tipo: 'sem-parentesco', chaves: ['v', 'w'] },
      { tipo: 'eixo-sem-valor', chaves: ['a'], titulo: 'Cor' },
    ]);
  });
});

describe('a value the theme asks for', () => {
  const semCor = { ...de('', 'P'), cor: undefined };

  it('is missing: an error on a new variation, also in a live family, and a warning on a live one', () => {
    const texto = 'Preencha «Cor». O tema da família pede este valor.';
    const membros = [
      filho('a', semCor),
      filho('b', semCor, { aoVivo: true }),
      filho('c', de('Azul', 'M'), { aoVivo: true }),
    ];
    expect(linhas(membros)).toEqual([
      `a eixo-sem-valor erro ${texto}`,
      `b eixo-sem-valor aviso ${texto}`,
    ]);
    expect(conferir(membros).problemas[0]).toMatchObject({
      ...{ falta: true, atributos: ['cor'], titulo: 'Cor', secao: { id: 'outros' } },
      destino: { tipo: 'campo', lugares: [['cor']], preencher: true },
    });
    // The page does not say it twice, and a live one is not stopped by it.
    const [, , b] = [null, ...membros];
    const { projecao, avaliacao } = b!.ficha!;
    const daRegra = problemasLocaisAmazon({
      ...{ chave: 'b', projecao, avaliacao, ficha: { valores: semCor, ilegiveis: [] } },
    });
    expect(daRegra.map(({ nivel, tipo }) => [tipo, nivel])).toEqual([['regra', 'erro']]);
    const juntos = juntarProblemasAmazon(daRegra, conferir(membros).problemas);
    expect(juntos.map(({ chave, nivel }) => [chave, nivel])).toEqual([
      ['a', 'erro'],
      ['b', 'aviso'],
    ]);
  });

  it.each<[string, Objeto, Opcoes, readonly string[]]>([
    ['only in another language', { cor: [{ value: 'Blue', ...EN }] }, {}, ['a eixo-sem-valor']],
    ['only blanks', { cor: [{ value: '  ' }, {}] }, {}, ['a eixo-sem-valor']],
    [
      'only a part of it: the type says which part is missing',
      { cor: undefined, tamanho: [{ sistema: 'BR' }] },
      {},
      ['a eixo-sem-valor'],
    ],
    ['not mapped, and the type asks for it', { codigo: undefined }, {}, ['a eixo-sem-valor']],
    [
      'mapped, and only the theme says it is needed',
      { cor: undefined },
      { esquema: { properties: ESQUEMA.properties } },
      ['a eixo-sem-valor'],
    ],
    [
      'required, but not because of the theme',
      { codigo: undefined },
      { esquema: { properties: ESQUEMA.properties, required: ['codigo'] } },
      [],
    ],
    [
      'asked for by a condition about something else',
      { codigo: undefined },
      {
        esquema: {
          ...{ properties: ESQUEMA.properties, if: { required: ['cor'] } },
          then: { required: ['codigo'] },
        },
      },
      [],
    ],
    [
      'a name nobody can fill in',
      {},
      {
        esquema: {
          ...{ properties: ESQUEMA.properties, additionalProperties: false, if: ESQUEMA.if },
          then: { required: ['sumido'] },
        },
      },
      [],
    ],
    ['nobody can read it', { cor: undefined }, { ilegiveis: ['cor'] }, []],
    ['a value that is not a list', { cor: 'Azul' }, {}, []],
  ])('%s', (_caso, mudanca, opcoes, esperado) => {
    const membro = filho('a', { ...de('Azul', 'P'), ...mudanca }, opcoes);
    expect(linhas([membro]).map((linha) => linha.split(' ').slice(0, 2).join(' '))).toEqual(
      esperado,
    );
  });

  it('is not asked of the parent, of an axis the type does not have, or of what the ERP computes', () => {
    const { ficha } = filho('x', {});
    expect(linhas([pai({ ficha })])).toEqual([]);
    const membro = filho('a', de('Azul', 'P'));
    expect(linhas([membro], { eixos: ['cor', 'sumido'] })).toEqual([]);
    const comPeso = {
      ...ESQUEMA,
      properties: { ...ESQUEMA.properties, item_package_weight: lista({ value: texto }) },
      then: { required: ['item_package_weight'] },
    };
    const semPeso = filho('a', de('Azul', 'P'), { esquema: comPeso });
    expect(linhas([semPeso])).toEqual([]);
    // On the server nothing is pending, so the type does ask for it.
    const { ficha: dela } = semPeso;
    const avaliacao = avaliarFichaAmazon(comPeso, dela!.conferidos);
    expect(avaliacao.obrigatorios.has('item_package_weight')).toBe(true);
    expect(linhas([{ ...semPeso, ficha: { ...dela!, avaliacao } }])).toEqual([]);
  });

  it('two missing in one variation are two rows', () => {
    const { problemas } = conferir([filho('a', { codigo: [{ value: '1' }] })]);
    expect(juntarProblemasAmazon(problemas).map(({ titulo }) => titulo)).toEqual([
      'Cor',
      'Tamanho',
    ]);
  });
});

describe('two variations with one combination', () => {
  it('each names the other, and only the new ones are stopped', () => {
    const [a, b] = [filho('a', de('Azul', 'P')), filho('b', de('Azul', 'P'))];
    const vivo = filho('v', de('Azul', 'P'), { aoVivo: true });
    const mude = 'Mude «Cor» ou «Tamanho».';
    expect(linhas([a, b])).toEqual([
      `a combinacao-repetida erro Mesma combinação de: B. ${mude}`,
      `b combinacao-repetida erro Mesma combinação de: A. ${mude}`,
    ]);
    expect(linhas([a, vivo, b])).toEqual([
      `a combinacao-repetida erro Mesma combinação de: V, B. ${mude}`,
      `v combinacao-repetida aviso Mesma combinação de: A, B. ${mude}`,
      `b combinacao-repetida erro Mesma combinação de: A, V. ${mude}`,
    ]);
    expect(conferir([a, b]).problemas[0]).toMatchObject({
      ...{ titulo: 'Cor, Tamanho', atributos: ['cor', 'tamanho'], falta: false },
      destino: { tipo: 'campo', lugares: [['cor'], ['tamanho']], preencher: false },
    });
    expect(conferir([a, b]).naoComparados).toEqual([]);
  });

  it('only warns when something else the theme asks for is different: it may be an axis', () => {
    const [a, b] = [filho('a', de('Azul', 'P', '1')), filho('b', de('Azul', 'P', '2'))];
    // Both may be right, so it does not say to change them.
    expect(linhas([a, b])[0]).toBe(
      'a combinacao-repetida aviso Mesma combinação de: B. Confira «Cor» e «Tamanho».',
    );
    expect(conferir([a, b]).problemas.map(({ nivel }) => nivel)).toEqual(['aviso', 'aviso']);
    // Empty in both: what is missing may tell them apart.
    const semCodigo = { ...de('Azul', 'P'), codigo: undefined };
    const vazios = conferir([filho('f', semCodigo), filho('g', semCodigo)]).problemas;
    expect(vazios.map(({ nivel, tipo }) => `${tipo} ${nivel}`)).toEqual([
      ...['eixo-sem-valor erro', 'eixo-sem-valor erro'],
      ...['combinacao-repetida aviso', 'combinacao-repetida aviso'],
    ]);
    // What the type requires for another reason says nothing of the family.
    const { properties } = ESQUEMA;
    const esquema = { properties, required: ['codigo'] };
    const deOutroMotivo = ['1', '2'].map((codigo) =>
      filho(codigo, de('Azul', 'P', codigo), { esquema }),
    );
    expect(conferir(deOutroMotivo).problemas.map(({ nivel }) => nivel)).toEqual(['erro', 'erro']);
    const c = filho('c', de('Azul', 'P', '2'));
    expect(conferir([a, b, c]).problemas.map(({ nivel }) => nivel)).toEqual([
      ...['aviso', 'erro', 'erro'],
    ]);
    // Nobody knows what an unreadable one holds.
    const semLer = { ilegiveis: ['codigo'] };
    const naoLidos = [filho('d', de('Azul', 'P'), semLer), filho('e', de('Azul', 'P'), semLer)];
    expect(conferir(naoLidos).problemas.map(({ nivel }) => nivel)).toEqual(['aviso', 'aviso']);
  });

  const repetidos = (umas: Objeto, outras: Objeto): number =>
    conferir([filho('a', umas), filho('b', outras)]).problemas.length;

  it.each<[string, Objeto, Objeto]>([
    ['the same number', { tamanho: [{ value: 38 }] }, { tamanho: [{ value: 38.0 }] }],
    [
      'the keys in another order',
      { tamanho: [{ value: 'P', sistema: 'BR' }] },
      { tamanho: [{ sistema: 'BR', value: 'P' }] },
    ],
    [
      'the selectors filled in or not',
      { cor: [{ value: 'Azul', language_tag: 'pt_BR', marketplace_id: BR.marketplace_id }] },
      {},
    ],
    [
      'one more row in another language',
      { cor: [{ value: 'Azul' }, { value: 'Blue', ...EN }] },
      {},
    ],
    ['a blank row at the end', { cor: [{ value: 'Azul' }, {}] }, {}],
    [
      'a field that is empty, and one that is not there',
      { tamanho: [{ value: 'P', sistema: '' }] },
      {},
    ],
  ])('equal: %s', (_caso, umas, outras) => {
    const base = de('Azul', 'P');
    expect(repetidos({ ...base, ...umas }, { ...base, ...outras })).toBe(2);
  });

  it.each<[string, Objeto, Objeto]>([
    ['another size', { tamanho: [{ value: 'P' }] }, { tamanho: [{ value: 'PP' }] }],
    ['a capital letter', { cor: [{ value: 'Azul' }] }, { cor: [{ value: 'azul' }] }],
    ['a space', { cor: [{ value: 'Azul' }] }, { cor: [{ value: 'Azul ' }] }],
    ['a number and a text', { tamanho: [{ value: 38 }] }, { tamanho: [{ value: '38' }] }],
    ['another size system', { tamanho: [{ value: 'P', sistema: 'BR' }] }, {}],
    [
      'the rows in another order',
      { cor: [{ value: 'Azul' }, { value: 'Rosa' }] },
      { cor: [{ value: 'Rosa' }, { value: 'Azul' }] },
    ],
  ])('different: %s', (_caso, umas, outras) => {
    const base = de('Azul', 'P');
    expect(repetidos({ ...base, ...umas }, { ...base, ...outras })).toBe(0);
  });

  it('is not compared while an axis is not known, and says so', () => {
    const [a, b] = [filho('a', de('Azul', 'P')), filho('b', de('Azul', 'P'))];
    const todos = { problemas: [], naoComparados: ['a', 'b'] };
    expect(conferir([a, b], { eixos: [] })).toEqual(todos);
    expect(conferir([a, b], { eixos: ['cor', null] })).toEqual(todos);
    expect(conferir([a, b], { eixos: ['cor', 'sumido'] })).toEqual(todos);

    const naoLido = filho('c', de('Azul', 'P'), { ilegiveis: ['cor'] });
    const naoCarregado = { ...filho('d', {}), ficha: null };
    const parte = conferir([a, naoLido, naoCarregado, b]);
    expect(parte.naoComparados).toEqual(['c', 'd']);
    expect(parte.problemas.map(({ chave }) => chave)).toEqual(['a', 'b']);
  });

  it('two grupos in one attribute are one axis', () => {
    const iguais = [filho('a', de('Azul', 'P')), filho('b', de('Azul', 'M'))];
    const { naoComparados, problemas } = conferir(iguais, { eixos: ['cor', 'cor'] });
    expect(naoComparados).toEqual([]);
    expect(problemas[0]).toMatchObject({
      ...{ titulo: 'Cor', comoCorrigir: 'Mesma combinação de: B. Confira «Cor».' },
      destino: { lugares: [['cor']] },
    });
  });

  it('a value missing in both is one thing to fill in, and not a repeated combination', () => {
    const semCor = { ...de('', 'P'), cor: undefined };
    const { naoComparados, problemas } = conferir([filho('a', semCor), filho('b', semCor)]);
    expect(problemas.map(({ tipo }) => tipo)).toEqual(['eixo-sem-valor', 'eixo-sem-valor']);
    expect(naoComparados).toEqual([]);
  });

  describe('a value the type still asks a part of', () => {
    const PARTES = { value: texto, medida: texto, sistema: texto };
    /** `tamanho` has parts, and the type has these rules about them. */
    const comRegras = (regras: Objeto, atributo = 'tamanho', daLista: Objeto = {}): Objeto => {
      const { items } = lista(PARTES);
      const partido = { ...daLista, type: 'array', items: { ...items, ...regras } };
      return { ...ESQUEMA, properties: { ...ESQUEMA.properties, [atributo]: partido } };
    };
    const VALOR = comRegras({ required: ['value'] });
    /** `kind level` of the rows of two variations, both `Azul` and with these values. */
    const lidas = (esquema: Objeto, umas: Objeto, outras = umas, aoVivo = false) => {
      const dois = [umas, outras].map((mudanca, i) =>
        filho(`f${i}`, { ...de('Azul', 'P'), ...mudanca }, { esquema, aoVivo }),
      );
      const { naoComparados, problemas } = conferir(dois);
      expect(naoComparados).toEqual([]);
      return problemas.map(({ nivel, tipo }) => `${tipo} ${nivel}`);
    };
    const REPETIDAS = ['combinacao-repetida erro', 'combinacao-repetida erro'];
    const soSistema = { tamanho: [{ sistema: 'BR' }] };
    const inteiro = { tamanho: [{ sistema: 'BR', value: 'P' }] };

    it('is not a repeated combination: what is missing may tell them apart', () => {
      expect(lidas(VALOR, soSistema)).toEqual([]);
      expect(lidas(VALOR, soSistema, soSistema, true)).toEqual([]);
      expect(lidas(VALOR, inteiro, soSistema)).toEqual([]);
      // One of two parts is enough, and neither is there.
      const umaDeDuas = comRegras({ anyOf: [{ required: ['value'] }, { required: ['medida'] }] });
      expect(lidas(umaDeDuas, soSistema)).toEqual([]);
      // One row is finished, and the other is not.
      expect(lidas(VALOR, { tamanho: [{ value: 'P' }, { sistema: 'BR' }] })).toEqual([]);
      // What is missing is one more item: of the axis, or of a list inside it.
      const comDois = comRegras({}, 'tamanho', { minItems: 2 });
      expect(lidas(comDois, { tamanho: [{ value: 'P' }] })).toEqual([]);
      expect(lidas(comDois, { tamanho: [{ value: 'P' }, { value: 'M' }] })).toEqual(REPETIDAS);
      const notas = comRegras({
        properties: { ...PARTES, nota: { ...lista(PARTES), minItems: 2 } },
      });
      expect(lidas(notas, { tamanho: [{ value: 'P', nota: [{ value: 'a' }] }] })).toEqual([]);
      const { items } = lista(PARTES);
      const semLista = { ...items, required: ['value'] };
      const unico = { ...ESQUEMA, properties: { ...ESQUEMA.properties, tamanho: semLista } };
      expect(lidas(unico, { tamanho: { sistema: 'BR' } })).toEqual([]);
      expect(lidas(unico, { tamanho: { value: 'P' } })).toEqual(REPETIDAS);
    });

    it('NEAR-MISS: a finished one is, whatever else is missing or wrong', () => {
      expect(lidas(VALOR, inteiro)).toEqual(REPETIDAS);
      // The type asks for no other part.
      expect(lidas(comRegras({}), soSistema)).toEqual(REPETIDAS);
      // Not a part of this value: a row in another language, a blank one, and another attribute.
      const [deles] = inteiro.tamanho;
      expect(lidas(VALOR, { tamanho: [deles, { sistema: 'US', ...EN }] })).toEqual(REPETIDAS);
      expect(lidas(VALOR, { tamanho: [deles, {}] })).toEqual(REPETIDAS);
      expect(lidas({ ...VALOR, required: ['marca'] }, inteiro)).toEqual(REPETIDAS);
      // A part nobody can fill in here, and one of a row that is to be removed.
      const fechado = comRegras({ required: ['value', 'sumido'], additionalProperties: false });
      expect(lidas(fechado, inteiro)).toEqual(REPETIDAS);
      const { items } = lista(PARTES);
      const nota = { type: 'array', items: { ...items, required: ['value'] } };
      const comNota = comRegras({ properties: { ...PARTES, nota } });
      const outraLingua = [{ value: 'a' }, { sistema: 'US', ...EN }];
      expect(lidas(comNota, { tamanho: [{ value: 'P', nota: outraLingua }] })).toEqual(REPETIDAS);
      // What only warns asks for nothing: Amazon MAY want one more.
      const talvez = { minUniqueItems: 2, selectors: ['sistema'] };
      expect(lidas(comRegras({}, 'tamanho', talvez), inteiro)).toEqual(REPETIDAS);
      expect(lidas(comRegras({}, 'codigo', talvez), { codigo: [{ value: '1' }] })).toEqual(
        REPETIDAS,
      );
      // There, and refused.
      const curto = comRegras({ properties: { ...PARTES, value: { ...texto, maxLength: 1 } } });
      expect(lidas(curto, { tamanho: [{ value: 'PP' }] })).toEqual(REPETIDAS);
    });

    it('something else the theme asks for, not finished: it only warns', () => {
      const codigo = comRegras({ required: ['value'] }, 'codigo');
      const avisos = ['combinacao-repetida aviso', 'combinacao-repetida aviso'];
      expect(lidas(codigo, { codigo: [{ sistema: 'BR' }] })).toEqual(avisos);
      expect(lidas(codigo, { codigo: [{ sistema: 'BR', value: '1' }] })).toEqual(REPETIDAS);
    });

    it('is always asked for in another row of the page', () => {
      const membro = filho('a', { ...de('Azul', 'P'), ...soSistema }, { esquema: VALOR });
      const { avaliacao, conferidos, projecao } = membro.ficha!;
      const ficha = { valores: conferidos, ilegiveis: [] };
      const daPagina = problemasLocaisAmazon({ chave: 'a', projecao, ficha, avaliacao });
      expect(daPagina.filter(({ atributos }) => atributos.includes('tamanho'))).toMatchObject([
        { falta: true, destino: { lugares: [['tamanho', 0, 'value']], preencher: true } },
      ]);
    });
  });
});

it('the values every variation starts from: with the axes said to be open, nothing asks for them', () => {
  const projecao = projetarFichaAmazon(ESQUEMA, [], BR);
  const { calculados } = parentescoAmazon(projecao, P.filho, { tema: TEMA, skuPai: 'PAI' });
  const linhasDoModelo = (valores: Objeto, abertos: readonly string[]) => {
    const conferidos = valoresConferidosAmazon(projecao, valores, calculados);
    const desconhecidos = new Set([...pendentesDoEnvioAmazon(calculados), ...abertos]);
    const avaliacao = avaliarFichaAmazon(ESQUEMA, conferidos, desconhecidos);
    const ficha = { valores, ilegiveis: [] };
    return problemasLocaisAmazon({ chave: 'modelo', projecao, ficha, avaliacao });
  };
  const { codigo } = de('Azul', 'P');
  expect(linhasDoModelo({ codigo }, ['cor', 'tamanho'])).toEqual([]);
  expect(linhasDoModelo({}, ['cor', 'tamanho']).map(({ titulo }) => titulo)).toEqual(['Código']);
  expect(linhasDoModelo({ codigo }, [])).toHaveLength(2);
});

it('fifty variations, all the same: fifty short rows', () => {
  const muitos = Array.from({ length: 50 }, (_, i) => filho(`f${i}`, de('Azul', 'P')));
  const { problemas } = conferir(muitos);
  expect(problemas).toHaveLength(50);
  expect(problemas[0]?.comoCorrigir).toBe(
    'Mesma combinação de: F1, F2, F3 e mais 46. Mude «Cor» ou «Tamanho».',
  );
});
