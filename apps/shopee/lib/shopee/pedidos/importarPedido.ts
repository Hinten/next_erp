/**
 * `importarPedidoShopee` — one Shopee order becomes one ERP pedido (#1513,
 * step 5, plan W2/W10 + R5's contract).
 *
 * This is the code-3 arm's whole body: the push says only "something changed",
 * and everything below is re-fetched from Shopee. **The push body is never
 * trusted** — not its status, not its `update_time`, not its `items`.
 *
 * ## The sequence, and why it is this order
 *
 *  1. ONE clock read (`nowMs` → `nowUs`, converted ONCE here and handed DOWN —
 *     nothing below this module converts a clock, except the aviso writers'
 *     own seam in `avisos/autorizacao.ts`, which the step-14 NF-e and step-15b
 *     despacho aviso resolves after the frete write go through with the same
 *     `nowMs`);
 *  2. `get_order_detail` — the authority for every field;
 *  3. `get_escrow_detail`, **CONTAINED**: it refines PRICES, and losing a
 *     refinement must not lose the pedido;
 *  4. produto resolution, memoised per `(item_id, model_id)` across the order;
 *  5. the stored pedido and the conta (their modalidade prices the order), the
 *     conta's active `int_frete` doc (one uncached query), the freight block
 *     stamped with its ref, then the items — whose mapper closes the order's
 *     money through `dinheiroShopee.ts` (lines, `descontoTotal`, the floor, the
 *     freight, the NF-e total and the pagamento figures);
 *  6. the buyer — `findOrCreateCliente` owns its identity-index transaction,
 *     separate from the pedido transaction, so the cliente and endereço are
 *     resolved HERE and only their outer-refs ride the pedido write, as
 *     fill-once fields the transaction re-checks against its own snapshot;
 *  7. the pedido transaction;
 *  8. the PAGAMENTO transaction (#1514, step 6) — a second, separate one, run
 *     unless the pedido write came out `ignorado-obsoleto`. ⚠️ It is NOT skipped
 *     by `ignorado-sem-mudanca`: the escrow has no clock of its own, so the fees
 *     can move while the order row does not;
 *  9. the per-line incidentes, AFTER the writes, so a line the stored pedido
 *     already binds raises nothing — and `shp-pagamento-divergente` when the
 *     buyer paid more than the lines state.
 *
 * ## The split: steps 1–5 + the conta read are a SEPARATE, read-only function
 *
 * `prepararImportacaoPedidoShopee` does everything above that only READS, and
 * `mapearPreparoPedidoShopee` turns its output plus the buyer refs into the four
 * write groups. `importarPedidoShopee` is the composition of the two plus the
 * writes (6, 7, 8) — so the dev rehearsal script can print what an import would
 * store without a second copy of the sequence. See
 * {@link PreparoPedidoShopee} for why that copy is the thing to avoid.
 *
 * ## Errors (rule 6 — narrow `instanceof`, rethrow the rest)
 *
 * ⚠️ **This module converts NO error into a disposition.** A throw is the
 * transient path and the queue owns the ladder; the error → `throw`/`defer`/
 * `park` table is the notification arm's (`notificacoes/notificacao.ts`), where
 * the pipeline's vocabulary lives. The only non-throwing wire branch is
 * `order_not_found`, which is a permanent provider fact about ONE order and
 * therefore an OUTCOME (`ignorado-inexistente`) rather than a failure — the arm
 * decides what to do with it.
 *
 * ⚠️ The escrow containment must NOT swallow a reauth or a rate limit.
 * `ShopeeReauthRequiredError` and `ShopeeRateLimitError` both EXTEND
 * `ShopeeApiError`, so the subclass checks come first: containing a dead grant
 * would import the order at detail-only prices and report success, and
 * containing a burst limit would spend the retry on a payload we already know is
 * incomplete. That list is `escrowNaoContido.ts`'s, shared with `capturar:pedido`
 * (which must not save an escrow the replay would fail on).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { millisToMicros } from '@delfrance/core/datetime';
import { type ViaCepClient, createViaCepClient } from '@delfrance/core/cep';
import { findOrCreateCliente } from '@delfrance/data/admin/clientes';
import { ensureEndereco } from '@delfrance/data/admin/enderecos';
import {
  clienteCollection,
  integracaoCollection,
  intFreteCollection,
  pedidoCollection,
} from '@delfrance/data/admin/collections';
import {
  idFromRef,
  recoverEnderecoFromCep,
  toOuterRef,
  type ClienteMatchKey,
  type EnderecoBuildOutcome,
  type EnderecoForcado,
  type FreteDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import {
  ShopeeApiError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeSchemaError,
  type ShopeeClient,
  type ShopeeEscrowDetail,
  type ShopeeOrderDetailRow,
  type ShopeeOrderItem,
} from '@delfrance/integrations-shopee';

import { resolverAvisosDeDespachoSeEncerrado } from '../avisos/despachoAutomatico';
import { readConta } from '../core/contaCache';
import { loadShopeeContext } from '../core/shopee';
import { shopeeHosts, shopeeSandbox } from '../env';
import { syncIntFreteShopee } from '../frete/intFrete';
import { resolverAvisoNfeSeEncerrado } from '../nfe/avisoNfe';
import {
  avaliarCapturaComprador,
  clienteDeShopee,
  enderecoDeShopee,
  exigirRegiaoForaDoBrasilParaSimulacao,
  exigirSandboxParaSimulacao,
  portoesDoEnderecoShopee,
  simularCompradorShopee,
  type CapturaComprador,
  type FonteCpfSimulado,
  type PortoesEnderecoShopee,
  type SimulacaoCompradorShopee,
} from './comprador';
import { modalidadeDoPedidoShopee } from './dinheiroShopee';
import { falhaDeEscrowNaoContida } from './escrowNaoContido';
import {
  registrarLinhasSemProduto,
  registrarPagamentoDivergente,
  type LinhaSemProdutoShopee,
} from './incidentesProduto';
import { mapearItensShopee, type ItensMapeadosShopee } from './itens';
import { mapearFreteInicialShopee, type PesoBrutoObservado } from './orderFreteMapping';
import { makePedidoIdShopee } from './orderIds';
import {
  REGIAO_BR_PEDIDO,
  mapearPedidoShopee,
  microsDeSegundosShopee,
  segundosShopeeUtilizaveis,
  type ContaBagShopee,
  type PedidoMapeadoShopee,
} from './orderMapping';
import { criarResolvedorDeLinhasShopee } from './produtoResolve';
import { observadosDoDetalheDoPedido } from './fretePushShopee';
import { salvarFreteShopee, type AcaoFreteShopee, type ResultadoFreteShopee } from './freteTx';
import { salvarPedidoShopee, type AcaoPedidoShopee } from './orderPedidoTx';
import {
  COMPOSICAO_TARIFAS,
  mapearPagamentosShopee,
  statusPagamentoDeOrderStatus,
  tarifasDeShopee,
  type PagamentosMapeadosShopee,
} from './pagamentoMapping';
import {
  salvarPagamentosShopee,
  type AcaoPagamentosShopee,
  type ResultadoPagamentosShopee,
} from './pagamentoTx';

/* -------------------------------------------------------------------------- */
/*                                  contract                                   */
/* -------------------------------------------------------------------------- */

