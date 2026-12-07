/**
 * The decisions of the Amazon listing link (master plan step 9), pure: every rule the two link
 * routes apply to what they read, so each one is tested without a read. The I/O body
 * (`vinculoManual.ts`) reads, calls these in the route ladder's order, and writes.
 *
 * ## The holder (the sellable unit the link sits under)
 *
 * {@link passoDoDetentorVinculoAmazon}: the picked produto's unit, by the order import's own
 * hop (`unidadeDoDonoAmazon`): a plain family-of-one root stands for its sole member, a kit for
 * itself, anything else for itself. Plus the KIT-MEMBER hop: a kit's sole member mirrors the
 * kit's `ehKit`, so a picked produto with `ehKit === true` and a parent asks for ONE read of
 * that parent ({@link detentorDoMembroDeKitVinculoAmazon}); when the parent is a kit
 * family-of-one root whose `filhoUnicoId` is the picked id, the holder is the parent (the kit
 * root every other channel binds to). A kit-variation child of a family of many stays itself.
 *
 * ## The SKU's existing links ({@link desfechoDosDonosVinculoAmazon})
 *
 * Over the LIVE donos (the produtos the docs sit under; a gone dono is ignored; two docs under
 * one dono are one dono): none ⇒ create; one whose UNIT is the holder, or the picked produto's
 * PLAIN unit (`unidadeDoDonoAmazon`, without the kit-member hop) ⇒ `existente` (no Amazon
 * call), naming the dono's unit, with that dono's OWN docs (a link id says nothing of the
 * produto, so a gone dono may hold a doc of the same id); one on another unit ⇒ `ja-vinculado`
 * with that unit; two or more, or the lookup's limit reached ⇒ `vinculo-ambiguo`. Units are
 * compared, never dono ids: a family-of-one root's link and its member's pick are the same unit.
 *
 * ⚠️ The plain unit is what makes `ja-vinculado` CONVERGE. A link that already sits under a
 * kit's sole member has that member as its unit (what an order line of the SKU binds to), while
 * every pick of that family resolves to the kit root: without it, posting again with the
 * `produtoId` the refusal named would be refused for ever.
 *
 * ## Refusal 4 ({@link recusaDeVariacoesVinculoAmazon})
 *
 * The listings flows' own rule (`listings/vinculoListing.ts`): a unit with a child other than a
 * kit root's sole member sells nothing of its own. Checked before any Amazon call.
 *
 * ## Amazon's live listing
 *
 * {@link itemDaBuscaVinculoAmazon}: the search hit is the item whose `sku` is EXACTLY the SKU
 * (`===`: no trim, no case fold, no prefix). {@link decisaoDoListingVinculoAmazon}: the stock
 * flow's gate (`estoque/gateListing.ts`) with no stored ASIN, so it refuses `nao-listado`,
 * `pai` and `afn`; `asin-divergente` needs a stored ASIN and cannot fire (a `RangeError` if it
 * ever did). A `PACKAGE_HIERARCHY` container is counted, and
 * {@link decisaoDoPacoteVinculoAmazon} asks the operator to confirm it unless the holder is a
 * kit or the request already confirmed (`confirmarPacote: true`).
 *
 * ## The link doc ({@link docVinculoAmazon})
 *
 * Built by name and parsed with `produtoAmazonLinkSchema`: the conta ref
 * (`documents/integracao/<id>`), the SKU, the BR summary's ASIN and product type (each only when
 * the BR summaries agree on one non-empty value, else `null`), `name` = the BR summary's
 * non-empty `itemName`, else the SKU, plus the schema's defaults — 15 keys, and NEVER a parent
 * pointer (`produtoAmazonPaiOuterRef`): a new link is never a child link.
 *
 * PURE: no Firestore, no clock, no network.
 */
