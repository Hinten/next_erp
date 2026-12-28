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
  /** A consulta of a sale the marketplace shows no return nor claim for. Never stored. */
  semDevolucaoNoCanal: 'sem-devolucao-no-canal',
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

/**
 * How much of the origin sale the amounts and the reputation answer cover:
 * - `pedidos` — only the marketplace orders of the items THIS devolução returns. Two
 *   devoluções of one order still share its amounts ({@link repeticaoDosValores});
 * - `venda` — the whole sale. On a sale with several devoluções the same amounts
 *   then appear on each of them, so a screen must say so and never add them up.
 */
export const escopoAuditoriaDevolucaoSchema = z.enum(['pedidos', 'venda']);
export type EscopoAuditoriaDevolucao = z.infer<typeof escopoAuditoriaDevolucaoSchema>;
export const ESCOPO_AUDITORIA_DEVOLUCAO = {
  pedidos: 'pedidos',
  venda: 'venda',
} as const satisfies Record<string, EscopoAuditoriaDevolucao>;

/* -------------------------------------------------------------------------- */
/*   `previa` — what is already visible while a half is still `pendente`      */
/* -------------------------------------------------------------------------- */

/**
 * What the marketplace shows SO FAR about the fees, while the verdict is still
 * `pendente`. Never a verdict: nothing here moves `status`, the next check or the
 * aviso, and no surface may word or colour it as final.
 *
 * - `cobrando` — charges caused by the return are already posted (`cobradoCentavos`);
 * - `retendo` — no such charge, but the refund was debited and the marketplace still
 *   keeps money of this sale (`retidoCentavos`);
 * - `aguardandoCobranca` — the marketplace decided the SELLER pays the return
 *   shipping, and no charge is posted yet;
 * - `semCobranca` — everything needed to tell was read, and nothing is posted;
 * - `desconhecido` — not enough was read to say any of the above.
 */
export const situacaoPreviaTarifasSchema = z.enum([
  'cobrando',
  'retendo',
  'aguardandoCobranca',
  'semCobranca',
  'desconhecido',
]);
export type SituacaoPreviaTarifas = z.infer<typeof situacaoPreviaTarifasSchema>;

/** Named members of {@link situacaoPreviaTarifasSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_PREVIA_TARIFAS = {
  cobrando: 'cobrando',
  retendo: 'retendo',
  aguardandoCobranca: 'aguardandoCobranca',
  semCobranca: 'semCobranca',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, SituacaoPreviaTarifas>;

/** Who pays the return shipping, as the marketplace says today. */
export const pagadorFreteDevolucaoSchema = z.enum(['vendedor', 'marketplace', 'aDecidir']);
export type PagadorFreteDevolucao = z.infer<typeof pagadorFreteDevolucaoSchema>;

/** Named members of {@link pagadorFreteDevolucaoSchema} — see `delfrance/prefer-schema-enum`. */
export const PAGADOR_FRETE_DEVOLUCAO = {
  vendedor: 'vendedor',
  marketplace: 'marketplace',
  aDecidir: 'aDecidir',
} as const satisfies Record<string, PagadorFreteDevolucao>;

/**
 * ⚠️ `null` in any fact means "the marketplace did not say" (or its returns
 * disagree), never zero and never "no" — the web omits it.
 */
export const previaTarifasAuditoriaSchema = z.object({
  situacao: situacaoPreviaTarifasSchema,
  /** When these facts were READ (µs) — may be older than the block's last check. */
  lidaEmUs: z.number().int(),
  cobradoCentavos: z.number().int().nonnegative().default(0),
  retidoCentavos: z.number().int().nonnegative().default(0),
  /** The provider's return status, verbatim. A string, never an enum. */
  statusDevolucao: z.string().max(100).nullable().default(null),
  pagadorFrete: pagadorFreteDevolucaoSchema.nullable().default(null),
  /** Was the buyer's refund already debited from the seller? */
  reembolsoDebitado: z.boolean().nullable().default(null),
  /** What the seller receives for the sale today. SIGNED: negative = the seller owes. */
  repasseCentavos: z.number().int().nullable().default(null),
});
export type PreviaTarifasAuditoria = z.infer<typeof previaTarifasAuditoriaSchema>;

/**
 * - `naoListada` — every reputation list was read whole and this order is in none of
 *   them NOW. Weaker than `naoAfetada`: the order may still enter one;
 * - `desconhecido` — some list could not be read whole.
 */
