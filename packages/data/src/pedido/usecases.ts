import {
  freteIncidenteBloqueado,
  type Incidente,
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  MODALIDADE_FRETE,
  bloqueioFinalizarAtivo,
  coberturaDoPedido,
  estadoPedidoSchema,
  isFreteMarketplaceOwned,
  podeAutorizarDespacho,
  seedFreteInicial,
  travarInclusaoProduto,
  valorDevolvido,
  valuesEqual,
  type BloqueioPedido,
  type EstadoFrete,
  type EstadoPedido,
  type FreteDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import { CAMPOS_ESTOQUE_SYNC } from './estoquePlan';
import {
  aplicarPlanoDeCopiaAoPatch,
  buildEnderecoCopyOps,
  enderecoCopyReadPaths,
  type PedidoEnderecoCopyPlan,
} from './enderecoCopy';
import type { PedidoDataPort, PedidoDocData, PedidoWriteOp } from './port';

/**
 * Money caches the legacy factory derives — never edited directly, so they ride
 * the patch only when their inputs (items / desconto / frete / devolução)
 * changed. Kept in sync with `derivePedidoTotals` (`@delfrance/schemas`).
 */
const DERIVED_CACHES = ['valorCobrado'] as const;

/**
 * Form-only / transient keys that must never reach the pedido doc: the
 * synthetic flat-items array, the persisted error, and the page-model transient
 * validation context (`id` / `ehSaidaOriginal`).
 */
const NON_DOC_KEYS = new Set(['_itensFlat', 'error', 'id', 'ehSaidaOriginal']);

/**
 * Build the **partial** Firestore patch for a pedido update from the resolved
 * (validate-what-you-save) form values + RHF's `dirtyFields`. Only the fields
 * the user actually touched are written — never the whole document (the legacy
 * app overwrote everything, clobbering concurrent edits to untouched fields).
 *
 * Items and the money caches are derived, not bound to inputs, so they don't
 * appear in `dirtyFields` on their own: when the items field (`_itensFlat`),
 * `descontoTotal`, `freteInicial` or `itensDevolvidos` is dirty we pull the
 * recomputed `itens` / `itensIds` and the derived caches from `values` (which
 * the resolver already filled via `derivePedidoTotals`).
 *
 * Pure — no clock. `savePedido` stamps `ultimaModificacao` at commit time, after
 * the no-op check, mirroring `ui/object/saveRecord`.
 */
export function buildPedidoPatch(
  values: Pedido,
  dirtyFields: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const docValues = values as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const isDirty = (k: string): boolean => Boolean(dirtyFields[k]);

  const itemsDirty = isDirty('_itensFlat') || isDirty('itens');
  const devolucaoDirty = isDirty('itensDevolvidos');
  const totalsDirty =
    itemsDirty || devolucaoDirty || isDirty('descontoTotal') || isDirty('freteInicial');

  for (const key of Object.keys(dirtyFields)) {
    if (NON_DOC_KEYS.has(key)) continue;
    // itens / itensIds and the derived caches are added by the branches below so
    // they reflect the recomputed values, not the (stale) form-state copy.
    if (key === 'itens' || key === 'itensIds') continue;
    if ((DERIVED_CACHES as readonly string[]).includes(key)) continue;
    if (key in docValues) patch[key] = docValues[key];
  }

  if (itemsDirty) {
    patch.itens = docValues.itens;
    patch.itensIds = docValues.itensIds;
  }
  if (devolucaoDirty) {
    patch.itensDevolvidos = docValues.itensDevolvidos;
  }
  if (totalsDirty) {
    for (const cache of DERIVED_CACHES) patch[cache] = docValues[cache];
  }

  return patch;
}

/** Thrown when a save's dirty patch is empty (nothing to persist). */
export class PedidoNothingChangedError extends Error {
  constructor() {
    super('Nenhuma alteração para salvar.');
    this.name = 'PedidoNothingChangedError';
  }
}

/**
 * Thrown when the pedido changed in Firestore since it was loaded — the
 * optimistic-concurrency guard (legacy `cadastroPedidoProvider.save`'s re-read).
 * Carries the current doc (null when the doc was deleted) so the UI can show the
 * conflict (F3 modal); the message is tailored to the deleted vs edited case.
 */
export class PedidoConflictError extends Error {
  constructor(readonly current: PedidoDocData) {
    super(
      current === null
        ? 'O pedido não existe mais — pode ter sido excluído. Recarregue a lista.'
        : 'O pedido foi alterado por outra pessoa. Recarregue antes de salvar.',
    );
    this.name = 'PedidoConflictError';
  }
}

/**
 * Fields excluded from the concurrency snapshot.
 *
 * THE RULE: a field is excluded **iff no interactive editor in this application
 * can author it** — a stamp, an event-clock watermark, or state a trigger owns.
 * Everything else still conflicts, including fields the operator is not
 * currently saving: that is the whole point of comparing a snapshot rather than
 * a timestamp (see `remotelyChangedFields`).
 *
 * The rule is not new policy; it is what already produced every entry here:
 *
 *  - `ultimaModificacao` / `timestamp` — stamps, not user data.
 *  - `lastMarketplaceUpdate` (#791) — the marketplace event-clock watermark, so
 *    it moves whenever a channel import runs. While it was compared, any such
 *    import hard-failed the save of an operator who merely had the pedido editor
 *    open, with a conflict modal naming a field they cannot see or edit.
 *  - `CAMPOS_ESTOQUE_SYNC` (#972) — the same failure, one trigger later. The
 *    pedido→estoque sync writes these back seconds after the save that triggered
 *    it and does NOT stamp `ultimaModificacao`, so this compare was the only
 *    thing that saw the write-back. `estoqueAplicado` is in
 *    `pedidoMeta.serverOwnedFields` (the rules DENY the client writing it) and
 *    the two markers are read-only in the Estoque tab, so `buildPedidoPatch` can
 *    never carry any of them — excluding them removes a false conflict without
 *    opening an overwrite.
 *  - The marketplace dispute overlay (#1322) — the same failure a second
 *    trigger later. `onIncidenteBloqueioSync` writes these three whenever a
 *    claim opens, closes or is released, which is entirely outside the
 *    operator's session, and it deliberately does NOT stamp
 *    `ultimaModificacao` (for exactly this reason). All three are in
 *    `pedidoMeta.serverOwnedFields`, so the rules deny the client writing them
 *    and `buildPedidoPatch` can never carry one.
 *
 * ⚠️ What keeps this honest: `CAMPOS_OBSERVADOS ∩ CAMPOS_ESTOQUE_SYNC = ∅` in
 * the sync (pinned by its own test), so the operator-visible CAUSE of a stock
 * movement — `estado`, `itens`, `ehSaida` — is still compared and still
 * conflicts.
 */
const CONCURRENCY_IGNORE = new Set<string>([
  'ultimaModificacao',
  'timestamp',
  'lastMarketplaceUpdate',
  ...CAMPOS_ESTOQUE_SYNC,
  'disputaAbertaEm',
  'devolucaoAbertaEm',
  'bloqueiosLiberados',
  // The Desvincular NF-e links — server-owned, written only by apps/nfe's move.
  // An operator with the pedido open while a colleague unlinks its NF-e must
  // not get a conflict modal naming a field no editor can author.
  'nfeDesvinculadaDe',
  'nfesDesvinculadas',
  // The marketplace lifecycle flag + the buyer-capture diary (#1513, step 5) —
  // the same failure as the three above, one importer later. `marketplace`
  // mirrors the provider's own `order_status` and `capturaComprador` records
  // what a masked buyer refused; neither is authorable in the pedido editor
  // (`buildPedidoPatch` has no control that emits either key), and the Shopee
  // importer writes them on EVERY delivery of an order — a push, a Cloud Tasks
  // retry, the sweep, the backfill. Without these two, an operator with the
  // pedido open gets a conflict modal naming a field they can neither see nor
  // edit, several times per order.
  //
  // ⚠️ Unlike the three above, these are NOT in `pedidoMeta.serverOwnedFields`
  // — the rules DO let a client write them (they gate nothing; see the schema
  // docblocks). The ignore is therefore about authorship, exactly as the rule
  // at the top of this list states it: no interactive editor authors them.
  'marketplace',
  'capturaComprador',
  // Removed money fields — the five derived caches (#796) below, then the four
  // aggregate pass-throughs (#1151) after them. `baseline`/`current` are NOT raw
  // `snap.data()` — `PedidoDocData`'s contract (`port.ts`) requires the
  // parsed wire shape, and the client adapter gets that "for free by reading
  // through the Zod converter" (`clientPort.ts`'s `updatePedido` reads via
  // `pedidoCollection.docRef`, whose `fromFirestore` is `parseSoftRead`;
  // `EditarPedidoView.tsx`'s baseline comes from the same converter via
  // `useDocSnapshot`). Since #462 dropped `.passthrough()`, `parseSoftRead`
  // now strips these five from BOTH sides on the common path — a doc that
  // parses successfully — so on that path they can no longer produce a diff
  // at all; migrated pedidos still carry all five in the raw Firestore
  // document (recomputed by the legacy `Pedido.factory` on every integral
  // save it ever made), but the converter removes them before either side
  // reaches this diff. This entry keeps mattering only on the narrower path
  // where `parseSoftRead` falls back to the RAW doc on one side (a doc that
  // fails validation) but not the other, which can still expose a
  // stale/mismatched value here. Without this ignore, either path could
  // surface a conflict modal naming a field the operator cannot see or have
  // authored, which is exactly the question this set answers. The same holds
  // for the four below, which #1151 removed for a different reason but which
  // reach this diff by the identical route.
  'valorCusto',
  'valorFreteInicial',
  'custoFreteInicial',
  'valorDevolucao',
  'valorCustoDevolvidos',
  // The four aggregate pass-throughs (#1151), here for exactly the mechanism
  // spelled out above and no other: they were never derived from this document
  // (a pipeline aggregates `incidentes` / `orderML` at read time instead), but
  // the migrated corpus still stores them, nothing in this app has ever written
  // one, and no interactive editor can author one — so a value surfacing on the
  // raw-fallback path could only ever raise a conflict modal naming a field the
  // operator cannot see.
  'valorComissoes',
  'valorDespesasIncidentes',
  'valorFretesIncidentes',
  'impostos',
]);

/**
 * Is a remote change to `field` something the operator could have authored, and
 * therefore worth interrupting them over? Exposed for the drift test that pins
 * `serverOwnedFields ⊆ ignored` — the guard itself uses it directly.
 */
export function isIgnoredForConcurrency(field: string): boolean {
  return CONCURRENCY_IGNORE.has(field);
}

/**
 * Field keys whose value changed between the doc as loaded into the editor
 * (`baseline`) and the doc now in Firestore (`current`) — i.e. what someone (or
 * something) else changed since the editor opened. Structural + order-independent
 * (`valuesEqual`); metadata stamps are ignored.
 *
 * This is the heart of the guard: comparing a SNAPSHOT, not just
 * `ultimaModificacao`, is what lets it catch raw backend edits (a Firebase
 * console / script change that never stamps `ultimaModificacao`) — exactly the
 * case a timestamp-only check silently misses.
 */
export function remotelyChangedFields(
  baseline: Record<string, unknown>,
  current: Record<string, unknown>,
): string[] {
  const keys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (isIgnoredForConcurrency(key)) continue;
    if (!valuesEqual(baseline[key], current[key])) changed.push(key);
  }
  return changed;
}

