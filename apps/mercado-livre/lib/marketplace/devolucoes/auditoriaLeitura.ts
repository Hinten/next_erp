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
 *    `numero` itself stand in for an order id.
 * 2. **The claims** — the origin's own claim incidentes (origem
 *    `pedidoMercadoLivre`, `externalId` = claim id) ∪ a claim search by each
 *    order id, so a claim the importer has not seen yet still counts.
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

/** Bounds on one check's fan-out — a pack is a handful of orders, a claim per order. */
const MAX_PEDIDOS = 20;
const MAX_CLAIMS = 10;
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

async function tentar<T>(fn: () => Promise<T>, contexto: ContextoLeitura): Promise<LeituraMl<T>> {
  try {
    return { ok: true, valor: await fn() };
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

/** The ML order ids of the origin: the `orderML` mirror's doc ids, else `numero`. */
export async function lerOrderIds(db: Firestore, alvo: AlvoAuditoria): Promise<string[]> {
  const snap = await orderMLCollection.ref(db, { pedidoId: alvo.pedidoOrigemId }).get();
  const ids = snap.docs.map((d) => d.id).filter((id) => idNumerico(id) !== null);
  if (ids.length > 0) return [...new Set(ids)].sort().slice(0, MAX_PEDIDOS);
  return alvo.numeroPedido !== null && idNumerico(alvo.numeroPedido) !== null
    ? [alvo.numeroPedido]
    : [];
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

/** The claims: a search per order id, then a GET for each incidente claim the search missed. */
async function lerClaims(
  api: MercadoLivreApi,
  orderIds: readonly string[],
  idsDosIncidentes: readonly number[],
): Promise<{ claims: MlClaim[]; completas: LeituraMl<true> }> {
  const porId = new Map<number, MlClaim>();
  let falha: string | null = null;

  for (const orderId of orderIds) {
    const id = idNumerico(orderId);
    if (id === null) continue;
    const busca = await tentar(
      () => api.searchClaims({ order_id: id, limit: LIMITE_BUSCA_CLAIMS }),
      'outro',
    );
    if (!busca.ok) {
      falha ??= busca.motivo;
      continue;
    }
    for (const claim of busca.valor.data) porId.set(claim.id, claim);
  }
  for (const claimId of idsDosIncidentes) {
    if (porId.has(claimId)) continue;
    const lida = await tentar(() => api.getClaim(claimId), 'outro');
    if (!lida.ok) {
      falha ??= lida.motivo;
      continue;
    }
    porId.set(lida.valor.id, lida.valor);
  }

  const claims = [...porId.values()].sort((a, b) => a.id - b.id);
  if (claims.length > MAX_CLAIMS) falha ??= MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
  return {
    claims: claims.slice(0, MAX_CLAIMS),
    completas: falha === null ? { ok: true, valor: true } : { ok: false, motivo: falha },
  };
}

async function auditarClaim(api: MercadoLivreApi, claim: MlClaim): Promise<ClaimAuditada> {
  return {
    claim,
    reputacao: await tentar(() => api.getClaimAffectsReputation(claim.id), 'reputacao'),
    devolucao: await tentar(() => api.getClaimReturns(claim.id), 'outro'),
    custoDevolucao: await tentar(() => api.getClaimReturnCost(claim.id), 'outro'),
  };
}

/** Billing in chunks of ≤ 60 ids; any failing chunk fails the whole read (a partial list would understate). */
async function lerFaturamento(
  api: MercadoLivreApi,
  orderIds: readonly string[],
): Promise<LeituraMl<MlBillingOrderDetail[]>> {
  if (orderIds.length === 0) return { ok: true, valor: [] };
  const linhas: MlBillingOrderDetail[] = [];
  for (let i = 0; i < orderIds.length; i += ML_BILLING_ORDER_DETAILS_MAX_IDS) {
    const lote = orderIds.slice(i, i + ML_BILLING_ORDER_DETAILS_MAX_IDS);
    const lido = await tentar(() => api.getBillingOrderDetails(lote), 'faturamento');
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
): Promise<EntradaAuditoriaMl> {
  const [orderIds, idsDosIncidentes] = await Promise.all([
    lerOrderIds(db, alvo),
    lerClaimIdsDosIncidentes(db, alvo),
  ]);
  const { claims, completas } = await lerClaims(api, orderIds, idsDosIncidentes);
  const auditadas: ClaimAuditada[] = [];
  for (const claim of claims) auditadas.push(await auditarClaim(api, claim));
  return {
    orderIds,
    claims: auditadas,
    claimsCompletas: completas,
    faturamento: await lerFaturamento(api, orderIds),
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
      return construirResultadoAuditoriaMl(await lerEntradaAuditoriaMl(deps.db, api, alvo));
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
