/**
 * The daily reconcile's per-conta PRICE state as one slice holds it (master plan step 13, PR
 * 13-f1): the conta's price root `sincPrecoLojaIntegrada/{conta}` (this run's `execucaoPreco`) and
 * its 32 snapshot buckets — read once per slice, changed in memory, and written back in the
 * slice's end-of-slice batch beside the stock state (`despachoReconcile.ts`), each document
 * `create`d when absent and otherwise `update`d under THIS slice's read of it (root `CLAUDE.md`
 * rule 7, tier 1: the batch also rides the run document's own precondition). The sibling of
 * `snapshotReconcile.ts`, apart from it so the stock state's shape never moves.
 *
 * ## Which contas are priced
 *
 * A conta is priced by the run when its root's `execucaoPreco` is THIS run's — the take wrote it,
 * with the tabelas the run fixed (`execucaoReconcile.ts`). A root of another run, or one off its
 * schema, is not this run's conta: it is left out of the loaded map, its buckets ignored, and no
 * price phase touches it. (The stock state stops the slice on such a root; the price arm only
 * skips the conta — a price problem never stops the stock flow.)
 *
 * ## A bucket of another run is replaced at load
 *
 * A bucket whose `execucaoId` is another run's — or that is off its schema, or absent — is
 * replaced on load by an empty one of this run, marked to be written, so the first ERP slice
 * writes all 32 and by the end of the walk every bucket carries this run's id. From a bucket of
 * another run that parses, every VALID entry's previous target and deferral move into the new
 * bucket's `anteriores` (`{ ap: a, tp: t }`, absent keys omitted) — from an entry that run never
 * priced (no `a`), the `ap` / `tp` it carried, and for an id that run never re-wrote, the carry
 * its bucket still held, so an unfinished run never drops the one before it; nothing is carried
 * from a bucket off its schema. Writing a `v` entry for an id takes `ap` / `tp` back out of `anteriores`
 * and removes the key (`sincPrecoLojaIntegrada.ts`, "The life of an entry").
 *
 * ## Which entry wins ({@link mesclarEntradaPrecoLi}, pure)
 *
 *  - no entry yet ⇒ the new one;
 *  - the SAME produto again ⇒ the new one (a re-evaluation; a `v` keeps the `ap`/`tp` it took);
 *  - an existing `dup` stays `dup`;
 *  - another produto ⇒ `{ p: the first, f: 'dup' }` — a NEW duplicate, counted `duplicados`.
 *
 * Equal (one produto): `v(p1)` then `v(p1)`. Distinct: `v(p1)` then `v(p2)` ⇒ `dup`; `pai(p1)`
 * then `v(p2)` ⇒ `dup`.
 *
 * ## Where the price counters and samples live
 *
 * In the conta's own root (`execucaoPreco.contadores`, `.amostras`), never in the run document:
 * the stock's `ultimoReconcile` never picks one up, and the run document's byte budget stays the
 * stock's. So the root is progress, as the run document's cursor is: it rides a checkpoint's LAST
 * batch, with the run document's patch, and only the buckets may ride an earlier one
 * ({@link EstadoContaPrecoLi.escritasDaRaiz}; `despachoReconcile.ts`, "The checkpoint's
 * batches").
 *
 * ## A bucket written again by a retry is the same bucket
 *
 * A bucket that landed in an earlier batch of a checkpoint whose last batch failed is read back by
 * the retry as THIS run's, and the retry redoes the slice from the stored cursor over it. A page it
 * walks again gives each entry as it did: the same produto wins again
 * ({@link mesclarEntradaPrecoLi}), and a carry already taken back is re-taken from the entry
 * itself — the id's key left `anteriores` with the first apply, and the entry of the same produto
 * keeps the `ap` / `tp` it took — never from the bucket's own entries as if they were a previous
 * run's; a target it held is cleared with the rewrite and the parents unit sets it again. A
 * parents unit it redoes prices only the entries still without a target. What a landed bucket
 * already records is not NEW to the retry: a duplicate formed against an entry of an earlier page
 * is not counted `duplicados` again, and a parent whose children's targets all landed is not read
 * again (`paisLidos`, `paisAusentes`) — those three can come out LOWER than a run with no failure,
 * never higher. Nor is a landed bucket PENDING at the retry's checkpoint unless the retry touches
 * it, so the byte bounds below can abandon another set of contas than a run with no failure — a
 * conta more or a conta less, either way. Short of those two, every entry, target, sample and
 * other counter comes out as a run with no failure gives it, the ERP unchanged in between.
 *
 * ## The commit's bytes
 *
 * A walk page spreads its store ids over all 32 buckets, and a bucket is written WHOLE, so every
 * ERP slice rewrites each priced conta's whole price snapshot — in the same commit as the stock
 * writes and the run document, which Firestore refuses whole past its 10 MiB request limit, or
 * past its 1 MiB limit on any ONE document it writes (and on every retry, until the last attempt
 * releases the run, stock included). So two bounds hold before a commit, each document counted by
 * Firestore's storage formula ({@link bytesDaEscritaPrecoLi}, through `bytesFirestoreLi.ts`, the
 * reconcile's one measure) — which sizes a MAP value as it sizes a document, its own 32 bytes
 * included, so every map in a document carries 32 more at any depth: a bucket's every entry, and
 * every target and carry in one — in run order:
 *
 *  - ONE document: none may pass {@link MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI} as it will be
 *    STORED — a bucket is written whole; the root's `update` keeps the fields it does not name, so
 *    its measure adds them as the slice read them ({@link EstadoContaPrecoLi.bytesDaRaizPendente}).
 *    The store-id partition does not bound a bucket (a skewed id set fills one), so a conta with
 *    any pending document past it loses its bucket writes for the slice and its price arm for the
 *    run ({@link conterDocumentosPrecoLi}; the caller counts and logs it). When the ROOT is that
 *    document it is cut to what the run needs to know the conta is abandoned
 *    ({@link EstadoContaPrecoLi.conterRaizPendente}), so the root still writes;
 *  - the commit: the price documents of one commit are held to
 *    {@link MAX_BYTES_PRECO_LOTE_RECONCILE_LI}: a conta whose writes would pass it loses its bucket
 *    writes for the slice and its price arm for the run ({@link conterBytesDoLotePrecoLi}; the
 *    caller counts and logs it), and its root still writes. A conta with nothing pending is never
 *    handed over: it adds nothing, and handing it over would mark its root to be written.
 *
 * That bound can drop BUCKETS only: a root is the conta's progress, and is always written. Until
 * the store read, a root holds its tabelas, counters and samples — what PR 13-f1 committed, one
 * per priced conta, in every slice. The store read's LISTS (below) and the queue phase's rewrite
 * of the MEMORY make a root grow with the store, up to the per-document bound, and the conta's end
 * rewrites it whole, lists and all; so the three phases that write a list-bearing root hold the
 * roots to the share themselves. `li-preco` before the store read's first unit on a conta in a
 * slice, `fila-preco` before each of its units (a start or a batch may rewrite the memory:
 * `memoria`), and `fim` before each conta's end (checked with its time, so its two ends never
 * split), hand the slice off — the end-of-slice checkpoint and the continuation, as for the time
 * budget — when the bytes already pending, with that conta's root at its worst case, could pass
 * the share ({@link cabeRaizNoLotePrecoLi}). A queue START also weighs the buckets its own
 * in-transit flags will mark ({@link EstadoContaPrecoLi.bytesDoTransitoPreco}, decided before
 * anything is marked), so two starts never pass the share together on a night many targets moved.
 * The worst case is the per-document bound: once the
 * first bound ran, no root write passes it (a write never holds more than the root as stored, and
 * a root past the bound is cut, or not written). A unit with nothing else pending always runs, so
 * every slice ends at least one such unit — at the defaults a lone root always fits, 900 000 bytes
 * under 4 MiB — and a commit in which no list and no rewritten memory rides is left as PR 13-f1
 * committed it. A lone queue START is the one such unit that also marks buckets: when its flags
 * and its root could pass the share even alone, it defers only the buckets that fit
 * ({@link folgaDoTransitoNoLotePrecoLi}), so the checkpoint never abandons its conta for them.
 *
 * The stock share of the commit is what it was before the price arm. A bound applied after the
 * conta's price end ran in the same slice is counted in its `ultimoReconcilePreco` too
 * ({@link EstadoContaPrecoLi.contar}); the aviso that end raised or resolved stands.
 *
 * ## The store read's state (PR 13-f2)
 *
 * The by-id store read (`faseLiPreco.ts`) keeps everything it decides in the ROOT, beside the
 * counters, so it rides the same last batch as the run document's cursor:
 *
 *  - the CURSOR `reconcilePreco` ({@link EstadoContaPrecoLi.cursorPreco}): as the slice read it
 *    (one off its schema reads as none: the read starts over), or as this slice set it. The root's
 *    write names it only once this slice set it and the conta's end has not run, so a root the
 *    store read never touched writes exactly what it wrote before; the end clears it (`null`);
 *  - the LISTS `execucaoPreco.candidatos` and `.mantidos`
 *    ({@link EstadoContaPrecoLi.definirListasPreco}), held to their byte bound by the store read
 *    itself against {@link EstadoContaPrecoLi.bytesDaRaizSemListasPreco} — the root as it will be
 *    stored with both lists empty, so the stored root is that plus every row, exactly;
 *  - the non-convergence MEMORY `enviadosPreco`, as the slice read it and never written here
 *    ({@link EstadoContaPrecoLi.memoriaPreco}: first row per id; a field off its schema reads as
 *    unreadable, which the store read treats as empty).
 *
 * The store read writes NO bucket. It reads them through {@link lerBaldesPrecoLi} (one `getAll`,
 * nothing marked to write — never the load below, which REPLACES a bucket of another run) or,
 * when this slice already holds the conta's 32 buckets because an earlier phase loaded them,
 * through {@link EstadoContaPrecoLi.baldeDeLeituraPreco} — FIRST, since those hold targets the
 * stored buckets do not have yet.
 *
 * ## The queue phase's state (PR 13-f3)
 *
 * The price queue phase (`filaPrecoReconcile.ts`) adds three things, all in the same root write:
 *
 *  - the MEMORY rewrite ({@link EstadoContaPrecoLi.definirMemoriaPreco}): the rows replace the
 *    memory in memory, and the root's write names `enviadosPreco` — whole, sorted — only when they
 *    differ from the array as STORED; so a run whose memory does not move (a read that never
 *    started: the switch off) writes no memory. A dirty memory counts as a list
 *    ({@link EstadoContaPrecoLi.temListasPreco}), and the per-document bound drops it before the
 *    root write itself ({@link EstadoContaPrecoLi.conterRaizPendente}: the stored memory stands);
 *  - the IN-TRANSIT flag ({@link EstadoContaPrecoLi.marcarEmTransitoPreco}): `t: true` on a
 *    deferred `v` entry, its bucket marked to be written — never for an entry already flagged —
 *    and what those markings would add to the commit, per bucket, measured before any is made (a
 *    bucket already pending counts only what its new flags add:
 *    {@link EstadoContaPrecoLi.transitoPorBaldePreco});
 *  - the buckets of a conta the slice loaded WITHOUT them, loaded in place
 *    ({@link completarBaldesPrecoLi}): the slice keeps ONE state per conta, so the upgrade from
 *    `'nenhum'` to `'todos'` reads the 32 buckets into that state, by the `'todos'` loader's own
 *    rule (another run's bucket replaced and marked to be written).
 *
 * It also reads the PREVIOUS run's end ({@link EstadoContaPrecoLi.fimAnteriorPreco}): the stored
 * `ultimoReconcilePreco` as the slice read it, `null` when absent, off its schema or this run's.
 *
 * Next-free, `db` a parameter, every access through a `@delfrance/data/admin/collections` handle.
 * ⚠️ Never name the Admin SDK's multi-document read-and-write call here (`estrutura.test.ts`).
 */
