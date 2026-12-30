/**
 * A fake Admin-SDK Firestore, **for tests only**.
 *
 * ⚠️ Nothing under `lib/lojaIntegrada/**` outside a `*.test.ts` may import this
 * module (the `apps/shopee/lib/shopee/testing/fakeDb.ts` precedent). Shopee's
 * double is the model but cannot be imported: apps have no dependency edges
 * between them, and its header forbids non-test importers.
 *
 * It exists so the credential store, the park, the avisos and the expiry sweep
 * run through the **real** `escreverAviso` / `resolverAviso` rather than a mock
 * of them: the property under test is what lands in the document, and a mocked
 * writer cannot show that.
 *
 * ## Exactly what it supports — and it THROWS on anything else
 *
 *  - `doc.get()` → `{ exists, id, createTime, updateTime, readTime, data() }` — see "The
 *    stamps" below for `createTime`;
 *  - `doc.create(data)` — rejects gRPC 6 (ALREADY_EXISTS) on an existing doc;
 *  - `doc.update(patch)` — rejects gRPC 5 (NOT_FOUND) on a missing doc;
 *  - `doc.update(patch, { lastUpdateTime })` — rejects gRPC 9
 *    (FAILED_PRECONDITION) on a stale stamp AND on a missing doc. ⚠️ Not 5: the
 *    real SDK REPLACES its default `{ exists: true }` precondition with the
 *    stamp (`WriteBatch.update` in `@google-cloud/firestore`), so the server
 *    only ever sees an update-time precondition, and a document that is gone
 *    fails it;
 *  - `doc.delete()` — idempotent, like the real one; `doc.delete({ lastUpdateTime })` rejects 9
 *    on a stale stamp AND on a missing doc, as the update does (the stamp is the only
 *    precondition the server sees);
 *  - `doc.set(data, { merge: true })` — an upsert of FLAT fields (step 3: the
 *    shared notification store's `mark` is a merge-set). Exactly that option:
 *    any other option throws, and so does a nested map in the patch, whose
 *    field-by-field deep merge this fake does not model;
 *  - `doc.set(data)` with NO options — a whole-document overwrite, creating
 *    the document when absent (step 9: the import job's snapshot pages and
 *    detail docs, written at deterministic ids by their only writer, so a
 *    retried unit overwrites its own earlier attempt). Its payload meets the
 *    `create` refusals (`undefined`, and neither sentinel is modelled in it),
 *    and its log entry carries `sobrescrita: true`;
 *  - every write resolves `{ writeTime }`;
 *  - a LOST REPLY ({@link FakeDb.respostaPerdidaNaProximaEscrita}, step 9): the next guarded
 *    `update` on a path — alone, or inside a batch, whose WHOLE commit then lands (step 12) —
 *    LANDS and then rejects gRPC 9 — what the Admin SDK reports when a commit
 *    landed, its reply was lost (UNAVAILABLE), and the SDK's own retry of the same commit met the
 *    stamp of its own write. The caller sees a lost precondition for a write that is stored. Given
 *    an error, it rejects with THAT one instead: a commit that landed while the call surfaced a
 *    DEADLINE_EXCEEDED, or an UNAVAILABLE after the SDK's retries;
 *  - a ONE-SHOT read failure ({@link FakeDb.falharProximaLeitura}, step 9): the next `get()` on a
 *    path rejects, the one after it reads normally — a re-read that failed transiently once;
 *  - a hook BEFORE a query is answered ({@link FakeDb.antesDaProximaConsulta}, step 9): the
 *    one-shot window a concurrent writer lands in while a reader pages a collection;
 *  - a hook BEFORE a document read ({@link FakeDb.antesDaProximaLeitura}, step 11): the one-shot
 *    window a concurrent writer lands in between a write whose reply was lost and its re-read;
 *  - the `{ __increment: n }` sentinel ({@link increment}), APPLIED on write,
 *    because `escreverAviso` writes `deps.increment(1)`; the Admin SDK's OWN
 *    `FieldValue.increment(n)` is applied alike;
 *  - the `{ __arrayUnion: [...] }` sentinel ({@link arrayUnion}), APPLIED on
 *    `update` only (step 20: the freight `mapa` registration writes
 *    `deps.arrayUnion(row)`), with the server's semantics — the same as
 *    `apps/shopee/lib/shopee/testing/fakeDb.ts`: an absent, `null` or non-array
 *    field becomes the elements; an array keeps every stored element untouched
 *    and gains, in order, each element not structurally equal to one already
 *    there (same key SET in any order, same values; `1` ≠ `'1'`, `0` ≠ `null`).
 *    A `create` or a merge-`set` carrying it throws: neither is modelled. The
 *    write log keeps the sentinel itself, which a read-modify-write would not;
 *  - the Admin SDK's OWN `FieldValue.arrayUnion(...)` (step 9: the product import's photos run
 *    the shared uploader `putArquivoAdmin`, which unions a re-uploaded picture's `externalIds`
 *    with it), applied EXACTLY like the sentinel above — the same refusals, the same semantics —
 *    read off the transform's public `elements` array. Only an array union: every other SDK
 *    `FieldValue` is left as it was before (no write of this app hands one to this fake);
 *  - `collection().where(campo, '==', valor)`, `where(campo, '<', valor)` (step
 *    3: the shared sweep's lane query), `where(campo, 'in', [...])` (step 5: the
 *    link-doc lookup over every stored form of the conta ref),
 *    `where(campo, 'array-contains', valor)` (step 12, PR 12-h: the manual stock push's children
 *    that name the conta — a stored ARRAY holding an element `===` the value; a missing field, a
 *    non-array or an array of other values never matches; the value must be a string or a
 *    number, anything else throws), `orderBy`,
 *    `limit`, `startAfter(doc)` and `get()` → `{ docs, empty, size, readTime }`
 *    — see "Queries" below. Each result doc carries its `ref`, whose
 *    `parent.parent` is the owning document (`ref.parent.parent.id`);
 *  - `select(...campos)` (step 9: the create-time SKU probe projects `sku`): the matching
 *    documents with ONLY those fields in their `data()` — a document lacking every one of them is
 *    still returned, with an empty `data()`, as the server's projection does (it filters nothing);
 *  - `orderBy(FieldPath.documentId())` and, on a query ordered by it ALONE,
 *    `startAfter('<a plain document id>')` (step 9: the product import's report
 *    pages its job's items in document-key order) — see "Queries" below;
 *  - `collection().doc()` with NO id (step 9: the import job's auto id): a fresh
 *    id from a per-fake counter, 20 letters and digits like the SDK's;
 *  - `collectionGroup(id)` (step 5: the link docs under every produto): the
 *    same query builder over every stored document whose LAST collection
 *    segment is `id`, at any depth;
 *  - `batch()` (step 5: the pedido and its pagamentos in ONE commit) — see
 *    "The batch" below;
 *  - `getAll(...refs)` and `getAll(...refs, { fieldMask })` (step 12: the stock send run reads
 *    its produto masked to four fields, and a kit's component records by id, in one call each):
 *    one snapshot per ref, in order — `exists`, `id`, `ref`, the stamps and `data()` — each path
 *    recorded in {@link FakeDb.leituras} as a `get()` is. The mask keeps only the listed TOP-LEVEL
 *    fields a document HAS (an absent document stays absent). A trailing option other than exactly
 *    `{ fieldMask: [non-empty field names without a dot] }`, an empty call, and a value that is not
 *    a document reference (no `path`) all throw.
 *
 * Everything else — a `set` with any other option, any other operator, a dotted update key, an
 * `undefined` value, a precondition that is not a stamp, an `orderBy` over a
 * value that is not null/boolean/number/string, an `orderBy` over a `FieldPath`
 * other than the document key, a `startAfter` VALUE on any other ordering —
 * throws. That is the Shopee
 * step-8 lesson: a double that silently answers "matches nothing" or "wrote it"
 * for a call it does not model lets every suite read green. The only atomic
 * multi-document write modelled is the batch below; the multi-document
 * read-and-write API is not, and this app never names it.
 *
 * ## The batch — all or nothing, each write under its own precondition
 *
 * `batch()` returns `{ create, update, set, delete, commit }` (step 12: the stock reconcile writes
 * the kits map whole and sweeps it inside batches that carry the run document's precondition):
 *
 *  - `create(ref, data)` and `update(ref, patch, { lastUpdateTime }?)` validate
 *    their payload when CALLED, as the SDK does (the same refusals as the
 *    single-document writes), and queue the write; so does `set(ref, data)` — with NO
 *    options, the whole-document overwrite (the `create` refusals), or with exactly
 *    `{ merge: true }`, the single-document merge-`set` (its refusals too) — and
 *    `delete(ref)`, with no precondition only. Two writes on one path in
 *    one batch, a write after `commit` and an EMPTY commit throw: none is
 *    modelled;
 *  - `commit()` first runs, in queue order, each path's injected failure and
 *    its {@link FakeDb.antesDaProximaEscrita} hook — the concurrent writer lands
 *    there — and THEN checks every write against the store as it now stands: a
 *    `create` on an existing doc rejects gRPC 6, an `update` under
 *    `lastUpdateTime` on a stale OR missing doc rejects 9 (the stamp replaces
 *    the `exists` check, as for a single update), a plain `update` on a missing
 *    doc rejects 5; a `set` and a `delete` meet no check. The FIRST failure rejects the commit and
 *    NOTHING is applied;
 *  - otherwise every write applies under ONE commit stamp (a commit's writes
 *    share its time), each logged with the batch's number in `lote`.
 *
 * ⚠️ One divergence, on the safe side: a write that changes nothing still takes
 * the new stamp here. Code that relied on a stamp NOT moving would therefore
 * fail against this fake, never pass by accident; the emulator suite
 * (`pedidos/importarPedido.firestore.test.ts`) pins what the server does.
 *
 * ## Queries — the server's semantics, not a convenient approximation
 *
 *  - **Immutable**: every builder method returns a NEW query; the one it was
 *    called on is unchanged, like a real `Query`.
 *  - **`<` compares within ONE type**: a number bound matches only stored
 *    numbers below it, a string bound only stored strings — a `null` or a
 *    missing field never matches, as on the server. A bound of any other type
 *    throws.
 *  - **`orderBy` filters for existence**: a document LACKING the field is
 *    dropped (a `null` value is kept). Values order by type first — null,
 *    boolean, number, string — then by value; ties break on the document id in
 *    the direction of the LAST `orderBy` (ascending with none).
 *  - **`startAfter(snapshot)` seeks by the snapshot's VALUES** (its `orderBy`
 *    fields, then its id), captured when it is called — never by looking the id
 *    up in the new result. So a cursor document that has since stopped matching
 *    (a resolved aviso, a deleted row) pages on exactly as it does in
 *    production. A snapshot missing an `orderBy` field, and an `orderBy` after
 *    a cursor, throw, as the SDK does.
 *  - **`orderBy(FieldPath.documentId())` orders by the document KEY** (the id in
 *    a collection, the full path in a group — compared SEGMENT BY SEGMENT, as the
 *    server does, never as raw text: `produtos/p/…` before `produtos/p-1/…`), never
 *    filters for existence, and a query ordered by it alone takes
 *    `startAfter('<id>')`: a plain id on a collection, a FULL document path on a
 *    group (step 12, the stock reconcile's key walk), seeking past it whether or
 *    not a document there exists. On a collection a value with a `/` or an empty
 *    one throws, on a group anything but an even, non-empty-segment path, and a
 *    value cursor on any other ordering throws, as the SDK does; a SNAPSHOT
 *    cursor on a group query throws too (it would seek by its leaf id).
 *
 * ## Read times
 *
 * Every snapshot carries `readTime` = the latest stamp issued so far. A read at
 * that time sees every write stamped `<=` it, and any later write takes a
 * strictly greater stamp — the server's guarantee, and what lets an ABSENCE be
 * ordered against a later commit.
 *
 * ## The stamps
 *
 * {@link CarimboFake} is `Timestamp`-shaped — `seconds`, `nanoseconds`,
 * `isEqual`, `toMillis` — and every write takes the next one from ONE global
 * clock that advances by a single MICROSECOND. So stamps rise strictly per
 * document (and across documents), and two consecutive commits share the same
 * millisecond: a guard that compared `toMillis()` instead of µs would see them
 * as equal, which is exactly the bug the µs clock exists to avoid.
 *
 * ⚠️ An object, not a number: two reads of one real `Timestamp` are two
 * instances, so `a.updateTime === b.updateTime` is false for equal real stamps.
 * The precondition here compares through `isEqual`, never by reference. Its
 * `valueOf()` is the SDK's ordering text byte for byte — `<seconds - MIN_SECONDS>`
 * padded to 12, a dot, the nanoseconds padded to 9 — so a fake stamp orders
 * against a real `Timestamp` as two real ones do (`fakeDb.test.ts` pins both).
 *
 * Every snapshot of an existing document — `get()`, a query's docs — also carries
 * `createTime`, as the server keeps it (step 9: a retried import unit recognises
 * the links its own job created): the stamp of the write that brought the
 * document into being (a `create`, a `set` or merge-`set` on an absent path, a
 * batch `create`, a `seed` of a new path), KEPT by every later write to it
 * (updates, both `set`s, a re-`seed`), and new again only after a delete. An
 * absent document has none.
 *
 * ## Interleavings
 *
 * {@link FakeDb.antesDaProximaEscrita} runs a callback right before the next
 * write on a path is applied — after the caller's read, before its write — which
 * is exactly the window a concurrent writer lands in. The intercepted write then
 * meets the state that callback left behind, precondition included.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

export type DocData = Record<string, unknown>;

/** A `Timestamp`-shaped commit stamp. */
export interface CarimboFake {
  readonly seconds: number;
  readonly nanoseconds: number;
  isEqual(outro: unknown): boolean;
  toMillis(): number;
  /** The SDK's ordering text, byte for byte (header, "The stamps"). */
  valueOf(): string;
}