/** Shopee's own error code for "this shop has no such order". */
export const SHOPEE_ERRO_ORDER_NOT_FOUND = 'order_not_found';

export interface AlvoDeImportacaoShopee {
  readonly integracaoId: string;
  readonly shopId: number;
  readonly orderSn: string;
  /** The task's ONE clock read, in MILLISECONDS. The µs conversion is inside. */
  readonly nowMs: number;
}

export type AcaoImportacaoPedidoShopee =
  | AcaoPedidoShopee
  /**
   * Shopee denies the order — `order_not_found`, or an `order_list` that came
   * back without the row we asked for. A permanent fact about ONE order, so it
   * is an OUTCOME rather than a throw; the notification arm decides the
   * disposition (R5 parks it).
   */
  | 'ignorado-inexistente';

export interface ResultadoImportacaoPedidoShopee {
  readonly kind: 'pedido';
  readonly acao: AcaoImportacaoPedidoShopee;
  readonly orderSn: string;
  /** `null` only on `ignorado-inexistente`. */
  readonly pedidoId: string | null;
  /** Shopee's `order_status`, VERBATIM. `null` only on `ignorado-inexistente`. */
  readonly orderStatus: string | null;
  /** Lines that resolved to no produto AND were not already stored bound. */
  readonly itensSemProduto: number;
  /**
   * The pagamento transaction's own outcome (#1514, step 6), or `null` when it
   * did not run — `ignorado-inexistente`, and a pedido write that came out
   * `ignorado-obsoleto`.
   */
  readonly acaoPagamentos: AcaoPagamentosShopee | null;
  /** Pagamento documents created or updated by this import. */
  readonly pagamentosGravados: number;
  /**
   * The shipment transaction's own outcome (#1515, step 7 — the code-3
   * BACKSTOP), or `null` when it did not run: `ignorado-inexistente`, and a
   * pedido write that came out `ignorado-obsoleto`.
   */
  readonly acaoFrete: AcaoFreteShopee | null;
  /**
   * Rows in the per-package diary this import WROTE — `0` on every outcome that
   * wrote nothing, exactly like {@link pagamentosGravados}. The diary's SIZE on
   * a no-op delivery rides the log line instead.
   */
  readonly pacotesGravados: number;
  /**
   * A short machine-readable tail for the log filter — the action, so a Cloud
   * Logging query separates "we created a pedido" from "Shopee denied the
   * order" without opening a document.
   */
  readonly detail: string;
  /**
   * What the buyer resolution did on a TEST buyer-mode run — the key is ABSENT
   * on every real import (spread-or-nothing), so no caller but the CLI sees it.
   */
  readonly compradorDeTeste?: {
    readonly cliente: ClienteResolvidoShopee | null;
    readonly enderecoOuterRef: string | null;
    /** Whose document the buyer row carried — a source NAME, never the digits. */
    readonly fonteDoCpf: FonteCpfSimulado;
  };
}

/** `findOrCreateCliente`'s answer on one run, reduced to ids and verdicts. */
export interface ClienteResolvidoShopee {
  readonly clienteId: string;
  readonly criado: boolean;
  readonly matchedBy: ClienteMatchKey | null;
}

export interface ShopeeImportarPedidoDeps {
  /**
   * The client seam. Default: `loadShopeeContext(db, id).createShopClient()` —
   * the same chain the order backfill uses, and the token rides as a FUNCTION so
   * one that lapses mid-import is renewed rather than replayed dead.
   */
  readonly clientFor?: (db: Firestore, integracaoId: string) => Promise<ShopeeClient>;
  /** The ViaCEP client used to recover an unmappable UF. Shared per process. */
  readonly viaCep?: ViaCepClient;
  /**
   * ⚠️ TEST ONLY — the `importar:pedido` CLI's buyer mode, and nothing else may
   * pass it (`simulacaoComprador.test.ts` greps every route, sweep, trigger and
   * notification arm). It rewrites ONLY the row the buyer adapter reads
   * (`simularCompradorShopee`); the real row still drives every other field.
   * This module re-checks the CLI's two guards itself — the sandbox override
   * from ITS OWN environment, the real region from the order it read — and
   * throws before any buyer or pedido write when either fails (the write half,
   * {@link gravarPreparoPedidoShopee}, checks both again).
   */
  readonly simulacaoComprador?: SimulacaoCompradorShopee;
}

/**
 * Process-wide ViaCEP client, built on first use so its memo (and its in-flight
 * dedup) spans every import this instance serves.
 */
let viaCepPadrao: ViaCepClient | undefined;

/* -------------------------------------------------------------------------- */
/*                                the wire reads                               */
/* -------------------------------------------------------------------------- */

async function clienteShopee(
  db: Firestore,
  integracaoId: string,
  deps: ShopeeImportarPedidoDeps,
): Promise<ShopeeClient> {
  if (deps.clientFor !== undefined) return deps.clientFor(db, integracaoId);
  const ctx = await loadShopeeContext(db, integracaoId);
  return ctx.createShopClient();
}

/**
 * The escrow, or `null` — the ONE contained wire failure in this module.
 *
 * ⚠️ Order matters: the two subclasses that must NEVER be contained are checked
 * first (see the module header) — through `falhaDeEscrowNaoContida`, the ONE
 * list `capturar:pedido` reads too.
 */
async function lerEscrowContido(
  client: ShopeeClient,
  orderSn: string,
): Promise<ShopeeEscrowDetail | null> {
  try {
    return await client.getEscrowDetail({ orderSn });
  } catch (err) {
    if (falhaDeEscrowNaoContida(err)) throw err;
    if (err instanceof ShopeeSchemaError) {
      // ⚠️ Shopee's own doc sample sends `0.1` for every `kit_items` id, and the
      // wire schema declares them as integers — so a genuinely fractional id
      // fails the WHOLE escrow parse and every kit order silently prices from
      // the detail. Naming the path here is what makes that visible on the first
      // real BR kit order instead of six months later.
      const kit = err.campos.some((c) => c.includes('kit_items'));
      console.warn('[shopee/pedidos] escrow ilegível — preços virão do detalhe', {
        orderSn,
        campos: err.campos,
        kitItems: kit,
      });
      return null;
    }
    if (
      err instanceof ShopeeApiError ||
      err instanceof ShopeeHttpError ||
      err instanceof ShopeeNetworkError
    ) {
      console.warn('[shopee/pedidos] escrow indisponível — preços virão do detalhe', {
        orderSn,
        classe: err.name,
        codigo: err instanceof ShopeeApiError ? err.code : null,
      });
      return null;
    }
    throw err;
  }
}

