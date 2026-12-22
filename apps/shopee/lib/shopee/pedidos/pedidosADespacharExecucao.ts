/**
 * The I/O half of `scripts/pedidos-a-despachar.ts` — per active Shopee conta:
 * list the orders CREATED in the window, classify them, check which `pedidos`
 * documents exist, and with `--apply` run each one through THE order importer.
 *
 * ## The single writer
 *
 * Every write goes through `importarPedidoShopee` — the same call, with the
 * same arguments and client seam, that the `importar-pedido` route makes and
 * that the code-3 notification arm makes for a push or a backfill order. This
 * module holds no pedido writer of its own. That also makes a re-run safe: the
 * pedido id is the deterministic `makePedidoIdShopee(conta, order_sn)`, and the
 * importer's `update_time` watermark (accept `>=`) turns a repeat into
 * `ignorado-sem-mudanca`.
 *
 * ## The token
 *
 * The client is `loadShopeeContext(db, id).createShopClient()`, which hands the
 * package `getOrRefreshAccessToken` as a FUNCTION — the leased refresh every
 * other caller in this app uses. Nothing here refreshes a token.
 *
 * ## Listing
 *
 * `get_order_list` by `create_time`, windows from `janelasDeCriacaoShopee`,
 * 100 rows a page, `request_order_status_pending` ALWAYS (without it Shopee
 * falls back to "old logic"). There is no `order_status` filter on that call —
 * Shopee's own filter omits four statuses — so every order of the window comes
 * back and is classified here. Termination is `more === false`, never a row
 * count; `more: true` without a `next_cursor` stops THAT conta with an error
 * instead of reporting a window it could not finish reading. A row whose
 * `order_status` did not come back is asked of `get_order_detail` (≤ 50 per
 * call, rows reconciled by `order_sn`, with a one-field `response_optional_fields`
 * so no buyer block crosses the wire).
 *
 * ## Containment
 *
 * A failure in `erroContidoPorConta`'s families (Shopee API/HTTP/network/schema,
 * the conta and credential states, gRPC) is recorded against the conta — or
 * against the one order, during the import — and the run moves on. Anything else
 * (a `ShopeeConfigError` naming a missing variable, a coding bug) rethrows and
 * aborts the run.
 *
 * ⚠️ No clock is read here: `deps.agoraMs` is the caller's, and it is called once
 * for the window and once per import (the importer's `nowMs`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import {
  contarAplicacao,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
  type ContagemAplicacao,
  type DesfechoAplicacao,
  type PedidoDoProvedor,
  type PlanoDespachoConta,
  type ResultadoAlvo,
} from '@delfrance/data/admin/cli';
import {
  SHOPEE_ORDER_DETAIL_MAX_ORDER_SN,
  SHOPEE_ORDER_LIST_MAX_PAGE_SIZE,
  ShopeeApiError,
  ShopeeHttpError,
  ShopeeSchemaError,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';

import { listarContasShopeeAtivas, type ContaShopeeAtiva } from '../core/contas';
import { erroContidoPorConta, isGrpcCodedError } from '../core/containment';
import { loadShopeeContext } from '../core/shopee';
import {
  importarPedidoShopee,
  type AlvoDeImportacaoShopee,
  type ResultadoImportacaoPedidoShopee,
  type ShopeeImportarPedidoDeps,
} from './importarPedido';
import { makePedidoIdShopee } from './orderIds';
import {
  classificarPedidoShopee,
  desfechoDaImportacaoShopee,
  janelasDeCriacaoShopee,
  type JanelaShopee,
} from './pedidosADespachar';

/** A conta connected by MAIN ACCOUNT: no `shop_id`, nothing can be signed. */
export const MOTIVO_SEM_SHOP_ID_DESPACHO = 'sem-shop-id';

/** `--conta` named an id that is not an ACTIVE Shopee integração. */
export const MOTIVO_CONTA_NAO_ATIVA_DESPACHO = 'nao-e-conta-shopee-ativa';

/**
 * Pages per window before the conta is stopped as unreadable. 15 days × 100
 * rows × 200 pages = 20 000 orders in one window — two orders of magnitude
 * above this shop's volume, so reaching it means a cursor that never ends.
 */
export const MAX_PAGINAS_POR_JANELA_DESPACHO = 200;

/** `getAll` batch for the existence check. */
const LOTE_EXISTENCIA = 100;

/** The listing of a conta could not be finished, so nothing is planned for it. */
export class ListagemShopeeIncompletaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListagemShopeeIncompletaError';
  }
}

