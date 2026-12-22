import { describe, expect, it, vi } from 'vitest';
import { SKU_UNICO_MAX_TENTATIVAS, candidatoSku, mintarSkuUnico } from './skuUnico';

/** Deterministic draws: 0.5 → '499999999', 0.1 → '99999999'. */
function sorteios(...valores: number[]) {
  let i = 0;
  return () => valores[i++] ?? 0.5;
}
class ProbeError extends Error {}

describe('candidatoSku', () => {
  it('maps a draw to a number of at most 9 digits', () => {
    expect(candidatoSku(0.5)).toBe('499999999');
    expect(candidatoSku(0.1)).toBe('99999999');
    expect(candidatoSku(0)).toBe('0');
    expect(candidatoSku(0.999_999_999_999)).toMatch(/^\d{1,9}$/u);
  });
});

describe('mintarSkuUnico', () => {
  it('returns the first candidate no produto holds', async () => {
    const emUso = vi.fn(async () => false);
    await expect(mintarSkuUnico({ sortear: sorteios(0.5), emUso })).resolves.toBe('499999999');
    expect(emUso).toHaveBeenCalledTimes(1);
    expect(emUso).toHaveBeenCalledWith('499999999');
  });

  it('retries past a candidate that is already taken', async () => {
    const emUso = vi.fn(async (sku: string) => sku === '499999999');
    await expect(mintarSkuUnico({ sortear: sorteios(0.5, 0.1), emUso })).resolves.toBe('99999999');
    expect(emUso).toHaveBeenCalledTimes(2);
  });

  it('gives up after the try limit rather than returning a taken SKU', async () => {
    const emUso = vi.fn(async () => true);
    await expect(mintarSkuUnico({ sortear: sorteios(), emUso })).resolves.toBe(null);
    expect(emUso).toHaveBeenCalledTimes(SKU_UNICO_MAX_TENTATIVAS);
    expect(SKU_UNICO_MAX_TENTATIVAS).toBe(10);
  });

  // Values minted earlier in the same operation are not in Firestore yet, so a
  // probe cannot see them.
  it('skips a value already minted in this operation, without probing it', async () => {
    const emUso = vi.fn(async () => false);
    await expect(
      mintarSkuUnico({ sortear: sorteios(0.5, 0.1), emUso, jaMintados: new Set(['499999999']) }),
    ).resolves.toBe('99999999');
    expect(emUso).toHaveBeenCalledTimes(1);
    expect(emUso).toHaveBeenCalledWith('99999999');
  });

  it('counts a skipped value as one of the tries', async () => {
    const emUso = vi.fn(async () => true);
    await expect(
      mintarSkuUnico({ sortear: sorteios(), emUso, jaMintados: new Set(['499999999']) }),
    ).resolves.toBe(null);
    expect(emUso).not.toHaveBeenCalled();
  });

  // Fail-closed: a caller that cannot verify uniqueness must not act as if it had.
  it('propagates a probe failure instead of returning a candidate', async () => {
    const emUso = vi.fn(async () => {
      throw new ProbeError('offline');
    });
    await expect(mintarSkuUnico({ sortear: sorteios(0.5), emUso })).rejects.toThrow(ProbeError);
    expect(emUso).toHaveBeenCalledTimes(1);
  });
});
