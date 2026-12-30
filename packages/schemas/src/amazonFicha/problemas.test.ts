/** One list from every source: each fault once, and two faults never as one. */
import { describe, expect, it } from 'vitest';
import {
  CALCULO_AMAZON,
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type CaminhoFichaAmazon,
  type CalculoAmazon,
  NIVEL_FICHA_AMAZON as N,
  type ProblemaFichaAmazon,
  type RespostaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON as T,
  juntarProblemasAmazon,
  projetarFichaAmazon,
} from './index';
import { marcadorAmazon, novoProblemaAmazon, tipoProblemaFichaAmazonSchema } from './problemas';

const projecao = projetarFichaAmazon(
  {
    properties: { cor: {}, peso: {}, item_package_weight: {}, main_product_image_locator: {} },
  },
  [{ id: 'detalhes', titulo: 'Detalhes', descricao: null, atributos: ['peso', 'cor'] }],
  BR,
);
const marcar = marcadorAmazon(projecao);

type Mudancas = Partial<Omit<ProblemaFichaAmazon, 'atributos' | 'chaves'>> & {
  readonly atributos?: readonly string[];
  readonly lugares?: readonly CaminhoFichaAmazon[];
  /** Whose it is, when `chave` is `null`. */
  readonly de?: readonly string[];
};

/** A row by hand: about `cor` of the listing `f1`, unless told otherwise. */
function linha(tipo: ProblemaFichaAmazon['tipo'], mudancas: Mudancas = {}): ProblemaFichaAmazon {
  const { atributos = ['cor'], lugares = atributos.map((nome) => [nome]), ...outras } = mudancas;
  const { chave = 'f1', de = [chave ?? 'f1'], ...resto } = outras;
  const partes = {
    ...{ chaves: de, daFamilia: chave === null, tipo, nivel: 'erro' as const },
    ...{ titulo: 'Cor', comoCorrigir: null },
    ...{ destino: { tipo: 'campo' as const, lugares, preencher: true }, ...resto },
  };
  const { destino } = partes;
  const mesma = [JSON.stringify(lugares), destino.tipo === 'produto' ? destino.calculo : ''];
  return novoProblemaAmazon({ ...partes, marca: marcar(atributos), mesma });
}
const resposta = (
  nivel: 'erro' | 'aviso',
  mensagem = 'invented',
  codigo = '1',
): RespostaAmazon => ({ mensagem, codigo, nivel });
const daAmazon = (nivel: 'erro' | 'aviso', mudancas: Mudancas = {}, mensagem?: string) =>
  linha(T.amazonFalta, { nivel, falta: true, amazon: [resposta(nivel, mensagem)], ...mudancas });
const produto = (calculo: CalculoAmazon) => ({
  ...{ tipo: 'produto' as const, calculo, produtoIds: [] },
});

const falta = linha(T.regra, { falta: true });
const eixo = (nivel: 'erro' | 'aviso') => linha(T.eixoSemValor, { falta: true, nivel });

/** What is left, in short: kind, level, and how many answers of Amazon. */
const resumo = (...listas: (readonly ProblemaFichaAmazon[])[]) =>
  juntarProblemasAmazon(...listas).map(
    ({ amazon, chave, nivel, tipo }) => `${chave} ${tipo} ${nivel} ${amazon.length}`,
  );

