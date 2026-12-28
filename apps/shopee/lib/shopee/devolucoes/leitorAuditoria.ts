/**
 * "Auditar devolução no marketplace" — the Shopee READER: the thin I/O behind
 * `ler(alvo)` that the shared server core (`conferirAuditoriaDevolucao`,
 * `@delfrance/data/admin/auditoria-devolucao`) calls for a validated target. It
 * reads, turns every read into a {@link Leitura}, and hands the lot to the pure
 * {@link montarResultadoAuditoriaShopee} (`auditoria.ts`). It writes NOTHING —
 * the core owns the write (and its watermark) and the aviso.
 *
 * ## What one check reads
 *
 * 1. the origin's `order_sn` = `alvo.numeroPedido` — the Shopee importer stores
 *    `numero: detalhe.order_sn` VERBATIM (`pedidos/orderMapping.ts`);
 * 2. `get_escrow_detail(order_sn)` — the SINGLE-order call (the batch lacks the
 *    return fields);
 * 3. `get_order_detail([order_sn])` — only for `order_status`, the "escrow is
 *    final" signal (`get_escrow_detail` carries no release clock);
 * 4. the `return_sn`s = the origin's `shopee-devolucao-<return_sn>` incidentes
 *    (`idsDevolucao.ts`; the `returnSnsConhecidos` seam, which the read-only
 *    capture fills from its command line) ∪ the escrow's `return_order_sn_list`,
 *    each a `get_return_detail`;
 * 5. the six metric sources (`METRICAS_AUDITADAS`), each paged to `total_count`
 *    THROUGH {@link CacheMetricasShopee}.
 *
 * ## The metric cache — per shop, per RUN, in memory only
 *
 * A metric has no order filter, so finding one order means paging the whole
 * metric. The sweep audits up to ~50 orders per tick, mostly of the same few
 * shops, so the pages are read ONCE per (conta, metric) per run and shared —
 * {@link criarCacheMetricasShopee} makes one per route request and one per sweep
 * tick, and it dies with them. ⚠️ Never a Firestore cache, and never across
 * runs: a metric is "this period", so yesterday's pages are a different answer.
 * A FAILED read is cached for the run too — one refusal, not fifty.
 *
 * ## Errors — narrowed, never swallowed (root rule 6)
 *
 * {@link classificarFalhaAuditoria} maps the classes a read can raise to a
 * {@link FalhaLeituraAuditoria}; anything it does not name — `ShopeeConfigError`
 * (OUR misconfiguration), a Firestore error, a bug — is RETHROWN, so the route
 * answers 500 and the sweep's per-item boundary decides.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  SHOPEE_ERROR_KIND,
  SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE,
  ShopeeApiError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeReauthRequiredError,
  ShopeeSchemaError,
  lerPaginaDeMetrica,
  type PedidoDeMetrica,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';
import { incidenteCollection } from '@delfrance/data/admin/collections';
import {
  resultadoIndisponivel,
  type AlvoAuditoria,
  type LeitorConferenciaAuditoria,
} from '@delfrance/data/admin/auditoria-devolucao';
import {
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ehReturnSnShopee,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';

import { ShopeeCredencialInvalidaError } from '../core/credentialStore';
import { codigoCanonicoShopee, fraseCanonicaShopee } from '../core/recusaShopee';
import { ShopeeContaNotConfiguredError, loadShopeeContext } from '../core/shopee';
import {
  ShopeeContaSemShopIdError,
  ShopeeRefreshEmAndamentoError,
  ShopeeSemCredencialError,
} from '../core/tokenStore';
import {
  FALHA_LEITURA_AUDITORIA,
  METRICAS_AUDITADAS,
  montarResultadoAuditoriaShopee,
  type FalhaLeituraAuditoria,
  type Leitura,
  type MetricaLida,
} from './auditoria';
import { microsDeSegundosShopee, segundosShopeeUtilizaveis } from '../pedidos/orderMapping';
import { PREFIXO_ID_INCIDENTE_DEVOLUCAO } from './idsDevolucao';

/** The client surface the reader uses — four reads, no write. */
export type ClienteAuditoriaShopee = Pick<
  ShopeeClient,
  'getEscrowDetail' | 'getOrderDetail' | 'getReturnDetail' | 'getMetricSourceDetail'
>;

/** How many `return_sn`s one check reads at most (the stored `referencias` cap). */
export const MAX_DEVOLUCOES_POR_AUDITORIA = 20;

/**
 * How many pages of ONE metric a run reads at most (× 100 rows). Past it the
 * metric reads `completa: false` and an unlisted order is `desconhecido`, never
 * `pendente` — a re-check would hit the same cap.
 */
