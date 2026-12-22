import {
  FieldPath,
  FieldValue,
  type Query,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase-admin/firestore';

import {
  derivarFilhoUnico,
  reapontarComponentesKit,
  type ComponentesKit,
} from '@delfrance/schemas';

import {
  emPiscinaOrdenada,
  isMainModule,
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  componentesDeMuitos,
  linhasDoResumoDeMuitos,
  resumirEstoques,
  type ComponenteDeMuitos,
  type EstoqueBruto,
  type ResumoEstoque,
} from './predicate';
import {
  planejarConversao,
  planejarPonteiro,
  type MotivoPular,
  type MotivoSemPonteiro,
  type PlanoDeConversao,
  type PlanoDePonteiro,
} from './transform';

/**
 * One-time conversion: every legacy **Produto Simples** becomes a **family of
 * one** (#1398) — the EXISTING document becomes the sole child and a NEW parent
 * is minted around it (`transform.ts`'s header says why it is this way round).
 * Idempotent, re-runnable, dry-run by default.
 * Runbook: `tools/migrations/produto-sem-variacoes.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id>
 *   pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id> --apply
 *
 * The decision is `transform.ts` — pure, unit-tested, and where every "why" is
 * written down. This file is Firestore I/O and nothing else.
 *
 * ## ⚠️ ONE ATOMIC BATCH PER PRODUTO, and it must stay that way
 *
 * A conversion is two writes that are only correct together: `create` the new
 * parent pointing at the existing document, and `update` the existing document's
 * `paiId` to that parent. A parent without its child is a family of none whose
 * pointer names a root; a child without its parent is an orphan invisible in
 * `/produtos`. So each conversion is committed by `writer.commitAtomic` in a
 * `WriteBatch` OF ITS OWN — never the shared buffered batch, which under
 * `--concorrencia` would let one produto's flush commit another's half.
 *
 * ## Rule 7 — tier 0 for the parent, tier 1 for the child
 *
 * The parent is a `create` at an id derived from the child's (tier 0: a second
 * writer cannot land the same document twice — the batch fails
 * `ALREADY_EXISTS`). Its content is DERIVED from the existing document, read
 * fresh just before the write, so the child's `update` carries that read's
 * `lastUpdateTime` (tier 1): an edit landing in between fails the whole batch
 * `FAILED_PRECONDITION`, the conversion is re-derived from a fresh read once,
 * and a second loss is reported (`conversao-conflito`), never overwritten.
 *
 * Phase 1 processes up to `--concorrencia` roots at once (default
 * {@link CONCORRENCIA_PADRAO}). The write sets of two roots are disjoint — each
 * parent id is derived from its own child, and `componentesKit` is only rewritten
 * in phase 2, which stays sequential after phase 1 has fully settled.
 *
 * ⚠️ The JSONL is written in INPUT (key) order per block of
 * {@link BLOCO_DE_RAIZES} roots, after the block settles — never in completion
 * order — and a failure rethrows only after every in-flight sibling settled and
 * the block's intents were logged.
 *
 * ⚠️ Concurrency raises the TRIGGER burst rate: every conversion fires
 * `onProdutoChanged` twice (the parent's create: a history row, a no-op price
 * propagation over an exact `precos` copy, a `reapontarKitsQueReferenciam` query
 * that finds no kit naming a brand-new id; the child's update: a history row) and
 * the Loja Integrada price trigger's parent-moved arm for a child some LI conta
 * anchors. No estoque row is written, so no estoque trigger fires. Pick the flag
 * from the rehearsal's measured function backlog — the script finishing early
 * does not end the freeze while the functions fleet is still draining.
 *
 * ## ⚠️ This is a FULL `produtos` walk
 *
 * Pass 1 reads every produto to learn which ids are named as a `paiId` — Firestore
 * cannot answer "has no children" as a filter, and `where('paiId','==',null)` on
 * Enterprise silently full-scans anyway (rule 1) while missing every document that
 * has no `paiId` KEY at all. Pass 2 then reads, per candidate only, its ML,
 * Shopee and Loja Integrada links, a fresh child re-check and its full document.
 * Enterprise bills data scanned, which is exactly why this is a one-shot manual
 * run inside the cutover window and never anything scheduled.
 *
 * ## ⛔ Agents never run this. See root `CLAUDE.md` rule 8 / ADR 0013.
 */

const PAGE_SIZE = 300;

/**
 * Roots in flight at once in phase 1 when `--concorrencia` is not passed.
 *
 * ⚠️ Deliberately modest. Each conversion fans out into several trigger
 * invocations, and the database is freshly IMPORTED, so key-adjacent writes land
 * on one tablet until Firestore splits it (its 500/50/5 ramp guidance). 8 × ~4
 * round trips is already ~30× the old sequential rate. Measure before raising it.
 */
export const CONCORRENCIA_PADRAO = 8;
/** A ceiling, so a typo (`--concorrencia 800`) cannot stampede the triggers. */
const CONCORRENCIA_MAXIMA = 64;

/**
 * Phase 1 hands the pool this many roots at a time, then logs their outcomes in
 * key order before starting the next block. Bounds the plans held in memory and
 * keeps the JSONL deterministic; the tail of each block costs at most one root's
 * latency.
 */
const BLOCO_DE_RAIZES = 500;

/* -------------------------------------------------------------------------- */
/*                         This script's own CLI flag                         */
/* -------------------------------------------------------------------------- */

function lerConcorrencia(bruto: string | undefined): number {
  if (bruto === undefined || bruto.startsWith('--')) {
    throw new MigrationArgError('--concorrencia requires a value.');
  }
  const n = /^\d+$/.test(bruto) ? Number(bruto) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > CONCORRENCIA_MAXIMA) {
    throw new MigrationArgError(
      `--concorrencia must be an integer between 1 and ${CONCORRENCIA_MAXIMA}, got "${bruto}".`,
    );
  }
  return n;
}

/**
 * Strip `--concorrencia <n>` (phase 1's root concurrency) and hand the rest to
 * the shared contract, which still rejects every flag it does not know.
 */
export function parseArgsDaConversao(argv: readonly string[]): {
  concorrencia: number;
  resto: string[];
} {
  const resto: string[] = [];
  let concorrencia = CONCORRENCIA_PADRAO;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--concorrencia') {
      concorrencia = lerConcorrencia(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--concorrencia=')) {
      concorrencia = lerConcorrencia(arg.slice('--concorrencia='.length));
    } else {
      resto.push(arg);
    }
  }
  return { concorrencia, resto };
}

/**
 * Page any collection by document id — stable cursor, bounded memory. Rides the
 * DECLARED key index `produtos(__name__ ASC)` (#1895, `key-walks.json`):
 * Enterprise has no implicit one, and without it every page re-scans the whole
 * collection.
 */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/* -------------------------------------------------------------------------- */
