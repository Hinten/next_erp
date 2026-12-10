import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import type { CollectionMetadata } from './types';
import { integracaoTipoSchema } from './integracao';
import { linkVariacoesShopeeSchema } from './produto/collection/shopeeLinkVariacoes';

// Mirror `PERM.produto` from @delfrance/auth; duplicated locally to avoid a
// circular dep.
const PERM_PRODUTO_READ = 1n << 8n;
const PERM_PRODUTO_WRITE = 1n << 9n;
const PERM_PRODUTO_DELETE = 1n << 10n;

/**
 * TipoVariacaoEnum — int-coded variation type, mirroring
 * `packages/produtos/lib/src/models.dart`. Stored as the integer.
 */
export const tipoVariacaoSchema = z.union([
  z.literal(0), // outros
  z.literal(1), // tamanho
  z.literal(2), // cor
]);
export type TipoVariacao = z.infer<typeof tipoVariacaoSchema>;

export const TIPO_VARIACAO = {
  outros: 0,
  tamanho: 1,
  cor: 2,
} as const satisfies Record<string, TipoVariacao>;

export const TIPO_VARIACAO_LABELS: Record<TipoVariacao, string> = {
  0: 'Outros',
  1: 'Tamanho',
  2: 'Cor',
};

/**
 * ExternalVariacaoLink — embedded inside `Variante.externalVariacaoLinks`.
 * Mirrors the Flutter `ExternalVariacaoLink` model.
 */
export const externalVariacaoLinkSchema = z.strictObject({
  tipo: integracaoTipoSchema,
  integracaoId: z.string().min(1),
  externalId: z.string().min(1),
  externalName: z.string().nullable().optional(),
  // millisecondsSinceEpoch INT (#484/#486, legacy `maybeDateTimeToJson` parity).
  timestamp: millisSinceEpoch().nullable().optional(),
});
export type ExternalVariacaoLink = z.infer<typeof externalVariacaoLinkSchema>;

/**
 * Variante — single variation entry embedded inside `GrupoDeVariacoes.variacoes`.
 * Mirrors the Flutter `Variante` model.
 */
export const varianteSchema = z.strictObject({
  id: z.string().min(1),
  nome: z.string().min(1),
  codigo: z.string().nullable().optional(),
  variantesVinculadasIds: z.array(z.string()).nullable().optional(),
  externalVariacaoLinks: z.array(externalVariacaoLinkSchema).nullable().optional(),
  // millisecondsSinceEpoch INT (#484/#486, legacy `maybeDateTimeToJson` parity).
  timestamp: millisSinceEpoch().nullable().optional(),
});
export type Variante = z.infer<typeof varianteSchema>;

/**
 * GrupoDeVariacoes — collection of variation groups (Tamanho, Cor, etc).
 *
 * The marketplace link arrays:
 *  - Shopee links are typed here, field and element. They are authored by the
 *    product import and by the Shopee tab of the grupo's edit page
 *    (`/variacoes/[id]`).
 *  - Loja Integrada's contract is the ELEMENT schema, its tolerant reader and its
 *    uniqueness validator in `produto/collection/lojaIntegradaLinkVariacoes.ts`,
 *    enforced where a link is WRITTEN (the web linker, the product import) and
 *    checked by the publish pre-flight, which writes no link. The field below
 *    stays `z.array(z.json())` ON PURPOSE: the form validates the whole document
 *    on every save, so a typed field would let one half-made stored link block
 *    renaming the grupo or adding a size — the trap the Loja Integrada conta
 *    screen already hit. Read it only through `lerLinksVariacoesLi`.
 *  - Amazon has two fields: `linksVariacoesAmazon` stays untyped and unread, and
 *    `vinculosVariacoesAmazon` is the Amazon family page's pre-fill of a family's
 *    axis values, per conta (master plan step 11), tolerant on purpose for the
 *    same reason as the Loja Integrada field.
 */
export const grupoDeVariacoesSchema = z.object({
  nome: z.string().min(1),
  codigo: z.string().nullable().optional(),
  ordem: z.number().int().default(1),
  tipo: tipoVariacaoSchema.nullable().optional(),
  permiteFotos: z.boolean().default(false),
  // millisecondsSinceEpoch INT (#484/#486, legacy `maybeDateTimeToJson` parity);
  // reads tolerate a stray ISO/µs value via the codec.
  // `.default(null)`, never a bare `.optional()`: the TableView update-
  // monitor runs a CLASSIC `orderBy(ultimaModificacao, 'desc').limit(1)`,
  // which EXCLUDES documents missing the key — so a dropped key hides the
  // row from the staleness check, silently. Pinned by
  // `defaultQuery.sortKeyPresence.test.ts`.
  ultimaModificacao: millisSinceEpoch().nullable().default(null),
  timestamp: millisSinceEpoch().nullable().optional(),
  variacoesIds: z.array(z.string()).default([]),
  variacoes: z.array(varianteSchema).nullable().optional(),

  linksVariacoesShopee: z.array(linkVariacoesShopeeSchema).nullable().optional(),
  linksVariacoesli: z.array(z.json()).nullable().optional(),
  linksVariacoesAmazon: z.array(z.json()).nullable().optional(),
  // Amazon (step 11): the conta-scoped pre-fill of a family's axis values. Tolerant ON PURPOSE,
  // as `linksVariacoesli`: its element contract comes with its first reader.
  vinculosVariacoesAmazon: z.array(z.json()).nullable().optional(),
});

export type GrupoDeVariacoes = z.infer<typeof grupoDeVariacoesSchema>;

export const grupoDeVariacoesMeta: CollectionMetadata = {
  collectionPath: 'grupoDeVariacoes',
  permissions: {
    read: PERM_PRODUTO_READ,
    write: PERM_PRODUTO_WRITE,
    delete: PERM_PRODUTO_DELETE,
  },
  defaultQuery: {
    orderBy: [{ field: 'ordem', direction: 'asc' }],
    limit: 50,
    columns: ['nome', 'codigo', 'ordem', 'permiteFotos'],
  },
};

export const grupoDeVariacoes = {
  schema: grupoDeVariacoesSchema,
  meta: grupoDeVariacoesMeta,
};
