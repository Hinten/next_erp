import {
  PARENTESCO_DEFINICAO_AMAZON as P,
  type ParentescoDefinicaoAmazon,
} from '../definicaoAmazon';
import type { CalculadosFichaAmazon } from './calculados';
import { comValorDoCampoAmazon } from './escrita';
import { type ProjecaoFichaAmazon, noNoCaminhoAmazon } from './projecao';

/** A blank theme or SKU is none: the write-back would drop it, and nothing would say so. */
export function temTexto(valor: string | null): valor is string {
  return valor !== null && valor.trim() !== '';
}

/**
 * The three attributes that tie a family together on Amazon, for one listing of it: its level, its
 * parent and the theme. Each row also gets the selectors its schema declares.
 *
 * Amazon says nothing when one of them is not sent: the listing would be there, outside its family.
 * So what could not be built is told apart, and a send must refuse it:
 *
 * - `semValor`: the family does not have it yet. The name is left out of `calculados`, so in the
 *   browser the rules that need it wait;
 * - `semLugar`: this product type cannot hold it, or cannot hold one part of it.
 *
 * A send stops there, BEFORE the validator: on the server nothing is pending, so the validator would
 * say the same thing again. The rows of `conferirFamiliaAmazon` say what to do about a NEW listing. A
 * live one can have something here and only a warning, or no row at all: whoever updates it must leave
 * what ties it to its family as Amazon has it, or say why it stops.
 *
 * A listing with no family has the three names with no value: it is known that it has none.
 */
export function parentescoAmazon(
  projecao: ProjecaoFichaAmazon,
  papel: ParentescoDefinicaoAmazon,
  { tema, skuPai }: { readonly tema: string | null; readonly skuPai: string | null },
): {
  readonly calculados: CalculadosFichaAmazon;
  readonly semLugar: readonly string[];
  readonly semValor: readonly ('tema' | 'skuPai')[];
} {
  if (papel === P.nenhum) {
    const calculados = {
      parentage_level: undefined,
      child_parent_sku_relationship: undefined,
      variation_theme: undefined,
    };
    return { calculados, semLugar: [], semValor: [] };
  }
  const filho = papel === P.filho;
  const atributos: Readonly<Record<string, Readonly<Record<string, string | null>>>> = {
    parentage_level: { value: filho ? 'child' : 'parent' },
    child_parent_sku_relationship: {
      child_relationship_type: 'variation',
      ...(filho && { parent_sku: skuPai }),
    },
    variation_theme: { name: tema },
  };
  const temLugar = (atributo: string, chave: string): boolean => {
    const no = noNoCaminhoAmazon(projecao, [atributo, 0, chave]);
    return no !== null && !(no.tipo === 'folha' && no.semSaida);
  };

  const calculados: Record<string, unknown> = {};
  const semLugar: string[] = [];
  for (const [atributo, partes] of Object.entries(atributos)) {
    const lista = Object.entries(partes);
    if (!lista.every(([chave]) => temLugar(atributo, chave))) {
      // Not said of a parent's relationship: it has no `parent_sku`, and its level says the rest.
      if (filho || atributo !== 'child_parent_sku_relationship') semLugar.push(atributo);
    } else if (lista.every(([, valor]) => temTexto(valor))) {
      calculados[atributo] = lista.reduce<unknown>(
        (valor, [chave, parte]) =>
          comValorDoCampoAmazon(projecao, valor, [atributo, 0, chave], parte),
        undefined,
      );
    }
  }
  const semValor = [
    ...(temTexto(tema) ? [] : (['tema'] as const)),
    ...(filho && !temTexto(skuPai) ? (['skuPai'] as const) : []),
  ];
  return { calculados, semLugar, semValor };
}
