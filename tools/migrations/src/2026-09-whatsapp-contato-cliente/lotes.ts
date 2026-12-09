/**
 * How the plan's operations become Firestore commits: atomic batches of
 * neighbouring keys, committed far apart from each other, at a paced rate.
 *
 * One RPC per document costs ≈0.3 s from a laptop, so the width was the limit
 * (16 in flight ≈ 50/s, over 6 h for this corpus). A batch spends that round
 * trip on 100 documents.
 */

/** Operations per commit (Firestore takes 500; a smaller one retries cheaper). */
export const LOTE_OPERACOES = 100;
/** Characters of JSON per commit, well under the 10 MiB request limit. */
export const LOTE_TAMANHO = 2 * 1024 * 1024;
/** Commits in flight. The pace below is meant to be the limit, not this. */
export const COMMITS_EM_VOO = 32;

/** Operations per second: the ceiling when `--ritmo` is absent. */
export const RITMO_PADRAO = 1500;
const RITMO_INICIAL = 500;
const DEGRAU_MS = 5 * 60_000;

/**
 * Firestore's 500/50/5 guidance for ranges it has not split yet (a fresh import):
 * start at 500 operations/s, grow 50% every 5 minutes. The guidance is per
 * collection; this is the total over every collection the plan writes.
 */
export const ritmoEm =
  (maximo: number) =>
  (ms: number): number =>
    Math.min(maximo, RITMO_INICIAL * 1.5 ** Math.floor(ms / DEGRAU_MS));

/** Contiguous runs within both limits; an oversized item travels alone. */
export function emLotes<T>(
  itens: readonly T[],
  tamanho: (item: T) => number,
  limites = { operacoes: LOTE_OPERACOES, tamanho: LOTE_TAMANHO },
): T[][] {
  const lotes: T[][] = [];
  let soma = 0;
  for (const item of itens) {
    const atual = lotes.at(-1);
    const t = tamanho(item);
    if (!atual || atual.length >= limites.operacoes || soma + t > limites.tamanho) {
      lotes.push([item]);
      soma = t;
    } else {
      atual.push(item);
      soma += t;
    }
  }
  return lotes;
}

const mdc = (a: number, b: number): number => (b === 0 ? a : mdc(b, a % b));

/**
 * The same items, each once, with neighbours in the result far apart in the
 * input. The plan is sorted by path: committed in that order, every batch in
 * flight would land on the same key range (the hotspot 500/50/5 is about).
 */
export function espalhar<T>(itens: readonly T[]): T[] {
  const n = itens.length;
  if (n < 3) return [...itens];
  let passo = Math.round(n * 0.618);
  while (mdc(passo, n) !== 1) passo += 1;
  return itens.map((_item, i) => itens[(i * passo) % n]!);
}