/** A contained failure, reduced to what may be printed: never a payload or a message. */
export interface DescricaoErroShopee {
  readonly classe: string;
  /** Shopee's `error` code, or the gRPC status for a Firestore failure. */
  readonly codigo: string | null;
  readonly httpStatus: number | null;
  /** The Shopee API path that failed. */
  readonly caminho: string | null;
}

export function descreverErroShopee(err: Error): DescricaoErroShopee {
  const classe = err.constructor.name;
  if (err instanceof ShopeeApiError) {
    return { classe, codigo: err.code, httpStatus: err.httpStatus, caminho: err.path };
  }
  if (err instanceof ShopeeHttpError || err instanceof ShopeeSchemaError) {
    return { classe, codigo: null, httpStatus: err.httpStatus, caminho: err.path };
  }
  if (isGrpcCodedError(err)) {
    return {
      classe,
      codigo: String((err as { code?: unknown }).code),
      httpStatus: null,
      caminho: null,
    };
  }
  return { classe, codigo: null, httpStatus: null, caminho: null };
}

/** One line: `ShopeeApiError code=error_auth http=403 path=/api/v2/order/get_order_list`. */
export function textoDoErroShopee(d: DescricaoErroShopee): string {
  const partes = [d.classe];
  if (d.codigo != null) partes.push(`code=${d.codigo}`);
  if (d.httpStatus != null) partes.push(`http=${String(d.httpStatus)}`);
  if (d.caminho != null) partes.push(`path=${d.caminho}`);
  return partes.join(' ');
}

/** What the run reports while it goes — the script turns each into a JSONL line. */
export type EventoDespachoShopee =
  | { readonly kind: 'conta-pulada'; readonly integracaoId: string; readonly motivo: string }
  | {
      readonly kind: 'conta-erro';
      readonly integracaoId: string;
      readonly erro: DescricaoErroShopee;
    }
  | {
      readonly kind: 'plano';
      readonly integracaoId: string;
      readonly janelas: number;
      readonly paginas: number;
      readonly plano: PlanoDespachoConta;
    }
  | { readonly kind: 'resultado'; readonly integracaoId: string; readonly resultado: ResultadoAlvo }
  | {
      readonly kind: 'aplicacao';
      readonly integracaoId: string;
      readonly contagem: ContagemAplicacao;
    };

export interface ResumoContaDespachoShopee {
  readonly integracaoId: string;
  readonly pulada: string | null;
  readonly erro: DescricaoErroShopee | null;
  readonly plano: PlanoDespachoConta | null;
  /** `null` on a dry run, or when the conta never got a plan. */
  readonly contagem: ContagemAplicacao | null;
}

export interface ResumoDespachoShopee {
  readonly contas: readonly ResumoContaDespachoShopee[];
  /** A conta whose listing failed, or a `--conta` that is not an active Shopee conta. */
  readonly contasComErro: number;
  /** Imports that failed (`--apply` only). */
  readonly falhas: number;
  /** A `ShopeeApiError` stopped some listing — the first thing to check is the egress. */
  readonly recusaDaShopeeNaListagem: boolean;
}

export interface DepsDespachoShopee {
  readonly apply: boolean;
  readonly dias: number;
  /** `--conta`, or `null` for every active Shopee conta. */
  readonly contas: readonly string[] | null;
  /** The caller's clock, MILLISECONDS. */
  readonly agoraMs: () => number;
  readonly aoEvento: (evento: EventoDespachoShopee) => void;
  /** Seam. Default: `listarContasShopeeAtivas`. */
  readonly listarContas?: (db: Firestore) => Promise<readonly ContaShopeeAtiva[]>;
  /** Seam. Default: `loadShopeeContext(db, id).createShopClient()`. */
  readonly clientFor?: (db: Firestore, integracaoId: string) => Promise<ShopeeClient>;
  /** Seam. Default: one masked `getAll` per 100 ids. */
  readonly pedidosExistentes?: (db: Firestore, ids: readonly string[]) => Promise<Set<string>>;
  /** Seam. Default: `importarPedidoShopee` — THE writer. */
  readonly importar?: (
    db: Firestore,
    alvo: AlvoDeImportacaoShopee,
    deps: ShopeeImportarPedidoDeps,
  ) => Promise<ResultadoImportacaoPedidoShopee>;
}

async function clientePadrao(db: Firestore, integracaoId: string): Promise<ShopeeClient> {
  const ctx = await loadShopeeContext(db, integracaoId);
  return ctx.createShopClient();
}