import type {
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Timestamp,
} from 'firebase-admin/firestore';
import {
  sincPrecoLojaIntegradaCollection,
  snapshotPrecoLiCollection,
} from '@delfrance/data/admin/collections';
import {
  type AlvoSnapshotPrecoLi,
  type AnteriorPrecoLi,
  type CandidatoPrecoLi,
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  type ExecucaoContaPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  MAX_AMOSTRA_AVISO_PRECO_LI,
  type MotivoAmostraPrecoLi,
  type ReconcileContaPrecoLi,
  type TabelasPrecoLi,
  type UltimoReconcilePrecoLi,
  alvoSnapshotPrecoLiSchema,
  baldeSnapshotEstoqueLi,
  candidatoPrecoLiSchema,
  entradaSnapshotPrecoLiSchema,
  enviadoPrecoLiSchema,
  execucaoContaPrecoLiSchema,
  reconcileContaPrecoLiSchema,
  snapshotPrecoLiSchema,
  ultimoReconcilePrecoLiSchema,
} from '@delfrance/schemas';

import { compararIdLi } from '../planoEstoqueLi';
import { bytesDoCampoLi, bytesDoDocumentoLi } from './bytesFirestoreLi';
import type { EscritaSincLi } from './execucaoReconcile';
import { mesmaMemoriaPrecoLi } from './memoriaPrecoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

/** One priced conta of the run: its index in `contas`, its id and the tabelas the run fixed. */
export interface ContaPrecoDoRunLi {
  readonly idx: number;
  readonly contaId: string;
  readonly tabelas: TabelasPrecoLi;
}

/** What {@link mesclarEntradaPrecoLi} decided. */
export interface MesclaEntradaPrecoLi {
  readonly entrada: EntradaSnapshotPrecoLi;
  /** Whether this made a NEW duplicate (counted once per id). */
  readonly novoDuplicado: boolean;
}

/** Which entry wins (module header). Pure. */
export function mesclarEntradaPrecoLi(
  existente: EntradaSnapshotPrecoLi | undefined,
  nova: EntradaSnapshotPrecoLi,
): MesclaEntradaPrecoLi {
  if (existente === undefined || existente.p === nova.p) {
    return { entrada: nova, novoDuplicado: false };
  }
  if (existente.f === FLAG_ENTRADA_PRECO_LI.duplicado) {
    return { entrada: existente, novoDuplicado: false };
  }
  return {
    entrada: { p: existente.p, f: FLAG_ENTRADA_PRECO_LI.duplicado },
    novoDuplicado: true,
  };
}

/** A price document as one slice read it: its ref, the stamp of that read (`null` = absent). */
interface DocLidoPrecoLi {
  readonly ref: DocumentReference;
  versao: Timestamp | null;
  sujo: boolean;
}

/** One bucket in memory: its entries and the carry of the previous run. */
interface BaldePrecoLi extends DocLidoPrecoLi {
  readonly e: Map<string, EntradaSnapshotPrecoLi>;
  readonly anteriores: Map<string, AnteriorPrecoLi>;
}

/** The root in memory: this run's `execucaoPreco`, and the conta's end once it is set. */
interface RaizPrecoLi extends DocLidoPrecoLi {
  execucaoPreco: ExecucaoContaPrecoLi;
  /** The run's end for this conta (`fimPrecoReconcile.ts`), written only once set. */
  ultimoReconcilePreco: UltimoReconcilePrecoLi | null;
  /**
   * Each top-level field of the root as THIS slice read it, with its bytes by Firestore's storage
   * formula (its name, UTF-8 + 1, and its value, every map in it with its own 32): what an `update`
   * that does not name the field keeps of it (module header, "The commit's bytes").
   */
  readonly guardados: ReadonlyMap<string, number>;
  /**
   * The store read's cursor (module header, "The store read's state"): as the slice read it
   * (`null` when absent or off its schema), or as this slice set it.
   */
  reconcilePreco: ReconcileContaPrecoLi | null;
  /** Whether THIS slice set the cursor: only then does the root's write name it. */
  cursorSujo: boolean;
  /**
   * The non-convergence memory: as the slice read it, first row per id (`'ilegivel'` off its
   * schema), or as the queue phase rewrote it (module header, "The queue phase's state").
   */
  memoria: ReadonlyMap<string, EnviadoPrecoLi> | 'ilegivel';
  /** The memory as STORED, parsed whole (order and repeats kept), or `'ilegivel'`. */
  memoriaLinhasLidas: readonly EnviadoPrecoLi[] | 'ilegivel';
  /** Whether the memory differs from the stored one: only then does the root's write name it. */
  memoriaSuja: boolean;
  /** The previous run's end as the slice read it; `null` when absent, off its schema or this run's. */
  readonly fimAnterior: UltimoReconcilePrecoLi | null;
}

