import { FORMA_RAIZ_ERP, precoDoProdutoNaLista } from '@delfrance/schemas';
import {
  catalogId,
  CatalogoError,
  montarFamilia,
  readChildren,
  readProducts,
  type Family,
  type Item,
  type LeituraCatalogo,
} from '../catalogo';
import { RecusaAtendenteError } from './contexto';

/**
 * One answer for every reason, so it does not tell a customer that a product is hidden.
 */
const NAO_ENCONTRADO =
  'Produto não encontrado. Procure de novo com buscar_produtos ou passe para uma pessoa.';

/** `nome` may be broken: the reads are tolerant. */
const temNome = (item: Item) => typeof item.data.nome === 'string' && item.data.nome.trim() !== '';

/** The flag is the parent's, so a variation alone cannot answer it. */
export const mostravel = (pai: Item) => !pai.data.paiId && !pai.data.ocultarDaIa && temNome(pai);

/** The options may be broken too, and one bad variation must not take the others with it. */
function comOpcoesLegiveis(item: Item): Item {
  const lidas: unknown = item.data.variacoesUid;
  const variacoesUid = Array.isArray(lidas) ? lidas.filter((v) => typeof v === 'string') : null;
  return { ...item, data: { ...item.data, variacoesUid } };
}

/** Null when the family is too big to read, or its records contradict each other. */
async function lerFamilia(ctx: LeituraCatalogo, pai: Item): Promise<Family | null> {
  try {
    const filhos = await readChildren(ctx, pai.id);
    const familia = montarFamilia(comOpcoesLegiveis(pai), filhos.map(comOpcoesLegiveis));
    return familia.forma === FORMA_RAIZ_ERP.formaIlegivel ? null : familia;
  } catch (err) {
    if (err instanceof CatalogoError) return null;
    throw err;
  }
}

/**
 * The family with its lowest price in the list, or null when nothing can be offered.
 * `aPartirDe`: some variation costs more, or has no price, so the one here is not
 * the price of the product.
 */
export async function familiaComPreco(ctx: LeituraCatalogo, pai: Item, listaId: string) {
  const familia = await lerFamilia(ctx, pai);
  if (!familia) return null;
  const unidades = familia.children.length > 0 ? familia.children : [pai];
  const precos = unidades.map((u) => precoDoProdutoNaLista(u.data, pai.data, listaId));
  const existentes = precos.filter((p) => p !== null);
  if (existentes.length === 0) return null;
  const preco = Math.min(...existentes);
  return { familia, preco, aPartirDe: precos.some((p) => p !== preco) };
}

export interface FamiliaVisivel extends Family {
  /** The id asked for: the parent's or a variation's. */
  pedido: Item;
  /** What a customer can choose between. Empty when the product has no options. */
  variacoes: Item[];
}

/** The family of any of its ids, or a refusal when a customer may not see it. */
export async function familiaVisivel(
  ctx: LeituraCatalogo,
  produtoId: string,
): Promise<FamiliaVisivel> {
  const ler = async (id: string) =>
    catalogId.safeParse(id).success ? (await readProducts(ctx, [id])).get(id) : undefined;
  const pedido = await ler(produtoId);
  const pai = pedido?.data.paiId ? await ler(pedido.data.paiId) : pedido;
  if (!pedido || !pai || !mostravel(pai)) throw new RecusaAtendenteError(NAO_ENCONTRADO);
  const familia = await lerFamilia(ctx, pai);
  if (!familia) throw new RecusaAtendenteError(NAO_ENCONTRADO);
  return {
    ...familia,
    pedido: familia.children.find((c) => c.id === pedido.id) ?? familia.parent,
    variacoes: familia.implicit ? [] : familia.children,
  };
}
