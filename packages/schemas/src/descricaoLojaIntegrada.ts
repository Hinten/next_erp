/**
 * The product description the ERP sends to a Loja Integrada store (master plan step 11): the text a
 * person wrote, plus the size chart, and the two comparisons built on them.
 *
 *  - {@link comporDescricaoLi} builds the HTML. A text a person wrote is never cut;
 *  - {@link tabelaContidaLi} answers whether a text already holds the chart, line by line;
 *  - {@link compararDescricaoLi} answers whether the store already shows our text, also after the
 *    store rewrote its HTML.
 *
 * Pure and total, no input throws, and every scan is linear: the texts are typed by people and
 * copied from other sites. This is no HTML parser and no sanitizer: it only finds lines, and the ERP
 * must never render its output as HTML.
 *
 * ⚠️ The three "same" functions are listed in
 * `packages/config-eslint/rules/equivalence-fold-inventory.test.js`.
 */

/** The most UTF-8 bytes the composed HTML may take. */
export const MAX_BYTES_DESCRICAO_LI = 100 * 1024;

/** Is the composed HTML above {@link MAX_BYTES_DESCRICAO_LI}? */
export function descricaoGrandeDemaisLi(html: string): boolean {
  return new TextEncoder().encode(html).length > MAX_BYTES_DESCRICAO_LI;
}

/* -------------------------------------------------------------------------- */
/*                                Text and tags                                */
/* -------------------------------------------------------------------------- */

/** The tags that end a line, opening or closing. Any other tag stands inside a line. */
const TAGS_DE_LINHA: ReadonlySet<string> = new Set(
  'br p div li ul ol table tr h1 h2 h3 h4 h5 h6'.split(' '),
);

/** What a page shows without a word. */
const TAGS_DE_MIDIA: ReadonlySet<string> = new Set('img iframe video embed object'.split(' '));

/** The tags whose address is part of what a page shows. */
const TAGS_COM_ENDERECO: ReadonlySet<string> = new Set([...TAGS_DE_MIDIA, 'source', 'a']);

/** A line break of plain text. `\r\n` is ONE. */
const QUEBRA = /\r\n|\r|\n/g;

/** An `&` that starts no entity (the same grammar {@link decodificar} reads). */
const E_SOLTO = /&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi;

/** The pieces that are never text, whatever they hold, by tag name: where each one ends. */
const FIM_DO_OPACO: ReadonlyMap<string, RegExp> = new Map([
  ['!--', /-->/g],
  ['style', /<\/style(?=[\s/>])[^>]*>/gi],
  ['script', /<\/script(?=[\s/>])[^>]*>/gi],
]);

/** One piece of a text: a tag with its lower-case name, or the text between two tags (`null`). */
interface Pedaco {
  readonly tag: string | null;
  readonly texto: string;
}

/** `<pre>` is `pre`, never `p`. */
function nomeDaTag(tag: string): string {
  if (tag.startsWith('<!--')) return '!--';
  return (/^<\/?([^\s/>]+)/.exec(tag)?.[1] ?? '').toLowerCase();
}

const abre = (p: Pedaco) => !p.texto.startsWith('</');

/**
 * The text cut into tags and text; joined, the pieces are the text again. A tag is `<`, or the `<?` of
 * an office paste, and a letter, `/` or `!`, up to the next `>`. A comment, a `style` and a `script` are
 * ONE piece each, with everything inside; one that never ends is an ordinary tag.
 *
 * Linear: the scan stops at the last `>`, so every start finds an end, and a search for the end of an
 * opaque piece that found none is not repeated.
 */