/** The first stamp's epoch, in µs: 2027-01-15T08:00:00Z. */
const INICIO_US = 1_800_000_000_000_000;

/** The SDK's `MIN_SECONDS` (0001-01-01T00:00:00Z), which its `valueOf()` offsets seconds by. */
const MIN_SECONDS_DO_SDK = -62_135_596_800;

function carimbo(us: number): CarimboFake {
  const seconds = Math.floor(us / 1_000_000);
  const nanoseconds = (us % 1_000_000) * 1000;
  return {
    seconds,
    nanoseconds,
    isEqual: (outro: unknown) =>
      ehCarimbo(outro) && outro.seconds === seconds && outro.nanoseconds === nanoseconds,
    toMillis: () => seconds * 1000 + Math.floor(nanoseconds / 1_000_000),
    valueOf: () =>
      `${String(seconds - MIN_SECONDS_DO_SDK).padStart(12, '0')}.${String(nanoseconds).padStart(9, '0')}`,
  };
}

function ehCarimbo(v: unknown): v is CarimboFake {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { seconds?: unknown }).seconds === 'number' &&
    typeof (v as { nanoseconds?: unknown }).nanoseconds === 'number'
  );
}

/** An Admin-SDK-shaped failure: a plain `Error` carrying a numeric gRPC `code`. */
export function grpc(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** The increment sentinel this fake applies — pass it as `deps.increment`. */
export function increment(by: number): unknown {
  return { __increment: by };
}

/**
 * What an increment adds — this fake's sentinel, or the Admin SDK's own `FieldValue.increment(n)`,
 * whose transform carries it on a public `operand` — or `null` for anything else.
 */
function valorDoIncremento(v: unknown): number | null {
  if (typeof v !== 'object' || v === null) return null;
  const nosso = (v as { __increment?: unknown }).__increment;
  if (typeof nosso === 'number') return nosso;
  if (typeof FieldValue === 'function' && v instanceof FieldValue) {
    const doSdk = (v as unknown as { operand?: unknown }).operand;
    return typeof doSdk === 'number' ? doSdk : null;
  }
  return null;
}

function ehIncremento(v: unknown): boolean {
  return valorDoIncremento(v) !== null;
}

/** The array-union sentinel this fake applies — pass it as `deps.arrayUnion`. */
export function arrayUnion(...elementos: unknown[]): unknown {
  return { __arrayUnion: elementos };
}

/**
 * The elements of an array union — this fake's sentinel, or the Admin SDK's own
 * `FieldValue.arrayUnion(...)`, whose transform carries them on a public `elements` array — or
 * `null` for anything else, an SDK `FieldValue` that is NOT an array union included (header).
 */
function elementosDaUniao(v: unknown): readonly unknown[] | null {
  if (typeof v !== 'object' || v === null) return null;
  const nossos = (v as { __arrayUnion?: unknown }).__arrayUnion;
  if (Array.isArray(nossos)) return nossos;
  // A suite that mocks `firebase-admin/firestore` may hand this module a `FieldValue` that is a plain
  // object (the route suites stub only `increment`): no SDK value can reach the fake there.
  if (typeof FieldValue === 'function' && v instanceof FieldValue) {
    const doSdk = (v as unknown as { elements?: unknown }).elements;
    return Array.isArray(doSdk) ? doSdk : null;
  }
  return null;
}

function ehUniao(v: unknown): boolean {
  return elementosDaUniao(v) !== null;
}

/**
 * Structural equality, the union's dedup key: the same primitive (`null` only to `null`), arrays
 * of the same length element by element, and plain objects with the same key SET (any order) and
 * equal values. Distinct: a number and its string (`1` ≠ `'1'`), `0` and `null`, arrays of
 * another length.
 *
 * This is the test double's emulation of the server's `arrayUnion` value equality, not a sameness
 * decision in product code, and it owns its own copy on purpose: a shared deep-equality helper
 * answers its callers' question, which may not be Firestore's. Its scope is pinned both ways in
 * `fakeDb.test.ts` ("an array keeps every stored element untouched…": the EQUAL pairs and the
 * NEAR-MISSES), and `frete/mapaFrete.firestore.test.ts` feeds one union to the emulator and to
 * this fake and expects the same array from both.
 */
function mesmoValorArmazenado(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => mesmoValorArmazenado(x, b[i]));
  }
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  const ca = a as DocData;
  const cb = b as DocData;
  const ka = Object.keys(ca);
  if (ka.length !== Object.keys(cb).length) return false;
  return ka.every((k) => Object.hasOwn(cb, k) && mesmoValorArmazenado(ca[k], cb[k]));
}

