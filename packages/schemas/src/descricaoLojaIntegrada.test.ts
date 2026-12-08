import { describe, expect, it } from 'vitest';
import {
  comporDescricaoLi,
  compararDescricaoLi,
  descricaoGrandeDemaisLi,
  linhasVisiveisLi,
  mesmaDescricaoVisivelLi,
  tabelaContidaLi,
  textoEmBrancoLi,
  textoParaHtmlLi,
  type FontesDescricaoLi,
  type TabelaDaDescricaoLi,
} from './descricaoLojaIntegrada';

describe('textoParaHtmlLi', () => {
  it.each([
    ['a\nb', 'a<br/>b'],
    ['a\r\nb\rc', 'a<br/>b<br/>c'],
    ['a <b>b</b>\nc', 'a <b>b</b><br/>c'],
    ['P&B', 'P&amp;B'],
    ['a &nbsp b', 'a &amp;nbsp b'],
    ['use < 40 graus > 10', 'use &lt; 40 graus &gt; 10'],
    ['a <3 b', 'a &lt;3 b'],
    ['<pre>a</pre>\nb', '<pre>a</pre><br/>b'],
    ['<link x>\n<bdi>a</bdi>', '<link x><br/><bdi>a</bdi>'],
  ])('changes %j into %j', (texto, html) => {
    expect(textoParaHtmlLi(texto)).toBe(html);
  });

  it.each([
    '<p>a</p>\n<p>b</p>',
    'Caf&eacute; &#233; &#xE9;',
    'a & b<br>\nc',
    'a\n<H2 class="x">b</H2>',
    '',
  ])('leaves %j as it is', (texto) => {
    expect(textoParaHtmlLi(texto)).toBe(texto);
  });

  it('a text with tags is never escaped', () => {
    expect(textoParaHtmlLi('<b>P&B</b> < 5')).toBe('<b>P&B</b> < 5');
  });

  it('a break inside a tag, a comment, a style or a script stays; the one outside changes', () => {
    expect(textoParaHtmlLi('<a\nhref="x">k</a>\nz')).toBe('<a\nhref="x">k</a><br/>z');
    expect(textoParaHtmlLi('<style>\n.a{}\n</style><b>k</b>\nz')).toBe(
      '<style>\n.a{}\n</style><b>k</b><br/>z',
    );
    expect(textoParaHtmlLi('<!--\n<p>x</p>\n-->\nz')).toBe('<!--\n<p>x</p>\n--><br/>z');
    expect(textoParaHtmlLi('<SCRIPT>\nif (a<b) x();\n</Script >\nz')).toBe(
      '<SCRIPT>\nif (a<b) x();\n</Script ><br/>z',
    );
  });

  // CI runners are several times slower.
  it('is idempotent over mixed samples', { timeout: 30_000 }, () => {
    const partes = [
      ...[
        '<b>',
        '</b>',
        '<b',
        '>',
        '<',
        '&',
        '&amp;',
        '\n',
        '\r\n',
        '\r',
        'a',
        ' ',
        '<p>',
        '<br/>',
      ],
      ...[';', '#', '&#39;', '"', '<!--', '-->', '<!-->', '<style>', '</style>', '<script'],
      ...['</script>', '<a href="x\ny">'],
    ];
    let semente = 7;
    const sorteio = (n: number) => {
      semente = (semente * 48271) % 2147483647;
      return semente % n;
    };
    for (let i = 0; i < 5_000; i += 1) {
      const texto = Array.from(
        { length: 1 + sorteio(8) },
        () => partes[sorteio(partes.length)],
      ).join('');
      const html = textoParaHtmlLi(texto);
      expect(textoParaHtmlLi(html), JSON.stringify(texto)).toBe(html);
    }
  });
});