/**
 * The SKU this line resolves on — `model_sku` first, then `item_sku`, VERBATIM.
 *
 * ⚠️ It must answer exactly what `mapearItensShopee` stores on the line, or the
 * produto would be resolved on one string and the pedido would remember another.
 * `importarPedido.test.ts` pins the two against each other over the empty /
 * whitespace / both-empty vectors rather than trusting this comment.
 */
function skuDaLinhaShopee(linha: ShopeeOrderItem): string | null {
  return naoVazio(linha.model_sku) ?? naoVazio(linha.item_sku);
}

function naoVazio(v: string | null | undefined): string | null {
  return v != null && v !== '' ? v : null;
}

/* -------------------------------------------------------------------------- */
/*                                  the buyer                                  */
/* -------------------------------------------------------------------------- */

export interface CompradorResolvido {
  readonly clienteOuterRef: string | null;
  readonly enderecoOuterRef: string | null;
  readonly camposRecusadosExtra: readonly string[];
  /** `findOrCreateCliente`'s answer, or `null` when it did not run. Reported, never mapped. */
  readonly clienteResolvido?: ClienteResolvidoShopee | null;
}

/**
 * The endereço the buyer block would build: the buyer row's address under the
 * order's REAL region. ONE composition, read by {@link resolverComprador} and by
 * the buyer-mode preview in the read-only half, so the two cannot disagree.
 */
function enderecoDoComprador(
  detalheComprador: ShopeeOrderDetailRow,
  regiaoDoPedido: string | null,
): EnderecoBuildOutcome | null {
  return enderecoDeShopee(detalheComprador.recipient_address, regiaoDoPedido);
}

/**
 * Resolve the cliente and the endereço BEFORE the transaction, honouring
 * fill-once per FIELD.
 *
 * ⚠️ The stored refs are read OUTSIDE the transaction here, and that read is a
 * CHEAP SKIP, never the guard: it saves a `findOrCreateCliente` round trip for a
 * pedido that is already linked. The guard is the fill-once re-check inside
 * `salvarPedidoShopee`, against that transaction's own snapshot (rule 7 — a
 * predicate re-checked against a binding read outside the transaction is not a
 * guard).
 *
 * ⚠️ A masked import returns all-null and stamps nothing: there is no partial
 * write, no placeholder, and structurally nothing that could unlink an
 * already-linked cliente.
 */
async function resolverComprador(
  db: Firestore,
  args: {
    /** The row the buyer adapter reads — the real one, or its test-only simulation. */
    readonly detalhe: ShopeeOrderDetailRow;
    /** The order's REAL region — the endereço's `paisId`, simulation or not. */
    readonly regiaoDoPedido: string | null;
    /** `false` only in buyer mode without `--importar-endereco`. */
    readonly gravarEndereco: boolean;
    readonly armazenado: Record<string, unknown> | null;
    readonly nowMs: number;
    readonly viaCep: ViaCepClient;
  },
): Promise<CompradorResolvido> {
  const { detalhe, armazenado, nowMs } = args;
  const orderSn = detalhe.order_sn;
  const camposRecusadosExtra: string[] = [];
  let clienteResolvido: ClienteResolvidoShopee | null = null;

  const refClienteArmazenado =
    typeof armazenado?.clientePedidoOuterRef === 'string' ? armazenado.clientePedidoOuterRef : null;
  const refEnderecoArmazenado =
    typeof armazenado?.enderecoFiscalOuterRef === 'string'
      ? armazenado.enderecoFiscalOuterRef
      : null;

  let clienteOuterRef: string | null = null;
  let clienteId: string | null = refClienteArmazenado ? idFromRef(refClienteArmazenado) : null;

  if (refClienteArmazenado == null) {
    const campos = clienteDeShopee(detalhe);
    if (campos !== null) {
      const resultado = await findOrCreateCliente(db, { fields: campos, nowMs });
      clienteId = resultado.clienteId;
      clienteOuterRef = toOuterRef(clienteCollection.docPath({}, resultado.clienteId));
      clienteResolvido = {
        clienteId: resultado.clienteId,
        criado: resultado.created,
        matchedBy: resultado.matchedBy,
      };
      if (resultado.rejected.length > 0) {
        // A telefone/e-mail hit whose document contradicts this buyer's. Ids and
        // match KEYS only — never the values that were compared.
        console.warn('[shopee/pedidos] candidatos a cliente recusados por documento divergente', {
          orderSn,
          recusados: resultado.rejected.map((r) => ({ id: r.id, chave: r.matchedBy })),
        });
      }
      if (resultado.dropped.length > 0) {
        console.warn('[shopee/pedidos] campos do cliente descartados', {
          orderSn,
          campos: resultado.dropped,
        });
      }
    }
  }

  // The endereço lives UNDER the cliente, so it needs one — either the stored
  // link or the one just resolved.
  if (refEnderecoArmazenado == null && clienteId != null && args.gravarEndereco) {
    const resultado = enderecoDoComprador(detalhe, args.regiaoDoPedido);
    if (resultado != null) {
      let campos: EnderecoForcado | null = null;
      if (resultado.kind === 'sem-cep') {
        // ⚠️ NOT harmless: without an `enderecoFiscalOuterRef` the pedido can
        // never be fiscalizado. It used to be swallowed in total silence.
        camposRecusadosExtra.push('endereco:sem-cep');
        console.warn('[shopee/pedidos] endereço sem CEP — o pedido fica sem endereço fiscal', {
          orderSn,
        });
      } else if (resultado.kind === 'uf-desconhecida') {
        const recuperado = await recoverEnderecoFromCep(resultado, args.viaCep);
        campos = recuperado.fields;
        if (!recuperado.ufResolvida) {
          // ViaCEP could not answer, so the endereço keeps the builder's `AC`. It
          // is still worth storing: a wrong UF cannot reach a signed XML (the
          // município code is null, so emission throws), whereas no endereço at
          // all strands the pedido short of an NF-e for ever.
          camposRecusadosExtra.push('endereco:uf-desconhecida');
          console.warn('[shopee/pedidos] UF não resolvida pelo CEP — endereço gravado com AC', {
            orderSn,
          });
        }
      } else {
        campos = resultado.fields;
      }

      if (campos != null) {
        const enderecoId = await ensureEndereco(db, clienteId, campos);
        return {
          clienteOuterRef,
          enderecoOuterRef: toOuterRef(`clientes/${clienteId}/enderecos/${enderecoId}`),
          camposRecusadosExtra,
          clienteResolvido,
        };
      }
    }
  }

  return { clienteOuterRef, enderecoOuterRef: null, camposRecusadosExtra, clienteResolvido };
}