describe('rows with one id', () => {
  it('mark what each of them does, in the place of the earliest', () => {
    const doTipo = (secoes: readonly (readonly [string, string[]])[]) =>
      marcadorAmazon(
        projetarFichaAmazon(
          {
            properties: Object.fromEntries(
              secoes.flatMap(([, nomes]) => nomes.map((n) => [n, {}])),
            ),
          },
          secoes.map(([id, atributos]) => ({ id, titulo: id, descricao: null, atributos })),
          BR,
        ),
      );
    const dele = (chave: string, marca: ReturnType<typeof marcar>) =>
      novoProblemaAmazon({
        ...{ chaves: [chave], daFamilia: true, tipo: T.regra, nivel: N.erro, titulo: 'Kit' },
        ...{ comoCorrigir: null, destino: { tipo: 'anuncio' }, mesma: [], marca },
      });
    const [soPeso, soCor, osDois] = [
      doTipo([['a', ['x', 'peso']]])(['peso']),
      doTipo([['b', ['x', 'y', 'cor']]])(['cor']),
      doTipo([
        ['c', ['peso']],
        ['d', ['cor']],
      ])(['cor', 'peso']),
    ];
    const emQualquerOrdem = (...marcas: (typeof soPeso)[]) => {
      const rows = marcas.map((marca, i) => dele(`f${i}`, marca));
      const [ida, volta] = [rows, [...rows].reverse()].map((lista) => juntarProblemasAmazon(lista));
      for (const lista of [ida, volta]) {
        expect(lista).toHaveLength(1);
        expect(new Set(lista?.[0]?.atributos)).toEqual(new Set(['peso', 'cor']));
      }
      const onde = [ida, volta].map((l) => [
        l?.[0]?.atributos[0],
        l?.[0]?.ordem,
        l?.[0]?.secao?.id,
      ]);
      expect(onde[0]).toEqual(onde[1]);
      return onde[0];
    };
    expect(emQualquerOrdem(soPeso, soCor)).toEqual(['peso', 1, 'a']);
    expect(emQualquerOrdem(soPeso, soCor, osDois)).toEqual(['peso', 0, 'c']);
    // With no schema loaded nobody knows the section, and another listing does.
    const semEsquema = marcadorAmazon(null)(['peso', 'cor']);
    expect(emQualquerOrdem(semEsquema, soCor)).toEqual(['cor', 2, 'b']);
    expect(emQualquerOrdem(semEsquema, soCor, osDois)).toEqual(['peso', 0, 'c']);
    expect(emQualquerOrdem(soCor, semEsquema, osDois)).toEqual(['peso', 0, 'c']);
    expect(emQualquerOrdem(semEsquema, semEsquema)).toEqual(['peso', -1, undefined]);
    // One that marks nothing is before all of them, and knows no place.
    expect(emQualquerOrdem(marcar([]), soCor, osDois)).toEqual(['peso', 0, 'c']);
  });

  const doTema = (nivel: 'erro' | 'aviso', mensagem?: string) =>
    linha(T.regra, {
      ...{ chave: null, nivel, titulo: 'Tema' },
      amazon: mensagem ? [resposta(nivel, mensagem)] : [],
    });

  it('are one row, with the highest level and every different answer', () => {
    const [uma, ...outras] = juntarProblemasAmazon(
      [doTema('aviso', 'a')],
      [doTema('erro', 'b')],
      [doTema('aviso', 'a')],
    );
    expect(outras).toEqual([]);
    expect(uma).toMatchObject({ nivel: 'erro' });
    expect(uma?.amazon.map(({ mensagem, nivel }) => [mensagem, nivel])).toEqual([
      ['a', 'aviso'],
      ['b', 'erro'],
    ]);
  });

  it('are old only when every one of them is', () => {
    const velho = linha(T.amazon, { superado: true });
    const novo = linha(T.amazon, { comoCorrigir: 'Do this.' });
    const lido = (...listas: ProblemaFichaAmazon[]) =>
      juntarProblemasAmazon(listas).map((dela) => [dela.superado, dela.comoCorrigir]);
    expect(lido(velho, velho)).toEqual([[true, null]]);
    // The text of the old one would say that it is old.
    expect(lido(velho, novo)).toEqual([[false, 'Do this.']]);
    expect(lido(novo, velho)).toEqual([[false, 'Do this.']]);
  });

  it('have the highest level of those that still count, and keep every answer', () => {
    const dela = (nivel: 'erro' | 'aviso', superado: boolean) =>
      linha(T.amazon, { nivel, superado, amazon: [resposta(nivel, `${nivel} ${superado}`)] });
    const lido = (...listas: ProblemaFichaAmazon[]) =>
      juntarProblemasAmazon(listas).map((r) => [r.nivel, r.superado, r.amazon.length]);
    const [erroVelho, avisoVelho] = [dela('erro', true), dela('aviso', true)];
    const [erroNovo, avisoNovo] = [dela('erro', false), dela('aviso', false)];
    // An old error says nothing beside a warning that still counts, in any order.
    expect(lido(erroVelho, avisoNovo)).toEqual([['aviso', false, 2]]);
    expect(lido(avisoNovo, erroVelho)).toEqual([['aviso', false, 2]]);
    expect(lido(erroVelho, avisoNovo, avisoVelho)).toEqual([['aviso', false, 3]]);
    // NEAR-MISS: with an error that still counts it is an error, and all old ones keep the highest.
    expect(lido(avisoVelho, erroNovo)).toEqual([['erro', false, 2]]);
    expect(lido(erroVelho, avisoNovo, erroNovo)).toEqual([['erro', false, 3]]);
    expect(lido(avisoVelho, erroVelho)).toEqual([['erro', true, 2]]);
    expect(lido(erroVelho, avisoVelho)).toEqual([['erro', true, 2]]);
  });

  /** Two rows made with one id, whatever they mark. */
  const comUmId = (partes: Mudancas): ProblemaFichaAmazon => ({
    ...linha(T.amazon, partes),
    id: 'one id',
  });

  it('take nothing else from an old one: not the title, the click or the marks', () => {
    const velho = comUmId({ superado: true, titulo: 'Old', atributos: ['peso', 'cor'] });
    const novo = comUmId({ titulo: 'New', falta: true });
    const dela = { ...{ titulo: 'New', falta: true, atributos: ['cor'] }, destino: novo.destino };
    expect(novo.ordem).not.toBe(velho.ordem);
    for (const listas of [
      [velho, novo],
      [novo, velho],
      [velho, novo, velho],
    ]) {
      expect(juntarProblemasAmazon(listas)).toMatchObject([{ ...dela, ordem: novo.ordem }]);
    }
    // NEAR-MISS: of two that count, and of two that are old, the marks are joined.
    const outro = comUmId({ atributos: ['peso'] });
    expect(juntarProblemasAmazon([novo, outro])[0]?.atributos).toEqual(['peso', 'cor']);
    const outroVelho = comUmId({ superado: true });
    expect(juntarProblemasAmazon([outroVelho, velho])[0]?.atributos).toEqual(['peso', 'cor']);
  });

  it('are only missing when each of them is, in any order', () => {
    const vazio = comUmId({ falta: true, nivel: N.aviso, comoCorrigir: 'Fill in.' });
    const errado = comUmId({ comoCorrigir: 'Correct.' });
    const lido = (...listas: ProblemaFichaAmazon[]) =>
      juntarProblemasAmazon(listas).map((r) => [r.falta, r.nivel, r.comoCorrigir]);
    expect(lido(vazio, errado)).toEqual([[false, 'erro', 'Correct.']]);
    expect(lido(errado, vazio)).toEqual([[false, 'erro', 'Correct.']]);
    expect(lido(vazio, vazio)).toEqual([[true, 'aviso', 'Fill in.']]);
    // Of two alike, the first speaks.
    const outro = comUmId({ comoCorrigir: 'Correct it too.' });
    expect(lido(errado, outro)).toEqual([[false, 'erro', 'Correct.']]);
    // An old one says nothing of what is there now.
    expect(lido({ ...errado, superado: true }, vazio)).toEqual([[true, 'aviso', 'Fill in.']]);
  });

  it('say every listing that has it, each once', () => {
    const doisTemas = ['f2', 'f1', 'f2'].map((dela) => ({ ...doTema('erro'), chaves: [dela] }));
    expect(juntarProblemasAmazon(doisTemas)).toMatchObject([{ chave: null, chaves: ['f2', 'f1'] }]);
    expect(falta).toMatchObject({ chave: 'f1', chaves: ['f1'] });
  });

  it('two listings, two places or two kinds are two rows', () => {
    const outra = linha(T.regra, { falta: true, chave: 'f2' });
    const outroLugar = linha(T.regra, { falta: true, lugares: [['cor', 1]] });
    const sku = linha(T.skuRecusado, { atributos: [] });
    const repetido = linha(T.skuRepetido, { atributos: [] });
    expect(juntarProblemasAmazon([falta, outroLugar, sku, repetido], [outra])).toHaveLength(5);
  });
});

