import { z } from 'zod';
import { INTEGRACAO_TIPO } from './integracao';
import { ORIGEM_INCIDENTE, TIPO_INCIDENTE } from './pedido/collection/incidente';

/* -------------------------------------------------------------------------- */
/*   "Auditar devolução no marketplace" — the verdict block every surface reads */
/* -------------------------------------------------------------------------- */

/**
 * When a devolução is created under an operação with `auditarDevolucaoMarketplace`
 * on, and it is linked (`saidasRelacionadas`) to an origin pedido imported from a
 * marketplace, the ERP asks that marketplace two questions about the ORIGIN sale:
 *
 * 1. **Tarifas** — was the seller charged anything because of the return (return
 *    shipping, a return-handling fee, a deduction), and was any sale fee refunded?
 * 2. **Reputação** — did the return/claim count against the seller's reputation or
 *    metrics?
 *
 * The answer lives on the ORIGIN pedido as a non-blocking incidente (origem
 * `outros`, tipo `outros`, `subtipo` {@link SUBTIPO_INCIDENTE_AUDITORIA_DEVOLUCAO})
 * whose id is {@link idIncidenteAuditoriaDevolucao}, inside the passthrough key
 * {@link CHAVE_AUDITORIA_DEVOLUCAO}. The creation transaction writes a `pendente`
 * stub ({@link auditoriaDevolucaoInicial}); the channel backend (route + sweep)
 * fills it and keeps re-checking until the marketplace settles.
 *
 * ⚠️ ONE copy for every surface (#1369): the channel backends write it, `apps/web`
 * reads it, and `apps/web` has no dependency edge to any `apps/*`.
 *
 * ⚠️ A NEW root file on purpose, not a block inside `pedido/**`: that path is on
 * the NF-e live lane's list (same reasoning as `devolucaoShopee.ts`).
 *
 * ⚠️ **Three-valued honesty.** Every verdict has a `desconhecido` member, and a
 * failure to READ (a 403, a missing permission, a 404, an endpoint the channel does
 * not offer) must land there — never on `nenhuma` / `naoAfetada`. "We could not
 * see a fee" and "there was no fee" are different facts, and only the second may
 * reassure the operator.
 */

/** The channels the audit supports. Amazon is phase 2 (it needs a new SP-API role). */
export const canalAuditoriaDevolucaoSchema = z.enum(['mercadoLivre', 'shopee']);
export type CanalAuditoriaDevolucao = z.infer<typeof canalAuditoriaDevolucaoSchema>;

/** Named members of {@link canalAuditoriaDevolucaoSchema} — see `delfrance/prefer-schema-enum`. */
export const CANAL_AUDITORIA_DEVOLUCAO = {
  mercadoLivre: 'mercadoLivre',
  shopee: 'shopee',
} as const satisfies Record<string, CanalAuditoriaDevolucao>;

export const CANAL_AUDITORIA_DEVOLUCAO_LABELS: Record<CanalAuditoriaDevolucao, string> = {
  mercadoLivre: 'Mercado Livre',
  shopee: 'Shopee',
};

/**
 * The audit channel of an origin pedido's integração (`integracao.tipo`), or `null`
 * when the channel is not audited — every other tipo, Amazon included (phase 2).
 * Total: anything that is not a known tipo answers `null`.
 */
export function canalAuditoriaDaIntegracao(tipo: unknown): CanalAuditoriaDevolucao | null {
  if (tipo === INTEGRACAO_TIPO.mercadoLivre) return CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre;
  if (tipo === INTEGRACAO_TIPO.shopee) return CANAL_AUDITORIA_DEVOLUCAO.shopee;
  return null;
}

/**
 * Where the audit stands as a whole:
 *
 * - `pendente` — at least one answer is not final yet (claim open, escrow not
 *   released, billing not posted); the sweep re-checks at `proximaConferenciaEm`;
 * - `concluida` — both verdicts are final; nothing re-checks it any more;
 * - `indisponivel` — the audit cannot run at all (see `motivoIndisponivel`); the
 *   sweep stops, a manual "Reconferir" may still be tried;
 * - `expirada` — still `pendente` when the re-check window closed
 *   ({@link JANELA_AUDITORIA_DEVOLUCAO_DIAS}); the last verdicts stay as read.
 */