/*                    Pass 1 — the whole corpus, in one walk                   */
/* -------------------------------------------------------------------------- */

/** A produto carrying a kit composition — a root, a sole member, or a kit-variation child. */
interface KitDoCorpus {
  produtoId: string;
  componentesKit: Record<string, unknown> | null;
  /**
   * The version the map was read at — phase 2's tier-1 precondition. A projected
   * query snapshot still carries it (the Document proto always has
   * `update_time`). `null` for a parent THIS run minted (never read) and for a
   * produto it converted (its version moved): `reescreverKit` reads it once
   * before writing.
   */
  updateTime: Timestamp | null;
  /** Owner's role, for the family-of-many split. Report only: decides no write. */
  paiId: string | null;
  ehKit: unknown;
  ehKitVirtual: unknown;
  /** A parent THIS run minted: one child, which pass 1 could not have seen. */
  mintado?: true;
}

interface Corpus {
  /**
   * Every produto the pass-1 walk read — roots, children, kits, once each.
   * `docsScanned`. ⚠️ Not `raizes + kits`: a root kit sits in both, and a child
   * with no composition sits in neither.
   */
  lidos: number;
  /** Root produtos (no `paiId`), in key order: `[id, doc]`. */
  raizes: Array<[string, Record<string, unknown>]>;
  /**
   * `paiId` → its children's ids, from this same walk.
   *
   * ⚠️ Replaces a `Set<paiId>`, and the count is the point: "this produto is a
   * family of MANY" is unanswerable from a boolean, and phase 2 has to answer it
   * for every kit component — a script cannot pick which variation a kit means.
   */
  filhosPorPai: Map<string, string[]>;
  /** Every produto carrying a kit composition, root or variation child. */
  kits: KitDoCorpus[];
  /** Root id → its STORED `filhoUnicoId`, for the drift comparison. */
  ponteiroArmazenado: Map<string, string | null>;
}

/**
 * The fields pass 1 keeps — the family fields and the kit map, nothing else.
 *
 * ⚠️ A `.select()` projection, not a convenience. Enterprise bills DATA SCANNED,
 * and this is a full-collection walk: an unprojected `doc.data()` pulls the whole
 * produto — including large media and integration arrays — and `raizes` then
 * RETAINS all of it for the entire duration of pass 2. That is the shape root
 * CLAUDE.md rule 1 warns about: every row of a full walk billed and held whole
 * when a handful of fields would do.
 *
 * ⚠️ The mirrored fields are NOT here any more, deliberately. The new parent
 * copies the existing document WHOLE (media, prices, anchor, catalogue fields —
 * `montarPaiDoMembroUnico`), so the conversion reads each candidate's full
 * document fresh, just before its write — which is also what its tier-1
 * precondition needs. That is one `get` per candidate (63 on the 2026-12-03
 * rehearsal corpus) instead of widening a 39k-produto walk.
 *
 * ⚠️ `filhoUnicoId` and `componentesKitKeys` are here for phase 2 — and them
 * riding this SAME projection is why the kit rewrite costs no extra reads at all.
 *
 * `ehKit`/`ehKitVirtual` feed the family-of-many split and nothing else.
 */
export const CAMPOS_DO_PRODUTO = [
  'paiId',
  'filhoUnicoId',
  'componentesKit',
  'componentesKitKeys',
  'ehKit',
  'ehKitVirtual',
] as const;

const texto = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * ⚠️ A variation child is NOT discarded any more, and that is what fixes the
 * silent half of the kit rewrite.
 *
 * The earlier version pushed roots and threw everything else away after noting
 * its `paiId`. But a kit-variation child owns its OWN `componentesKit` (written
 * by "Gerar Variações"), and so does the sole member of a kit parent — so a walk
 * that keeps only roots rewrites the parent's map and leaves the member's naming
 * produtos with no stock. The mirror then compares the member against the
 * parent's new map, reads the mismatch as operator divergence, and freezes the
 * whole kit group for the life of the produto.
 */