export const MAX_PAGINAS_POR_METRICA = 30;

/* -------------------------------------------------------------------------- */
/*                              Error classification                          */
/* -------------------------------------------------------------------------- */

/**
 * Shopee's permission refusals, compared through the app's ONE code fold
 * (`codigoCanonicoShopee`, `core/recusaShopee.ts`): the codes
 * `capturarPedidoCli.ts` and `criacaoIncerta.ts` already read as "the app may
 * not call this".
 */
const CODIGOS_SEM_PERMISSAO: ReadonlySet<string> = new Set([
  'error_permission',
  'error_api_permission',
  'error_ashop_api_permission',
  'error_api_call_restricted',
  'api_suspended',
]);

/**
 * `error_auth` on a BUSINESS call is a signing defect by default (`errors.ts`),
 * EXCEPT for these two documented sentences — a permission the app lacks.
 * Substring match on Shopee's own sentence through the app's sentence fold
 * (`fraseCanonicaShopee`: whitespace collapsed, lower-cased, trailing periods
 * dropped) — never on our thrown `.message`.
 */
const FRASES_SEM_PERMISSAO = [
  'no permission to current api',
  'permissions for authorizations have been restricted',
] as const;

function ehRecusaDePermissao(err: ShopeeApiError): boolean {
  const codigo = codigoCanonicoShopee(err.code);
  if (CODIGOS_SEM_PERMISSAO.has(codigo)) return true;
  if (codigo !== 'error_auth') return false;
  const frase = fraseCanonicaShopee(err.providerMessage);
  return FRASES_SEM_PERMISSAO.some((f) => frase.includes(f));
}

/**
 * What a failed read means for the verdict, or `null` for a failure this reader
 * must NOT absorb (rethrow it):
 *
 * - `desconectada` — the authorization is gone or was never there (a dead
 *   grant, no credential, a main-account consent with no shop, the conta doc
 *   itself gone);
 * - `permissao` — a 401/403 or a documented permission refusal;
 * - `canal` — everything else Shopee or the wire did: a 5xx/404, a rate limit, a
 *   transient, an unknown refusal, a schema drift, a refresh in flight.
 *
 * ⚠️ `ShopeeConfigError` is deliberately NOT here: it is OUR misconfiguration
 * (a missing env var, a bad argument), and absorbing it as `erro-do-canal` would
 * re-check a broken deploy for sixty days in silence.
 */
export function classificarFalhaAuditoria(err: unknown): FalhaLeituraAuditoria | null {
  if (
    err instanceof ShopeeReauthRequiredError ||
    err instanceof ShopeeSemCredencialError ||
    err instanceof ShopeeCredencialInvalidaError ||
    err instanceof ShopeeContaSemShopIdError ||
    err instanceof ShopeeContaNotConfiguredError
  ) {
    return FALHA_LEITURA_AUDITORIA.desconectada;
  }
  if (err instanceof ShopeeApiError) {
    if (err.kind === SHOPEE_ERROR_KIND.reauth) return FALHA_LEITURA_AUDITORIA.desconectada;
    if (err.kind === SHOPEE_ERROR_KIND.other && ehRecusaDePermissao(err)) {
      return FALHA_LEITURA_AUDITORIA.permissao;
    }
    return FALHA_LEITURA_AUDITORIA.canal;
  }
  if (err instanceof ShopeeHttpError) {
    return err.httpStatus === 401 || err.httpStatus === 403
      ? FALHA_LEITURA_AUDITORIA.permissao
      : FALHA_LEITURA_AUDITORIA.canal;
  }
  if (
    err instanceof ShopeeNetworkError ||
    err instanceof ShopeeSchemaError ||
    err instanceof ShopeeRefreshEmAndamentoError
  ) {
    return FALHA_LEITURA_AUDITORIA.canal;
  }
  return null;
}

/** Run one read; a classified failure becomes data, anything else is rethrown. */
async function tentar<T>(ler: () => Promise<T>): Promise<Leitura<T>> {
  try {
    return { ok: true, valor: await ler() };
  } catch (err) {
    const falha = classificarFalhaAuditoria(err);
    if (falha === null) throw err;
    return { ok: false, falha };
  }
}

/* -------------------------------------------------------------------------- */
/*                        The per-run metric cache                            */
/* -------------------------------------------------------------------------- */

