/**
 * One listing as Amazon has it NOW, for the listing editor (master plan step 11): from what the
 * live read answered for a SKU to the fields of the wire row (`anuncioAoVivoAmazonSchema`,
 * `@delfrance/schemas`, whose header says what an empty one means). The SKU, and why it was not
 * read, are the caller's.
 *
 * ## The state, for our store (`MARKETPLACE_ID_BR`)
 *
 * The 404 of the SKU's own read is `ausente`; a listing with no summary of our store is
 * `incompleto`; any other is `listado`, with no ASIN and an empty status too. The gate
 * (`gateListing.ts`) calls the first two `nao-listado`, because it asks whether a value may be
 * SENT; here the difference is what the person sees. {@link DADOS_ANUNCIO_AO_VIVO_AMAZON} sits
 * beside the rule because `incompleto` is only true when the summaries were asked for.
 *
 * ## The product type is the FORM's
 *
 * `PRODUCT` is Amazon's root type, which our own stock patch names for every SKU
 * (`TIPO_PRODUTO_OFERTA`), and no form: it never counts. Then the submitted types
 * (`productTypes`) decide when one is left, and the summaries only when none is. Two different
 * submitted types are `null`, never the summary's: nobody can say which form is right.
 *
 * ## Raw
 *
 * The attributes and the issues are Amazon's own objects, not copied, not filtered and not cut:
 * their readers (`@delfrance/schemas/amazon-ficha`) choose by store and language.
 *
 * `productTypes`, `itemName`, `mainImage` and `variationTheme` are read as unknown: typing them in
 * the package would make a strange value of a name nobody else reads fail a whole stock page. A
 * strange shape gives `null` or nothing here, never a throw. Everything is compared as exact text.
 *
 * PURE: no Firestore, no clock, no network.
 */
import {
  DADOS_LISTING_AMAZON,
  type DadoListingAmazon,
  type ListingAmazon,
  MARKETPLACE_ID_BR,
  TIPO_PRODUTO_OFERTA,
} from '@delfrance/integrations-amazon-sp-api';
import {
  type AnuncioAoVivoAmazonEnviado,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON,
  type EstadoAnuncioAoVivoAmazon,
} from '@delfrance/schemas';

import {
  type LeituraListingAmazon,
  MOTIVO_GATE_LISTING_AMAZON,
  TIPO_RELACAO_LISTING_AMAZON,
} from './gateListing';

/** The datasets {@link lerAnuncioAoVivoAmazon} decides on: every read of it asks for all of them. */
export const DADOS_ANUNCIO_AO_VIVO_AMAZON = [
  DADOS_LISTING_AMAZON.resumos,
  DADOS_LISTING_AMAZON.atributos,
  DADOS_LISTING_AMAZON.issues,
  DADOS_LISTING_AMAZON.relacoes,
  DADOS_LISTING_AMAZON.tiposDeProduto,
] as const satisfies readonly DadoListingAmazon[];

/** What a read SKU says (module header). */
export type AnuncioLidoAmazon = Omit<AnuncioAoVivoAmazonEnviado, 'sku' | 'estado' | 'motivo'> & {
  readonly estado: Exclude<EstadoAnuncioAoVivoAmazon, typeof ESTADO_ANUNCIO_AO_VIVO_AMAZON.naoLido>;
};

type Objeto = Readonly<Record<string, unknown>>;

