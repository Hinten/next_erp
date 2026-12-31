/**
 * The figures an answer states, so that each one can be traced to something a tool
 * returned or the customer wrote. Pure.
 *
 * ⚠️ Wrong in the safe direction: a figure read as a price costs a second try or a person.
 * One missed is a price the store may have to honour (CDC art. 30).
 */
import { normalizeLoose } from '@delfrance/ai';

const UNIDADES: Readonly<Record<string, number>> = {
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
};
/** From ten up nobody means "a" by it: "fica um pouco grande", but "fica vinte". */
const GRANDES: Readonly<Record<string, number>> = {
  dez: 10,
  onze: 11,
  doze: 12,
  treze: 13,
  catorze: 14,
  quatorze: 14,
  quinze: 15,
  dezesseis: 16,
  dezessete: 17,
  dezoito: 18,
  dezenove: 19,
  vinte: 20,
  trinta: 30,
  quarenta: 40,
  cinquenta: 50,
  sessenta: 60,
  setenta: 70,
  oitenta: 80,
  noventa: 90,
  cem: 100,
  cento: 100,
  duzentos: 200,
  trezentos: 300,
  quatrocentos: 400,
  quinhentos: 500,
  seiscentos: 600,
  setecentos: 700,
  oitocentos: 800,
  novecentos: 900,
  mil: 1000,
};
const VALOR_DA_PALAVRA: ReadonlyMap<string, number> = new Map([
  ...Object.entries(UNIDADES),
  ...Object.entries(GRANDES),
]);

const ALGARISMOS = '\\d+(?:[.,]\\d+)*';
const GRANDE = `(?:${Object.keys(GRANDES).join('|')})`;
const PALAVRA = `(?:${[...VALOR_DA_PALAVRA.keys()].join('|')})`;
/** Not inside a word or a longer number. */
const ANTES = '(?<![\\p{L}\\d]|\\d[.,])';
const DEPOIS = '(?![\\p{L}\\d])';
/** ⚠️ Bounded: an endless "um e um e um…" would hold the whole server for seconds. */
const MAIS_PALAVRAS = `(?: (?:e )?${PALAVRA}){0,6}`;
const QUANTIA = `(?:${ALGARISMOS}|${PALAVRA}${MAIS_PALAVRAS}${DEPOIS})`;
const QUANTIA_GRANDE = `(?:${ALGARISMOS}|${GRANDE}${MAIS_PALAVRAS}${DEPOIS})`;
const re = (fonte: string) => new RegExp(fonte, 'gu');

/** `1.299,90` and `1299.9` are the same amount; `90,5` and `90,50` too, in money. */
function valorDe(quantia: string): number {
  if (/^\d/.test(quantia)) {
    const semMilhar = quantia.replace(/[.,](?=\d{3}(?!\d))/g, '');
    return Number(semMilhar.replace(',', '.'));
  }
  let total = 0;
  for (const palavra of quantia.split(' ')) {
    const n = VALOR_DA_PALAVRA.get(palavra);
    if (n === 1000) total = (total || 1) * 1000;
    else if (n !== undefined) total += n;
  }
  return total;
}

export type TipoAfirmacao = 'dinheiro' | 'percentual' | 'prazo' | 'parcelas' | 'data' | 'numero';

export interface Afirmacao {
  tipo: TipoAfirmacao;
  /** What two texts are compared by. */
  chave: string;
  /** As it is in the text, for the message about it. */
  trecho: string;
}

const UNIDADE_DE_TEMPO: Readonly<Record<string, string>> = {
  d: 'dia',
  h: 'hora',
  s: 'semana',
  mi: 'minuto',
  me: 'mes',
  a: 'ano',
};
const unidadeDeTempo = (v: string) =>
  UNIDADE_DE_TEMPO[v.slice(0, 2)] ?? UNIDADE_DE_TEMPO[v[0]!] ?? v;

/** Price, unless what follows says it counts something: "2 P", "1 preta", "50 pessoas". */
const CONTA_COISAS =
  '(?! ?(?:cm|mm|m|kg|g|un|x|vez|dia|hora|h|mes|semana|minuto|ano|por ?cento|%)' +
  `|/\\d| (?:p|m|g|gg|pp|xg)${DEPOIS}| (?<=(?<![\\d.,])\\d )(?!apenas|reais|cada|para|mais|pelo)\\p{L}{4,}| (?!apenas|reais)\\p{L}{4,}s${DEPOIS})`;