describe('linhasVisiveisLi', () => {
  it('cuts at line tags, drops the others, collapses white space and drops empty lines', () => {
    expect(linhasVisiveisLi('<div> a  <b>b</b>\tc</div><p></p><ul><li>d<li>E</ul>')).toEqual([
      'a b c',
      'd',
      'E',
    ]);
  });

  it('decodes entities once', () => {
    expect(linhasVisiveisLi('&uacute;&#233;&#xE9;&ndash;&yuml;&Agrave;')).toEqual(['úéé–ÿÀ']);
    expect(linhasVisiveisLi('&amp;nbsp;')).toEqual(['&nbsp;']);
    expect(linhasVisiveisLi('a&nbsp;&nbsp;b')).toEqual(['a b']);
    expect(linhasVisiveisLi('&lt;p&gt;a')).toEqual(['<p>a']);
  });

  it.each(['&#0;', '&#xD800;', '&#1114112;', '&naoexiste;', '&constructor;'])(
    'leaves %j as text',
    (entidade) => {
      expect(linhasVisiveisLi(entidade)).toEqual([entidade]);
    },
  );

  it('knows the 96 Latin-1 names, from the first to the last code', () => {
    // A name missing in the middle would move every later one.
    const nomes = [
      ...['iexcl', 'cent', 'laquo', 'sup2', 'ordm', 'iquest', 'Agrave', 'Ccedil', 'Ntilde'],
      ...['times', 'szlig', 'agrave', 'ccedil', 'ntilde', 'divide', 'yuml'],
    ];
    expect(linhasVisiveisLi(nomes.map((n) => `&${n};`).join(''))).toEqual(['¡¢«²º¿ÀÇÑ×ßàçñ÷ÿ']);
  });

  it('a comment, a style and a script are never text, whatever they hold', () => {
    expect(linhasVisiveisLi('<p>a<!-- x > y <p>z</p> -->b</p>')).toEqual(['ab']);
    expect(linhasVisiveisLi('<STYLE>p > a{}</Style ><script>"<p>x</p>"</script>c')).toEqual(['c']);
  });

  it('one that never ends is an ordinary tag: its text shows', () => {
    expect(linhasVisiveisLi('<style>a{} <p>b</p>')).toEqual(['a{}', 'b']);
    expect(linhasVisiveisLi('<styles>a</styles>')).toEqual(['a']);
    expect(linhasVisiveisLi('<!-->a<p>b</p> -->')).toEqual(['a', 'b', '-->']);
  });
});

describe('textoEmBrancoLi', () => {
  it.each([
    null,
    '',
    ' \n',
    '&nbsp;',
    '<p><br/></p>',
    '<p><br></p>',
    '<p><br /></p>',
    '<p>&nbsp;</p>',
    '<!-- x -->',
    '<!-- <p>x</p> -->',
    '<!-- <img src="x"> -->',
    '<p><style>a{}</style></p>',
    '</video>',
  ])('%j is blank', (texto) => {
    expect(textoEmBrancoLi(texto)).toBe(true);
  });

  it.each([
    '<p><img src="x"></p>',
    '<IMG src="x"/>',
    '<iframe src="y"></iframe>',
    '<video><source src="y"></video>',
    '<embed src="y">',
    '<object data="y"></object>',
    '<p>.</p>',
    '<!-- x --><p>a</p>',
    '<style>a{}</style><img src="x">',
    '<styles>a</styles>',
    '<!-- a',
  ])('NEAR-MISS: %j is not blank', (texto) => {
    expect(textoEmBrancoLi(texto)).toBe(false);
  });
});

describe('tabelaContidaLi', () => {
  const DUAS = 'Busto 90\nCintura 70';
  const UMA = 'Tamanho único';

  it.each([
    [DUAS, 'H<br/><br/>Busto 90<br/>Cintura 70'],
    [DUAS, '<p>H</p><p>Busto 90</p><p><b>Cintura</b> 70</p>'],
    [DUAS, 'H<br />Busto&nbsp;90<br /><br />Cintura  70<br />Lavar à mão'],
    [DUAS, 'Busto 90<br/>Cintura 70<br/>Quadril 95'],
    [DUAS, '<p>Busto\n90</p><p>Cintura 70</p>'],
    [DUAS, 'H\nBusto 90\r\nCintura 70'],
    [UMA, 'H<br/>Tamanho único'],
    [UMA, '<p>Tamanho &uacute;nico</p><p>H</p>'],
  ])('EQUAL: the chart %j is in %j', (tabela, base) => {
    expect(tabelaContidaLi(base, tabela)).toBe(true);
  });

  it.each([
    [DUAS, 'H  Busto 90 Cintura 70'],
    [DUAS, '<p>H\nBusto 90\nCintura 70</p>'],
    [DUAS, 'H<br/>Busto 90<br/>Cintura 71'],
    [DUAS, 'H<br/>Busto 90<br/>Cintura 700'],
    [DUAS, 'Busto 90'],
    [DUAS, 'Cintura 70<br/>Busto 90'],
    [DUAS, 'Busto 90<br/>Ombro 40<br/>Cintura 70'],
    [DUAS, 'busto 90<br/>cintura 70'],
    [DUAS, 'Medidas: Busto 90<br/>Cintura 70'],
    [DUAS, 'H<!-- <br/>Busto 90<br/>Cintura 70 -->'],
    [DUAS, ''],
    [UMA, 'H Tamanho único'],
    [UMA, 'Tamanho único, veste 38 a 42'],
    [UMA, 'Tamanho unico'],
  ])('NEAR-MISS: the chart %j is not in %j', (tabela, base) => {
    expect(tabelaContidaLi(base, tabela)).toBe(false);
  });

  it('a chart without a visible line is never contained', () => {
    expect(tabelaContidaLi('a<img src="t">', '<img src="t">')).toBe(false);
    expect(tabelaContidaLi('a', '')).toBe(false);
    expect(tabelaContidaLi('', '')).toBe(false);
  });
});

