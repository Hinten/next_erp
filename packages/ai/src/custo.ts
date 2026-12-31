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

type Tokens = Omit<UsoTurnoIa, 'chamadas'>;

const calcular = (preco: (typeof PRECOS)[string], uso: Tokens) =>
  // The cached tokens are part of `tokensEntrada`, only cheaper.
  ((uso.tokensEntrada - uso.tokensCache) * preco.entrada +
    uso.tokensCache * preco.cache +
    uso.tokensSaida * preco.saida) /
  1e6;

/** What the tokens cost, or null for a model whose price is not here: never a guess. */
export function custoUsd(modelo: string, uso: Tokens): number | null {
  const preco = Object.hasOwn(PRECOS, modelo) ? PRECOS[modelo] : undefined;
  return preco ? calcular(preco, uso) : null;
}

/** The page also offers models with no price here, and a Pro costs more than any Flash. */
const FOLGA_DO_DESCONHECIDO = 2;
/** What to count against a spending limit: an unknown model costs twice the dearest known one. */
export const custoParaLimiteUsd = (modelo: string, uso: Tokens): number =>
  custoUsd(modelo, uso) ??
  FOLGA_DO_DESCONHECIDO * Math.max(...Object.values(PRECOS).map((p) => calcular(p, uso)));