function ehObjeto(valor: unknown): valor is Objeto {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/** The objects of a per-store list that are of our store. */
function daLojaBr(lista: unknown): Objeto[] {
  if (!Array.isArray(lista)) return [];
  return (lista as readonly unknown[])
    .filter(ehObjeto)
    .filter((linha) => linha.marketplaceId === MARKETPLACE_ID_BR);
}

/** The non-empty texts, each once, in their order. */
function textosDistintos(valores: readonly unknown[]): string[] {
  return [...new Set(valores.filter((v): v is string => typeof v === 'string' && v !== ''))];
}

/** The one non-empty text the values agree on, else `null`. */
export function valorUnico(valores: readonly unknown[]): string | null {
  const [unico, outro] = textosDistintos(valores);
  return unico !== undefined && outro === undefined ? unico : null;
}

/** The first non-empty title of our store's summaries, else `null`. */
export function tituloDoListingAmazon(listing: ListingAmazon): string | null {
  const [titulo] = textosDistintos(daLojaBr(listing.summaries).map((r) => r.itemName));
  return titulo ?? null;
}

/** The form's product type (module header). */
function tipoDoFormulario(listing: ListingAmazon): string | null {
  for (const fonte of [(listing as Objeto).productTypes, listing.summaries]) {
    const tipos = daLojaBr(fonte)
      .map((linha) => linha.productType)
      .filter((tipo) => tipo !== TIPO_PRODUTO_OFERTA);
    if (textosDistintos(tipos).length > 0) return valorUnico(tipos);
  }
  return null;
}

/** The variation family Amazon formed in our store; `null` when it sent no block of our store. */
function relacaoDoListing(listing: ListingAmazon): AnuncioLidoAmazon['relacao'] {
  const blocos = (listing.relationships ?? []).filter((b) => b.marketplaceId === MARKETPLACE_ID_BR);
  if (blocos.length === 0) return null;
  const variacoes = blocos
    .flatMap((bloco) => bloco.relationships ?? [])
    .filter((relacao) => relacao.type === TIPO_RELACAO_LISTING_AMAZON.variacao);
  return {
    pais: textosDistintos(variacoes.flatMap((v) => v.parentSkus ?? [])),
    temas: textosDistintos(
      variacoes.map((v) => (ehObjeto(v.variationTheme) ? v.variationTheme.theme : null)),
    ),
    filhos: textosDistintos(variacoes.flatMap((v) => v.childSkus ?? [])).length,
  };
}

/** A finite number above 0, else `null`: a size of 0 says nothing. */
function medida(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) && valor > 0 ? valor : null;
}

/** The first main photo of our store with an `https` address. */
function imagemDoListing(listing: ListingAmazon): AnuncioLidoAmazon['imagem'] {
  for (const { mainImage } of daLojaBr(listing.summaries)) {
    if (!ehObjeto(mainImage)) continue;
    const { link } = mainImage;
    if (typeof link !== 'string' || !link.startsWith('https://')) continue;
    return { url: link, largura: medida(mainImage.width), altura: medida(mainImage.height) };
  }
  return null;
}

/** Every field of a row with nothing to show: an absent SKU's, and an unread one's. A fresh object. */
export function semDadosAoVivoAmazon(): Omit<AnuncioLidoAmazon, 'estado'> {
  return {
    asin: null,
    tipoProduto: null,
    titulo: null,
    status: [],
    atributos: null,
    problemas: null,
    relacao: null,
    imagem: null,
  };
}

/** What the live read of one SKU says, field by field (module header). */
export function lerAnuncioAoVivoAmazon(leitura: LeituraListingAmazon): AnuncioLidoAmazon {
  if (leitura === MOTIVO_GATE_LISTING_AMAZON.naoListado) {
    return { estado: ESTADO_ANUNCIO_AO_VIVO_AMAZON.ausente, ...semDadosAoVivoAmazon() };
  }
  const resumos = (leitura.summaries ?? []).filter((r) => r.marketplaceId === MARKETPLACE_ID_BR);
  return {
    estado:
      resumos.length > 0
        ? ESTADO_ANUNCIO_AO_VIVO_AMAZON.listado
        : ESTADO_ANUNCIO_AO_VIVO_AMAZON.incompleto,
    asin: valorUnico(resumos.map((r) => r.asin)),
    tipoProduto: tipoDoFormulario(leitura),
    titulo: tituloDoListingAmazon(leitura),
    status: textosDistintos(resumos.flatMap((r) => r.status ?? [])),
    atributos: ehObjeto(leitura.attributes) ? leitura.attributes : null,
    problemas: leitura.issues ?? null,
    relacao: relacaoDoListing(leitura),
    imagem: imagemDoListing(leitura),
  };
}