/**
 * One snapshot bucket as the store read sees it (module header, "The store read's state"): its id
 * (`'00'`..`'31'`), whether it is THIS run's, and its entries (none for a bucket of another run,
 * one off its schema or one absent). Read-only: nothing here is ever written back.
 */
export interface BaldeLeituraPrecoLi {
  readonly id: string;
  readonly desteRun: boolean;
  readonly e: ReadonlyMap<string, EntradaSnapshotPrecoLi>;
}

/** How a pending document is named in a line: the root, or its bucket's id (`'00'`..`'31'`). */
export const DOCUMENTO_RAIZ_PRECO_LI = 'raiz';

/** One pending price document and its size (module header, "The commit's bytes"). */
export interface DocumentoPendentePrecoLi {
  /** {@link DOCUMENTO_RAIZ_PRECO_LI}, or the bucket id. */
  readonly documento: string;
  /** Its size by Firestore's storage formula ({@link bytesDaEscritaPrecoLi}). */
  readonly bytes: number;
}

/** Sorted by key, as a stored map is written (a stable document). */
function ordenado<T>(m: ReadonlyMap<string, T>): Record<string, T> {
  return Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * One bucket's share of a queue start's in-transit flags
 * ({@link EstadoContaPrecoLi.transitoPorBaldePreco}).
 */
export interface TransitoDoBaldePrecoLi {
  /** The bucket (`'00'`..`'31'`). */
  readonly balde: string;
  /** The ids in transit it holds, in the order given. */
  readonly ids: readonly string[];
  /** What flagging them adds to a commit: 0 when every one is flagged already. */
  readonly bytes: number;
}

/** One conta's price state in memory (module header). */
export class EstadoContaPrecoLi {
  readonly conta: ContaPrecoDoRunLi;
  readonly raiz: RaizPrecoLi;
  private readonly baldesCarregados: Map<string, BaldePrecoLi>;
  private readonly execucaoId: string;

  constructor(args: {
    readonly conta: ContaPrecoDoRunLi;
    readonly execucaoId: string;
    readonly raiz: RaizPrecoLi;
    readonly baldes: ReadonlyMap<string, BaldePrecoLi>;
  }) {
    this.conta = args.conta;
    this.execucaoId = args.execucaoId;
    this.raiz = args.raiz;
    this.baldesCarregados = new Map(args.baldes);
  }

  /** The buckets this slice loaded, by id (`'00'`..`'31'`); empty when loaded without them. */
  get baldes(): ReadonlyMap<string, BaldePrecoLi> {
    return this.baldesCarregados;
  }

  /**
   * Installs the 32 buckets of a conta loaded without them ({@link completarBaldesPrecoLi} only):
   * a `RangeError` when the state already holds a bucket, or the set is not the 32.
   */
  instalarBaldesPrecoLi(baldes: ReadonlyMap<string, BaldePrecoLi>): void {
    if (this.baldesCarregados.size > 0 || baldes.size !== IDS_BALDES_SNAPSHOT_LI.length) {
      throw new RangeError('estado de preço do reconcile: baldes instalados sobre outros');
    }
    for (const [id, balde] of baldes) this.baldesCarregados.set(id, balde);
  }

  /** Whether the 32 buckets are loaded (the ERP side and the parents unit need them). */
  get comBaldes(): boolean {
    return this.baldes.size === IDS_BALDES_SNAPSHOT_LI.length;
  }

  private balde(idLi: string): BaldePrecoLi {
    const id = baldeSnapshotEstoqueLi(idLi);
    const balde = id === null ? undefined : this.baldes.get(id);
    if (balde === undefined) throw new RangeError('estado de preço do reconcile: balde ausente');
    return balde;
  }

  /** The entry of `idLi`, or `undefined`. Throws `RangeError` on a non-canonical id or no bucket. */
  entrada(idLi: string): EntradaSnapshotPrecoLi | undefined {
    return this.balde(idLi).e.get(idLi);
  }

  /**
   * Records one ALREADY-PARSED entry under the precedence rule (module header); a `v` entry takes
   * the id's carried `ap` / `tp` (from `anteriores`, else from the entry of the same produto it
   * replaces). Returns whether a NEW duplicate was made, and counts it `duplicados`.
   */
  aplicar(idLi: string, nova: EntradaSnapshotPrecoLi): boolean {
    const balde = this.balde(idLi);
    const existente = balde.e.get(idLi);
    let entrada = nova;
    if (nova.f === FLAG_ENTRADA_PRECO_LI.valido) {
      const carregado =
        balde.anteriores.get(idLi) ??
        (existente !== undefined &&
        existente.p === nova.p &&
        existente.f === FLAG_ENTRADA_PRECO_LI.valido
          ? { ap: existente.ap, tp: existente.tp }
          : undefined);
      const { ap, tp, ...resto } = nova;
      const novoAp = carregado?.ap ?? ap;
      const novoTp = carregado?.tp ?? tp;
      entrada = {
        ...resto,
        ...(novoAp == null ? {} : { ap: novoAp }),
        ...(novoTp == null ? {} : { tp: novoTp }),
      };
      if (balde.anteriores.delete(idLi)) balde.sujo = true;
    }
    const { entrada: vencedora, novoDuplicado } = mesclarEntradaPrecoLi(existente, entrada);
    balde.e.set(idLi, vencedora);
    balde.sujo = true;
    if (novoDuplicado) this.contar('duplicados');
    return novoDuplicado;
  }

  /** Every entry of one bucket (`'00'`..`'31'`), or none when the bucket is not loaded. */
  *entradasDoBalde(id: string): Generator<readonly [string, EntradaSnapshotPrecoLi]> {
    const balde = this.baldes.get(id);
    if (balde !== undefined) yield* balde.e;
  }

  /** Every entry of every loaded bucket. */
  *entradas(): Generator<readonly [string, EntradaSnapshotPrecoLi]> {
    for (const balde of this.baldes.values()) yield* balde.e;
  }

  /** Sets a VALID entry's target (the parents unit). Throws `RangeError` for any other entry. */
  definirAlvo(idLi: string, alvo: AlvoSnapshotPrecoLi): void {
    const balde = this.balde(idLi);
    const atual = balde.e.get(idLi);
    if (atual?.f !== FLAG_ENTRADA_PRECO_LI.valido) {
      throw new RangeError('estado de preço do reconcile: alvo numa entrada que não é válida');
    }
    balde.e.set(idLi, { ...atual, a: alvoSnapshotPrecoLiSchema.parse(alvo) });
    balde.sujo = true;
  }

  /** Clears every loaded bucket's carry (the parents unit's end). */
  limparAnteriores(): void {
    for (const balde of this.baldes.values()) {
      if (balde.anteriores.size === 0) continue;
      balde.anteriores.clear();
      balde.sujo = true;
    }
  }

  /** The conta's price counter `nome` (0 when unset). */
  contador(nome: string): number {
    return this.raiz.execucaoPreco.contadores[nome] ?? 0;
  }

  /**
   * Adds `n` to the conta's price counter `nome` (nothing for 0). Once the conta's end is set
   * ({@link encerrar}), its `ultimoReconcilePreco` records the counters as they now stand too: a
   * byte bound the checkpoint applies after the end ran in the same slice is counted in both.
   */
  contar(nome: string, n = 1): void {
    if (n === 0) return;
    const contadores = { ...this.raiz.execucaoPreco.contadores, [nome]: this.contador(nome) + n };
    this.raiz.execucaoPreco = { ...this.raiz.execucaoPreco, contadores };
    if (this.raiz.ultimoReconcilePreco !== null) {
      this.raiz.ultimoReconcilePreco = { ...this.raiz.ultimoReconcilePreco, contadores };
    }
    this.raiz.sujo = true;
  }

  /** Adds produto ids to a sample, deduplicated, at most {@link MAX_AMOSTRA_AVISO_PRECO_LI}. */
  amostrar(motivo: MotivoAmostraPrecoLi, produtoIds: readonly string[]): void {
    const atual = this.raiz.execucaoPreco.amostras[motivo] ?? [];
    const novos = [...new Set(produtoIds)].filter((id) => !atual.includes(id));
    if (novos.length === 0 || atual.length >= MAX_AMOSTRA_AVISO_PRECO_LI) return;
    this.raiz.execucaoPreco = {
      ...this.raiz.execucaoPreco,
      amostras: {
        ...this.raiz.execucaoPreco.amostras,
        [motivo]: [...atual, ...novos].slice(0, MAX_AMOSTRA_AVISO_PRECO_LI),
      },
    };
    this.raiz.sujo = true;
  }

  /** The conta's sample `motivo`, sorted (ids only). */
  amostra(motivo: MotivoAmostraPrecoLi): string[] {
    return [...(this.raiz.execucaoPreco.amostras[motivo] ?? [])].sort();
  }

  /**
   * The conta's end of the run (`fimPrecoReconcile.ts`): its `ultimoReconcilePreco`, parsed, and
   * the store read's cursor cleared — written with the rest of the root, so the slice never writes
   * the root twice.
   */
  encerrar(ultimo: UltimoReconcilePrecoLi): void {
    this.raiz.ultimoReconcilePreco = ultimoReconcilePrecoLiSchema.parse(ultimo);
    this.raiz.sujo = true;
  }

  /**
   * The ROOT's pending write (none when unchanged), WHOLE and parsed. It holds the conta's price
   * counters and `paisConcluido`, so it rides a checkpoint's LAST batch, with the run document's
   * patch (`despachoReconcile.ts`, "The checkpoint's batches").
   */
  escritasDaRaiz(): EscritaSincLi[] {
    const w = this.escritaDaRaiz();
    return w === null ? [] : [w];
  }

  /**
   * The root's fields as its write names them, for a given `execucaoPreco`: the end's two fields
   * once it ran, else the store read's cursor only when this slice set it (module header, "The
   * store read's state").
   */
  private dadosDaRaiz(execucaoPreco: ExecucaoContaPrecoLi): Record<string, unknown> {
    const { ultimoReconcilePreco, reconcilePreco, cursorSujo } = this.raiz;
    let resto: Record<string, unknown> = {};
    if (ultimoReconcilePreco !== null) resto = { ultimoReconcilePreco, reconcilePreco: null };
    else if (cursorSujo) resto = { reconcilePreco };
    // The rewritten memory, whole, only when it differs from the stored one (module header).
    const memoria = this.linhasDaMemoriaSuja();
    return sincPrecoLojaIntegradaCollection.parseMerge({
      execucaoPreco,
      ...resto,
      ...(memoria === null ? {} : { enviadosPreco: memoria }),
    });
  }

  /** The memory's rows, sorted by numeric id, when it is dirty; else `null`. */
  private linhasDaMemoriaSuja(): EnviadoPrecoLi[] | null {
    const { memoria, memoriaSuja } = this.raiz;
    if (!memoriaSuja || memoria === 'ilegivel') return null;
    return [...memoria.values()].sort((a, b) => compararIdLi(a.i, b.i));
  }

  /** The root's pending write, or `null` when unchanged. */
  private escritaDaRaiz(): Extract<EscritaSincLi, { tipo: 'gravar' }> | null {
    if (!this.raiz.sujo) return null;
    return {
      tipo: 'gravar',
      ref: this.raiz.ref,
      versao: this.raiz.versao,
      dados: this.dadosDaRaiz(this.raiz.execucaoPreco),
    };
  }

  /**
   * The ROOT as Firestore will STORE it once its pending write lands (module header, "The commit's
   * bytes"), by the storage formula, or `null` with nothing pending: the write — which names
   * `execucaoPreco`, and at the conta's end `ultimoReconcilePreco` and `reconcilePreco` — plus
   * every other field the slice read on the root, which an `update` keeps as it is (`enviadosPreco`,
   * and before the end the store read's cursor and the previous run's end).
   */
  bytesDaRaizPendente(): number | null {
    const w = this.escritaDaRaiz();
    if (w === null) return null;
    let bytes = bytesDaEscritaPrecoLi(w);
    for (const [campo, guardado] of this.raiz.guardados) {
      if (!Object.hasOwn(w.dados, campo)) bytes += guardado;
    }
    return bytes;
  }

  /** One bucket's write, WHOLE and parsed. */
  private escritaDoBalde(balde: BaldePrecoLi): EscritaSincLi {
    return {
      tipo: 'gravar',
      ref: balde.ref,
      versao: balde.versao,
      // `anteriores` ALWAYS, an emptied one as `{}`: an `update` keeps a field it omits.
      dados: snapshotPrecoLiSchema.parse({
        execucaoId: this.execucaoId,
        e: ordenado(balde.e),
        anteriores: ordenado(balde.anteriores),
      }),
    };
  }

  /** The pending BUCKET writes, in bucket order, each WHOLE and parsed. */
  escritasDosBaldes(): EscritaSincLi[] {
    return [...this.baldes.values()].filter((b) => b.sujo).map((b) => this.escritaDoBalde(b));
  }

  /* ------------------------- the store read's state ------------------------ */

  /** The store read's cursor (module header, "The store read's state"), or `null`. */
  cursorPreco(): ReconcileContaPrecoLi | null {
    return this.raiz.reconcilePreco;
  }

  /**
   * Sets the store read's cursor, parsed (a `ZodError` for one off its schema): the root's write
   * names it from now on, until the conta's end clears it.
   */
  definirCursorPreco(cursor: ReconcileContaPrecoLi): void {
    this.raiz.reconcilePreco = reconcileContaPrecoLiSchema.parse(cursor);
    this.raiz.cursorSujo = true;
    this.raiz.sujo = true;
  }

  /** This run's price candidates so far (`execucaoPreco.candidatos`). */
  candidatosPreco(): readonly CandidatoPrecoLi[] {
    return this.raiz.execucaoPreco.candidatos;
  }

  /** This run's kept memory rows so far (`execucaoPreco.mantidos`). */
  mantidosPreco(): readonly EnviadoPrecoLi[] {
    return this.raiz.execucaoPreco.mantidos;
  }

  /**
   * Replaces both lists, each row parsed (a `ZodError` for one off its schema). Their rules — one
   * row per id, never an id in both, the byte bound — are the store read's
   * (`candidatosPrecoReconcile.ts`).
   */
  definirListasPreco(listas: {
    readonly candidatos: readonly CandidatoPrecoLi[];
    readonly mantidos: readonly EnviadoPrecoLi[];
  }): void {
    this.raiz.execucaoPreco = {
      ...this.raiz.execucaoPreco,
      candidatos: candidatoPrecoLiSchema.array().parse(listas.candidatos),
      mantidos: enviadoPrecoLiSchema.array().parse(listas.mantidos),
    };
    this.raiz.sujo = true;
  }

  /**
   * The non-convergence memory as the slice read it (module header), or `'ilegivel'` — or, once
   * the queue phase rewrote it, as rewritten ("The queue phase's state").
   */
  memoriaPreco(): ReadonlyMap<string, EnviadoPrecoLi> | 'ilegivel' {
    return this.raiz.memoria;
  }

  /**
   * Replaces the memory with `linhas` (module header, "The queue phase's state"), each parsed (a
   * `ZodError` for one off its schema; a `RangeError` for an id twice — a coding bug). When they
   * equal the array as STORED exactly (`mesmaMemoriaPrecoLi`) and that array was readable, the
   * root's write does not name the memory and this returns `false`; otherwise it does from now on,
   * and this returns `true`.
   */
  definirMemoriaPreco(linhas: readonly EnviadoPrecoLi[]): boolean {
    const lidas = enviadoPrecoLiSchema.array().parse(linhas);
    const memoria = new Map<string, EnviadoPrecoLi>();
    for (const linha of lidas) {
      if (memoria.has(linha.i)) {
        throw new RangeError('estado de preço do reconcile: memória com um id repetido');
      }
      memoria.set(linha.i, linha);
    }
    this.raiz.memoria = memoria;
    const guardadas = this.raiz.memoriaLinhasLidas;
    if (guardadas !== 'ilegivel' && mesmaMemoriaPrecoLi(lidas, guardadas)) {
      this.raiz.memoriaSuja = false;
      return false;
    }
    this.raiz.memoriaSuja = true;
    this.raiz.sujo = true;
    return true;
  }

  /** The previous run's end as the slice read it (module header, "The queue phase's state"). */
  fimAnteriorPreco(): UltimoReconcilePrecoLi | null {
    return this.raiz.fimAnterior;
  }

  /**
   * Flags `idLi`'s `v` entry as deferred in transit (`t: true`) and marks its bucket to be written
   * (module header, "The queue phase's state"); nothing for an entry already flagged. A
   * `RangeError` for another entry, a non-canonical id or a bucket not loaded.
   */
  marcarEmTransitoPreco(idLi: string): void {
    const balde = this.balde(idLi);
    const atual = balde.e.get(idLi);
    if (atual?.f !== FLAG_ENTRADA_PRECO_LI.valido) {
      throw new RangeError('estado de preço do reconcile: trânsito numa entrada que não é válida');
    }
    if (atual.t === true) return;
    balde.e.set(idLi, { ...atual, t: true });
    balde.sujo = true;
  }

  /**
   * What {@link marcarEmTransitoPreco} on each of `ids` WOULD add to a commit, nothing changed
   * (module header, "The queue phase's state"), per bucket holding one of them, in bucket order:
   * the bucket measured whole as it would be written with its flags set
   * ({@link bytesDaEscritaPrecoLi}), less what it already adds when it is marked to be written
   * ({@link bytesDosBaldesPendentes}) — so a pending bucket counts only what its new flags add, 3
   * bytes each (`t: true`) — and 0 when every one of its ids is flagged already. A `RangeError`
   * where the marking would throw one.
   */
  transitoPorBaldePreco(ids: Iterable<string>): TransitoDoBaldePrecoLi[] {
    const porBalde = new Map<
      string,
      { balde: BaldePrecoLi; ids: string[]; e: Map<string, EntradaSnapshotPrecoLi> | null }
    >();
    for (const idLi of ids) {
      const id = baldeSnapshotEstoqueLi(idLi);
      const balde = id === null ? undefined : this.baldes.get(id);
      if (id === null || balde === undefined) {
        throw new RangeError('estado de preço do reconcile: balde ausente');
      }
      const atual = balde.e.get(idLi);
      if (atual?.f !== FLAG_ENTRADA_PRECO_LI.valido) {
        throw new RangeError(
          'estado de preço do reconcile: trânsito numa entrada que não é válida',
        );
      }
      const grupo = porBalde.get(id) ?? { balde, ids: [], e: null };
      grupo.ids.push(idLi);
      if (atual.t !== true) {
        grupo.e ??= new Map(balde.e);
        grupo.e.set(idLi, { ...atual, t: true });
      }
      porBalde.set(id, grupo);
    }
    return [...porBalde]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, { balde, ids: doBalde, e }]) => ({
        balde: id,
        ids: doBalde,
        bytes:
          e === null
            ? 0
            : bytesDaEscritaPrecoLi(this.escritaDoBalde({ ...balde, e })) -
              (balde.sujo ? bytesDaEscritaPrecoLi(this.escritaDoBalde(balde)) : 0),
      }));
  }

  /** The bytes {@link transitoPorBaldePreco} sums: what flagging every one of `ids` adds. */
  bytesDoTransitoPreco(ids: Iterable<string>): number {
    return this.transitoPorBaldePreco(ids).reduce((soma, g) => soma + g.bytes, 0);
  }

  /**
   * The bucket `id` this slice holds in memory, as a read-only view (module header, "The store
   * read's state"), or `undefined` when the slice did not load the buckets. Always this run's: the
   * load replaced any other.
   */
  baldeDeLeituraPreco(id: string): BaldeLeituraPrecoLi | undefined {
    const balde = this.baldes.get(id);
    return balde === undefined ? undefined : { id, desteRun: true, e: balde.e };
  }

  /**
   * The ROOT as Firestore will STORE it once its pending write lands with BOTH store-read lists
   * empty (module header, "The store read's state") — whether anything is pending yet or not — by
   * the storage formula: the write's fields, plus every other field the slice read on the root. An
   * array stores as the sum of its values, so the root as stored is this plus every row of
   * `candidatos` and `mantidos`, exactly ({@link bytesDaRaizPendente}).
   */
  bytesDaRaizSemListasPreco(): number {
    const dados = this.dadosDaRaiz({ ...this.raiz.execucaoPreco, candidatos: [], mantidos: [] });
    let bytes = bytesDoDocumentoLi(this.raiz.ref.path, dados);
    for (const [campo, guardado] of this.raiz.guardados) {
      if (!Object.hasOwn(dados, campo)) bytes += guardado;
    }
    return bytes;
  }

  /** The writes of every document changed in memory: the root's, then the buckets' (module header). */
  escritas(): EscritaSincLi[] {
    return [...this.escritasDaRaiz(), ...this.escritasDosBaldes()];
  }

  /** The bytes this conta's pending writes add to a commit (module header, "The commit's bytes"). */
  bytesPendentes(): number {
    return this.escritas().reduce((soma, w) => soma + bytesDaEscritaPrecoLi(w), 0);
  }

  /** The bytes this conta's pending BUCKET writes add to a commit, its root left out. */
  bytesDosBaldesPendentes(): number {
    return this.escritasDosBaldes().reduce((soma, w) => soma + bytesDaEscritaPrecoLi(w), 0);
  }

  /**
   * Whether the root's write may carry a list: either store-read list holds a row (module header,
   * "The store read's state"), or the memory is rewritten and holds one ("The queue phase's state").
   */
  temListasPreco(): boolean {
    const { candidatos, mantidos } = this.raiz.execucaoPreco;
    const memoria = this.linhasDaMemoriaSuja();
    return candidatos.length + mantidos.length > 0 || (memoria !== null && memoria.length > 0);
  }

  /**
   * Whether the memory as it stands holds a row — an unreadable one counts (its size is unknown):
   * what a unit that may rewrite it weighs ({@link cabeRaizNoLotePrecoLi}, `memoria`).
   */
  temMemoriaPreco(): boolean {
    const { memoria } = this.raiz;
    return memoria === 'ilegivel' || memoria.size > 0;
  }

  /**
   * The LARGEST pending document by Firestore's storage formula, as it will be STORED — `'raiz'`
   * ({@link bytesDaRaizPendente}) or its bucket id (a bucket is written whole) — or `null` with
   * nothing pending. On a tie, the first: the root, then the buckets in order.
   */
  maiorDocumentoPendente(): DocumentoPendentePrecoLi | null {
    const raiz = this.bytesDaRaizPendente();
    let maior: DocumentoPendentePrecoLi | null =
      raiz === null ? null : { documento: DOCUMENTO_RAIZ_PRECO_LI, bytes: raiz };
    for (const [id, balde] of this.baldes) {
      if (!balde.sujo) continue;
      const bytes = bytesDaEscritaPrecoLi(this.escritaDoBalde(balde));
      if (maior === null || bytes > maior.bytes) maior = { documento: id, bytes };
    }
    return maior;
  }

  /**
   * Drops every pending BUCKET write of this slice (module header, "The commit's bytes"): the
   * stored buckets stay as the last commit left them; the root still writes.
   */
  descartarBaldesPendentes(): void {
    for (const balde of this.baldes.values()) balde.sujo = false;
  }

  /**
   * Holds the root, as it will be stored ({@link bytesDaRaizPendente}), to `maximo` bytes (module
   * header, "The commit's bytes"). Past it, `execucaoPreco` is cut to what the run needs to know
   * the conta is abandoned — its run, its tabelas and its counters, `armaFalhou` among them — and
   * its samples and the store read's lists are emptied (the counter names are fixed in code, each
   * id at most 1 500 bytes, so that field is a few KB); the conta's end, when set, stays. Still
   * past it, a rewritten memory is dropped (the stored one stands). Still past it — the fields the
   * `update` keeps near the bound on their own — the root write is dropped too, so the conta never
   * fails the commit. The cut is the same whole-field `update`
   * under the slice's own read of the root (tier 1).
   */
  conterRaizPendente(maximo: number): void {
    const bytes = (): number => this.bytesDaRaizPendente() ?? 0;
    if (bytes() <= maximo) return;
    const { execucaoId, tabelas, contadores } = this.raiz.execucaoPreco;
    this.raiz.execucaoPreco = execucaoContaPrecoLiSchema.parse({
      execucaoId,
      tabelas,
      contadores,
      amostras: {},
      candidatos: [],
      mantidos: [],
    });
    if (bytes() <= maximo) return;
    // Still past it: the rewritten memory goes first — the stored one stands (module header).
    if (this.raiz.memoriaSuja) {
      this.raiz.memoriaSuja = false;
      this.raiz.memoria = mapaDaMemoriaLi(this.raiz.memoriaLinhasLidas);
      if (bytes() <= maximo) return;
    }
    this.raiz.sujo = false;
  }

  /** After the batch landed: each written document's new stamp, and nothing left to write. */
  gravado(versoes: ReadonlyMap<string, Timestamp | null>): void {
    if (this.raiz.sujo && this.raiz.memoriaSuja) {
      // The root's write carried the memory: what is stored now.
      this.raiz.memoriaLinhasLidas = this.linhasDaMemoriaSuja() ?? [];
      this.raiz.memoriaSuja = false;
    }
    for (const doc of [this.raiz, ...this.baldes.values()]) {
      if (!doc.sujo) continue;
      const versao = versoes.get(doc.ref.path);
      if (versao !== undefined) doc.versao = versao;
      doc.sujo = false;
    }
  }
}

