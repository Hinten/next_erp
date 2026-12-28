import { type ObjetoJson, type TipoJson, ehObjetoJson, lerPropria } from './jsonCanonico';
import { CONFERENCIAS_AMAZON, CONFERENCIA_LIFECYCLE } from './palavrasAmazon';
import {
  CONFERENCIAS_PADRAO,
  type Conferencia,
  type PalavraDoEsquema,
  ehListaDeTextos,
} from './palavrasPadrao';
import type { RegraNaoSuportadaAmazon } from './regras';

/**
 * How an Amazon product type schema is read: the table of every keyword this validator knows, the
 * local `$ref`, and three questions answered without any value: which rules are out of reach
 * ({@link regrasNaoSuportadasAmazon}), which attributes a condition reads ({@link atributosLidos})
 * and whether it can refuse something it does not name ({@link pedeSemNome}).
 *
 * A keyword is one of three things:
 * - INFORMATION: no effect on a verdict;
 * - in {@link PALAVRAS}, with an argument it accepts: applied;
 * - anything else: "not verified". An unknown keyword, an unsupported form (`items` as a list,
 *   `minContains`) and a malformed argument (`required: 'x'`) all end there. Never a throw, never a
 *   silent pass.
 */

const INFORMATIVAS: ReadonlySet<string> = new Set([
  '$anchor',
  '$comment',
  '$defs',
  '$id',
  '$schema',
  '$vocabulary',
  'default',
  'deprecated',
  'description',
  'editable',
  'enumNames',
  'examples',
  'hidden',
  'readOnly',
  'replacedBy',
  'replaces',
  'title',
  'writeOnly',
]);

/** A schema is an object or a boolean: `true` accepts everything, `false` nothing. */
export function ehEsquema(no: unknown): no is ObjetoJson | boolean {
  return typeof no === 'boolean' || ehObjetoJson(no);
}

/**
 * A `$id` below the root starts another document: a `#/...` under it does not point into this one.
 * So that whole sub-schema is "not verified".
 */
export function ehOutroDocumento(no: unknown, caminho: string): boolean {
  return caminho !== '#' && ehObjetoJson(no) && lerPropria(no, '$id') !== undefined;
}

function ehListaDeEsquemas(argumento: unknown): boolean {
  return Array.isArray(argumento) && argumento.length > 0;
}

function nunca(): boolean {
  return false;
}

/**
 * The keywords that hold sub-schemas or sit beside another keyword, then the standard ones this
 * validator does not apply. Those are listed for their TYPE only: `minProperties` asks nothing of a
 * text, so there it is skipped like any keyword of another type.
 */
const ESTRUTURA: readonly (readonly [string, TipoJson | null, (argumento: unknown) => boolean])[] =
  [
    ['$ref', null, (argumento) => typeof argumento === 'string'],
    ['allOf', null, ehListaDeEsquemas],
    ['anyOf', null, ehListaDeEsquemas],
    ['oneOf', null, ehListaDeEsquemas],
    ['not', null, ehEsquema],
    ['if', null, ehEsquema],
    ['then', null, ehEsquema],
    ['else', null, ehEsquema],
    ['required', 'object', ehListaDeTextos],
    ['properties', 'object', ehObjetoJson],
    ['additionalProperties', 'object', ehEsquema],
    ['items', 'array', ehEsquema],
    ['contains', 'array', ehEsquema],
    ['selectors', 'array', ehListaDeTextos],
    ['minContains', 'array', nunca],
    ['maxContains', 'array', nunca],
    ['additionalItems', 'array', nunca],
    ['unevaluatedItems', 'array', nunca],
    ['minProperties', 'object', nunca],
    ['maxProperties', 'object', nunca],
    ['patternProperties', 'object', nunca],
    ['propertyNames', 'object', nunca],
    ['dependentRequired', 'object', nunca],
    ['dependentSchemas', 'object', nunca],
    ['unevaluatedProperties', 'object', nunca],
  ];

const PALAVRAS: ReadonlyMap<string, PalavraDoEsquema | Conferencia> = new Map<
  string,
  PalavraDoEsquema | Conferencia
