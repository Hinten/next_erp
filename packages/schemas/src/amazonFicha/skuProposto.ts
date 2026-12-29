import { z } from 'zod';
import { bytesUtf8 } from './palavrasAmazon';

/**
 * The SKU a person proposes for a new Amazon listing. A SKU cannot be renamed on Amazon, so a wrong
 * one is refused while it is typed. It is judged exactly as it is: never trimmed, never repaired.
 *
 * The rule is the strictest of the three that see a SKU later, plus one. The listings path cannot
 * carry `/`, `\` or `..`; the write valve takes at most 40 code points and no control character; the
 * conta screen links no SKU with white space at either end. Here the 40 are UTF-8 bytes, which is
 * never looser, and an invisible character is refused anywhere: a SKU pasted from a page looks right
 * on the screen and is another SKU. `skuPropostoAcordo.test.ts` in `apps/amazon` keeps the four in agreement.
 *
 * Case counts: `ABC` and `abc` are two SKUs.
 */

const MAX_BYTES_SKU_AMAZON = 40;

/**
 * What a person cannot see, or cannot tell from a plain space: control and format characters, half
 * of a surrogate pair, the characters Unicode says to draw as nothing, the blank Braille pattern, and
 * every white space but U+0020 (a no-break space, a tab, a line separator).
 */
const INVISIVEL = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/u;

export const motivoSkuRecusadoAmazonSchema = z.enum([
  'vazio',
  'caractere-invalido',
  'espaco-na-ponta',
  'sem-caminho',
  'longo-demais',
]);
export type MotivoSkuRecusadoAmazon = z.infer<typeof motivoSkuRecusadoAmazonSchema>;

/** Named members of {@link motivoSkuRecusadoAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_SKU_RECUSADO_AMAZON = {
  vazio: 'vazio',
  caractereInvalido: 'caractere-invalido',
  espacoNaPonta: 'espaco-na-ponta',
  /** No listings request can name it in its path. */
  semCaminho: 'sem-caminho',
  longoDemais: 'longo-demais',
} as const satisfies Record<string, MotivoSkuRecusadoAmazon>;

const M = MOTIVO_SKU_RECUSADO_AMAZON;

/** The first thing wrong with a proposed SKU; `null` when it can be used. */
export function conferirSkuPropostoAmazon(sku: string): MotivoSkuRecusadoAmazon | null {
  if (sku === '') return M.vazio;
  if (INVISIVEL.test(sku)) return M.caractereInvalido;
  if (sku.startsWith(' ') || sku.endsWith(' ')) return M.espacoNaPonta;
  if (/[/\\]|\.\./.test(sku) || sku === '.') return M.semCaminho;
  return bytesUtf8(sku) > MAX_BYTES_SKU_AMAZON ? M.longoDemais : null;
}

/**
 * The SKUs that two or more listings of one family propose, the parent included: the exact text →
 * the `chave` of each one, in the order given. A listing with no SKU yet is not a repetition.
 */
export function skusRepetidosNaFamiliaAmazon(
  membros: readonly { readonly chave: string; readonly sku: string | null }[],
): ReadonlyMap<string, readonly string[]> {
  const chaves = new Map<string, string[]>();
  for (const { chave, sku } of membros) {
    if (sku === null || sku === '') continue;
    const mesmas = chaves.get(sku);
    if (mesmas) mesmas.push(chave);
    else chaves.set(sku, [chave]);
  }
  return new Map([...chaves].filter(([, mesmas]) => mesmas.length > 1));
}

/** `posição 5 (U+200B)`, counted in code points, so a plain emoji is one. */
function ondeInvisivel(sku: string): string {
  const caracteres = [...sku];
  const indice = caracteres.findIndex((caractere) => INVISIVEL.test(caractere));
  const codigo = (caracteres[indice]?.codePointAt(0) ?? 0).toString(16).toUpperCase();
  return `posição ${indice + 1} (U+${codigo.padStart(4, '0')})`;
}

/** What the person does about it. `motivo` is what {@link conferirSkuPropostoAmazon} gave. */
export function textoSkuRecusadoAmazon(sku: string, motivo: MotivoSkuRecusadoAmazon): string {
  switch (motivo) {
    case M.vazio:
      return 'Informe o SKU.';
    case M.caractereInvalido:
      return `Há um caractere invisível na ${ondeInvisivel(sku)}. Apague tudo e digite o SKU de novo, sem colar.`;
    case M.espacoNaPonta:
      return 'Tire o espaço do começo ou do fim do SKU.';
    case M.semCaminho:
      return 'O SKU não pode ter /, \\ ou .. nem ser só um ponto.';
    case M.longoDemais:
      return `Encurte o SKU: ${bytesUtf8(sku)} de ${MAX_BYTES_SKU_AMAZON} bytes. Letras com acento contam 2.`;
  }
}