/**
 * Persist a pedido patch with a SNAPSHOT optimistic-concurrency guard. Inside a
 * transaction it re-reads the doc and aborts (`PedidoConflictError`) when any
 * field differs from `baseline` (the doc as it was loaded into the editor) —
 * porting the legacy `cadastroPedidoProvider.save` "if changed since load,
 * abort". Unlike a bare `ultimaModificacao` check, this catches backend edits
 * that never stamp the timestamp.
 *
 * There is no "force" escape hatch: F3's "salvar mesmo assim" overrides a
 * conflict by re-calling with `baseline` set to the version the user JUST
 * reviewed — so a *further* edit landing after the review is still caught instead
 * of clobbered blindly. Always stamps a fresh `ultimaModificacao` on the write
 * (after the no-op check, so an unchanged save still throws
 * `PedidoNothingChangedError`).
 *
 * Returns what the committed write did to the two inputs of the payment-driven
 * estado rule — see {@link SavePedidoResultado} / {@link deveReconciliarAposSalvar}.
 */
export async function savePedido(
  port: PedidoDataPort,
  args: {
    pedidoId: string;
    patch: Record<string, unknown>;
    /** The pedido document as loaded into the editor — the concurrency baseline. */
    baseline: Record<string, unknown>;
    /** Confirmed address copies to commit in the same transaction, if any. */
    enderecoCopyPlan?: PedidoEnderecoCopyPlan | null;
  },
): Promise<SavePedidoResultado> {
  if (Object.keys(args.patch).length === 0) throw new PedidoNothingChangedError();

  // Reassigned on EVERY run of `apply`: a transaction retry re-runs the callback
  // against a fresh read, and only the last run is the one that committed.
  const lido: { current?: Record<string, unknown>; patch?: Record<string, unknown> } = {};
  if (args.enderecoCopyPlan) {
    const pedidoPath = `pedidos/${args.pedidoId}`;
    await port.transact({
      reads: [pedidoPath, ...enderecoCopyReadPaths(args.enderecoCopyPlan)],
      apply(docs) {
        const current = docs.get(pedidoPath) ?? null;
        if (current === null) throw new PedidoConflictError(null);
        if (remotelyChangedFields(args.baseline, current).length > 0) {
          throw new PedidoConflictError(current);
        }
        lido.current = current;
        const patch = aplicarPlanoDeCopiaAoPatch(
          args.patch,
          { ...current, ...args.patch } as unknown as Pedido,
          args.enderecoCopyPlan,
        );
        lido.patch = patch;
        const now = port.now();
        return [
          ...buildEnderecoCopyOps(args.enderecoCopyPlan, docs, now),
          {
            type: 'update',
            path: pedidoPath,
            data: { ...patch, ultimaModificacao: now },
          },
        ];
      },
    });
  } else {
    await port.updatePedido(args.pedidoId, (current) => {
      if (current === null) throw new PedidoConflictError(null);
      if (remotelyChangedFields(args.baseline, current).length > 0) {
        throw new PedidoConflictError(current);
      }
      lido.current = current;
      return { ...args.patch, ultimaModificacao: port.now() };
    });
  }
  if (lido.current === undefined) {
    // A port that resolves without running `apply` broke its contract — there is
    // no committed read to answer from, and guessing would decide a reconcile.
    throw new Error('savePedido: updatePedido resolved without running apply');
  }
  return resultadoDoSave(lido.patch ?? args.patch, lido.current);
}

