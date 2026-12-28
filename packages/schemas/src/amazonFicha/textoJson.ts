import { z } from 'zod';
import { MAX_BYTES_TEXTO_JSON_FICHA_AMAZON } from '../produto/collection/amazonLinkFicha';
import { itensJson, jsonCanonico, lerPropria, tipoJson } from './jsonCanonico';
import { bytesUtf8 } from './palavrasAmazon';

/**
 * The stored text of one draft value: its reader and its writer. The stored form is fixed in
 * `produto/collection/amazonLinkFicha.ts`: the text is the {@link jsonCanonico} of the value, and a
 * JSON `null` is stored only as the field `null`. So two equal texts are two equal values.
 *
 * The reader accepts only what the writer makes. A text in another form (`{ "a":1}`, `1.50`, two
 * equal keys) is `malformado` and never repaired: a repair would change a stored value in silence,
 * and the text comparison above would stop being a value comparison.
 *
 * The round trip: a `texto` from the writer reads back as a `valor` with that same text, and a
 * `nulo` from the writer, stored as the field `null`, reads back as `ausente`.
 */

/** Why a text or a value is refused. */
export const motivoTextoJsonAmazonSchema = z.enum([
  /** The stored field is not a text. */
  'nao-texto',
  'vazio',
  /** Over {@link MAX_BYTES_TEXTO_JSON_FICHA_AMAZON} bytes of UTF-8. */
  'grande-demais',
  /** Not JSON. */
  'sintaxe',
  /** The text `null`: the field itself must be `null`. */
  'nulo',
  /** Not a finite number, or an integer JavaScript would round. */
  'numero-impreciso',
  /** Nested deeper than {@link jsonCanonico} goes. */
  'profundo',
  /** JSON, but not in the one stored form. */
  'nao-canonico',
  /** Writer only: a value JSON cannot carry (a `Date`, a function, `undefined`). */
  'nao-json',
]);
export type MotivoTextoJsonAmazon = z.infer<typeof motivoTextoJsonAmazonSchema>;

/** Named members of {@link motivoTextoJsonAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_TEXTO_JSON_AMAZON = {
  naoTexto: 'nao-texto',
  vazio: 'vazio',
  grandeDemais: 'grande-demais',
  sintaxe: 'sintaxe',
  nulo: 'nulo',
  numeroImpreciso: 'numero-impreciso',
  profundo: 'profundo',
  naoCanonico: 'nao-canonico',
  naoJson: 'nao-json',
} as const satisfies Record<string, MotivoTextoJsonAmazon>;

const M = MOTIVO_TEXTO_JSON_AMAZON;

export type LeituraTextoJsonAmazon =
  /** The field is `null`, or is not there. */
  | { readonly tipo: 'ausente' }
  | { readonly tipo: 'malformado'; readonly motivo: MotivoTextoJsonAmazon }
  /** `canonico` is the text that was read. */
  | { readonly tipo: 'valor'; readonly valor: unknown; readonly canonico: string };

export type EscritaTextoJsonAmazon =
  /** Store the field as `null`. */
  | { readonly tipo: 'nulo' }
  | { readonly tipo: 'texto'; readonly texto: string }
  /** Nothing to store. Never treat it as "no value": the person typed something. */
  | { readonly tipo: 'recusado'; readonly motivo: MotivoTextoJsonAmazon };

/**
 * Why a text cannot carry the value exactly; `null` when it can. With several bad parts, the reason
 * of any one of them. A stack and a set of what was seen, so a value of any depth, or a cyclic one,
 * ends. Depth is not judged here: {@link jsonCanonico} is the only place that counts levels.
 */
function parteRecusada(valor: unknown): MotivoTextoJsonAmazon | null {
  const pilha: unknown[] = [valor];
  const vistos = new Set<unknown>();
  while (pilha.length > 0) {
    const atual = pilha.pop();
    if (typeof atual === 'number') {
      // An integer past the safe range was already rounded: `9007199254740993` reads as `…992`.
      const exato = Number.isInteger(atual) ? Number.isSafeInteger(atual) : Number.isFinite(atual);
      if (!exato) return M.numeroImpreciso;
      continue;
    }
    const tipo = tipoJson(atual);
    if (tipo === null) return M.naoJson;
    if ((tipo !== 'array' && tipo !== 'object') || vistos.has(atual)) continue;
    vistos.add(atual);
    // A loop, not `push(...filhos)`: a very long list would overflow the call stack.
    if (tipo === 'array') {
      for (const item of itensJson(atual as readonly unknown[])) pilha.push(item);
      continue;
    }
    for (const chave of Object.keys(atual as object)) {
      const campo = lerPropria(atual, chave);
      if (campo !== undefined) pilha.push(campo);
    }
  }
  return null;
}

function malformado(motivo: MotivoTextoJsonAmazon): LeituraTextoJsonAmazon {
  return { tipo: 'malformado', motivo };
}

/** One stored `valor` or `base.valor`, read strictly. */
export function lerTextoJsonAmazon(texto: unknown): LeituraTextoJsonAmazon {
  if (texto === null || texto === undefined) return { tipo: 'ausente' };
  if (typeof texto !== 'string') return malformado(M.naoTexto);
  if (texto === '') return malformado(M.vazio);
  // Before the parse: a huge text is refused without the cost of reading it.
  if (bytesUtf8(texto) > MAX_BYTES_TEXTO_JSON_FICHA_AMAZON) return malformado(M.grandeDemais);

  let valor: unknown;
  try {
    valor = JSON.parse(texto);
  } catch (err) {
    if (err instanceof SyntaxError) return malformado(M.sintaxe);
    // An engine that parses by recursion runs out of stack on a very deep text.
    if (err instanceof RangeError) return malformado(M.profundo);
    throw err;
  }
  if (valor === null) return malformado(M.nulo);
  const motivo = parteRecusada(valor);
  if (motivo !== null) return malformado(motivo);
  const canonico = jsonCanonico(valor);
  // Every part has a text, so only the depth is left to refuse.
  if (canonico === null) return malformado(M.profundo);
  return canonico === texto ? { tipo: 'valor', valor, canonico } : malformado(M.naoCanonico);
}

function recusado(motivo: MotivoTextoJsonAmazon): EscritaTextoJsonAmazon {
  return { tipo: 'recusado', motivo };
}

/** What to store for a value. The caller clears a value with `null`; `undefined` is refused. */
export function textoJsonAmazon(valor: unknown): EscritaTextoJsonAmazon {
  if (valor === null) return { tipo: 'nulo' };
  const motivo = parteRecusada(valor);
  if (motivo !== null) return recusado(motivo);
  const texto = jsonCanonico(valor);
  if (texto === null) return recusado(M.profundo);
  if (bytesUtf8(texto) > MAX_BYTES_TEXTO_JSON_FICHA_AMAZON) return recusado(M.grandeDemais);
  return { tipo: 'texto', texto };
}