/** The server's `arrayUnion`: keep the stored array, append each element not already in it. */
function unir(armazenado: unknown, elementos: readonly unknown[]): unknown[] {
  const saida = Array.isArray(armazenado) ? [...(armazenado as unknown[])] : [];
  for (const elemento of elementos) {
    if (!saida.some((existente) => mesmoValorArmazenado(existente, elemento))) {
      saida.push(structuredClone(elemento));
    }
  }
  return saida;
}

/** The real SDK refuses `undefined` anywhere in a payload; so does this. */
function recusarIndefinido(valor: unknown, caminho: string): void {
  if (valor === undefined) {
    throw new Error(`FakeDb: valor undefined em ${caminho} — o Admin SDK recusa`);
  }
  if (typeof valor === 'object' && valor !== null && !Array.isArray(valor)) {
    for (const [k, v] of Object.entries(valor as DocData)) recusarIndefinido(v, `${caminho}.${k}`);
  }
}

interface Stored {
  data: DocData;
  updateTime: CarimboFake;
  /** The stamp of the write that created the document; kept by every later write (header). */
  createTime: CarimboFake;
}

/** The operators this fake models (module header). */
type OperadorFake = '==' | '<' | 'in' | 'array-contains';

/** The SDK's cap on an `in` filter's values. */
const MAX_VALORES_IN = 30;

interface Filtro {
  campo: string;
  op: OperadorFake;
  valor: unknown;
}

/** Whether a stored value satisfies one filter, with the server's semantics (module header). */
function satisfaz(armazenado: unknown, f: Filtro): boolean {
  if (f.op === '==') return armazenado === f.valor;
  // `in`: equality with ANY of the values (`===`), so a missing field never matches.
  if (f.op === 'in') return (f.valor as readonly unknown[]).some((v) => armazenado === v);
  // `array-contains`: a stored ARRAY with an element strictly equal to the value; anything else none.
  if (f.op === 'array-contains') return Array.isArray(armazenado) && armazenado.includes(f.valor);
  // `<`: same type only — a null, a missing field or another type never matches.
  if (typeof f.valor === 'number') return typeof armazenado === 'number' && armazenado < f.valor;
  return typeof armazenado === 'string' && armazenado < (f.valor as string);
}

interface Ordem {
  campo: string;
  direcao: 'asc' | 'desc';
  /** `orderBy(FieldPath.documentId())`: the document KEY, never a stored field. */
  chave?: true;
}

/** How a key ordering is recorded in {@link ConsultaFake.ordens}: the SDK's own name for it. */
const CAMPO_DA_CHAVE = '__name__';

/**
 * Whether `campo` is the SDK's "the document key": a `FieldPath` (an object with `isEqual`) whose
 * formatted name is `__name__` — exactly what `FieldPath.documentId()` is, and what the SDK itself
 * treats as equal to it. Read by shape, never by importing the class: several route suites mock the
 * SDK's Firestore module, and this fake must not depend on what they keep.
 */
function ehChaveDoDocumento(campo: unknown): boolean {
  return (
    typeof campo === 'object' &&
    campo !== null &&
    typeof (campo as { isEqual?: unknown }).isEqual === 'function' &&
    String(campo) === CAMPO_DA_CHAVE
  );
}

/** One write, as {@link FakeDb.escritas} records it. */
export interface EscritaFake {
  /** `set` is the merge form (`set(data, { merge: true })`) or, with `sobrescrita`, the overwrite. */
  readonly verbo: 'create' | 'update' | 'delete' | 'set';
  readonly caminho: string;
  /** The payload as handed over (`null` for a delete). */
  readonly dados: DocData | null;
  readonly writeTime: CarimboFake;
  /** The batch it landed in (1, 2, … per fake); absent on a single-document write. */
  readonly lote?: number;
  /** A plain `set(data)`: the whole document replaced. Absent on every other write. */
  readonly sobrescrita?: true;
}