/* -------------------------------------------------------------------------- */
/*                        the READ-ONLY half of an import                      */
/* -------------------------------------------------------------------------- */

/**
 * Everything one import READS from Shopee and from Firestore, plus everything
 * the pure mappers derive from it — and **not one write**.
 *
 * ⚠️ It exists so the dev rehearsal script (`scripts/importar-pedido.ts`, root
 * CLAUDE.md rule 8) can show what an import WOULD store without a second copy of
 * this composition. The root CLAUDE.md names that copy by its failure: #1369
 * shipped a panel whose header called itself a "line-for-line mirror" of a
 * resolver and which had already drifted in two places, both green, both
 * commented. Reviewers cannot diff two files by eye; the compiler can, once
 * there is only one — so the script calls THIS function and
 * {@link mapearPreparoPedidoShopee}, exactly as {@link importarPedidoShopee}
 * does, and a change here reaches both callers or neither.
 *
 * ⚠️ **The no-write property is STRUCTURAL, not a promise in a comment**: the
 * four writers on the pedido path (`findOrCreateCliente`, `ensureEndereco`,
 * `salvarPedidoShopee`, `registrarLinhasSemProduto`) are all called from
 * {@link importarPedidoShopee} and none of them appears in this body. The
 * `pedidoCollection` read below is a `.get()`; the conta's `int_frete` lookup
 * (`syncIntFreteShopee.buscarIntFreteDaConta`, with no transaction handle) is a
 * query `.get()`; the produto cascade and `readConta` are reads. Keep it that
 * way — a write added here would silently make `--dry-run` write.
 */
export interface PreparoPedidoShopee {
  /** The reconciled `get_order_detail` row — the authority for every field. */
  readonly linha: ShopeeOrderDetailRow;
  /** `null` when the escrow call was CONTAINED, or the order is unpaid. */
  readonly escrow: ShopeeEscrowDetail | null;
  readonly pedidoId: string;
  /** The stored pedido as it was read BEFORE the write, or `null`. */
  readonly armazenado: Record<string, unknown> | null;
  /** The order-clock watermark, µs. */
  readonly watermarkUs: number;
  /** The caller's ONE clock read, µs. */
  readonly nowUs: number;
  /**
   * The mapped freight block, `integracaoFreteOuterRef` already stamped with the
   * conta's ACTIVE `int_frete` doc (`null` when it has none) — what a CREATE
   * writes, and what the rehearsal prints.
   */
  readonly frete: FreteDoPedido;
  readonly pesosObservados: readonly PesoBrutoObservado[];
  readonly mapeados: ItensMapeadosShopee;
  /** The verdict a write stores — on the SIMULATED buyer row in buyer mode. */
  readonly captura: CapturaComprador;
  readonly conta: ContaBagShopee;
  /** `null` on every real import; the TEST buyer mode's inputs and preview otherwise. */
  readonly simulacao: SimulacaoAplicadaShopee | null;
}

/** What the TEST buyer mode changed, kept beside the real row it did not touch. */
export interface SimulacaoAplicadaShopee {
  readonly pedida: SimulacaoCompradorShopee;
  /** The row the buyer adapter reads (`simularCompradorShopee`'s output). */
  readonly detalheComprador: ShopeeOrderDetailRow;
  /** The verdict on the REAL row — what a normal import would have stored. */
  readonly capturaReal: CapturaComprador;
  readonly cpfDeTesteAplicado: boolean;
  /**
   * Whose document the buyer row carries — Shopee's usable one, `--cpf-teste`,
   * or the repo's fake (that precedence). The collision check runs on THAT
   * document; the reports name the source, never the digits.
   */
  readonly fonteDoCpf: FonteCpfSimulado;
  /** The substitute was put into a block — `false` over a `null` `recipient_address`. */
  readonly nomeTesteAplicado: boolean;
  readonly cepTesteAplicado: boolean;
  /**
   * `enderecoDeShopee`'s gates over the buyer row — `null` when it carries no
   * block. The SAME answer the builder below consumed, so the preview cannot
   * name a refusal the import would not make.
   */
  readonly portoesEndereco: PortoesEnderecoShopee | null;
  /**
   * The endereço {@link resolverComprador} would build (before any ViaCEP
   * recovery, which only a write runs) — or `null` when its gates refuse.
   */
  readonly endereco: EnderecoBuildOutcome | null;
}

export type PreparoImportacaoPedidoShopee =
  | { readonly kind: 'preparo'; readonly preparo: PreparoPedidoShopee }
  /** Shopee denies the order — the importer's own `ignorado-inexistente`. */
  | { readonly kind: 'inexistente'; readonly resultado: ResultadoImportacaoPedidoShopee };