function pedacos(texto: string): Pedaco[] {
  const ate = texto.slice(0, texto.lastIndexOf('>') + 1);
  const lista: Pedaco[] = [];
  const semFim = new Set<string>();
  const umaTag = /<\??[a-z/!][^>]*>/gi;
  let inicio = 0;
  for (let m = umaTag.exec(ate); m !== null; m = umaTag.exec(ate)) {
    const tag = nomeDaTag(m[0]);
    let fim = m.index + m[0].length;
    const fimDoOpaco = FIM_DO_OPACO.get(tag);
    if (fimDoOpaco !== undefined && !m[0].startsWith('</') && !semFim.has(tag)) {
      // `<!-->` is a whole comment, as in a browser: its end may start at the opening's dashes.
      fimDoOpaco.lastIndex = tag === '!--' ? m.index + 2 : fim;
      const achado = fimDoOpaco.exec(ate);
      if (achado === null) semFim.add(tag);
      else fim = achado.index + achado[0].length;
    }
    if (m.index > inicio) lista.push({ tag: null, texto: texto.slice(inicio, m.index) });
    lista.push({ tag, texto: texto.slice(m.index, fim) });
    inicio = fim;
    umaTag.lastIndex = fim;
  }
  if (inicio < texto.length) lista.push({ tag: null, texto: texto.slice(inicio) });
  return lista;
}

/**
 * The text as HTML:
 *
 *  - no tag: escaped, and each line break becomes `<br/>`. An `&` that starts an entity stays;
 *  - tags, but none that ends a line: each line break OUTSIDE a tag becomes `<br/>`;
 *  - a tag that ends a line: unchanged.
 *
 * Idempotent.
 */
export function textoParaHtmlLi(texto: string): string {
  const partes = pedacos(texto);
  if (partes.every((p) => p.tag === null)) {
    return texto
      .replace(E_SOLTO, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(QUEBRA, '<br/>');
  }
  if (partes.some((p) => p.tag !== null && TAGS_DE_LINHA.has(p.tag))) return texto;
  return partes.map((p) => (p.tag === null ? p.texto.replace(QUEBRA, '<br/>') : p.texto)).join('');
}

/* -------------------------------------------------------------------------- */
/*                              What a reader sees                             */
/* -------------------------------------------------------------------------- */

/** The Latin-1 entity names, for the codes 160 to 255 in order. */
const NOMES_LATIN1 = (
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr ' +
  'deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
  'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml ' +
  'eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');

const ENTIDADES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['ndash', '\u2013'],
  ['mdash', '\u2014'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201c'],
  ['rdquo', '\u201d'],
  ['bull', '\u2022'],
  ['hellip', '\u2026'],
  ['euro', '\u20ac'],
  ['trade', '\u2122'],
  ['ensp', '\u2002'],
  ['emsp', '\u2003'],
  ['thinsp', '\u2009'],
  ['zwnj', '\u200c'],
  ['zwj', '\u200d'],
  ['lrm', '\u200e'],
  ['rlm', '\u200f'],
  ...NOMES_LATIN1.map((nome, i): [string, string] => [nome, String.fromCharCode(160 + i)]),
]);

/** Entities decoded ONCE (`&amp;nbsp;` gives `&nbsp;`). An unknown or invalid one stays as text. */
function decodificar(texto: string): string {
  return texto.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,31}));/gi,
    (inteira: string, dec?: string, hex?: string, nome?: string) => {
      if (nome !== undefined) return ENTIDADES.get(nome) ?? inteira;
      const codigo = dec !== undefined ? Number(dec) : Number.parseInt(hex ?? '', 16);
      const valido = codigo > 0 && codigo <= 0x10ffff && (codigo < 0xd800 || codigo > 0xdfff);
      return valido ? String.fromCodePoint(codigo) : inteira;
    },
  );
}

/**
 * The lines a reader sees: the text as HTML ({@link textoParaHtmlLi}), cut at every tag that ends a
 * line, a space for each table cell, other tags dropped, entities decoded, invisible format
 * characters dropped (a zero-width space, a soft hyphen), white space collapsed and trimmed, empty
 * lines dropped. Case and accents stay exact. No line holds a line break.
 */