/**
 * What a committed {@link savePedido} did to the two inputs of the
 * payment-driven estado rule (`nextPedidoEstado`), read off the SAME transaction
 * that committed it (#703).
 */
export interface SavePedidoResultado {
  /**
   * The total OR the devolução credit moved: `valorCobrado` rode the patch AND
   * differs from the stored value it replaced, or `itensDevolvidos` rode it AND
   * the credit they add to the paid side (`valorDevolvido`,
   * `packages/schemas/src/pedido/pureLogic/cobertura.ts`) differs from the stored
   * one. `buildPedidoPatch` adds `valorCobrado` whenever items / desconto / frete
   * / devolução are dirty, including an edit the operator reverted — so presence
   * alone proves nothing and the stored value is the comparison. The credit needs
   * its own arm because `valorCobrado` stays GROSS: an edit that only adds or
   * removes returned items leaves it untouched while moving what the payments are
   * measured against.
   */
  totalMudou: boolean;
  /**
   * The estado the pedido holds after the write: the patch's when it carried
   * one, else the stored one. `null` when neither is a valid `EstadoPedido`.
   */
  estadoGravado: EstadoPedido | null;
}

function resultadoDoSave(
  patch: Record<string, unknown>,
  current: Record<string, unknown>,
): SavePedidoResultado {
  // A plain `!==`, never a fold: a false "changed" costs one idempotent
  // reconcile that writes nothing, while a false "unchanged" is the stale estado
  // this result exists to prevent.
  const totalMudou =
    ('valorCobrado' in patch && patch.valorCobrado !== current.valorCobrado) ||
    creditoDeDevolucaoMudou(patch, current);
  const estado = estadoPedidoSchema.safeParse('estado' in patch ? patch.estado : current.estado);
  return { totalMudou, estadoGravado: estado.success ? estado.data : null };
}