/** Pages ONE metric to `total_count` (or to {@link MAX_PAGINAS_POR_METRICA}). */
export async function paginarMetrica(
  client: Pick<ClienteAuditoriaShopee, 'getMetricSourceDetail'>,
  metricId: number,
): Promise<MetricaLida> {
  const pedidos: PedidoDeMetrica[] = [];
  let lidas = 0;
  let linhasIlegiveis = 0;
  let totalConhecido = true;
  for (let pageNo = 1; pageNo <= MAX_PAGINAS_POR_METRICA; pageNo += 1) {
    const pagina = lerPaginaDeMetrica(
      await client.getMetricSourceDetail({
        metricId,
        pageNo,
        pageSize: SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE,
      }),
    );
    pedidos.push(...pagina.pedidos);
    lidas += pagina.linhasNaPagina;
    linhasIlegiveis += pagina.linhasIlegiveis;
    // A total BELOW the rows already read contradicts itself (a zero-fill): unknown.
    if (pagina.totalCount === null || pagina.totalCount < lidas) totalConhecido = false;
    // Terminators: a short page (the last one), or every row total_count
    // promised. An unreadable total_count leaves the short page alone to decide.
    // ⚠️ The real BR answer for an empty metric (2026-12 captures) is
    // `{ metrics_id, total_count: 0 }` with NO list key — a short page of 0
    // rows, complete. But a short page that falls SHORT of a readable
    // total_count (rows promised under a list key this build does not read —
    // a populated page has never been seen on the wire) is NOT complete: an
    // unlisted order must then read `desconhecido`, never `pendente`.
    // ⚠️ Kept deliberately (fails closed): it rests on the PAGE's reading of
    // `total_count` as "rows in these lists". If Shopee counts something else,
    // every populated metric would end its audits `desconhecido` +
    // `metrica-truncada` — so RE-CHECK this terminator on the first non-empty
    // capture (README §19). A `pendente` would not help meanwhile: the next
    // check parses the same page with the same schema.
    if (pagina.linhasNaPagina < SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE) {
      const faltam = pagina.totalCount !== null && lidas < pagina.totalCount;
      return { pedidos, completa: !faltam, linhasIlegiveis, totalConhecido };
    }
    if (pagina.totalCount !== null && lidas >= pagina.totalCount) {
      return { pedidos, completa: true, linhasIlegiveis, totalConhecido };
    }
  }
  return { pedidos, completa: false, linhasIlegiveis, totalConhecido };
}

/** One run's metric pages, per (conta, metric). See the module header. */
export interface CacheMetricasShopee {
  ler(
    integracaoId: string,
    metricId: number,
    carregar: () => Promise<MetricaLida>,
  ): Promise<Leitura<MetricaLida>>;
}