describe('a value nobody can read', () => {
  const ilegivel = linha(T.ilegivel);

  it('replaces every "fill in" about that field, in that listing', () => {
    expect(resumo([falta, ilegivel], [eixo('erro')])).toEqual(['f1 ilegivel erro 0']);
    const dentro = linha(T.regra, { falta: true, lugares: [['cor', 0, 'tipo']] });
    expect(resumo([dentro, ilegivel])).toEqual(['f1 ilegivel erro 0']);
  });

  it('replaces nothing else', () => {
    const errado = linha(T.regra);
    const outra = linha(T.regra, { falta: true, chave: 'f2' });
    const outroCampo = linha(T.regra, { falta: true, atributos: ['peso'] });
    // A choice between a field nobody can read and an empty one is still open.
    const escolha = linha(T.regra, { falta: true, atributos: ['cor', 'peso'] });
    for (const dela of [errado, outra, outroCampo, escolha]) {
      expect(juntarProblemasAmazon([ilegivel, dela])).toHaveLength(2);
    }
  });
});

describe('a missing value of the theme', () => {
  it('replaces the "fill in" of the validator, and keeps its own level', () => {
    expect(resumo([falta], [eixo('aviso')])).toEqual(['f1 eixo-sem-valor aviso 0']);
    expect(resumo([falta], [eixo('erro')])).toEqual(['f1 eixo-sem-valor erro 0']);
  });

  it('one that marks no attribute stays: no other row can say it better', () => {
    const semMarca = linha(T.eixoSemValor, { falta: true, atributos: [], titulo: 'name' });
    expect(juntarProblemasAmazon([semMarca, linha(T.ilegivel)])).toHaveLength(2);
    expect(juntarProblemasAmazon([semMarca])).toHaveLength(1);
  });

  it('not the one about a part of that field, nor a wrong value, nor another listing', () => {
    const dentro = linha(T.regra, { falta: true, lugares: [['cor', 0, 'tipo']] });
    const outra = linha(T.regra, { falta: true, chave: 'f2' });
    for (const dela of [dentro, linha(T.regra), outra]) {
      expect(juntarProblemasAmazon([dela], [eixo('erro')])).toHaveLength(2);
    }
  });
});