async function lerCorpus(ctx: MigrationContext): Promise<Corpus> {
  const out: Corpus = {
    lidos: 0,
    raizes: [],
    filhosPorPai: new Map(),
    kits: [],
    ponteiroArmazenado: new Map(),
  };
  for await (const docs of pagesByDocId(
    ctx.db.collection('produtos').select(...CAMPOS_DO_PRODUTO),
  )) {
    for (const doc of docs) {
      out.lidos += 1;
      const data = doc.data() as Record<string, unknown>;

      // Every produto that carries a composition, whichever half of a family it is.
      const componentes = data.componentesKit;
      if (componentes != null && typeof componentes === 'object') {
        out.kits.push({
          produtoId: doc.id,
          componentesKit: componentes as Record<string, unknown>,
          updateTime: doc.updateTime,
          paiId: texto(data.paiId),
          ehKit: data.ehKit,
          ehKitVirtual: data.ehKitVirtual,
        });
      }

      const paiId = texto(data.paiId);
      if (paiId !== null) {
        out.filhosPorPai.set(paiId, [...(out.filhosPorPai.get(paiId) ?? []), doc.id]);
        continue;
      }
      out.ponteiroArmazenado.set(doc.id, texto(data.filhoUnicoId));
      out.raizes.push([doc.id, data]);
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*                     Pass 2 — the per-candidate reads                       */
/* -------------------------------------------------------------------------- */

async function lerEstoques(ctx: MigrationContext, produtoId: string): Promise<ResumoEstoque> {
  const snap = await ctx.db.collection(`produtos/${produtoId}/estoques`).get();
  const brutos: EstoqueBruto[] = snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    return {
      docId: d.id,
      depositoOuterRef: data.depositoOuterRef,
      quantidade: data.quantidade,
      quantidadeReservada: data.quantidadeReservada,
    };
  });
  return resumirEstoques(produtoId, brutos);
}

/**
 * Which children does this produto have RIGHT NOW? (Capped — see below.)
 *
 * ⚠️ Pass 1's `filhosPorPai` is a snapshot taken before pass 2 started, and pass 2
 * is minutes long. A variation created in that window makes the snapshot say "no
 * children" for a produto that has one — so the script would mint a SECOND member
 * and stamp `filhoUnicoId` on a family of two, which is the stale-pointer harm the
 * whole design is built to avoid (every stock reader would then resolve the parent
 * to one arbitrary child).
 *
 * It self-heals on the produto's next save — `VariationManager` re-derives the
 * pointer from the live child set — but "self-heals eventually" is not a property
 * to rely on for a run whose whole point is to leave the corpus correct.
 *
 * So pass 1 stays the CHEAP pre-filter and this is the fresh re-check. Rides the
 * existing `produtos(paiId ASC, nome ASC)` index on its prefix.
 *
 * ⚠️ `limite` is 1 for the conversion (the answer is boolean — "any child at all")
 * and 2 for the pointer stamp, where the question is the narrower "EXACTLY one".
 * Never more: `derivarFilhoUnico` only ever distinguishes one from not-one, so a
 * third document would be read and discarded on every family in the corpus.
 *
 * ⚠️ The pointer arm re-reads for the SAME reason the conversion does, and the
 * failure is worse rather than milder: a variation created between pass 1 and here
 * makes the snapshot say "one child" for a family of two, and stamping then points
 * every stock reader at one arbitrary variation — the precise drift `filhoUnicoId`
 * exists to prevent, written by the tool meant to establish it.
 *
 * ⚠️ It does NOT close the window entirely — a child created between this read and
 * the commit still slips through. Firestore has no batch precondition on a QUERY,
 * so closing it fully would mean a transaction per produto, and the run this script
 * exists for happens on a quiet database (the legacy app is off, traffic has not cut
 * over). This shrinks the window from minutes to milliseconds, which is the whole
 * difference between "a staging rehearsal will hit it" and "it will not".
 */
async function filhosAgora(
  ctx: MigrationContext,
  produtoId: string,
  limite: number,
): Promise<string[]> {
  const snap = await ctx.db
    .collection('produtos')
    .where('paiId', '==', produtoId)
    .limit(limite)
    .get();
  return snap.docs.map((d) => d.id);
}

/**
 * Does this produto carry a link of this channel (Mercado Livre, Shopee, Loja
 * Integrada)?
 *
 * ⛔ `limit(1)` because the ANSWER is boolean and the consequence is a skip —
 * `transform.ts`'s header carries the reason a produto with any of these links
 * must not be converted here. Reading the whole subcollection to answer a yes/no would bill
 * every link of every candidate for nothing.
 */
async function temVinculo(
  ctx: MigrationContext,
  produtoId: string,
  subcolecao: 'produtoMercadoLivre' | 'prodshopee' | 'produtolojaintegrada',
): Promise<boolean> {
  const snap = await ctx.db.collection(`produtos/${produtoId}/${subcolecao}`).limit(1).get();
  return !snap.empty;
}

/* -------------------------------------------------------------------------- */
/*                                 The writes                                 */
/* -------------------------------------------------------------------------- */

/** gRPC codes a conversion's batch answers when its guard did not hold. */
const FAILED_PRECONDITION = 9;
const ALREADY_EXISTS = 6;

function codigoGrpc(err: unknown): unknown {
  return typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
}

type PlanoConverter = Extract<PlanoDeConversao, { tipo: 'converter' }>;

/** What one candidate's conversion did, once the I/O is folded in. */
type ResultadoConversao =
  | { tipo: 'pular'; motivo: MotivoPular }
  | { tipo: 'convertido'; plano: PlanoConverter }
  /**
   * Not converted, nothing overwritten. `conversao-conflito`: the produto changed
   * twice between its read and the commit, or vanished. `pai-ja-existe`: a
   * document already sits at the new parent's id and the produto is not its child.
   */
  | { tipo: 'conflito'; motivo: 'conversao-conflito' | 'pai-ja-existe'; paiId: string | null };

/**
 * Plan and apply one candidate's conversion from FRESH reads.
 *
 * ## One atomic batch: `create` the parent, `update` the existing document
 *
 * Both in ONE `WriteBatch` of their own (`writer.commitAtomic`) — see the module
 * header. The parent is a `create` (tier 0: `ALREADY_EXISTS` if anything is at
 * its id); the existing document's `update` carries the `lastUpdateTime` of the
 * read the parent was derived from (tier 1: `FAILED_PRECONDITION` if it changed).
 * Either refusal fails the whole batch, so neither half can land alone.
 *
 * ## ⚠️ A refusal is first checked against OUR OWN landed write
 *
 * A commit whose reply was lost and was retried comes back refused by its own
 * landed result (the create now meets the parent it made). So every 6/9 re-reads
 * the produto: already the child of THIS parent ⇒ the conversion landed.
 * Otherwise a 9 re-derives everything from fresh reads once (the produto, its
 * links and its children may all have moved), and a second loss — or a 6, which
 * re-deriving cannot change — is reported, never overwritten.
 *
 * ⚠️ `ultimaModificacao` on the parent is load-bearing: `produtoMeta.defaultQuery`
 * sorts on it and a document missing the sort key is invisible to `orderBy`
 * (#159/#861). A family nobody can list is a produto nobody can edit.
 *
 * `anotarIntencao` records the plan BEFORE the commit, so a commit that throws
 * still leaves its intent in the JSONL. Dry-run: `commitAtomic` is a no-op, so
 * the answer is the plan an `--apply` would commit.
 */
async function converterRaiz(
  ctx: MigrationContext,
  produtoId: string,
  agora: number,
  anotarIntencao: (plano: PlanoConverter) => void,
  tentativas = 1,
): Promise<ResultadoConversao> {
  const ref = ctx.db.doc(`produtos/${produtoId}`);
  // Five INDEPENDENT reads of equal freshness — nothing feeds another before
  // `planejarConversao` — so they go out together. A rejection here leaves only
  // sibling READS in flight; no write has started for this root.
  const [noMercadoLivre, naShopee, naLojaIntegrada, filhos, snap] = await Promise.all([
    temVinculo(ctx, produtoId, 'produtoMercadoLivre'),
    temVinculo(ctx, produtoId, 'prodshopee'),
    temVinculo(ctx, produtoId, 'produtolojaintegrada'),
    // ⚠️ Re-read, not the pass-1 snapshot. See `filhosAgora`.
    filhosAgora(ctx, produtoId, 1),
    ref.get(),
  ]);
  const lastUpdateTime = snap.updateTime;
  if (!snap.exists || lastUpdateTime === undefined) {
    return { tipo: 'conflito', motivo: 'conversao-conflito', paiId: null };
  }
  const produto = (snap.data() ?? {}) as Record<string, unknown>;

  const plano = planejarConversao({
    produtoId,
    produto,
    temFilhos: filhos.length > 0,
    temVinculoMercadoLivre: noMercadoLivre,
    temVinculoShopee: naShopee,
    temVinculoLojaIntegrada: naLojaIntegrada,
  });
  if (plano.tipo === 'pular') return plano;

  const { db, writer } = ctx;
  anotarIntencao(plano);
  try {
    // ⛔ Per PRODUTO, in a batch of its own. See the module header.
    await writer.commitAtomic((lote) => {
      lote.create(db.doc(`produtos/${plano.paiId}`), {
        ...plano.paiDoc,
        // The parent wraps a produto that has existed since its own `timestamp`.
        timestamp: typeof produto.timestamp === 'number' ? produto.timestamp : agora,
        ultimaModificacao: agora,
      });
      lote.update(
        ref,
        { ...plano.filhoPatch, ultimaModificacao: FieldValue.maximum(agora) },
        { lastUpdateTime },
      );
      // The new parent and the existing document — nothing else, ever: no estoque
      // row moves, so the count is fixed.
      return 2;
    });
    return { tipo: 'convertido', plano };
  } catch (err) {
    const codigo = codigoGrpc(err);
    if (codigo !== FAILED_PRECONDITION && codigo !== ALREADY_EXISTS) throw err;
    const relido = await ref.get();
    if (relido.exists && (relido.data() ?? {}).paiId === plano.paiId) {
      return { tipo: 'convertido', plano };
    }
    if (codigo === ALREADY_EXISTS) {
      return { tipo: 'conflito', motivo: 'pai-ja-existe', paiId: plano.paiId };
    }
    if (tentativas <= 0) {
      return { tipo: 'conflito', motivo: 'conversao-conflito', paiId: plano.paiId };
    }
    // ⚠️ The whole derivation from fresh reads, never the stale parent re-sent.
    return converterRaiz(ctx, produtoId, agora, anotarIntencao, tentativas - 1);
  }
}

/** What the pointer stamp actually did, once the I/O is folded in. */
type ResultadoPonteiro =
  | { tipo: 'nada'; motivo: MotivoSemPonteiro }
  | { tipo: 'estampado'; filhoUnicoId: string; substituiu: string | null }
  /** Lost the precondition twice, or the produto vanished. Reported, never silent. */
  | { tipo: 'conflito' };

/**
 * Give a family that ALREADY exists the pointer nothing else will ever write.
 *
 * ## ⚠️ The parent read is paid only when a stamp is actually due
 *
 * `planejarPonteiro` decides from the fresh child query plus pass 1's stored
 * value, and the overwhelmingly common answer on a re-run is `ja-correto` — which
 * costs the `limit(2)` and nothing else. Only a produto that really needs the
 * write pays for the parent snapshot, and that set is bounded and shrinks to zero.
 *
 * ## ⚠️ A lost precondition RE-RUNS THE DERIVATION — it must not just retry the write
 *
 * Copied from `aplicarPonteiroMembroUnico` (the ML importer), including the reason
 * its comment spells out: the value comes from a `where('paiId','==',id)` QUERY,
 * and no precondition covers a query. A sibling appearing between that query and
 * this update changes the correct answer without touching the parent's version, so
 * the precondition cannot detect the staleness — and the run holding the FRESH
 * view is the one whose write fails. Re-deriving is what sees the sibling and
 * answers `muitos-filhos` instead of stamping a family of two at one variation.
 *
 * Bounded at one retry: a second concurrent writer in the same instant is not
 * worth a loop, and the pointer self-heals on the produto's next save.
 *
 * ## ⛔ The residue decision comes BEFORE the stamp
 *
 * The stamp fires `onProdutoChanged.reapontarKitsQueReferenciam`, which repoints
 * every kit naming this parent at the child with no stock check. So a kit-named
 * family whose parent still holds available units gets no pointer at all
 * (`planejarPonteiro`'s `residuo-disponivel-no-pai`). The parent's estoque is read
 * only when the planner asks (`provar-residuo`): a stamp is due AND some kit names
 * the produto — bounded by the kit-component set, not the corpus. The retry reuses
 * that one read: estoque rows do not move on the quiet database this runs on, and
 * the retry exists for the CHILD query, which no precondition covers.
 */
async function estamparPonteiro(
  ctx: MigrationContext,
  produtoId: string,
  ponteiroConhecido: string | null,
  nomeadoPorKit: boolean,
  agora: number,
  disponivelLido: number | null = null,
  tentativas = 1,
): Promise<ResultadoPonteiro> {
  const filhos = await filhosAgora(ctx, produtoId, 2);
  let disponivelNoPai = disponivelLido;
  const planejar = (): PlanoDePonteiro =>
    planejarPonteiro({
      produtoId,
      filhoUnicoIdArmazenado: ponteiroConhecido,
      filhos: filhos.map((id) => ({ id })),
      nomeadoPorKit,
      disponivelNoPai,
    });
  let plano = planejar();
  if (plano.tipo === 'provar-residuo') {
    disponivelNoPai = (await lerEstoques(ctx, produtoId)).moveriaTotal;
    plano = planejar();
  }
  if (plano.tipo === 'nada') return plano;
  if (plano.tipo === 'provar-residuo') {
    // Unreachable: the planner asks only while `disponivelNoPai` is null.
    throw new Error(`planejarPonteiro asked for ${produtoId}'s estoque after it was read`);
  }

  const ref = ctx.db.doc(`produtos/${produtoId}`);
  const snap = await ref.get();
  if (!snap.exists || !snap.updateTime) return { tipo: 'conflito' };
  // Re-checked against the FRESH document: a concurrent writer may have stamped
  // the same value between pass 1 and here, and that is a no-op, not a conflict.
  const armazenadoAgora = (snap.data() ?? {}).filhoUnicoId ?? null;
  if (armazenadoAgora === plano.filhoUnicoId) return { tipo: 'nada', motivo: 'ja-correto' };

  const ok = await ctx.writer.updateGuarded(
    ref,
    { filhoUnicoId: plano.filhoUnicoId, ultimaModificacao: FieldValue.maximum(agora) },
    snap.updateTime,
  );
  if (ok) {
    return { tipo: 'estampado', filhoUnicoId: plano.filhoUnicoId, substituiu: plano.substituiu };
  }
  if (tentativas > 0) {
    // ⚠️ The whole derivation, not the write. See the docblock.
    return estamparPonteiro(
      ctx,
      produtoId,
      armazenadoAgora as string | null,
      nomeadoPorKit,
      agora,
      disponivelNoPai,
      tentativas - 1,
    );
  }
  return { tipo: 'conflito' };
}

/**
 * Repoint one kit's composition at the produtos that hold the stock.
 *
 * ⚠️ Both fields in ONE `update`, never two. `componentesKitKeys` is derived from
 * `componentesKit` and feeds an `array-contains`; a document carrying keys that
 * disagree with its map is a state `onProdutoDeleted` and the mirror both go out
 * of their way to make impossible.
 *
 * ## Rule 7 — tier 1, and the concurrent writer is one this run CREATES
 *
 * The map is derived from pass 1's snapshot, minutes old by now, and the same two
 * fields have a live second writer during the run: every pointer stamp phase 1
 * makes on an existing family fires `onProdutoChanged.reapontarKitsQueReferenciam`,
 * which rewrites the kits naming that parent with its own tier-1 update. (A
 * conversion's create fires it too, but no kit names a parent minted a moment
 * ago, so it repoints nothing.) A blind batched `update` from the
 * snapshot would put back whatever the snapshot held over the trigger's write.
 *
 * So the write carries the version the map was READ at (`updateTime` from the
 * pass-1 projection) and a lost precondition re-reads the kit and RE-DERIVES the
 * map with the same resolver — never re-sends the stale one. The usual outcome of
 * that re-derivation is `ja-convergiu`: the trigger already computed the same
 * fixpoint, and nothing is written. One retry; a second loss is reported as
 * `kit-conflito` (re-run `--target kits`), mirroring `estamparPonteiro`.
 *
 * A parent THIS run minted, and a produto it converted, carry
 * `updateTime === null` (never read, or read before the conversion moved its
 * version), so they are read once first. The read is the full document
 * (`ref.get()`), paid only for those kits and for lost races.
 *
 * Dry-run: no writes and no triggers, so there is nothing to race — it answers
 * `escrito` with zero RPCs, as `updateGuarded` alone already would.
 *
 * ⚠️ One RPC per rewritten kit instead of one per 400: a per-document verdict
 * cannot ride a `WriteBatch`, which fails all of its documents together.
 */
type ResultadoKit =
  | { tipo: 'escrito'; de: string[]; plano: ReturnType<typeof reapontarComponentesKit> }
  /** The fresh map already resolves to itself — the trigger got there first. */
  | { tipo: 'ja-convergiu' }
  /** Lost the precondition twice, or the kit vanished. Reported, never silent. */
  | { tipo: 'conflito' };

async function lerKitFresco(
  ctx: MigrationContext,
  produtoId: string,
): Promise<{ componentesKit: Record<string, unknown> | null; updateTime: Timestamp } | null> {
  const snap = await ctx.db.doc(`produtos/${produtoId}`).get();
  if (!snap.exists || !snap.updateTime) return null;
  const mapa = (snap.data() ?? {}).componentesKit;
  return {
    componentesKit:
      mapa != null && typeof mapa === 'object' ? (mapa as Record<string, unknown>) : null,
    updateTime: snap.updateTime,
  };
}

async function reescreverKit(
  ctx: MigrationContext,
  produtoId: string,
  componentesKit: Record<string, unknown> | null,
  updateTime: Timestamp | null,
  resolver: (id: string) => string,
  agora: number,
  tentativas = 1,
): Promise<ResultadoKit> {
  const plano = reapontarComponentesKit(componentesKit as ComponentesKit | null, resolver);
  if (!plano.mudou) return { tipo: 'ja-convergiu' };
  const de = Object.keys(componentesKit ?? {}).sort();
  if (!ctx.apply) return { tipo: 'escrito', de, plano };

  if (updateTime === null) {
    // Minted by this run: read its version once. Not a retry — `tentativas` stays.
    const fresco = await lerKitFresco(ctx, produtoId);
    if (fresco === null) return { tipo: 'conflito' };
    return reescreverKit(
      ctx,
      produtoId,
      fresco.componentesKit,
      fresco.updateTime,
      resolver,
      agora,
      tentativas,
    );
  }

  // ⚠️ Both fields in ONE update — see the docblock above.
  const ok = await ctx.writer.updateGuarded(
    ctx.db.doc(`produtos/${produtoId}`),
    {
      componentesKit: plano.componentesKit,
      componentesKitKeys: plano.componentesKitKeys,
      ultimaModificacao: FieldValue.maximum(agora),
    },
    updateTime,
  );
  if (ok) return { tipo: 'escrito', de, plano };
  if (tentativas <= 0) return { tipo: 'conflito' };

  // ⚠️ The whole derivation from the FRESH map, never the stale one re-sent.
  const fresco = await lerKitFresco(ctx, produtoId);
  if (fresco === null) return { tipo: 'conflito' };
  return reescreverKit(
    ctx,
    produtoId,
    fresco.componentesKit,
    fresco.updateTime,
    resolver,
    agora,
    tentativas - 1,
  );
}

/* -------------------------------------------------------------------------- */
/*                                  Targets                                   */
/* -------------------------------------------------------------------------- */

const ALVOS = ['conversao', 'kits'] as const;
type Alvo = (typeof ALVOS)[number];

/**
 * ⚠️ An unknown `--target` THROWS, and copying the flag without this would be the
 * worst failure this package can have. `runner.ts` accepts any string, so
 * `--target kit` (singular) would select neither phase, write nothing, and exit
 * **0** reporting success — a run that looks done and did not happen.
 */
export function resolverAlvos(brutos: readonly string[]): Alvo[] {
  if (brutos.length === 0) return [...ALVOS];
  const out: Alvo[] = [];
  for (const bruto of brutos) {
    if (!(ALVOS as readonly string[]).includes(bruto)) {
      throw new MigrationArgError(
        `--target desconhecido: "${bruto}". Conhecidos: ${ALVOS.join(', ')}.`,
      );
    }
    const alvo = bruto as Alvo;
    if (!out.includes(alvo)) out.push(alvo);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/*                                    Run                                     */
/* -------------------------------------------------------------------------- */

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/**
 * What phase 1 decided for one root — handed back to the run so it can log and
 * count in KEY order once the block settles, whatever order the roots finished in.
 */
type RegistroRaiz =
  | { tipo: 'ponteiro'; produtoId: string; resultado: ResultadoPonteiro }
  | { tipo: 'pular'; produtoId: string; motivo: MotivoPular }
  | { tipo: 'converter'; produtoId: string; plano: PlanoConverter }
  | {
      tipo: 'conversao-conflito';
      produtoId: string;
      motivo: 'conversao-conflito' | 'pai-ja-existe';
      /** The parent the refused attempt would have created, when it got that far. */
      paiId: string | null;
    };

/**
 * Phase 1 for ONE root: reads, decision, and its own write(s). Safe to run
 * concurrently with other roots — see the module header for why the write sets
 * are disjoint. `anotar` records the decision BEFORE the conversion's commit, so a
 * commit that fails still leaves its intent in the JSONL, as the sequential loop
 * did.
 */
async function processarRaiz(
  ctx: MigrationContext,
  produtoId: string,
  temFilhosNoCorpus: boolean,
  ponteiroArmazenado: string | null,
  nomeadoPorKit: boolean,
  agora: number,
  anotar: (registro: RegistroRaiz) => void,
): Promise<void> {
  // ⚠️ NOT a blind skip any more. Nothing else ever backfills `filhoUnicoId`
  // on a family that already exists — its four writers all fire on a WRITE and
  // `apps/functions` only reads it — so a family publish created before #1398
  // would otherwise keep a null pointer for ever, resolve to the parent whose
  // stock publish already moved, and read 0 in every kit naming it.
  if (temFilhosNoCorpus) {
    const resultado = await estamparPonteiro(
      ctx,
      produtoId,
      ponteiroArmazenado,
      nomeadoPorKit,
      agora,
    );
    anotar({ tipo: 'ponteiro', produtoId, resultado });
    return;
  }

  const resultado = await converterRaiz(ctx, produtoId, agora, (plano) =>
    anotar({ tipo: 'converter', produtoId, plano }),
  );
  if (resultado.tipo === 'pular') {
    anotar({ tipo: 'pular', produtoId, motivo: resultado.motivo });
  } else if (resultado.tipo === 'conflito') {
    // Overwrites the intent recorded before the refused commit.
    anotar({
      tipo: 'conversao-conflito',
      produtoId,
      motivo: resultado.motivo,
      paiId: resultado.paiId,
    });
  }
}

/** Phase 1's root concurrency is the only knob; everything else is the contract. */
export interface OpcoesDaConversao {
  concorrencia: number;
}

export function criarRun(
  opcoes: OpcoesDaConversao,
): (ctx: MigrationContext) => Promise<MigrationSummary> {
  return (ctx) => executar(ctx, opcoes);
}

async function executar(
  ctx: MigrationContext,
  opcoes: OpcoesDaConversao,
): Promise<MigrationSummary> {
  // ONE clock for the whole run, so every document this pass writes carries the
  // same stamp and the batch is orderable against neighbouring runs. Also what
  // makes a re-run's `FieldValue.maximum` a no-op rather than a churn write.
  const agora = Date.now();
  const alvos = resolverAlvos(ctx.args.targets);
  log(
    `[produto-sem-variacoes] fases: ${alvos.join(', ')}; stamp ${agora}; ` +
      `concorrência ${opcoes.concorrencia}`,
  );

  const corpus = await lerCorpus(ctx);
  log(
    `[produto-sem-variacoes] ${corpus.lidos} produto(s) lido(s); ${corpus.raizes.length} raiz(es); ` +
      `${corpus.filhosPorPai.size} já são família; ${corpus.kits.length} produto(s) com composição`,
  );

  /**
   * Every produto some kit's map names — phase 1's residue decision and phase 2's
   * guard both read it.
   *
   * ⚠️ Built from `corpus.kits` alone, BEFORE phase 1, and that is complete: the
   * only kits phase 1 adds are the PARENTS it mints, and `montarPaiDoMembroUnico`
   * copies the existing document's map verbatim — a document already in
   * `corpus.kits` — so they name no produto this set lacks.
   */
  const nomeadosPorKit = new Set<string>();
  for (const kit of corpus.kits) {
    for (const chave of Object.keys(kit.componentesKit ?? {})) nomeadosPorKit.add(chave);
  }

  /* ---------------------------------------------------------------------- */
  /*        The sellable unit of every produto — phase 2's whole input       */
  /* ---------------------------------------------------------------------- */

  /**
   * ⚠️ Seeded from the OBSERVED child set, never from the stored `filhoUnicoId`.
   *
   * The pointer is a denormalisation with nothing keeping it honest, and
   * `unidadeVendavel`'s own guard only covers the child direction — it cannot
   * tell "this parent names one of its three children". Baking a drifted pointer
   * into every kit map would make it permanent, so the live child set decides and
   * the disagreement is reported.
   *
   * ⚠️ Absent means "resolves to ITSELF" — and that is now the answer for every
   * produto the conversion touches. The existing document BECOMES the sellable
   * unit and keeps its id, so a kit naming it is already right: the conversion
   * adds nothing here, and phase 2 rewrites no map for it. What phase 2 still
   * repoints is the families that ALREADY existed (a kit naming the parent of a
   * family of one) — the conversion never creates that shape around an id a kit
   * already names.
   */
  const unidades = new Map<string, string>();
  let ponteirosAusentes = 0;
  let ponteirosDivergentes = 0;
  for (const [id] of corpus.raizes) {
    const filhos = corpus.filhosPorPai.get(id) ?? [];
    const derivado = derivarFilhoUnico(filhos.map((f) => ({ id: f })));
    if (derivado !== null && derivado !== id) unidades.set(id, derivado);
    const armazenado = corpus.ponteiroArmazenado.get(id) ?? null;
    if (armazenado === derivado) continue;
    if (armazenado === null) ponteirosAusentes += 1;
    else ponteirosDivergentes += 1;
  }

  const pulados = new Map<MotivoPular, number>();
  const semPonteiro = new Map<MotivoSemPonteiro, number>();
  let convertidos = 0;
  let estampados = 0;
  let conflitosDePonteiro = 0;
  let conflitosDeConversao = 0;
  let paisJaExistentes = 0;

  /**
   * ⚠️ The PARENTS phase 1 mints, so phase 2 can rewrite their maps too.
   *
   * `montarPaiDoMembroUnico` copies `componentesKit` from the existing document
   * VERBATIM, and the parent is written after `lerCorpus` already returned — so
   * it is invisible to the walk. When that map names a family that already
   * existed, phase 2 rewrites the existing document's map (it is in the corpus);
   * leave the parent out and it keeps naming the old key while its sole member
   * names the new one. The next parent edit then reads the mismatch as operator
   * divergence and freezes the four kit fields for the life of the produto. Its
   * map IS the member's pre-rewrite map, so it folds to exactly the same answer.
   */
  const kitsMintados: KitDoCorpus[] = [];
  /** Pass 1's kit entries by produto id — a conversion invalidates its version. */
  const kitPorId = new Map(corpus.kits.map((k) => [k.produtoId, k]));

  /**
   * Log and count one root's decision. Runs in KEY order after its block
   * settles, on the single JS thread, so the counters and maps need no care.
   */
  const registrar = (registro: RegistroRaiz): void => {
    const { produtoId } = registro;
    if (registro.tipo === 'ponteiro') {
      const { resultado } = registro;
      if (resultado.tipo === 'estampado') {
        estampados += 1;
        unidades.set(produtoId, resultado.filhoUnicoId);
        ctx.sink.change(
          `produtos/${produtoId}`,
          'filhoUnicoId',
          resultado.substituiu,
          resultado.filhoUnicoId,
        );
      } else if (resultado.tipo === 'conflito') {
        conflitosDePonteiro += 1;
        ctx.sink.skip(`produtos/${produtoId}`, 'filhoUnicoId', null, 'ponteiro-conflito');
      } else {
        semPonteiro.set(resultado.motivo, (semPonteiro.get(resultado.motivo) ?? 0) + 1);
        // ⚠️ The FRESH read outranks the seed. Pass 1 ran minutes ago; if a
        // sibling has appeared since, this produto is a family of many and must
        // resolve to ITSELF — a script cannot choose which variation a kit means.
        // `residuo-disponivel-no-pai` lands here too: its kits stay on the parent
        // that holds the units, and phase 2 must not repoint them either.
        if (resultado.motivo !== 'ja-correto') unidades.delete(produtoId);
        ctx.sink.skip(`produtos/${produtoId}`, 'filhoUnicoId', null, resultado.motivo);
      }
      return;
    }
    if (registro.tipo === 'pular') {
      pulados.set(registro.motivo, (pulados.get(registro.motivo) ?? 0) + 1);
      ctx.sink.skip(`produtos/${produtoId}`, 'filhoUnicoId', null, registro.motivo);
      return;
    }

    if (registro.tipo === 'conversao-conflito') {
      if (registro.motivo === 'pai-ja-existe') paisJaExistentes += 1;
      else conflitosDeConversao += 1;
      ctx.sink.skip(`produtos/${produtoId}`, 'paiId', registro.paiId, registro.motivo);
      return;
    }

    // ⚠️ No `unidades` entry: the existing document IS the sellable unit and keeps
    // its id, so every kit naming it already resolves to the right produto.
    const { plano } = registro;
    convertidos += 1;
    // ⚠️ The conversion just updated this document, so the version pass 1 read its
    // map at is stale: phase 2's guarded rewrite would lose to the run's OWN write
    // and spend its one retry on it. `null` makes `reescreverKit` read it fresh.
    const kitDoProduto = kitPorId.get(produtoId);
    if (kitDoProduto !== undefined) {
      kitDoProduto.updateTime = null;
      // It is a child from here on, so the split reads as a census run AFTER
      // `--apply` would read it, on a dry run too.
      kitDoProduto.paiId = plano.paiId;
    }
    const mapa = plano.paiDoc.componentesKit;
    if (mapa != null && typeof mapa === 'object') {
      kitsMintados.push({
        produtoId: plano.paiId,
        componentesKit: mapa as Record<string, unknown>,
        updateTime: null,
        paiId: null,
        ehKit: plano.paiDoc.ehKit,
        ehKitVirtual: plano.paiDoc.ehKitVirtual,
        mintado: true,
      });
    }
    ctx.sink.change(`produtos/${plano.paiId}`, 'filhoUnicoId', null, produtoId);
    ctx.sink.change(`produtos/${produtoId}`, 'paiId', null, plano.paiId);
  };

  if (alvos.includes('conversao')) {
    for (let inicio = 0; inicio < corpus.raizes.length; inicio += BLOCO_DE_RAIZES) {
      const bloco = corpus.raizes.slice(inicio, inicio + BLOCO_DE_RAIZES);
      const registros: Array<RegistroRaiz | undefined> = Array.from(
        { length: bloco.length },
        () => undefined,
      );
      const { primeiraFalha } = await emPiscinaOrdenada(
        bloco,
        opcoes.concorrencia,
        ([produtoId], indice) =>
          processarRaiz(
            ctx,
            produtoId,
            (corpus.filhosPorPai.get(produtoId) ?? []).length > 0,
            corpus.ponteiroArmazenado.get(produtoId) ?? null,
            nomeadosPorKit.has(produtoId),
            agora,
            (registro) => {
              registros[indice] = registro;
            },
          ),
      );
      // KEY order, after every started root settled — including on failure, so
      // the JSONL records each intent whose commit was already on the wire.
      for (const registro of registros) if (registro !== undefined) registrar(registro);
      if (primeiraFalha !== undefined) throw primeiraFalha.reason;
    }
  }

  /* ---------------------------------------------------------------------- */
  /*     Phase 2 — every kit map names the produto that holds the stock      */
  /* ---------------------------------------------------------------------- */

  let kitsReescritos = 0;
  let kitsJaConvergidos = 0;
  let kitsEmConflito = 0;
  const familiaDeMuitos: ComponenteDeMuitos[] = [];
  let colisoesSomadas = 0;
  let colisoesRecusadas = 0;

  let naoReapontadosPorResiduo = 0;

  if (alvos.includes('kits')) {
    /**
     * ⛔ **"Family of one" is not "the child holds the stock", and only the
     * CONVERSION arm makes it true.**
     *
     * `unidades` is seeded from the observed child set, so it also covers families
     * that already existed — and `estamparPonteiro` deliberately moves no stock
     * for those. Repointing one whose available units are still on the PARENT
     * turns a working kit into a broken one, because the two paths that matter
     * have no fallback: `bulkEstoquePlan`'s component join is
     * `estoques.parentId equalAny componentesKitKeys`, so the child's missing row
     * scores 0 and the sweep PUSHES that 0 to ML; and `calcularAlteracoesEstoque`
     * keys the delta on the raw map key, so the sale creates the child's row at
     * `0 - qty` while the parent's units sit untouched. Both are the failures this
     * script exists to remove, produced by the fix. (`useEstoqueDisponivel`'s
     * family fallback covers only the web badge.)
     *
     * So a family must PROVE the invariant already holds before its kits move:
     * the parent must hold no available units. A produto the conversion touched
     * never reaches this loop — it resolves to itself and has no `unidades` entry.
     *
     * ⚠️ Phase 1 already took this decision for every family whose pointer it
     * would have MOVED (`residuo-disponivel-no-pai`, before the stamp that fires
     * `onProdutoChanged`), and dropped those from `unidades`. What still reaches
     * this loop is the families phase 1 wrote nothing for — `ja-correto`, stamped
     * earlier by VariationManager, publish or the importer — and every family
     * under `--target kits` alone.
     *
     * ⚠️ The read is paid only for a produto some kit actually names, which is
     * what keeps this `O(kit components)` rather than `O(corpus)`.
     */
    for (const produtoId of [...unidades.keys()]) {
      if (!nomeadosPorKit.has(produtoId)) continue;
      const noPai = await lerEstoques(ctx, produtoId);
      if (noPai.moveriaTotal <= 0) continue;
      unidades.delete(produtoId);
      naoReapontadosPorResiduo += 1;
      ctx.sink.skip(`produtos/${produtoId}`, 'componentesKit', null, 'residuo-disponivel-no-pai');
    }

    const resolver = (id: string): string => unidades.get(id) ?? id;
    const nFilhosDe = (id: string): number => (corpus.filhosPorPai.get(id) ?? []).length;
    for (const kit of [...corpus.kits, ...kitsMintados]) {
      // A component that is a family of MANY is left alone and COUNTED, by the
      // role of the produto that owns the map: no script can pick which variation
      // a kit means, and on a multi-child kit root it is the expected shape.
      familiaDeMuitos.push(
        ...componentesDeMuitos(
          {
            kitId: kit.produtoId,
            paiId: kit.paiId,
            nFilhos: kit.mintado ? 1 : nFilhosDe(kit.produtoId),
            ehKit: kit.ehKit,
            ehKitVirtual: kit.ehKitVirtual,
            componentesKit: kit.componentesKit,
          },
          nFilhosDe,
        ),
      );

      const plano = reapontarComponentesKit(kit.componentesKit as ComponentesKit | null, resolver);
      for (const colisao of plano.colisoes) {
        if (colisao.quantidadeSomada === null) {
          colisoesRecusadas += 1;
          ctx.sink.skip(
            `produtos/${kit.produtoId}`,
            'componentesKit',
            colisao.de,
            'colisao-com-limitarEstoque-divergente',
          );
        } else {
          colisoesSomadas += 1;
        }
      }
      if (!plano.mudou) continue;

      // ⛔ Sequential, after phase 1 settled. Tier 1 per kit — see `reescreverKit`.
      const resultado = await reescreverKit(
        ctx,
        kit.produtoId,
        kit.componentesKit,
        kit.updateTime,
        resolver,
        agora,
      );
      if (resultado.tipo === 'escrito') {
        kitsReescritos += 1;
        // ⚠️ The WHOLE resulting map, not just the moved key. A summed collision is
        // the one part of this that can silently lose data, so it has to be readable
        // out of the log rather than inferred from a key list.
        ctx.sink.change(
          `produtos/${kit.produtoId}`,
          'componentesKit',
          resultado.de,
          resultado.plano.componentesKit,
        );
      } else if (resultado.tipo === 'ja-convergiu') {
        kitsJaConvergidos += 1;
        ctx.sink.skip(`produtos/${kit.produtoId}`, 'componentesKit', null, 'kit-ja-reapontado');
      } else {
        kitsEmConflito += 1;
        ctx.sink.skip(`produtos/${kit.produtoId}`, 'componentesKit', null, 'kit-conflito');
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /*                               The report                               */
  /* ---------------------------------------------------------------------- */

  // ⚠️ Nothing here is a rounding note. Every number is either work done or work
  // LEFT — a silent cap reads as "covered everything" when it did not.
  if (alvos.includes('conversao')) {
    log(
      `[produto-sem-variacoes] convertidos: ${convertidos} (pai novo criado; estoque, reservas, ` +
        `histórico, kits e pedidos continuam no produto existente, que virou o filho único)`,
    );
    if (conflitosDeConversao > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${conflitosDeConversao} produto(s) NÃO convertidos — mudaram ` +
          `duas vezes durante a escrita, ou sumiram. Nada foi sobrescrito; rode de novo`,
      );
    }
    if (paisJaExistentes > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${paisJaExistentes} produto(s) NÃO convertidos — já existe um ` +
          `documento no id do pai novo e o produto não é filho dele. Um humano precisa olhar`,
      );
    }
    log(`[produto-sem-variacoes] ponteiros filhoUnicoId estampados: ${estampados}`);
    if (conflitosDePonteiro > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${conflitosDePonteiro} ponteiro(s) NÃO estampados — o produto ` +
          `mudou durante a escrita. Rode de novo: nada foi sobrescrito`,
      );
    }
    const porResiduo = semPonteiro.get('residuo-disponivel-no-pai') ?? 0;
    if (porResiduo > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${porResiduo} família(s) que já existiam NÃO receberam ` +
          `filhoUnicoId: um kit as nomeia e o pai ainda guarda unidades DISPONÍVEIS — o ponteiro ` +
          `dispararia o reaponte dos kits (onProdutoChanged) para um filho sem estoque. Mova o ` +
          `resíduo (aba Estoque do produto) e rode de novo`,
      );
    }
    for (const [motivo, n] of [...pulados].sort()) {
      log(`[produto-sem-variacoes] pulados (${motivo}): ${n}`);
    }
    for (const [motivo, n] of [...semPonteiro].sort()) {
      log(`[produto-sem-variacoes] já era família, sem ponteiro novo (${motivo}): ${n}`);
    }
  }

  log(
    `[produto-sem-variacoes] ponteiros que faltavam: ${ponteirosAusentes}; ` +
      `divergentes do conjunto vivo de filhos: ${ponteirosDivergentes}`,
  );

  if (alvos.includes('kits')) {
    log(`[produto-sem-variacoes] composições reapontadas: ${kitsReescritos}`);
    if (kitsJaConvergidos > 0) {
      log(
        `[produto-sem-variacoes] composições que o gatilho onProdutoChanged já tinha reapontado ` +
          `(nada escrito): ${kitsJaConvergidos}`,
      );
    }
    if (kitsEmConflito > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${kitsEmConflito} composição(ões) NÃO reescritas — o kit mudou ` +
          `duas vezes durante a escrita. Nada foi sobrescrito; rode de novo com --target kits`,
      );
    }
    log(`[produto-sem-variacoes] componentes que colidiram e foram SOMADOS: ${colisoesSomadas}`);
    if (colisoesRecusadas > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${colisoesRecusadas} colisão(ões) RECUSADAS — os dois ` +
          `componentes discordam em limitarEstoque e não há soma correta. Ficaram como estavam; ` +
          `um humano precisa escolher`,
      );
    }
    if (naoReapontadosPorResiduo > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${naoReapontadosPorResiduo} família(s) que já existiam NÃO ` +
          `tiveram seus kits reapontados: o pai ainda guarda unidades DISPONÍVEIS, e apontar o ` +
          `kit para o filho publicaria 0 no ML e venderia contra uma linha inexistente. ` +
          `Mova o resíduo (aba Estoque do produto) e rode de novo com --target kits`,
      );
    }
    if (familiaDeMuitos.length > 0) {
      log(
        `[produto-sem-variacoes] ⚠️ ${familiaDeMuitos.length} componente(s) apontam para uma ` +
          `família de VÁRIOS filhos e ficaram como estavam — nenhum script escolhe qual variação ` +
          `o kit quer. Pelo papel do produto dono da composição:`,
      );
      for (const linha of linhasDoResumoDeMuitos(familiaDeMuitos)) log(linha);
      log(
        `[produto-sem-variacoes] lista caso a caso dos papéis a REVISAR (só leitura): ` +
          `audit:produto-sem-variacoes --target familia-de-muitos`,
      );
    }
    if (!ctx.apply) {
      log(
        `[produto-sem-variacoes] ⚠️ dry-run: os pais da fase 1 não foram criados, então as ` +
          `composições deles acima ainda não existem no corpus. São a PREVISÃO de um --apply`,
      );
    }
  }

  return {
    // Produtos the pass-1 walk read — the census's `corpus.produtos.length`. The
    // per-candidate reads of pass 2 (channel links, child re-checks, the fresh
    // document, estoques for the residue proofs) are not in it.
    docsScanned: corpus.lidos,
    // ⚠️ OPERATIONS, not distinct documents: conversions + pointer stamps + kit
    // rewrites. One conversion writes the new parent and the existing document
    // and counts 1; a converted produto whose map is rewritten counts again.
    docsChanged: convertidos + estampados + kitsReescritos,
  };
}

/** The run at the default concurrency — what the tests and an importer get. */
const run = criarRun({ concorrencia: CONCORRENCIA_PADRAO });

if (isMainModule(import.meta.url)) {
  const { concorrencia, resto } = parseArgsDaConversao(process.argv.slice(2));
  await runMigration('produto-sem-variacoes', criarRun({ concorrencia }), resto);
}

export { run };
