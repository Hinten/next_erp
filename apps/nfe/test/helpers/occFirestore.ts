/**
 * TEST-ONLY in-memory Firestore over the SHARED optimistic-concurrency engine
 * (`@delfrance/data/testing`) — never a second OCC model (ADR 0011). For the
 * #1675 claim races: two transactions started together, one held at
 * `occ.beforeCommit`, so the other commits first and the held one must abort,
 * re-run its callback and decide again on the fresh snapshot.
 *
 * It implements only the Admin surface the claims reach: `collection(p).doc(id)`
 * (what the collection handles' `docRef` builds), a snapshot with `updateTime`
 * (bumped on every committed write), and `runTransaction` — whose `tx.set` takes
 * the Admin `{ merge: true }` option the engine's own `set` does not model.
 *
 * The CC-e reservation (#1676) adds: `collection(p)` is also readable in a
 * transaction (a query snapshot of its direct children — the engine versions it
 * as a collection, so any write inside it conflicts a reader), and `tx.create` /
 * `tx.update` throw the way the Admin SDK does at commit — gRPC 6 on a create
 * over an existing doc, gRPC 5 on an update of an absent one. Without those two
 * throws the deterministic-id race and the guarded outcome writes would be
 * vacuous. `porFora(path, dados)` writes a doc behind the engine's back (no
 * version bump), to force an ALREADY_EXISTS a version check would not see. A
 * commit whose write throws is rolled back whole, as in Firestore.
 *
 * "Desvincular NF-e" adds: `tx.delete` (routed through the engine's
 * `applyDelete`, inside the same all-or-nothing commit), `ref.listCollections()`
 * and `ref.collection(name)` for a doc's subcollections, a collection's `id`,
 * `snap.get(field)` for a top-level field, and `apagarPorFora(path)` — a delete
 * behind the engine's back, to make a later write of a commit fail.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { OccEngine, type OccWriteKind } from '@delfrance/data/testing';

type Dados = Record<string, unknown>;

/** Marks a buffered `set` as a merge — stripped before the doc is stored. */
const MESCLAR = '__mesclar__';

export interface RefFake {
  readonly path: string;
  readonly id: string;
  get(): Promise<{
    id: string;
    exists: boolean;
    data(): Dados | undefined;
    get(campo: string): unknown;
    updateTime: Timestamp | undefined;
  }>;
  /** A subcollection of this doc. */
  collection(nome: string): ColecaoFake;
  /** The subcollections that hold at least one doc, as committed (Admin semantics). */
  listCollections(): Promise<ColecaoFake[]>;
}

/** A collection ref: `doc(id)`, and a query snapshot of its direct children. */
export interface ColecaoFake {
  readonly path: string;
  readonly id: string;
  doc(id: string): RefFake;
  get(): Promise<{
    docs: Array<{
      id: string;
      ref: RefFake;
      exists: true;
      data(): Dados;
      get(campo: string): unknown;
    }>;
    size: number;
    empty: boolean;
  }>;
}