/**
 * The most bytes the price documents may add to ONE commit (module header, "The commit's bytes"):
 * 4 MiB of Firestore's 10 MiB request limit, so the stock writes and the run document keep the
 * share they had before the price arm. The checkpoint holds the buckets to it
 * ({@link conterBytesDoLotePrecoLi}), the phases that write a listed root the roots
 * ({@link cabeRaizNoLotePrecoLi}).
 */
export const MAX_BYTES_PRECO_LOTE_RECONCILE_LI = 4 * 1024 * 1024;

/**
 * The most bytes ONE price document a slice writes may hold once stored (module header, "The
 * commit's bytes"): the bound the root's own schema already sets for it (`sincPrecoLojaIntegrada.ts`,
 * "Size"), held by every price document — 148 576 bytes under Firestore's 1 MiB (1 048 576)
 * document limit. It is counted by the formula Firestore applies (the name, the fields, the fixed
 * 32, and 32 more for every map inside at any depth) over the document as it will be STORED: a
 * bucket is written whole, and the root's measure adds the fields its `update` keeps without
 * naming them, as the slice read them ({@link EstadoContaPrecoLi.bytesDaRaizPendente}) —
 * `enviadosPreco` among them, which the schema's own budget sizes at about 77 bytes per valid
 * child. So the margin is a margin, never the room for a field the measure leaves out.
 */