/** One query, as {@link FakeDb.consultas} records it. */
export interface ConsultaFake {
  /** The collection path — or, for a group query, the collection id. */
  readonly colecao: string;
  /** A `collectionGroup()` query. */
  readonly grupo?: true;
  readonly filtros: readonly [string, OperadorFake, unknown][];
  readonly ordens: readonly [string, 'asc' | 'desc'][];
  readonly limite: number | null;
  readonly apos: string | null;
  /** The `select()` projection, when the query has one. */
  readonly selecao?: readonly string[];
}

/**
 * Firestore's cross-type order, for the types this fake models: null, then
 * booleans, then numbers, then strings. Anything else throws.
 */
function rankDoTipo(v: unknown, campo: string): number {
  if (v === null) return 0;
  if (typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'string') return 3;
  throw new Error(`FakeDb: orderBy('${campo}') sobre um valor ${typeof v} não é modelado`);
}

function compararValores(a: unknown, b: unknown, campo: string): number {
  const ra = rankDoTipo(a, campo);
  const rb = rankDoTipo(b, campo);
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (a === b) return 0;
  return (a as boolean | number | string) < (b as boolean | number | string) ? -1 : 1;
}

/**
 * Two document keys, in KEY order: segment by segment, as the server orders a key (a collection
 * query's keys are single ids, so this is a plain comparison there). A group query's keys are full
 * paths, and a raw text comparison would put `produtos/p-1/…` before `produtos/p/…` (`-` sorts
 * before `/`), while the server compares `p` with `p-1` first and puts `p` before it (step 12).
 */
function compararIds(a: string, b: string): number {
  const sa = a.split('/');
  const sb = b.split('/');
  for (let i = 0; i < Math.min(sa.length, sb.length); i += 1) {
    const x = sa[i] ?? '';
    const y = sb[i] ?? '';
    if (x !== y) return x < y ? -1 : 1;
  }
  return sa.length - sb.length;
}

/** A row as the ordering sees it: an id and the values of its fields. */
interface Posicao {
  readonly id: string;
  readonly data: DocData;
}

/**
 * The server's total order: each `orderBy` field, then the document id in the
 * direction of the LAST `orderBy` (ascending when there is none).
 */
function compararPosicoes(a: Posicao, b: Posicao, ordens: readonly Ordem[]): number {
  for (const { campo, direcao, chave } of ordens) {
    const c =
      chave === true
        ? compararIds(a.id, b.id)
        : compararValores(a.data[campo], b.data[campo], campo);
    if (c !== 0) return direcao === 'desc' ? -c : c;
  }
  const c = compararIds(a.id, b.id);
  return (ordens.at(-1)?.direcao ?? 'asc') === 'desc' ? -c : c;
}

/**
 * A `startAfter` cursor: the snapshot's id and values, frozen when it was given. `caminho`: a
 * value cursor holding a FULL document path, on a group query ordered by the key alone (step 12).
 */
interface Cursor {
  readonly id: string;
  readonly data: DocData;
  readonly caminho?: true;
}

/** A full document path: an even number of non-empty segments, no leading or trailing slash. */
function ehCaminhoDeDocumento(v: string): boolean {
  const segmentos = v.split('/');
  return segmentos.length >= 2 && segmentos.length % 2 === 0 && segmentos.every((x) => x !== '');
}

/** Everything a query carries. Never mutated: each builder call copies it. */
interface EstadoConsulta {
  readonly filtros: readonly Filtro[];
  readonly ordens: readonly Ordem[];
  readonly limite: number | null;
  readonly apos: Cursor | null;
  /** The `select()` projection; `null` = every field. */
  readonly selecao: readonly string[] | null;
}

/** A write's precondition, as the single-document `update` and the batch take it. */
interface PrecondicaoFake {
  readonly lastUpdateTime?: unknown;
}

/**
 * A single delete's precondition: none, or exactly `{ lastUpdateTime }` (module header); any other
 * shape is not modelled and throws before anything is written.
 */
function carimboDaPrecondicaoDeRemocao(precondicao: unknown): unknown {
  if (precondicao === undefined) return undefined;
  if (
    typeof precondicao === 'object' &&
    precondicao !== null &&
    Object.keys(precondicao).length === 1 &&
    'lastUpdateTime' in precondicao &&
    precondicao.lastUpdateTime !== undefined
  ) {
    return precondicao.lastUpdateTime;
  }
  throw new Error('FakeDb: delete com precondição não é modelado');
}

/** The refusals a `create` payload meets when it is handed over (module header). */
function validarCriacao(caminho: string, data: DocData): void {
  recusarIndefinido(data, caminho);
  if (Object.values(data).some(ehIncremento)) {
    throw new Error('FakeDb: increment em create — use um número');
  }
  if (Object.values(data).some(ehUniao)) {
    throw new Error('FakeDb: arrayUnion em create não é modelado — use uma lista');
  }
}

/** Exactly `{ merge: true }`, the one `set` option modelled. */
function ehOpcaoMerge(opcoes: unknown): boolean {
  const chaves = typeof opcoes === 'object' && opcoes !== null ? Object.keys(opcoes) : [];
  return (
    chaves.length === 1 && chaves[0] === 'merge' && (opcoes as { merge: unknown }).merge === true
  );
}

/** The refusals a merge-`set` payload meets when handed over, alone or in a batch. */
function validarMerge(caminho: string, data: DocData): void {
  recusarIndefinido(data, caminho);
  for (const [chave, valor] of Object.entries(data)) {
    if (chave.includes('.')) {
      throw new Error(`FakeDb: chave com ponto em set merge ('${chave}') não é modelada`);
    }
    // A merge-set UPSERTS: on a removed document it would resurrect it. Nothing in
    // this app unions through one, so refuse rather than model it.
    if (ehUniao(valor)) {
      throw new Error(`FakeDb: arrayUnion em set merge ('${chave}') não é modelado`);
    }
    // A merge-set deep-merges maps field by field; `aplicar` replaces the
    // top-level key. Refuse rather than diverge. A `Date` (a TTL stamp) is a leaf.
    if (
      typeof valor === 'object' &&
      valor !== null &&
      !Array.isArray(valor) &&
      !(valor instanceof Date) &&
      !ehIncremento(valor)
    ) {
      throw new Error(`FakeDb: mapa aninhado em set merge ('${chave}') não é modelado`);
    }
  }
}

/** The refusals an `update` patch and its precondition meet when handed over. */
function validarAtualizacao(caminho: string, patch: DocData, precondicao?: PrecondicaoFake): void {
  recusarIndefinido(patch, caminho);
  for (const [chave, valor] of Object.entries(patch)) {
    // The real SDK refuses `undefined` inside the union's elements too.
    elementosDaUniao(valor)?.forEach((e, i) => {
      recusarIndefinido(e, `${caminho}.${chave}[${String(i)}]`);
    });
  }
  if (Object.keys(patch).length === 0) throw new Error('FakeDb: update vazio');
  for (const chave of Object.keys(patch)) {
    if (chave.includes('.')) {
      throw new Error(`FakeDb: chave com ponto em update ('${chave}') não é modelada`);
    }
  }
  if (precondicao !== undefined) {
    const chaves = Object.keys(precondicao);
    if (chaves.length !== 1 || chaves[0] !== 'lastUpdateTime') {
      throw new Error(`FakeDb: precondição não modelada: ${chaves.join(', ')}`);
    }
    if (!ehCarimbo(precondicao.lastUpdateTime)) {
      throw new Error('FakeDb: lastUpdateTime precisa ser um carimbo (Timestamp)');
    }
  }
}

/**
 * Why an `update` cannot land on the stored state, or `null`: a stamp that is
 * stale or names a document that is gone is 9 (never 5 — the stamp replaces
 * the SDK's `exists` check), a plain update of a missing document is 5.
 */