export async function prepararImportacaoPedidoShopee(
  db: Firestore,
  alvo: AlvoDeImportacaoShopee,
  deps: ShopeeImportarPedidoDeps = {},
): Promise<PreparoImportacaoPedidoShopee> {
  const { integracaoId, orderSn, nowMs } = alvo;
  // ⚠️ The ONE CLOCK read in this channel's pedido path, converted once and
  // handed down — nothing below re-reads a clock. It is not the only unit
  // conversion: `orderMapping.ts` converts Shopee's SECONDS and
  // `orderFreteMapping.ts` the cutoff helper's MILLISECONDS, both from wire
  // values rather than from a clock. The four seams are listed in
  // `apps/shopee/CLAUDE.md`.
  const nowUs = millisToMicros(nowMs);

  // TEST buyer mode, guard 1 of 2 — BEFORE any Shopee call, from THIS process's
  // environment rather than the caller's word.
  if (deps.simulacaoComprador !== undefined) await exigirSandboxDoAmbiente();

  const client = await clienteShopee(db, integracaoId, deps);

  let detalhe;
  try {
    detalhe = await client.getOrderDetail({
      orderSnList: [orderSn],
      // Without this a PENDING order's status is undocumented and
      // `pending_terms` never comes back at all.
      requestOrderStatusPending: true,
    });
  } catch (err) {
    // ⚠️ `order_not_found` classifies as kind `other`, so no reauth or rate-limit
    // subclass can carry that code — but the check is on the CODE, so widening
    // this catch later cannot silently absorb one.
    if (err instanceof ShopeeApiError && err.code === SHOPEE_ERRO_ORDER_NOT_FOUND) {
      return { kind: 'inexistente', resultado: inexistente(orderSn, 'order_not_found') };
    }
    throw err;
  }

  // ⚠️ Shopee may answer with FEWER rows than were asked for. Reconcile by
  // `order_sn`, never by position.
  const linha = detalhe.order_list.find((r) => r.order_sn === orderSn);
  if (linha === undefined) {
    return { kind: 'inexistente', resultado: inexistente(orderSn, 'ausente-no-order_list') };
  }

  // TEST buyer mode, guard 2 of 2 — the REAL order-level region, read off the
  // order itself. Before any buyer or pedido write: this whole half has none.
  const pedida = deps.simulacaoComprador ?? null;
  if (pedida !== null) exigirRegiaoForaDoBrasilParaSimulacao(linha.region);
  const simulado = pedida === null ? null : simularCompradorShopee(linha, pedida);

  // The order clock, in µs — ONE named conversion from SECONDS. A zero-filled
  // `update_time` falls back to the wall clock, which is the same unit and the
  // honest "we saw it now" answer.
  const atualizadoEm = segundosShopeeUtilizaveis(linha.update_time);
  const watermarkUs = atualizadoEm == null ? nowUs : microsDeSegundosShopee(atualizadoEm);

  const escrow = await lerEscrowContido(client, orderSn);

  // Produto resolution first: the item mapper is synchronous and reads the map.
  const resolvedor = criarResolvedorDeLinhasShopee(db, integracaoId);
  for (const item of linha.item_list ?? []) {
    await resolvedor.resolver({
      itemId: item.item_id,
      modelId: item.model_id ?? null,
      sku: skuDaLinhaShopee(item),
    });
  }

  // The conta's ACTIVE `int_frete` doc (Lucas, 2026-11-18 — reversing step 20's
  // "no pedido this app imports points at it"), through the app's ONE binding:
  // the same core lookup Mercado Livre, Amazon and Loja Integrada run, UNCACHED
  // like Amazon's and Loja Integrada's (its answer feeds a write; Mercado Livre
  // caches its own at a wrapper) — a plain query `.get()` outside any
  // transaction, so this half stays write-free. None active — no doc yet, a
  // deactivated one, or a conta the trigger left `incompleto` (no doc at all) —
  // is `null`, and the pedido's `integracaoFreteOuterRef` is `null` as before
  // the reversal. Never a derived `shopee-<id>`: a migrated conta's doc keeps
  // its legacy auto id. The doc's `horarioDeCorte` is NOT read: the cut-off
  // stays `HORARIO_DE_CORTE_PADRAO_SHOPEE` (`orderFreteMapping.ts`).
  // Rule 7's accepted residual: the ref is decided HERE, before the pedido
  // transaction, and re-applied verbatim on an OCC retry, so a doc deactivated
  // or replaced between this read and the create is still stamped. Harmless —
  // it is a pointer to a doc that is never deleted (deactivation keeps it), a
  // concurrent create of the same order runs the same lookup, and no update
  // ever rewrites it.
  const intFrete = await syncIntFreteShopee.buscarIntFreteDaConta(db, integracaoId, {
    apenasAtivo: true,
  });

  const pedidoId = makePedidoIdShopee(integracaoId, orderSn);
  // The cheap skip — see `resolverComprador`. The transaction re-checks.
  const snapshot = await pedidoCollection.docRef(db, {}, pedidoId).get();
  const armazenado = snapshot.exists ? ((snapshot.data() ?? {}) as Record<string, unknown>) : null;

  const conta = await readConta(db, integracaoId);
  // The modalidade the money is priced with: the stored block's (what the NF-e
  // reads) on an existing pedido, else the conta's `modalidadeFreteImportacao`,
  // else FOB — and the seed a CREATE writes. Rule 7's accepted residual: decided
  // from the read above, outside the transaction; the block is never rewritten
  // by an import and the Frete tab is read-only for a Shopee order.
  const modalidade = modalidadeDoPedidoShopee(armazenado, conta?.modalidadeFreteImportacao);

  const { frete: freteMapeado, pesosObservados } = mapearFreteInicialShopee({
    detalhe: linha,
    escrow,
    watermarkUs,
    modalidade,
  });
  // Stamped on the mapped block right after the mapper (whose signature stays
  // pure over the wire). Only a CREATE writes it — the whole mapped block lands
  // there; an UPDATE refreshes seven OTHER fields over the stored spread
  // (`mesclarFreteInicialShopee`), so a stored ref, or a stored null, is kept:
  // only NEW pedidos get the ref (Lucas, 2026-11-18).
  const frete: FreteDoPedido = {
    ...freteMapeado,
    integracaoFreteOuterRef:
      intFrete === null ? null : toOuterRef(intFreteCollection.docPath({}, intFrete.id)),
  };
  const mapeados = mapearItensShopee({
    detalhe: linha,
    escrow,
    resolucoes: resolvedor.resultados(),
    modalidade,
    nowUs,
  });

  const capturaReal = avaliarCapturaComprador({
    detail: linha,
    statusObservado: linha.order_status,
  });

  return {
    kind: 'preparo',
    preparo: {
      linha,
      escrow,
      pedidoId,
      armazenado,
      watermarkUs,
      nowUs,
      frete,
      pesosObservados,
      mapeados,
      // The status is ALWAYS the real one: the simulation rewrites who the buyer
      // is, never where the order stands in Shopee's unmask window.
      captura:
        simulado === null
          ? capturaReal
          : avaliarCapturaComprador({
              detail: simulado.linha,
              statusObservado: linha.order_status,
            }),
      simulacao:
        pedida === null || simulado === null
          ? null
          : {
              pedida,
              detalheComprador: simulado.linha,
              capturaReal,
              cpfDeTesteAplicado: simulado.cpfDeTesteAplicado,
              fonteDoCpf: simulado.fonteDoCpf,
              nomeTesteAplicado: simulado.nomeTesteAplicado,
              cepTesteAplicado: simulado.cepTesteAplicado,
              portoesEndereco:
                simulado.linha.recipient_address == null
                  ? null
                  : portoesDoEnderecoShopee(simulado.linha.recipient_address, linha.region),
              endereco: enderecoDoComprador(simulado.linha, linha.region),
            },
      conta: {
        integracaoPedidoOuterRef: toOuterRef(integracaoCollection.docPath({}, integracaoId)),
        // ⚠️ A conta with no tabela/operação writes NULL rather than a guess — and
        // a pedido with no operação reserves no stock, which is the honest
        // consequence of an unconfigured conta rather than a hidden one.
        listaDePrecosOuterRef: conta?.tabelaNormalOuterRef ?? null,
        operacaoPedidoOuterRef: conta?.operacaoOuterRef ?? null,
        modalidadeFreteImportacao: conta?.modalidadeFreteImportacao ?? null,
      },
    },
  };
}

/**
 * The four write groups for one prepared order, given the buyer refs the CALLER
 * resolved. Pure.
 *
 * ⚠️ The dry-run passes all-null: it resolves no buyer, because resolving one
 * means `findOrCreateCliente`, which is a write. So a dry-run's
 * `clientePedidoOuterRef` is `null` for an order the live run WOULD link, and
 * the script says so rather than letting the reader infer a refusal. The capture
 * VERDICT is not affected — it is derived from the wire payload alone.
 */
