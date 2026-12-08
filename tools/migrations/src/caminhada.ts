/* -------------------------------------------------------------------------- */
/*           A key walk whose reads overlap its writes — one pool for all      */
/* -------------------------------------------------------------------------- */

/**
 * The shape almost every write migration here has: page a collection by key,
 * plan each page, write the page's guarded updates, log the page, read the next.
 * Written as a loop (`for await (page) { plan; await updateGuardedMany(…); log }`)
 * it never overlaps a read with a write, and every page ends waiting on its
 * slowest write with the pool draining under it.
 *
 * That cost is set by LATENCY, not by Firestore. `pedido-itens-chaves` measured
 * it on a production copy (2026-12-03, from a laptop): 170,893 guarded writes in
 * 56 min — 51 writes/s, i.e. 16 in flight × ≈0.3 s each, plus a read per page in
 * which nothing was written. Firestore's 500 writes/s ramp guidance was never
 * near; Little's law was.
 *
 * {@link caminharComEscritas} keeps the loop's CONTRACT and drops its barriers:
 *  - page N+1 is read while page N's writes are in flight;
 *  - every page's writes go through ONE {@link PiscinaContinua}, so the pool
 *    stays full across page boundaries instead of draining at each;
 *  - pages are still LOGGED one at a time, in walk order, each only once every
 *    write it started has settled — so the JSONL is line-for-line what the loop
 *    would have written, whatever order the writes finished in.
 *
 * Adopted by `2026-12-pedido-itens-chaves` first (#2303). Most callers go through
 * {@link caminharEscrevendo} at the bottom of this file, which adds the progress
 * meter and the rethrow; `README.md` § Concurrency lists them.
 */

/** A write's outcome: settled, or `undefined` when it never started. */
export type Resultado<R> = PromiseSettledResult<R> | undefined;

interface NaFila<R> {
  fn: () => Promise<R>;
  entregar: (resultado: Resultado<R>) => void;
}

/**
 * A bounded pool that items JOIN over time — the streaming sibling of
 * `emPiscinaOrdenada` (`runner.ts`), which takes a fixed array.
 *
 * Contract (the same one, item by item):
 *  - at most `limite` items in flight; items start in SUBMISSION order within a
 *    lane (`faixa`), and the lanes with something queued take turns — so a walk
 *    with few writes is not stuck behind another one's long queue. With one
 *    lane (the default) that is plain submission order;
 *  - after the first failure — an item that rejected, or {@link abortar} — no
 *    item starts: everything still queued resolves `undefined`, and so does
 *    any later {@link submeter};
 *  - an item that DID start is always allowed to settle, and its promise
 *    resolves with its settlement;
 *  - nothing here rejects. A rejection is recorded and handed back in the
 *    item's result and in {@link primeiraFalha} — never swallowed (root
 *    `CLAUDE.md` rule 6: there is no `catch`, the rejection handler only records).
 */
export class PiscinaContinua<R> {
  private emVoo = 0;
  /** Lane → its queue, never empty. Map order is the turn order. */
  private readonly filas = new Map<unknown, Array<NaFila<R>>>();
  private falha: { reason: unknown } | undefined;

  constructor(private readonly limite: number) {
    if (!Number.isInteger(limite) || limite < 1) {
      throw new RangeError(`PiscinaContinua: limite must be an integer >= 1, got ${limite}.`);
    }
  }

  /** The first failure, in COMPLETION order; `undefined` while there is none. */
  get primeiraFalha(): { reason: unknown } | undefined {
    return this.falha;
  }

  /** Items running right now. */
  get emAndamento(): number {
    return this.emVoo;
  }

  /** Items waiting for a slot. */
  get aguardando(): number {
    let n = 0;
    for (const fila of this.filas.values()) n += fila.length;
    return n;
  }

  /** Queue `fn`. Resolves with its settlement, or `undefined` if it never started. */
  submeter(fn: () => Promise<R>, faixa?: unknown): Promise<Resultado<R>> {
    if (this.falha !== undefined) return Promise.resolve(undefined);
    return new Promise<Resultado<R>>((entregar) => {
      const fila = this.filas.get(faixa);
      if (fila) fila.push({ fn, entregar });
      else this.filas.set(faixa, [{ fn, entregar }]);
      this.bombear();
    });
  }

  /**
   * Record a failure from OUTSIDE the pool (a read, a plan, a log line) and stop
   * starting items. The first failure wins; a later one is not recorded.
   */
  abortar(reason: unknown): void {
    this.falha ??= { reason };
    this.descartarFila();
  }