/**
 * Which of `ids` exist in `pedidos` — a masked key read (`fieldMask` of one
 * field), reconciled by `snap.id`, never by position. No query, so no index.
 */
export async function pedidosShopeeExistentes(
  db: Firestore,
  ids: readonly string[],
): Promise<Set<string>> {
  const existentes = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE_EXISTENCIA) {
    const lote = ids.slice(i, i + LOTE_EXISTENCIA);
    const snaps = await db.getAll(...lote.map((id) => pedidoCollection.docRef(db, {}, id)), {
      fieldMask: ['estado'],
    });
    for (const snap of snaps) if (snap.exists) existentes.add(snap.id);
  }
  return existentes;
}

interface ListagemDaConta {
  /** `order_sn` → `order_status` (null when Shopee did not say), in first-seen order. */
  readonly status: Map<string, string | null>;
  readonly paginas: number;
}

/** Every order created in the windows, `get_order_list` paged to the end. */
export async function listarPedidosCriadosShopee(
  client: ShopeeClient,
  janelas: readonly JanelaShopee[],
): Promise<ListagemDaConta> {
  const status = new Map<string, string | null>();
  let paginas = 0;
  for (const janela of janelas) {
    let cursor: string | undefined;
    let paginasDaJanela = 0;
    for (;;) {
      const page = await client.getOrderList({
        timeRangeField: 'create_time',
        timeFromS: janela.timeFromS,
        timeToS: janela.timeToS,
        pageSize: SHOPEE_ORDER_LIST_MAX_PAGE_SIZE,
        // Spread-or-nothing: the package refuses a `''` cursor.
        ...(cursor === undefined ? {} : { cursor }),
        requestOrderStatusPending: true,
        responseOptionalFields: 'order_status',
      });
      paginas += 1;
      paginasDaJanela += 1;
      for (const row of page.order_list) {
        // A row seen twice (the shared boundary second) keeps a known status.
        if (status.get(row.order_sn) == null) status.set(row.order_sn, row.order_status);
      }
      if (!page.more) break;
      const proximo = page.next_cursor;
      if (proximo == null || proximo === '') {
        throw new ListagemShopeeIncompletaError(
          'get_order_list respondeu more=true sem next_cursor — a janela não pôde ser lida até o fim.',
        );
      }
      if (paginasDaJanela >= MAX_PAGINAS_POR_JANELA_DESPACHO) {
        throw new ListagemShopeeIncompletaError(
          `get_order_list passou de ${String(MAX_PAGINAS_POR_JANELA_DESPACHO)} páginas numa janela — leitura interrompida.`,
        );
      }
      cursor = proximo;
    }
  }
  return { status, paginas };
}

/** Fill the statuses `get_order_list` left null from `get_order_detail`, in place. */
export async function completarStatusShopee(
  client: ShopeeClient,
  status: Map<string, string | null>,
): Promise<void> {
  const semStatus = [...status].filter(([, s]) => s == null).map(([sn]) => sn);
  for (let i = 0; i < semStatus.length; i += SHOPEE_ORDER_DETAIL_MAX_ORDER_SN) {
    const lote = semStatus.slice(i, i + SHOPEE_ORDER_DETAIL_MAX_ORDER_SN);
    const detalhe = await client.getOrderDetail({
      orderSnList: lote,
      requestOrderStatusPending: true,
      // `order_status` is a BASE field; one harmless optional keeps every buyer
      // block (address, CPF, payment) off this wire.
      responseOptionalFields: ['pay_time'],
    });
    for (const row of detalhe.order_list) {
      if (status.has(row.order_sn)) status.set(row.order_sn, row.order_status);
    }
  }
}

function contido(err: unknown): err is Error {
  return err instanceof ListagemShopeeIncompletaError || erroContidoPorConta(err);
}