export const situacaoPreviaReputacaoSchema = z.enum(['naoListada', 'desconhecido']);
export type SituacaoPreviaReputacao = z.infer<typeof situacaoPreviaReputacaoSchema>;

/** Named members of {@link situacaoPreviaReputacaoSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_PREVIA_REPUTACAO = {
  naoListada: 'naoListada',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, SituacaoPreviaReputacao>;

export const previaReputacaoAuditoriaSchema = z.object({
  situacao: situacaoPreviaReputacaoSchema,
  /** When the lists were READ (µs). */
  lidaEmUs: z.number().int(),
});
export type PreviaReputacaoAuditoria = z.infer<typeof previaReputacaoAuditoriaSchema>;

export const tarifasAuditoriaDevolucaoSchema = z.object({
  veredito: vereditoTarifasDevolucaoSchema,
  /** Sum of `itens` in centavos — what the return cost the seller in charges. */
  totalCentavos: z.number().int().nonnegative().default(0),
  itens: z.array(valorAuditoriaDevolucaoSchema).max(MAX_ITENS).default([]),
  /** Sale fees the marketplace gave back because of the return. */
  estornadas: z.array(valorAuditoriaDevolucaoSchema).max(MAX_ITENS).default([]),
  /**
   * A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when a read this half needed failed:
   * why it is `desconhecido`, or that a waiting half was decided without that read.
   */
  motivo: z.string().max(100).nullable().default(null),
  /**
   * What is already visible, for a `pendente` half only. Inside the half on
   * purpose: whatever replaces or keeps the half carries its prévia with it.
   * Server-stamped and additive, hence `.optional()` — no client writes it, and
   * a channel that does not produce one simply leaves it out.
   */
  previa: previaTarifasAuditoriaSchema.nullable().optional(),
});
export type TarifasAuditoriaDevolucao = z.infer<typeof tarifasAuditoriaDevolucaoSchema>;