  private descartarFila(): void {
    const descartados = [...this.filas.values()].flat();
    this.filas.clear();
    for (const item of descartados) item.entregar(undefined);
  }

  /** The next item of the lane whose turn it is; that lane then goes last. */
  private proximo(): NaFila<R> | undefined {
    for (const [faixa, fila] of this.filas) {
      const item = fila.shift();
      this.filas.delete(faixa);
      if (fila.length > 0) this.filas.set(faixa, fila);
      return item;
    }
    return undefined;
  }

  private bombear(): void {
    while (this.falha === undefined && this.emVoo < this.limite) {
      const item = this.proximo();
      if (item === undefined) return;
      const { fn, entregar } = item;
      this.emVoo += 1;
      // `Promise.resolve().then(fn)` turns a SYNCHRONOUS throw from `fn` into a
      // rejection too. Neither branch below rejects, so the chain cannot leak.
      void Promise.resolve()
        .then(fn)
        .then(
          (value): PromiseSettledResult<R> => ({ status: 'fulfilled', value }),
          (reason: unknown): PromiseSettledResult<R> => {
            this.falha ??= { reason };
            return { status: 'rejected', reason };
          },
        )
        .then((resultado) => {
          this.emVoo -= 1;
          if (this.falha !== undefined) this.descartarFila();
          entregar(resultado);
          this.bombear();
        });
    }
  }
}

/** What {@link caminharComEscritas} needs from one planned page. */
export interface PaginaPlanejada<I, R> {
  /** The page's writes, in walk order. */
  escritas: readonly I[];
  /**
   * Log the page. Called exactly once per planned page, STRICTLY in page order,
   * once every write of it that started has settled. `resultados[i]` belongs to
   * `escritas[i]` — `undefined` when that write never started because something
   * had already failed — which is the shape `BatchWriter.updateGuardedMany`
   * returns, so a per-page loop converts mechanically.
   */
  emitir(resultados: ReadonlyArray<Resultado<R>>): void;
}

export interface OpcoesCaminhada<R = unknown> {
  /**
   * Writes in flight across ALL pages. Throughput ≈ this ÷ write latency. Or a
   * pool SHARED by several concurrent walks: one write budget and one abort for
   * all of them — a failure in any walk stops every walk by the contract below,
   * and each resolves with that same `primeiraFalha`. Each walk is a lane of it.
   */
  escritasEmVoo: number | PiscinaContinua<R>;
  /**
   * Pages planned but not yet logged. Bounds memory, and bounds what a hard kill
   * (Ctrl-C, a closed lid) can lose: writes that landed but whose page was never
   * logged. The per-page loop exposed one page; this exposes at most this many.
   * Three keeps a pool of ~100 fed while one page drains and the next is read.
   */
  paginasAbertas: number;
}

/** Snapshot handed to the optional observer after each page is logged. */
export interface EstadoCaminhada {
  paginasEmitidas: number;
  escritasEmAndamento: number;
  escritasAguardando: number;
}

/**
 * Walk `paginas`, overlapping each page's writes with the next page's read, and
 * log every page in order. See the file header.
 *
 * ABORT CONTRACT. The first failure of any kind — a write that rejected (a
 * caller's `escrever` should resolve, not reject, on an expected outcome such as
 * a lost precondition), a read, a `planejar`, `emitir` or `observar` that threw — stops the
 * walk: no read is issued and no page planned after it (a read already in flight
 * completes and its page is dropped), no write starts after it, every write that
 * DID start settles, every page planned so far is logged in order (its unstarted
 * writes as `undefined`), and the iterator is closed. Then this
 * RESOLVES with `primeiraFalha` — it does not reject — so the caller decides
 * what to print before rethrowing `primeiraFalha.reason`, exactly as with
 * `updateGuardedMany`.
 *
 * It rejects only with a `RangeError` for bad options, before anything starts,
 * or with whatever the source's own `return()` throws while being closed.
 */