export function mapearPreparoPedidoShopee(
  preparo: PreparoPedidoShopee,
  comprador: CompradorResolvido,
): PedidoMapeadoShopee {
  return mapearPedidoShopee({
    detalhe: preparo.linha,
    itens: preparo.mapeados.itens,
    descontoTotal: preparo.mapeados.dinheiro.descontoTotal,
    dinheiroProvisorio: preparo.mapeados.dinheiro.provisorio,
    frete: preparo.frete,
    conta: preparo.conta,
    captura: preparo.captura,
    camposRecusadosExtra: comprador.camposRecusadosExtra,
    clientePedidoOuterRef: comprador.clienteOuterRef,
    enderecoFiscalOuterRef: comprador.enderecoOuterRef,
    watermarkUs: preparo.watermarkUs,
  });
}

/* -------------------------------------------------------------------------- */
/*                                 the importer                                */
/* -------------------------------------------------------------------------- */

/**
 * The TEST buyer mode's sandbox guard, read from THIS process's environment
 * rather than the caller's word. The price module's override is loaded only
 * here, so a real import's module graph does not grow.
 */
async function exigirSandboxDoAmbiente(): Promise<void> {
  const { overrideDeSandboxAtivo } = await import('../precos/regiaoPreco');
  exigirSandboxParaSimulacao(
    overrideDeSandboxAtivo({ sandbox: shopeeSandbox(), hosts: shopeeHosts() }),
  );
}

export async function importarPedidoShopee(
  db: Firestore,
  alvo: AlvoDeImportacaoShopee,
  deps: ShopeeImportarPedidoDeps = {},
): Promise<ResultadoImportacaoPedidoShopee> {
  const preparado = await prepararImportacaoPedidoShopee(db, alvo, deps);
  if (preparado.kind === 'inexistente') return preparado.resultado;
  return gravarPreparoPedidoShopee(db, alvo, preparado.preparo, deps);
}

/**
 * The WRITE half of {@link importarPedidoShopee}, over a preparo the caller
 * already holds — so a caller that must decide something on the read-only
 * half's answer (the CLI's TEST buyer mode refuses a collision first) writes
 * exactly what it checked, with no second Shopee read in between.
 *
 * ⚠️ A preparo carrying a `simulacao` is re-checked HERE too, before any buyer
 * or pedido write: the sandbox override from this process's environment and
 * the REAL region off the preparo's own row.
 */
