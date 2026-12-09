/**
 * The pace of this pass's writes: how many may START per second, over every
 * target together.
 *
 * `--escritas` alone does not bound the rate — the rate is width ÷ round trip,
 * so the same width from a machine nearer the region, or on a faster day, is a
 * higher one. Firestore's guidance for a range it has not split yet (a freshly
 * imported database walked in key order) is to start under 500 writes/s and to
 * ramp up. So the starts are spaced: from {@link TAXA_INICIAL} to
 * {@link TAXA_MAXIMA} per second, linearly over the first {@link RAMPA_MS}.
 * The ramp costs a run that would go at full speed about 40 s.
 */
export const TAXA_INICIAL = 150;
export const TAXA_MAXIMA = 450;
export const RAMPA_MS = 120_000;

export interface Relogio {
  /** Milliseconds, monotonic. */
  agora(): number;
  esperar(ms: number): Promise<void>;
}

export const relogioReal: Relogio = {
  agora: () => performance.now(),
  esperar: (ms) => new Promise((res) => setTimeout(res, ms)),
};

/** Writes allowed per second, `ms` after the first one. */
export function taxaEm(ms: number): number {
  return TAXA_INICIAL + (TAXA_MAXIMA - TAXA_INICIAL) * Math.min(1, ms / RAMPA_MS);
}

export class Cadencia {
  private inicio: number | undefined;
  private proxima = 0;

  /** `taxa`: writes allowed per second, `ms` after the first one. */
  constructor(
    private readonly relogio: Relogio,
    private readonly taxa: (ms: number) => number = taxaEm,
  ) {}

  /**
   * Resolves when the next `escritas` writes (one, or a whole batch) may start.
   * Slots are handed out in call order.
   */
  async vez(escritas = 1): Promise<void> {
    const agora = this.relogio.agora();
    this.inicio ??= agora;
    // An idle stretch earns no burst: a slot is never earlier than now.
    const quando = Math.max(agora, this.proxima);
    this.proxima = quando + (escritas * 1000) / this.taxa(quando - this.inicio);
    if (quando > agora) await this.relogio.esperar(quando - agora);
  }
}