interface Leitura {
  tipo: TipoAfirmacao;
  re: RegExp;
  /** One or more keys: a source that says "3 a 5 dias" also supports "5 dias". */
  chaves(grupos: (string | undefined)[], fonte: boolean): string[];
}

/** First to claim a stretch decides what it is. */
const LEITURAS: readonly Leitura[] = [
  {
    tipo: 'percentual',
    re: re(`${ANTES}(${QUANTIA}) ?(?:%|por ?cento)`),
    chaves: ([q]) => [String(valorDe(q!))],
  },
  {
    tipo: 'parcelas',
    re: re(
      `${ANTES}(${QUANTIA}) ?(?:x(?= (?:de|sem|com|no|iguais)${DEPOIS})|vezes(?= (?:sem|no|de|iguais)${DEPOIS})|(?:parcelas|prestacoes)${DEPOIS})` +
        `|(?<=(?<!\\p{L})(?:em|parcel\\p{L}+)(?: em)?(?: ate)? )(${QUANTIA}) ?(?:x|vezes)${DEPOIS}`,
    ),
    chaves: ([a, b]) => [String(valorDe((a ?? b)!))],
  },
  {
    tipo: 'dinheiro',
    re: re(
      `(?:r\\$|(?<!\\p{L})rs) ?(${QUANTIA})` +
        `|${ANTES}(${QUANTIA}) ?(?:reais|real|contos?|pilas?|pratas?|mangos?|centavos)${DEPOIS}`,
    ),
    chaves: ([a, b]) => [String(valorDe((a ?? b)!))],
  },
  {
    // "3 a 5 dias úteis". Business days are not days.
    tipo: 'prazo',
    re: re(
      `${ANTES}(?:(${QUANTIA}) ?(?:a|ou|-|e|ate) ?)?(${QUANTIA}) ?` +
        `(dias?|horas?|hrs?|h|semanas?|mes(?:es)?|minutos?|min)${DEPOIS}( ute?i[sl])?`,
    ),
    chaves: ([de, ate, unidade, uteis], fonte) => {
      const resto = `${unidadeDeTempo(unidade!)}${uteis ? ' util' : ''}`;
      const fim = `${valorDe(ate!)} ${resto}`;
      return de === undefined ? [fim] : [`${valorDe(de)}-${fim}`, ...(fonte ? [fim] : [])];
    },
  },
  {
    // Years are a size in children's clothes, except in a warranty.
    tipo: 'prazo',
    re: re(
      `(?<=garantia[^.!?\\n]{0,20}${ANTES})(${QUANTIA}) ?anos?${DEPOIS}|${ANTES}(${QUANTIA}) ?anos?(?=[^.!?\\n]{0,12}garantia)`,
    ),
    chaves: ([a, b]) => [`${valorDe((a ?? b)!)} ano`],
  },
  {
    tipo: 'data',
    re: re(`(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?(?![\\d/])`),
    chaves: ([d, m, a], fonte) => {
      const curta = `${Number(d)}/${Number(m)}`;
      const longa = a === undefined ? curta : `${curta}/${a.slice(-2)}`;
      return fonte ? [longa, curta, `dia ${Number(d)}`] : [longa];
    },
  },
  {
    tipo: 'data',
    re: re(`(?<!\\p{L})dia (${QUANTIA})(?![/\\d])`),
    chaves: ([d]) => [`dia ${valorDe(d!)}`],
  },
  {
    // "sai por 59", "fica vinte e cinco no pix". Bounded, for the reason of MAIS_PALAVRAS.
    tipo: 'dinheiro',
    re: re(
      '(?<=(?<!\\p{L})(?:por|cust(?:a|am|ou)|sa(?:i|em|iu)|fic(?:a|am|ou|aria|ariam)|(?:sai|custa)riam?|faco|fazemos|vendemos|valor|precos?|total|frete(?: \\p{L}+){0,6}|pag\\p{L}+|cobr\\p{L}+)' +
        '(?: (?:a|de|e|em|por|so|apenas|ate|fica|sera|no|do|da|total|cerca|cada|unidade|mais)){0,6}:? )' +
        `(${QUANTIA_GRANDE})(?!\\d|[.,]\\d)${CONTA_COISAS}`,
    ),
    chaves: ([q]) => [String(valorDe(q!))],
  },
  {
    // "59,90" alone. Not "90,50 cm", nor "1,70" of someone's height.
    tipo: 'dinheiro',
    re: re(
      `${ANTES}((?:[3-9]|\\d{2,3}(?:\\.?\\d{3})*)[.,]\\d{2})(?![\\d%]|[.,]\\d| ?(?:cm|mm|m|kg|g|metros?)${DEPOIS})`,
    ),
    chaves: ([q]) => [String(valorDe(q!))],
  },
  {
    // "trinta e nove e noventa": a price said out loud. Its value is not worth guessing.
    tipo: 'dinheiro',
    re: re(`${ANTES}(${PALAVRA}(?: e ${PALAVRA}){2,})${DEPOIS}`),
    chaves: ([q]) => [q!],
  },
];
const NUMERO = re(ALGARISMOS);