export function linhasVisiveisLi(texto: string): string[] {
  const linhas: string[] = [];
  let atual = '';
  const fechar = () => {
    const linha = decodificar(atual)
      .replace(/\p{Cf}/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (linha !== '') linhas.push(linha);
    atual = '';
  };
  for (const p of pedacos(textoParaHtmlLi(texto))) {
    if (p.tag === null) atual += p.texto;
    else if (TAGS_DE_LINHA.has(p.tag)) fechar();
    else if (p.tag === 'td' || p.tag === 'th') atual += ' ';
  }
  fechar();
  return linhas;
}

/**
 * Does the text show nothing: no visible line, and no image, video or frame?
 *
 * Blank: `null`, `''`, `<p><br/></p>`, `<p>&nbsp;</p>`, a comment. Not blank: `<p>.</p>`, a text that
 * is only an `<img>`.
 */
export function textoEmBrancoLi(texto: string | null): boolean {
  if (texto === null) return true;
  return (
    linhasVisiveisLi(texto).length === 0 &&
    !pedacos(texto).some((p) => p.tag !== null && abre(p) && TAGS_DE_MIDIA.has(p.tag))
  );
}

/**
 * Does `base` already show the whole chart? Yes when the chart's visible lines stand in it one right
 * after the other, each one a WHOLE line, and it holds every image, video and link address of the
 * chart. A chart without a line (only an image) is never contained.
 *
 * Contained: `H<br/>Busto 90<br/>Cintura 70` holds `Busto 90⏎Cintura 70`. Not contained: the same on
 * one line, `Cintura 700`, another order, a line between, another case, the chart's title above
 * another image.
 */
export function tabelaContidaLi(base: string, tabela: string): boolean {
  const linhas = linhasVisiveisLi(tabela);
  if (linhas.length === 0) return false;
  const daBase = new Set(enderecos(base));
  if (!enderecos(tabela).every((endereco) => daBase.has(endereco))) return false;
  const inteiras = (l: readonly string[]) => `\n${l.join('\n')}\n`;
  return inteiras(linhasVisiveisLi(base)).includes(inteiras(linhas));
}

/* -------------------------------------------------------------------------- */
/*                               The composed text                             */
/* -------------------------------------------------------------------------- */

/** The produto's size chart, as the caller found it. */
export type TabelaDaDescricaoLi =
  /** The produto names none. */
  | { readonly tipo: 'sem-tabela' }
  /** The produto names one that cannot be read: an invalid ref, or no such document. */
  | { readonly tipo: 'nao-encontrada' }
  | { readonly tipo: 'tabela'; readonly texto: string | null };

export interface FontesDescricaoLi {
  /** The text written for this store only. Wins over `erp`, unless it is blank. */
  readonly propria: string | null;
  /** The produto's own description. */
  readonly erp: string | null;
  readonly tabela: TabelaDaDescricaoLi;
}

export type DescricaoCompostaLi =
  | {
      readonly tipo: 'texto';
      readonly html: string;
      /** Whose text it starts with. `nenhuma`: the chart alone. */
      readonly base: 'propria' | 'erp' | 'nenhuma';
      readonly tabela: 'adicionada' | 'ja-no-texto' | 'sem-tabela';
    }
  /** Nothing to send: an edit leaves the store's description as it is. */
  | { readonly tipo: 'sem-texto' }
  /** Nothing to send, and the photos stay too: a lost chart must not empty a listing. */
  | { readonly tipo: 'tabela-nao-encontrada' };

const seEscrito = (texto: string | null) => (textoEmBrancoLi(texto) ? null : texto);

/**
 * The description to send. `primeira`: the product does not exist in the store yet.
 *
 *  1. A chart that cannot be read: `tabela-nao-encontrada`, whatever else there is.
 *  2. The base is `propria`, else `erp`. A blank text is no text.
 *  3. No base: a first publish sends the chart alone; an edit sends nothing.
 *  4. The chart goes after the base and one empty line, unless the base already holds it
 *     ({@link tabelaContidaLi}) or it is blank.
 *
 * With a base, the HTML always starts with the WHOLE base: nothing is ever cut out of it.
 */
export function comporDescricaoLi(
  fontes: FontesDescricaoLi,
  primeira: boolean,
): DescricaoCompostaLi {
  if (fontes.tabela.tipo === 'nao-encontrada') return { tipo: 'tabela-nao-encontrada' };
  const tabela = fontes.tabela.tipo === 'tabela' ? seEscrito(fontes.tabela.texto) : null;
  const propria = seEscrito(fontes.propria);
  const texto = propria ?? seEscrito(fontes.erp);

  if (texto === null) {
    if (!primeira || tabela === null) return { tipo: 'sem-texto' };
    const html = textoParaHtmlLi(tabela);
    return { tipo: 'texto', html, base: 'nenhuma', tabela: 'adicionada' };
  }

  const html = textoParaHtmlLi(texto);
  const base = propria !== null ? 'propria' : 'erp';
  if (tabela === null) return { tipo: 'texto', html, base, tabela: 'sem-tabela' };
  if (tabelaContidaLi(texto, tabela)) return { tipo: 'texto', html, base, tabela: 'ja-no-texto' };
  return {
    tipo: 'texto',
    html: `${html}<br/><br/>${textoParaHtmlLi(tabela)}`,
    base,
    tabela: 'adicionada',
  };
}

/* -------------------------------------------------------------------------- */
/*                         Does the store show our text?                       */
/* -------------------------------------------------------------------------- */

/** The image, video and link addresses of a text, in order, each with the tag it stands in. */
function enderecos(html: string): string[] {
  const lista: string[] = [];
  for (const p of pedacos(html)) {
    if (p.tag === null || !abre(p) || !TAGS_COM_ENDERECO.has(p.tag)) continue;
    const atributos = /\s(src|href|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
    for (const m of p.texto.matchAll(atributos)) {
      const valor = decodificar(m[2] ?? m[3] ?? m[4] ?? '');
      lista.push(`${p.tag} ${(m[1] ?? '').toLowerCase()} ${valor}`);
    }
  }
  return lista;
}

/**
 * Do two texts show the same words and the same images, videos and links, in the same order? This is
 * what a store that rewrites our HTML keeps. The words are compared without their line cuts.
 *
 * Equal: `<br/>` and `<br />`; `&` and `&amp;` inside a `src`. Distinct: one word, one image less, two
 * images swapped. ⚠️ A bold tag more is EQUAL here, so only {@link compararDescricaoLi} may decide
 * that a description needs no write.
 */
export function mesmaDescricaoVisivelLi(a: string, b: string): boolean {
  if (linhasVisiveisLi(a).join(' ') !== linhasVisiveisLi(b).join(' ')) return false;
  const deA = enderecos(a);
  const deB = enderecos(b);
  return deA.length === deB.length && deA.every((endereco, i) => endereco === deB[i]);
}

/** The caller's hash of a text (this package has no crypto). */
export type HashTextoLi = (texto: string) => string;

/** What we remember of the last description this store product took from us. Both are hashes. */
export interface MemoriaDescricaoLi {
  /** The text we sent. */
  readonly enviada: string;
  /** The form the store gave back for it. `null`: not looked at yet. */
  readonly devolvida: string | null;
}

/**
 * Does the store already show `desejada`? Yes for the exact text, and for the form the store gave
 * back for this same text (`<br/>` stored as `<br />` must not cost a write on every send).
 *
 * The FIRST look after a write fixes that form, an exact one included: the same words and addresses
 * ({@link mesmaDescricaoVisivelLi}) are then the store's doing. Any later change in the store, even
 * one bold tag, is a person's, and differs. `devolvida` in the answer is set only by that look: store
 * it in the memory.
 *
 * ⚠️ **When the memory may be written.** `{ enviada: hash(text), devolvida: null }` is stored only
 * AFTER a 2xx of the write that carried the text, never before it. Stored before, an edit that only
 * adds bold and is then refused would find the OLD text (the same words), take it for the store's own
 * form, and the bold would never go. Without a 2xx the old memory stays and the text goes again.
 */
export function compararDescricaoLi(args: {
  readonly desejada: string;
  readonly naLoja: string | null;
  readonly memoria: MemoriaDescricaoLi | null;
  readonly hash: HashTextoLi;
}): { readonly igual: boolean; readonly devolvida: string | null } {
  const { desejada, naLoja, memoria, hash } = args;
  if (naLoja === null) return { igual: false, devolvida: null };
  const exata = naLoja === desejada;
  const nossa = memoria !== null && memoria.enviada === hash(desejada) ? memoria : null;
  if (nossa !== null && nossa.devolvida === null) {
    return exata || mesmaDescricaoVisivelLi(desejada, naLoja)
      ? { igual: true, devolvida: hash(naLoja) }
      : { igual: false, devolvida: null };
  }
  return { igual: exata || nossa?.devolvida === hash(naLoja), devolvida: null };
}