export const MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI = 900_000;

/**
 * The bytes one write adds to a commit: the whole document it writes, by the reconcile's one
 * measure (`bytesFirestoreLi.ts`) — its name, its fields (every map inside with its own 32) and its
 * own 32, counted ONCE — since every price document is written whole; a delete carries no fields.
 */
export function bytesDaEscritaPrecoLi(w: EscritaSincLi): number {
  return bytesDoDocumentoLi(w.ref.path, w.tipo === 'apagar' ? {} : w.dados);
}

/**
 * The commit's price share, as the checkpoint holds it (module header, "The commit's bytes"): in
 * run order, every conta whose pending writes would take the running total past `orcamento` is
 * handed to `descartar` (which drops its bucket writes); what it still writes — its root — counts
 * toward the total. Exactly `orcamento` fits. A conta with NOTHING pending is never handed over,
 * whatever the total: it adds no byte, and the caller's count would mark its root to be written.
 * The roots themselves are held by the phases' hand-off ({@link cabeRaizNoLotePrecoLi}). Reads
 * nothing.
 */
export function conterBytesDoLotePrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  orcamento: number,
  descartar: (estado: EstadoContaPrecoLi, bytes: number) => void,
): void {
  let total = 0;
  for (const e of [...estados].sort((a, b) => a.conta.idx - b.conta.idx)) {
    const bytes = e.bytesPendentes();
    if (bytes === 0 || total + bytes <= orcamento) {
      total += bytes;
      continue;
    }
    descartar(e, bytes);
    total += e.bytesPendentes();
  }
}

