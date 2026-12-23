import {
  type ObjetoJson,
  type TipoJson,
  jsonCanonico,
  jsonNaLista,
  tipoJson,
} from './jsonCanonico';
import { REGRA_FICHA_AMAZON as R, type RegraFichaAmazon } from './regras';

/**
 * The plain checks of JSON Schema Draft 2019-09: the keywords that look at one value and hold no
 * sub-schema (https://json-schema.org/draft/2019-09/json-schema-validation). The others are in
 * `validar.ts`.
 *
 * Decisions:
 * - Length is counted in code points, as the standard says: one emoji is 1.
 * - `multipleOf` accepts a quotient within 1e-6 of an integer. `%` would refuse 19.99 for 0.01.
 * - An empty `enum` is legal but no value can pass it. A person cannot fix that, so it is "not
 *   verified".
 * - `pattern` uses the `u` flag. A pattern this engine cannot compile is "not verified".
 * - `format` is CHECKED for `uri`, `date` and `date-time`, not a note: in
 *   `oneOf: [{ format: 'date' }, { format: 'date-time' }]` both branches would pass, and every date
 *   would fail. Any other format is "not verified".
 * - `date` and `date-time` follow RFC 3339: real days of the month, an offset is required, `t` and
 *   `z` may be lower case, a space in place of `T` is refused. Second 60 is accepted only at
 *   23:59:60 UTC, the one minute that can hold a leap second.
 * - `uri` follows RFC 3986: a scheme, then each part with its own characters. The authority is
 *   `[user@]host[:port]`: the host is a name, or an IPv6 or "IPvFuture" address in brackets, and the
 *   port is digits only. A bracket elsewhere, a second `@` or a second `#` is refused, and an accent
 *   or a space must be percent-encoded. The rules of one scheme (an `http` address needs a host) are
 *   not checked: `mailto:` and `urn:` addresses pass too.
 */

/** Why a check failed; `null` = it passed; `undefined` = it cannot be told. */
export type FalhaDaConferencia = Readonly<Record<string, unknown>> | null | undefined;

interface ValorDoTipo {
  string: string;
  number: number;
  array: readonly unknown[];
}
type TipoConferido = keyof ValorDoTipo | null;
type ValorConferido<T> = T extends keyof ValorDoTipo ? ValorDoTipo[T] : unknown;

/** What the keyword table of `esquema.ts` needs to know about one keyword. */
export interface PalavraDoEsquema {
  /** The JSON type it applies to; a value of another type skips it. `null` = every type. */
  readonly tipo: TipoJson | null;
  /** Can this module apply the keyword with this argument? `false` = "not verified". */
  readonly aceita: (argumento: unknown) => boolean;
}

export interface Conferencia extends PalavraDoEsquema {
  readonly regra: RegraFichaAmazon;
  readonly conferir: (
    argumento: unknown,
    valor: unknown,
    esquema: ObjetoJson,
  ) => FalhaDaConferencia;
}

/** Ties the argument's type to its guard, and the value's type to `tipo`, in one place. */
export function conferencia<A, T extends TipoConferido>(definicao: {
  regra: RegraFichaAmazon;
  tipo: T;
  aceita: (argumento: unknown) => argumento is A;
  conferir: (argumento: A, valor: ValorConferido<T>, esquema: ObjetoJson) => FalhaDaConferencia;
}): Conferencia {
  return {
    ...definicao,
    conferir: (argumento, valor, esquema) =>
      definicao.conferir(argumento as A, valor as ValorConferido<T>, esquema),
  };
}

/** A size limit: a non-negative integer (`2.0` is one). */
export function ehContagem(argumento: unknown): argumento is number {
  return Number.isInteger(argumento) && (argumento as number) >= 0;
}

export function ehListaDeTextos(argumento: unknown): argumento is readonly string[] {
  return Array.isArray(argumento) && argumento.every((item) => typeof item === 'string');
}

/** `null` when the measure is at most `max`. */
export function noMaximo(max: number, atual: number): FalhaDaConferencia {
  return atual <= max ? null : { max, atual };
}

/** `null` when the measure is at least `min`. */
export function noMinimo(min: number, atual: number): FalhaDaConferencia {
  return atual >= min ? null : { min, atual };
}

function umDaLista(
  valor: unknown,
  lista: readonly unknown[],
  falha: FalhaDaConferencia,
): FalhaDaConferencia {
  const achou = jsonNaLista(valor, lista);
  if (achou === undefined) return undefined;
  return achou ? null : falha;
}

const TIPOS = new Set(['null', 'boolean', 'number', 'integer', 'string', 'array', 'object']);