function recusaDeAtualizacao(
  atual: Stored | undefined,
  precondicao: PrecondicaoFake | undefined,
): Error | null {
  if (precondicao?.lastUpdateTime !== undefined) {
    if (atual === undefined || !atual.updateTime.isEqual(precondicao.lastUpdateTime)) {
      return grpc(9, 'FAILED_PRECONDITION');
    }
  }
  if (atual === undefined) return grpc(5, 'NOT_FOUND');
  return null;
}

/** One queued write of a batch. */
type EscritaDoLote =
  | { readonly verbo: 'create'; readonly caminho: string; readonly dados: DocData }
  | {
      readonly verbo: 'update';
      readonly caminho: string;
      readonly dados: DocData;
      readonly precondicao: PrecondicaoFake | undefined;
    }
  /** `set(ref, data)` with NO options: the whole document replaced, created when absent. */
  | { readonly verbo: 'set'; readonly caminho: string; readonly dados: DocData }
  /** `set(ref, data, { merge: true })`: the flat fields upserted, the others kept. */
  | { readonly verbo: 'merge'; readonly caminho: string; readonly dados: DocData }
  /** `delete(ref)` with no precondition: idempotent, like the single-document one. */
  | { readonly verbo: 'delete'; readonly caminho: string };

/** A document ref's path, as the batch reads it off the ref it is handed. */
function caminhoDoRef(ref: unknown): string {
  const caminho = (ref as { path?: unknown } | null)?.path;
  if (typeof caminho !== 'string' || caminho === '') {
    throw new Error('FakeDb: o lote só aceita uma referência de documento deste fake');
  }
  return caminho;
}

/** `ref.parent` (the collection) and `ref.parent.parent` (its owning doc, or `null` at the root). */
function paiDoCaminho(caminho: string): {
  readonly id: string;
  readonly path: string;
  readonly parent: { readonly id: string; readonly path: string } | null;
} {
  const segmentos = caminho.split('/');
  const colecao = segmentos.slice(0, -1);
  const dono = segmentos.slice(0, -2);
  return {
    id: colecao.at(-1) ?? '',
    path: colecao.join('/'),
    parent: dono.length === 0 ? null : { id: dono.at(-1) ?? '', path: dono.join('/') },
  };
}

export class FakeDb {
  private readonly store = new Map<string, Stored>();
  private relogioUs = INICIO_US;
  private readonly ganchos = new Map<string, (() => Promise<void> | void)[]>();
  private readonly falhasDeLeitura = new Map<string, Error>();
  private readonly falhasDeEscrita = new Map<string, Error>();
  private readonly falhasDeConsulta = new Map<string, Error>();
  private readonly respostasPerdidas = new Map<string, Error>();
  private readonly falhasDeLeituraUnicas = new Map<string, Error[]>();
  private readonly ganchosDeConsulta = new Map<string, (() => Promise<void> | void)[]>();
  private readonly ganchosDeLeitura = new Map<string, (() => Promise<void> | void)[]>();
  private lotes = 0;
  private idsAutomaticos = 0;

  /** Every write that LANDED, in order. A refused write is not here. */
  readonly escritas: EscritaFake[] = [];
  /** Every document path read with `get()`, in order. */
  readonly leituras: string[] = [];
  /** Every query, whole, in order. */
  readonly consultas: ConsultaFake[] = [];

  /** Store a document without logging a write (fixtures). Takes a stamp. */
  seed(caminho: string, data: DocData): CarimboFake {
    recusarIndefinido(data, caminho);
    const updateTime = this.proximoCarimbo();
    this.guardar(caminho, structuredClone(data), updateTime);
    return updateTime;
  }

  /** Store `data` at `caminho` under `updateTime`, keeping a stored `createTime` (module header). */
  private guardar(caminho: string, data: DocData, updateTime: CarimboFake): void {
    const createTime = this.store.get(caminho)?.createTime ?? updateTime;
    this.store.set(caminho, { data, updateTime, createTime });
  }

  /** The stored document, or `undefined`. A copy: mutating it changes nothing. */
  ler(caminho: string): DocData | undefined {
    const atual = this.store.get(caminho);
    return atual === undefined ? undefined : structuredClone(atual.data);
  }

  /** The stored document's commit stamp, or `undefined` when absent. */
  carimboDe(caminho: string): CarimboFake | undefined {
    return this.store.get(caminho)?.updateTime;
  }

  /** The path of every stored document, in insertion order. */
  caminhos(): string[] {
    return [...this.store.keys()];
  }

  /** Document ids directly under a collection path, in insertion order. */
  idsEm(colecao: string): string[] {
    const prefixo = `${colecao}/`;
    return this.caminhos()
      .filter((p) => p.startsWith(prefixo) && !p.slice(prefixo.length).includes('/'))
      .map((p) => p.slice(prefixo.length));
  }

  /** Writes that landed on one path, in order. */
  escritasEm(caminho: string): EscritaFake[] {
    return this.escritas.filter((e) => e.caminho === caminho);
  }

  /**
   * Run `fn` right before the NEXT write on `caminho` is applied (one-shot;
   * queue several to intercept several writes). `fn` may write through this
   * same fake — its writes are not intercepted by the hook that is running.
   */
  antesDaProximaEscrita(caminho: string, fn: () => Promise<void> | void): void {
    this.ganchos.set(caminho, [...(this.ganchos.get(caminho) ?? []), fn]);
  }

  /** Every `get()` on `caminho` rejects with `err` until cleared with `null`. */
  falharLeitura(caminho: string, err: Error | null): void {
    if (err === null) this.falhasDeLeitura.delete(caminho);
    else this.falhasDeLeitura.set(caminho, err);
  }

  /** The NEXT `get()` on `caminho` rejects with `err` (one-shot; queue several to fail several). */
  falharProximaLeitura(caminho: string, err: Error): void {
    this.falhasDeLeituraUnicas.set(caminho, [
      ...(this.falhasDeLeituraUnicas.get(caminho) ?? []),
      err,
    ]);
  }

  /**
   * Run `fn` right before the NEXT query on `colecao` is answered (one-shot; queue several to
   * intercept several): the window a concurrent writer lands in while a reader pages a collection.
   * `fn` may write through this same fake.
   */
  antesDaProximaConsulta(colecao: string, fn: () => Promise<void> | void): void {
    this.ganchosDeConsulta.set(colecao, [...(this.ganchosDeConsulta.get(colecao) ?? []), fn]);
  }

  /**
   * Run `fn` right before the NEXT `get()` on `caminho` reads (one-shot; queue several to
   * intercept several reads). `fn` may write and read through this same fake.
   */
  antesDaProximaLeitura(caminho: string, fn: () => Promise<void> | void): void {
    this.ganchosDeLeitura.set(caminho, [...(this.ganchosDeLeitura.get(caminho) ?? []), fn]);
  }

  /** Every query on `colecao` rejects with `err` until cleared with `null`. */
  falharConsulta(colecao: string, err: Error | null): void {
    if (err === null) this.falhasDeConsulta.delete(colecao);
    else this.falhasDeConsulta.set(colecao, err);
  }

  /** Every write on `caminho` rejects with `err` until cleared with `null`. */
  falharEscrita(caminho: string, err: Error | null): void {
    if (err === null) this.falhasDeEscrita.delete(caminho);
    else this.falhasDeEscrita.set(caminho, err);
  }