/** What {@link cabeRaizNoLotePrecoLi} weighs a unit against. */
export interface LimitesDaRaizNoLotePrecoLi {
  /** The commit's price share ({@link MAX_BYTES_PRECO_LOTE_RECONCILE_LI}, or the slice's override). */
  readonly orcamento: number;
  /**
   * The unit's root at its worst case: the per-document bound
   * ({@link MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI}, or the slice's override), which no root write
   * passes once {@link conterDocumentosPrecoLi} ran.
   */
  readonly maximoDocumento: number;
  /**
   * Whether the unit is a store-read unit, whose call may always add rows to the conta's lists; the
   * conta's END only rewrites the lists its root already holds.
   */
  readonly leitura: boolean;
  /**
   * Whether the unit may REWRITE the conta's memory (`fila-preco`, PR 13-f3): a conta whose memory
   * holds a row then counts as list-bearing, whatever its lists hold.
   */
  readonly memoria?: boolean;
  /**
   * The BUCKET writes the unit itself will add, by the same measure (the queue start's in-transit
   * flags, {@link EstadoContaPrecoLi.bytesDoTransitoPreco}; default 0): weighed beside the
   * pending bytes, never against the progress rule — with nothing else pending the unit still runs,
   * and defers only the buckets that fit ({@link folgaDoTransitoNoLotePrecoLi}).
   */
  readonly baldesDaUnidade?: number;
}

/** What {@link cabeRaizNoLotePrecoLi} decided. */
export interface RaizNoLotePrecoLi {
  readonly cabe: boolean;
  /** The bytes already pending beside the unit's root (the function's own measure). */
  readonly pendentes: number;
}

/**
 * Whether ONE more unit that writes conta `contaId`'s ROOT — a store-read unit, a queue unit, or
 * the conta's end — still fits this slice's commit (module header, "The commit's bytes").
 * `pendentes` is every pending price write of the OTHER contas plus `contaId`'s own pending
 * buckets, by the measure {@link conterBytesDoLotePrecoLi} sums; `contaId`'s root is left out,
 * since it counts at its worst case, `maximoDocumento`. It fits when:
 *
 *  - nothing is pending (`pendentes` 0): the unit's root would be the commit's only price
 *    document — the progress rule, whatever the bounds;
 *  - no list rides the commit: not a store-read unit, `contaId` loaded with both lists empty and
 *    no rewritten memory holding a row — nor, for a unit that may rewrite it (`memoria`), any
 *    memory holding one — and no other PENDING root holding a list or a rewritten memory — the
 *    commit as PR 13-f1 made it;
 *  - or `pendentes + baldesDaUnidade + maximoDocumento <= orcamento`: exactly the share fits.
 *
 * A conta absent from `estados` — not loaded in this slice — may hold any list. Reads nothing.
 */
