/**
 * "Auditar devolução no marketplace" — the Mercado Livre READER: the thin I/O
 * half that gathers what the pure builder (`auditoria.ts`) decides on, for ONE
 * target the shared core (`@delfrance/data/admin/auditoria-devolucao`) already
 * re-validated. This is the channel's whole contribution to the feature — the
 * core does the request validation, the watermark-guarded write and the aviso.
 *
 * What it reads, in order:
 *
 * 1. **The order ids** — the origin's `numero` may be a PACK id, so the
 *    individual orders come from the `pedidos/{id}/orderML` mirror (doc id =
 *    `String(order.id)`, `orderPedidoTx.ts`). Only when the mirror is empty does
 *    `numero` itself stand in for an order id. Of those, only the orders of the
 *    items THIS devolução returns, when that can be proven (`escopoAuditoria.ts`).
 * 2. **The claims** — the origin's own claim incidentes (origem
 *    `pedidoMercadoLivre`, `externalId` = claim id) ∪ a claim search by each
 *    order id, so a claim the importer has not seen yet still counts — minus the
 *    claims provably about another order of the sale.
 * 3. **Per claim** — `affects-reputation`, the v2 return (404 ⇒ none), the
 *    return cost (404 ⇒ not offered).
 * 4. **Billing** — `…/order/details` in chunks of ≤ 60 order ids.
 *
 * Failure classification (rule 6: narrowed by class, everything else rethrown):
 *
 * - the conta cannot authenticate at all — no credential, a refresh that died —
 *   ⇒ the WHOLE result is `motivoIndisponivel: conta-desconectada`;
 * - a REST 401 / 403 on billing ⇒ `sem-permissao-faturamento` (the "Faturamento"
 *   functional permission); on `affects-reputation` ⇒ `sem-permissao-metricas`;
 * - any other HTTP failure, a network failure or a drifted body ⇒ `erro-do-canal`
 *   (the core's fold re-checks it).
 *
 * Rate limits (seen on real MLB reads, December 2026): the v2 returns GET answered
 * `429 too_many_requests_error` in half the reads of one capture, and billing
 * once answered a **400** whose message wraps an upstream `[429]`. The package
 * client never retries an HTTP status, so THIS reader retries a rate-limited read
 * — every read here is a GET, so a retry is safe — up to
 * {@link REPETICAO_PADRAO}`.maxRepeticoes` times with backoff (1 s, 2 s, 4 s; a
 * numeric `Retry-After` wins, capped at 10 s). The total pause per check is capped
 * by `orcamentoEsperaMs` (15 s): once spent, a rate-limited read fails at once.
 * Still rate-limited ⇒ `erro-do-canal`, a transient the sweep re-checks — never a
 * permission motive and never "none". The cap is what keeps the daily sweep
 * inside its budget: it stops STARTING items 120 s before the 540 s timeout, and
 * one check can add at most 15 s of pauses to its reads.
 *
 * ⚠️ Every read is a GET. Nothing here writes Firestore or Mercado Livre.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  ML_BILLING_ORDER_DETAILS_MAX_IDS,
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
  MercadoLivreValidationError,
  createMercadoLivreApi,
  type MercadoLivreApi,
  type MlBillingOrderDetail,
  type MlClaim,
} from '@delfrance/integrations-mercado-livre';
import { incidenteCollection, orderMLCollection } from '@delfrance/data/admin/collections';
import {
  type AlvoAuditoria,
  type LeitorConferenciaAuditoria,
  resultadoIndisponivel,
} from '@delfrance/data/admin/auditoria-devolucao';
import {
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ORIGEM_INCIDENTE,
  type ResultadoConferenciaAuditoria,
} from '@delfrance/schemas';

import { MercadoLivreContaNotConfiguredError, loadMercadoLivreContext } from '../core/mercadoLivre';
import {
  type ClaimAuditada,
  type EntradaAuditoriaMl,
  type LeituraMl,
  construirResultadoAuditoriaMl,
} from './auditoria';
import {
  type EscopoDaDevolucao,
  type PedidoMlEspelhado,
  claimDeOutroPedido,
  escopoDaDevolucao,
} from './escopoAuditoria';

/** Bounds on one check's fan-out — a pack is a handful of orders, a claim per order. */
const MAX_PEDIDOS = 20;
const MAX_CLAIMS = 10;
/**
 * How many claims may have their return read to decide whether they are ours. Above
 * {@link MAX_CLAIMS}, since the claims of the sale's OTHER orders are dropped after it.
 */