  /**
   * The NEXT guarded `update` on `caminho` (one with a `lastUpdateTime`) lands, and then rejects
   * gRPC 9 (one-shot; module header, "a LOST REPLY"): the SDK retried a commit whose reply was lost,
   * and the retry met its own write's stamp. With `erro`, it rejects with that error instead (a
   * DEADLINE_EXCEEDED surfaced for a commit that landed). Any other write on the path is not
   * affected.
   */
  respostaPerdidaNaProximaEscrita(
    caminho: string,
    erro: Error = grpc(9, 'FAILED_PRECONDITION'),
  ): void {
    this.respostasPerdidas.set(caminho, erro);
  }

  private proximoCarimbo(): CarimboFake {
    this.relogioUs += 1;
    return carimbo(this.relogioUs);
  }

  /** A snapshot's `readTime`: the latest stamp issued; every later write is greater. */
  private carimboDeLeitura(): CarimboFake {
    return carimbo(this.relogioUs);
  }

  private async antesDeEscrever(caminho: string): Promise<void> {
    const falha = this.falhasDeEscrita.get(caminho);
    if (falha) throw falha;
    const fila = this.ganchos.get(caminho);
    const gancho = fila?.shift();
    if (fila !== undefined && fila.length === 0) this.ganchos.delete(caminho);
    if (gancho !== undefined) await gancho();
  }

  private registrar(
    verbo: EscritaFake['verbo'],
    caminho: string,
    dados: DocData | null,
    noLote?: { readonly writeTime: CarimboFake; readonly lote: number },
    sobrescrita?: true,
  ): CarimboFake {
    const writeTime = noLote?.writeTime ?? this.proximoCarimbo();
    this.escritas.push({
      verbo,
      caminho,
      dados: dados === null ? null : structuredClone(dados),
      writeTime,
      ...(noLote === undefined ? {} : { lote: noLote.lote }),
      ...(sobrescrita === undefined ? {} : { sobrescrita }),
    });
    return writeTime;
  }

  private aplicar(anterior: DocData | undefined, patch: DocData): DocData {
    const saida: DocData = structuredClone(anterior ?? {});
    for (const [chave, valor] of Object.entries(patch)) {
      const uniao = elementosDaUniao(valor);
      const soma = valorDoIncremento(valor);
      if (soma !== null) {
        const atual = saida[chave];
        saida[chave] = (typeof atual === 'number' ? atual : 0) + soma;
      } else if (uniao !== null) {
        saida[chave] = unir(saida[chave], uniao);
      } else {
        saida[chave] = structuredClone(valor);
      }
    }
    return saida;
  }

  private docRef(caminho: string, id: string) {
    const ler = () => {
      this.leituras.push(caminho);
      const falha = this.falhasDeLeitura.get(caminho);
      if (falha) return Promise.reject(falha);
      const unica = this.falhasDeLeituraUnicas.get(caminho)?.shift();
      if (this.falhasDeLeituraUnicas.get(caminho)?.length === 0) {
        this.falhasDeLeituraUnicas.delete(caminho);
      }
      if (unica !== undefined) return Promise.reject(unica);
      const atual = this.store.get(caminho);
      const dados = atual === undefined ? undefined : structuredClone(atual.data);
      return Promise.resolve({
        id,
        exists: atual !== undefined,
        createTime: atual?.createTime,
        updateTime: atual?.updateTime,
        readTime: this.carimboDeLeitura(),
        data: () => dados,
      });
    };
    return {
      id,
      path: caminho,
      parent: paiDoCaminho(caminho),
      get: () => {
        const fila = this.ganchosDeLeitura.get(caminho);
        const gancho = fila?.shift();
        if (fila !== undefined && fila.length === 0) this.ganchosDeLeitura.delete(caminho);
        if (gancho === undefined) return ler();
        return Promise.resolve(gancho()).then(ler);
      },
      create: async (data: DocData) => {
        recusarIndefinido(data, caminho);
        await this.antesDeEscrever(caminho);
        if (this.store.has(caminho)) throw grpc(6, 'ALREADY_EXISTS');
        validarCriacao(caminho, data);
        const writeTime = this.registrar('create', caminho, data);
        this.guardar(caminho, structuredClone(data), writeTime);
        return { writeTime };
      },
      update: async (patch: DocData, precondicao?: PrecondicaoFake) => {
        validarAtualizacao(caminho, patch, precondicao);
        await this.antesDeEscrever(caminho);
        const atual = this.store.get(caminho);
        // The stamp REPLACES the SDK's `exists` precondition, so a missing
        // document fails the stamp: 9, never 5 (module header).
        const recusa = recusaDeAtualizacao(atual, precondicao);
        if (recusa !== null || atual === undefined) throw recusa ?? grpc(5, 'NOT_FOUND');
        const writeTime = this.registrar('update', caminho, patch);
        this.guardar(caminho, this.aplicar(atual.data, patch), writeTime);
        const perdida = this.respostasPerdidas.get(caminho);
        if (precondicao?.lastUpdateTime !== undefined && perdida !== undefined) {
          this.respostasPerdidas.delete(caminho);
          // Stored, and the SDK's retry of the same commit met its own stamp (module header) — or
          // the call surfaced another error for a commit that landed all the same.
          throw perdida;
        }
        return { writeTime };
      },
      delete: async (precondicao?: unknown) => {
        const carimbo = carimboDaPrecondicaoDeRemocao(precondicao);
        await this.antesDeEscrever(caminho);
        if (carimbo !== undefined) {
          const atual = this.store.get(caminho);
          if (atual === undefined || !atual.updateTime.isEqual(carimbo)) {
            throw grpc(9, 'FAILED_PRECONDITION');
          }
        }
        const writeTime = this.registrar('delete', caminho, null);
        this.store.delete(caminho);
        return { writeTime };
      },
      // NOT async on purpose: an unmodelled call throws synchronously, before
      // anything could be mistaken for a write that landed.
      set: (data: DocData, opcoes?: unknown) => {
        if (opcoes === undefined) {
          // The whole-document overwrite (module header): the `create` refusals, then it lands
          // whether or not the document exists, replacing every field.
          validarCriacao(caminho, data);
          return (async () => {
            await this.antesDeEscrever(caminho);
            const writeTime = this.registrar('set', caminho, data, undefined, true);
            this.guardar(caminho, structuredClone(data), writeTime);
            return { writeTime };
          })();
        }
        if (!ehOpcaoMerge(opcoes)) {
          throw new Error(
            'FakeDb: set() com estas opções não é modelado — só set(data), a sobrescrita ' +
              'inteira, e set(…, { merge: true }), o mark do pipeline compartilhado',
          );
        }
        validarMerge(caminho, data);
        return (async () => {
          await this.antesDeEscrever(caminho);
          const atual = this.store.get(caminho);
          const writeTime = this.registrar('set', caminho, data);
          this.guardar(caminho, this.aplicar(atual?.data, data), writeTime);
          return { writeTime };
        })();
      },
    };
  }

  collection(colecao: string) {
    const raiz = this.consulta(colecao, false, {
      filtros: [],
      ordens: [],
      limite: null,
      apos: null,
      selecao: null,
    });
    return {
      ...raiz,
      doc: (id?: string) => {
        if (id === undefined) {
          // The SDK's auto id is 20 letters and digits; this one is too, from a counter.
          this.idsAutomaticos += 1;
          const automatico = `fakeauto${String(this.idsAutomaticos).padStart(12, '0')}`;
          return this.docRef(`${colecao}/${automatico}`, automatico);
        }
        if (typeof id !== 'string' || id === '') {
          throw new Error('FakeDb: doc() com um id vazio ou que não é texto não é modelado');
        }
        return this.docRef(`${colecao}/${id}`, id);
      },
    };
  }