export async function caminharComEscritas<P, I, R>(
  paginas: AsyncIterable<P>,
  planejar: (pagina: P) => PaginaPlanejada<I, R>,
  escrever: (item: I) => Promise<R>,
  opcoes: OpcoesCaminhada<R>,
  observar?: (estado: EstadoCaminhada) => void,
): Promise<{ primeiraFalha: { reason: unknown } | undefined }> {
  if (!Number.isInteger(opcoes.paginasAbertas) || opcoes.paginasAbertas < 1) {
    throw new RangeError(
      `caminharComEscritas: paginasAbertas must be an integer >= 1, got ${opcoes.paginasAbertas}.`,
    );
  }
  const piscina =
    typeof opcoes.escritasEmVoo === 'number'
      ? new PiscinaContinua<R>(opcoes.escritasEmVoo)
      : opcoes.escritasEmVoo;
  const it = paginas[Symbol.asyncIterator]();

  type Lida = { ok: true; r: IteratorResult<P> } | { ok: false; reason: unknown };
  // Every read is wrapped so it never rejects: a read-ahead in flight when the
  // walk stops is still awaited, and can never surface as an unhandled rejection.
  const ler = (): Promise<Lida> =>
    Promise.resolve()
      .then(() => it.next())
      .then(
        (r): Lida => ({ ok: true, r }),
        (reason: unknown): Lida => ({ ok: false, reason }),
      );

  // The log is one promise chain: page k is logged after page k-1 AND after
  // every started write of page k settled. `logadas[k]` resolves when it was.
  // ⚠️ Every link must RESOLVE: a rejected link would make the next page skip
  // waiting for its own writes, and reject `await logadas[k]` / `await cadeia`.
  // So each step that can throw has its own rejection handler AFTER it — the
  // observer included, which is why it is not called from inside the
  // `.then(ok, err)` that handles `emitir`: a throw from `ok` escapes `err`.
  let cadeia: Promise<void> = Promise.resolve();
  const logadas: Array<Promise<void>> = [];
  let paginasEmitidas = 0;

  const agendarLog = (pagina: PaginaPlanejada<I, R>, saidas: Array<Promise<Resultado<R>>>) => {
    cadeia = cadeia
      .then(() => Promise.all(saidas))
      .then((resultados) => pagina.emitir(resultados))
      .then(
        () => true,
        (reason: unknown) => {
          // A page that could not be logged: stop everything new, keep logging
          // the pages after it — their writes landed and deserve their lines.
          piscina.abortar(reason);
          return false;
        },
      )
      .then((emitida) => {
        paginasEmitidas += 1;
        if (!emitida) return;
        observar?.({
          paginasEmitidas,
          escritasEmAndamento: piscina.emAndamento,
          escritasAguardando: piscina.aguardando,
        });
      })
      // An observer that threw (a progress sink that failed) is a failure like
      // any other: recorded, never swallowed — the caller rethrows it.
      .then(undefined, (reason: unknown) => {
        piscina.abortar(reason);
      });
    logadas.push(cadeia);
  };

  let leitura = ler();
  for (;;) {
    const lida = await leitura;
    if (!lida.ok) {
      piscina.abortar(lida.reason);
      break;
    }
    if (lida.r.done === true) break;

    // Room for one more open page: wait until the page that keeps this one
    // within the bound has been logged. Pages log strictly in order, so once
    // page `k` is, every page before it is too. One await on a fixed page,
    // never a loop on a counter that a microtask could fail to advance.
    const precisaLogada = logadas.length - opcoes.paginasAbertas;
    if (precisaLogada >= 0) await logadas[precisaLogada];
    // A write that failed while this page was being read: drop the page unplanned.
    if (piscina.primeiraFalha !== undefined) break;

    const pagina = lida.r.value;
    const plano = await Promise.resolve()
      .then(() => planejar(pagina))
      .then(
        (p) => ({ ok: true as const, p }),
        (reason: unknown) => ({ ok: false as const, reason }),
      );
    if (!plano.ok) {
      piscina.abortar(plano.reason);
      break;
    }
    agendarLog(
      plano.p,
      plano.p.escritas.map((item) => piscina.submeter(() => escrever(item), it)),
    );
    // Read ahead: the next page travels while this one's writes run. A failure
    // can only be RECORDED from another callback (an RPC settling), never
    // inside this synchronous stretch, so the check after the next read is the
    // one that stops the walk.
    leitura = ler();
  }

  // Every break above happens right after a read settled: none is in flight.
  await cadeia;
  // Close a source the walk abandoned mid-way. An async generator suspended at
  // a `yield` closes without throwing; one that already threw is done, and this
  // is a no-op.
  if (piscina.primeiraFalha !== undefined) await it.return?.();
  return { primeiraFalha: piscina.primeiraFalha };
}

/* -------------------------------------------------------------------------- */
/*                 The walk every in-window pass shares, with a meter          */
/* -------------------------------------------------------------------------- */

/**
 * Pages planned but not yet logged. Three keep a pool of ~100 fed while one page
 * drains and the next is read, and bound what a hard kill (Ctrl-C) can leave
 * unlogged to three pages whose writes landed — every pass here is idempotent,
 * so a re-run plans nothing for them, and the export holds their `from` values.
 */
export const PAGINAS_ABERTAS = 3;