/**
 * Whether the patch moved the devolução credit the estado rule counts as paid —
 * `valorDevolvido` of the patch's `itensDevolvidos` (under the direction the
 * pedido will HOLD after the write) against the same figure off the stored doc.
 * Compares the ROUNDED credit with a plain `!==`, same stance as the total above:
 * key order and other no-op re-serializations of the same items compare equal
 * because the credit is a number, while a one-cent move never folds away. Read
 * off `current` — the committed read of the transaction that wrote the patch.
 */
function creditoDeDevolucaoMudou(
  patch: Record<string, unknown>,
  current: Record<string, unknown>,
): boolean {
  if (!('itensDevolvidos' in patch)) return false;
  const depois = valorDevolvido({
    ehSaida: ('ehSaida' in patch ? patch.ehSaida : current.ehSaida) as boolean | null | undefined,
    itensDevolvidos: patch.itensDevolvidos,
  });
  const antes = valorDevolvido({
    ehSaida: current.ehSaida as boolean | null | undefined,
    itensDevolvidos: current.itensDevolvidos,
  });
  return depois !== antes;
}

/**
 * Whether a pedido save must re-derive `estado` from the payments (#703): the
 * total (or the troca devolução credit counted beside the payments) moved, so
 * the sum it was compared against is gone.
 *
 * ⚠️ Gated on the estados where the editor lets the total move at all
 * (`!travarInclusaoProduto` — the cart/checkout phase plus `error`), read off the
 * COMMITTED write rather than the editor's copy. The gate is not decoration: a
 * Mercado Livre pedido in `carrinho` can be promoted to `emProcessamento` by the
 * ML import while an operator edits its items, and the save still commits
 * (`estado` isn't dirty, so the baseline takes the live value). Reconciling it
 * then would move it off `emProcessamento` — after which ML can never advance it
 * to `pago` (#703 blocker 1). The callable re-applies the same gate inside its
 * own transaction; this one only avoids calling it, and bounds the window when
 * the deployed callable is older than the web. The callable ALSO refuses any
 * pedido imported from a marketplace (`reconcilePedidoEstado`'s channel gate) — a gate that
 * needs the integração's `tipo`, so it lives only on the server.
 */
export function deveReconciliarAposSalvar(resultado: SavePedidoResultado): boolean {
  return (
    resultado.totalMudou &&
    resultado.estadoGravado !== null &&
    !travarInclusaoProduto(resultado.estadoGravado)
  );
}

// ---------------------------------------------------------------------------
// Estado history
// ---------------------------------------------------------------------------
// There is deliberately NO history helper here. `historicoEstadoPedido` rows are
// written exclusively by the `onPedidoChanged` Cloud Function, which
// observes every `pedidos/{pedidoId}` write — so any code path that changes
// `estado` is covered automatically and none may append rows itself (the rules
// deny client writes to that subcollection).

// ---------------------------------------------------------------------------
// Incidentes (pedidos/{id}/incidentes subcollection CRUD)
// ---------------------------------------------------------------------------

const INCIDENTE_PATH = (pedidoId: string, docId: string): string =>
  `pedidos/${pedidoId}/incidentes/${docId}`;

/**
 * Build a set-op for an incidente. Create (`incidenteId` null → mint an id +
 * stamp `timestamp`) or update (id given → preserve the caller-supplied
 * `timestamp`, which the editor spreads from the existing doc so `externalId` /
 * `resolucao` survive). Always stamps `ultimaModificacao`. The adapter's `set`
 * runs through the Zod converter (validates + fills defaults).
 */
export function buildIncidenteOp(
  port: PedidoDataPort,
  pedidoId: string,
  incidenteId: string | null,
  incidente: Record<string, unknown>,
): PedidoWriteOp {
  const id = incidenteId ?? port.newId();
  const data: Record<string, unknown> = { ...incidente, ultimaModificacao: port.now() };
  if (incidenteId === null) data.timestamp = port.now();
  return { type: 'set', path: INCIDENTE_PATH(pedidoId, id), data };
}

/** Create (no `incidenteId`) or update an incidente. */
export async function saveIncidente(
  port: PedidoDataPort,
  args: { pedidoId: string; incidenteId?: string | null; incidente: Record<string, unknown> },
): Promise<void> {
  await port.commit([
    buildIncidenteOp(port, args.pedidoId, args.incidenteId ?? null, args.incidente),
  ]);
}

export class FreteIncidenteProtegidoError extends Error {}
/** Refuse a deletion staged before another operator anchored a purchase. */
export async function deleteIncidente(
  port: PedidoDataPort,
  args: { pedidoId: string; incidenteId: string },
): Promise<void> {
  const path = INCIDENTE_PATH(args.pedidoId, args.incidenteId);
  await port.transact({
    reads: [path],
    apply(docs) {
      if (freteIncidenteBloqueado(docs.get(path) as Incidente | null))
        throw new FreteIncidenteProtegidoError(
          'O incidente possui um frete em andamento ou emitido.',
        );
      return [{ type: 'delete', path }];
    },
  });
}

