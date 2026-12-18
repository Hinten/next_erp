import { createHash } from 'node:crypto';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { mintarSkuUnico } from '@delfrance/schemas';
import type { ToolContext } from './types';

/**
 * A SKU no produto holds, by the ERP's own rule (`mintarSkuUnico`, shared with
 * the web's "Gerar SKU único"). The probe reads through the tool transaction,
 * keys only, and rides the existing `produtos(sku)` index: at most ten
 * one-document lookups per call.
 */
export function skuLivre(ctx: ToolContext, sortear: () => number) {
  return mintarSkuUnico({
    sortear,
    emUso: async (candidato) =>
      !(
        await ctx.tx.get(
          produtoCollection.ref(ctx.db, {}).where('sku', '==', candidato).select().limit(1),
        )
      ).empty,
  });
}

/**
 * Draws in [0, 1) derived from the proposal id. Approval re-runs the tool and
 * compares the result with the stored preview, so a generated SKU must come out
 * the same on every run of one proposal: the same id yields the same candidates.
 * When a candidate was taken in between, the run moves to the next one, the
 * preview changes and the approval ends in `conflict` for a fresh review.
 */
export function sorteioDaProposta(id: string): () => number {
  let n = 0;
  return () => {
    const digest = createHash('sha256')
      .update(id + ':' + String(n++))
      .digest();
    return digest.readUIntBE(0, 6) / 2 ** 48;
  };
}