  /** Every stored document whose LAST collection segment is `idColecao`, at any depth (module header). */
  collectionGroup(idColecao: string) {
    if (idColecao === '' || idColecao.includes('/')) {
      throw new Error('FakeDb: collectionGroup() precisa de um id de coleção, sem barra');
    }
    return this.consulta(idColecao, true, {
      filtros: [],
      ordens: [],
      limite: null,
      apos: null,
      selecao: null,
    });
  }

  /**
   * The Admin SDK's `getAll(...refs, readOptions?)` (module header): one snapshot per ref, in
   * order, through the same read path as `get()` (so a scripted read failure fails it), with an
   * optional top-level `fieldMask`.
   */
  getAll(...args: unknown[]) {
    const ultimo = args.at(-1);
    const ehOpcao =
      typeof ultimo === 'object' &&
      ultimo !== null &&
      !Array.isArray(ultimo) &&
      !Object.hasOwn(ultimo, 'path');
    let mascara: readonly string[] | null = null;
    if (ehOpcao) {
      const chaves = Object.keys(ultimo);
      const campos = (ultimo as { fieldMask?: unknown }).fieldMask;
      if (
        chaves.length !== 1 ||
        chaves[0] !== 'fieldMask' ||
        !Array.isArray(campos) ||
        campos.length === 0 ||
        campos.some((c) => typeof c !== 'string' || c === '' || c.includes('.'))
      ) {
        throw new Error(
          'FakeDb: getAll() só é modelado com { fieldMask: [campos de topo, sem ponto] }',
        );
      }
      mascara = campos as string[];
    }
    const refs = ehOpcao ? args.slice(0, -1) : args;
    if (refs.length === 0) throw new Error('FakeDb: getAll() sem referência — o SDK recusa');
    const caminhos = refs.map((ref) => {
      const caminho = (ref as { path?: unknown } | null)?.path;
      if (typeof caminho !== 'string' || caminho === '') {
        throw new Error('FakeDb: getAll() só aceita referências de documento');
      }
      return caminho;
    });
    return Promise.all(
      caminhos.map(async (caminho) => {
        const id = caminho.split('/').at(-1) ?? '';
        const ref = this.docRef(caminho, id);
        const snap = await ref.get();
        const dados = snap.data();
        const visiveis =
          mascara === null || dados === undefined
            ? dados
            : Object.fromEntries(
                mascara.filter((c) => Object.hasOwn(dados, c)).map((c) => [c, dados[c]]),
              );
        return { ...snap, ref, data: () => visiveis };
      }),
    );
  }

  /** A batch: all or nothing, each write under its own precondition (module header). */
  batch() {
    const fila: EscritaDoLote[] = [];
    let comprometido = false;
    const enfileirar = (escrita: EscritaDoLote) => {
      if (comprometido) throw new Error('FakeDb: escrita num lote já enviado');
      if (fila.some((e) => e.caminho === escrita.caminho)) {
        throw new Error(`FakeDb: duas escritas em ${escrita.caminho} no mesmo lote não é modelado`);
      }
      fila.push(escrita);
    };
    const lote = {
      create: (ref: unknown, data: DocData) => {
        const caminho = caminhoDoRef(ref);
        validarCriacao(caminho, data);
        enfileirar({ verbo: 'create', caminho, dados: structuredClone(data) });
        return lote;
      },
      update: (ref: unknown, patch: DocData, precondicao?: PrecondicaoFake) => {
        const caminho = caminhoDoRef(ref);
        validarAtualizacao(caminho, patch, precondicao);
        // The stamp object is kept as given: `isEqual` compares it at commit.
        enfileirar({ verbo: 'update', caminho, dados: patch, precondicao });
        return lote;
      },
      set: (ref: unknown, data: DocData, opcoes?: unknown) => {
        const caminho = caminhoDoRef(ref);
        if (opcoes !== undefined) {
          if (!ehOpcaoMerge(opcoes)) {
            throw new Error(
              'FakeDb: set() num lote só é modelado sem opções (a sobrescrita inteira) ou com { merge: true }',
            );
          }
          validarMerge(caminho, data);
          // Kept as given: a clone would strip the SDK's increment of its class.
          enfileirar({ verbo: 'merge', caminho, dados: { ...data } });
          return lote;
        }
        validarCriacao(caminho, data);
        enfileirar({ verbo: 'set', caminho, dados: structuredClone(data) });
        return lote;
      },
      delete: (ref: unknown, precondicao?: unknown) => {
        if (precondicao !== undefined) {
          throw new Error('FakeDb: delete() com precondição num lote não é modelado');
        }
        enfileirar({ verbo: 'delete', caminho: caminhoDoRef(ref) });
        return lote;
      },
      commit: async () => {
        if (comprometido) throw new Error('FakeDb: lote enviado duas vezes');
        if (fila.length === 0) throw new Error('FakeDb: commit de um lote vazio não é modelado');
        comprometido = true;
        // The concurrent writers land first, then every write meets the store as it is.
        for (const e of fila) await this.antesDeEscrever(e.caminho);
        for (const e of fila) {
          const atual = this.store.get(e.caminho);
          if (e.verbo === 'create') {
            if (atual !== undefined) throw grpc(6, 'ALREADY_EXISTS');
          } else if (e.verbo === 'update') {
            const recusa = recusaDeAtualizacao(atual, e.precondicao);
            if (recusa !== null) throw recusa;
          }
          // A `set` (merge or not) and a `delete` carry no precondition: each lands whatever is stored.
        }
        // All of them, under ONE commit stamp.
        this.lotes += 1;
        const noLote = { writeTime: this.proximoCarimbo(), lote: this.lotes };
        for (const e of fila) {
          if (e.verbo === 'delete') {
            this.registrar('delete', e.caminho, null, noLote);
            this.store.delete(e.caminho);
            continue;
          }
          if (e.verbo === 'set') {
            this.registrar('set', e.caminho, e.dados, noLote, true);
            this.guardar(e.caminho, structuredClone(e.dados), noLote.writeTime);
            continue;
          }
          this.registrar(e.verbo === 'merge' ? 'set' : e.verbo, e.caminho, e.dados, noLote);
          const anterior = e.verbo === 'create' ? undefined : this.store.get(e.caminho)?.data;
          const dados =
            e.verbo === 'create' ? structuredClone(e.dados) : this.aplicar(anterior, e.dados);
          this.guardar(e.caminho, dados, noLote.writeTime);
        }
        // A LOST REPLY on a guarded update of the batch: the whole batch is stored, then the call
        // rejects (module header) — the SDK retried the commit and met its own stamp.
        for (const e of fila) {
          const perdida = this.respostasPerdidas.get(e.caminho);
          if (e.verbo === 'update' && e.precondicao?.lastUpdateTime !== undefined && perdida) {
            this.respostasPerdidas.delete(e.caminho);
            throw perdida;
          }
        }
        return fila.map(() => ({ writeTime: noLote.writeTime }));
      },
    };
    return lote;
  }