async function despacharConta(
  db: Firestore,
  deps: DepsDespachoShopee,
  janelas: readonly JanelaShopee[],
  integracaoId: string,
  shopId: number,
  marcarRecusaNaListagem: () => void,
): Promise<ResumoContaDespachoShopee> {
  const clientFor = deps.clientFor ?? clientePadrao;
  const existentesDe = deps.pedidosExistentes ?? pedidosShopeeExistentes;
  const importar = deps.importar ?? importarPedidoShopee;

  let client: ShopeeClient;
  let pedidos: PedidoDoProvedor[];
  let existentes: Set<string>;
  let paginas: number;
  try {
    client = await clientFor(db, integracaoId);
    const listagem = await listarPedidosCriadosShopee(client, janelas);
    paginas = listagem.paginas;
    await completarStatusShopee(client, listagem.status);
    pedidos = [...listagem.status].map(([orderSn, orderStatus]) => ({
      chave: orderSn,
      pedidoId: makePedidoIdShopee(integracaoId, orderSn),
      decisao: classificarPedidoShopee(orderStatus),
    }));
    existentes = await existentesDe(db, pedidoIdsParaConferir(pedidos));
  } catch (err) {
    if (!contido(err)) throw err;
    if (err instanceof ShopeeApiError) marcarRecusaNaListagem();
    const erro = descreverErroShopee(err);
    deps.aoEvento({ kind: 'conta-erro', integracaoId, erro });
    return { integracaoId, pulada: null, erro, plano: null, contagem: null };
  }

  const plano = planejarDespachoDaConta(pedidos, existentes);
  deps.aoEvento({ kind: 'plano', integracaoId, janelas: janelas.length, paginas, plano });
  if (!deps.apply) return { integracaoId, pulada: null, erro: null, plano, contagem: null };

  const resultados: ResultadoAlvo[] = [];
  for (const alvo of plano.alvos) {
    let resultado: ResultadoAlvo;
    try {
      const r = await importar(
        db,
        { integracaoId, shopId, orderSn: alvo.chave, nowMs: deps.agoraMs() },
        // The client this conta already holds — the `importar-pedido` route's seam.
        { clientFor: async () => client },
      );
      const desfecho: DesfechoAplicacao = desfechoDaImportacaoShopee(r);
      resultado = {
        chave: alvo.chave,
        pedidoId: r.pedidoId ?? alvo.pedidoId,
        desfecho,
        detalhe: r.detail,
      };
    } catch (err) {
      if (!erroContidoPorConta(err)) throw err;
      resultado = {
        chave: alvo.chave,
        pedidoId: alvo.pedidoId,
        desfecho: 'falha',
        detalhe: textoDoErroShopee(descreverErroShopee(err)),
      };
    }
    resultados.push(resultado);
    deps.aoEvento({ kind: 'resultado', integracaoId, resultado });
  }
  const contagem = contarAplicacao(resultados);
  deps.aoEvento({ kind: 'aplicacao', integracaoId, contagem });
  return { integracaoId, pulada: null, erro: null, plano, contagem };
}

/** The whole run: every active Shopee conta (or the `--conta` ones), one at a time. */
export async function executarPedidosADespacharShopee(
  db: Firestore,
  deps: DepsDespachoShopee,
): Promise<ResumoDespachoShopee> {
  const janelas = janelasDeCriacaoShopee(deps.agoraMs(), deps.dias);
  const ativas = await (deps.listarContas ?? listarContasShopeeAtivas)(db);
  const pedidas = deps.contas === null ? null : new Set(deps.contas);

  const contas: ResumoContaDespachoShopee[] = [];
  let recusaDaShopeeNaListagem = false;

  if (pedidas !== null) {
    const ativasIds = new Set(ativas.map((c) => c.integracaoId));
    for (const id of pedidas) {
      if (ativasIds.has(id)) continue;
      deps.aoEvento({
        kind: 'conta-pulada',
        integracaoId: id,
        motivo: MOTIVO_CONTA_NAO_ATIVA_DESPACHO,
      });
      contas.push({
        integracaoId: id,
        pulada: MOTIVO_CONTA_NAO_ATIVA_DESPACHO,
        erro: null,
        plano: null,
        contagem: null,
      });
    }
  }

  for (const { integracaoId, shopId } of ativas) {
    if (pedidas !== null && !pedidas.has(integracaoId)) continue;
    if (shopId == null) {
      deps.aoEvento({ kind: 'conta-pulada', integracaoId, motivo: MOTIVO_SEM_SHOP_ID_DESPACHO });
      contas.push({
        integracaoId,
        pulada: MOTIVO_SEM_SHOP_ID_DESPACHO,
        erro: null,
        plano: null,
        contagem: null,
      });
      continue;
    }
    contas.push(
      await despacharConta(db, deps, janelas, integracaoId, shopId, () => {
        recusaDaShopeeNaListagem = true;
      }),
    );
  }

  return {
    contas,
    contasComErro: contas.filter(
      (c) => c.erro !== null || c.pulada === MOTIVO_CONTA_NAO_ATIVA_DESPACHO,
    ).length,
    falhas: contas.reduce((n, c) => n + (c.contagem?.falha ?? 0), 0),
    recusaDaShopeeNaListagem,
  };
}