export function cabeRaizNoLotePrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  contaId: string,
  limites: LimitesDaRaizNoLotePrecoLi,
): RaizNoLotePrecoLi {
  const { pendentes, comLista } = medirRaizNoLotePrecoLi(estados, contaId, limites);
  const daUnidade = limites.baldesDaUnidade ?? 0;
  const cabe =
    pendentes === 0 ||
    !comLista ||
    pendentes + daUnidade + limites.maximoDocumento <= limites.orcamento;
  return { cabe, pendentes };
}

/**
 * The BUCKET bytes a queue START's in-transit flags may still add to this slice's commit with no
 * progress rule (module header, "The commit's bytes"): `orcamento − maximoDocumento − pendentes`,
 * by {@link cabeRaizNoLotePrecoLi}'s own measure, when a list rides the commit; `Infinity`
 * otherwise (its third clause is never weighed then). A start alone whose buckets pass it defers
 * only the buckets that fit (`filaPrecoReconcile.ts`, `transitoQueCabePrecoLi`), so the
 * checkpoint's bound ({@link conterBytesDoLotePrecoLi}) never drops its conta's arm for its own
 * flags. Negative when the share holds less than one root. Reads nothing.
 */
export function folgaDoTransitoNoLotePrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  contaId: string,
  limites: LimitesDaRaizNoLotePrecoLi,
): number {
  const { pendentes, comLista } = medirRaizNoLotePrecoLi(estados, contaId, limites);
  return comLista
    ? limites.orcamento - limites.maximoDocumento - pendentes
    : Number.POSITIVE_INFINITY;
}

/** What {@link cabeRaizNoLotePrecoLi} measures: the bytes pending, and whether a list rides. */
function medirRaizNoLotePrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  contaId: string,
  limites: LimitesDaRaizNoLotePrecoLi,
): { readonly pendentes: number; readonly comLista: boolean } {
  let pendentes = 0;
  let comLista = limites.leitura;
  let carregada = false;
  for (const e of estados) {
    if (e.conta.contaId === contaId) {
      carregada = true;
      pendentes += e.bytesDosBaldesPendentes();
      if (e.temListasPreco() || (limites.memoria === true && e.temMemoriaPreco())) comLista = true;
      continue;
    }
    pendentes += e.bytesPendentes();
    if (e.raiz.sujo && e.temListasPreco()) comLista = true;
  }
  if (!carregada) comLista = true;
  return { pendentes, comLista };
}

/**
 * ONE document's bound (module header, "The commit's bytes"): in run order, every conta with a
 * pending document past `maximo` loses its bucket writes (`descartarBaldesPendentes`), is handed
 * to `excedido` with its LARGEST document (the caller counts and logs it on the root), and then
 * has its root held to `maximo` (`conterRaizPendente`). Exactly `maximo` fits. Reads nothing.
 */
export function conterDocumentosPrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  maximo: number,
  excedido: (estado: EstadoContaPrecoLi, maior: DocumentoPendentePrecoLi) => void,
): void {
  for (const e of [...estados].sort((a, b) => a.conta.idx - b.conta.idx)) {
    const maior = e.maiorDocumentoPendente();
    if (maior === null || maior.bytes <= maximo) continue;
    e.descartarBaldesPendentes();
    excedido(e, maior);
    e.conterRaizPendente(maximo);
  }
}

/**
 * The store read's buckets `ids` of `contaId` (module header, "The store read's state"), in ONE
 * `getAll`, READ-ONLY: a bucket of THIS run with its entries; any other — another run's, one off
 * its schema, one absent — with `desteRun: false` and no entry. Nothing is marked to write, and an
 * empty `ids` reads nothing.
 */
export async function lerBaldesPrecoLi(
  db: Firestore,
  contaId: string,
  execucaoId: string,
  ids: readonly string[],
): Promise<Map<string, BaldeLeituraPrecoLi>> {
  const saida = new Map<string, BaldeLeituraPrecoLi>();
  if (ids.length === 0) return saida;
  const snaps = await db.getAll(
    ...ids.map((id) => snapshotPrecoLiCollection.docRef(db, { integracaoId: contaId }, id)),
  );
  ids.forEach((id, n) => {
    const snap = snaps[n];
    if (snap === undefined) throw new TypeError('reconcile: getAll sem um balde de preço');
    const lido = snapshotPrecoLiSchema.safeParse(snap.exists ? snap.data() : undefined);
    const e = new Map<string, EntradaSnapshotPrecoLi>();
    const desteRun = lido.success && lido.data.execucaoId === execucaoId;
    if (lido.success && desteRun) {
      for (const [idLi, entrada] of Object.entries(lido.data.e)) {
        if (baldeSnapshotEstoqueLi(idLi) === id) e.set(idLi, entrada);
      }
    }
    saida.set(id, { id, desteRun, e });
  });
  return saida;
}

/** The root's stored cursor, or `null` when absent or off its schema (module header). */
function cursorLido(bruto: Readonly<Record<string, unknown>>): ReconcileContaPrecoLi | null {
  const lido = reconcileContaPrecoLiSchema
    .nullable()
    .safeParse(Object.hasOwn(bruto, 'reconcilePreco') ? bruto.reconcilePreco : null);
  return lido.success ? lido.data : null;
}

/** The root's stored memory, parsed whole (order and repeats kept), or `'ilegivel'` off its schema. */
function linhasDaMemoriaLidas(
  bruto: Readonly<Record<string, unknown>>,
): readonly EnviadoPrecoLi[] | 'ilegivel' {
  const valor = Object.hasOwn(bruto, 'enviadosPreco') ? bruto.enviadosPreco : undefined;
  const lido = enviadoPrecoLiSchema.array().safeParse(valor ?? []);
  return lido.success ? lido.data : 'ilegivel';
}

/** The memory's rows as a map, first row per id (module header), or `'ilegivel'`. */
function mapaDaMemoriaLi(
  linhas: readonly EnviadoPrecoLi[] | 'ilegivel',
): ReadonlyMap<string, EnviadoPrecoLi> | 'ilegivel' {
  if (linhas === 'ilegivel') return 'ilegivel';
  const memoria = new Map<string, EnviadoPrecoLi>();
  for (const linha of linhas) if (!memoria.has(linha.i)) memoria.set(linha.i, linha);
  return memoria;
}

/**
 * The previous run's end as stored (module header, "The queue phase's state"): `null` when absent,
 * off its schema, or this run's own.
 */
function fimAnteriorLido(
  bruto: Readonly<Record<string, unknown>>,
  execucaoId: string,
): UltimoReconcilePrecoLi | null {
  const lido = ultimoReconcilePrecoLiSchema
    .nullable()
    .safeParse(Object.hasOwn(bruto, 'ultimoReconcilePreco') ? bruto.ultimoReconcilePreco : null);
  if (!lido.success || lido.data === null || lido.data.execucaoId === execucaoId) return null;
  return lido.data;
}

/** Whether the buckets are loaded with the roots (`todos`) or not (`nenhum`). */
export type BaldesDoCarregamentoPrecoLi = 'todos' | 'nenhum';

/**
 * The previous run's carry of a bucket of another run that parses (module header): for each VALID
 * entry, its `a` and `t`; for one that run never priced (no `a`: it ended before its parents unit,
 * or its price arm faulted), the `ap` / `tp` it had taken instead — the last run that DID — and,
 * for an id that run never re-wrote at all, the carry its bucket still held. So one unfinished run
 * never loses the carry of the run before it.
 */
