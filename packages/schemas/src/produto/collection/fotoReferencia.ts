import { z } from 'zod';
import type { CollectionMetadata } from '../../types';
import { microsSinceEpoch } from '../../shared/datetime';
import { fotoSchema } from '../../storage/foto';
import { produtoMeta } from './produto';

/** Who moved a photo to the references: the catalog MCP, or a person on the product screen. */
export const ORIGEM_FOTO_REFERENCIA_VALUES = ['mcp', 'operador'] as const;

export const origemFotoReferenciaSchema = z.enum(ORIGEM_FOTO_REFERENCIA_VALUES);
export type OrigemFotoReferencia = z.infer<typeof origemFotoReferenciaSchema>;

export const ORIGEM_FOTO_REFERENCIA = {
  mcp: 'mcp',
  operador: 'operador',
} as const satisfies Record<string, OrigemFotoReferencia>;

/**
 * `produtos/{produtoId}/fotosReferencia/{arquivoId}` — a photo that left the
 * product's gallery and is kept for consultation ("Fotos de referência").
 *
 * Only the REFERENCE moves: the doc carries the same `Foto` refs the gallery
 * element had, and the Storage object is never copied or moved.
 *
 * ⚠️ **The doc id IS the arquivo id** of `arquivoOuterRef`. That is what makes
 * archiving idempotent, and what lets the arquivo orphan sweep decide with one
 * point read per photo that a file is still wanted (`arquivoOrphanSweep.ts`).
 * A doc under any other id protects nothing: its file would be deleted.
 */
export const fotoReferenciaSchema = fotoSchema.extend({
  /** When it was archived, µs since epoch. */
  arquivadaEm: microsSinceEpoch('Arquivada em'),
  origem: origemFotoReferenciaSchema,
  /** The approved MCP proposal that archived it, when `origem` is `mcp`. */
  propostaId: z.string().nullable().default(null),
});

export type FotoReferencia = z.infer<typeof fotoReferenciaSchema>;

/** How many references one page of the panel, or of the MCP tool, reads. */
export const FOTOS_REFERENCIA_POR_PAGINA = 24;

export const fotoReferenciaMeta: CollectionMetadata = {
  collectionPath: 'produtos/{produtoId}/fotosReferencia',
  permissions: { ...produtoMeta.permissions },
  // Every read names one produto.
  noCollectionGroupRead: true,
  defaultQuery: {
    orderBy: [{ field: 'arquivadaEm', direction: 'desc' }],
    limit: 24, // FOTOS_REFERENCIA_POR_PAGINA: the index lint reads only literals here
  },
};

export const fotoReferencia = {
  schema: fotoReferenciaSchema,
  meta: fotoReferenciaMeta,
};
