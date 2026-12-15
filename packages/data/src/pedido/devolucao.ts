import {
  ESTADO_PEDIDO,
  FIN_NFE_OPERACAO,
  ORIGEM_INCIDENTE,
  TIPO_INCIDENTE,
  derivePedidoTotals,
  estadoPedidoSchema,
  idFromRef,
  pedidoMeta,
  pedidoSchema,
  podeTrocar,
  toOuterRef,
  type DfeReferenciadoItem,
  type ItemDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import {
  aplicarPlanoDeCopiaDeEndereco,
  buildEnderecoCopyOps,
  enderecoCopyReadPaths,
  type PedidoEnderecoCopyPlan,
} from './enderecoCopy';
import type { PedidoDataPort, PedidoDevolucaoDataPort, PedidoWriteOp } from './port';
import {
  lerNotasDeOrigem,
  referenciarItensDaDevolucao,
  referenciasPendentes as contarReferenciasPendentes,
  type NotaDeOrigem,
} from './referenciaDevolucao';
import { PedidoConflictError, buildIncidenteOp, remotelyChangedFields } from './usecases';
import { PEDIDO_COUNTER_PATH, mintNumeros, operacaoNumeroPrefix } from './numero';

/**
 * Devolução (returns) save-time side effects behind the SDK-agnostic port —
 * ports of the legacy Flutter flows (#488 troca / #551 devolução integral):
 * creating the entrada "devolução" pedido atomically with the origin-pedido
 * link updates, collecting the referenced NF-e chaves, and writing the
 * troca/devolução incidentes.
 */

/** Full doc path of a pedido. */
export const PEDIDO_PATH = (id: string): string => `pedidos/${id}`;

/**
 * Sentinel key for "no origin pedido" (avulso items) in the outer
 * `itensDevolvidos` map, and for "no produto" in the inner map — the legacy
 * `'NONE'` (see `pedidoSchema.itensDevolvidos`).
 */
const NONE_KEY = 'NONE';

type ItensDevolvidos = Record<string, Record<string, ItemDoPedido[]>>;

/** Extract the doc id from an outer-ref value; null for anything unparseable. */
function refIdOf(ref: unknown): string | null {
  if (typeof ref !== 'string' || ref === '') return null;
  const id = idFromRef(ref);
  return id === '' ? null : id;
}

/** Append `add` to a wire `entradasRelacionadas`/`saidasRelacionadas` value, deduped. */
function unionIds(current: unknown, add: string): string[] {
  const list = Array.isArray(current)
    ? current.filter((x): x is string => typeof x === 'string')
    : [];
  return list.includes(add) ? list : [...list, add];
}

// ---------------------------------------------------------------------------
// Operação de devolução
// ---------------------------------------------------------------------------

/** The operação the entrada devolução will be created under. */
export interface DevolucaoOperacaoInfo {
  /** `documents/operacao/<id>` (null when no operação could be resolved). */
  outerRef: string | null;
  id: string | null;
  nome: string | null;
  /** Whether the operação can emit a devolução NF-e (`ehFiscal` + `finNFe === 4`). */
  fiscalCapable: boolean;
}

function toOperacaoInfo(id: string, operacao: Record<string, unknown>): DevolucaoOperacaoInfo {
  return {
    outerRef: toOuterRef(`operacao/${id}`),
    id,
    nome: typeof operacao.nome === 'string' ? operacao.nome : null,
    fiscalCapable: operacao.ehFiscal !== false && operacao.finNFe === FIN_NFE_OPERACAO.devolucao,
  };
}

/** Read the selected operation once for both numbering and the invoice prompt. */
export async function lerOperacaoDevolucao(port: PedidoDevolucaoDataPort, ref: unknown) {
  const id = refIdOf(ref);
  if (id === null) return null;
  const operacao = await port.getOperacao(id);
  return operacao === null ? null : toOperacaoInfo(id, operacao);
}

/**
 * Resolve the operação for an entrada devolução: the integração's dedicated
 * `operacaoDevolucaoOuterRef` when the pedido has an integração and the chain
 * dereferences to an existing operação; otherwise the default entrada operação
 * (`findOperacaoEntradaPadrao`). When neither resolves, every field is null and
 * `fiscalCapable` is false — the devolução is still created, just numero-prefixed
 * `NUL` and never fiscal.
 */
export async function resolveDevolucaoOperacao(
  port: PedidoDevolucaoDataPort,
  args: { integracaoOuterRef: unknown },
): Promise<DevolucaoOperacaoInfo> {
  const integracaoId = refIdOf(args.integracaoOuterRef);
  if (integracaoId !== null) {
    const integracao = await port.getIntegracao(integracaoId);
    const operacao = await lerOperacaoDevolucao(port, integracao?.operacaoDevolucaoOuterRef);
    if (operacao !== null) return operacao;
  }
  const padrao = await port.findOperacaoEntradaPadrao();
  if (padrao === null) return { outerRef: null, id: null, nome: null, fiscalCapable: false };
  return toOperacaoInfo(padrao.id, padrao.data);
}

// ---------------------------------------------------------------------------
// The origin references — per ITEM since NT 2025.002 VC02-14 (#1683)
// ---------------------------------------------------------------------------

/**
 * A devolução references its origin NF-e per item (`det/DFeReferenciado`),
 * never per nota: the item reference is this ERP's rule (#1683 — SEFAZ's own
 * VC02-14 demanded it until NT 2025.002 v1.53 re-admitted the header one), and
 * VC02-05 (1010) refuses a nota carrying both, so the builders below set each item's
 * `dfeReferenciado` and leave `chNFeReferenciadas` null. The matching itself —
 * which origin line each item returns — is `referenciaDevolucao.ts`.
 *
 * The devolução's items, re-keyed by produtoUid across ALL outer
 * `itensDevolvidos` buckets (the `'NONE'` avulso bucket included — the legacy
 * flow iterated every origin), keeping only `quantidade > 0` and the item
 * order, each carrying the reference to its OWN origin's NF-e. The reference is
 * resolved per bucket BEFORE the re-key, because the bucket key is the only
 * link back to the origin: two origins returning the same produto end up in one
 * list, and each item keeps its own chave. An avulso item (no origin) and an
 * origin without an approved NF-e get `null` — never the reference the item was
 * cloned with, which points at whatever the ORIGIN item referenced.
 */
function itensDaDevolucao(
  itensDevolvidos: ItensDevolvidos,
  notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>,
): Record<string, ItemDoPedido[]> {
  const itens: Record<string, ItemDoPedido[]> = {};
  for (const [originKey, porProduto] of Object.entries(itensDevolvidos)) {
    const doBucket = Object.values(porProduto)
      .flat()
      .filter((item) => item.quantidade > 0);
    const refs = referenciarItensDaDevolucao(doBucket, notasDeOrigem.get(originKey) ?? []);
    doBucket.forEach((item, i) => {
      const key = item.produtoUid && item.produtoUid !== '' ? item.produtoUid : NONE_KEY;
      (itens[key] ??= []).push(itemDaDevolucao(item, refs[i] ?? null));
    });
  }
  return itens;
}

/**
 * One devolução line from the origin line it returns — the ONE place both
 * builders turn a cloned sale line into an entrada line. Two fields describe
 * the ORIGIN's nota rather than this one, so neither survives the clone:
 *
 *  - `dfeReferenciado` becomes `ref`, the origin line this item returns (#1683).
 *  - `imposto` becomes `null`. A stamped imposto WINS at emission over the
 *    devolução operação (`camposProdutoFiscal`: the item's `cfop` first, the
 *    operação's only as a fallback), so a sale line's 5102 would ride into a
 *    finNFe=4 entrada and SEFAZ refuses it — cStat 327 (MOC Anexo I, I08-140:
 *    a devolução accepts only devolução CFOPs), with no screen on which the
 *    operator could change an item's CFOP. `null` sends the line through the
 *    resolver cascade under the DEVOLUÇÃO operação instead: its produto /
 *    categoria imposto for that operação, its regras, its own default.
 *
 * ⚠️ Today this is a no-op on every document: no writer in this repo stamps an
 * item imposto (the pedido form, Mercado Livre and Shopee all write `null`, and
 * the NF-e cascade resolves in memory only), and no legacy Flutter writer ever
 * did — none in its 2,672 commits. It guards the day something persists the
 * resolved imposto onto the pedido. Legacy precedent: the Flutter check-in
 * devolução dropped it too (`.old/lib/despacho/pages/checkin.dart:596-604`),
 * while its troca and integral flows copied it verbatim.
 */
function itemDaDevolucao(item: ItemDoPedido, ref: DfeReferenciadoItem | null): ItemDoPedido {
  return { ...item, dfeReferenciado: ref, imposto: null };
}

// ---------------------------------------------------------------------------
// Devolução pedido doc (the entrada created alongside a troca saída — #488)
// ---------------------------------------------------------------------------

/**
 * Build the entrada devolução pedido doc (sans id/numero) from a saída's
 * `itensDevolvidos` — its items are {@link itensDaDevolucao}, each referencing
 * its origin NF-e's line and carrying no `imposto` ({@link itemDaDevolucao}),
 * and `chNFeReferenciadas` stays null (rule 1010).
 * `ehSaida: false`, `estado: 'pago'`; the cliente/endereço/lista/vendedor/
 * integração refs are copied from the saída; money caches come from
 * `derivePedidoTotals` exactly like the form resolver (`valorCobrado` = the
 * derived total). `saidasRelacionadas` is non-empty by contract (the caller
 * passes the origin ids). Runs `pedidoSchema.parse`, so defaults are filled and
 * every nullable field is `null`, never `undefined` (Firestore SDK v12 rejects
 * `undefined`).
 */
export function buildDevolucaoPedido(
  port: PedidoDataPort,
  args: {
    saida: Pedido;
    itensDevolvidos: ItensDevolvidos;
    operacaoOuterRef: string | null;
    notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>;
    saidasRelacionadas: ReadonlyArray<string>;
  },
): Record<string, unknown> {
  const itens = itensDaDevolucao(args.itensDevolvidos, args.notasDeOrigem);

  const totals = derivePedidoTotals({
    itens: Object.values(itens).flat(),
    descontoTotal: 0,
    freteInicial: null,
    itensDevolvidos: null,
  });

  const now = port.now();
  const doc = pedidoSchema.parse({
    ehSaida: false,
    estado: 'pago',
    itens,
    itensIds: Object.keys(itens),
    vendedorPedidoOuterRef: args.saida.vendedorPedidoOuterRef ?? null,
    integracaoPedidoOuterRef: args.saida.integracaoPedidoOuterRef ?? null,
    clientePedidoOuterRef: args.saida.clientePedidoOuterRef ?? null,
    enderecoFiscalOuterRef: args.saida.enderecoFiscalOuterRef ?? null,
    listaDePrecosOuterRef: args.saida.listaDePrecosOuterRef ?? null,
    operacaoPedidoOuterRef: args.operacaoOuterRef,
    chNFeReferenciadas: null,
    saidasRelacionadas: [...args.saidasRelacionadas],
    valorCobrado: totals.valorCobrado,
    timestamp: now,
    ultimaModificacao: now,
  });
  return doc as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Troca com devolução (#488): prepare (pre-dialog reads) + atomic save
// ---------------------------------------------------------------------------

/** Everything the pre-save dialog + the atomic save need, read once. */
export interface DevolucaoSavePrepared {
  /** Origin pedido ids (the outer `itensDevolvidos` keys, minus `'NONE'`). */
  originIds: string[];
  /** Origin docs as read at prepare time — the drift baselines for the save. */
  originBaselines: ReadonlyMap<string, Record<string, unknown>>;
  /** Any read origin already links an entrada (a previous devolução exists). */
  temOutraDevolucao: boolean;
  operacao: DevolucaoOperacaoInfo;
  /** Per origin id, its approved NF-es (latest first) — what each item references (#1683). */
  notasDeOrigem: ReadonlyMap<string, readonly NotaDeOrigem[]>;
  /**
   * How many of the devolução's items would lack a complete reference (chave +
   * origin `nItem`) — its NF-e would be refused, so the "emitir NF-e?" dialog
   * is skipped with a warning instead.
   */
  referenciasPendentes: number;
}

/**
 * Gather everything the "criar troca?" flow needs BEFORE the confirmation
 * dialog: the origin ids/baselines, whether an origin already has a devolução,
 * the devolução operação, and the referenced chaves. Returns null when the flow
 * doesn't apply (`values.ehSaida !== true`, or no `itensDevolvidos`).
 *
 * A missing origin doc contributes no baseline and no chave but STAYS in
 * `originIds` (and therefore in the devolução's `saidasRelacionadas`) —
 * legacy-faithful: the Flutter flow never read the origin docs at all, so a
 * dangling origin id still rides the link fields. The baselines let
 * {@link criarSaidaComDevolucao} drift-check the origins that DID exist here.
 */
export async function prepareDevolucaoSave(
  port: PedidoDevolucaoDataPort,
  args: { values: Pedido },
): Promise<DevolucaoSavePrepared | null> {
  const { values } = args;
  if (values.ehSaida !== true) return null;
  const itensDevolvidos = values.itensDevolvidos;
  if (itensDevolvidos == null || Object.keys(itensDevolvidos).length === 0) return null;

  // `''` is excluded like `'NONE'` (matching `novosOriginsDeTroca`): an empty
  // key would reach `getPedido('')` and throw an invalid doc-ref error.
  const originIds = Object.keys(itensDevolvidos).filter((k) => k !== NONE_KEY && k !== '');
  // Independent reads — the baselines, the origin NF-es and the operação never
  // feed each other, so run them all concurrently.
  const [origins, notasDeOrigem, operacao] = await Promise.all([
    Promise.all(originIds.map((originId) => port.getPedido(originId))),
    lerNotasDeOrigem(port, originIds),
    resolveDevolucaoOperacao(port, { integracaoOuterRef: values.integracaoPedidoOuterRef }),
  ]);
  const referenciasPendentes = contarReferenciasPendentes(
    Object.values(itensDaDevolucao(itensDevolvidos, notasDeOrigem)).flat(),
  );

  const originBaselines = new Map<string, Record<string, unknown>>();
  let temOutraDevolucao = false;
  originIds.forEach((originId, i) => {
    const origin = origins[i] ?? null;
    if (origin === null) return;
    originBaselines.set(originId, origin);
    if (Array.isArray(origin.entradasRelacionadas) && origin.entradasRelacionadas.length > 0) {
      temOutraDevolucao = true;
    }
  });
  return {
    originIds,
    originBaselines,
    temOutraDevolucao,
    operacao,
    notasDeOrigem,
    referenciasPendentes,
  };
}

/**
 * Create the saída AND its entrada devolução in ONE transaction (the legacy
 * #488 "criar troca" save): mint both numeros from the counter, drift-check +
 * link-update every origin, and write both pedidos.
 *
 * Origins with a prepare-time baseline are guarded like `savePedido`: missing
 * in the tx → `PedidoConflictError(null)`; any field drifted from the baseline
 * (`remotelyChangedFields`, stamps ignored) → `PedidoConflictError(txDoc)`.
 * Origins that were ALREADY missing at prepare are skipped for drift and only
 * link-updated if they exist in the tx (they stay in `saidasRelacionadas`
 * regardless — see {@link prepareDevolucaoSave}).
 *
 * The saída doc is prepared exactly like `createPedidoWithNumero` prepares its
 * doc (the resolved form values spread + `numero`; the adapter's converter
 * validates on set), plus `entradasRelacionadas: [devolucaoId]`.
 */
export async function criarSaidaComDevolucao(
  port: PedidoDevolucaoDataPort,
  args: {
    values: Pedido;
    prepared: DevolucaoSavePrepared;
    saidaOperacaoNome: string | null;
    enderecoCopyPlan?: PedidoEnderecoCopyPlan | null;
  },
): Promise<{
  saidaId: string;
  saidaNumero: string;
  devolucaoId: string;
  devolucaoNumero: string;
}> {
  const prepared = args.prepared;
  const values = aplicarPlanoDeCopiaDeEndereco(args.values, args.enderecoCopyPlan);
  const saidaId = port.newId();
  const devolucaoId = port.newId();
  const devolucaoDoc = buildDevolucaoPedido(port, {
    saida: values,
    itensDevolvidos: values.itensDevolvidos ?? {},
    operacaoOuterRef: prepared.operacao.outerRef,
    notasDeOrigem: prepared.notasDeOrigem,
    saidasRelacionadas: prepared.originIds,
  });
  const prefixes = [
    operacaoNumeroPrefix(args.saidaOperacaoNome),
    operacaoNumeroPrefix(prepared.operacao.nome),
  ];

  // Set by the FINAL (committed) `apply` attempt; reset per attempt since the
  // transaction re-runs `apply` on contention.
  let saidaNumero = '';
  let devolucaoNumero = '';
  await port.transact({
    reads: [
      PEDIDO_COUNTER_PATH,
      ...prepared.originIds.map(PEDIDO_PATH),
      ...enderecoCopyReadPaths(args.enderecoCopyPlan),
    ],
    apply: (docs) => {
      const ops: PedidoWriteOp[] = [];
      const { numeros, counterOp } = mintNumeros(docs.get(PEDIDO_COUNTER_PATH) ?? null, prefixes);
      saidaNumero = numeros[0] ?? '';
      devolucaoNumero = numeros[1] ?? '';
      ops.push(counterOp);
      ops.push(...buildEnderecoCopyOps(args.enderecoCopyPlan, docs, port.now()));

      for (const originId of prepared.originIds) {
        const txDoc = docs.get(PEDIDO_PATH(originId)) ?? null;
        const baseline = prepared.originBaselines.get(originId);
        if (baseline !== undefined) {
          if (txDoc === null) throw new PedidoConflictError(null);
          if (remotelyChangedFields(baseline, txDoc).length > 0) {
            throw new PedidoConflictError(txDoc);
          }
        }
        // No baseline AND missing in the tx too → keep the id in
        // `saidasRelacionadas` (legacy-faithful) but skip the link update.
        if (txDoc === null) continue;
        ops.push({
          type: 'update',
          path: PEDIDO_PATH(originId),
          data: {
            entradasRelacionadas: unionIds(txDoc.entradasRelacionadas, devolucaoId),
            ultimaModificacao: port.now(),
          },
        });
      }

      ops.push({
        type: 'set',
        path: PEDIDO_PATH(saidaId),
        data: {
          ...(values as unknown as Record<string, unknown>),
          entradasRelacionadas: [devolucaoId],
          numero: numeros[0],
          // `values` comes from PedidoForm, which seeds `timestamp: null` — so
          // without this the saída lands undated while the devolução written in
          // the SAME transaction gets `timestamp: now` from
          // `buildDevolucaoPedido`. `/pedidos` orders by `timestamp desc` and
          // null sorts last, so an undated pedido goes to the bottom of the
          // list it was just created from. Same create-only nullish coalesce as
          // `createPedidoWithNumero`.
          timestamp: values.timestamp ?? port.now(),
        },
      });
      ops.push({
        type: 'set',
        path: PEDIDO_PATH(devolucaoId),
        data: { ...devolucaoDoc, numero: numeros[1] },
      });
      return ops;
    },
  });
  return { saidaId, saidaNumero, devolucaoId, devolucaoNumero };
}

// ---------------------------------------------------------------------------
// Troca incidentes (#488)
// ---------------------------------------------------------------------------

/**
 * Origin pedido ids that are NEW in the edited `itensDevolvidos` versus the
 * stored one — the origins a re-save must write a troca incidente for (never
 * the `'NONE'`/`''` avulso buckets, never an origin already present).
 */
export function novosOriginsDeTroca(
  oldItens: ItensDevolvidos | null | undefined,
  newItens: ItensDevolvidos | null | undefined,
): string[] {
  const oldKeys = new Set(Object.keys(oldItens ?? {}));
  return Object.keys(newItens ?? {}).filter((k) => k !== NONE_KEY && k !== '' && !oldKeys.has(k));
}

/** The legacy auto-comment stamped on system-created incidentes (local clock). */
function autoComentario(nowMicros: number): string {
  const d = new Date(Math.floor(nowMicros / 1000));
  const pad = (n: number): string => String(n).padStart(2, '0');
  const data = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  const hora = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `Incidente criado automaticamente pelo sistema em ${data} as ${hora}.`;
}

/**
 * Shared writer for the troca/devolução return incidentes: one incidente per
 * origin pedido, pointing back at the created pedido (`externalId`). No-op when
 * `originIds` is empty (a re-save that added no new origin).
 */
async function registrarIncidentesDeRetorno(
  port: PedidoDataPort,
  args: {
    originIds: ReadonlyArray<string>;
    origem: number;
    tipo: string;
    /** The verb leading the motivo text (`'Troca'` / `'Devolução'`). */
    verbo: string;
    /** The created pedido the incidentes point back at. */
    refPedidoId: string;
    refPedidoNumero: string | null;
  },
): Promise<void> {
  if (args.originIds.length === 0) return;
  const ops = args.originIds.map((originId) =>
    buildIncidenteOp(port, originId, null, {
      origem: args.origem,
      tipo: args.tipo,
      motivoDoIncidente: `${args.verbo} criada com o pedido #${args.refPedidoNumero ?? args.refPedidoId}`,
      comentarios: autoComentario(port.now()),
      externalId: args.refPedidoId,
    }),
  );
  await port.commit(ops);
}

/**
 * Write one troca incidente (origem `troca`, tipo `'t'`) on each origin pedido,
 * pointing back at the saída (`externalId`). No-op when `originIds` is empty
 * (a re-save that added no new origin).
 */
export async function registrarIncidentesDeTroca(
  port: PedidoDataPort,
  args: {
    saidaPedidoId: string;
    saidaNumero: string | null;
    originIds: ReadonlyArray<string>;
  },
): Promise<void> {
  await registrarIncidentesDeRetorno(port, {
    originIds: args.originIds,
    origem: ORIGEM_INCIDENTE.troca,
    tipo: TIPO_INCIDENTE.troca,
    verbo: 'Troca',
    refPedidoId: args.saidaPedidoId,
    refPedidoNumero: args.saidaNumero,
  });
}

// ---------------------------------------------------------------------------
// Devolução integral (#551): seed + atomic create + incidente
// ---------------------------------------------------------------------------

/** A cancelled sale can still need a fiscal return, but never an exchange. */
export function estadoInicialDevolucaoIntegral(origin: Record<string, unknown>) {
  if (origin.ehSaida !== true) return null;
  if (origin.estado === ESTADO_PEDIDO.cancelado) return ESTADO_PEDIDO.cancelado;
  const estado = estadoPedidoSchema.safeParse(origin.estado);
  return estado.success && podeTrocar(estado.data) ? ESTADO_PEDIDO.iniciado : null;
}

/**
 * Origin fields the integral-devolução clone must NOT inherit: state/print/
 * marketplace/error/notes metadata that belongs to the SAÍDA, not the new
 * entrada. Stripped before the re-parse so schema defaults refill them.
 * `foiImpresso` is a justified addition to the legacy strip list: the new app
 * pairs it with `dtImpressao`, so carrying it over would mark a never-printed
 * entrada as printed.
 */
export const DEVOLUCAO_INTEGRAL_STRIP_KEYS = [
  'notaShopee',
  'estado',
  'dtImpressao',
  'foiImpresso',
  'ultimaModificacao',
  'timestamp',
  'error',
  'observacoesInternas',
  // The prepayment notas the ORIGIN settles (#331). The entrada would emit
  // them as its own `ide/gPagAntecipado`, and SEFAZ accepts that (the
  // referenced notas really are débito 06), so the same prepayment would be
  // abated twice. `duplicar` strips it for the same reason.
  'chNFePagamentoAntecipado',
  // Stock, marketplace timestamps and incident flags belong to the sale.
  // Firestore rejects a client create carrying any non-null server-owned field.
  ...(pedidoMeta.serverOwnedFields ?? []),
] as const;

/**
 * Build the pre-seeded form values for a devolução integral (#551): the origin
 * pedido cloned with the {@link DEVOLUCAO_INTEGRAL_STRIP_KEYS} removed and
 * re-parsed so defaults refill (cancelled sales stay cancelled, other eligible
 * sales restart at `iniciado`), `ehSaida: false`,
 * the devolução operação resolved from the origin's integração and the current
 * user as vendedor. Items are copied as-is, except that each one's
 * `dfeReferenciado` is replaced by the reference to the line it returns in the
 * origin's approved NF-e ({@link referenciarItensDaDevolucao}, #1683) — the
 * clone's own value is whatever the ORIGIN item referenced, never this — and
 * its `imposto` is cleared ({@link itemDaDevolucao}); `chNFeReferenciadas`
 * stays null (rule 1010).
 *
 * Deliberate divergence-safe cleanup beyond the strip keys: the clone also
 * nulls `entradasRelacionadas` / `saidasRelacionadas` / `itensDevolvidos` /
 * `numero` — the seed must not carry the origin's links or numero; the entrada
 * gets its own at save.
 *
 * Throws `PedidoConflictError` for a missing or ineligible origin.
 */
export async function buildDevolucaoIntegralSeed(
  port: PedidoDevolucaoDataPort,
  args: { originId: string; usuarioRef: string | null },
): Promise<{
  values: Record<string, unknown>;
  operacao: DevolucaoOperacaoInfo;
  originNumero: string | null;
}> {
  const origin = await port.getPedido(args.originId);
  if (origin === null) throw new PedidoConflictError(null);
  const estado = estadoInicialDevolucaoIntegral(origin);
  if (estado === null) throw new PedidoConflictError(origin);
  const originNumero = typeof origin.numero === 'string' ? origin.numero : null;

  const clone: Record<string, unknown> = { ...origin };
  for (const key of DEVOLUCAO_INTEGRAL_STRIP_KEYS) delete clone[key];

  // Independent reads — run the operação resolution and the origin NF-es
  // concurrently.
  const [operacao, notasDeOrigem] = await Promise.all([
    resolveDevolucaoOperacao(port, { integracaoOuterRef: origin.integracaoPedidoOuterRef }),
    lerNotasDeOrigem(port, [args.originId]),
  ]);

  const parsed = pedidoSchema.parse({
    ...clone,
    ehSaida: false,
    estado,
    operacaoPedidoOuterRef: operacao.outerRef,
    chNFeReferenciadas: null,
    vendedorPedidoOuterRef: args.usuarioRef,
    entradasRelacionadas: null,
    saidasRelacionadas: null,
    itensDevolvidos: null,
    numero: null,
  });
  const values = {
    ...parsed,
    itens: comReferencias(parsed.itens, notasDeOrigem.get(args.originId) ?? []),
  } as Record<string, unknown>;

  return { values, operacao, originNumero };
}

/**
 * `itens` with every line made a devolução line ({@link itemDaDevolucao}): its
 * `dfeReferenciado` replaced by its reference in the origin's notas, its
 * `imposto` cleared. The lines of all produtos are matched TOGETHER, in the
 * pedido's line order, because the origin numbered its dets across produtos.
 */
function comReferencias(
  itens: Record<string, ItemDoPedido[]>,
  notas: readonly NotaDeOrigem[],
): Record<string, ItemDoPedido[]> {
  const linhas = Object.entries(itens).flatMap(([key, lista]) =>
    lista.map((item, posicao) => ({ key, posicao, item })),
  );
  const refs = referenciarItensDaDevolucao(
    linhas.map((l) => l.item),
    notas,
  );
  const out: Record<string, ItemDoPedido[]> = {};
  for (const [key, lista] of Object.entries(itens)) out[key] = [...lista];
  linhas.forEach(({ key, posicao, item }, i) => {
    out[key]![posicao] = itemDaDevolucao(item, refs[i] ?? null);
  });
  return out;
}

/**
 * Create the entrada devolução integral (#551) in ONE transaction: mint its
 * numero, write the entrada with `saidasRelacionadas: [originId]`, and
 * link-update the origin (`entradasRelacionadas` union from the tx-read value —
 * race-free). Recheck eligibility and the cancellation status shown to the
 * operator on every attempt. The entrada doc is prepared exactly like
 * `createPedidoWithNumero` (values spread + `numero`; the adapter's converter
 * validates on set).
 */
export async function criarEntradaDevolucaoIntegral(
  port: PedidoDevolucaoDataPort,
  args: {
    values: Pedido;
    originId: string;
    origemCancelada: boolean;
    operacaoNome: string | null;
    enderecoCopyPlan?: PedidoEnderecoCopyPlan | null;
  },
): Promise<{ entradaId: string; numero: string }> {
  const entradaId = port.newId();
  const prefix = operacaoNumeroPrefix(args.operacaoNome);
  const values = aplicarPlanoDeCopiaDeEndereco(args.values, args.enderecoCopyPlan);

  // Set by the FINAL (committed) `apply` attempt; reset per attempt.
  let numero = '';
  await port.transact({
    reads: [
      PEDIDO_COUNTER_PATH,
      PEDIDO_PATH(args.originId),
      ...enderecoCopyReadPaths(args.enderecoCopyPlan),
    ],
    apply: (docs) => {
      const txOrigin = docs.get(PEDIDO_PATH(args.originId)) ?? null;
      if (txOrigin === null) throw new PedidoConflictError(null);
      const inicial = estadoInicialDevolucaoIntegral(txOrigin);
      if (inicial === null || (inicial === ESTADO_PEDIDO.cancelado) !== args.origemCancelada) {
        throw new PedidoConflictError(txOrigin);
      }
      const { numeros, counterOp } = mintNumeros(docs.get(PEDIDO_COUNTER_PATH) ?? null, [prefix]);
      numero = numeros[0] ?? '';
      return [
        counterOp,
        ...buildEnderecoCopyOps(args.enderecoCopyPlan, docs, port.now()),
        {
          type: 'set',
          path: PEDIDO_PATH(entradaId),
          data: {
            ...(values as unknown as Record<string, unknown>),
            ehSaida: false,
            estado: inicial === ESTADO_PEDIDO.cancelado ? inicial : values.estado,
            saidasRelacionadas: [args.originId],
            numero: numeros[0],
            // See the sibling stamp in `criarSaidaComDevolucao`: `args.values`
            // carries PedidoForm's `timestamp: null`, and an undated pedido
            // sorts last under the `/pedidos` `timestamp desc` default.
            timestamp: values.timestamp ?? port.now(),
          },
        },
        {
          type: 'update',
          path: PEDIDO_PATH(args.originId),
          data: {
            entradasRelacionadas: unionIds(txOrigin.entradasRelacionadas, entradaId),
            ultimaModificacao: port.now(),
          },
        },
      ];
    },
  });
  return { entradaId, numero };
}

/**
 * Write the devolução incidente (origem `devolucao`, tipo `'returns'`) on the
 * origin pedido, pointing back at the entrada (`externalId`).
 */
export async function registrarIncidenteDeDevolucaoIntegral(
  port: PedidoDataPort,
  args: { originId: string; entradaId: string; entradaNumero: string | null },
): Promise<void> {
  await registrarIncidentesDeRetorno(port, {
    originIds: [args.originId],
    origem: ORIGEM_INCIDENTE.devolucao,
    tipo: TIPO_INCIDENTE.devolucao,
    verbo: 'Devolução',
    refPedidoId: args.entradaId,
    refPedidoNumero: args.entradaNumero,
  });
}