// ---------------------------------------------------------------------------
// Pagamentos (pedidos/{id}/pagamentos subcollection CRUD)
// ---------------------------------------------------------------------------

const PAGAMENTO_PATH = (pedidoId: string, docId: string): string =>
  `pedidos/${pedidoId}/pagamentos/${docId}`;

/** Build a create-only pagamento set-op with a fresh id and both local stamps. */
export function buildPagamentoOp(
  port: PedidoDataPort,
  pedidoId: string,
  pagamento: Record<string, unknown>,
): PedidoWriteOp {
  const id = port.newId();
  const now = port.now();
  const data: Record<string, unknown> = {
    ...pagamento,
    ultimaModificacao: now,
    dataCadastro: now,
  };
  return { type: 'set', path: PAGAMENTO_PATH(pedidoId, id), data };
}

/** A pagamento edit lost its optimistic-concurrency comparison. */
export class PagamentoConflictError extends Error {
  constructor(
    readonly current: PedidoDocData,
    readonly fields: ReadonlyArray<string>,
  ) {
    super(
      current === null
        ? 'O pagamento não existe mais — pode ter sido excluído.'
        : 'O pagamento foi alterado por outra pessoa. Revise antes de salvar.',
    );
    this.name = 'PagamentoConflictError';
  }
}

/** Thrown when an edit contains no effective pagamento changes. */
export class PagamentoNothingChangedError extends Error {
  constructor() {
    super('Nenhuma alteração no pagamento para salvar.');
    this.name = 'PagamentoNothingChangedError';
  }
}

export type SavePagamentoArgs =
  | {
      mode: 'create';
      pedidoId: string;
      pagamento: Record<string, unknown>;
    }
  | {
      mode: 'update';
      pedidoId: string;
      pagamentoId: string;
      patch: Record<string, unknown>;
      baseline: Record<string, unknown>;
    };

function changedFields(
  baseline: Record<string, unknown>,
  current: Record<string, unknown>,
  fields: Iterable<string>,
): string[] {
  return [...fields].filter((field) => !valuesEqual(baseline[field], current[field]));
}

/**
 * Local recency is deliberately non-regressing, even when a stored client clock
 * is in the future. External event ordering never consults this field; provider
 * importers use `lastProviderUpdate` instead.
 */
function monotonicPagamentoModification(current: Record<string, unknown>, now: number): number {
  const stored = current.ultimaModificacao;
  return typeof stored === 'number' && Number.isFinite(stored) ? Math.max(stored, now) : now;
}

/** Create a full pagamento or update only an explicitly edited patch. */
export async function savePagamento(port: PedidoDataPort, args: SavePagamentoArgs): Promise<void> {
  if (args.mode === 'create') {
    await port.commit([buildPagamentoOp(port, args.pedidoId, args.pagamento)]);
    return;
  }

  const patchKeys = Object.keys(args.patch);
  if (patchKeys.length === 0) throw new PagamentoNothingChangedError();

  const path = PAGAMENTO_PATH(args.pedidoId, args.pagamentoId);
  await port.transact({
    reads: [path],
    apply(docs) {
      const current = docs.get(path) ?? null;
      if (current === null) throw new PagamentoConflictError(null, patchKeys);

      const conflicts = changedFields(args.baseline, current, patchKeys);
      if (conflicts.length > 0) throw new PagamentoConflictError(current, conflicts);

      const effectivePatch = Object.fromEntries(
        Object.entries(args.patch).filter(([field, value]) => !valuesEqual(current[field], value)),
      );
      if (Object.keys(effectivePatch).length === 0) throw new PagamentoNothingChangedError();

      return [
        {
          type: 'update',
          path,
          data: {
            ...effectivePatch,
            ultimaModificacao: monotonicPagamentoModification(current, port.now()),
          },
        },
      ];
    },
  });
}

/**
 * Delete only when the entire document still matches the confirmed baseline.
 * This is intentionally stricter than edit conflict detection: provider-owned
 * fields are part of the comparison because any write after confirmation must
 * cancel a destructive action and make the operator review the fresh snapshot.
 */
export async function deletePagamento(
  port: PedidoDataPort,
  args: { pedidoId: string; pagamentoId: string; baseline: Record<string, unknown> },
): Promise<void> {
  const path = PAGAMENTO_PATH(args.pedidoId, args.pagamentoId);
  await port.transact({
    reads: [path],
    apply(docs) {
      const current = docs.get(path) ?? null;
      if (current === null) throw new PagamentoConflictError(null, Object.keys(args.baseline));
      const fields = new Set([...Object.keys(args.baseline), ...Object.keys(current)]);
      const conflicts = changedFields(args.baseline, current, fields);
      if (conflicts.length > 0) throw new PagamentoConflictError(current, conflicts);
      return [{ type: 'delete', path }];
    },
  });
}

/**
 * Create several NEW pagamento docs in one commit — the cheque parcela split
 * (legacy `_adicionarCheques`: a cheque payment with `parcelas > 1` becomes one
 * pagamento per installment instead of a single doc carrying the count). Each
 * entry mints its own id via `buildPagamentoOp`; `port.commit` batches them
 * atomically like every other multi-op write in this port.
 */
export async function saveChequeSplit(
  port: PedidoDataPort,
  args: { pedidoId: string; pagamentos: Record<string, unknown>[] },
): Promise<void> {
  await port.commit(
    args.pagamentos.map((pagamento) => buildPagamentoOp(port, args.pedidoId, pagamento)),
  );
}

