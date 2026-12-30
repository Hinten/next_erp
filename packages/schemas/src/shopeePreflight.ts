/**
 * The internal, READ-ONLY question the ERP's MCP functions ask the Shopee backend
 * (`POST /api/internal/mcp/preflight`), and its answer. Shared because neither side can
 * import the other. Every row is a DTO of `taxonomiaShopeeDto.ts`, the one the browser
 * reads, so the agent and the operator see the same category.
 *
 * A subpath of its own (`@delfrance/schemas/shopee-preflight`): no browser needs it.
 */
import { z } from 'zod';
import { mlDocumentId } from './mercadoLivreEdicao/preflight';
import {
  atributoDtoSchema,
  categoriaEncontradaDtoSchema,
  categoriaNoDtoSchema,
  categoriaResumoDtoSchema,
  faixaDtoSchema,
  recomendacaoDtoSchema,
} from './taxonomiaShopeeDto';

/** A Firestore document id that cannot address another path. */
export const shopeeDocumentId = mlDocumentId;
export const shopeeCategoryId = z.number().int().positive();
/** Listings of one product read in one question. */
export const SHOPEE_PREFLIGHT_MAX_ANUNCIOS = 10;

export const shopeePreflightSchema = z.strictObject({
  uid: shopeeDocumentId,
  integracaoId: shopeeDocumentId,
  consulta: z.discriminatedUnion('tipo', [
    /** The top-level categories. */
    z.strictObject({ tipo: z.literal('categorias') }),
    z.strictObject({ tipo: z.literal('busca'), termo: z.string().trim().min(2).max(120) }),
    z.strictObject({ tipo: z.literal('categoria'), categoryId: shopeeCategoryId }),
    /** The categories Shopee suggests for a product name. */
    z.strictObject({ tipo: z.literal('recomendacao'), nome: z.string().trim().min(2).max(255) }),
    /**
     * The listings of one product in the account (or one of them), live, with the
     * category of each. `categoria` adds one more, the one a proposal moves to.
     */
    z.strictObject({
      tipo: z.literal('anuncio'),
      produtoId: shopeeDocumentId,
      linkDocId: shopeeDocumentId.nullable(),
      categoria: shopeeCategoryId.nullable(),
    }),
  ]),
});
export type ShopeePreflight = z.infer<typeof shopeePreflightSchema>;

/** One category; the last three say something only on a leaf. */
export const shopeePreflightCategoria = categoriaNoDtoSchema.extend({
  atributos: z.array(atributoDtoSchema),
  /** The projection dropped a level: an attribute missing here may still exist. */
  truncated: z.boolean(),
  limites: z
    .object({
      itemNameLengthLimit: faixaDtoSchema.nullable(),
      itemDescriptionLengthLimit: faixaDtoSchema.nullable(),
    })
    .nullable(),
});
export type ShopeePreflightCategoria = z.infer<typeof shopeePreflightCategoria>;

export const shopeePreflightAnuncio = z.object({
  linkDocId: z.string(),
  /** The stored `item_id` that was asked about; `null` on a draft. */
  itemId: z.number().int().nullable(),
  /** `null`: a draft, or an id Shopee did not return. */
  aoVivo: z
    .object({
      item_name: z.string().nullable(),
      description: z.string().nullable(),
      category_id: z.number().int().nullable(),
      brand_id: z.number().int().nullable(),
      original_brand_name: z.string().nullable(),
      status: z.string().nullable(),
    })
    .nullable(),
});
export type ShopeePreflightAnuncio = z.infer<typeof shopeePreflightAnuncio>;

/** Each question fills its own fields; the others stay `null`. */
export const shopeePreflightResult = z.strictObject({
  /** The shop the account is bound to: the MCP compares it with the account it reads. */
  shopId: z.number().int().positive(),
  raizes: z.array(categoriaResumoDtoSchema).nullable(),
  busca: z
    .object({ resultados: z.array(categoriaEncontradaDtoSchema), truncated: z.boolean() })
    .nullable(),
  recomendacoes: z.array(recomendacaoDtoSchema).nullable(),
  /** An id outside the shop's tree is simply not here. */
  categorias: z.array(shopeePreflightCategoria).nullable(),
  anuncios: z.array(shopeePreflightAnuncio).nullable(),
});
export type ShopeePreflightResult = z.infer<typeof shopeePreflightResult>;