function ehTipo(argumento: unknown): argumento is string | readonly string[] {
  if (Array.isArray(argumento)) return argumento.length > 0 && argumento.every((t) => TIPOS.has(t));
  return typeof argumento === 'string' && TIPOS.has(argumento);
}

export function ehListaComItens(argumento: unknown): argumento is readonly unknown[] {
  return Array.isArray(argumento) && argumento.length > 0;
}

export function ehNumero(argumento: unknown): argumento is number {
  return Number.isFinite(argumento);
}

export function ehPositivo(argumento: unknown): argumento is number {
  return ehNumero(argumento) && argumento > 0;
}

function ehBooleano(argumento: unknown): argumento is boolean {
  return typeof argumento === 'boolean';
}

function ehQualquer(argumento: unknown): argumento is unknown {
  return argumento !== undefined;
}

function caracteres(texto: string): number {
  return Array.from(texto).length;
}

function compilarPadrao(padrao: unknown): RegExp | null {
  if (typeof padrao !== 'string') return null;
  try {
    return new RegExp(padrao, 'u');
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function ehPadrao(argumento: unknown): argumento is string {
  return compilarPadrao(argumento) !== null;
}

const DATA = /^(\d{4})-(\d{2})-(\d{2})$/;
const HORA = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:z|([+-])(\d{2}):(\d{2}))$/i;

/** RFC 3986 appendix B, with the scheme's grammar: authority, path, query, fragment. */
const PARTES_URI = /^[a-z][a-z0-9+.-]*:(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is;
const HOST_E_PORTA = /^(?:\[([^\]]*)\]|([^:]*))(?::\d*)?$/s;
const IP_FUTURO = /^v[0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+$/i;
const OCTETO = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = new RegExp(`^${OCTETO}(?:\\.${OCTETO}){3}$`);
const GRUPO_IPV6 = /^[0-9a-f]{1,4}$/i;

/** A whole part made of unreserved and sub-delims characters, the `extras`, or `%XX`. */
function soCaracteres(extras: string): RegExp {
  return new RegExp(`^(?:[a-z0-9\\-._~!$&'()*+,;=${extras}]|%[0-9a-f]{2})*$`, 'i');
}
const NOME_DO_HOST = soCaracteres('');
const USUARIO = soCaracteres(':');
const CAMINHO = soCaracteres(':@/');
const CONSULTA = soCaracteres(':@/?');

function ehIpv6(texto: string): boolean {
  const lados = texto.split('::');
  if (lados.length > 2) return false;
  const [esquerda = [], direita = []] = lados.map((lado) => (lado === '' ? [] : lado.split(':')));
  const grupos = [...esquerda, ...direita];
  // The last 32 bits may be written as an IPv4 address, which counts as two groups.
  const ultimo = (lados.length === 2 ? direita : esquerda).at(-1);
  const comIpv4 = ultimo !== undefined && IPV4.test(ultimo);
  if (comIpv4) grupos.pop();
  if (!grupos.every((grupo) => GRUPO_IPV6.test(grupo))) return false;
  const contagem = grupos.length + (comIpv4 ? 2 : 0);
  // `::` stands for one group of zeros or more.
  return lados.length === 2 ? contagem <= 7 : contagem === 8;
}

function ehAutoridade(texto: string): boolean {
  const arroba = texto.lastIndexOf('@');
  if (arroba >= 0 && !USUARIO.test(texto.slice(0, arroba))) return false;
  const partes = HOST_E_PORTA.exec(texto.slice(arroba + 1));
  if (!partes) return false;
  const [, entreColchetes, nome = ''] = partes;
  if (entreColchetes === undefined) return NOME_DO_HOST.test(nome);
  return ehIpv6(entreColchetes) || IP_FUTURO.test(entreColchetes);
}

function ehUri(texto: string): boolean {
  const partes = PARTES_URI.exec(texto);
  if (!partes) return false;
  const [, autoridade, caminho = '', consulta = '', fragmento = ''] = partes;
  return (
    (autoridade === undefined || ehAutoridade(autoridade)) &&
    CAMINHO.test(caminho) &&
    CONSULTA.test(consulta) &&
    CONSULTA.test(fragmento)
  );
}

export function ehData(texto: string): boolean {
  const partes = DATA.exec(texto);
  if (!partes) return false;
  const [ano, mes, dia] = partes.slice(1).map(Number) as [number, number, number];
  const bissexto = (ano % 4 === 0 && ano % 100 !== 0) || ano % 400 === 0;
  const dias = [31, bissexto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1] ?? 0;
  return dia >= 1 && dia <= dias;
}

function ehDataEHora(texto: string): boolean {
  if (!/^t$/i.test(texto.charAt(10)) || !ehData(texto.slice(0, 10))) return false;
  const partes = HORA.exec(texto.slice(11));
  if (!partes) return false;
  const [hora, minuto, segundo] = partes.slice(1, 4).map(Number) as [number, number, number];
  const [horaFuso, minutoFuso] = [Number(partes[5] ?? 0), Number(partes[6] ?? 0)];
  if (hora > 23 || minuto > 59 || horaFuso > 23 || minutoFuso > 59) return false;
  if (segundo < 60) return true;
  const fuso = (horaFuso * 60 + minutoFuso) * (partes[4] === '-' ? -1 : 1);
  const minutoUtc = (hora * 60 + minuto - fuso + 2 * 1440) % 1440;
  return segundo === 60 && minutoUtc === 1439;
}

const FORMATOS: ReadonlyMap<unknown, (texto: string) => boolean> = new Map([
  ['uri', ehUri],
  ['date', ehData],
  ['date-time', ehDataEHora],
]);

function ehFormato(argumento: unknown): argumento is string {
  return FORMATOS.has(argumento);
}

export const CONFERENCIAS_PADRAO: readonly Conferencia[] = [
  conferencia({
    regra: R.type,
    tipo: null,
    aceita: ehTipo,
    conferir: (argumento, valor) => {
      const tipos = typeof argumento === 'string' ? [argumento] : argumento;
      const inteiro = Number.isInteger(valor) && tipos.includes('integer');
      return inteiro || tipos.includes(tipoJson(valor) ?? '') ? null : { tipos };
    },
  }),
  conferencia({
    regra: R.enum,
    tipo: null,
    aceita: ehListaComItens,
    conferir: (aceitos, valor) => umDaLista(valor, aceitos, { aceitos }),
  }),
  conferencia({
    regra: R.const,
    tipo: null,
    aceita: ehQualquer,
    conferir: (esperado, valor) => umDaLista(valor, [esperado], { esperado }),
  }),
  conferencia({
    regra: R.minItems,
    tipo: 'array',
    aceita: ehContagem,
    conferir: (min, itens) => noMinimo(min, itens.length),
  }),
  conferencia({
    regra: R.maxItems,
    tipo: 'array',
    aceita: ehContagem,
    conferir: (max, itens) => noMaximo(max, itens.length),
  }),
  conferencia({
    regra: R.uniqueItems,
    tipo: 'array',
    aceita: ehBooleano,
    conferir: (ligado, itens) => {
      if (!ligado) return null;
      const vistos = new Map<string, number>();
      let incerto = false;
      for (const [indice, item] of itens.entries()) {
        const texto = jsonCanonico(item ?? null);
        const primeiro = texto === null ? undefined : vistos.get(texto);
        if (primeiro !== undefined) return { primeiro, repetido: indice };
        if (texto === null) incerto = true;
        else vistos.set(texto, indice);
      }
      return incerto ? undefined : null;
    },
  }),
  conferencia({
    regra: R.minLength,
    tipo: 'string',
    aceita: ehContagem,
    conferir: (min, texto) => noMinimo(min, caracteres(texto)),
  }),
  conferencia({
    regra: R.maxLength,
    tipo: 'string',
    aceita: ehContagem,
    conferir: (max, texto) => noMaximo(max, caracteres(texto)),
  }),
  conferencia({
    regra: R.pattern,
    tipo: 'string',
    aceita: ehPadrao,
    conferir: (padrao, texto) => (compilarPadrao(padrao)?.test(texto) ? null : { padrao }),
  }),
  conferencia({
    regra: R.format,
    tipo: 'string',
    aceita: ehFormato,
    conferir: (formato, texto) => (FORMATOS.get(formato)?.(texto) ? null : { formato }),
  }),
  conferencia({
    regra: R.minimum,
    tipo: 'number',
    aceita: ehNumero,
    conferir: noMinimo,
  }),
  conferencia({
    regra: R.maximum,
    tipo: 'number',
    aceita: ehNumero,
    conferir: noMaximo,
  }),
  conferencia({
    regra: R.exclusiveMinimum,
    tipo: 'number',
    aceita: ehNumero,
    conferir: (min, atual) => (atual > min ? null : { min, atual }),
  }),
  conferencia({
    regra: R.exclusiveMaximum,
    tipo: 'number',
    aceita: ehNumero,
    conferir: (max, atual) => (atual < max ? null : { max, atual }),
  }),
  conferencia({
    regra: R.multipleOf,
    tipo: 'number',
    aceita: ehPositivo,
    conferir: (multiplo, atual) => {
      const quociente = atual / multiplo;
      if (!Number.isFinite(quociente)) return undefined;
      return Math.abs(Math.round(quociente) - quociente) <= 1e-6 ? null : { multiplo };
    },
  }),
];
