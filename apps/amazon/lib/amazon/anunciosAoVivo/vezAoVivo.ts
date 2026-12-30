/**
 * One live read of the listing editor at a time, per instance.
 *
 * The batched read (`listings/leituraLoteListings.ts`) keeps Amazon's rate for ONE reader: two at
 * once would double it, and the 429 would also stop the stock and price reads of the conta for a
 * minute. So a request first takes a PLACE, and then waits for the TURN:
 *
 * - at most {@link MAX_PEDIDOS_AO_VIVO} requests hold a place, the one reading included. A request
 *   past that is `ocupada` at once;
 * - the turn is given in the order of arrival. A request that waited
 *   {@link ESPERA_DA_VEZ_AO_VIVO_MS} without it is `ocupada`, and the turn skips it;
 * - a request whose client went away leaves the line at once and never reads, so a page reloaded
 *   three times does not fill the places. A read already started runs to its end.
 *
 * Both are given back whatever the read did, a throw included.
 *
 * Limit: another instance, and a stock or price page of the functions codebase (the same reader),
 * are not seen. The worst there is a 429: a stock or price page, or one stock or price task,
 * waits a minute and tries again. Nor does the pace between two calls cross from one request to
 * the next: a request's first call never waits.
 */

/** The most requests reading or waiting at once, in one instance. */
export const MAX_PEDIDOS_AO_VIVO = 4;

/** The most a request waits for its turn, in ms. */
export const ESPERA_DA_VEZ_AO_VIVO_MS = 20_000;

/** The request got no place, or no turn in time, or its client went away: nothing was run. */
export const VEZ_AO_VIVO_OCUPADA: unique symbol = Symbol('vez-ao-vivo-ocupada');

/** The places taken: the reader's and those waiting. */
let pedidosEmCurso = 0;
/** Whether someone holds the turn. */
let lendo = false;
/** Who waits, in the order of arrival: each one's call. */
const fila: (() => void)[] = [];

/** How many places are taken now. */
export function pedidosAoVivoEmCurso(): number {
  return pedidosEmCurso;
}

/** Waits for the turn. `false` when the wait ended first, or the client went away. */
async function tomarVez(
  esperar: (ms: number) => Promise<void>,
  sinal: AbortSignal,
): Promise<boolean> {
  if (!lendo) {
    lendo = true;
    return true;
  }
  let chamar: () => void = () => undefined;
  const vez = new Promise<void>((resolver) => {
    chamar = resolver;
  });
  const saida = new Promise<void>((resolver) => {
    sinal.addEventListener('abort', () => resolver(), { once: true });
  });
  fila.push(chamar);
  await Promise.race([vez, esperar(ESPERA_DA_VEZ_AO_VIVO_MS), saida]);
  // The queue says who was called, also when the turn came at the instant the wait ended.
  const posicao = fila.indexOf(chamar);
  if (posicao === -1) return true;
  fila.splice(posicao, 1);
  return false;
}

/** Hands the turn to the first one waiting, or leaves it free. */
function passarVez(): void {
  const proximo = fila.shift();
  if (proximo === undefined) lendo = false;
  else proximo();
}

/**
 * Runs `fn` alone, or answers {@link VEZ_AO_VIVO_OCUPADA} (module header).
 *
 * @param esperar a sleep of `ms` milliseconds, which never rejects: the wait's own limit.
 * @param sinal the request's own signal, aborted when its client goes away.
 */
export async function comVezAoVivo<T>(
  esperar: (ms: number) => Promise<void>,
  sinal: AbortSignal,
  fn: () => Promise<T>,
): Promise<T | typeof VEZ_AO_VIVO_OCUPADA> {
  if (sinal.aborted || pedidosEmCurso >= MAX_PEDIDOS_AO_VIVO) return VEZ_AO_VIVO_OCUPADA;
  pedidosEmCurso += 1;
  try {
    if (!(await tomarVez(esperar, sinal))) return VEZ_AO_VIVO_OCUPADA;
    try {
      return sinal.aborted ? VEZ_AO_VIVO_OCUPADA : await fn();
    } finally {
      passarVez();
    }
  } finally {
    pedidosEmCurso -= 1;
  }
}