import { type ListingAmazon, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';
import {
  MOTIVO_RECUSA_VINCULO_AMAZON,
  type ProdutoAmazonLink,
  ehFamiliaDeUm,
  naoDocId,
  produtoAmazonLinkSchema,
  toOuterRef,
} from '@delfrance/schemas';

import { avaliarListingEstoqueAmazon } from '../estoque/gateListing';
import { CONTADOR_ESTOQUE_AMAZON, MOTIVO_ESTOQUE_AMAZON } from '../estoque/motivosEstoque';
import { unidadeComVariacoesListingAmazon } from '../listings/vinculoListing';
import {
  type DocVinculoAmazon,
  type DonoLidoAmazon,
  type LeituraVinculosDoSkuAmazon,
  unidadeDoDonoAmazon,
} from '../pedidos/vinculoProdutoAmazon';

/** A produto document as read (masked or whole). */
type Raw = Readonly<Record<string, unknown>>;

/* -------------------------------------------------------------------------- */
/*                                  the holder                                */
/* -------------------------------------------------------------------------- */

/** The holder, or the one parent read the kit-member hop needs first (module header). */
export type PassoDetentorVinculoAmazon =
  | { readonly tipo: 'detentor'; readonly detentorId: string }
  | { readonly tipo: 'ler-pai'; readonly paiId: string };

/**
 * The first step of the holder (module header): a picked kit with a parent other than itself
 * asks for that parent's read (`ler-pai`); anything else is decided here, with no read — a
 * `paiId` that is no document id included: it names no parent that can be read.
 * `raw` holds at least `ehKit`, `paiId` and `filhoUnicoId`.
 */
export function passoDoDetentorVinculoAmazon(
  produtoId: string,
  raw: Raw,
): PassoDetentorVinculoAmazon {
  const paiId = raw.paiId;
  if (raw.ehKit === true && typeof paiId === 'string' && !naoDocId(paiId) && paiId !== produtoId) {
    return { tipo: 'ler-pai', paiId };
  }
  return { tipo: 'detentor', detentorId: unidadeDoDonoAmazon(produtoId, raw) };
}

/**
 * The holder of a picked kit whose parent was read (`pai`: its document, or `null` when gone):
 * the parent when it is a kit family-of-one root whose sole member is the picked produto, else
 * the picked produto's own unit.
 */
export function detentorDoMembroDeKitVinculoAmazon(
  produtoId: string,
  raw: Raw,
  paiId: string,
  pai: Raw | null,
): string {
  if (
    pai !== null &&
    pai.ehKit === true &&
    ehFamiliaDeUm({
      id: paiId,
      paiId: pai.paiId as string | null | undefined,
      filhoUnicoId: pai.filhoUnicoId as string | null | undefined,
    }) &&
    pai.filhoUnicoId === produtoId
  ) {
    return paiId;
  }
  return unidadeDoDonoAmazon(produtoId, raw);
}

/* -------------------------------------------------------------------------- */
/*                           the SKU's existing links                         */
/* -------------------------------------------------------------------------- */

/** What the SKU's existing links decide (module header). */
export type DesfechoDonosVinculoAmazon =
  | { readonly tipo: 'criar' }
  | {
      readonly tipo: 'existente';
      /** The live dono's unit: the holder, or the picked produto's plain unit. */
      readonly produtoId: string;
      /** The live dono's OWN link docs of the SKU (at least one), by id. */
      readonly docs: readonly DocVinculoAmazon[];
    }
  | {
      readonly tipo: 'recusado';
      readonly motivo: typeof MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado;
      /** The unit that already holds the SKU. */
      readonly produtoId: string;
    }
  | {
      readonly tipo: 'recusado';
      readonly motivo: typeof MOTIVO_RECUSA_VINCULO_AMAZON.vinculoAmbiguo;
    };

const CRIAR: DesfechoDonosVinculoAmazon = { tipo: 'criar' };
const AMBIGUO: DesfechoDonosVinculoAmazon = {
  tipo: 'recusado',
  motivo: MOTIVO_RECUSA_VINCULO_AMAZON.vinculoAmbiguo,
};

/** The units the picked produto stands for (module header): either one is "already linked". */
export interface UnidadesDaEscolhaVinculoAmazon {
  /** The holder: where a new link would sit. */
  readonly detentorId: string;
  /** The picked produto's plain unit (`unidadeDoDonoAmazon`). */
  readonly unidadeId: string;
}

/**
 * The SKU's existing links against the pick (module header). `leitura` is the lookup
 * (`lerVinculosDoSkuAmazon`); `donos` the donos read by id (`lerDonosAmazon`, a gone one
 * `null`), in any order; only a dono of one of `leitura`'s docs counts.
 */
export function desfechoDosDonosVinculoAmazon(
  leitura: LeituraVinculosDoSkuAmazon,
  donos: readonly (DonoLidoAmazon | null)[],
  escolha: UnidadesDaEscolhaVinculoAmazon,
): DesfechoDonosVinculoAmazon {
  if (leitura.tipo === 'limite') return AMBIGUO;
  const donosDosDocs = new Set(leitura.docs.map((d) => d.donoId));
  const vivos = new Map<string, DonoLidoAmazon>();
  for (const dono of donos) {
    if (dono !== null && donosDosDocs.has(dono.id)) vivos.set(dono.id, dono);
  }
  const [unico, outro] = [...vivos.values()];
  if (unico === undefined) return CRIAR;
  if (outro !== undefined) return AMBIGUO;
  if (unico.unidadeId !== escolha.detentorId && unico.unidadeId !== escolha.unidadeId) {
    return {
      tipo: 'recusado',
      motivo: MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado,
      produtoId: unico.unidadeId,
    };
  }
  const docs = leitura.docs
    .filter((d) => d.donoId === unico.id)
    .sort((a, b) => (a.linkId < b.linkId ? -1 : 1));
  return { tipo: 'existente', produtoId: unico.unidadeId, docs };
}

/* -------------------------------------------------------------------------- */
/*                                  refusal 4                                 */
/* -------------------------------------------------------------------------- */

/**
 * Refusal 4 for the holder (module header): `unidade-com-variacoes` when the children seek
 * (`filhosIds`, at most `LIMITE_FILHOS_UNIDADE_LISTING_AMAZON`) found a child other than a kit
 * root's sole member, else `null`. `raw` is the holder's document (`ehKit`, `paiId`,
 * `filhoUnicoId`).
 */
export function recusaDeVariacoesVinculoAmazon(
  detentorId: string,
  raw: Raw,
  filhosIds: readonly string[],
): typeof MOTIVO_RECUSA_VINCULO_AMAZON.unidadeComVariacoes | null {
  return unidadeComVariacoesListingAmazon(detentorId, { raw, filhosIds })
    ? MOTIVO_RECUSA_VINCULO_AMAZON.unidadeComVariacoes
    : null;
}

/* -------------------------------------------------------------------------- */
/*                            Amazon's live listing                           */
/* -------------------------------------------------------------------------- */

/** The search answer's item for `sku`: its `sku` EXACTLY equal, else `null` (module header). */
export function itemDaBuscaVinculoAmazon(
  itens: readonly ListingAmazon[],
  sku: string,
): ListingAmazon | null {
  return itens.find((item) => item.sku === sku) ?? null;
}

/** A refusal of the live listing, as the link routes answer it. */
export type RecusaListingVinculoAmazon =
  | typeof MOTIVO_RECUSA_VINCULO_AMAZON.naoListado
  | typeof MOTIVO_RECUSA_VINCULO_AMAZON.pai
  | typeof MOTIVO_RECUSA_VINCULO_AMAZON.afn;

/** The gate's verdict on the live listing (module header). */
export type DecisaoListingVinculoAmazon =
  | { readonly tipo: 'recusado'; readonly motivo: RecusaListingVinculoAmazon }
  | {
      readonly tipo: 'apto';
      readonly listing: ListingAmazon;
      /** A `PACKAGE_HIERARCHY` container ({@link decisaoDoPacoteVinculoAmazon}). */
      readonly pacote: boolean;
    };

/** The link has no stored ASIN yet: the gate compares none. */
const SEM_ASIN = { asinsDoVinculo: [] } as const;

/**
 * The stock flow's gate on the live listing (`null` = Amazon has none), with no stored ASIN
 * (module header).
 */
export function decisaoDoListingVinculoAmazon(
  listing: ListingAmazon | null,
): DecisaoListingVinculoAmazon {
  if (listing === null) {
    return { tipo: 'recusado', motivo: MOTIVO_RECUSA_VINCULO_AMAZON.naoListado };
  }
  const veredicto = avaliarListingEstoqueAmazon(listing, SEM_ASIN);
  if (veredicto.enviavel) {
    return {
      tipo: 'apto',
      listing,
      pacote: veredicto.contagens.includes(CONTADOR_ESTOQUE_AMAZON.pacote),
    };
  }
  switch (veredicto.motivo) {
    case MOTIVO_ESTOQUE_AMAZON.naoListado:
      return { tipo: 'recusado', motivo: MOTIVO_RECUSA_VINCULO_AMAZON.naoListado };
    case MOTIVO_ESTOQUE_AMAZON.pai:
      return { tipo: 'recusado', motivo: MOTIVO_RECUSA_VINCULO_AMAZON.pai };
    case MOTIVO_ESTOQUE_AMAZON.afn:
      return { tipo: 'recusado', motivo: MOTIVO_RECUSA_VINCULO_AMAZON.afn };
    case MOTIVO_ESTOQUE_AMAZON.asinDivergente:
      throw new RangeError('[amazon/vinculos] asin-divergente sem ASIN guardado');
  }
}

/** What a `PACKAGE_HIERARCHY` container decides (module header). */
export type DecisaoPacoteVinculoAmazon = 'criar' | 'confirmar-pacote';

/**
 * The container rule (module header): `criar` when the listing is no container, the request
 * confirmed (`confirmarPacote === true`) or the holder is a kit; `confirmar-pacote` for a
 * non-kit holder.
 */
export function decisaoDoPacoteVinculoAmazon(entrada: {
  readonly pacote: boolean;
  readonly confirmarPacote: boolean | null | undefined;
  readonly detentorEhKit: boolean;
}): DecisaoPacoteVinculoAmazon {
  return !entrada.pacote || entrada.confirmarPacote === true || entrada.detentorEhKit
    ? 'criar'
    : 'confirmar-pacote';
}

/* -------------------------------------------------------------------------- */
/*                                 the link doc                               */
/* -------------------------------------------------------------------------- */

/** A non-empty string, or `null`. */
function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/** The one non-empty value the summaries agree on, else `null`. */
function valorUnico(valores: readonly unknown[]): string | null {
  const distintos = [...new Set(valores.map(textoNaoVazio).filter((v): v is string => v !== null))];
  const [unico, outro] = distintos;
  return unico !== undefined && outro === undefined ? unico : null;
}

/** What {@link docVinculoAmazon} builds from. */
export interface EntradaDocVinculoAmazon {
  readonly contaId: string;
  readonly sku: string;
  /** The live listing the gate passed. */
  readonly listing: ListingAmazon;
}

/** The link doc a link route creates, parsed (module header): 15 keys, no parent pointer. */
export function docVinculoAmazon(entrada: EntradaDocVinculoAmazon): ProdutoAmazonLink {
  const resumosBr = (entrada.listing.summaries ?? []).filter(
    (r) => r.marketplaceId === MARKETPLACE_ID_BR,
  );
  // `itemName` is not typed by the package: read untyped off the passthrough and narrowed.
  const titulo =
    resumosBr
      .map((r) => textoNaoVazio((r as Readonly<Record<string, unknown>>).itemName))
      .find((t): t is string => t !== null) ?? null;
  return produtoAmazonLinkSchema.parse({
    contaAmazonOuterRef: toOuterRef(`integracao/${entrada.contaId}`),
    name: titulo ?? entrada.sku,
    sku: entrada.sku,
    asin: valorUnico(resumosBr.map((r) => r.asin)),
    productType: valorUnico(resumosBr.map((r) => r.productType)),
  });
}