/** A fresh, empty cache — one per route request, one per sweep tick. */
export function criarCacheMetricasShopee(): CacheMetricasShopee {
  const porChave = new Map<string, Promise<Leitura<MetricaLida>>>();
  return {
    ler(integracaoId, metricId, carregar) {
      const chave = `${integracaoId}\u0000${String(metricId)}`;
      const existente = porChave.get(chave);
      if (existente !== undefined) return existente;
      const lida = tentar(carregar);
      porChave.set(chave, lida);
      // An UNCLASSIFIED failure is rethrown by `tentar` and must not stay
      // cached as a rejected promise for the rest of the run.
      void lida.catch(() => porChave.delete(chave));
      return lida;
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                                  The reader                                */
/* -------------------------------------------------------------------------- */

/** The `return_sn`s of the origin's return incidentes (`shopee-devolucao-<return_sn>`). */
export async function returnSnsDosIncidentes(db: Firestore, pedidoId: string): Promise<string[]> {
  // A pedido's incidentes are a handful of documents; there is no id-prefix
  // query worth an index here.
  const snap = await incidenteCollection.ref(db, { pedidoId }).get();
  const sns: string[] = [];
  for (const doc of snap.docs) {
    if (!doc.id.startsWith(PREFIXO_ID_INCIDENTE_DEVOLUCAO)) continue;
    const sn = doc.id.slice(PREFIXO_ID_INCIDENTE_DEVOLUCAO.length);
    if (ehReturnSnShopee(sn)) sns.push(sn);
  }
  return sns;
}

/** The conta's shop client, by integração id. */
export type CarregarClienteAuditoria = (integracaoId: string) => Promise<ClienteAuditoriaShopee>;

/** The `return_sn`s already known for an origin pedido, by its id. */
export type ReturnSnsConhecidos = (pedidoOrigemId: string) => Promise<string[]>;

interface DepsComunsLeitorAuditoria {
  /** Now, µs — the reputation half's recency clock (the core's watermark clock). */
  readonly agoraUs: number;
  readonly cacheMetricas: CacheMetricasShopee;
}

/**
 * The reader's deps. Production passes `db`, and both seams default from it:
 * `carregarCliente` to `loadShopeeContext(db, id).createShopClient()`,
 * `returnSnsConhecidos` to {@link returnSnsDosIncidentes}.
 *
 * ⚠️ Without `db` BOTH seams are required — that is the read-only capture
 * (`capturarAuditoriaCli.ts`), which opens no Firestore at all: its client is
 * built from four typed credentials and its `return_sn`s come off the command
 * line. The type makes "no db, yet a default that needs one" unrepresentable.
 */
export type DepsLeitorAuditoriaShopee = DepsComunsLeitorAuditoria &
  (
    | {
        readonly db: Firestore;
        readonly carregarCliente?: CarregarClienteAuditoria;
        readonly returnSnsConhecidos?: ReturnSnsConhecidos;
      }
    | {
        readonly db?: undefined;
        readonly carregarCliente: CarregarClienteAuditoria;
        readonly returnSnsConhecidos: ReturnSnsConhecidos;
      }
  );

/** The two seams, each defaulted from `db` when the caller did not pass it. */
function seamsDoLeitor(deps: DepsLeitorAuditoriaShopee): {
  readonly carregarCliente: CarregarClienteAuditoria;
  readonly returnSnsConhecidos: ReturnSnsConhecidos;
} {
  if (deps.db === undefined) {
    return { carregarCliente: deps.carregarCliente, returnSnsConhecidos: deps.returnSnsConhecidos };
  }
  const db = deps.db;
  return {
    carregarCliente:
      deps.carregarCliente ??
      (async (integracaoId: string) =>
        (await loadShopeeContext(db, integracaoId)).createShopClient()),
    returnSnsConhecidos:
      deps.returnSnsConhecidos ?? ((pedidoId: string) => returnSnsDosIncidentes(db, pedidoId)),
  };
}

/**
 * The channel's `ler` for `conferirAuditoriaDevolucao`. See the module header
 * for what it reads. Sequential on purpose: the shop's per-app rate limit is
 * shared with every other Shopee sweep.
 */
export function criarLeitorAuditoriaShopee(
  deps: DepsLeitorAuditoriaShopee,
): LeitorConferenciaAuditoria {
  const { carregarCliente, returnSnsConhecidos } = seamsDoLeitor(deps);

  return async (alvo: AlvoAuditoria): Promise<ResultadoConferenciaAuditoria> => {
    const orderSn = alvo.numeroPedido;
    if (orderSn === null) {
      return resultadoIndisponivel(MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado);
    }

    const cliente = await tentar(() => carregarCliente(alvo.integracaoId));
    if (!cliente.ok) {
      return resultadoIndisponivel(
        cliente.falha === FALHA_LEITURA_AUDITORIA.desconectada
          ? MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada
          : MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
      );
    }
    const client = cliente.valor;

    const escrow = await tentar(() => client.getEscrowDetail({ orderSn }));
    let atualizacaoPedidoUs: number | null = null;
    const statusPedido = await tentar(async () => {
      const detalhe = await client.getOrderDetail({ orderSnList: [orderSn] });
      const pedido = detalhe.order_list.find((o) => o.order_sn === orderSn);
      const segundos = segundosShopeeUtilizaveis(pedido?.update_time ?? null);
      atualizacaoPedidoUs = segundos === null ? null : microsDeSegundosShopee(segundos);
      return pedido?.order_status ?? null;
    });

    const doIncidente = await returnSnsConhecidos(alvo.pedidoOrigemId);
    const doEscrow = escrow.ok ? (escrow.valor.return_order_sn_list ?? []) : [];
    const returnSns = [...new Set([...doIncidente, ...doEscrow.filter(ehReturnSnShopee)])]
      .sort()
      .slice(0, MAX_DEVOLUCOES_POR_AUDITORIA);

    const devolucoes = [];
    for (const returnSn of returnSns) {
      const detalhe = await tentar(
        async () => (await client.getReturnDetail({ returnSn })).response,
      );
      devolucoes.push({ returnSn, detalhe });
    }

    const metricas = [];
    for (const metricId of METRICAS_AUDITADAS) {
      const leitura = await deps.cacheMetricas.ler(alvo.integracaoId, metricId, () =>
        paginarMetrica(client, metricId),
      );
      metricas.push({ metricId, leitura });
    }

    return montarResultadoAuditoriaShopee({
      orderSn,
      agoraUs: deps.agoraUs,
      escrow,
      statusPedido,
      atualizacaoPedidoUs,
      devolucoes,
      metricas,
    });
  };
}
