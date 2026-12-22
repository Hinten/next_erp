import { z } from 'zod';

/**
 * The attributes the ERP computes when it sends a listing. A person never types one: a wrong price
 * or a missing weight is corrected in the produto. By exact name, so `list_price`, `item_weight` and
 * the swatch photo stay ordinary fields.
 */

export const calculoAmazonSchema = z.enum(['preco', 'estoque', 'foto', 'pacote', 'parentesco']);
/** What an attribute is computed from. */
export type CalculoAmazon = z.infer<typeof calculoAmazonSchema>;

/** Named members of {@link calculoAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const CALCULO_AMAZON = {
  preco: 'preco',
  estoque: 'estoque',
  foto: 'foto',
  pacote: 'pacote',
  parentesco: 'parentesco',
} as const satisfies Record<string, CalculoAmazon>;

const C = CALCULO_AMAZON;

export const ATRIBUTOS_CALCULADOS_AMAZON = {
  purchasable_offer: C.preco,
  fulfillment_availability: C.estoque,
  main_product_image_locator: C.foto,
  other_product_image_locator_1: C.foto,
  other_product_image_locator_2: C.foto,
  other_product_image_locator_3: C.foto,
  other_product_image_locator_4: C.foto,
  other_product_image_locator_5: C.foto,
  other_product_image_locator_6: C.foto,
  other_product_image_locator_7: C.foto,
  other_product_image_locator_8: C.foto,
  item_package_weight: C.pacote,
  item_package_dimensions: C.pacote,
  parentage_level: C.parentesco,
  child_parent_sku_relationship: C.parentesco,
  variation_theme: C.parentesco,
} as const satisfies Record<string, CalculoAmazon>;

type AtributoCalculadoAmazon = keyof typeof ATRIBUTOS_CALCULADOS_AMAZON;

/**
 * The values the caller knows. The browser knows the parentage; the server knows them all. A name
 * that is there with `undefined` is known too: this listing has none.
 */
export type CalculadosFichaAmazon = Readonly<Partial<Record<AtributoCalculadoAmazon, unknown>>>;

/** What a name is computed from; `null` for an ordinary attribute. */
export function calculoDoAtributoAmazon(atributo: string): CalculoAmazon | null {
  return Object.hasOwn(ATRIBUTOS_CALCULADOS_AMAZON, atributo)
    ? ATRIBUTOS_CALCULADOS_AMAZON[atributo as AtributoCalculadoAmazon]
    : null;
}

/** The value given for a computed attribute; `undefined` when nobody gave one. */
export function valorCalculadoAmazon(calculados: CalculadosFichaAmazon, atributo: string): unknown {
  return calculoDoAtributoAmazon(atributo) === null
    ? undefined
    : calculados[atributo as AtributoCalculadoAmazon];
}

/**
 * The computed attributes the caller knows nothing of, for `avaliarFichaAmazon` in the BROWSER, which
 * does not know the price, the stock, the photos or the package. Without them, every complete draft
 * would show "fill in" on fields nobody can fill in.
 *
 * Never on the server: there every value is known, and a missing one is a real error.
 */
export function pendentesDoEnvioAmazon(calculados: CalculadosFichaAmazon): ReadonlySet<string> {
  const nomes = Object.keys(ATRIBUTOS_CALCULADOS_AMAZON);
  return new Set(nomes.filter((nome) => !Object.hasOwn(calculados, nome)));
}