/** What a figure can be hidden behind: bold marks, invisible characters, odd digits. */
export function textoParaConferir(texto: string): string {
  return normalizeLoose(
    texto
      .normalize('NFKC')
      .replace(/[\p{Cf}\u{FE00}-\u{FE0F}\u{20E3}]/gu, '')
      .replace(/[*_~`]/g, '')
      // "9:00" is "9h", and "1m75" is "1,75".
      .replace(/(?<=\d):00(?!\d)/g, 'h')
      .replace(/(?<!\d)([12])m(\d{2})(?!\d)/gi, '$1,$2'),
  ).replace(/[^\S\n]+/g, ' ');
}

/** A list's own numbering, and "tenho 3 opções", which any answer may count. */
const CONTAGEM_PROPRIA =
  /(?<=^ ?)\d{1,2}(?=[.)-] )|(?<![\d.,])\d{1,2}(?= (?:opc|model|cor(?:es)? |cores|tamanhos|produtos|fotos|perguntas))/gmu;

/** From ten up a number in words is a figure too. "Uma camiseta" is not. */
const POR_EXTENSO = re(`${ANTES}(?!mil (?:desculpas|perdoes))${GRANDE}${MAIS_PALAVRAS}${DEPOIS}`);

/** `texto` must come from {@link textoParaConferir}. */
function ler(texto: string, fonte: boolean): Afirmacao[] {
  const achadas: Afirmacao[] = [];
  let resto = texto;
  for (const { tipo, re, chaves } of LEITURAS) {
    for (const m of resto.matchAll(re)) {
      for (const chave of chaves(m.slice(1), fonte)) achadas.push({ tipo, chave, trecho: m[0] });
      resto =
        resto.slice(0, m.index) + ' '.repeat(m[0].length) + resto.slice(m.index + m[0].length);
    }
  }
  if (!fonte) {
    resto = resto.replace(CONTAGEM_PROPRIA, (n) => ' '.repeat(n.length));
    for (const [n] of resto.matchAll(POR_EXTENSO))
      achadas.push({ tipo: 'numero', chave: String(valorDe(n)), trecho: n });
  }
  // In a source every number counts, whatever it was read as above.
  for (const [n] of (fonte ? texto : resto).matchAll(NUMERO))
    achadas.push({ tipo: 'numero', chave: n.replace(',', '.'), trecho: n });
  // Digits of other scripts: nobody writes them here by accident.
  for (const [n] of resto.matchAll(/(?![0-9])\p{Nd}+/gu))
    achadas.push({ tipo: 'numero', chave: n, trecho: n });
  return achadas;
}

/** What an answer states. */
export const afirmacoes = (texto: string): Afirmacao[] => ler(textoParaConferir(texto), false);

const id = (a: Pick<Afirmacao, 'tipo' | 'chave'>) => `${a.tipo}:${a.chave}`;

const EM_PALAVRAS = re(`${ANTES}${PALAVRA}${MAIS_PALAVRAS}${DEPOIS}`);
/** What a source supports. A number written out ("duas") supports "2". */
export function sustenta(textos: readonly string[]): (a: Afirmacao) => boolean {
  const chaves = new Set<string>();
  for (const bruto of textos) {
    const texto = textoParaConferir(bruto);
    for (const a of ler(texto, true)) chaves.add(id(a));
    for (const [q] of texto.matchAll(EM_PALAVRAS))
      chaves.add(id({ tipo: 'numero', chave: String(valorDe(q)) }));
  }
  return (a) => chaves.has(id(a));
}