const MAX_CLAIMS_EXAMINADAS = 20;
/** One claim search page per order is plenty: an order carries one or two claims. */
const LIMITE_BUSCA_CLAIMS = 30;

/** Which endpoint a failure came from — it decides what a 401/403 MEANS. */
export type ContextoLeitura = 'faturamento' | 'reputacao' | 'outro';

/**
 * A failure that says the conta cannot authenticate at all. A REST 401 maps to
 * `MercadoLivreReauthRequiredError` WITH `status: 401` (`api.ts`), which is a
 * per-endpoint refusal; a token that cannot be minted carries no status, or the
 * OAuth endpoint's (`invalid_grant` is a 400).
 */
export class ContaMercadoLivreDesconectadaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContaMercadoLivreDesconectadaError';
  }
}

/**
 * The {@link MOTIVO_AUDITORIA_INDISPONIVEL} code a failed read stands for, or a
 * throw: a dead credential becomes {@link ContaMercadoLivreDesconectadaError}
 * (the whole check is unavailable), and anything that is not a Mercado Livre
 * failure is rethrown untouched.
 */
export function classificarFalhaLeitura(err: unknown, contexto: ContextoLeitura): string {
  if (err instanceof MercadoLivreReauthRequiredError) {
    if (err.status !== 401) throw new ContaMercadoLivreDesconectadaError(err.message);
    return motivoDePermissao(contexto);
  }
  if (err instanceof MercadoLivreHttpError) {
    return err.status === 403
      ? motivoDePermissao(contexto)
      : MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
  }
  if (err instanceof MercadoLivreNetworkError || err instanceof MercadoLivreValidationError) {
    return MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
  }
  throw err;
}

function motivoDePermissao(contexto: ContextoLeitura): string {
  if (contexto === 'faturamento') return MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento;
  if (contexto === 'reputacao') return MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas;
  return MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
}

/** How a rate-limited read is retried — injectable so tests never sleep. */
export interface PoliticaRepeticao {
  /** Retries after the first attempt, per read. */
  readonly maxRepeticoes: number;
  /** Backoff before retry `n` (0-based), in ms, when ML sends no `Retry-After`. */
  readonly esperaMs: (n: number) => number;
  /** The most a `Retry-After` may make us wait, in ms. */
  readonly maxRetryAfterMs: number;
  /** Total pause one CHECK may spend across all its reads, in ms. */
  readonly orcamentoEsperaMs: number;
  readonly dormir: (ms: number) => Promise<void>;
}

export const REPETICAO_PADRAO: PoliticaRepeticao = {
  maxRepeticoes: 3,
  esperaMs: (n) => 1000 * 2 ** n,
  maxRetryAfterMs: 10_000,
  orcamentoEsperaMs: 15_000,
  dormir: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The `[429]` an upstream rate limit leaves in a billing 400's message. */
const LIMITE_EMBRULHADO = /\[429\]/;

/**
 * A rate-limited read: a 429, or the billing 400 that wraps an upstream `[429]`
 * in its message (`Error getting data from [REPORTING_CORE_API][…][429]`).
 */
export function ehLimiteDeChamadas(err: unknown): err is MercadoLivreHttpError {
  if (!(err instanceof MercadoLivreHttpError)) return false;
  if (err.status === 429) return true;
  if (err.status !== 400) return false;
  const corpo = err.body;
  const doCorpo =
    typeof corpo === 'object' && corpo !== null && 'message' in corpo ? corpo.message : corpo;
  const mensagem = typeof doCorpo === 'string' ? doCorpo : '';
  return LIMITE_EMBRULHADO.test(mensagem) || LIMITE_EMBRULHADO.test(err.message);
}

/** One check's reads: the retry policy and what is left of its pause budget. */
export interface SessaoLeitura {
  readonly politica: PoliticaRepeticao;
  esperaRestanteMs: number;
}

export function novaSessao(politica: PoliticaRepeticao): SessaoLeitura {
  return { politica, esperaRestanteMs: politica.orcamentoEsperaMs };
}

/** Run `fn`, retrying while ML rate-limits it, within the session's budget. */
export async function comRepeticao<T>(fn: () => Promise<T>, sessao: SessaoLeitura): Promise<T> {
  for (let n = 0; ; n += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!ehLimiteDeChamadas(err) || n >= sessao.politica.maxRepeticoes) throw err;
      const pedida = err.retryAfterSec === null ? null : err.retryAfterSec * 1000;
      const espera =
        pedida === null
          ? sessao.politica.esperaMs(n)
          : Math.min(Math.max(pedida, 0), sessao.politica.maxRetryAfterMs);
      if (espera > sessao.esperaRestanteMs) throw err;
      sessao.esperaRestanteMs -= espera;
      await sessao.politica.dormir(espera);
    }
  }
}

