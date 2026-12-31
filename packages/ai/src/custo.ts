import type { UsoTurnoIa } from '@delfrance/schemas';

/**
 * US dollars per million tokens on Vertex, location `global`, standard tier, read from
 * Google's price page on 2026-12-30. The 3.6 to 3.8 Flash rows are the prices that apply
 * from 2027-01-01. For showing and capping cost; the invoice is Google's.
 */
const PRECOS: Readonly<Record<string, { entrada: number; cache: number; saida: number }>> = {
  'gemini-3.5-flash-lite': { entrada: 0.3, cache: 0.03, saida: 2.5 },
  'gemini-3.1-flash-lite': { entrada: 0.25, cache: 0.025, saida: 1.5 },
  'gemini-3.5-flash': { entrada: 1.5, cache: 0.15, saida: 9 },
  'gemini-3.6-flash': { entrada: 1.5, cache: 0.15, saida: 7.5 },
  'gemini-3.7-flash': { entrada: 1.5, cache: 0.15, saida: 7.5 },
  'gemini-3.8-flash': { entrada: 1.5, cache: 0.15, saida: 7.5 },
};

/** What the tokens cost, or null for a model whose price is not here: never a guess. */
export function custoUsd(modelo: string, uso: Omit<UsoTurnoIa, 'chamadas'>): number | null {
  const preco = Object.hasOwn(PRECOS, modelo) ? PRECOS[modelo] : undefined;
  if (!preco) return null;
  // The cached tokens are part of `tokensEntrada`, only cheaper.
  const novos = uso.tokensEntrada - uso.tokensCache;
  return (
    (novos * preco.entrada + uso.tokensCache * preco.cache + uso.tokensSaida * preco.saida) / 1e6
  );
}