  /** One immutable query: every builder method returns a NEW one (module header). */
  private consulta(colecao: string, grupo: boolean, estado: EstadoConsulta) {
    const derivar = (mudanca: Partial<EstadoConsulta>) =>
      this.consulta(colecao, grupo, { ...estado, ...mudanca });
    return {
      where: (campo: string, op: string, valor: unknown) => {
        if (op !== '==' && op !== '<' && op !== 'in' && op !== 'array-contains') {
          throw new Error(`FakeDb: operador '${op}' em where('${campo}') não é modelado`);
        }
        if (op === 'array-contains' && typeof valor !== 'string' && typeof valor !== 'number') {
          throw new Error(
            `FakeDb: 'array-contains' em where('${campo}') só é modelado para número ou texto`,
          );
        }
        if (op === '<' && typeof valor !== 'number' && typeof valor !== 'string') {
          throw new Error(`FakeDb: '<' em where('${campo}') só é modelado para número ou texto`);
        }
        if (
          op === 'in' &&
          (!Array.isArray(valor) || valor.length === 0 || valor.length > MAX_VALORES_IN)
        ) {
          // The SDK refuses an empty or oversized disjunction before any read.
          throw new Error(
            `FakeDb: 'in' em where('${campo}') precisa de 1 a ${String(MAX_VALORES_IN)} valores`,
          );
        }
        return derivar({ filtros: [...estado.filtros, { campo, op, valor }] });
      },
      orderBy: (campo: unknown, direcao: 'asc' | 'desc' = 'asc') => {
        if (estado.apos !== null) {
          // The SDK freezes a cursor's values against the orderBy known when it
          // was set, and refuses a later one.
          throw new Error('FakeDb: orderBy() depois de startAfter() — o SDK recusa');
        }
        if (ehChaveDoDocumento(campo)) {
          return derivar({
            ordens: [...estado.ordens, { campo: CAMPO_DA_CHAVE, direcao, chave: true }],
          });
        }
        if (typeof campo !== 'string') {
          throw new Error('FakeDb: orderBy() por um FieldPath que não é a chave não é modelado');
        }
        return derivar({ ordens: [...estado.ordens, { campo, direcao }] });
      },
      limit: (n: number) => derivar({ limite: n }),
      select: (...campos: unknown[]) => {
        // `select()` with no field (keys only), a FieldPath, a dotted path or a repeated call are
        // not modelled: refuse rather than answer with a projection the server would not give.
        if (
          campos.length === 0 ||
          estado.selecao !== null ||
          campos.some((c) => typeof c !== 'string' || c === '' || c.includes('.'))
        ) {
          throw new Error('FakeDb: select() só é modelado com 1+ campos de topo, uma vez');
        }
        return derivar({ selecao: [...new Set(campos as string[])] });
      },
      startAfter: (doc: string | { id: string; data: () => DocData | undefined }) => {
        if (typeof doc === 'string') {
          // A VALUE cursor: modelled only on a query ordered by the document key alone.
          const [ordem, ...outras] = estado.ordens;
          if (ordem?.chave !== true || outras.length > 0) {
            throw new Error(
              'FakeDb: startAfter(<valor>) só é modelado sobre orderBy(FieldPath.documentId()) sozinho',
            );
          }
          if (grupo) {
            // The SDK, on a GROUP query: the value must name a whole document path (step 12).
            if (!ehCaminhoDeDocumento(doc)) {
              throw new Error(
                `FakeDb: startAfter('${doc}') numa consulta de grupo — o SDK exige um caminho de documento`,
              );
            }
            return derivar({ apos: { id: doc, data: {}, caminho: true } });
          }
          if (doc === '' || doc.includes('/')) {
            // The SDK: the value must be a plain document id of the queried collection.
            throw new Error(`FakeDb: startAfter('${doc}') — o SDK exige um id simples`);
          }
          return derivar({ apos: { id: doc, data: {} } });
        }
        if (
          typeof doc !== 'object' ||
          doc === null ||
          typeof doc.id !== 'string' ||
          typeof doc.data !== 'function'
        ) {
          throw new Error('FakeDb: startAfter só aceita um snapshot de documento');
        }
        const data = doc.data();
        for (const { campo, chave } of estado.ordens) {
          if (chave !== true && data?.[campo] === undefined) {
            throw new Error(
              `FakeDb: startAfter — o snapshot '${doc.id}' não tem o campo '${campo}' do orderBy`,
            );
          }
        }
        return derivar({ apos: { id: doc.id, data: structuredClone(data ?? {}) } });
      },
      get: async () => {
        const fila = this.ganchosDeConsulta.get(colecao);
        const gancho = fila?.shift();
        if (fila !== undefined && fila.length === 0) this.ganchosDeConsulta.delete(colecao);
        if (gancho !== undefined) await gancho();
        return this.buscar(colecao, grupo, estado);
      },
    };
  }

  private buscar(colecao: string, grupo: boolean, estado: EstadoConsulta) {
    const { filtros, ordens, limite, apos, selecao } = estado;
    const falha = this.falhasDeConsulta.get(colecao);
    if (falha) return Promise.reject(falha);
    this.consultas.push({
      colecao,
      ...(grupo ? { grupo: true as const } : {}),
      filtros: filtros.map((f) => [f.campo, f.op, f.valor] as [string, OperadorFake, unknown]),
      ordens: ordens.map((o) => [o.campo, o.direcao] as [string, 'asc' | 'desc']),
      limite,
      apos: apos === null ? null : apos.id,
      ...(selecao === null ? {} : { selecao }),
    });
    const prefixo = `${colecao}/`;
    // A group query: the last collection segment, at any depth. Otherwise the direct children.
    const naColecao = (p: string): boolean => {
      if (!grupo) return p.startsWith(prefixo) && !p.slice(prefixo.length).includes('/');
      const segmentos = p.split('/');
      return segmentos.length % 2 === 0 && segmentos.at(-2) === colecao;
    };
    const encontrados = [...this.store.entries()]
      .filter(([p]) => naColecao(p))
      // Strict equality, or a same-type `<`, on the stored value: a document
      // LACKING the field never matches, like real Firestore.
      .filter(([, s]) => filtros.every((f) => satisfaz(s.data[f.campo], f)))
      // `orderBy` filters for existence: a document lacking the field is
      // dropped, while a stored `null` is kept.
      // The document KEY always exists: a key ordering filters nothing.
      .filter(([, s]) => ordens.every((o) => o.chave === true || s.data[o.campo] !== undefined))
      // A group query ties on the FULL path (the server's order); a collection on the id.
      .map(([p, stored]) => ({
        id: grupo ? p : p.slice(prefixo.length),
        caminho: p,
        data: stored.data,
        stored,
      }));
    if (grupo && apos !== null && apos.caminho !== true) {
      // A SNAPSHOT cursor on a group query would seek by its leaf id, never its path.
      throw new Error('FakeDb: startAfter(<snapshot>) numa consulta de grupo não é modelado');
    }
    // Order, THEN cursor, THEN cap — the order the server applies them in.
    const ordenados = [...encontrados].sort((a, b) => compararPosicoes(a, b, ordens));
    // Seek past the cursor's VALUES — the cursor document itself need not
    // still match (module header).
    const aPartirDe =
      apos === null
        ? ordenados
        : ordenados.filter((linha) => compararPosicoes(linha, apos, ordens) > 0);
    const limitados = limite === null ? aPartirDe : aPartirDe.slice(0, limite);
    const docs = limitados.map(({ caminho, stored }) => {
      // A projection keeps only the selected fields a document HAS; it never drops the document.
      const dados =
        selecao === null
          ? structuredClone(stored.data)
          : Object.fromEntries(
              selecao
                .filter((c) => Object.hasOwn(stored.data, c))
                .map((c) => [c, structuredClone(stored.data[c])]),
            );
      const id = caminho.split('/').at(-1) ?? '';
      return {
        id,
        ref: this.docRef(caminho, id),
        exists: true,
        createTime: stored.createTime,
        updateTime: stored.updateTime,
        data: () => dados,
      };
    });
    return Promise.resolve({
      docs,
      empty: docs.length === 0,
      size: docs.length,
      readTime: this.carimboDeLeitura(),
    });
  }
}

/** The cast every suite needs exactly once. */
export function asDb(db: FakeDb): Firestore {
  return db as unknown as Firestore;
}