export const statusAuditoriaDevolucaoSchema = z.enum([
  'pendente',
  'concluida',
  'indisponivel',
  'expirada',
]);
export type StatusAuditoriaDevolucao = z.infer<typeof statusAuditoriaDevolucaoSchema>;

/** Named members of {@link statusAuditoriaDevolucaoSchema} — see `delfrance/prefer-schema-enum`. */
export const STATUS_AUDITORIA_DEVOLUCAO = {
  pendente: 'pendente',
  concluida: 'concluida',
  indisponivel: 'indisponivel',
  expirada: 'expirada',
} as const satisfies Record<string, StatusAuditoriaDevolucao>;

export const STATUS_AUDITORIA_DEVOLUCAO_LABELS: Record<StatusAuditoriaDevolucao, string> = {
  pendente: 'Aguardando o marketplace',
  concluida: 'Concluída',
  indisponivel: 'Indisponível',
  expirada: 'Expirada',
};

/**
 * The fee verdict:
 *
 * - `cobradas` — at least one charge caused by the return was found (`itens`);
 * - `nenhuma` — the marketplace's FINAL answer shows no such charge;
 * - `pendente` — not final yet (the fee may still be billed or reversed);
 * - `desconhecido` — the fees could not be read (permission, endpoint, error).
 */
export const vereditoTarifasDevolucaoSchema = z.enum([
  'cobradas',
  'nenhuma',
  'pendente',
  'desconhecido',
]);
export type VereditoTarifasDevolucao = z.infer<typeof vereditoTarifasDevolucaoSchema>;