export async function gravarPreparoPedidoShopee(
  db: Firestore,
  alvo: AlvoDeImportacaoShopee,
  preparo: PreparoPedidoShopee,
  deps: Omit<ShopeeImportarPedidoDeps, 'simulacaoComprador'> = {},
): Promise<ResultadoImportacaoPedidoShopee> {
  const { integracaoId, shopId, orderSn, nowMs } = alvo;
  const { linha, escrow, pedidoId, armazenado, watermarkUs, nowUs, frete, pesosObservados } =
    preparo;
  const mapeados = preparo.mapeados;
  const simulacao = preparo.simulacao;
  if (simulacao !== null) {
    await exigirSandboxDoAmbiente();
    exigirRegiaoForaDoBrasilParaSimulacao(linha.region);
  }

  const comprador = await resolverComprador(db, {
    detalhe: simulacao?.detalheComprador ?? linha,
    regiaoDoPedido: linha.region,
    gravarEndereco: simulacao?.pedida.importarEndereco ?? true,
    armazenado,
    nowMs,
    viaCep: deps.viaCep ?? (viaCepPadrao ??= createViaCepClient()),
  });

  const mapeado = mapearPreparoPedidoShopee(preparo, comprador);

  const resultado = await salvarPedidoShopee(db, { pedidoId, mapeado, watermarkUs, nowUs });

  // Step 6 (#1514) — the SECOND transaction, gated on the pedido write's own
  // outcome. `ignorado-obsoleto` means a NEWER delivery already landed, so this
  // payload's money is stale too; `ignorado-inexistente` never reaches here.
  // ⚠️ `ignorado-sem-mudanca` does NOT skip: the escrow carries no clock of its
  // own and `escrow_amount` is documented to move until the order completes, so
  // the fees change while the order row does not.
  let mapeadosPag: PagamentosMapeadosShopee | null = null;
  let pagamentos: ResultadoPagamentosShopee | null = null;
  let frete7: ResultadoFreteShopee | null = null;
  let avisoNfeResolvido = false;
  let despachoResolvidos = 0;
  let etiquetaResolvida = false;
  if (resultado.acao !== 'ignorado-obsoleto') {
    mapeadosPag = mapearPagamentosShopee({
      linha,
      escrow,
      // The money model's figures, never recomputed and never `escrow_amount`:
      // once the escrow answers, the buyer leg and the cupom leg sum to what
      // the NF-e states. Provisional money freezes the stored pagamentos' DATA.
      valorDoComprador: mapeados.dinheiro.pagamento.valorDoComprador,
      cupomShopee: mapeados.dinheiro.pagamento.cupomShopee,
      dinheiroProvisorio: mapeados.dinheiro.provisorio,
      watermarkUs,
      nowUs,
      contaId: integracaoId,
      orderSn,
    });
    pagamentos = await salvarPagamentosShopee(db, {
      pedidoId,
      contaId: integracaoId,
      orderSn,
      watermarkUs,
      nowUs,
      mapeados: mapeadosPag,
      // ⚠️ Supplied separately because the mapper's creation gate empties `docs`
      // whenever `pay_time` is unusable, and a `CANCELLED` re-read whose
      // `pay_time` came back `0` must still reverse a stored `aprovado`. Same
      // pure function the mapper calls — one implementation, two callers.
      alvoStatus: statusPagamentoDeOrderStatus(linha.order_status),
    });

    // Step 7 (#1515) — the THIRD transaction, and the BACKSTOP source of the
    // shipment state. The pushes that carry it (codes 4/30/47) are lossy by
    // design (`timeout=3`, `guarantee=0`, three retries and then gone) and the
    // sandbox console cannot emit codes 30/47 at all, so the SAME pure fold runs
    // on every order import over the `package_list[]` this call already fetched.
    // NO new Shopee call, and no new clock read — `nowUs` is this path's single
    // `millisToMicros` (µs site 2), handed down.
    // ⚠️ `ignorado-sem-mudanca` does NOT skip: `mesmoFrete` compares only the
    // seven refreshable fields, so it says nothing at all about `estado`,
    // `codRastreio` or the diary — a package can move while the order row does
    // not. Only `ignorado-obsoleto` skips, exactly like the pagamentos.
    // ⚠️ ONE projection, handed to the transaction AND to the step-15b despacho
    // resolver below, so the two can never read different packages.
    const observados = observadosDoDetalheDoPedido(linha, {
      // ⚠️ SECONDS, the value BEFORE step 5 converted it — never `watermarkUs / 1e6`.
      relogioDoPedidoS: segundosShopeeUtilizaveis(linha.update_time),
    }).observados;
    frete7 = await salvarFreteShopee(db, {
      pedidoId,
      orderSn,
      observados,
      // The ORDER clock as the package clock: `get_order_detail` carries no
      // per-package one, and an absent clock is not evidence of order.
      relogioDaOrdemUs: watermarkUs,
      // What `prazoDespachoShopee` computed for this order — the fold's fallback
      // when NO package carries a deadline of its own.
      prazoDaOrdemUs: frete.prazoDespacho,
      nowUs,
    });

    // Step 14 (#1522) — the NF-e aviso's cross-step resolver, AFTER the frete
    // transaction committed and outside it. Two facts end that problem: a frete
    // in the removal set by Shopee's own diary (the parcel moved) and the order
    // row cancelled. ⚠️ The estado is `estadoConfirmado` — what the block holds
    // after the transaction, corroborated by the diary — on EVERY outcome, not
    // only on `atualizado`: a Firestore failure here PROPAGATES (rule 6), the
    // queue redelivers, the frete comes back `ignorado-sem-mudanca`, and it is
    // this estado that makes the retry try the resolve again. The price is one
    // aviso read per import of an order whose parcel already sits in the
    // removal set. The cancelled arm does NOT wait for a frete write either —
    // step 7 preserves a stamped `error` against routine churn, so a cancelled
    // order's frete can stay untouched while its aviso would otherwise stand
    // forever. Every other import answers `false` with ZERO reads.
    avisoNfeResolvido = await resolverAvisoNfeSeEncerrado(
      db,
      {
        integracaoId,
        pedidoId,
        estadoFreteEscrito: frete7.estadoConfirmado,
        orderStatus: linha.order_status,
      },
      { nowMs },
    );

    // Step 15b (#1744) — the despacho avisos' cross-step resolver, the NF-e
    // one's twin and AFTER it, on the same terms: the confirmed estado, EVERY
    // frete outcome (a failure PROPAGATES and the re-import retries it), the
    // order status verbatim (a CANCELLED order closes both alerts). It gates on
    // the channel first, so an import with no Turbo package costs ZERO reads.
    // The import never ARRANGES — that is the push path's alone.
    const despacho = await resolverAvisosDeDespachoSeEncerrado(
      db,
      {
        integracaoId,
        pedidoId,
        estadoConfirmado: frete7.estadoConfirmado,
        orderStatus: linha.order_status,
        pacotes: observados,
      },
      { nowMs },
    );
    despachoResolvidos = despacho.despachoResolvidos;
    etiquetaResolvida = despacho.etiquetaResolvida;
  }

  // AFTER the write, and driven by the snapshot the transaction actually saw: a
  // line already stored WITH a produto — bound by an operator, or by the legacy
  // importer before the cutover — is not a problem and must not raise a row.
  const semProduto: LinhaSemProdutoShopee[] = mapeados.itens
    .map((item, i) => ({
      item,
      itemId: mapeados.diagnosticos[i]?.itemId ?? 0,
      modelId: mapeados.diagnosticos[i]?.modelId ?? null,
      via: mapeados.diagnosticos[i]?.via ?? null,
    }))
    .filter((l) => l.item.produtoUid == null);
  const incidentes = await registrarLinhasSemProduto(db, {
    pedidoId,
    orderSn,
    linhas: semProduto,
    itensGravados: resultado.itensGravados as Pedido['itens'] | null,
    nowUs,
  });
  // The buyer paid MORE than the lines state: the pagamento states the NF-e
  // total and a human reconciles (Amazon's `pagamento-divergente` rule). Never
  // on `ignorado-obsoleto` — a newer delivery's money already landed.
  const pagamentoDivergente =
    resultado.acao !== 'ignorado-obsoleto' && mapeados.dinheiro.pagamento.divergente
      ? await registrarPagamentoDivergente(db, {
          pedidoId,
          orderSn,
          totalDoComprador: mapeados.dinheiro.totalDoComprador,
          totalDaNota: mapeados.dinheiro.totalDaNota,
          nowUs,
        })
      : false;

  // ONE line per import. Ids, counts and numbers only — never a name, an
  // address, a document or a product title.
  // eslint-disable-next-line no-console -- expected on every healthy import; a warn nobody can act on is what hides the real ones
  console.info('[shopee/pedidos] pedido importado', {
    integracaoId,
    shopId,
    orderSn,
    pedidoId,
    acao: resultado.acao,
    orderStatus: linha.order_status,
    estadoEscrito: resultado.estadoEscrito,
    motivoEstado: resultado.motivoEstado,
    grupos: resultado.gruposAplicados,
    escrow: escrow !== null,
    itens: mapeados.itens.length,
    itensSemProduto: semProduto.length,
    incidentesCriados: incidentes,
    valorCobrado: mapeado.dados.valorCobrado,
    freteCobrado: frete.valorCobrado,
    prazoDespachoUs: frete.prazoDespacho,
    // Whether the conta's ACTIVE `int_frete` doc was found — a boolean, never the
    // id, so "nenhum ativo" is diagnosable from the logs. Only a CREATE stores it.
    intFreteAtivo: frete.integracaoFreteOuterRef !== null,
    // ⚠️ `parcel_chargeable_weight`'s unit is undocumented, so the RAW grams ride
    // beside the converted kilos for the first deliveries.
    pesos: pesosObservados,
    diferencaDeTotais: mapeados.conferencia.diferenca,
    // ── the money model (`dinheiroShopee.ts`): numbers and closed tokens only.
    modalidade: mapeados.dinheiro.modalidade,
    residual: mapeados.dinheiro.residual,
    fechamento: mapeados.dinheiro.fechamento,
    // The card-instalment charge the residual was attributed to (`null` unless
    // `fechamento` is `encargo-do-comprador`). Beside `cobrancaDoComprador`'s raw
    // `initialBuyerTxnFee`, a non-null raw with a `null` here and `pago-acima`
    // is the clock guard refusing — a refund moved the live buyer total.
    encargoDoComprador: mapeados.dinheiro.encargoDoComprador,
    dinheiroProvisorio: mapeados.dinheiro.provisorio,
    descontoTotal: mapeados.dinheiro.descontoTotal,
    pisoAplicado: mapeados.dinheiro.piso?.aplicado ?? false,
    totalDaNota: mapeados.dinheiro.totalDaNota,
    cupomShopee: mapeados.dinheiro.pagamento.cupomShopee,
    pagamentoDivergente,
    // ── step 6: the pagamentos. Counts, enum tokens and money only — never a
    // `payment_processor_register` (a CNPJ), never a `transaction_id` (an
    // authorization code), never a buyer field.
    acaoPagamentos: pagamentos?.acao ?? null,
    pagamentos: pagamentos == null ? 0 : pagamentos.criados + pagamentos.atualizados,
    gruposPagamento: pagamentos?.gruposAplicados ?? null,
    somaPagante: pagamentos?.somaPagante ?? null,
    // ⚠️ Must be 0: on a marketplace `canalDevolveTroco` is false, so an excess
    // is cStat 866 and a shortfall 865 — no nota at all, for ever.
    divergenciaDeSoma: pagamentos?.divergenciaDeSoma ?? null,
    // The cupom leg retired (the floor stopped binding) or re-activated by
    // THIS delivery — a token, never a value (`pagamentoTx.ts`).
    movimentoCupom: pagamentos?.movimentoCupom ?? null,
    // Non-primary legs an amount-driven collapse superseded (retired) or a
    // combined set that fits again brought back, on THIS delivery — counts.
    pernasRetiradas: pagamentos?.pernasRetiradas ?? 0,
    pernasReativadas: pagamentos?.pernasReativadas ?? 0,
    // ⚠️ THREE numbers. `tarifas` is the clamped figure the ERP charges and
    // `tarifasBrutas` its pre-clamp raw — both from the SHIPPED composition (the
    // spread), so on an ordinary order they are one reading printed twice (what
    // they do show is whether the `.min(0)` clamp fired). `tarifasNomeadas` is
    // the OTHER arm's raw (commission + service + transaction), kept beside it
    // so a BR fee the named columns miss stays visible as DATA. One extra call
    // to a pure function, numbers only.
    tarifas: mapeadosPag?.docs[0]?.sempre.tarifas ?? null,
    tarifasBrutas: mapeadosPag?.diagnosticos.tarifasBrutas ?? null,
    tarifasNomeadas: tarifasDeShopee(escrow, COMPOSICAO_TARIFAS.taxasNomeadas).bruto ?? null,
    // [BR] the fee outside the named columns — inside the spread.
    taxaAds: escrow?.order_income?.ads_escrow_top_up_fee_or_technical_support_fee ?? null,
    // ── what the BUYER paid on top of the goods. On `pago-acima` the buyer total
    // exceeds lines + freight by a fixed factor per order, which reads as an
    // installment financing charge the seller never receives — so the spread
    // `tarifas` counts it as a fee. No page says which field carries it; these
    // are the candidates, logged so ONE log read names the field before the
    // money model changes. The method NAME and numbers only — never a buyer
    // field, a `payment_processor_register` (a CNPJ) or a `transaction_id`.
    metodoPagamento: linha.payment_method ?? null,
    formaMotivo: mapeadosPag?.diagnosticos.formaMotivo ?? null,
    parcelas: mapeadosPag?.docs[0]?.dados.parcelas ?? null,
    cobrancaDoComprador:
      escrow === null
        ? null
        : {
            instalmentPlan: escrow.order_income?.instalment_plan ?? null,
            buyerTransactionFee: escrow.order_income?.buyer_transaction_fee ?? null,
            creditCardTransactionFee: escrow.order_income?.credit_card_transaction_fee ?? null,
            initialBuyerTxnFee: escrow.buyer_payment_info?.initial_buyer_txn_fee ?? null,
            // The checkout snapshot's total beside the live one:
            // `encargoDoCompradorShopee` trusts the fee only while the two are
            // equal. Unverified on a BR body when it shipped — if they never
            // match on a quiet order, the guard needs revisiting.
            totalNoCheckout: escrow.buyer_payment_info?.buyer_total_amount ?? null,
            totalAgora: escrow.order_income?.buyer_total_amount ?? null,
            iofTaxAmount: escrow.buyer_payment_info?.iof_tax_amount ?? null,
            pagoComCartao: escrow.buyer_payment_info?.is_paid_by_credit_card ?? null,
          },
    // ⚠️ BR only, and a COUNT — settle-live register item 22 asks whether
    // `payment_info` is really provided from READY_TO_SHIP and whether it
    // survives past it. On any other region the key is absent rather than 0,
    // because "not applicable" and "none arrived" are different facts.
    ...(linha.region === REGIAO_BR_PEDIDO
      ? { entradasPaymentInfo: mapeadosPag?.diagnosticos.entradasPaymentInfo ?? 0 }
      : {}),
    // ── step 7: the shipment. Counts, enum tokens and package NUMBERS only —
    // never a `recipient_address`, a `driver_info` or a `virtual_contact_number`
    // (this path reads none of them: `get_order_detail.package_list[]` carries
    // no such field), and never a tracking-number VALUE.
    acaoFrete: frete7?.acao ?? null,
    estadoFrete: frete7?.estadoEscrito ?? null,
    motivoFrete: frete7?.motivoEstado ?? null,
    pacotes: frete7?.pacotes ?? 0,
    tokensFreteDesconhecidos: frete7?.tokensDesconhecidos ?? null,
    // ── step 14: whether this import closed the pedido's NF-e aviso. A boolean.
    avisoNfeResolvido,
    // ── step 15b: the despacho avisos this import closed. A count and a boolean.
    despachoResolvidos,
    etiquetaResolvida,
    // ── the CLI's TEST buyer mode: a boolean, present only when it ran, so a
    // pedido whose buyer is a test fixture is traceable in the logs.
    ...(simulacao === null ? {} : { compradorDeTeste: true }),
  });

  return {
    kind: 'pedido',
    acao: resultado.acao,
    orderSn,
    pedidoId,
    orderStatus: linha.order_status,
    itensSemProduto: semProduto.length,
    acaoPagamentos: pagamentos?.acao ?? null,
    pagamentosGravados: pagamentos == null ? 0 : pagamentos.criados + pagamentos.atualizados,
    acaoFrete: frete7?.acao ?? null,
    pacotesGravados: frete7?.acao === 'atualizado' ? frete7.pacotes : 0,
    detail: resultado.acao,
    ...(simulacao === null
      ? {}
      : {
          compradorDeTeste: {
            cliente: comprador.clienteResolvido ?? null,
            enderecoOuterRef: comprador.enderecoOuterRef,
            fonteDoCpf: simulacao.fonteDoCpf,
          },
        }),
  };
}

function inexistente(orderSn: string, motivo: string): ResultadoImportacaoPedidoShopee {
  console.warn('[shopee/pedidos] a Shopee não conhece esta order', { orderSn, motivo });
  return {
    kind: 'pedido',
    acao: 'ignorado-inexistente',
    orderSn,
    pedidoId: null,
    orderStatus: null,
    itensSemProduto: 0,
    acaoPagamentos: null,
    pagamentosGravados: 0,
    acaoFrete: null,
    pacotesGravados: 0,
    detail: `ignorado-inexistente:${motivo}`,
  };
}