// ---------------------------------------------------------------------------
// Auto-estado from pagamentos (legacy `cadastroPedidoProvider` transition)
// ---------------------------------------------------------------------------

/**
 * Estados the payment auto-transition is allowed to act ON. An ALLOW-list (not a
 * deny-list) so a newly-added `EstadoPedido` defaults to "not auto-driven": the
 * transition must never revert a terminal / post-cancel / refund / fulfilled
 * pedido just because its payments still sum to the total (e.g. a `cancelado`
 * order whose approved payment wasn't refunded, or a `finalizado` sale). Only the
 * open payment-pending states — plus `pago` itself, so a refund can downgrade it
 * — participate.
 */
const AUTO_ESTADO_SOURCES = new Set<EstadoPedido>([
  ESTADO_PEDIDO.iniciado,
  ESTADO_PEDIDO.carrinho,
  ESTADO_PEDIDO.escolhendoFormaDePagamento,
  ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
  ESTADO_PEDIDO.pagamentoNaoRealizado,
  ESTADO_PEDIDO.emAnalise,
  ESTADO_PEDIDO.emProcessamento,
  ESTADO_PEDIDO.pago,
]);

/**
 * Pure rule: the pedido `estado` implied by how much has been settled, or `null`
 * when there is no transition (current estado already matches, the estado isn't
 * payment-driven, or the pedido has no total). Ports the legacy auto-transition
 * that ran after each pagamento change:
 *
 *  - **fully settled** (`valorQuitado ≥ total`, `total > 0`) → `pago` and
 *    authorize frete dispatch (`despachoAutorizado`);
 *  - **partially paid** (`valorPagoAlemDaDevolucao > 0`, `valorQuitado < total`)
 *    → `aguardandoConfirmacaoDePagamento`;
 *  - a **`pago`** pedido that drops below its total → downgraded back to
 *    `aguardandoConfirmacaoDePagamento`.
 *
 * `valorQuitado` is the PAID side of a troca: the paying pagamentos PLUS the
 * devolução credit (`coberturaDoPedido`, `@delfrance/schemas`), measured against
 * the GROSS `total`. `valorPagoAlemDaDevolucao` is the money paid BEYOND the
 * returned value — the paying pagamentos minus a crédito loja that only registers
 * the return. A pedido without returned items has no credit and all three
 * coincide, but a troca's returned items count as paid (legacy
 * `tasks.dart:64-68`). The credit is added to the paid side rather than
 * subtracted from the total because `total <= 0` returns `null`, so a net total
 * of zero (an even swap) would never settle.
 *
 * ⚠️ The returned value settles; it never makes a pedido PARTIALLY paid. The
 * partial branch requires money beyond it. A troca whose returned items cover
 * part of the total, with nothing more paid, stays in its estado (items
 * editable) until a real payment moves it (#367 OD4, owner decision: "a partial
 * credit stays iniciado and editable; the first link or payment moves it
 * forward") — whether the return is only in `itensDevolvidos` or also registered
 * as a crédito-loja pagamento. That makes creation ({@link aplicarQuitacaoNaCriacao},
 * where no pagamento can exist) and every later reconcile agree on the same
 * estado for the same return and payments. Legacy moved a credit-only partial to
 * aguardando everywhere — the form's save, creation included
 * (`cadastroPedidoProvider.dart:1137`), and the Mercado Pago webhook
 * (`tasks.dart:101`) — locking the items before anyone had paid.
 *
 * Only the {@link AUTO_ESTADO_SOURCES} states are touched, so a cancelado /
 * finalizado / estornado* / fraude pedido is never reverted by a payment sum. A
 * zero-total pedido is left alone (nothing to settle). Inputs are expected
 * already 2-decimal-rounded (`derivePedidoTotals` / `coberturaDoPedido`).
 */
export function nextPedidoEstado(
  estado: EstadoPedido,
  total: number,
  valorQuitado: number,
  valorPagoAlemDaDevolucao: number,
): { estado: EstadoPedido; autorizarDespacho: boolean } | null {
  if (!AUTO_ESTADO_SOURCES.has(estado)) return null;
  if (total <= 0) return null;
  const fullyPaid = valorQuitado >= total;
  if (fullyPaid) {
    return estado === ESTADO_PEDIDO.pago
      ? null
      : { estado: ESTADO_PEDIDO.pago, autorizarDespacho: true };
  }
  if (
    valorPagoAlemDaDevolucao > 0 &&
    estado !== ESTADO_PEDIDO.pago &&
    estado !== ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento
  ) {
    return { estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento, autorizarDespacho: false };
  }
  if (estado === ESTADO_PEDIDO.pago) {
    // Was fully paid, no longer is → downgrade.
    return { estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento, autorizarDespacho: false };
  }
  return null;
}

/**
 * The `freteInicial` block a payment-driven `pago` transition writes — the block
 * with `estado` set to `despachoAutorizado` — or `null` when it must be left
 * alone (no block, a block the marketplace owns, or one already past
 * authorization). The single rule behind the server reconcile
 * (`applyEstadoTransition` in `../admin/pedidoReconcile`) and the create-time
 * settlement ({@link aplicarQuitacaoNaCriacao}), so the two cannot disagree on
 * which frete estados a payment may rewrite.
 *
 * Authorizes dispatch ONLY from a state that precedes authorization
 * ({@link podeAutorizarDespacho}) — or from a malformed block carrying no estado
 * at all, which the flip repairs — and never on a freight block the marketplace
 * importer owns (#702). This used to be `!isFreteJaPostado(...)`, which answers
 * the label-reprint question and let a `pago` transition regress `empacotado` /
 * `emSeparacao` / `checkFinalizado` back to `despachoAutorizado` — erasing
 * warehouse progress, and (via `CAMPOS_OBSERVADOS`) re-running the estoque sync
 * against a state that no longer removes stock.
 *
 * Pure and read-free by design: the ownership tipo is read off
 * `externalOptionIntegracao`, which lives on the frete block itself. That matters
 * to the webhook reconcile, which has already written the pagamento by the time
 * it decides this and Firestore forbids a read after a write.
 */