describe('the "missing" of Amazon', () => {
  it('goes into the row that says it, with the highest level and its own', () => {
    expect(resumo([falta], [daAmazon('erro')])).toEqual(['f1 regra erro 1']);
    expect(resumo([falta], [eixo('aviso')], [daAmazon('erro')])).toEqual([
      'f1 eixo-sem-valor erro 1',
    ]);
    expect(resumo([falta], [eixo('aviso')], [daAmazon('aviso')])).toEqual([
      'f1 eixo-sem-valor aviso 1',
    ]);
    expect(resumo([linha(T.ilegivel), falta], [daAmazon('aviso')])).toEqual(['f1 ilegivel erro 1']);
    const [uma] = juntarProblemasAmazon([falta], [daAmazon('aviso')]);
    expect(uma).toMatchObject({ nivel: 'erro', amazon: [{ nivel: 'aviso' }] });
  });

  it('is not lost when the family comes later, and the row it went into is replaced', () => {
    for (const mudancas of [{}, { lugares: [['cor', 0]] }]) {
      const antes = juntarProblemasAmazon([falta], [daAmazon('erro', mudancas)]);
      expect(resumo(antes, [eixo('aviso')])).toEqual(['f1 eixo-sem-valor erro 1']);
      expect(resumo(antes, [linha(T.ilegivel, { nivel: 'aviso' })])).toEqual([
        'f1 ilegivel erro 1',
      ]);
    }
    // Its own level, and not the level of the row it was in.
    const brando = juntarProblemasAmazon([falta], [daAmazon('aviso')]);
    expect(resumo(brando, [eixo('aviso')])).toEqual(['f1 eixo-sem-valor aviso 1']);
  });

  it('goes into its own row before a shared one, also when that one asks for less', () => {
    const [deUm, deVarios] = [
      linha(T.regra, { falta: true, atributos: ['cor', 'peso'] }),
      linha(T.temaAusente, { chave: null }),
    ];
    for (const listas of [
      [deUm, deVarios],
      [deVarios, deUm],
    ]) {
      expect(resumo(listas, [daAmazon('erro')])).toEqual([
        ...['null tema-ausente erro 0', 'f1 regra erro 1'],
      ]);
    }
  });

  it('goes into the row that asks for the least; of two alike, always the same one', () => {
    const [so, comPeso, comFoto] = [['cor'], ['cor', 'peso'], ['cor', 'item_package_weight']].map(
      (atributos) => linha(T.regra, { falta: true, atributos, titulo: atributos.join(' ') }),
    ) as [ProblemaFichaAmazon, ProblemaFichaAmazon, ProblemaFichaAmazon];
    const quem = (...deles: readonly ProblemaFichaAmazon[]) =>
      juntarProblemasAmazon(deles, [daAmazon('erro')])
        .filter(({ amazon }) => amazon.length > 0)
        .map(({ titulo }) => titulo);
    expect(quem(comPeso, so, comFoto)).toEqual(['cor']);
    expect(quem(comPeso, comFoto)).toHaveLength(1);
    expect(quem(comPeso, comFoto)).toEqual(quem(comFoto, comPeso));
  });

  it('goes into its own row, and not into the shared one of the same field', () => {
    const comum = linha(T.semPeso, { chave: null, falta: true });
    expect(resumo([comum, falta], [daAmazon('erro')])).toEqual([
      'null sem-peso erro 0',
      'f1 regra erro 1',
    ]);
  });

  it.each([T.semCampo, T.temaAusente])('goes into the row that asks for it: %s', (tipo) => {
    expect(resumo([linha(tipo)], [daAmazon('erro')])).toEqual([`f1 ${tipo} erro 1`]);
  });

  it('does not go into the row of a value that is only to be discarded', () => {
    expect(resumo([linha(T.naoEnviado, { nivel: 'aviso' })], [daAmazon('erro')])).toHaveLength(2);
  });

  it('two answers about one field are in one row', () => {
    const respostas = [daAmazon('erro', {}, 'a'), daAmazon('erro', { lugares: [['cor', 0]] }, 'b')];
    expect(resumo([falta], respostas)).toEqual(['f1 regra erro 2']);
    // Its names are enough, wherever it leads.
    const doPreco = daAmazon('erro', { destino: produto(CALCULO_AMAZON.preco) });
    expect(resumo([falta], [doPreco])).toEqual(['f1 regra erro 1']);
    // One text with another code, or another level, is another answer.
    const amazon = [resposta('erro'), resposta('erro', 'invented', '2'), resposta('aviso')];
    expect(resumo([falta], [daAmazon('erro', { amazon })])).toEqual(['f1 regra erro 3']);
  });

  it.each([
    [T.semPeso, CALCULO_AMAZON.pacote],
    [T.semMedidas, CALCULO_AMAZON.pacote],
    [T.kitSemCalculo, CALCULO_AMAZON.pacote],
    [T.semPreco, CALCULO_AMAZON.preco],
    [T.precoInvertido, CALCULO_AMAZON.preco],
  ])('goes into the produto row: %s', (tipo, calculo) => {
    const atributos = ['item_package_weight'];
    const destino = produto(calculo);
    const doErp = linha(tipo, { atributos, destino });
    expect(resumo([doErp], [daAmazon('erro', { atributos, destino, falta: false })])).toEqual([
      `f1 ${tipo} erro 1`,
    ]);
  });

  it('with no name, goes into the row about the same thing in the produto', () => {
    const semNome = daAmazon('erro', { atributos: [], destino: produto(CALCULO_AMAZON.foto) });
    const semFoto = (chave: string | null) =>
      linha(T.semFoto, { ...{ chave, atributos: [] }, destino: produto(CALCULO_AMAZON.foto) });
    expect(resumo([semFoto('f1')], [semNome])).toEqual(['f1 sem-foto erro 1']);
    // The photo of the parent, which this listing shows too.
    expect(resumo([semFoto(null)], [semNome])).toEqual(['null sem-foto erro 1']);
    expect(resumo([semFoto('f2')], [semNome])).toHaveLength(2);
    // A shared row that is about others: the component of another kit.
    expect(resumo([{ ...semFoto(null), chaves: ['f2'] }], [semNome])).toHaveLength(2);
    const outroSku = { ...semFoto(null), chaves: ['f2'] };
    expect(resumo([semFoto(null), outroSku], [semNome])).toEqual(['null sem-foto erro 1']);
    const doPreco = { atributos: [], destino: produto(CALCULO_AMAZON.preco) };
    expect(resumo([linha(T.semPreco, doPreco)], [semNome])).toHaveLength(2);
    // The account has no price table: what is missing is the price.
    const semTabela = linha(T.semTabelaPreco, { atributos: [], destino: { tipo: 'conta' } });
    expect(resumo([semTabela], [daAmazon('erro', doPreco)])).toEqual([
      'f1 sem-tabela-preco erro 1',
    ]);
    expect(resumo([semTabela], [semNome])).toHaveLength(2);
    // It names the attribute too, and the row about the account does not.
    const comNome = linha(T.semTabelaPreco, { destino: { tipo: 'conta' } });
    expect(resumo([comNome], [daAmazon('erro', { destino: doPreco.destino })])).toEqual([
      'f1 sem-tabela-preco erro 1',
    ]);
  });

  it('that says nothing of what is missing stays', () => {
    const destino = { tipo: 'nao-localizado' as const };
    const perdida = daAmazon('erro', { atributos: [], destino });
    expect(resumo([perdida])).toEqual(['f1 amazon-falta erro 1']);
  });

  it('stays a row of its own when some name of it is not covered', () => {
    const dois = daAmazon('erro', { atributos: ['cor', 'peso'] });
    expect(resumo([falta], [dois])).toEqual(['f1 amazon-falta erro 1', 'f1 regra erro 0']);
    const peso = linha(T.regra, { falta: true, atributos: ['peso'] });
    expect(resumo([falta, peso], [dois])).toEqual(['f1 regra erro 1', 'f1 regra erro 1']);
  });

  it('is not the same fault as a wrong value, a bad photo, an old answer or another answer', () => {
    const foto = { atributos: [], destino: produto(CALCULO_AMAZON.foto) };
    const pares: readonly (readonly [ProblemaFichaAmazon, ProblemaFichaAmazon])[] = [
      [linha(T.regra), daAmazon('erro')],
      [linha(T.fotoSemArquivo, foto), daAmazon('erro', foto)],
      [linha(T.semFoto, foto), linha(T.amazon, { ...foto, amazon: [resposta('erro')] })],
      [falta, daAmazon('erro', { superado: true })],
      [falta, daAmazon('erro', { chave: 'f2' })],
      [linha(T.amazon), daAmazon('erro')],
    ];
    for (const par of pares) expect(juntarProblemasAmazon(par)).toHaveLength(2);
  });
});

