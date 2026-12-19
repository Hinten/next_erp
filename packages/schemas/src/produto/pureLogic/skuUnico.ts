// Flutter parity (`produtoCadastro.dart:703-727`): a random ≤9-digit number,
// retried until no produto already has that SKU.
export const SKU_UNICO_MAX_TENTATIVAS = 10;

/** The SKU candidate for one draw in [0, 1): a number of at most 9 digits. */
export function candidatoSku(sorteio: number): string {
  return String(Math.floor(sorteio * 999_999_999));
}

/**
 * Mint a produto SKU no other produto holds — the rule shared by the ERP's
 * "Gerar SKU único" (`apps/web/lib/produtos/skuUnico.ts`) and the catalog MCP's
 * `propor_produto` (`apps/functions/src/mcp/catalogSku.ts`). Each surface
 * injects its own random source and its own Firestore probe; this core does no
 * I/O.
 *
 * SKU is the app's de-facto unique produto key — `orderProdutoResolve`
 * (apps/mercado-livre) binds an ML order line by it, and `resolveScan`
 * (despacho) resolves a scanned code with `where('sku','==',x) limit(1)` — so a
 * value minted here has to be probed against the corpus, not just generated.
 * Both probes ride the existing `produtos(sku)` index.
 *
 * ⚠️ **Fail-closed.** A probe error PROPAGATES rather than resolving — a caller
 * that cannot verify uniqueness must not act as if it had. The probe itself
 * must read from the server (a cache-served empty result could hand back a SKU
 * that already exists).
 *
 * `jaMintados` excludes values minted earlier in the same operation, which are
 * not in Firestore yet: without it a batch mint (duplicating a produto family)
 * could collide with itself and pass every probe. A skipped value still uses
 * up one of the {@link SKU_UNICO_MAX_TENTATIVAS} tries.
 *
 * Returns `null` when every try was taken — the caller decides whether that is
 * a failure or an empty SKU.
 */
export async function mintarSkuUnico({
  sortear,
  emUso,
  jaMintados,
}: {
  /** A draw in [0, 1), like `Math.random`. */
  sortear: () => number;
  /** Whether a produto already holds this SKU. Errors propagate. */
  emUso: (candidato: string) => Promise<boolean>;
  jaMintados?: ReadonlySet<string>;
}): Promise<string | null> {
  for (let i = 0; i < SKU_UNICO_MAX_TENTATIVAS; i += 1) {
    const candidato = candidatoSku(sortear());
    if (jaMintados?.has(candidato)) continue;
    if (!(await emUso(candidato))) return candidato;
  }
  return null;
}