async function tentar<T>(
  fn: () => Promise<T>,
  contexto: ContextoLeitura,
  sessao: SessaoLeitura,
): Promise<LeituraMl<T>> {
  try {
    return { ok: true, valor: await comRepeticao(fn, sessao) };
  } catch (err) {
    if (
      err instanceof MercadoLivreReauthRequiredError ||
      err instanceof MercadoLivreHttpError ||
      err instanceof MercadoLivreNetworkError ||
      err instanceof MercadoLivreValidationError
    ) {
      return { ok: false, motivo: classificarFalhaLeitura(err, contexto) };
    }
    throw err;
  }
}

/** A safe positive integer from a decimal-digit id, or `null`. */
function idNumerico(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Every ML order of the origin, and the ones this devolução is about. */
interface PedidosDaAuditoria extends EscopoDaDevolucao {
  readonly daVenda: ReadonlySet<string>;
  /** From the mirror, and not guessed from `numero`. */
  readonly confirmados: boolean;
}

/**
 * The ML orders of the origin — the `orderML` mirror's doc ids, else `numero` — and,
 * of those, the ones to audit ({@link escopoDaDevolucao}). ALL of them, sorted: the
 * {@link MAX_PEDIDOS} cap is applied by the caller, which must say the set is
 * incomplete when it cuts (see `lerEntradaAuditoriaMl`).
 */
async function lerPedidosDaAuditoria(
  db: Firestore,
  alvo: AlvoAuditoria,
): Promise<PedidosDaAuditoria> {
  const snap = await orderMLCollection.ref(db, { pedidoId: alvo.pedidoOrigemId }).get();
  const pedidos: PedidoMlEspelhado[] = snap.docs
    .filter((d) => idNumerico(d.id) !== null)
    .map((d) => ({ orderId: d.id, orderItems: (d.data() as Record<string, unknown>).order_items }))
    .sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
  if (pedidos.length > 0) {
    return {
      ...escopoDaDevolucao(pedidos, alvo),
      daVenda: new Set(pedidos.map((p) => p.orderId)),
      confirmados: true,
    };
  }
  const numero = alvo.numeroPedido;
  const orderIds = numero !== null && idNumerico(numero) !== null ? [numero] : [];
  return {
    orderIds,
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda,
    daVenda: new Set(orderIds),
    confirmados: false,
  };
}

/**
 * The claim ids of the origin's Mercado Livre claim incidentes (origem
 * `pedidoMercadoLivre`, `externalId` = the claim id). Read raw and filtered here:
 * a pedido has a handful of incidentes, and a raw read never fails on a legacy
 * row that today's schema would reject.
 */
export async function lerClaimIdsDosIncidentes(
  db: Firestore,
  alvo: AlvoAuditoria,
): Promise<number[]> {
  const snap = await incidenteCollection.ref(db, { pedidoId: alvo.pedidoOrigemId }).get();
  const ids: number[] = [];
  for (const doc of snap.docs) {
    const data: Record<string, unknown> = doc.data();
    if (data.origem !== ORIGEM_INCIDENTE.pedidoMercadoLivre) continue;
    const externo = data.externalId;
    const id =
      typeof externo === 'string'
        ? idNumerico(externo.trim())
        : typeof externo === 'number' && Number.isSafeInteger(externo) && externo > 0
          ? externo
          : null;
    if (id !== null) ids.push(id);
  }
  return [...new Set(ids)];
}

/**
 * The candidate claims, ours first: a search per order of the SALE, then a GET for each
 * incidente claim the search missed. The sibling orders are searched too because a
 * claim filed on one of them may have a return that also covers ours.
 * `achadasNaBusca` are the ones ML itself returned for an audited order.
 */
async function lerClaims(
  api: MercadoLivreApi,
  orderIds: readonly string[],
  outrosDaVenda: readonly string[],
  idsDosIncidentes: readonly number[],
  sessao: SessaoLeitura,
): Promise<{
  claims: MlClaim[];
  achadasNaBusca: ReadonlySet<number>;
  completas: LeituraMl<true>;
}> {
  const porId = new Map<number, MlClaim>();
  const achadasNaBusca = new Set<number>();
  let falha: string | null = null;

  for (const [i, orderId] of [...orderIds, ...outrosDaVenda].entries()) {
    const id = idNumerico(orderId);
    if (id === null) continue;
    const busca = await tentar(
      () => api.searchClaims({ order_id: id, limit: LIMITE_BUSCA_CLAIMS }),
      'outro',
      sessao,
    );
    if (!busca.ok) {
      falha ??= busca.motivo;
      continue;
    }
    for (const claim of busca.valor.data) {
      porId.set(claim.id, claim);
      if (i < orderIds.length) achadasNaBusca.add(claim.id);
    }
  }
  for (const claimId of idsDosIncidentes) {
    if (porId.has(claimId)) continue;
    const lida = await tentar(() => api.getClaim(claimId), 'outro', sessao);
    if (!lida.ok) {
      falha ??= lida.motivo;
      continue;
    }
    porId.set(lida.valor.id, lida.valor);
  }

  return {
    claims: [...porId.values()].sort(
      (a, b) => Number(achadasNaBusca.has(b.id)) - Number(achadasNaBusca.has(a.id)) || a.id - b.id,
    ),
    achadasNaBusca,
    completas: falha === null ? { ok: true, valor: true } : { ok: false, motivo: falha },
  };
}

/**
 * The per-claim reads, for the claims that are ours. The return is read FIRST, because
 * it is what tells whose the claim is; a dropped claim costs that one read. The caps
 * count after the drop. `falha` says the set is incomplete: a cap cut it, or a claim was
 * left out while its return could not be read.
 */
async function auditarClaims(
  api: MercadoLivreApi,
  lidas: { claims: readonly MlClaim[]; achadasNaBusca: ReadonlySet<number> },
  pedidos: PedidosDaAuditoria,
  sessao: SessaoLeitura,
): Promise<{ auditadas: ClaimAuditada[]; falha: string | null }> {
  const noEscopo = new Set(pedidos.orderIds);
  const auditadas: ClaimAuditada[] = [];
  let falha: string | null = null;
  for (const [i, claim] of lidas.claims.entries()) {
    if (i >= MAX_CLAIMS_EXAMINADAS || auditadas.length >= MAX_CLAIMS) {
      return { auditadas, falha: falha ?? MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal };
    }
    const devolucao = await tentar(() => api.getClaimReturns(claim.id), 'outro', sessao);
    if (
      pedidos.escopo === ESCOPO_AUDITORIA_DEVOLUCAO.pedidos &&
      claimDeOutroPedido(claim, devolucao, {
        noEscopo,
        daVenda: pedidos.daVenda,
        achadaNoEscopo: lidas.achadasNaBusca.has(claim.id),
      })
    ) {
      if (!devolucao.ok) falha ??= devolucao.motivo;
      continue;
    }
    auditadas.push({
      claim,
      devolucao,
      reputacao: await tentar(() => api.getClaimAffectsReputation(claim.id), 'reputacao', sessao),
      custoDevolucao: await tentar(() => api.getClaimReturnCost(claim.id), 'outro', sessao),
    });
  }
  return { auditadas, falha };
}

/** Billing in chunks of ≤ 60 ids; any failing chunk fails the whole read (a partial list would understate). */
async function lerFaturamento(
  api: MercadoLivreApi,
  orderIds: readonly string[],
  sessao: SessaoLeitura,
): Promise<LeituraMl<MlBillingOrderDetail[]>> {
  if (orderIds.length === 0) return { ok: true, valor: [] };
  const linhas: MlBillingOrderDetail[] = [];
  for (let i = 0; i < orderIds.length; i += ML_BILLING_ORDER_DETAILS_MAX_IDS) {
    const lote = orderIds.slice(i, i + ML_BILLING_ORDER_DETAILS_MAX_IDS);
    const lido = await tentar(() => api.getBillingOrderDetails(lote), 'faturamento', sessao);
    if (!lido.ok) return lido;
    linhas.push(...lido.valor);
  }
  return { ok: true, valor: linhas };
}

/** Everything the builder needs, for one target, with an API already authenticated. */
export async function lerEntradaAuditoriaMl(
  db: Firestore,
  api: MercadoLivreApi,
  alvo: AlvoAuditoria,
  politica: PoliticaRepeticao = REPETICAO_PADRAO,
): Promise<EntradaAuditoriaMl> {
  const sessao = novaSessao(politica);
  const [pedidos, idsDosIncidentes] = await Promise.all([
    lerPedidosDaAuditoria(db, alvo),
    lerClaimIdsDosIncidentes(db, alvo),
  ]);
  // ⚠️ A cut set is an INCOMPLETE set: a claim or a charge on an order past the
  // cap must not let the audit conclude `naoAfetada` / `nenhuma`. Same rule as
  // the claim caps in `auditarClaims` — the cap stays, the verdict stays honest.
  const orderIds = pedidos.orderIds.slice(0, MAX_PEDIDOS);
  // Not capped: one light search each, and a cut would leave a narrowed audit incomplete
  // on every check.
  const outrosDaVenda = [...pedidos.daVenda].filter((id) => !pedidos.orderIds.includes(id));
  const lidas = await lerClaims(api, orderIds, outrosDaVenda, idsDosIncidentes, sessao);
  const { auditadas, falha } = await auditarClaims(api, lidas, pedidos, sessao);
  const motivoIncompleta =
    pedidos.orderIds.length > MAX_PEDIDOS ? MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal : falha;
  const completas: LeituraMl<true> =
    motivoIncompleta !== null && lidas.completas.ok
      ? { ok: false, motivo: motivoIncompleta }
      : lidas.completas;
  return {
    orderIds,
    pedidosConfirmados: pedidos.confirmados,
    escopo: pedidos.escopo,
    claims: auditadas,
    claimsCompletas: completas,
    faturamento: await lerFaturamento(api, orderIds, sessao),
  };
}

export interface DepsLeitorAuditoriaMl {
  db: Firestore;
  /**
   * The authenticated client for a conta. Throws `MercadoLivreReauthRequiredError`
   * / `MercadoLivreContaNotConfiguredError` when the conta cannot authenticate.
   * Defaults to the channel context (`loadMercadoLivreContext`).
   */
  criarApi?: (integracaoId: string) => Promise<MercadoLivreApi>;
  /** How rate-limited reads are retried. Defaults to {@link REPETICAO_PADRAO}. */
  repeticao?: PoliticaRepeticao;
}

async function criarApiPadrao(db: Firestore, integracaoId: string): Promise<MercadoLivreApi> {
  const ctx = await loadMercadoLivreContext(db, integracaoId);
  const channelCtx = await ctx.resolveChannelContext();
  return createMercadoLivreApi({
    getAccessToken: channelCtx.getAccessToken,
    onAccessTokenRejected: channelCtx.invalidateAccessToken,
  });
}

/**
 * The channel's `ler(alvo)` for `conferirAuditoriaDevolucao`. A conta that
 * cannot authenticate — before or during the reads — answers
 * `motivoIndisponivel: conta-desconectada`, never a verdict.
 */
export function criarLeitorAuditoriaMl(deps: DepsLeitorAuditoriaMl): LeitorConferenciaAuditoria {
  const criarApi = deps.criarApi ?? ((id: string) => criarApiPadrao(deps.db, id));
  return async (alvo: AlvoAuditoria): Promise<ResultadoConferenciaAuditoria> => {
    try {
      const api = await criarApi(alvo.integracaoId);
      return construirResultadoAuditoriaMl(
        await lerEntradaAuditoriaMl(deps.db, api, alvo, deps.repeticao ?? REPETICAO_PADRAO),
      );
    } catch (err) {
      if (
        err instanceof ContaMercadoLivreDesconectadaError ||
        err instanceof MercadoLivreContaNotConfiguredError ||
        err instanceof MercadoLivreReauthRequiredError
      ) {
        return resultadoIndisponivel(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
      }
      throw err;
    }
  };
}
