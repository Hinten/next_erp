import { isDeepStrictEqual } from 'node:util';
import { INTEGRACAO_FRETE, rastreiosPacotes } from '@delfrance/schemas';

export function planRastreios(frete: unknown) {
  if (
    !frete ||
    typeof frete !== 'object' ||
    !('externalOptionIntegracao' in frete) ||
    frete.externalOptionIntegracao !== INTEGRACAO_FRETE.shopee ||
    !('pacotes' in frete) ||
    !Array.isArray(frete.pacotes)
  )
    return null;
  const rows: { codRastreio: string | null }[] = [];
  for (const pacote of frete.pacotes) {
    const code: unknown = pacote?.codRastreio;
    if (code == null) continue;
    if (typeof code !== 'string' || code.length > 200) return null;
    rows.push({ codRastreio: code });
  }
  const codes = rastreiosPacotes(rows);
  const stored = 'rastreiosPacotes' in frete ? frete.rastreiosPacotes : null;
  if ((codes.length === 0 && stored == null) || isDeepStrictEqual(stored, codes)) return null;
  return { 'freteInicial.rastreiosPacotes': codes };
}
