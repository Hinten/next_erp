import { coerceToMicros } from '@delfrance/core/datetime';
import { roundReais } from '@delfrance/core/money';
import {
  ESTADO_PEDIDO,
  INTEGRACAO_TIPO,
  STATUS_PAGAMENTO,
  contaIdFromRef,
  toDocPathOrNull,
} from '@delfrance/schemas';

/**
 * Pure classification for the #791 audit: which Mercado Livre pedidos sit at
 * `pago` without an approved-only payment sum that covers `valorCobrado`?
 *
 * No Firestore here — `audit.ts` owns the walk. Keeping the decision pure is
 * what makes it unit-testable in `ci.yml`, and the runtime `coerceToMicros` /
 * `roundReais` / `STATUS_PAGAMENTO` are imported rather than re-implemented so
 * there is ONE definition of "approved", "microseconds" and "cents".
 */

/**
 * The ONLY pedido fields this audit reads — the projection `audit.ts` hands to
 * `select(...)` on its `pago` read, so a pedido's `itens` / `freteInicial` maps are
 * never transferred.
 *
 * ⚠️ It must list every field {@link candidatoAuditoria} and
 * {@link auditPedidoPago} read. A field missing here reads `undefined` on the
 * projected snapshot, SILENTLY: a missing `valorCobrado` turns every flagged row
 * into "covered" (`null`), a missing `integracaoPedidoOuterRef` makes no pedido
 * ML. `predicate.test.ts` records the keys both functions read and pins the set
 * against this list, both ways.
 */
export const CAMPOS_DO_PEDIDO = [
  'estado',
  'integracaoPedidoOuterRef',
  'valorCobrado',
  'lastMarketplaceUpdate',
  'ultimaModificacao',
] as const;

/** Is this `integracao` doc a Mercado Livre conta? Exact `tipo`, as stored. */
export function ehContaMl(integracao: Record<string, unknown>): boolean {
  return integracao.tipo === INTEGRACAO_TIPO.mercadoLivre;
}

/**
 * How a pedido's `integracaoPedidoOuterRef` was matched to a Mercado Livre conta.
 *
 * `grafiaExata` is `true` when the stored string is one of the two spellings the
 * audit's earlier exact matcher accepted (`documents/integracao/<id>` or the bare
 * `integracao/<id>`), `false` when only the shared reader's tolerance matched it
 * (a leading or trailing slash, doubled slashes). A run that counts any
 * `false` is NOT comparable with a baseline taken by the old matcher — see the
 * README's "Comparing runs".
 */
export interface DeteccaoMl {
  contaId: string;
  grafiaExata: boolean;
}

/**
 * Which ML conta a pedido's `integracaoPedidoOuterRef` names, or `null` when it
 * names none of `idsMl`.
 *
 * The conta is read through `contaIdFromRef` (`@delfrance/schemas`), THE reader
 * of a stored conta ref, so this audit and the apps agree on which spellings
 * name a conta. One narrowing on top of it: the ref must be the TOP-LEVEL
 * `integracao/<id>` doc. `contaIdFromRef` reads the last collection/id pair, so
 * on its own a nested `clientes/x/integracao/C1` would read as conta `C1`; that
 * path is not the ML integracao doc, and the exact matcher this replaced never
 * accepted it either.
 *
 * Equal (⇒ `C1`): `documents/integracao/C1` ≡ `integracao/C1` ≡
 * `/documents/integracao/C1` ≡ `documents/integracao/C1/`.
 * Distinct (⇒ `null`): another conta (`C2`, or a non-ML `C1`-lookalike), another
 * case (`c1`), another collection, a nested path, a bare id, `''`, a non-string.
 */
export function detectarPedidoMl(ref: unknown, idsMl: ReadonlySet<string>): DeteccaoMl | null {
  const contaId = contaIdFromRef(ref);
  if (contaId === null || !idsMl.has(contaId)) return null;
  if (toDocPathOrNull(ref) !== `integracao/${contaId}`) return null;
  return {
    contaId,
    grafiaExata: ref === `documents/integracao/${contaId}` || ref === `integracao/${contaId}`,
  };
}

/**
 * The ONE `estado` this audit reads. `audit.ts` hands it to
 * `where('estado', '==', ESTADO_FILTRO)` and {@link candidatoAuditoria} re-checks it in
 * memory, so the query and the in-memory test cannot drift apart: `predicate.test.ts` pins
 * both to this constant. An equality on a stored string is exact, so the query returns
 * precisely the pedidos the in-memory test would keep (the probe counted 0 rows at another
 * estado, `medir-caminhadas-pedidos.README.md`).
 */
export const ESTADO_FILTRO = ESTADO_PEDIDO.pago;

/**
 * The in-memory filters, before any payment is joined: the pedido is at `pago` AND its ref
 * names an ML conta. `null` otherwise — the audit skips it.
 */