export function freteComDespachoAutorizado(frete: unknown): Record<string, unknown> | null {
  if (!frete || typeof frete !== 'object') return null;
  const freteRecord = frete as Record<string, unknown>;
  const freteEstado = freteRecord.estado as EstadoFrete | undefined;
  const podeAutorizar = !freteEstado || podeAutorizarDespacho(freteEstado);
  const marketplaceOwned = isFreteMarketplaceOwned(
    freteRecord.externalOptionIntegracao as string | null | undefined,
  );
  if (!podeAutorizar || marketplaceOwned) return null;
  return { ...freteRecord, estado: ESTADO_FRETE.despachoAutorizado };
}

/**
 * Create-time settlement of a troca whose devolução credit FULLY covers its
 * total (legacy parity for the even swap, `cadastroPedidoProvider.dart:1111-1136`):
 * the saída is created directly as `pago`, with `freteInicial` authorized through
 * {@link freteComDespachoAutorizado}. Without it the even swap would sit in
 * `iniciado` forever — it has no pagamento to trigger the reconcile and, with
 * nothing left to pay, none will ever be added.
 *
 * The rule is {@link nextPedidoEstado} fed the create-time cobertura: no
 * pagamento can exist yet (they are a subcollection only reachable once the doc
 * does), so `valorQuitado` is the credit alone and nothing is paid beyond it.
 * Anything short of `pago` — a PARTIAL credit, an entrada (no credit), a zero
 * total, an estado the payment rule does not drive, or one that is already
 * `pago` — returns `values` UNTOUCHED and the pedido stays editable in the
 * estado it was created with.
 *
 * A partial credit stays put for the SAME reason on every later reconcile (the
 * save's, `aposAlterarTotal`, and a pagamento's): they apply the same rule, whose
 * partial branch needs money beyond the returned value — so the estado never
 * depends on whether the troca was just created or just edited (#367 OD4, see
 * {@link nextPedidoEstado}).
 *
 * Done client-side, in the very write that creates the pedido, and NOT through
 * the `reconciliarPagamentoPedido` callable after it: the operator keeps the
 * estado attribution (the callable would record a null usuário), the pedido is
 * never observable in the wrong estado, and there is no second writer to race —
 * the doc does not exist until this write. Pure: no clock, no I/O.
 */
export function aplicarQuitacaoNaCriacao<T extends object>(values: T): T {
  const doc = values as unknown as Record<string, unknown>;
  const estado = estadoPedidoSchema.safeParse(doc.estado);
  if (!estado.success) return values;
  const { valorCobrado, valorQuitado, valorPagoAlemDaDevolucao } = coberturaDoPedido(
    {
      valorCobrado: doc.valorCobrado as number | null | undefined,
      ehSaida: doc.ehSaida as boolean | null | undefined,
      itensDevolvidos: doc.itensDevolvidos,
    },
    [],
  );
  const next = nextPedidoEstado(estado.data, valorCobrado, valorQuitado, valorPagoAlemDaDevolucao);
  if (next?.estado !== ESTADO_PEDIDO.pago) return values;
  const frete = freteComDespachoAutorizado(doc.freteInicial);
  return {
    ...values,
    estado: ESTADO_PEDIDO.pago,
    ...(frete === null ? {} : { freteInicial: frete }),
  };
}

// The client-side reconcile that used to live here
// (`reconcilePedidoEstadoFromPagamentos`) was removed in favour of the
// server-owned `reconcilePedidoEstado` (`../admin/pedidoReconcile`), exposed as
// the `reconciliarPagamentoPedido` callable: the Firebase JS SDK cannot read a
// query inside `runTransaction` (only documents), so the client could never sum
// the pagamentos atomically with the pedido read and two concurrent reconciles
// could settle on a stale estado (#308). The Admin SDK can, so the reconcile
// moved server-side. `nextPedidoEstado` above stays — it is the pure rule the
// server path applies.

/**
 * Manually cancel a pedido — the operator-driven "Também deseja cancelar o
 * pedido?" prompt shown after an NF-e cancelamento (#74, legacy
 * `cancelamentoNFe.dart:229-261`). Sets `estado: 'cancelado'` unconditionally
 * (no terminal-state gate: the operator explicitly chose this, unlike the
 * payment-driven server reconcile in `../admin/pedidoReconcile`). Idempotent:
 * a no-op when the pedido is already `cancelado` or missing. Returns whether
 * the estado actually changed.
 *
 * Writes ONLY the pedido doc. The `historicoEstadoPedido` row is appended by
 * the `onPedidoChanged` trigger, which observes this very write and
 * derives the actor from its auth context — so no `usuarioRef` is threaded
 * through here, and appending a row by hand would now be denied by the rules
 * (`meta.serverOwned`).
 */