/** An Admin-SDK-shaped gRPC failure (`code` is what `isAlreadyExists` / `isNotFound` read). */
function erroGrpc(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export class FirestoreOcc {
  private readonly docs = new Map<string, Dados>();
  private readonly versoes = new Map<string, number>();

  /** Exposed so a test can hold a commit (`beforeCommit`) or read `txLog`. */
  readonly occ = new OccEngine({
    applyWrite: (kind, path, data) => this.aplicar(kind, path, data),
    applyDelete: (path) => this.aplicar('delete', path, {}),
  });

  /**
   * Undo steps of the commit being applied. The engine applies a commit's
   * writes in ONE synchronous loop, so "the writes since the last microtask"
   * IS the commit: a write that throws undoes the ones before it, and the
   * commit lands all-or-nothing like Firestore's — otherwise a test could
   * assert a half-committed state the database cannot produce.
   */
  private lote: Array<() => void> | null = null;

  private aplicar(kind: OccWriteKind, path: string, data: Dados): void {
    if (this.lote === null) {
      const lote: Array<() => void> = [];
      this.lote = lote;
      queueMicrotask(() => {
        if (this.lote === lote) this.lote = null;
      });
    }
    const antes = this.docs.get(path);
    const versaoAntes = this.versoes.get(path);
    try {
      this.aplicarUma(kind, path, data);
    } catch (err) {
      for (const desfazer of this.lote.reverse()) desfazer();
      this.lote = null;
      throw err;
    }
    this.lote.push(() => {
      if (antes === undefined) this.docs.delete(path);
      else this.docs.set(path, antes);
      if (versaoAntes === undefined) this.versoes.delete(path);
      else this.versoes.set(path, versaoAntes);
    });
  }

  private aplicarUma(kind: OccWriteKind, path: string, data: Dados): void {
    const atual = this.docs.get(path);
    if (kind === 'set' && data[MESCLAR] === true) {
      const { [MESCLAR]: _marca, ...patch } = data;
      this.docs.set(path, { ...(atual ?? {}), ...structuredClone(patch) });
    } else if (kind === 'set') {
      this.docs.set(path, structuredClone(data));
    } else if (kind === 'create') {
      if (atual !== undefined) throw erroGrpc(6, `ALREADY_EXISTS: ${path}`);
      this.docs.set(path, structuredClone(data));
    } else if (kind === 'update') {
      if (atual === undefined) throw erroGrpc(5, `NOT_FOUND: ${path}`);
      this.docs.set(path, { ...atual, ...structuredClone(data) });
    } else if (kind === 'delete') {
      // Admin: deleting an absent doc (no precondition) succeeds.
      this.docs.delete(path);
    } else {
      throw new Error(`FirestoreOcc: a ${kind} write is not modelled`);
    }
    this.versoes.set(path, (this.versoes.get(path) ?? 0) + 1);
  }

  /** Write a doc behind the engine's back — no engine version bump (forces ALREADY_EXISTS). */
  porFora(path: string, dados: Dados): void {
    this.docs.set(path, structuredClone(dados));
  }

  /** Delete a doc behind the engine's back — no version bump (makes a later `update` fail). */
  apagarPorFora(path: string): void {
    this.docs.delete(path);
  }

  /** The direct children of a collection path, as committed. */
  filhos(colPath: string): Array<{ path: string; id: string; dados: Dados }> {
    const prefixo = `${colPath}/`;
    return [...this.docs.entries()]
      .filter(([p]) => p.startsWith(prefixo) && !p.slice(prefixo.length).includes('/'))
      .map(([p, d]) => ({ path: p, id: p.slice(prefixo.length), dados: structuredClone(d) }));
  }

  /** Seed a document as already committed. */
  semear(path: string, dados: Dados): void {
    this.docs.set(path, structuredClone(dados));
    this.versoes.set(path, (this.versoes.get(path) ?? 0) + 1);
  }

  /** The committed document, or `undefined`. */
  dados(path: string): Dados | undefined {
    const d = this.docs.get(path);
    return d === undefined ? undefined : structuredClone(d);
  }

  ref(path: string): RefFake {
    const id = path.slice(path.lastIndexOf('/') + 1);
    return {
      path,
      id,
      get: () => {
        const d = this.docs.get(path);
        const versao = this.versoes.get(path);
        return Promise.resolve({
          id,
          exists: d !== undefined,
          data: () => (d === undefined ? undefined : structuredClone(d)),
          get: (campo: string) => (d === undefined ? undefined : structuredClone(d[campo])),
          updateTime: versao === undefined ? undefined : Timestamp.fromMillis(versao),
        });
      },
      collection: (nome: string) => this.collection(`${path}/${nome}`),
      listCollections: () => {
        const prefixo = `${path}/`;
        const nomes = new Set<string>();
        for (const p of this.docs.keys()) {
          if (!p.startsWith(prefixo)) continue;
          const resto = p.slice(prefixo.length).split('/');
          // A direct subcollection doc is `<nome>/<id>` (or deeper below it).
          if (resto.length >= 2) nomes.add(resto[0]!);
        }
        return Promise.resolve([...nomes].map((nome) => this.collection(`${prefixo}${nome}`)));
      },
    };
  }

  collection(colPath: string): ColecaoFake {
    return {
      path: colPath,
      id: colPath.slice(colPath.lastIndexOf('/') + 1),
      doc: (id: string) => this.ref(`${colPath}/${id}`),
      get: () => {
        const docs = this.filhos(colPath).map(({ path, id, dados }) => ({
          id,
          ref: this.ref(path),
          exists: true as const,
          data: () => structuredClone(dados),
          get: (campo: string) => structuredClone(dados[campo]),
        }));
        return Promise.resolve({ docs, size: docs.length, empty: docs.length === 0 });
      },
    };
  }

  runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    return this.occ.runTransaction((tx) =>
      fn({
        get: tx.get,
        getAll: tx.getAll,
        set: (ref: RefFake, data: Dados, opts?: { merge?: boolean }) =>
          tx.set(ref, opts?.merge === true ? { ...data, [MESCLAR]: true } : data),
        create: (ref: RefFake, data: Dados) => tx.create(ref, data),
        update: (ref: RefFake, data: Dados) => tx.update(ref, data),
        delete: (ref: RefFake) => tx.delete(ref),
      }),
    );
  }

  /** This fake, typed as the Admin `Firestore` the code under test expects. */
  comoFirestore(): Firestore {
    return this as unknown as Firestore;
  }
}
