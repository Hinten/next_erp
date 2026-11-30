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
 * Firestore's storage formula ({@link bytesDaEscritaPrecoLi}) — which sizes a MAP value as it sizes
 * a document, its own 32 bytes included, so every map in a document carries 32 more at any depth: a
 * bucket's every entry, and every target and carry in one ({@link bytesArmazenadosLi}) — in run
 * order:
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
 *    caller counts and logs it), and its root still writes.
 *
 * The stock share of the commit is what it was before the price arm. A bound applied after the
 * conta's price end ran in the same slice is counted in its `ultimoReconcilePreco` too
 * ({@link EstadoContaPrecoLi.contar}); the aviso that end raised or resolved stands.
 *
 * Next-free, `db` a parameter, every access through a `@delfrance/data/admin/collections` handle.
 * ⚠️ Never name the Admin SDK's multi-document read-and-write call here (`estrutura.test.ts`).
 */
import {
  DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  GeoPoint,
  Timestamp,
} from 'firebase-admin/firestore';
import {
  sincPrecoLojaIntegradaCollection,
  snapshotPrecoLiCollection,
} from '@delfrance/data/admin/collections';
import {
  type AlvoSnapshotPrecoLi,
  type AnteriorPrecoLi,
  type EntradaSnapshotPrecoLi,
  type ExecucaoContaPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  MAX_AMOSTRA_AVISO_PRECO_LI,
  type MotivoAmostraPrecoLi,
  type TabelasPrecoLi,
  type UltimoReconcilePrecoLi,
  alvoSnapshotPrecoLiSchema,
  baldeSnapshotEstoqueLi,
  entradaSnapshotPrecoLiSchema,
  execucaoContaPrecoLiSchema,
  snapshotPrecoLiSchema,
  ultimoReconcilePrecoLiSchema,
} from '@delfrance/schemas';

import type { EscritaSincLi } from './execucaoReconcile';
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

/** One conta's price state in memory (module header). */
export class EstadoContaPrecoLi {
  readonly conta: ContaPrecoDoRunLi;
  readonly raiz: RaizPrecoLi;
  /** The buckets this slice loaded, by id (`'00'`..`'31'`); empty when loaded without them. */
  readonly baldes: ReadonlyMap<string, BaldePrecoLi>;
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
    this.baldes = args.baldes;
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