/** Named members of {@link vereditoTarifasDevolucaoSchema} — see `delfrance/prefer-schema-enum`. */
export const VEREDITO_TARIFAS_DEVOLUCAO = {
  cobradas: 'cobradas',
  nenhuma: 'nenhuma',
  pendente: 'pendente',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, VereditoTarifasDevolucao>;

export const VEREDITO_TARIFAS_DEVOLUCAO_LABELS: Record<VereditoTarifasDevolucao, string> = {
  cobradas: 'Tarifas cobradas',
  nenhuma: 'Nenhuma tarifa cobrada',
  pendente: 'Aguardando o marketplace',
  desconhecido: 'Não foi possível verificar',
};

/**
 * The reputation verdict:
 *
 * - `afetada` — the marketplace says this sale counted against the seller
 *   (ML `affects_reputation: affected`; the Shopee order is listed under a metric);
 * - `naoAfetada` — the marketplace's FINAL answer says it did not;
 * - `emRisco` — it may still count, and the seller can act before `prazoUs`
 *   (an open ML claim still inside its reply window);
 * - `pendente` — not final yet (claim open, metric period still running);
 * - `desconhecido` — could not be read.
 */
export const vereditoReputacaoDevolucaoSchema = z.enum([
  'afetada',
  'naoAfetada',
  'emRisco',
  'pendente',
  'desconhecido',
]);
export type VereditoReputacaoDevolucao = z.infer<typeof vereditoReputacaoDevolucaoSchema>;

/** Named members of {@link vereditoReputacaoDevolucaoSchema} — see `delfrance/prefer-schema-enum`. */
export const VEREDITO_REPUTACAO_DEVOLUCAO = {
  afetada: 'afetada',
  naoAfetada: 'naoAfetada',
  emRisco: 'emRisco',
  pendente: 'pendente',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, VereditoReputacaoDevolucao>;

export const VEREDITO_REPUTACAO_DEVOLUCAO_LABELS: Record<VereditoReputacaoDevolucao, string> = {
  afetada: 'Reputação afetada',
  naoAfetada: 'Reputação não afetada',
  emRisco: 'Reputação em risco',
  pendente: 'Aguardando o marketplace',
  desconhecido: 'Não foi possível verificar',
};

/**
 * Why an audit (or one of its halves) could not be read — a CODE, so a wording fix
 * in the web is retroactive. Stored as a plain string (see the reader below), so a
 * code a newer backend adds still parses in an older browser.
 */
export const MOTIVO_AUDITORIA_INDISPONIVEL = {
  /** ML billing needs the "Faturamento" functional permission on the ML app. */
  semPermissaoFaturamento: 'sem-permissao-faturamento',
  /** Shopee `account_health` is not granted to the app. */
  semPermissaoMetricas: 'sem-permissao-metricas',
  /** The conta's authorization is missing or expired. */
  contaDesconectada: 'conta-desconectada',
  /** The origin pedido is not an order this conta imported. */
  pedidoNaoImportado: 'pedido-nao-importado',
  /** The devolução is no longer linked to the origin, or its operação has the switch off. */
  auditoriaNaoAplicavel: 'auditoria-nao-aplicavel',
  /** The marketplace answered with an error the backend could not classify. */
  erroDoCanal: 'erro-do-canal',
} as const;

/**
 * One amount the marketplace attributes to the return — a charge (`itens`) or a
 * refunded sale fee (`estornadas`).
 *
 * - `codigo` — the provider's own token (an ML billing `detail_sub_type`, a Shopee
 *   escrow field name or `order_adjustment` reason), verbatim, for the operator and
 *   for support tickets;
 * - `descricao` — the provider's human label as it came (ML `transaction_detail`),
 *   or `null` (the web then shows `codigo`);
 * - `valorCentavos` — a POSITIVE integer amount in centavos. Integer on purpose:
 *   the providers send reais floats, and a sum of floats is not a sum of money;
 * - `fonte` — which call answered it (e.g. `billing`, `escrow`, `return-cost`).
 */
export const valorAuditoriaDevolucaoSchema = z.object({
  codigo: z.string().min(1).max(200),
  descricao: z.string().max(500).nullable().default(null),
  valorCentavos: z.number().int().nonnegative(),
  fonte: z.string().min(1).max(60),
});
export type ValorAuditoriaDevolucao = z.infer<typeof valorAuditoriaDevolucaoSchema>;

/** One provider fact behind the reputation verdict (`affects_reputation: affected`, metric 43 …). */
export const detalheReputacaoDevolucaoSchema = z.object({
  codigo: z.string().min(1).max(200),
  valorBruto: z.string().max(500).nullable().default(null),
});
export type DetalheReputacaoDevolucao = z.infer<typeof detalheReputacaoDevolucaoSchema>;

const MAX_ITENS = 50;
const MAX_REFERENCIAS = 20;

const referenciaSchema = z.string().min(1).max(100);

/** The provider ids the audit read — claims, returns and orders — for the panel and for support. */
export const referenciasAuditoriaDevolucaoSchema = z.object({
  claimIds: z.array(referenciaSchema).max(MAX_REFERENCIAS).default([]),
  returnSns: z.array(referenciaSchema).max(MAX_REFERENCIAS).default([]),
  orderIds: z.array(referenciaSchema).max(MAX_REFERENCIAS).default([]),
});
export type ReferenciasAuditoriaDevolucao = z.infer<typeof referenciasAuditoriaDevolucaoSchema>;

export const tarifasAuditoriaDevolucaoSchema = z.object({
  veredito: vereditoTarifasDevolucaoSchema,
  /** Sum of `itens` in centavos — what the return cost the seller in charges. */
  totalCentavos: z.number().int().nonnegative().default(0),
  itens: z.array(valorAuditoriaDevolucaoSchema).max(MAX_ITENS).default([]),
  /** Sale fees the marketplace gave back because of the return. */
  estornadas: z.array(valorAuditoriaDevolucaoSchema).max(MAX_ITENS).default([]),
  /** A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when `veredito` is `desconhecido`. */
  motivo: z.string().max(100).nullable().default(null),
});
export type TarifasAuditoriaDevolucao = z.infer<typeof tarifasAuditoriaDevolucaoSchema>;

export const reputacaoAuditoriaDevolucaoSchema = z.object({
  veredito: vereditoReputacaoDevolucaoSchema,
  /** `emRisco` only: the provider's deadline to act (µs), copied, never computed. */
  prazoUs: z.number().int().nullable().default(null),
  detalhes: z.array(detalheReputacaoDevolucaoSchema).max(MAX_ITENS).default([]),
  /** A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when `veredito` is `desconhecido`. */
  motivo: z.string().max(100).nullable().default(null),
});
export type ReputacaoAuditoriaDevolucao = z.infer<typeof reputacaoAuditoriaDevolucaoSchema>;

/**
 * The block stored under {@link CHAVE_AUDITORIA_DEVOLUCAO} on the audit incidente.
 *
 * Clocks:
 * - `criadaEmUs` — when the devolução created the stub (µs, client clock);
 * - `conferidoEmUs` — the WATERMARK (rule 7, tier 2): captured by the writer BEFORE
 *   its provider reads started; a write whose value is not greater than the stored
 *   one is dropped, and the winning write always advances it. `null` until the
 *   first check answers;
 * - `proximaConferenciaEm` — when the sweep should look again (µs); `null` once the
 *   audit is no longer `pendente`. The sweep's collection-group index orders on it;
 * - `cienteEm` — when an operator acknowledged the result (µs), or `null`. It
 *   covers the impact the operator saw: a later check whose impact differs (a
 *   verdict or the fee total moved) raises the aviso again.
 *
 * NON-strict: unknown keys are stripped on parse.
 */
export const auditoriaDevolucaoSchema = z.object({
  canal: canalAuditoriaDevolucaoSchema,
  status: statusAuditoriaDevolucaoSchema,
  /** The devolução (entrada) pedido this audit belongs to. */
  entradaId: z.string().min(1),
  /** The conta (`integracao/<id>`) that imported the origin order. */
  integracaoId: z.string().min(1),
  tarifas: tarifasAuditoriaDevolucaoSchema,
  reputacao: reputacaoAuditoriaDevolucaoSchema,
  referencias: referenciasAuditoriaDevolucaoSchema.default({
    claimIds: [],
    returnSns: [],
    orderIds: [],
  }),
  /** A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when `status` is `indisponivel`. */
  motivoIndisponivel: z.string().max(100).nullable().default(null),
  criadaEmUs: z.number().int(),
  conferidoEmUs: z.number().int().nullable().default(null),
  proximaConferenciaEm: z.number().int().nullable().default(null),
  /** How many checks have answered so far (the sweep's backoff step). */
  tentativas: z.number().int().nonnegative().default(0),
  cienteEm: z.number().int().nullable().default(null),
});
export type AuditoriaDevolucao = z.infer<typeof auditoriaDevolucaoSchema>;

/** The passthrough key on the incidente that holds an {@link AuditoriaDevolucao}. */
export const CHAVE_AUDITORIA_DEVOLUCAO = 'auditoriaDevolucao';

/** The incidente `subtipo` (passthrough) that marks an audit incidente. */
export const SUBTIPO_INCIDENTE_AUDITORIA_DEVOLUCAO = 'auditoria-devolucao';

/** How long after creation the sweep keeps re-checking a `pendente` audit. */
export const JANELA_AUDITORIA_DEVOLUCAO_DIAS = 60;

const PREFIXO_ID = `${SUBTIPO_INCIDENTE_AUDITORIA_DEVOLUCAO}-`;
const SEGMENTO_DOC_ID = /^[A-Za-z0-9_-]{1,200}$/;

/**
 * The deterministic incidente id of the audit of devolução `entradaId`, on the
 * origin pedido — so the stub's create is idempotent (rule 7, tier 0) and any
 * surface can `getDoc` it without a query. `null` when `entradaId` is not a plain
 * doc-id segment (a `/` would fork the path); nothing is trimmed or repaired.
 */
export function idIncidenteAuditoriaDevolucao(entradaId: unknown): string | null {
  if (typeof entradaId !== 'string' || !SEGMENTO_DOC_ID.test(entradaId)) return null;
  return `${PREFIXO_ID}${entradaId}`;
}

/** The inverse of {@link idIncidenteAuditoriaDevolucao}: the entradaId, or `null`. */
export function entradaIdDoIncidenteAuditoria(incidenteId: unknown): string | null {
  if (typeof incidenteId !== 'string' || !incidenteId.startsWith(PREFIXO_ID)) return null;
  const entradaId = incidenteId.slice(PREFIXO_ID.length);
  return SEGMENTO_DOC_ID.test(entradaId) ? entradaId : null;
}

/**
 * The stub the devolução's creation transaction writes: `pendente`, both verdicts
 * `pendente`, due for a check right away (`proximaConferenciaEm = criadaEmUs`), so
 * the sweep picks it up even when the browser never calls the route.
 */
export function auditoriaDevolucaoInicial(args: {
  canal: CanalAuditoriaDevolucao;
  entradaId: string;
  integracaoId: string;
  criadaEmUs: number;
}): AuditoriaDevolucao {
  return {
    canal: args.canal,
    status: STATUS_AUDITORIA_DEVOLUCAO.pendente,
    entradaId: args.entradaId,
    integracaoId: args.integracaoId,
    tarifas: {
      veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente,
      totalCentavos: 0,
      itens: [],
      estornadas: [],
      motivo: null,
    },
    reputacao: {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
      prazoUs: null,
      detalhes: [],
      motivo: null,
    },
    referencias: { claimIds: [], returnSns: [], orderIds: [] },
    motivoIndisponivel: null,
    criadaEmUs: args.criadaEmUs,
    conferidoEmUs: null,
    proximaConferenciaEm: args.criadaEmUs,
    tentativas: 0,
    cienteEm: null,
  };
}

/**
 * Does the audit show an impact the operator must see — a charge, or a reputation
 * hit (or the risk of one)? The predicate the aviso producer and the web badge
 * share. `desconhecido` is NOT an impact: it is shown as "não foi possível
 * verificar", never as a charge.
 */
export function auditoriaTemImpacto(a: Pick<AuditoriaDevolucao, 'tarifas' | 'reputacao'>): boolean {
  return (
    a.tarifas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.cobradas ||
    a.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.afetada ||
    a.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco
  );
}

/**
 * TOLERANT reader for the web: the backend deploys before the web, so a stored
 * block may carry a verdict or status this build does not know. Those read as
 * `desconhecido` (status as `pendente`) instead of failing the whole panel; a block
 * that is not an object, or lacks its identity fields, reads as `null`.
 */
const auditoriaDevolucaoToleranteSchema = auditoriaDevolucaoSchema.extend({
  status: statusAuditoriaDevolucaoSchema.catch(STATUS_AUDITORIA_DEVOLUCAO.pendente),
  tarifas: tarifasAuditoriaDevolucaoSchema.extend({
    veredito: vereditoTarifasDevolucaoSchema.catch(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido),
  }),
  reputacao: reputacaoAuditoriaDevolucaoSchema.extend({
    veredito: vereditoReputacaoDevolucaoSchema.catch(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido),
  }),
});

export function lerAuditoriaDevolucao(raw: unknown): AuditoriaDevolucao | null {
  const parsed = auditoriaDevolucaoToleranteSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/* -------------------------------------------------------------------------- */
/*   One check: what a channel answers, and how it folds into the stored block */
/* -------------------------------------------------------------------------- */

/**
 * What ONE check of a channel concluded — the channel backend's pure verdict
 * builder produces it, {@link aplicarConferenciaAuditoria} folds it into the block.
 * `motivoIndisponivel` set ⇒ the audit cannot run at all (the halves are ignored).
 */
export interface ResultadoConferenciaAuditoria {
  tarifas: TarifasAuditoriaDevolucao;
  reputacao: ReputacaoAuditoriaDevolucao;
  referencias: ReferenciasAuditoriaDevolucao;
  motivoIndisponivel: string | null;
}

const UM_DIA_US = 24 * 60 * 60 * 1_000_000;
const UMA_HORA_US = 60 * 60 * 1_000_000;

/**
 * The sweep's backoff after the Nth answered check (1-based): 1 d, 2 d, 4 d, then
 * weekly. Fees and reputation settle over days to weeks (escrow release, claim
 * closure, the monthly billing close), so a tighter loop only spends reads.
 */
export function intervaloReconferenciaUs(tentativas: number): number {
  if (tentativas <= 1) return UM_DIA_US;
  if (tentativas === 2) return 2 * UM_DIA_US;
  if (tentativas === 3) return 4 * UM_DIA_US;
  return 7 * UM_DIA_US;
}

/**
 * Does a verdict half still need another look? `pendente` and `emRisco` always
 * (the marketplace has not decided); `desconhecido` only when the read failed for
 * a reason a retry can fix (`erroDoCanal`) — a missing permission stays missing.
 */
function precisaReconferir(veredito: string, motivo: string | null): boolean {
  if (
    veredito === VEREDITO_TARIFAS_DEVOLUCAO.pendente ||
    veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco
  ) {
    return true;
  }
  return (
    veredito === VEREDITO_TARIFAS_DEVOLUCAO.desconhecido &&
    motivo === MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal
  );
}

/**
 * Codes that describe an OUTAGE, not a fact about the devolução: the audit keeps
 * re-checking through them (until the window closes). A reconnected conta or a
 * recovered channel then answers on the next sweep.
 */
export const MOTIVOS_INDISPONIVEL_TRANSITORIOS: ReadonlySet<string> = new Set([
  MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada,
  MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
]);

/**
 * Σ `valorCentavos` — integers, so the sum is exact. The ONE sum behind the
 * stored `tarifas.totalCentavos` ({@link aplicarConferenciaAuditoria}); a
 * report that prints that total calls this rather than re-adding.
 */
export function somaCentavosAuditoria(itens: ReadonlyArray<ValorAuditoriaDevolucao>): number {
  return itens.reduce((acc, item) => acc + item.valorCentavos, 0);
}

/**
 * Fold one check into the stored block. Pure and total: the caller decides
 * WHETHER to write (the watermark, {@link conferenciaEhMaisNova}); this decides
 * WHAT. Identity (`canal`, `entradaId`, `integracaoId`, `criadaEmUs`) and the
 * operator's `cienteEm` always come from `anterior`.
 *
 * - a TRANSIENT `motivoIndisponivel` ({@link MOTIVOS_INDISPONIVEL_TRANSITORIOS}: the
 *   conta was disconnected, the channel errored) ⇒ still `pendente`, with the code
 *   recorded, and the last verdict READ is kept — an outage must neither close the
 *   audit for good nor erase what an earlier check found;
 * - any other `motivoIndisponivel` ⇒ `indisponivel`, no next check;
 * - a half that still needs a look ⇒ `pendente`, next check after the backoff —
 *   or right after an `emRisco` deadline when that comes sooner — unless the
 *   window ({@link JANELA_AUDITORIA_DEVOLUCAO_DIAS}) has closed ⇒ `expirada`;
 * - otherwise `concluida`, no next check.
 */
export function aplicarConferenciaAuditoria(
  anterior: AuditoriaDevolucao,
  resultado: ResultadoConferenciaAuditoria,
  conferidoEmUs: number,
): AuditoriaDevolucao {
  const tentativas = anterior.tentativas + 1;
  const base: AuditoriaDevolucao = {
    ...anterior,
    tarifas: {
      ...resultado.tarifas,
      totalCentavos: somaCentavosAuditoria(resultado.tarifas.itens),
    },
    reputacao: resultado.reputacao,
    referencias: resultado.referencias,
    motivoIndisponivel: null,
    conferidoEmUs,
    tentativas,
  };

  const motivo = resultado.motivoIndisponivel;
  const transitorio = motivo !== null && MOTIVOS_INDISPONIVEL_TRANSITORIOS.has(motivo);
  if (motivo !== null && !transitorio) {
    return {
      ...base,
      status: STATUS_AUDITORIA_DEVOLUCAO.indisponivel,
      motivoIndisponivel: motivo,
      proximaConferenciaEm: null,
    };
  }
  if (transitorio && anterior.conferidoEmUs !== null) {
    // Keep what the last successful read found; only the clock and the code move.
    base.tarifas = anterior.tarifas;
    base.reputacao = anterior.reputacao;
    base.referencias = anterior.referencias;
  }
  base.motivoIndisponivel = motivo;

  const pendente =
    transitorio ||
    precisaReconferir(resultado.tarifas.veredito, resultado.tarifas.motivo) ||
    precisaReconferir(resultado.reputacao.veredito, resultado.reputacao.motivo);
  if (!pendente) {
    return { ...base, status: STATUS_AUDITORIA_DEVOLUCAO.concluida, proximaConferenciaEm: null };
  }

  const fimDaJanela = anterior.criadaEmUs + JANELA_AUDITORIA_DEVOLUCAO_DIAS * UM_DIA_US;
  if (conferidoEmUs >= fimDaJanela) {
    return { ...base, status: STATUS_AUDITORIA_DEVOLUCAO.expirada, proximaConferenciaEm: null };
  }

  let proxima = conferidoEmUs + intervaloReconferenciaUs(tentativas);
  const prazo = resultado.reputacao.prazoUs;
  if (
    resultado.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco &&
    prazo !== null &&
    prazo > conferidoEmUs
  ) {
    // Look again just after the deadline: that is when "em risco" becomes an answer.
    proxima = Math.min(proxima, prazo + UMA_HORA_US);
  }
  return {
    ...base,
    status: STATUS_AUDITORIA_DEVOLUCAO.pendente,
    proximaConferenciaEm: Math.min(proxima, fimDaJanela),
  };
}

/**
 * The watermark (rule 7, tier 2): is a check that started at `conferidoEmUs`
 * newer than what is stored? A stored block that is absent, unreadable or never
 * checked reads as OLDER — the incoming clock is never null.
 */
export function conferenciaEhMaisNova(armazenado: unknown, conferidoEmUs: number): boolean {
  const lido = lerAuditoriaDevolucao(armazenado);
  if (lido === null || lido.conferidoEmUs === null) return true;
  return conferidoEmUs > lido.conferidoEmUs;
}

/* -------------------------------------------------------------------------- */
/*   The wire contract between apps/web and the channel backends              */
/* -------------------------------------------------------------------------- */

/**
 * The routes, per channel. `POST` both:
 * - `auditoria` — run a check now and answer the stored block;
 * - `ciente` — the operator acknowledged the result (resolves the aviso).
 *
 * The web calls them on the channel's own backend
 * (`NEXT_PUBLIC_<CANAL>_URL`), never on `apps/web`.
 */
export const ROTAS_AUDITORIA_DEVOLUCAO: Record<
  CanalAuditoriaDevolucao,
  { auditoria: string; ciente: string }
> = {
  mercadoLivre: {
    auditoria: '/api/marketplace/mercado-livre/devolucao/auditoria',
    ciente: '/api/marketplace/mercado-livre/devolucao/auditoria/ciente',
  },
  shopee: {
    auditoria: '/api/marketplace/shopee/devolucao/auditoria',
    ciente: '/api/marketplace/shopee/devolucao/auditoria/ciente',
  },
};

const idDeDocumento = z.string().regex(SEGMENTO_DOC_ID);

/**
 * The body of both routes. The backend re-reads everything it decides on — the
 * entrada, its link to the origin, the operação switch, the origin's conta — and
 * trusts none of it from here.
 */
export const pedidoAuditoriaDevolucaoSchema = z.strictObject({
  integracaoId: idDeDocumento,
  pedidoOrigemId: idDeDocumento,
  entradaId: idDeDocumento,
});
export type PedidoAuditoriaDevolucao = z.infer<typeof pedidoAuditoriaDevolucaoSchema>;

/**
 * The 200 answer of both routes: the block as stored after the request. Read on
 * the web with {@link lerAuditoriaDevolucao} semantics (tolerant verdicts), so a
 * newer backend never turns an answer into a parse failure.
 */
export const respostaAuditoriaDevolucaoSchema = z.object({
  auditoria: z.unknown().transform((raw, ctx) => {
    const lida = lerAuditoriaDevolucao(raw);
    if (lida === null) {
      ctx.addIssue({ code: 'custom', message: 'auditoria ilegível' });
      return z.NEVER;
    }
    return lida;
  }),
});
export type RespostaAuditoriaDevolucao = z.infer<typeof respostaAuditoriaDevolucaoSchema>;

/**
 * The audit incidente as first written — by the web's devolução transaction
 * (`tx.create`, beside the entrada) or by the server core when a route call
 * arrives before it. Non-blocking by construction: origem `outros` is outside
 * `ORIGENS_INCIDENTE_MARKETPLACE`, so `classificarIncidenteBloqueante` never holds
 * dispatch, NF-e or finalizar on it. ONE builder, so both writers agree (#1369).
 */
export function incidenteAuditoriaDevolucaoInicial(args: {
  canal: CanalAuditoriaDevolucao;
  entradaId: string;
  integracaoId: string;
  agoraUs: number;
}): Record<string, unknown> {
  return {
    origem: ORIGEM_INCIDENTE.outros,
    tipo: TIPO_INCIDENTE.outros,
    subtipo: SUBTIPO_INCIDENTE_AUDITORIA_DEVOLUCAO,
    externalId: args.entradaId,
    motivoDoIncidente: 'Auditoria da devolução no marketplace',
    comentarios: null,
    timestamp: args.agoraUs,
    ultimaModificacao: args.agoraUs,
    resolucao: null,
    [CHAVE_AUDITORIA_DEVOLUCAO]: auditoriaDevolucaoInicial({
      canal: args.canal,
      entradaId: args.entradaId,
      integracaoId: args.integracaoId,
      criadaEmUs: args.agoraUs,
    }),
  };
}