describe('what the validator says of a computed value', () => {
  const peso = { atributos: ['item_package_weight'], destino: produto(CALCULO_AMAZON.pacote) };
  const daRegra = linha(T.regra, peso);

  it('is the row of the produto, for the listings that row speaks of', () => {
    for (const dela of [daRegra, linha(T.calculoAusente, peso)]) {
      expect(resumo([dela], [linha(T.semPeso, { ...peso, nivel: 'aviso' })])).toEqual([
        'f1 sem-peso aviso 0',
      ]);
    }
    const deVarios = { ...linha(T.semPeso, { ...peso, chave: null }), chaves: ['f1', 'f2'] };
    const dosDois = [daRegra, linha(T.regra, { ...peso, chave: 'f2' })];
    expect(resumo(dosDois, [deVarios])).toEqual(['null sem-peso erro 0']);
    expect(resumo(dosDois, [{ ...deVarios, chaves: ['f1'] }])).toEqual([
      ...['null sem-peso erro 0', 'f2 regra erro 0'],
    ]);
  });

  it('a photo with no file: only when there is no main photo, and that row leads to it', () => {
    const foto = {
      ...{ atributos: ['main_product_image_locator'], destino: produto(CALCULO_AMAZON.foto) },
    };
    const semArquivo = linha(T.fotoSemArquivo, { ...foto, chave: null });
    const semPrincipal = linha(T.calculoAusente, foto);
    const dasDuas = { ...semArquivo, chaves: ['f1', 'f2'] };
    expect(resumo([semPrincipal], [dasDuas])).toEqual(['null foto-sem-arquivo erro 0']);
    expect(resumo([semPrincipal], [{ ...semArquivo, chaves: ['f2'] }])).toHaveLength(2);
    // There is one, and the validator refuses it: the photo with no file is another.
    expect(resumo([linha(T.regra, foto)], [dasDuas])).toHaveLength(2);
  });

  it('stays when nobody says why, or when it asks for more', () => {
    expect(resumo([daRegra])).toHaveLength(1);
    expect(resumo([linha(T.calculoAusente, peso)])).toHaveLength(1);
    const medidas = { ...peso, atributos: ['item_package_dimensions'] };
    expect(resumo([daRegra], [linha(T.semMedidas, medidas)])).toHaveLength(2);
    const umDosDois = linha(T.regra, { ...peso, atributos: [...peso.atributos, 'cor'] });
    expect(resumo([umDosDois], [linha(T.semPeso, peso)])).toHaveLength(2);
    // A person types this one.
    expect(resumo([linha(T.regra, { atributos: ['cor'] })], [linha(T.ilegivel)])).toHaveLength(2);
  });
});