export async function cancelarPedido(
  port: PedidoDataPort,
  args: { pedidoId: string },
): Promise<boolean> {
  let changed = false;
  await port.updatePedido(args.pedidoId, (current) => {
    // Reset per attempt: the client adapter re-runs `apply` on transaction
    // contention, so only the final (committed) attempt must set this.
    changed = false;
    if (current === null || current.estado === ESTADO_PEDIDO.cancelado) return {};
    changed = true;
    return { estado: ESTADO_PEDIDO.cancelado, ultimaModificacao: port.now() };
  });
  return changed;
}

// ---------------------------------------------------------------------------
// Confirmar entrega (#549)
// ---------------------------------------------------------------------------

/**
 * Estados a pedido may be confirmed-delivered FROM. Every other estado —
 * including `cancelado`/`estornado*`/`fraude` — refuses the transition.
 */
const ESTADOS_CONFIRMAVEIS: ReadonlySet<EstadoPedido> = new Set<EstadoPedido>([
  ESTADO_PEDIDO.emProcessamento,
  ESTADO_PEDIDO.pago,
]);

/**
 * Outcome of {@link confirmarEntregaPedido}. Unlike `cancelarPedido`'s boolean
 * (where "already cancelado" is an ordinary no-op), an out-of-range estado —
 * or an open incidente refusing `finalizado` — is a distinct, reportable
 * outcome for a bulk caller (#549's guard) — folding either into "did
 * nothing" would hide it from the operator. `'bloqueado'` is the estado
 * guard; `'incidenteAberto'` is {@link bloqueioFinalizarAtivo} refusing an
 * open reclamação/devolução (#1322).
 */
export type ConfirmarEntregaResultado = 'confirmado' | 'bloqueado' | 'incidenteAberto';

/**
 * Mark a pedido delivered: `freteInicial.estado → entregue` (synthesizing a
 * fresh `semFrete`/sem-transporte block when the pedido has none) and
 * `estado → finalizado`. Port of the legacy `ConfirmarEntrega` action
 * (`.old/lib/pedido/pages/pedidoTableView.dart:1708-1785`).
 *
 * Only a pedido currently in {@link ESTADOS_CONFIRMAVEIS} may be confirmed —
 * everything else, INCLUDING a missing doc, resolves `'bloqueado'` with no
 * write (mirrors `cancelarPedido`'s no-op-on-missing-doc shape). On top of
 * that, {@link bloqueioFinalizarAtivo} — the SAME guard the pedido form's
 * Estado tab applies (`EstadoHistoricoTab.tsx`) and the `/pedidos` FreteCell
 * etiqueta gate checks (`PedidoCells.tsx`) — refuses an open
 * reclamação/devolução not yet released (`bloqueiosLiberados`), resolving
 * `'incidenteAberto'` with no write (#1322): an ML order under mediation
 * stays `pago` for the whole claim, so it would otherwise sit in
 * {@link ESTADOS_CONFIRMAVEIS} and this action would bulk-finalize it — a
 * money-and-stock mistake, since `finalizado` and `freteInicial.estado =
 * entregue` are each an independent stock-removal trigger
 * (`efeitoEstoquePedido`) and `finalizado` asserts the return window has
 * PASSED and the money is certain, exactly what an open return/dispute
 * denies. Both guards act on `current` — the doc AS RE-READ INSIDE
 * `updatePedido`'s transaction, never a value read before it — so a
 * concurrent write (another operator's save, a Melhor Envio tracking update,
 * an ML sync) can never be silently clobbered, and Firestore retries the
 * whole transaction on contention (root `CLAUDE.md` rule 7; same primitive
 * `cancelarPedido`/`savePedido` use). `freteInicial` is always replaced as a
 * WHOLE object — never a dotted patch — matching every other live writer of
 * that field (see `buildFreteHistoryEntry` in `apps/functions`).
 *
 * Reaching `finalizado` also drives stock removal server-side
 * (`sincronizarEstoquePedido`) — not duplicated here. The
 * `historicoEstadoPedido` / `historicoFtIni` audit rows are recorded by the
 * `onPedidoChanged` trigger observing this write, exactly like
 * `cancelarPedido` above — never appended by hand.
 */
export async function confirmarEntregaPedido(
  port: PedidoDataPort,
  args: { pedidoId: string },
): Promise<ConfirmarEntregaResultado> {
  let resultado: ConfirmarEntregaResultado = 'bloqueado';
  await port.updatePedido(args.pedidoId, (current) => {
    // Reset per attempt: the client adapter re-runs `apply` on transaction
    // contention, so only the final (committed) attempt must set this.
    resultado = 'bloqueado';
    if (current === null) return {};
    const estado = current.estado as EstadoPedido;
    if (!ESTADOS_CONFIRMAVEIS.has(estado)) return {};
    // #1322 — an open dispute/devolução refuses `finalizado`, the same guard
    // the pedido form's Estado tab applies. Re-derived from `current` (the
    // tx-read doc), never from a list-row snapshot.
    if (bloqueioFinalizarAtivo(current as BloqueioPedido)) {
      resultado = 'incidenteAberto';
      return {};
    }
    resultado = 'confirmado';
    const freteAtual =
      (current.freteInicial as FreteDoPedido | null) ??
      seedFreteInicial(MODALIDADE_FRETE.semTransporte, current.ehSaida as boolean);
    return {
      estado: ESTADO_PEDIDO.finalizado,
      freteInicial: { ...freteAtual, estado: ESTADO_FRETE.entregue },
      ultimaModificacao: port.now(),
    };
  });
  return resultado;
}
