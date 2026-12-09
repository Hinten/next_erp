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
    ['Qual <?> veja', 'Qual &lt;?&gt; veja'],
    ['a <? b', 'a &lt;? b'],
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
    'a</p>\nb',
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
        '<?',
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

  it.each('p div li ul ol table tr h1 h2 h3 h4 h5 h6'.split(' '))(
    '<%s> ends a line, opening and closing',
    (tag) => {
      expect(linhasVisiveisLi(`a<${tag}>b</${tag}>c`)).toEqual(['a', 'b', 'c']);
    },
  );

  it.each(['span', 'pre', 'link', 'strong'])('NEAR-MISS: <%s> stands inside a line', (tag) => {
    expect(linhasVisiveisLi(`a<${tag}>b</${tag}>c`)).toEqual(['abc']);
  });

  it.each(['td', 'th'])('<%s> is a space inside a line, never glue', (tag) => {
    expect(linhasVisiveisLi(`a<${tag}>b</${tag}>c`)).toEqual(['a b c']);
  });

  it('drops the characters no reader sees, also inside a word', () => {
    expect(linhasVisiveisLi('\u200bCin\u00adtura&zwj;&lrm;&rlm;\u2060 7&zwnj;0')).toEqual([
      'Cintura 70',
    ]);
    expect(linhasVisiveisLi('a&ensp;b&emsp;c&thinsp;d')).toEqual(['a b c d']);
  });

  it('decodes entities once', () => {
    expect(linhasVisiveisLi('&uacute;&#233;&#xE9;&ndash;&yuml;&Agrave;')).toEqual(['úéé–ÿÀ']);
    expect(linhasVisiveisLi('&amp;nbsp;')).toEqual(['&nbsp;']);
    expect(linhasVisiveisLi('a&nbsp;&nbsp;b')).toEqual(['a b']);
    expect(linhasVisiveisLi('&lt;p&gt;a')).toEqual(['<p>a']);
  });

  it.each([
    ...['&#0;', '&#xD800;', '&#xDFFF;', '&#1114112;', '&naoexiste;', '&constructor;'],
    // A name has its case.
    ...['&NBSP;', '&EACUTE;'],
  ])('leaves %j as text', (entidade) => {
    expect(linhasVisiveisLi(entidade)).toEqual([entidade]);
  });

  it('knows the typographic names and the signs of a size chart', () => {
    expect(
      linhasVisiveisLi(
        '&quot;&apos;&ndash;&mdash;&lsquo;&rsquo;&ldquo;&rdquo;&bull;&hellip;&euro;&trade;',
      ),
    ).toEqual(['"\'–—‘’“”•…€™']);
    expect(
      linhasVisiveisLi(
        '&frac14;&frac12;&frac34;&deg;&plusmn;&sup1;&sup2;&sup3;&ordf;&ordm;&copy;&reg;',
      ),
    ).toEqual(['¼½¾°±¹²³ªº©®']);
  });

  it.each([
    ['acute', '\u0301', 'AEIOUYaeiouy'],
    ['grave', '\u0300', 'AEIOUaeiou'],
    ['circ', '\u0302', 'AEIOUaeiou'],
    ['tilde', '\u0303', 'ANOano'],
    ['uml', '\u0308', 'AEIOUaeiouy'],
    ['ring', '\u030a', 'Aa'],
    ['cedil', '\u0327', 'Cc'],
  ])('every letter with %s is its own letter', (nome, acento, letras) => {
    for (const letra of letras) {
      expect(linhasVisiveisLi(`&${letra}${nome};`)).toEqual([(letra + acento).normalize('NFC')]);
    }
  });

  it('the Latin-1 names stand at their codes, from the first to the last', () => {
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

  it.each([
    // A comment needs no space after its dashes (the form an office paste writes).
    ['<!--[if x]><p>y</p><![endif]-->z', 'z'],
    // Only the element's own closing tag ends it.
    ['<style>a{}</styles>b</style>c', 'c'],
    ['<script>a</scripts>b</script>c', 'c'],
    // A closing tag opens nothing.
    ['a</style>b<style>x{}</style>c', 'abc'],
    // A comment without an end says nothing about a style that has one.
    ['<!-- a > b<style>x{}</style>c', 'bc'],
  ])('%j shows %j', (texto, linha) => {
    expect(linhasVisiveisLi(texto)).toEqual([linha]);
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
    '<a href="x"></a>',
    '<source src="y">',
    '<table><tr><td></td><td>&nbsp;</td></tr></table>',
    '<p>\u200b</p>',
    '<p>&#8203;</p>',
    '<p>&shy;</p>',
    '<p>&zwnj;</p>',
    '<p><?xml:namespace prefix = o ns = "urn:x" /><o:p>&nbsp;</o:p></p>',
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
    '<p>\u200b.</p>',
    '<p>\u{1f600}</p>',
    '<?>',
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
  const COM_FOTO = 'Medidas<br/><img src="x?a=1&b=2">';

  it.each([
    [DUAS, 'H<br/><br/>Busto 90<br/>Cintura 70'],
    [DUAS, '<p>H</p><p>Busto 90</p><p><b>Cintura</b> 70</p>'],
    [DUAS, 'H<br />Busto&nbsp;90<br /><br />Cintura  70<br />Lavar à mão'],
    [DUAS, 'Busto 90<br/>Cintura 70<br/>Quadril 95'],
    [DUAS, '<p>Busto\n90</p><p>Cintura 70</p>'],
    [DUAS, 'H\nBusto 90\r\nCintura 70'],
    [UMA, 'H<br/>Tamanho único'],
    [UMA, '<p>Tamanho &uacute;nico</p><p>H</p>'],
    [DUAS, '<tr><td>Busto</td><td>90</td></tr><tr><td>Cintura</td><td>70</td></tr>'],
    [DUAS, '<p>\u200bBusto 90</p><p>Cin&shy;tura 70</p>'],
    ['90 cm²', '90 cm²'],
    [COM_FOTO, '<p>Medidas</p><img class="k" src="x?a=1&amp;b=2">'],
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
    // Digits that moved across a cell border.
    ['<tr><td>P</td><td>11</td><td>2</td></tr>', '<tr><td>P</td><td>1</td><td>12</td></tr>'],
    // A sign that only looks like its digit.
    ['90 cm²', '90 cm2'],
    [COM_FOTO, 'H<br/>Medidas<br/>Fim'],
    [COM_FOTO, '<p>Medidas</p><img src="y">'],
    ['<a href="x">Medidas</a>', '<a href="y">Medidas</a>'],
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

  it.each([null, '', BRANCO, '<p>&nbsp;</p>', '<p>\u200b</p>'])(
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

  it('only the text that goes is asked whether it holds the chart', () => {
    const com = 'H<br/>Busto 90<br/>Cintura 70';
    expect(
      comporDescricaoLi({ propria: 'Da loja', erp: com, tabela: TABELA }, false),
    ).toMatchObject({
      html: 'Da loja<br/><br/>Busto 90<br/>Cintura 70',
      tabela: 'adicionada',
    });
    expect(comporDescricaoLi({ propria: com, erp: 'Do ERP', tabela: TABELA }, false)).toMatchObject(
      { html: com, tabela: 'ja-no-texto' },
    );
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
      for (const texto of [
        'Busto 90\nCintura 70',
        'Tamanho <b>único</b>',
        '<p>P&amp;B</p>',
        'Medidas <img src="x?a=1&b=2">',
      ]) {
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
    ['a b', 'a<br/>b'],
    ['<tr><td>38</td><td>4</td></tr>', '<tr>\n <td>38</td>\n <td>4</td>\n</tr>'],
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
    ['ab', 'a b'],
    ['ab', 'a<br/>b'],
    ['<tr><td>38</td><td>4</td></tr>', '<tr><td>3</td><td>84</td></tr>'],
    ['a<img src="x"><img src="y">', 'a<img src="x">'],
    ['a<img src="x"><img src="y">', 'a<img src="y"><img src="x">'],
    ['a<img src="x">', 'a<img src="X">'],
    ['a<img src="x">', 'a<a href="x"></a>'],
    ['a<img src="x">', 'a<!-- <img src="x"> -->'],
    ['<a href="x">k</a>', '<a href="z">k</a>'],
    ['<object data="x"></object>', '<object data="y"></object>'],
    ['<video><source src="x"></video>', '<video></video>'],
    ['<iframe src="x"></iframe>', '<iframe src="y"></iframe>'],
    ['<video src="x"></video>', '<video src="y"></video>'],
    ['<embed src="x">', '<embed src="y">'],
    ['<img src="x">', '<embed src="x">'],
    ['<a href="x">k</a>', '<a data="x">k</a>'],
    // An address is decoded once.
    ['<a href="x&amp;amp;y">k</a>', '<a href="x&amp;y">k</a>'],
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
  it('400 KB of openings that never end', { timeout: 20_000 }, () => {
    const repetir = (parte: string) => parte.repeat(Math.floor(400_000 / parte.length));
    for (const parte of ['<a', '&', '<', ' ', '<!--', '<!-- >', '<style>', '<script>', '</style']) {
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