describe('the order', () => {
  it('errors first, then what is shared, the listings as given, and the page', () => {
    const l = (chave: string | null, atributos: string[], nivel: 'erro' | 'aviso' = 'erro') =>
      // Another kind for a warning: the level alone does not make another fault.
      linha(nivel === 'erro' ? T.regra : T.naoEnviado, { chave, atributos, nivel });
    const f2 = [l('f2', ['cor'], 'aviso'), l('f2', ['cor']), l('f2', ['peso']), l('f2', [])];
    const f1 = [l('f1', ['velho'], 'aviso'), l('f1', ['cor'], 'aviso'), l(null, ['cor'])];
    const lista = juntarProblemasAmazon(f2, f1);
    expect(lista.map(({ atributos, chave, nivel }) => [nivel, chave, ...atributos])).toEqual([
      ['erro', null, 'cor'],
      ['erro', 'f2'],
      ['erro', 'f2', 'peso'],
      ['erro', 'f2', 'cor'],
      ['aviso', 'f2', 'cor'],
      ['aviso', 'f1', 'cor'],
      ['aviso', 'f1', 'velho'],
    ]);
    // Also for a listing whose first row is only a warning.
    expect(juntarProblemasAmazon(lista)).toEqual(lista);
    expect(juntarProblemasAmazon(lista, lista)).toEqual(lista);
  });

  it('keeps the order of the source inside one attribute', () => {
    const delas = [
      ['cor', 2],
      ['cor', 0],
      ['cor', 1],
    ].map((lugar) => linha(T.regra, { lugares: [lugar] }));
    expect(juntarProblemasAmazon(delas)).toEqual(delas);
  });
});