function anterioresDe(
  balde: {
    readonly e: Readonly<Record<string, EntradaSnapshotPrecoLi>>;
    readonly anteriores: Readonly<Record<string, AnteriorPrecoLi>>;
  },
  id: string,
): Map<string, AnteriorPrecoLi> {
  const saida = new Map<string, AnteriorPrecoLi>();
  const guardar = (idLi: string, anterior: AnteriorPrecoLi): void => {
    if (Object.keys(anterior).length > 0) saida.set(idLi, anterior);
  };
  for (const [idLi, anterior] of Object.entries(balde.anteriores)) {
    if (baldeSnapshotEstoqueLi(idLi) !== id || Object.hasOwn(balde.e, idLi)) continue;
    guardar(idLi, {
      ...(anterior.ap == null ? {} : { ap: anterior.ap }),
      ...(anterior.tp === true ? { tp: true as const } : {}),
    });
  }
  for (const [idLi, entrada] of Object.entries(balde.e)) {
    if (entrada.f !== FLAG_ENTRADA_PRECO_LI.valido || baldeSnapshotEstoqueLi(idLi) !== id) continue;
    const precificada = entrada.a != null;
    const ap = precificada ? entrada.a : entrada.ap;
    const tp = entrada.t === true || (!precificada && entrada.tp === true);
    guardar(idLi, {
      ...(ap == null ? {} : { ap }),
      ...(tp ? { tp: true as const } : {}),
    });
  }
  return saida;
}

/** One bucket as read: this run's kept, any other replaced (module header). */
function baldeLido(snap: DocumentSnapshot, id: string, execucaoId: string): BaldePrecoLi {
  const dados: unknown = snap.exists ? snap.data() : undefined;
  const lido = snapshotPrecoLiSchema.safeParse(dados);
  const versao = snap.exists ? (snap.updateTime ?? null) : null;
  const doBalde = <T>(m: Readonly<Record<string, T>>): Map<string, T> =>
    new Map(Object.entries(m).filter(([idLi]) => baldeSnapshotEstoqueLi(idLi) === id));
  if (lido.success && lido.data.execucaoId === execucaoId) {
    return {
      ref: snap.ref,
      versao,
      sujo: false,
      e: doBalde(lido.data.e),
      anteriores: doBalde(lido.data.anteriores),
    };
  }
  return {
    ref: snap.ref,
    versao,
    sujo: true,
    e: new Map(),
    anteriores: lido.success ? anterioresDe(lido.data, id) : new Map(),
  };
}

/**
 * The price state of every conta of `contas` that THIS run priced (module header, "Which contas
 * are priced"), by conta id: their roots in ONE `getAll`, then — with `baldes: 'todos'` — the 32
 * buckets of the priced ones in ONE more. A conta whose root is not this run's is absent from the
 * map. No read for an empty list.
 */
export async function carregarEstadosPrecoLi(
  db: Firestore,
  execucaoId: string,
  contas: readonly { readonly idx: number; readonly contaId: string }[],
  opcoes: { readonly baldes: BaldesDoCarregamentoPrecoLi },
): Promise<Map<string, EstadoContaPrecoLi>> {
  const estados = new Map<string, EstadoContaPrecoLi>();
  if (contas.length === 0) return estados;
  const raizes = await db.getAll(
    ...contas.map((c) => sincPrecoLojaIntegradaCollection.docRef(db, {}, c.contaId)),
  );
  const precificadas: { readonly conta: ContaPrecoDoRunLi; readonly snap: DocumentSnapshot }[] = [];
  contas.forEach((c, n) => {
    const snap = raizes[n];
    if (snap === undefined || !snap.exists) return;
    const bruto: Readonly<Record<string, unknown>> = snap.data() ?? {};
    const execucao = execucaoContaPrecoLiSchema.safeParse(
      Object.hasOwn(bruto, 'execucaoPreco') ? bruto.execucaoPreco : undefined,
    );
    if (!execucao.success || execucao.data.execucaoId !== execucaoId) return;
    precificadas.push({
      conta: { idx: c.idx, contaId: c.contaId, tabelas: execucao.data.tabelas },
      snap,
    });
  });
  if (precificadas.length === 0) return estados;

  const porConta = new Map<string, Map<string, BaldePrecoLi>>();
  if (opcoes.baldes === 'todos') {
    const lidos = await baldesLidosPrecoLi(
      db,
      execucaoId,
      precificadas.map(({ conta }) => conta.contaId),
    );
    precificadas.forEach(({ conta }, n) => {
      const baldes = lidos[n];
      if (baldes === undefined) throw new TypeError('reconcile: getAll sem os baldes de preço');
      porConta.set(conta.contaId, baldes);
    });
  }

  for (const { conta, snap } of precificadas) {
    const bruto: Readonly<Record<string, unknown>> = snap.data() ?? {};
    const memoriaLinhasLidas = linhasDaMemoriaLidas(bruto);
    estados.set(
      conta.contaId,
      new EstadoContaPrecoLi({
        conta,
        execucaoId,
        raiz: {
          ref: snap.ref,
          versao: snap.updateTime ?? null,
          sujo: false,
          execucaoPreco: execucaoContaPrecoLiSchema.parse(bruto.execucaoPreco),
          ultimoReconcilePreco: null,
          guardados: new Map(
            Object.entries(bruto).map(([campo, valor]) => [campo, bytesDoCampoLi(campo, valor)]),
          ),
          reconcilePreco: cursorLido(bruto),
          cursorSujo: false,
          memoria: mapaDaMemoriaLi(memoriaLinhasLidas),
          memoriaLinhasLidas,
          memoriaSuja: false,
          fimAnterior: fimAnteriorLido(bruto, execucaoId),
        },
        baldes: porConta.get(conta.contaId) ?? new Map(),
      }),
    );
  }
  return estados;
}

/**
 * The 32 buckets of each conta of `contaIds`, in ONE `getAll`, each by the `'todos'` loader's
 * rule ({@link baldeLido}: this run's kept, any other replaced and marked to be written).
 */
async function baldesLidosPrecoLi(
  db: Firestore,
  execucaoId: string,
  contaIds: readonly string[],
): Promise<Map<string, BaldePrecoLi>[]> {
  const snaps = await db.getAll(
    ...contaIds.flatMap((contaId) =>
      IDS_BALDES_SNAPSHOT_LI.map((id) =>
        snapshotPrecoLiCollection.docRef(db, { integracaoId: contaId }, id),
      ),
    ),
  );
  return contaIds.map((_, n) => {
    const baldes = new Map<string, BaldePrecoLi>();
    IDS_BALDES_SNAPSHOT_LI.forEach((id, b) => {
      const snap = snaps[n * IDS_BALDES_SNAPSHOT_LI.length + b];
      if (snap === undefined) throw new TypeError('reconcile: getAll sem um balde de preço');
      baldes.set(id, baldeLido(snap, id, execucaoId));
    });
    return baldes;
  });
}

/**
 * The `'nenhum'` → `'todos'` upgrade IN PLACE (module header, "The queue phase's state"): when
 * `estado` holds no bucket, its 32 in ONE `getAll`, each by the `'todos'` loader's rule (this
 * run's kept; another run's, one absent or one off its schema replaced and marked to be written).
 * Returns the documents read: 0 when the state already holds its buckets, else 32.
 */
export async function completarBaldesPrecoLi(
  db: Firestore,
  estado: EstadoContaPrecoLi,
  execucaoId: string,
): Promise<number> {
  if (estado.baldes.size > 0) return 0;
  const [baldes] = await baldesLidosPrecoLi(db, execucaoId, [estado.conta.contaId]);
  if (baldes === undefined) throw new TypeError('reconcile: getAll sem os baldes de preço');
  estado.instalarBaldesPrecoLi(baldes);
  return baldes.size;
}

/** An entry parsed as the snapshot stores it — the one check every caller's entry passes. */
export function entradaPrecoValidadaLi(entrada: unknown): EntradaSnapshotPrecoLi {
  return entradaSnapshotPrecoLiSchema.parse(entrada);
}