/** A progress line every this many pages. */
export const PAGINAS_POR_PROGRESSO = 20;

/** One progress line's numbers — console only, never the JSONL. */
export interface Progresso {
  lidos: number;
  escritos: number;
  conflitos: number;
  /** Writes landed per second since the previous line. */
  escritasPorSegundo: number;
  /** Write round trips since the previous line, in ms; `null` with none. */
  latenciaP50: number | null;
  latenciaP95: number | null;
  /** Mean read time per page since the previous line, in ms. */
  leituraPorPagina: number | null;
  /** Writes queued for a slot. Near 0 → the reads are the limit, not the writes. */
  fila: number;
  decorridoMs: number;
}

const ms = (v: number | null) => (v === null ? '—' : `${Math.round(v)} ms`);

/** `12m05s`. */
export function duracao(msTotal: number): string {
  const s = Math.round(msTotal / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/**
 * The progress line, the same for every pass:
 * `[rotulo] 6000 lidos · 5964 escritos · 2 conflitos · 331 escritas/s · …`.
 * `escritas/s` is the number to hold under ≈500 on a freshly imported database.
 */
export function linhaDeProgresso(rotulo: string, p: Progresso): string {
  return (
    `[${rotulo}] ${p.lidos} lidos · ${p.escritos} escritos · ${p.conflitos} conflitos · ` +
    `${Math.round(p.escritasPorSegundo)} escritas/s · escrita p50 ${ms(p.latenciaP50)} ` +
    `p95 ${ms(p.latenciaP95)} · leitura ${ms(p.leituraPorPagina)}/página · ` +
    `fila ${p.fila} · ${duracao(p.decorridoMs)}`
  );
}

/** Nearest-rank percentile; `null` for an empty sample. */
function percentil(amostra: readonly number[], q: number): number | null {
  if (amostra.length === 0) return null;
  const ordenada = [...amostra].sort((a, b) => a - b);
  return ordenada[Math.min(ordenada.length - 1, Math.ceil(q * ordenada.length) - 1)]!;
}

export interface OpcoesAndamento {
  /** What the lines start with, inside brackets — usually the script's name. */
  rotulo: string;
  /** Clock in ms. Tests pass the virtual one of an `AgendaVirtual`. */
  agora?: () => number;
  /** Where the lines go (default: the console). */
  registrar?: (linha: string) => void;
  /** A line every this many logged pages ({@link PAGINAS_POR_PROGRESSO}). */
  paginasPorLinha?: number;
}

// eslint-disable-next-line no-console -- operator-facing progress lines
const registrarNoConsole = (linha: string): void => console.log(linha);

/**
 * The meter behind the progress line. The caller counts — `lidos` while it
 * plans, `escritos` / `conflitos` while it logs — and the meter times the reads
 * and the writes it wraps, and prints a line every {@link PAGINAS_POR_PROGRESSO}
 * pages. Nothing here touches the JSONL.
 */
export class Andamento {
  lidos = 0;
  escritos = 0;
  conflitos = 0;

  private readonly agora: () => number;
  private readonly registrar: (linha: string) => void;
  private readonly paginasPorLinha: number;
  private readonly inicio: number;
  private intervalo: {
    desde: number;
    escritosAntes: number;
    latencias: number[];
    leituraMs: number;
    leituras: number;
  };

  constructor(private readonly opcoes: OpcoesAndamento) {
    this.agora = opcoes.agora ?? (() => performance.now());
    this.registrar = opcoes.registrar ?? registrarNoConsole;
    this.paginasPorLinha = opcoes.paginasPorLinha ?? PAGINAS_POR_PROGRESSO;
    this.inicio = this.agora();
    this.intervalo = this.novoIntervalo(this.inicio);
  }

  private novoIntervalo(desde: number) {
    return { desde, escritosAntes: this.escritos, latencias: [], leituraMs: 0, leituras: 0 };
  }

  /** Milliseconds since the meter was built. */
  get decorridoMs(): number {
    return this.agora() - this.inicio;
  }

  /**
   * `paginas`, with each read timed for `leitura …/página`. The source's own
   * `return()` is kept, so `caminharComEscritas` still closes an abandoned walk.
   */
  medirLeituras<P>(paginas: AsyncIterable<P>): AsyncIterable<P> {
    return {
      [Symbol.asyncIterator]: (): AsyncIterator<P> => {
        const it = paginas[Symbol.asyncIterator]();
        const medido: AsyncIterator<P> = {
          next: () => {
            const t0 = this.agora();
            return Promise.resolve()
              .then(() => it.next())
              .then((r) => {
                this.intervalo.leituraMs += this.agora() - t0;
                this.intervalo.leituras += 1;
                return r;
              });
          },
        };
        if (it.return) medido.return = (valor?: unknown) => it.return!(valor);
        return medido;
      },
    };
  }

  /**
   * `escrever`, with each round trip timed for the p50/p95. `medir` is false on
   * a dry-run, whose "writes" issue no RPC and would read as 0 ms.
   */
  medirEscritas<I, R>(escrever: (item: I) => Promise<R>, medir: boolean): (item: I) => Promise<R> {
    if (!medir) return escrever;
    return (item) => {
      const t0 = this.agora();
      return escrever(item).then((r) => {
        this.intervalo.latencias.push(this.agora() - t0);
        return r;
      });
    };
  }

  /** The observer to hand `caminharComEscritas`: a line every N logged pages. */
  observar(estado: EstadoCaminhada): void {
    if (estado.paginasEmitidas % this.paginasPorLinha !== 0) return;
    const t = this.agora();
    const segundos = (t - this.intervalo.desde) / 1000;
    const escritos = this.escritos - this.intervalo.escritosAntes;
    this.registrar(
      linhaDeProgresso(this.opcoes.rotulo, {
        lidos: this.lidos,
        escritos: this.escritos,
        conflitos: this.conflitos,
        escritasPorSegundo: segundos > 0 ? escritos / segundos : 0,
        latenciaP50: percentil(this.intervalo.latencias, 0.5),
        latenciaP95: percentil(this.intervalo.latencias, 0.95),
        leituraPorPagina:
          this.intervalo.leituras > 0 ? this.intervalo.leituraMs / this.intervalo.leituras : null,
        fila: estado.escritasAguardando,
        decorridoMs: t - this.inicio,
      }),
    );
    this.intervalo = this.novoIntervalo(t);
  }

  /**
   * `12m05s (331 escritas/s, 96 em voo)` — the whole walk's time and, after a
   * real write pass, its average rate. The rate is left out of a dry-run.
   */
  tempo(escritasEmVoo: number, aplicou: boolean): string {
    const decorrido = this.decorridoMs;
    return (
      duracao(decorrido) +
      (aplicou && decorrido > 0
        ? ` (${Math.round(this.escritos / (decorrido / 1000))} escritas/s, ${escritasEmVoo} em voo)`
        : '')
    );
  }

  /** `[rotulo] N lidos · N escritos · N conflitos · tempo da caminhada: …`. */
  linhaFinal(escritasEmVoo: number, aplicou: boolean): void {
    this.registrar(
      `[${this.opcoes.rotulo}] ${this.lidos} lidos · ${this.escritos} escritos · ` +
        `${this.conflitos} conflitos · tempo da caminhada: ${this.tempo(escritasEmVoo, aplicou)}`,
    );
  }
}

export interface OpcoesEscrevendo {
  /** Writes in flight across ALL pages — `escritasDe(ctx)` (`--escritas`). */
  escritas: number;
  /** The meter; its counters are the caller's to advance. */
  andamento: Andamento;
  /** Time the writes (true on `--apply`; a dry-run's "writes" issue no RPC). */
  medirEscritas: boolean;
  /**
   * Print `[rotulo] tempo da caminhada: …` when the walk completes (default
   * true). Off for a pass whose own summary already carries it.
   */
  linhaFinal?: boolean;
}

/**
 * {@link caminharComEscritas} with the meter wired in and the abort contract
 * finished: every planned page is logged in walk order, a progress line prints
 * every {@link PAGINAS_POR_PROGRESSO} pages, a `tempo da caminhada` line closes
 * a walk that completed, and the first failure is RETHROWN — after the JSONL
 * holds every write that landed, never before.
 *
 * This is the shape every in-window key walk with per-document writes has; see
 * `README.md` § Concurrency for the passes that use it.
 */
export async function caminharEscrevendo<P, I, R>(
  paginas: AsyncIterable<P>,
  planejar: (pagina: P) => PaginaPlanejada<I, R>,
  escrever: (item: I) => Promise<R>,
  opcoes: OpcoesEscrevendo,
): Promise<void> {
  const { andamento } = opcoes;
  const { primeiraFalha } = await caminharComEscritas(
    andamento.medirLeituras(paginas),
    planejar,
    andamento.medirEscritas(escrever, opcoes.medirEscritas),
    { escritasEmVoo: opcoes.escritas, paginasAbertas: PAGINAS_ABERTAS },
    (estado) => andamento.observar(estado),
  );
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
  if (opcoes.linhaFinal !== false) andamento.linhaFinal(opcoes.escritas, opcoes.medirEscritas);
}