export function candidatoAuditoria(
  pedido: Record<string, unknown>,
  idsMl: ReadonlySet<string>,
): DeteccaoMl | null {
  if (pedido.estado !== ESTADO_FILTRO) return null;
  return detectarPedidoMl(pedido.integracaoPedidoOuterRef, idsMl);
}

/**
 * Firestore's document-key order for two ids in the same collection: UTF-8 byte order, the
 * order the backend sorts keys in and the old `orderBy(documentId())` walk emitted. The
 * `where('estado', …)` read promises no order, so `audit.ts` sorts its candidates with this
 * to keep the JSONL in the same line order as before. JavaScript's `<` compares UTF-16 code
 * units, which disagrees with UTF-8 above U+FFFF; hence the bytes.
 */
export function compararIdsDeDocumento(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Why a pedido at `pago` is not covered by its approved payments.
 *
 * Only TWO kinds, deliberately. A third — "`valorCobrado` was raised after the
 * advance by a frete re-conference" — is NOT decidable from the document as it
 * stands today: it needs the value the threshold had at advance time, and
 * nothing records that. Inventing a heuristic for it would put a confident
 * label on a guess. Every row instead carries `valorCobrado`, `somaAprovada`
 * and `somaTodos` so a human can tell the two apart from the numbers.
 */
export type PagoAuditKind =
  /**
   * Even summing EVERY pagamento regardless of status falls short. Either the
   * advance was wrong from the start — the `sumAllValores` defect (#791/O13) —
   * or `valorCobrado` was raised afterwards. Both need a human decision.
   */
  | 'never-covered'
  /**
   * Sum-of-all covers it but approved-only does not: a refund, chargeback or
   * rejection landed AFTER the advance. A business decision, not necessarily a
   * defect — the advance may well have been correct when it happened.
   */
  | 'refunded-after-pago';

export interface PagamentoResumo {
  id: string;
  valor: number;
  status_pagamento: number | null;
  /** Which subcollection path it came from — see `fonte` below. */
  fonte: 'pagamentos' | 'pagamento';
}

/**
 * The two subcollections a pedido's payments live in, in the order {@link unirPagamentos}
 * takes them: legacy Flutter's singular `pagamento` first, this app's plural `pagamentos`
 * second. `audit.ts` walks one collection group per entry.
 */
export const FONTES_DE_PAGAMENTO = [
  'pagamento',
  'pagamentos',
] as const satisfies readonly PagamentoResumo['fonte'][];

/**
 * The ONLY payment fields this audit reads: the projection `audit.ts` hands to `select(...)`
 * on both collection-group walks. Same contract as {@link CAMPOS_DO_PEDIDO}: a field missing
 * here reads `undefined` SILENTLY (a missing `status_pagamento` makes every payment
 * unapproved), so `predicate.test.ts` pins it against what {@link resumirPagamento} reads,
 * both ways.
 */
export const CAMPOS_DO_PAGAMENTO = ['id', 'valor', 'status_pagamento'] as const;

/**
 * One stored payment, reduced to what the decision reads. A payment with no string `id`
 * field is keyed by its document id; a non-numeric `valor` counts as 0, and a non-numeric
 * status as no status, so it never counts as approved.
 */
export function resumirPagamento(
  docId: string,
  dados: Record<string, unknown>,
  fonte: PagamentoResumo['fonte'],
): PagamentoResumo {
  return {
    id: typeof dados.id === 'string' ? dados.id : docId,
    valor: typeof dados.valor === 'number' ? dados.valor : 0,
    status_pagamento: typeof dados.status_pagamento === 'number' ? dados.status_pagamento : null,
    fonte,
  };
}

/**
 * The pedido id of a payment found by a collection-group walk of `fonte`, or `null` when the
 * document does not sit at a ROOT `pedidos/{id}/<fonte>/{pagId}` path (4 segments). A
 * collection group reaches every collection of that name at any depth, so the per-pedido
 * scope the old `pedidos/{id}/<fonte>` read had is re-imposed here. Document ids never
 * contain `/`, so splitting on it is exact.
 */
export function pedidoDoPagamento(path: string, fonte: PagamentoResumo['fonte']): string | null {
  const seg = path.split('/');
  if (seg.length !== 4 || seg[0] !== 'pedidos' || seg[2] !== fonte) return null;
  return seg[1] ?? null;
}

/**
 * Files one document from the collection-group walk of `fonte` under its pedido, when that
 * pedido is a candidate, and says whether it kept it. The walk is in key order, so each
 * pedido's list stays in document-id order: the order its per-parent `.get()` returned.
 */
export function arquivarPagamento(
  porPedido: Map<string, PagamentoResumo[]>,
  candidatos: ReadonlySet<string>,
  fonte: PagamentoResumo['fonte'],
  doc: { path: string; id: string; dados: Record<string, unknown> },
): boolean {
  const pedidoId = pedidoDoPagamento(doc.path, fonte);
  if (pedidoId === null || !candidatos.has(pedidoId)) return false;
  const resumo = resumirPagamento(doc.id, doc.dados, fonte);
  const lista = porPedido.get(pedidoId);
  if (lista === undefined) porPedido.set(pedidoId, [resumo]);
  else lista.push(resumo);
  return true;
}

/**
 * One pedido's payments, built exactly as the per-pedido read built them: the singular list
 * first, then the plural, unioned by pagamento `id`. The plural wins a collision, because it
 * is the path this app writes. A collision keeps the position of the FIRST sighting (a `Map`
 * keeps insertion order when a value is replaced), so the row's `pagamentos` array comes out
 * in the same order as before.
 *
 * Each list must arrive in document-key order. A per-parent `.get()` returns that order, and
 * so does a collection-group key walk: it orders by full path, so one pedido's payments are
 * contiguous and sorted by document id.
 */
export function unirPagamentos(
  singular: readonly PagamentoResumo[],
  plural: readonly PagamentoResumo[],
): PagamentoResumo[] {
  const porId = new Map<string, PagamentoResumo>();
  for (const r of singular) porId.set(r.id, r);
  for (const r of plural) porId.set(r.id, r);
  return [...porId.values()];
}

export interface PagoAuditRow {
  pedidoPath: string;
  kind: PagoAuditKind;
  valorCobrado: number;
  somaAprovada: number;
  somaTodos: number;
  /** `valorCobrado - somaAprovada`, rounded — how short the pedido actually is. */
  deficit: number;
  /**
   * Visible in the SAME pass, and free: a row where `ultimaModificacao` is far
   * ahead of `lastMarketplaceUpdate` is a pedido a human touched. That is the
   * exact class whose ML sync the retired clock gate used to block, so these
   * counts size #791's blast radius without a second scan.
   */
  ultimaModificacao: number | null;
  lastMarketplaceUpdate: number | null;
  /**
   * `pagamentos` (this app), `pagamento` (legacy Flutter, singular), or both.
   * A row sourced ENTIRELY from the singular path is a legacy artefact rather
   * than a defect — reading only the plural path would report it as unpaid.
   */
  fonte: 'pagamentos' | 'pagamento' | 'ambos';
  pagamentos: PagamentoResumo[];
}

function somaPorStatus(pagamentos: readonly PagamentoResumo[], apenasAprovados: boolean): number {
  return roundReais(
    pagamentos
      .filter((p) => !apenasAprovados || p.status_pagamento === STATUS_PAGAMENTO.aprovado)
      .reduce((sum, p) => sum + p.valor, 0),
  );
}

function fonteDe(pagamentos: readonly PagamentoResumo[]): PagoAuditRow['fonte'] {
  const plural = pagamentos.some((p) => p.fonte === 'pagamentos');
  const singular = pagamentos.some((p) => p.fonte === 'pagamento');
  if (plural && singular) return 'ambos';
  return singular ? 'pagamento' : 'pagamentos';
}

/**
 * `null` when the pedido is fine — not at `pago`, or the approved-only sum
 * already covers `valorCobrado`. A row otherwise.
 *
 * `valorCobrado == null` is treated as covered: there is no threshold to fall
 * short of, and #791 makes a null total block the advance outright going
 * forward, so flagging historic ones would only add noise.
 */
export function auditPedidoPago(
  pedidoPath: string,
  pedido: Record<string, unknown>,
  pagamentos: readonly PagamentoResumo[],
): PagoAuditRow | null {
  if (pedido.estado !== ESTADO_PEDIDO.pago) return null;

  const valorCobrado = typeof pedido.valorCobrado === 'number' ? pedido.valorCobrado : null;
  if (valorCobrado == null) return null;

  const alvo = roundReais(valorCobrado);
  const somaAprovada = somaPorStatus(pagamentos, true);
  if (somaAprovada >= alvo) return null;

  const somaTodos = somaPorStatus(pagamentos, false);
  const kind: PagoAuditKind = somaTodos >= alvo ? 'refunded-after-pago' : 'never-covered';

  // Coerced, not raw: legacy Flutter wrote both of these in MILLISECONDS, and
  // the report compares them to each other.
  const lastMarketplaceUpdate = coerceToMicros(pedido.lastMarketplaceUpdate);
  const ultimaModificacao = coerceToMicros(pedido.ultimaModificacao);

  return {
    pedidoPath,
    kind,
    valorCobrado: alvo,
    somaAprovada,
    somaTodos,
    deficit: roundReais(alvo - somaAprovada),
    ultimaModificacao,
    lastMarketplaceUpdate,
    fonte: fonteDe(pagamentos),
    pagamentos: [...pagamentos],
  };
}