export const reputacaoAuditoriaDevolucaoSchema = z.object({
  veredito: vereditoReputacaoDevolucaoSchema,
  /** `emRisco` only: the provider's deadline to act (µs), copied, never computed. */
  prazoUs: z.number().int().nullable().default(null),
  detalhes: z.array(detalheReputacaoDevolucaoSchema).max(MAX_ITENS).default([]),
  /**
   * A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when a read this half needed failed:
   * why it is `desconhecido`, or that a waiting half was decided without that read.
   */
  motivo: z.string().max(100).nullable().default(null),
  /** What is already visible, for a `pendente` half only — see the fee half's. */
  previa: previaReputacaoAuditoriaSchema.nullable().optional(),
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
  /** What the verdicts cover; `null` on an audit checked before this was recorded. */
  escopo: escopoAuditoriaDevolucaoSchema.nullable().default(null),
  /**
   * A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code: why the audit is `indisponivel`,
   * or — on any other status — why the LAST check failed (whole or in part) and the
   * verdicts shown come from an earlier one.
   */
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
    escopo: null,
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
 *
 * An unreadable `previa` or `escopo` reads as `null` on its own. ⚠️ The backends read the stored
 * block through here too: letting a bad prévia fail the parse would make the sweep
 * skip the audit and the next check rebuild it, losing `criadaEmUs` and `cienteEm`.
 */
const metadesTolerantes = {
  tarifas: tarifasAuditoriaDevolucaoSchema.extend({
    veredito: vereditoTarifasDevolucaoSchema.catch(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido),
    previa: previaTarifasAuditoriaSchema.nullable().optional().catch(null),
  }),
  reputacao: reputacaoAuditoriaDevolucaoSchema.extend({
    veredito: vereditoReputacaoDevolucaoSchema.catch(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido),
    previa: previaReputacaoAuditoriaSchema.nullable().optional().catch(null),
  }),
};

const auditoriaDevolucaoToleranteSchema = auditoriaDevolucaoSchema.extend({
  status: statusAuditoriaDevolucaoSchema.catch(STATUS_AUDITORIA_DEVOLUCAO.pendente),
  ...metadesTolerantes,
  escopo: escopoAuditoriaDevolucaoSchema.nullable().catch(null).default(null),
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
  /** `null` only when nothing was read ({@link motivoIndisponivel}). */
  escopo: EscopoAuditoriaDevolucao | null;
  motivoIndisponivel: string | null;
  /**
   * Does the marketplace show a return (or claim) for this sale at all? `false` only
   * when everything needed to tell was read and nothing points to one; `null` = could
   * not tell. NOT stored: only a consulta — a sale with no devolução in the ERP —
   * needs it, to say "there is none" instead of a "waiting" that would never end.
   */
  temDevolucao: boolean | null;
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
 * How far AHEAD of `proximaConferenciaEm` a sweep already takes an audit. The sweeps
 * run once a day, early in the morning (06:00 and 07:05 in São Paulo), while the due
 * instant is "last check + N days": a check made by hand at 10:13 is due at 10:13, so
 * without this the next morning's run would miss it and the "1 day" step would take
 * almost two. Seconds of jitter between two runs would lose a day the same way.
 *
 * 16 h reaches the late evening of the run's own day, and stays under the 24 h of the
 * shortest step, so a sweep never re-takes what it checked itself.
 */
export const ANTECEDENCIA_RECONFERENCIA_US = 16 * UMA_HORA_US;

/**
 * Did a read this half needed fail for a reason a retry can fix? A half still waiting
 * may carry the code too: one failed read next to an open claim is `pendente`, and it
 * can no more contradict an earlier finding than a `desconhecido` can.
 */
function leituraFalhou(half: { motivo: string | null }): boolean {
  return half.motivo === MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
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
  return veredito === VEREDITO_TARIFAS_DEVOLUCAO.desconhecido && leituraFalhou({ motivo });
}

/**
 * May the fee half an earlier check stored outlive a failed read? Only what is NOT a
 * reassurance: a charge found, or a half still waiting — and the latter only when the
 * failed check brought no charge of its own (the escrow can answer before another
 * read fails). A `nenhuma` never survives: the read that failed may be the one that
 * would have contradicted it.
 */
function mantemTarifas(
  anterior: TarifasAuditoriaDevolucao,
  novas: TarifasAuditoriaDevolucao,
): boolean {
  if (!leituraFalhou(novas)) return false;
  return (
    // Found and settled: a check that missed a read cannot un-settle it.
    anterior.veredito === VEREDITO_TARIFAS_DEVOLUCAO.cobradas ||
    (anterior.veredito === VEREDITO_TARIFAS_DEVOLUCAO.pendente &&
      novas.itens.length === 0 &&
      (novas.veredito === VEREDITO_TARIFAS_DEVOLUCAO.desconhecido || anterior.itens.length > 0))
  );
}

/**
 * The reputation half's {@link mantemTarifas}: `naoAfetada` never survives, and
 * `emRisco` only until its deadline — past it, "still time to act" is false.
 */
function mantemReputacao(
  anterior: ReputacaoAuditoriaDevolucao,
  nova: ReputacaoAuditoriaDevolucao,
  conferidoEmUs: number,
): boolean {
  if (!leituraFalhou(nova)) return false;
  switch (anterior.veredito) {
    case VEREDITO_REPUTACAO_DEVOLUCAO.afetada:
      return nova.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.afetada;
    case VEREDITO_REPUTACAO_DEVOLUCAO.emRisco:
      return (
        nova.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.afetada &&
        nova.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.emRisco &&
        anterior.prazoUs !== null &&
        anterior.prazoUs > conferidoEmUs
      );
    case VEREDITO_REPUTACAO_DEVOLUCAO.pendente:
      return nova.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido;
    case VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada:
    case VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido:
      return false;
  }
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
 * - ONE half with a failed read (`erro-do-canal`, whether it answered `desconhecido`
 *   or is waiting) over an impact or a still-waiting half ⇒ that half is kept, the code recorded and the audit stays
 *   `pendente`: a rate limit must not erase a charge already found (nor close its
 *   aviso). A reassurance is NOT kept ({@link mantemTarifas}, {@link mantemReputacao});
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
    escopo: resultado.escopo,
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
    base.escopo = anterior.escopo;
  }
  base.motivoIndisponivel = motivo;

  let metadeMantida = false;
  if (!transitorio && anterior.conferidoEmUs !== null) {
    if (mantemTarifas(anterior.tarifas, resultado.tarifas)) {
      base.tarifas = anterior.tarifas;
      metadeMantida = true;
    }
    if (mantemReputacao(anterior.reputacao, resultado.reputacao, conferidoEmUs)) {
      base.reputacao = anterior.reputacao;
      metadeMantida = true;
    }
    if (metadeMantida) {
      base.motivoIndisponivel = MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
      // The block now mixes two checks: it is about the returned items only when BOTH were.
      if (anterior.escopo !== ESCOPO_AUDITORIA_DEVOLUCAO.pedidos) base.escopo = anterior.escopo;
    }
  }

  const pendente =
    transitorio ||
    metadeMantida ||
    precisaReconferir(base.tarifas.veredito, base.tarifas.motivo) ||
    precisaReconferir(base.reputacao.veredito, base.reputacao.motivo);
  if (!pendente) {
    return { ...base, status: STATUS_AUDITORIA_DEVOLUCAO.concluida, proximaConferenciaEm: null };
  }

  const fimDaJanela = anterior.criadaEmUs + JANELA_AUDITORIA_DEVOLUCAO_DIAS * UM_DIA_US;
  if (conferidoEmUs >= fimDaJanela) {
    return { ...base, status: STATUS_AUDITORIA_DEVOLUCAO.expirada, proximaConferenciaEm: null };
  }

  let proxima = conferidoEmUs + intervaloReconferenciaUs(tentativas);
  // The half as STORED: a kept `emRisco` keeps its deadline too.
  const prazo = base.reputacao.prazoUs;
  if (
    base.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco &&
    prazo !== null &&
    prazo + UMA_HORA_US > conferidoEmUs
  ) {
    // Look again just after the deadline: that is when "em risco" becomes an answer.
    // ⚠️ Compared WITH the hour: a sweep takes audits ahead of time, so it may run
    // inside that hour, and falling back to the backoff there would wait up to a week.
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
/*   Which items a devolução returns                                          */
/* -------------------------------------------------------------------------- */

/** Does it hold any answer? Not before the first check, nor after one that read nothing. */
function temResposta(a: AuditoriaDevolucao): boolean {
  return (
    a.conferidoEmUs !== null &&
    a.status !== STATUS_AUDITORIA_DEVOLUCAO.indisponivel &&
    (a.tarifas.veredito !== VEREDITO_TARIFAS_DEVOLUCAO.desconhecido ||
      a.reputacao.veredito !== VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido ||
      a.tarifas.itens.length > 0 ||
      a.tarifas.estornadas.length > 0)
  );
}

/**
 * Why this audit's amounts ALSO appear on another devolução of the same sale, so a
 * screen can say "do not add them up" — or `null` when nothing repeats, as far as the
 * audits at hand tell:
 * - `venda` — it answers for the whole sale, and the sale has other devoluções;
 * - `pedidos` — another audit read one of the same marketplace orders.
 */
export function repeticaoDosValores(
  auditoria: AuditoriaDevolucao,
  venda: { devolucoes: number; auditorias: readonly AuditoriaDevolucao[] },
): EscopoAuditoriaDevolucao | null {
  if (!temResposta(auditoria)) return null;
  const outras = venda.auditorias.filter((a) => a.entradaId !== auditoria.entradaId);
  if (auditoria.escopo !== ESCOPO_AUDITORIA_DEVOLUCAO.pedidos) {
    return venda.devolucoes > 1 || outras.length > 0 ? ESCOPO_AUDITORIA_DEVOLUCAO.venda : null;
  }
  // A whole-sale audit covers our orders whatever ids it lists: a kept half may be older
  // than its `referencias`.
  const meus = new Set(auditoria.referencias.orderIds);
  return outras.some(
    (a) =>
      temResposta(a) &&
      (a.escopo !== ESCOPO_AUDITORIA_DEVOLUCAO.pedidos ||
        a.referencias.orderIds.some((id) => meus.has(id))),
  )
    ? ESCOPO_AUDITORIA_DEVOLUCAO.pedidos
    : null;
}

/** One returned line, reduced to what the audit matches on and the screen names. */
export interface LinhaDevolvida {
  /** The channel's own line identity (Mercado Livre), or `null` on a line typed by hand. */
  ensureUniqueId: string | null;
  mktplaceId: string | null;
  produtoUid: string | null;
  sku: string | null;
  nome: string | null;
  quantidade: number;
}

function textoOuNull(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

/**
 * The lines of a stored pedido's `itens` (`{ [produtoUid | NONE]: ItemDoPedido[] }`)
 * that move a quantity. ONE reader for the channel's matching and for the screens
 * that name the items (#1369). Total over a raw document: a value that is not a map,
 * a bucket that is not a list and a line with no positive quantity are skipped —
 * the devolução form keeps the lines it does NOT return, at quantity 0. The map key
 * stands in for a missing `produtoUid`, as in `conferirSaldo`.
 */
export function linhasDevolvidas(itens: unknown): LinhaDevolvida[] {
  if (typeof itens !== 'object' || itens === null || Array.isArray(itens)) return [];
  const linhas: LinhaDevolvida[] = [];
  for (const [chave, lista] of Object.entries(itens as Record<string, unknown>)) {
    if (!Array.isArray(lista)) continue;
    for (const bruta of lista as unknown[]) {
      if (typeof bruta !== 'object' || bruta === null) continue;
      const linha = bruta as Record<string, unknown>;
      const quantidade = linha.quantidade;
      if (typeof quantidade !== 'number' || !(quantidade > 0)) continue;
      linhas.push({
        ensureUniqueId: textoOuNull(linha.ensureUniqueId),
        mktplaceId: textoOuNull(linha.mktplaceId),
        produtoUid: textoOuNull(linha.produtoUid) ?? (chave === 'NONE' ? null : textoOuNull(chave)),
        sku: textoOuNull(linha.sku),
        nome: textoOuNull(linha.nomeDeVenda),
        quantidade,
      });
    }
  }
  return linhas;
}

/* -------------------------------------------------------------------------- */
/*   The wire contract between apps/web and the channel backends              */
/* -------------------------------------------------------------------------- */

/**
 * The routes, per channel. All `POST`:
 * - `auditoria` — run a check now and answer the stored block;
 * - `ciente` — the operator acknowledged the result (resolves the aviso);
 * - `consulta` — ask the marketplace about a sale that has NO devolução in the ERP.
 *   Answers what it found and stores nothing.
 *
 * The web calls them on the channel's own backend
 * (`NEXT_PUBLIC_<CANAL>_URL`), never on `apps/web`.
 */
export const ROTAS_AUDITORIA_DEVOLUCAO: Record<
  CanalAuditoriaDevolucao,
  { auditoria: string; ciente: string; consulta: string }
> = {
  mercadoLivre: {
    auditoria: '/api/marketplace/mercado-livre/devolucao/auditoria',
    ciente: '/api/marketplace/mercado-livre/devolucao/auditoria/ciente',
    consulta: '/api/marketplace/mercado-livre/devolucao/auditoria/consulta',
  },
  shopee: {
    auditoria: '/api/marketplace/shopee/devolucao/auditoria',
    ciente: '/api/marketplace/shopee/devolucao/auditoria/ciente',
    consulta: '/api/marketplace/shopee/devolucao/auditoria/consulta',
  },
};

const idDeDocumento = z.string().regex(SEGMENTO_DOC_ID);

/**
 * The body of `auditoria` and `ciente`. The backend re-reads everything it decides on — the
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
 * The 200 answer of `auditoria` and `ciente`: the block as stored after the request. Read on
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
 * The body of `consulta`. No `entradaId`: the return exists only on the marketplace
 * side (its incidente on the sale), and nobody created the devolução pedido yet. That
 * id is the identity of a stored audit, so without one there is nothing to store.
 */
export const pedidoConsultaDevolucaoSchema = z.strictObject({
  integracaoId: idDeDocumento,
  pedidoOrigemId: idDeDocumento,
});
export type PedidoConsultaDevolucao = z.infer<typeof pedidoConsultaDevolucaoSchema>;

/** What ONE look at the marketplace found, for a sale with no devolução in the ERP. */
export const consultaDevolucaoSchema = z.object({
  canal: canalAuditoriaDevolucaoSchema,
  ...metadesTolerantes,
  referencias: referenciasAuditoriaDevolucaoSchema,
  /** A {@link MOTIVO_AUDITORIA_INDISPONIVEL} code when the marketplace could not be asked. */
  motivoIndisponivel: z.string().max(100).nullable().default(null),
  /**
   * `null` = the marketplace could not be shown to have a return for this sale, so no
   * screen may speak of "this return". A proven "no" is never a 200: it is the refusal
   * {@link MOTIVO_AUDITORIA_INDISPONIVEL}`.semDevolucaoNoCanal`.
   */
  temDevolucao: z.boolean().nullable().default(null),
  /** When the look started (µs). */
  conferidoEmUs: z.number().int(),
});
export type ConsultaDevolucao = z.infer<typeof consultaDevolucaoSchema>;

/** The 200 answer of `consulta` — verdicts read tolerantly, as in the stored block. */
export const respostaConsultaDevolucaoSchema = z.object({ consulta: consultaDevolucaoSchema });
export type RespostaConsultaDevolucao = z.infer<typeof respostaConsultaDevolucaoSchema>;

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