describe('a value the validator misses', () => {
  it('leaves the answer of Amazon in its own row, which knows the produto to correct', () => {
    const [peso, pacote] = [{ atributos: ['item_package_weight'] }, produto(CALCULO_AMAZON.pacote)];
    const ausente = linha(T.calculoAusente, { ...peso, destino: pacote });
    const dela = daAmazon('aviso', { ...peso, destino: pacote });
    const semPeso = linha(T.semPeso, { ...peso, chave: null, destino: pacote });
    expect(resumo([ausente], [dela])).toEqual([
      ...['f1 calculo-ausente erro 0', 'f1 amazon-falta aviso 1'],
    ]);
    // The produto's row says what is missing, so it takes the answer and replaces the other.
    expect(resumo([ausente], [dela], [semPeso])).toEqual(['null sem-peso erro 1']);
    expect(resumo(juntarProblemasAmazon([ausente], [dela]), [semPeso])).toEqual([
      'null sem-peso erro 1',
    ]);
  });
});

describe('what a row marks', () => {
  it('attributes in page order, with the section of the first', () => {
    expect(marcar(['cor', 'peso', 'cor'])).toEqual({
      ...{ atributos: ['peso', 'cor'], ordem: 0 },
      secao: { id: 'detalhes', titulo: 'Detalhes' },
    });
    expect(marcar([])).toEqual({ atributos: [], ordem: -1, secao: null });
    // Not in the type: after everything, in the last section.
    expect(marcar(['velho'])).toEqual({
      ...{ atributos: ['velho'], ordem: 4, secao: { id: 'outros', titulo: 'Outros' } },
    });
    expect(marcar(['velho', 'cor']).atributos).toEqual(['cor', 'velho']);
  });

  it('every kind has a name', () => {
    expect(Object.values(T).sort()).toEqual([...tipoProblemaFichaAmazonSchema.options].sort());
  });
});