  /** The root's pending write, or `null` when unchanged. */
  private escritaDaRaiz(): Extract<EscritaSincLi, { tipo: 'gravar' }> | null {
    if (!this.raiz.sujo) return null;
    return {
      tipo: 'gravar',
      ref: this.raiz.ref,
      versao: this.raiz.versao,
      dados: sincPrecoLojaIntegradaCollection.parseMerge({
        execucaoPreco: this.raiz.execucaoPreco,
        ...(this.raiz.ultimoReconcilePreco === null
          ? {}
          : { ultimoReconcilePreco: this.raiz.ultimoReconcilePreco, reconcilePreco: null }),
      }),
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

  /** The writes of every document changed in memory: the root's, then the buckets' (module header). */
  escritas(): EscritaSincLi[] {
    return [...this.escritasDaRaiz(), ...this.escritasDosBaldes()];
  }

  /** The bytes this conta's pending writes add to a commit (module header, "The commit's bytes"). */
  bytesPendentes(): number {
    return this.escritas().reduce((soma, w) => soma + bytesDaEscritaPrecoLi(w), 0);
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
   * past it — the fields the `update` keeps near the bound on their own — the root write is
   * dropped too, so the conta never fails the commit. The cut is the same whole-field `update`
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
    this.raiz.sujo = false;
  }

  /** After the batch landed: each written document's new stamp, and nothing left to write. */
  gravado(versoes: ReadonlyMap<string, Timestamp | null>): void {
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
 * share they had before the price arm.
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
 * The fixed 32 bytes of Firestore's storage formula
 * (https://firebase.google.com/docs/firestore/storage-size): a document's, and — the formula sizing
 * a map value as it sizes a document — every map value's, at any depth. An array adds none.
 */
const BYTES_ADICIONAIS_FIRESTORE_LI = 32;

/** UTF-8 bytes of a string. */
function bytesUtf8(texto: string): number {
  return new TextEncoder().encode(texto).length;
}

/** A document name's size (a reference's too): each path segment UTF-8 + 1, plus 16. */
function bytesDoNomeLi(caminho: string): number {
  return caminho.split('/').reduce((s, segmento) => s + bytesUtf8(segmento) + 1, 16);
}

/**
 * A stored value's size by Firestore's storage formula: `null` and a boolean 1 byte, a number 8, a
 * string its UTF-8 bytes + 1, a timestamp 8, a geo point 16, bytes their length, a reference its
 * document name ({@link bytesDoNomeLi}), an array the sum of its values and nothing of its own,
 * and a MAP its fields ({@link bytesDosCamposLi}) plus its own 32 — so a map inside a map or an
 * array carries its 32 too, at every depth. `undefined` is never stored (0). The price documents
 * hold plain data only; the other types are measured so a stored field the slice keeps
 * (`guardados`) is never walked as if it were a map.
 */
export function bytesArmazenadosLi(valor: unknown): number {
  if (valor === null || typeof valor === 'boolean') return 1;
  if (typeof valor === 'number' || typeof valor === 'bigint') return 8;
  if (typeof valor === 'string') return bytesUtf8(valor) + 1;
  if (valor instanceof Timestamp) return 8;
  if (valor instanceof GeoPoint) return 16;
  if (valor instanceof Uint8Array) return valor.byteLength;
  if (valor instanceof DocumentReference) return bytesDoNomeLi(valor.path);
  if (Array.isArray(valor)) {
    return (valor as readonly unknown[]).reduce<number>((s, v) => s + bytesArmazenadosLi(v), 0);
  }
  if (typeof valor === 'object') return bytesDosCamposLi(valor) + BYTES_ADICIONAIS_FIRESTORE_LI;
  return 0;
}

/**
 * The fields of a map or of a document, WITHOUT its own 32: each name (UTF-8 + 1) and its value
 * ({@link bytesArmazenadosLi}, so a map value carries its own 32). The document and the map add
 * their 32 once each, where they are sized.
 */
export function bytesDosCamposLi(campos: object): number {
  return Object.entries(campos).reduce<number>((s, [nome, v]) => s + bytesDoCampoLi(nome, v), 0);
}

/** One field: its name (UTF-8 + 1) and its value. */
function bytesDoCampoLi(nome: string, valor: unknown): number {
  return bytesUtf8(nome) + 1 + bytesArmazenadosLi(valor);
}

/**
 * The bytes one write adds to a commit: the whole document it writes — its name
 * ({@link bytesDoNomeLi}), its fields ({@link bytesDosCamposLi}) and its own 32, counted ONCE —
 * since every price document is written whole.
 */
export function bytesDaEscritaPrecoLi(w: EscritaSincLi): number {
  return (
    bytesDoNomeLi(w.ref.path) +
    BYTES_ADICIONAIS_FIRESTORE_LI +
    (w.tipo === 'apagar' ? 0 : bytesDosCamposLi(w.dados))
  );
}

/**
 * The commit's price share (module header, "The commit's bytes"): in run order, every conta whose
 * pending writes would take the running total past `orcamento` is handed to `descartar` (which
 * drops its bucket writes); what it still writes counts toward the total. Exactly `orcamento`
 * fits. Reads nothing.
 */
export function conterBytesDoLotePrecoLi(
  estados: Iterable<EstadoContaPrecoLi>,
  orcamento: number,
  descartar: (estado: EstadoContaPrecoLi, bytes: number) => void,
): void {
  let total = 0;
  for (const e of [...estados].sort((a, b) => a.conta.idx - b.conta.idx)) {
    const bytes = e.bytesPendentes();
    if (total + bytes <= orcamento) {
      total += bytes;
      continue;
    }
    descartar(e, bytes);
    total += e.bytesPendentes();
  }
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
    const snaps = await db.getAll(
      ...precificadas.flatMap(({ conta }) =>
        IDS_BALDES_SNAPSHOT_LI.map((id) =>
          snapshotPrecoLiCollection.docRef(db, { integracaoId: conta.contaId }, id),
        ),
      ),
    );
    precificadas.forEach(({ conta }, n) => {
      const baldes = new Map<string, BaldePrecoLi>();
      IDS_BALDES_SNAPSHOT_LI.forEach((id, b) => {
        const snap = snaps[n * IDS_BALDES_SNAPSHOT_LI.length + b];
        if (snap === undefined) throw new TypeError('reconcile: getAll sem um balde de preço');
        baldes.set(id, baldeLido(snap, id, execucaoId));
      });
      porConta.set(conta.contaId, baldes);
    });
  }

  for (const { conta, snap } of precificadas) {
    const bruto: Readonly<Record<string, unknown>> = snap.data() ?? {};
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
        },
        baldes: porConta.get(conta.contaId) ?? new Map(),
      }),
    );
  }
  return estados;
}

/** An entry parsed as the snapshot stores it — the one check every caller's entry passes. */
export function entradaPrecoValidadaLi(entrada: unknown): EntradaSnapshotPrecoLi {
  return entradaSnapshotPrecoLiSchema.parse(entrada);
}