describe('comporDescricaoLi', () => {
  const TABELA: TabelaDaDescricaoLi = { tipo: 'tabela', texto: 'Busto 90\nCintura 70' };
  const fontes = (f: Partial<FontesDescricaoLi>): FontesDescricaoLi => ({
    propria: null,
    erp: null,
    tabela: { tipo: 'sem-tabela' },
    ...f,
  });
  const BRANCO = '<p><br/></p>';

  it('the text of this store wins over the ERP text, and the chart goes after an empty line', () => {
    const f = fontes({ propria: 'Da loja', erp: 'Do ERP', tabela: TABELA });
    for (const primeira of [true, false]) {
      expect(comporDescricaoLi(f, primeira)).toEqual({
        tipo: 'texto',
        html: 'Da loja<br/><br/>Busto 90<br/>Cintura 70',
        base: 'propria',
        tabela: 'adicionada',
      });
    }
  });

  it.each([null, '', BRANCO, '<p>&nbsp;</p>'])(
    'a blank store text (%j) leaves the ERP text',
    (propria) => {
      expect(comporDescricaoLi(fontes({ propria, erp: 'P&B\nnovo' }), false)).toEqual({
        tipo: 'texto',
        html: 'P&amp;B<br/>novo',
        base: 'erp',
        tabela: 'sem-tabela',
      });
    },
  );

  it('NEAR-MISS: a store text that is only an image is a text', () => {
    const propria = '<p><img src="x"></p>';
    expect(comporDescricaoLi(fontes({ propria, erp: 'Do ERP' }), false)).toMatchObject({
      html: propria,
      base: 'propria',
    });
  });

  it.each([null, '', BRANCO])('a blank chart (%j) adds nothing', (texto) => {
    const tabela: TabelaDaDescricaoLi = { tipo: 'tabela', texto };
    expect(comporDescricaoLi(fontes({ erp: 'a', tabela }), false)).toEqual({
      tipo: 'texto',
      html: 'a',
      base: 'erp',
      tabela: 'sem-tabela',
    });
  });

  it('a chart that is only an image is added', () => {
    const tabela: TabelaDaDescricaoLi = { tipo: 'tabela', texto: '<img src="t">' };
    expect(comporDescricaoLi(fontes({ erp: 'a', tabela }), false)).toMatchObject({
      html: 'a<br/><br/><img src="t">',
      tabela: 'adicionada',
    });
  });

  it('a base that holds the chart goes alone; one with an older chart keeps it and gets the new one', () => {
    const comA = 'H<br/>Busto 90<br/>Cintura 70<br/>Fim';
    expect(comporDescricaoLi(fontes({ erp: comA, tabela: TABELA }), false)).toEqual({
      tipo: 'texto',
      html: comA,
      base: 'erp',
      tabela: 'ja-no-texto',
    });
    const tabela: TabelaDaDescricaoLi = { tipo: 'tabela', texto: 'Busto 92' };
    expect(comporDescricaoLi(fontes({ erp: comA, tabela }), false)).toMatchObject({
      html: `${comA}<br/><br/>Busto 92`,
      tabela: 'adicionada',
    });
    // Without a chart in the base, only the new one is there.
    expect(comporDescricaoLi(fontes({ erp: 'H', tabela }), false)).toMatchObject({
      html: 'H<br/><br/>Busto 92',
    });
  });

  it.each(['a', null])(
    'a chart that cannot be read stops the description, with the base %j',
    (erp) => {
      for (const primeira of [true, false]) {
        expect(
          comporDescricaoLi(fontes({ erp, tabela: { tipo: 'nao-encontrada' } }), primeira),
        ).toEqual({ tipo: 'tabela-nao-encontrada' });
      }
    },
  );

  it('no base: a first publish sends the chart alone, an edit sends nothing', () => {
    const f = fontes({ propria: BRANCO, erp: '', tabela: TABELA });
    expect(comporDescricaoLi(f, true)).toEqual({
      tipo: 'texto',
      html: 'Busto 90<br/>Cintura 70',
      base: 'nenhuma',
      tabela: 'adicionada',
    });
    expect(comporDescricaoLi(f, false)).toEqual({ tipo: 'sem-texto' });
  });

  it('no base and no chart: nothing to send', () => {
    for (const primeira of [true, false]) {
      expect(comporDescricaoLi(fontes({}), primeira)).toEqual({ tipo: 'sem-texto' });
      const tabela: TabelaDaDescricaoLi = { tipo: 'tabela', texto: BRANCO };
      expect(comporDescricaoLi(fontes({ tabela }), primeira)).toEqual({ tipo: 'sem-texto' });
    }
  });

  it('every base goes whole, first, and a composed text used as the base does not grow', () => {
    const bases = [
      ...['H', '  H\n\n', 'P&B < 5', 'a <b>b</b>\nc', '<p>H</p>\n', '<p>H</p><p>Busto 90</p>'],
      ...['H Busto 90 Cintura 70', '<img src="x">', '<b>H</b> <a', 'H <!-- nota', '<!-- nota -->H'],
    ];
    for (const erp of bases) {
      for (const texto of ['Busto 90\nCintura 70', 'Tamanho <b>único</b>', '<p>P&amp;B</p>']) {
        const composta = comporDescricaoLi(
          fontes({ erp, tabela: { tipo: 'tabela', texto } }),
          false,
        );
        if (composta.tipo !== 'texto') throw new Error(`sem texto: ${erp}`);
        expect(composta.html.startsWith(textoParaHtmlLi(erp))).toBe(true);
        const outraVez = fontes({ propria: composta.html, tabela: { tipo: 'tabela', texto } });
        expect(comporDescricaoLi(outraVez, false)).toEqual({
          tipo: 'texto',
          html: composta.html,
          base: 'propria',
          tabela: 'ja-no-texto',
        });
      }
    }
  });
});