>([
  ...ESTRUTURA.map(([nome, tipo, aceita]) => [nome, { tipo, aceita }] as const),
  ...[...CONFERENCIAS_PADRAO, ...CONFERENCIAS_AMAZON].map((c) => [c.regra, c] as const),
  ['$lifecycle', CONFERENCIA_LIFECYCLE],
]);

/** The keyword's row; `null` = information only; `undefined` = unknown. */
export function palavraDoEsquema(nome: string): PalavraDoEsquema | Conferencia | null | undefined {
  return INFORMATIVAS.has(nome) ? null : PALAVRAS.get(nome);
}

/** One more step of a schema path, escaped as RFC 6901 says. */
export function descerNoEsquema(caminho: string, ...passos: readonly (string | number)[]): string {
  return passos.reduce<string>(
    (ate, passo) => `${ate}/${String(passo).replaceAll('~', '~0').replaceAll('/', '~1')}`,
    caminho,
  );
}

export interface LugarNoEsquema {
  readonly no: unknown;
  readonly caminho: string;
}

/**
 * The target of a local `$ref` (`#` or `#/...`, percent-decoded as RFC 6901 says). `null` for a
 * remote one, an anchor, or a pointer that leads to no schema.
 */
export function resolverRef(raiz: unknown, ref: unknown): LugarNoEsquema | null {
  if (typeof ref !== 'string' || !/^#(?:\/|$)/.test(ref)) return null;
  let ponteiro: string;
  try {
    ponteiro = decodeURIComponent(ref.slice(1));
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  let no = raiz;
  for (const passo of ponteiro.split('/').slice(1)) {
    no = lerPropria(no, passo.replaceAll('~1', '/').replaceAll('~0', '~'));
  }
  return ehEsquema(no) ? { no, caminho: `#${ponteiro}` } : null;
}

/** The keywords whose sub-schemas look at the SAME value as the schema that holds them. */
const NO_MESMO_VALOR: ReadonlySet<string> = new Set([
  '$ref',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
]);
const EM_OUTRO_VALOR: ReadonlySet<string> = new Set(['additionalProperties', 'items', 'contains']);

/** The sub-schemas under one keyword, with their paths. `caminho` is the schema that holds it. */
export function subEsquemas(
  raiz: unknown,
  palavra: string,
  argumento: unknown,
  caminho: string,
): readonly LugarNoEsquema[] {
  if (palavra === '$ref') {
    const alvo = resolverRef(raiz, argumento);
    return alvo ? [alvo] : [];
  }
  const aqui = descerNoEsquema(caminho, palavra);
  if (palavra === 'properties' || palavra === '$defs') {
    return ehObjetoJson(argumento)
      ? Object.keys(argumento).map((nome) => ({
          no: argumento[nome],
          caminho: descerNoEsquema(aqui, nome),
        }))
      : [];
  }
  if (!NO_MESMO_VALOR.has(palavra) && !EM_OUTRO_VALOR.has(palavra)) return [];
  if (Array.isArray(argumento)) {
    return argumento.map((no: unknown, i) => ({ no, caminho: descerNoEsquema(aqui, i) }));
  }
  return [{ no: argumento, caminho: aqui }];
}

/**
 * A schema and every other one that looks at the SAME value through it, at any depth of conditions,
 * lists of schemas and `$ref`. Each once, the malformed ones too.
 */
function* noMesmoValor(raiz: unknown, esquema: unknown): Generator<unknown> {
  const vistos = new Set<unknown>();
  const pilha: unknown[] = [esquema];
  while (pilha.length > 0) {
    const no = pilha.pop();
    if (vistos.has(no)) continue;
    vistos.add(no);
    yield no;
    if (!ehObjetoJson(no)) continue;
    for (const [palavra, argumento] of Object.entries(no)) {
      if (!NO_MESMO_VALOR.has(palavra)) continue;
      for (const filho of subEsquemas(raiz, palavra, argumento, '#')) pilha.push(filho.no);
    }
  }
}

/** The attributes a root-level sub-schema names, in `properties` or `required`. Each once, sorted. */
export function atributosLidos(raiz: unknown, esquema: unknown): readonly string[] {
  const nomes = new Set<string>();
  for (const no of noMesmoValor(raiz, esquema)) {
    const pedidos = lerPropria(no, 'required');
    const descritos = lerPropria(no, 'properties');
    if (ehListaDeTextos(pedidos)) for (const nome of pedidos) nomes.add(nome);
    if (ehObjetoJson(descritos)) for (const nome of Object.keys(descritos)) nomes.add(nome);
  }
  return [...nomes].sort();
}

/** What {@link atributosLidos} reads. */
const COM_NOME: ReadonlySet<string> = new Set(['required', 'properties']);

/** In these, a sub-schema that asks for nothing is what refuses the draft. */
const INVERTEM: ReadonlySet<string> = new Set(['not', 'oneOf']);

function exigeAlgo(no: unknown): boolean {
  const pedidos = lerPropria(no, 'required');
  return ehListaDeTextos(pedidos) && pedidos.length > 0;
}

/**
 * Can a root-level sub-schema refuse a draft for something {@link atributosLidos} does not name?
 * `false` can, and so can `additionalProperties`, `minProperties`, a `const` for the whole draft, a
 * `not` of what every draft is, a keyword this validator does not know and another document. When in
 * doubt it can: the only price is one line on the screen.
 */
export function pedeSemNome(raiz: unknown, esquema: unknown): boolean {
  for (const no of noMesmoValor(raiz, esquema)) {
    // `undefined`: a condition with no `else`.
    if (no === true || no === undefined) continue;
    if (!ehObjetoJson(no) || lerPropria(no, '$id') !== undefined) return true;
    for (const [palavra, argumento] of Object.entries(no)) {
      const linha = palavraDoEsquema(palavra);
      if (argumento === undefined || linha === null) continue;
      // A draft is an object: the rules of a text or of a list ask nothing of it.
      if (linha?.tipo && linha.tipo !== 'object') continue;
      if (!linha?.aceita(argumento)) return true;
      if (palavra === '$ref' && resolverRef(raiz, argumento) === null) return true;
      if (INVERTEM.has(palavra) && ![argumento].flat().every(exigeAlgo)) return true;
      if (COM_NOME.has(palavra) || NO_MESMO_VALOR.has(palavra)) continue;
      if (palavra === 'additionalProperties' && argumento === true) continue;
      const ehTipo = palavra === 'type' && 'conferir' in linha;
      if (ehTipo && linha.conferir(argumento, {}, no) === null) continue;
      return true;
    }
  }
  return false;
}

/**
 * Every rule of the schema this validator cannot check, found without any value, in schema order. It
 * tells when Amazon starts to use a keyword we do not know.
 */
export function regrasNaoSuportadasAmazon(
  esquema: Readonly<Record<string, unknown>>,
): readonly RegraNaoSuportadaAmazon[] {
  const linhas: RegraNaoSuportadaAmazon[] = [];
  const vistos = new Set<unknown>();
  const pilha: LugarNoEsquema[] = [{ no: esquema, caminho: '#' }];
  for (let lugar = pilha.pop(); lugar !== undefined; lugar = pilha.pop()) {
    const { no, caminho } = lugar;
    if (typeof no === 'boolean' || vistos.has(no)) continue;
    if (!ehObjetoJson(no)) {
      linhas.push({ regra: 'schema', caminhoEsquema: caminho });
      continue;
    }
    vistos.add(no);
    if (ehOutroDocumento(no, caminho)) {
      linhas.push({ regra: '$id', caminhoEsquema: descerNoEsquema(caminho, '$id') });
      continue;
    }
    const filhos: LugarNoEsquema[] = [];
    for (const [palavra, argumento] of Object.entries(no)) {
      if (argumento === undefined) continue;
      const linha = palavraDoEsquema(palavra);
      const aplicavel = linha === null || linha?.aceita(argumento);
      if (!aplicavel || (palavra === '$ref' && resolverRef(esquema, argumento) === null)) {
        linhas.push({ regra: palavra, caminhoEsquema: descerNoEsquema(caminho, palavra) });
        continue;
      }
      for (const filho of subEsquemas(esquema, palavra, argumento, caminho)) filhos.push(filho);
    }
    // A stack gives back the last one first.
    for (const filho of filhos.reverse()) pilha.push(filho);
  }
  return linhas;
}
