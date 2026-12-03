/**
 * A CLOCKLESS scheduler for concurrency tests — test-only, imported by `*.test.ts`.
 *
 * Every fake RPC PARKS here (`estacionar`) instead of resolving on its own. The
 * driver (`conduzir`) waits until the program under test is idle, then releases
 * exactly ONE parked operation, chosen by a policy, and repeats. Nothing races a
 * wall clock, so the outcome cannot depend on how loaded the machine is.
 *
 * ⚠️ Why not staggered `setTimeout`s: they encode an ORDER as wall-clock margins,
 * and a ≳50 ms event-loop stall on a loaded CI runner collapses the margins into
 * one burst — #2266 went red on an unchanged suite exactly that way. Here the only
 * macrotask is the single `setImmediate` hop in {@link AgendaVirtual.quieto}, and
 * it encodes no order: it only lets the microtask queue drain.
 *
 * Idle is well defined because the code under test awaits nothing but parked
 * operations (no timers, no real I/O): once the microtask queue is empty, every
 * pending continuation is waiting on something parked here.
 *
 * VIRTUAL TIME. Each parked operation carries `prontoEm = agora + latencia`. The
 * default policy releases the earliest one (ties by park order) and advances
 * `agora` to it — a discrete-event simulation of the real latencies, so `agora`
 * at the end is the run's modelled wall-clock time. Other policies (LIFO, seeded
 * shuffle) release in adversarial orders to prove an ordering contract.
 */

export interface Estacionado {
  /** Park order, 0-based. */
  readonly id: number;
  /** What it is, for assertions (`leitura`, `escrita:pedidos/a`, …). */
  readonly rotulo: string;
  /** Virtual time it was parked at. */
  readonly emitidoEm: number;
  /** Virtual time it would complete at under the default policy. */
  readonly prontoEm: number;
}

interface Interno extends Estacionado {
  soltar(): void;
}

/** Picks which parked operation completes next. Returns an element of `pendentes`. */
export type Politica = (pendentes: readonly Estacionado[], agenda: AgendaVirtual) => Estacionado;

/** Earliest virtual completion first, ties by park order — the latency model. */
export const maisCedo: Politica = (pendentes) =>
  pendentes.reduce((a, b) =>
    b.prontoEm < a.prontoEm || (b.prontoEm === a.prontoEm && b.id < a.id) ? b : a,
  );

/** Most recently parked first — the opposite of the order things were issued in. */
export const ultimoPrimeiro: Politica = (pendentes) =>
  pendentes.reduce((a, b) => (b.id > a.id ? b : a));

/** Deterministic pseudo-random order from a seed (mulberry32). */
export function embaralhado(semente: number): Politica {
  let s = semente >>> 0;
  const proximo = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (pendentes) => pendentes[Math.floor(proximo() * pendentes.length)]!;
}

export class AgendaVirtual {
  /** Current virtual time. */
  agora = 0;
  private seq = 0;
  private readonly fila: Interno[] = [];

  /** What is parked right now (a snapshot). */
  get pendentes(): readonly Estacionado[] {
    return [...this.fila];
  }

  /** How many parked operations carry a label starting with `prefixo`. */
  contar(prefixo: string): number {
    return this.fila.filter((p) => p.rotulo.startsWith(prefixo)).length;
  }

  /**
   * Park an operation. `produzir` runs when it is RELEASED; its value (or its
   * throw) becomes the returned promise's settlement.
   */
  estacionar<T>(rotulo: string, latencia: number, produzir: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.fila.push({
        id: this.seq++,
        rotulo,
        emitidoEm: this.agora,
        prontoEm: this.agora + latencia,
        soltar: () => {
          Promise.resolve().then(produzir).then(resolve, reject);
        },
      });
    });
  }

  /** Resolve once every queued microtask has run — the program is idle. */
  async quieto(): Promise<void> {
    await new Promise<void>((res) => setImmediate(res));
  }

  /**
   * Drive `alvo` to settlement: whenever the program is idle and `alvo` has not
   * settled, release one parked operation chosen by `politica`. `aCadaPasso`
   * runs at every idle point BEFORE the release — the place to assert an
   * invariant (e.g. "never more than W writes in flight").
   *
   * Throws when `alvo` is unsettled and nothing is parked: the code under test
   * is waiting on something this agenda does not control — a deadlock, or a
   * fake that resolved on its own.
   */
  async conduzir<T>(
    alvo: Promise<T>,
    politica: Politica = maisCedo,
    aCadaPasso?: (agenda: AgendaVirtual) => void,
  ): Promise<T> {
    let assentado = false;
    const observado = alvo.then(
      () => {
        assentado = true;
      },
      () => {
        assentado = true;
      },
    );
    for (;;) {
      await this.quieto();
      if (assentado) break;
      aCadaPasso?.(this);
      if (this.fila.length === 0) {
        throw new Error('AgendaVirtual: the target is still pending and nothing is parked.');
      }
      const escolhido = politica(this.fila, this);
      const i = this.fila.findIndex((p) => p.id === escolhido.id);
      if (i < 0)
        throw new Error('AgendaVirtual: the policy returned an operation that is not parked.');
      const [item] = this.fila.splice(i, 1) as [Interno];
      this.agora = Math.max(this.agora, item.prontoEm);
      item.soltar();
    }
    await observado;
    return alvo;
  }
}