describe('descricaoGrandeDemaisLi', () => {
  it('counts UTF-8 bytes: 102,400 pass, one more does not', () => {
    expect(descricaoGrandeDemaisLi('a'.repeat(102_400))).toBe(false);
    expect(descricaoGrandeDemaisLi('a'.repeat(102_401))).toBe(true);
    expect(descricaoGrandeDemaisLi('é'.repeat(51_200))).toBe(false);
    expect(descricaoGrandeDemaisLi('é'.repeat(51_201))).toBe(true);
  });
});

describe('mesmaDescricaoVisivelLi', () => {
  it.each([
    ['a<br/>b', 'a<br />b'],
    ['a<br/>b', '<p>a</p>\n<p>b</p>'],
    ['P&amp;B é', 'P&B &eacute;<br>'],
    ['a<img src="x?a=1&b=2">', 'a<img class="k" SRC=\'x?a=1&amp;b=2\' />'],
    ['<a href="y">k</a>', '<a title="t" href=y>k</a>'],
    // Not an address: another attribute, another tag.
    ['<img src="x" data-src="1">', '<img src="x" data-src="2">'],
    ['<b src="1">a</b>', '<b>a</b>'],
  ])('EQUAL: %j and %j', (a, b) => {
    expect(mesmaDescricaoVisivelLi(a, b)).toBe(true);
    expect(mesmaDescricaoVisivelLi(b, a)).toBe(true);
  });

  it.each([
    ['a b', 'a c'],
    ['a b', 'A b'],
    ['a<img src="x"><img src="y">', 'a<img src="x">'],
    ['a<img src="x"><img src="y">', 'a<img src="y"><img src="x">'],
    ['a<img src="x">', 'a<img src="X">'],
    ['a<img src="x">', 'a<a href="x"></a>'],
    ['a<img src="x">', 'a<!-- <img src="x"> -->'],
    ['<a href="x">k</a>', '<a href="z">k</a>'],
    ['<object data="x"></object>', '<object data="y"></object>'],
    ['<video><source src="x"></video>', '<video></video>'],
  ])('NEAR-MISS: %j and %j differ', (a, b) => {
    expect(mesmaDescricaoVisivelLi(a, b)).toBe(false);
    expect(mesmaDescricaoVisivelLi(b, a)).toBe(false);
  });
});

describe('compararDescricaoLi', () => {
  const hash = (t: string) => `h(${t})`;
  const NOSSA = 'a<br/>b';
  const DA_LOJA = 'a<br />b';
  const NEGRITO = 'a<br /><b>b</b>';
  const comparar = (
    naLoja: string | null,
    memoria: { enviada: string; devolvida: string | null } | null,
    desejada = NOSSA,
  ) => compararDescricaoLi({ desejada, naLoja, memoria, hash });
  const NAO = { igual: false, devolvida: null };
  const SIM = { igual: true, devolvida: null };

  it('no memory: only the exact text is ours', () => {
    expect(comparar(NOSSA, null)).toEqual(SIM);
    expect(comparar(DA_LOJA, null)).toEqual(NAO);
  });

  it('no description in the store is never ours', () => {
    expect(comparar(null, null)).toEqual(NAO);
    expect(comparar(null, { enviada: hash(NOSSA), devolvida: null })).toEqual(NAO);
    expect(comparar(null, { enviada: hash(NOSSA), devolvida: hash(DA_LOJA) })).toEqual(NAO);
    expect(comparar('', { enviada: hash(NOSSA), devolvida: null })).toEqual(NAO);
  });

  it('the first look after a write remembers the form the store gave back', () => {
    const memoria = { enviada: hash(NOSSA), devolvida: null };
    expect(comparar(DA_LOJA, memoria)).toEqual({ igual: true, devolvida: hash(DA_LOJA) });
    expect(comparar(NOSSA, memoria)).toEqual({ igual: true, devolvida: hash(NOSSA) });
  });

  it('a first look that finds other words, or one image less, remembers nothing', () => {
    expect(comparar('a<br/>c', { enviada: hash(NOSSA), devolvida: null })).toEqual(NAO);
    const comFoto = 'a<img src="x">';
    expect(comparar('a', { enviada: hash(comFoto), devolvida: null }, comFoto)).toEqual(NAO);
  });

  it('later looks: the remembered form and the exact text are ours, a new bold tag is not', () => {
    const memoria = { enviada: hash(NOSSA), devolvida: hash(DA_LOJA) };
    expect(comparar(DA_LOJA, memoria)).toEqual(SIM);
    expect(comparar(NOSSA, memoria)).toEqual(SIM);
    expect(comparar(NEGRITO, memoria)).toEqual(NAO);
    // Also when the first look was exact.
    expect(comparar(NEGRITO, { enviada: hash(NOSSA), devolvida: hash(NOSSA) })).toEqual(NAO);
  });

  it('the memory of another text does not count: our own new bold goes to the store', () => {
    const memoria = { enviada: hash(NOSSA), devolvida: hash(DA_LOJA) };
    expect(comparar(DA_LOJA, memoria, NEGRITO)).toEqual(NAO);
    expect(comparar(NOSSA, { enviada: hash(NOSSA), devolvida: null }, NEGRITO)).toEqual(NAO);
    // The exact text is ours whatever the memory says.
    expect(comparar(NEGRITO, memoria, NEGRITO)).toEqual(SIM);
  });
});

describe('hostile text', () => {
  // Quadratic scans would not end within the limit. CI runners are several times slower.
  it('200 KB of openings that never end', { timeout: 30_000 }, () => {
    const repetir = (parte: string) => parte.repeat(Math.floor(200_000 / parte.length));
    for (const parte of ['<a', '&', '<', ' ', '<!--', '<style>', '<script>', '</style']) {
      const texto = `${repetir(parte)}x`;
      expect(linhasVisiveisLi(texto).join('').endsWith('x'), parte).toBe(true);
      expect(linhasVisiveisLi(`${texto}>y`).join('').endsWith('y'), parte).toBe(true);
    }
    expect(linhasVisiveisLi(`${repetir('<style></style')}>y`)).toEqual(['y']);
    expect(mesmaDescricaoVisivelLi(`<a${repetir(' src')}>y`, `<a${repetir(' src="')}>y`)).toBe(
      false,
    );
    expect(tabelaContidaLi(repetir('a\n'), `b\n${'a\n'.repeat(50_000)}`)).toBe(false);
  });
});
