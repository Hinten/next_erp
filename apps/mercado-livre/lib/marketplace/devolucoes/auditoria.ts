/**
 * "Auditar devolução no marketplace" — the Mercado Livre VERDICT BUILDER. Pure
 * and total: no clock, no network, no Firestore. It turns what the I/O half
 * (`auditoriaLeitura.ts`) gathered — the claims, ML's per-claim reputation
 * answer, the returns and their cost, and the billing lines of the origin's
 * orders — into the {@link ResultadoConferenciaAuditoria} the shared server core
 * (`@delfrance/data/admin/auditoria-devolucao`) folds into the stored block.
 *
 * ## Verdict honesty (the whole point of the module)
 *
 * A negative verdict (`naoAfetada`, `nenhuma`) is produced ONLY when Mercado Livre
 * positively said so and nothing is still moving. Every other gap is `pendente`
 * (the marketplace has not decided; the sweep looks again) or `desconhecido`
 * (we could not read it; `motivo` says why). A 401/403, an endpoint that 404s, a
 * 5xx — none of them can reassure the operator. A half that waits (`pendente`,
 * `emRisco`) next to a failed read records the code in `motivo` as well, so the shared
 * fold does not let that check erase an impact an earlier one found.
 *
 * ### Reputação (per claim, then combined)
 * - ML answers `affected` on ANY claim ⇒ `afetada` (it wins over everything);
 * - an OPEN claim with `has_incentive` + a parseable `due_date` ⇒ `emRisco`,
 *   `prazoUs` = that deadline in µs (the earliest one across claims);
 * - any other open claim ⇒ `pendente`;
 * - a CLOSED claim answered `not_affected` / `not_applies` ⇒ `naoAfetada`;
 * - a read that failed, or an answer we do not recognise ⇒ `desconhecido`;
 * - combined: afetada > emRisco > pendente > desconhecido > naoAfetada. So
 *   `naoAfetada` needs EVERY claim to say so, and the claim set to be complete.
 * - no claim at all ⇒ `pendente` (ML has no per-order signal without one, and
 *   one may still be opened) — never `naoAfetada`.
 *
 * ### Tarifas (billing is the authority on what was charged)
 * The question is the operator's: "what did Mercado Livre charge me on this
 * returned sale, and what did it give back?". So `itens` holds (a) the charges
 * the RETURN caused (`fonte: 'billing'`) AND (b) the fees of the SALE that ML did
 * not give back after the return (`fonte: 'venda-nao-estornada'`,
 * {@link FONTE_AUDITORIA_ML}); `estornadas` holds what ML gave back.
 *
 * Lines are classified STRUCTURALLY, as real MLB billing showed them: a `BONUS`
 * line is a credit whose `charge_bonified_id` names the `detail_id` of the CHARGE
 * it cancels; both carry a POSITIVE `detail_amount`.
 * - every BONUS ⇒ `estornadas` (whatever it cancels, and even when that CHARGE is
 *   not in the list — it is listed once, with its own amount);
 * - a CHARGE its BONUS lines give back IN FULL ⇒ given back, never an item. The
 *   amounts ARE compared: a BONUS smaller than its CHARGE leaves the remainder
 *   kept, listed under the CHARGE's code (real MLB bonified in full every time);
 * - an un-cancelled return charge (`CDSDB` "Tarifa de devolução", or a
 *   return-related label) ⇒ (a);
 * - any other un-cancelled CHARGE — the sale's `CVVML`/`CVVPRC`/`CVVFN`/`CXDE`,
 *   including a fee ML cancelled and then CHARGED AGAIN later (a new line, no
 *   BONUS) ⇒ (b), but only for an order a REFUNDED return covers in FULL, once
 *   every claim is closed and every return read AND CLOSED (`date_closed`): real
 *   MLB posted that re-charge on the day the return closed, days after the
 *   refund. When a claim closed with ML's coverage applied
 *   (`resolution.applied_coverage`), a (b) label carries
 *   {@link NOTA_COBERTURA_ML_APLICADA} — the re-charge may be ML taking its fees
 *   back from money its coverage paid, not a loss. On a PARTIAL return
 *   (`return_quantity` < `total_quantity` for that order, or — when the return does
 *   not say per order — `subtype: return_partial`) the kept fees are the un-returned
 *   part's, so (b) is never added for it — only (a).
 *
 * Verdict:
 * - billing unreadable ⇒ `desconhecido` (`sem-permissao-faturamento` on 401/403,
 *   `erro-do-canal` otherwise);
 * - an un-cancelled sale fee while the return has not settled (or its coverage
 *   cannot be read) ⇒ `pendente`, with what is known so far: ML normally
 *   cancels the sale fees at refund time, so concluding now would freeze a list
 *   that is about to change;
 * - ANY item while something may still post — an open claim, a return read but
 *   not closed or with `retained` money, a failed read, a Mercado Pago hold, or
 *   (when no return charge is billed yet) a quoted return cost — ⇒ `pendente`,
 *   with what is known so far: `cobradas` is final in the shared fold, so a
 *   charge posting later would never be recorded;
 * - otherwise any item ⇒ `cobradas`;
 * - otherwise `pendente` while anything may still bill: an open claim, a return
 *   whose money is `retained`, a return-cost ML quotes but has not billed, a
 *   return or return-cost we could not read, a Mercado Pago return HOLD still
 *   on the orders, no claim, or NO billing line yet for the orders;
 * - otherwise `nenhuma`.
 *
 * ⚠️ Mercado PAGO `shipping_return` / `reserve_for_bpp_shipping_return` are HOLDS
 * on the seller's balance, not charges — a line carrying either token is never a
 * fee, whatever its type says. But a hold is not "none" either: the return
 * shipping money is still undecided, so a hold with no return charge is
 * `pendente`, never `nenhuma`.
 *
 * The provider shapes were checked against real MLB responses captured read-only
 * (December 2026); the tests use MOCK fixtures shaped like them, never the
 * captures.
 */
import { parseIsoToMicros } from '@delfrance/core/datetime';
import { centavosDeReais } from '@delfrance/core/money';
import {
  ML_AFFECTS_REPUTATION,
  ML_BILLING_DETAIL_TYPE,
  ML_RETURN_STATUS_MONEY,
  ML_RETURN_SUBTYPE,
  type MlBillingChargeInfo,
  type MlBillingOrderDetail,
  type MlClaim,
  type MlClaimAffectsReputation,
  type MlClaimReturn,
  type MlClaimReturnCost,
} from '@delfrance/integrations-mercado-livre';
import {
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  type DetalheReputacaoDevolucao,
  type EscopoAuditoriaDevolucao,
  type ReputacaoAuditoriaDevolucao,
  type ResultadoConferenciaAuditoria,
  type TarifasAuditoriaDevolucao,
  type ValorAuditoriaDevolucao,
  type VereditoReputacaoDevolucao,
} from '@delfrance/schemas';

/* -------------------------------------------------------------------------- */
/*   Inputs                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One provider read: its value, or WHY it failed — a
 * {@link MOTIVO_AUDITORIA_INDISPONIVEL} code (`sem-permissao-*`, `erro-do-canal`).
 * A 404 that means "there is none" (a claim with no return) is a SUCCESS whose
 * value is `null`, not a failure.
 */
export type LeituraMl<T> = { ok: true; valor: T } | { ok: false; motivo: string };

/** One claim and the three per-claim reads the audit makes. */
export interface ClaimAuditada {
  claim: MlClaim;
  reputacao: LeituraMl<MlClaimAffectsReputation>;
  devolucao: LeituraMl<MlClaimReturn | null>;
  custoDevolucao: LeituraMl<MlClaimReturnCost | null>;
}

export interface EntradaAuditoriaMl {
  /** The ML orders audited: the ones this devolução returns, or all of the sale's. */
  orderIds: readonly string[];
  /**
   * Do {@link orderIds} come from the `orderML` mirror? `false` when the pedido's
   * `numero` stood in for it: on a pack sale that is the PACK id, so a claim search by
   * it may have asked about no real order.
   */
  pedidosConfirmados: boolean;
  /** Which of the two {@link orderIds} is (`escopoAuditoria.ts`). */
  escopo: EscopoAuditoriaDevolucao;
  claims: readonly ClaimAuditada[];
  /**
   * Whether the claim set is COMPLETE — every claim search and every claim GET
   * answered. An incomplete set can never conclude `naoAfetada` / `nenhuma`: the
   * missing claim may be the one that counts.
   */
  claimsCompletas: LeituraMl<true>;
  faturamento: LeituraMl<readonly MlBillingOrderDetail[]>;
}

/* -------------------------------------------------------------------------- */
/*   Small helpers                                                            */
/* -------------------------------------------------------------------------- */

/** ML claim `status` wire literal of a settled claim. */
const CLAIM_FECHADA = 'closed';

/** Caps from the stored schema — a longer list would fail the block's parse. */
const MAX_REFERENCIAS = 20;
const MAX_ITENS = 50;
const MAX_CODIGO = 200;
const MAX_DESCRICAO = 500;

function cortar(texto: string, max: number): string {
  return texto.length > max ? texto.slice(0, max) : texto;
}

/**
 * "Not closed" — an `opened` claim, and also one whose status is missing or a
 * value we do not know: only an explicit `closed` lets a claim count as settled.
 */
function claimAberta(claim: MlClaim): boolean {
  return claim.status !== CLAIM_FECHADA;
}

/**
 * The code to record when some read behind an answer failed, or `null`. One a retry
 * can fix wins: the shared fold keeps an earlier finding only over that one.
 */
function motivoDaFalha(motivos: readonly string[]): string | null {
  const { erroDoCanal } = MOTIVO_AUDITORIA_INDISPONIVEL;
  return motivos.includes(erroDoCanal) ? erroDoCanal : (motivos[0] ?? null);
}

/** Why some reads of these results failed. */
function falhas(leituras: readonly LeituraMl<unknown>[]): string[] {
  return leituras.flatMap((l) => (l.ok ? [] : [l.motivo]));
}

/* -------------------------------------------------------------------------- */
/*   Reputação                                                                */
/* -------------------------------------------------------------------------- */

interface ReputacaoDeUmaClaim {
  veredito: VereditoReputacaoDevolucao;
  prazoUs: number | null;
  motivo: string | null;
  detalhe: DetalheReputacaoDevolucao;
}

function reputacaoDaClaim(c: ClaimAuditada): ReputacaoDeUmaClaim {
  const codigo = `claim-${c.claim.id}.affects_reputation`;
  if (!c.reputacao.ok) {
    return {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      prazoUs: null,
      motivo: c.reputacao.motivo,
      detalhe: { codigo, valorBruto: null },
    };
  }
  const r = c.reputacao.valor;
  const bruto = [
    `affects_reputation=${r.affects_reputation ?? 'null'}`,
    `has_incentive=${r.has_incentive === null ? 'null' : String(r.has_incentive)}`,
    `due_date=${r.due_date ?? 'null'}`,
    `claim_status=${c.claim.status ?? 'null'}`,
  ].join('; ');
  const detalhe = { codigo, valorBruto: cortar(bruto, MAX_DESCRICAO) };

  if (r.affects_reputation === ML_AFFECTS_REPUTATION.affected) {
    return { veredito: VEREDITO_REPUTACAO_DEVOLUCAO.afetada, prazoUs: null, motivo: null, detalhe };
  }
  if (claimAberta(c.claim)) {
    const prazoUs =
      r.has_incentive === true && r.due_date !== null ? parseIsoToMicros(r.due_date) : null;
    if (prazoUs !== null) {
      return { veredito: VEREDITO_REPUTACAO_DEVOLUCAO.emRisco, prazoUs, motivo: null, detalhe };
    }
    return {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
      prazoUs: null,
      motivo: null,
      detalhe,
    };
  }
  if (
    r.affects_reputation === ML_AFFECTS_REPUTATION.notAffected ||
    r.affects_reputation === ML_AFFECTS_REPUTATION.notApplies
  ) {
    return {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada,
      prazoUs: null,
      motivo: null,
      detalhe,
    };
  }
  // A closed claim with an answer we do not recognise (or none): ML said
  // something we cannot read as either verdict.
  return {
    veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
    prazoUs: null,
    motivo: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    detalhe,
  };
}

/** Highest first — the combined verdict is the highest one any claim reached. */
const PRIORIDADE_REPUTACAO: readonly VereditoReputacaoDevolucao[] = [
  VEREDITO_REPUTACAO_DEVOLUCAO.afetada,
  VEREDITO_REPUTACAO_DEVOLUCAO.emRisco,
  VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
  VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
  VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada,
];

export function construirReputacao(entrada: EntradaAuditoriaMl): ReputacaoAuditoriaDevolucao {
  const porClaim = entrada.claims.map(reputacaoDaClaim);
  const detalhes = porClaim.map((p) => p.detalhe).slice(0, MAX_ITENS);

  if (porClaim.length === 0) {
    if (!entrada.claimsCompletas.ok) {
      return {
        veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
        prazoUs: null,
        detalhes: [],
        motivo: entrada.claimsCompletas.motivo,
      };
    }
    // No claim: ML gives no per-order reputation signal, and one may still open.
    return {
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
      prazoUs: null,
      detalhes: [{ codigo: 'sem-reclamacao', valorBruto: null }],
      motivo: null,
    };
  }

  let veredito =
    PRIORIDADE_REPUTACAO.find((v) => porClaim.some((p) => p.veredito === v)) ??
    VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido;
  // An incomplete claim set cannot vouch for "not affected": a claim we failed
  // to see may be the one that counts.
  if (veredito === VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada && !entrada.claimsCompletas.ok) {
    veredito = VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido;
  }
  // Said on `pendente` / `emRisco` too: the claim that failed may be the one an earlier
  // check found `afetada`, and the shared fold then keeps that.
  const motivo =
    veredito === VEREDITO_REPUTACAO_DEVOLUCAO.afetada
      ? null
      : motivoDaFalha([
          ...porClaim.flatMap((p) => (p.motivo === null ? [] : [p.motivo])),
          ...falhas([entrada.claimsCompletas]),
        ]);

  const prazos = porClaim
    .filter((p) => p.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco && p.prazoUs !== null)
    .map((p) => p.prazoUs as number);
  const prazoUs =
    veredito === VEREDITO_REPUTACAO_DEVOLUCAO.emRisco && prazos.length > 0
      ? Math.min(...prazos)
      : null;

  return { veredito, prazoUs, detalhes, motivo };
}

/* -------------------------------------------------------------------------- */
/*   Tarifas — classifying one billing line                                   */
/* -------------------------------------------------------------------------- */

/** Which call answered an audit amount — the `fonte` of a {@link ValorAuditoriaDevolucao}. */
export const FONTE_AUDITORIA_ML = {
  /** A billing line the RETURN caused (a return fee, return shipping), or a credit. */
  billing: 'billing',
  /**
   * A fee of the SALE that Mercado Livre did not give back after a total, refunded
   * return — no BONUS cancels it. Money the return left the seller paying.
   */
  vendaNaoEstornada: 'venda-nao-estornada',
} as const;

/** What one billing line means for the audit. */
export const CLASSE_LINHA_FATURAMENTO = {
  /** A charge the return caused (return shipping, a return fee). Counted in `itens`. */
  cobrancaDevolucao: 'cobrancaDevolucao',
  /**
   * A CHARGE of the sale (selling fee, payment fee, instalment fee, shipping
   * surcharge …) that no BONUS cancels. Counted in `itens` only when the return
   * is total, refunded and settled — see {@link construirTarifas}.
   */
  tarifaVendaNaoEstornada: 'tarifaVendaNaoEstornada',
  /** A charge some BONUS cancels (its `charge_bonified_id`) — given back, never an item. */
  cobrancaEstornada: 'cobrancaEstornada',
  /** A BONUS giving back a fee of the SALE. Listed in `estornadas`. */
  estornoTarifaVenda: 'estornoTarifaVenda',
  /** A BONUS reversing a return charge. Listed in `estornadas`. */
  estornoDevolucao: 'estornoDevolucao',
  /** A Mercado Pago HOLD token — never a fee, but it keeps the verdict `pendente`. */
  retencaoMercadoPago: 'retencaoMercadoPago',
  /** A line of a type we do not know that is not return-related. Ignored. */
  naoRelacionada: 'naoRelacionada',
} as const;
export type ClasseLinhaFaturamento =
  (typeof CLASSE_LINHA_FATURAMENTO)[keyof typeof CLASSE_LINHA_FATURAMENTO];

/**
 * Mercado Pago tokens that name a HOLD on the seller's money for a return, not a
 * charge (`shipping_return`, `reserve_for_bpp_shipping_return`). Matched against
 * the line's codes, case-insensitively — never counted as a fee.
 */
export const RETENCOES_MERCADO_PAGO: ReadonlySet<string> = new Set([
  'shipping_return',
  'reserve_for_bpp_shipping_return',
]);

/**
 * Billing `detail_sub_type` codes that ARE a return charge — seen on real MLB
 * billing: `CDSDB` "Tarifa de devolução". The primary signal; the label match
 * below is the secondary one, for a code not seen yet.
 */
export const SUBTIPOS_COBRANCA_DEVOLUCAO: ReadonlySet<string> = new Set(['CDSDB']);

/**
 * Lower-case and drop the accents, so "Devolução" and "DEVOLUCAO" read alike.
 * A CLASSIFICATION fold for the regex below, never an equality between two
 * values.
 */
function dobrar(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * "Clearly return-related" by label or code — the SECONDARY signal behind
 * {@link SUBTIPOS_COBRANCA_DEVOLUCAO}. Deliberately narrow: `devolu…` / `devolv…`
 * / `return…` and nothing else — a broader net ("envio", "frete") would count the
 * sale's own shipping surcharge (`CXDE` "Tarifa de envio extra …") as a return
 * charge.
 */
const RELACIONADA_A_DEVOLUCAO = /devolu|devolv|return/;

function relacionadaADevolucao(info: MlBillingChargeInfo): boolean {
  const subtipo = info.detail_sub_type?.trim().toUpperCase() ?? null;
  if (subtipo !== null && SUBTIPOS_COBRANCA_DEVOLUCAO.has(subtipo)) return true;
  const texto = dobrar(
    [info.transaction_detail, info.detail_sub_type].filter((t) => t !== null).join(' | '),
  );
  return RELACIONADA_A_DEVOLUCAO.test(texto);
}

/**
 * The cross-line facts one line's class depends on: which CHARGEs some BONUS
 * cancels (and by how much), and each line by `detail_id` (to tell what a BONUS
 * cancelled).
 */
export interface ContextoFaturamento {
  readonly porId: ReadonlyMap<number, MlBillingChargeInfo>;
  /** `detail_id`s named by some BONUS's `charge_bonified_id`. */
  readonly canceladas: ReadonlySet<number>;
  /**
   * Per cancelled `detail_id`, the centavos its BONUS lines gave back, summed. A
   * BONUS whose amount is unreadable counts as cancelling the whole CHARGE
   * (`Infinity`) — the reading before amounts were compared.
   */
  readonly bonificadoCentavos: ReadonlyMap<number, number>;
}

const SEM_CONTEXTO: ContextoFaturamento = {
  porId: new Map(),
  canceladas: new Set(),
  bonificadoCentavos: new Map(),
};

function tipoDaLinha(info: MlBillingChargeInfo): string | null {
  return info.detail_type?.trim().toUpperCase() ?? null;
}

/** Index the lines of the audited orders — `detail_id`s are unique across orders. */
export function indexarFaturamento(infos: Iterable<MlBillingChargeInfo>): ContextoFaturamento {
  const porId = new Map<number, MlBillingChargeInfo>();
  const canceladas = new Set<number>();
  const bonificadoCentavos = new Map<number, number>();
  for (const info of infos) {
    if (info.detail_id !== null) porId.set(info.detail_id, info);
    if (tipoDaLinha(info) === ML_BILLING_DETAIL_TYPE.bonus && info.charge_bonified_id !== null) {
      const alvo = info.charge_bonified_id;
      canceladas.add(alvo);
      const valor =
        info.detail_amount === null
          ? Number.POSITIVE_INFINITY
          : Math.abs(centavosDeReais(info.detail_amount));
      bonificadoCentavos.set(alvo, (bonificadoCentavos.get(alvo) ?? 0) + valor);
    }
  }
  return { porId, canceladas, bonificadoCentavos };
}

/**
 * What a CHARGE still costs after the BONUS lines naming it: its amount minus
 * what they gave back, never below 0. Real MLB bonified every cancelled fee in
 * full, but nothing guarantees it — a PARTIAL bonification must not hide the
 * kept remainder. A CHARGE with an unreadable amount that some BONUS names
 * counts as given back (0).
 */
function restanteCentavos(info: MlBillingChargeInfo, contexto: ContextoFaturamento): number {
  if (info.detail_amount === null) return 0;
  const bonificado =
    info.detail_id === null ? 0 : (contexto.bonificadoCentavos.get(info.detail_id) ?? 0);
  return Math.max(0, Math.abs(centavosDeReais(info.detail_amount)) - bonificado);
}

/**
 * Classify ONE billing line, STRUCTURALLY. Exported for the near-miss tests.
 *
 * - a Mercado Pago hold token in any code ⇒ `retencaoMercadoPago`;
 * - a `BONUS` is always money given back: `estornoDevolucao` when it (or the
 *   charge its `charge_bonified_id` names) is return-related, else
 *   `estornoTarifaVenda`;
 * - a `CHARGE` its BONUS lines give back IN FULL ⇒ `cobrancaEstornada` (never an
 *   item); one given back only in part keeps its class below, for the remainder;
 * - an un-cancelled return-related charge ⇒ `cobrancaDevolucao`;
 * - any other un-cancelled `CHARGE` ⇒ `tarifaVendaNaoEstornada`;
 * - an UNKNOWN type is kept only when clearly return-related, as a charge —
 *   anything else is `naoRelacionada` and ignored.
 *
 * Without a `contexto` (one line alone) nothing is known to be cancelled.
 */
export function classificarLinhaFaturamento(
  info: MlBillingChargeInfo,
  contexto: ContextoFaturamento = SEM_CONTEXTO,
): ClasseLinhaFaturamento {
  const codigos = [info.detail_sub_type, info.detail_type, info.transaction_detail]
    .filter((c): c is string => c !== null)
    .map((c) => c.trim().toLowerCase());
  if (codigos.some((c) => RETENCOES_MERCADO_PAGO.has(c))) {
    return CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago;
  }

  const tipo = tipoDaLinha(info);
  const devolucao = relacionadaADevolucao(info);

  if (tipo === ML_BILLING_DETAIL_TYPE.bonus) {
    const cancelada =
      info.charge_bonified_id === null ? undefined : contexto.porId.get(info.charge_bonified_id);
    const cancelaDevolucao =
      devolucao || (cancelada !== undefined && relacionadaADevolucao(cancelada));
    return cancelaDevolucao
      ? CLASSE_LINHA_FATURAMENTO.estornoDevolucao
      : CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda;
  }

  const contaria = tipo === ML_BILLING_DETAIL_TYPE.charge || devolucao;
  if (!contaria) return CLASSE_LINHA_FATURAMENTO.naoRelacionada;
  if (
    info.detail_id !== null &&
    contexto.canceladas.has(info.detail_id) &&
    restanteCentavos(info, contexto) === 0
  ) {
    return CLASSE_LINHA_FATURAMENTO.cobrancaEstornada;
  }
  return devolucao
    ? CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao
    : CLASSE_LINHA_FATURAMENTO.tarifaVendaNaoEstornada;
}

/**
 * Appended to the label of a kept sale fee (`venda-nao-estornada`) when a claim
 * closed with Mercado Livre's coverage applied (`resolution.applied_coverage`):
 * the re-charge may be ML re-applying its fees to sale money its coverage paid
 * the seller, not a loss the return caused — the operator checks the Mercado
 * Pago statement before treating it as one. Operator-facing, so Portuguese.
 */
export const NOTA_COBERTURA_ML_APLICADA =
  'reclamação encerrada com cobertura do Mercado Livre: confira no extrato do Mercado Pago se esta tarifa foi compensada';

/**
 * A billing line as an audit item: the provider's own code and label, the amount
 * in centavos — `centavos` when given (a CHARGE's remainder after a partial
 * BONUS), else the line's own amount.
 */
function valorDaLinha(
  info: MlBillingChargeInfo,
  fonte: string,
  centavos: number | null = null,
  nota: string | null = null,
): ValorAuditoriaDevolucao {
  const codigo = info.detail_sub_type ?? info.detail_type ?? 'billing';
  const rotulo = info.transaction_detail;
  const descricao = nota === null ? rotulo : `${rotulo ?? codigo} — ${nota}`;
  return {
    codigo: cortar(codigo, MAX_CODIGO) || 'billing',
    descricao: descricao === null ? null : cortar(descricao, MAX_DESCRICAO),
    // MLB sends both CHARGE and BONUS amounts positive; the item carries the
    // magnitude either way and the list it sits in carries the direction. An
    // unreadable amount stays a line (0) — dropping it could turn a real charge
    // into "nenhuma".
    valorCentavos:
      centavos ?? (info.detail_amount === null ? 0 : Math.abs(centavosDeReais(info.detail_amount))),
    fonte,
  };
}

/* -------------------------------------------------------------------------- */
/*   Tarifas — which orders the return covers                                 */
/* -------------------------------------------------------------------------- */

const STATUS_MONEY_CONHECIDOS: ReadonlySet<string> = new Set(Object.values(ML_RETURN_STATUS_MONEY));

/**
 * How the returns cover the origin's orders — what decides whether a sale fee
 * Mercado Livre did not give back belongs to the return.
 */
export interface CoberturaDevolucao {
  /** Orders a REFUNDED return covers in full (`return_quantity` ≥ `total_quantity`). */
  readonly totais: ReadonlySet<string>;
  /** Orders a refunded return covers only in PART — their un-refunded fees cannot be attributed. */
  readonly parciais: ReadonlySet<string>;
  /** Some return is partial and does not say of which order: true for every order. */
  readonly parcial: boolean;
  /** Some return's coverage could not be read (no `orders`, a missing quantity, an unknown `status_money`). */
  readonly incerta: boolean;
  /**
   * The claim set is complete, every claim closed, every return read, none still
   * `retained`, and every return CLOSED (`date_closed` set) — ML re-charged a
   * refunded sale fee on the day the return closed, days after the refund.
   */
  readonly assentada: boolean;
}

export function coberturaDevolucao(entrada: EntradaAuditoriaMl): CoberturaDevolucao {
  const auditados = new Set(entrada.orderIds);
  const totais = new Set<string>();
  const parciais = new Set<string>();
  let parcial = false;
  let incerta = false;
  let assentada = entrada.claimsCompletas.ok && entrada.claims.length > 0;
  for (const c of entrada.claims) {
    if (claimAberta(c.claim)) assentada = false;
    if (!c.devolucao.ok) {
      assentada = false;
      continue;
    }
    const devolucao = c.devolucao.valor;
    // A claim with no return (404): it covers no order.
    if (devolucao === null) continue;
    // The return's own lifecycle is still open: ML may still post (or re-post)
    // fees on it — real MLB re-charged a refunded sale fee at return closure.
    if (devolucao.date_closed === null) assentada = false;
    // `subtype` speaks for the whole return; `orders[]` per order, so it wins when it answers.
    const respondePorPedido =
      devolucao.orders.length > 0 &&
      devolucao.orders.every(
        (o) => o.order_id !== null && o.total_quantity !== null && o.return_quantity !== null,
      );
    if (devolucao.subtype === ML_RETURN_SUBTYPE.returnPartial && !respondePorPedido) parcial = true;
    const dinheiro = devolucao.status_money;
    if (dinheiro === ML_RETURN_STATUS_MONEY.retained) {
      assentada = false;
      continue;
    }
    if (dinheiro !== ML_RETURN_STATUS_MONEY.refunded) {
      // `available` / `cancelled`: the buyer was not refunded, so the sale stands
      // and its fees are the sale's. Anything else we cannot read.
      if (dinheiro === null || !STATUS_MONEY_CONHECIDOS.has(dinheiro)) incerta = true;
      continue;
    }
    // Another order's part of the same return says nothing about the audited ones. A
    // return that names NONE of them, on a claim that was kept, is one we cannot place.
    const nossos = devolucao.orders.filter(
      (o) => o.order_id === null || auditados.has(String(o.order_id)),
    );
    if (nossos.length === 0) incerta = true;
    for (const o of nossos) {
      if (o.order_id === null || o.total_quantity === null || o.return_quantity === null) {
        incerta = true;
      } else if (o.return_quantity < o.total_quantity) {
        parciais.add(String(o.order_id));
      } else {
        totais.add(String(o.order_id));
      }
    }
  }
  return { totais, parciais, parcial, incerta, assentada };
}

/** What happens to one un-cancelled sale fee: an item, a reason to wait, or nothing. */
const DESTINO_TARIFA_VENDA = {
  item: 'item',
  aguardar: 'aguardar',
  ignorar: 'ignorar',
} as const;
type DestinoTarifaVenda = (typeof DESTINO_TARIFA_VENDA)[keyof typeof DESTINO_TARIFA_VENDA];

function destinoTarifaVenda(
  cobertura: CoberturaDevolucao,
  orderId: string | null,
): DestinoTarifaVenda {
  // A partial return: ML keeps the fees of what was not returned — they are the
  // sale's, not the return's. Only the return's own charges count then.
  const parcial =
    cobertura.parcial ||
    (orderId === null ? cobertura.parciais.size > 0 : cobertura.parciais.has(orderId));
  if (parcial) return DESTINO_TARIFA_VENDA.ignorar;
  // Not settled: ML usually cancels the sale fees at refund time — wait for it.
  if (!cobertura.assentada) return DESTINO_TARIFA_VENDA.aguardar;
  if (orderId !== null && cobertura.totais.has(orderId)) return DESTINO_TARIFA_VENDA.item;
  if (cobertura.incerta || orderId === null) return DESTINO_TARIFA_VENDA.aguardar;
  // An order no refunded return covers (a pack sibling that was not returned).
  return DESTINO_TARIFA_VENDA.ignorar;
}

/* -------------------------------------------------------------------------- */
/*   Tarifas — the verdict                                                    */
/* -------------------------------------------------------------------------- */

function semFaturamento(motivo: string): TarifasAuditoriaDevolucao {
  return {
    veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
    totalCentavos: 0,
    itens: [],
    estornadas: [],
    motivo,
  };
}

/**
 * Is something about the return still able to produce (or reverse) a charge?
 *
 * `custoJaFaturado`: a return-caused charge (e.g. `CDSDB`) is already on the
 * billing, so a QUOTED return cost is no longer "a fee that may still post" —
 * real MLB quotes the same amount it bills, and treating the quote as open would
 * keep a settled return `pendente` forever. Every other open signal still counts.
 */
function retornoAindaEmAberto(entrada: EntradaAuditoriaMl, custoJaFaturado = false): boolean {
  if (entrada.claims.length === 0 || !entrada.claimsCompletas.ok) return true;
  return entrada.claims.some((c) => {
    if (claimAberta(c.claim)) return true;
    if (!c.devolucao.ok) return true;
    if (c.devolucao.valor?.status_money === ML_RETURN_STATUS_MONEY.retained) return true;
    // A return read but not CLOSED can still post its shipping or fee (real MLB
    // stamps `date_closed` when the return settles).
    if (c.devolucao.valor != null && c.devolucao.valor.date_closed === null) return true;
    // A FAILED return-cost read (403/5xx/network/drifted body) is not "no cost
    // quoted" — only a 404 (`ok` with `null`) is. Same rule as `devolucao` above.
    if (!c.custoDevolucao.ok) return true;
    if (custoJaFaturado) return false;
    // ML quotes a return cost the billing has not shown (yet): not "nenhuma".
    const custo = c.custoDevolucao.valor?.amount;
    return custo !== null && custo !== undefined && custo > 0;
  });
}

/** The billing rows of OUR orders: the request named them, so another one is not ours to count. */
function faturamentoDosPedidos(
  entrada: EntradaAuditoriaMl,
  linhas: readonly MlBillingOrderDetail[],
): MlBillingOrderDetail[] {
  const pedidos = new Set(entrada.orderIds);
  return linhas.filter((p) => p.order_id === null || pedidos.has(String(p.order_id)));
}

export function construirTarifas(entrada: EntradaAuditoriaMl): TarifasAuditoriaDevolucao {
  if (!entrada.faturamento.ok) return semFaturamento(entrada.faturamento.motivo);

  const nossas = faturamentoDosPedidos(entrada, entrada.faturamento.valor);
  const contexto = indexarFaturamento(
    nossas.flatMap((p) =>
      p.details.map((d) => d.charge_info).filter((i): i is MlBillingChargeInfo => i !== null),
    ),
  );
  const cobertura = coberturaDevolucao(entrada);
  const notaKept = entrada.claims.some((c) => c.claim.resolution?.applied_coverage === true)
    ? NOTA_COBERTURA_ML_APLICADA
    : null;
  const unicoPedido = entrada.orderIds.length === 1 ? (entrada.orderIds[0] ?? null) : null;

  const itens: ValorAuditoriaDevolucao[] = [];
  const estornadas: ValorAuditoriaDevolucao[] = [];
  let linhas = 0;
  let retencoes = 0;
  let aguardandoEstorno = false;

  for (const pedido of nossas) {
    const orderId = pedido.order_id === null ? unicoPedido : String(pedido.order_id);
    for (const detalhe of pedido.details) {
      const info = detalhe.charge_info;
      if (info === null) continue;
      linhas += 1;
      const classe = classificarLinhaFaturamento(info, contexto);
      if (classe === CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao) {
        itens.push(
          valorDaLinha(info, FONTE_AUDITORIA_ML.billing, restanteCentavos(info, contexto)),
        );
      } else if (classe === CLASSE_LINHA_FATURAMENTO.tarifaVendaNaoEstornada) {
        const destino = destinoTarifaVenda(cobertura, orderId);
        if (destino === DESTINO_TARIFA_VENDA.item) {
          itens.push(
            valorDaLinha(
              info,
              FONTE_AUDITORIA_ML.vendaNaoEstornada,
              restanteCentavos(info, contexto),
              notaKept,
            ),
          );
        } else if (destino === DESTINO_TARIFA_VENDA.aguardar) {
          aguardandoEstorno = true;
        }
      } else if (classe === CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago) {
        retencoes += 1;
      } else if (
        classe === CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda ||
        classe === CLASSE_LINHA_FATURAMENTO.estornoDevolucao
      ) {
        estornadas.push(valorDaLinha(info, FONTE_AUDITORIA_ML.billing));
      }
    }
  }

  const base = {
    totalCentavos: 0,
    itens: itens.slice(0, MAX_ITENS),
    estornadas: estornadas.slice(0, MAX_ITENS),
    motivo: null,
  };
  // Waiting because a read failed is not Mercado Livre waiting: the code lets the shared
  // fold keep the charges an earlier check settled.
  const pendente: TarifasAuditoriaDevolucao = {
    ...base,
    veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente,
    motivo: motivoDaFalha(
      falhas([
        entrada.claimsCompletas,
        ...entrada.claims.flatMap((c) => [c.devolucao, c.custoDevolucao]),
      ]),
    ),
  };
  // A sale fee still un-cancelled while the return has not settled (or its
  // coverage is unreadable) may yet be given back — or kept. Concluding now
  // would freeze an incomplete list, so the audit stays `pendente` (with what
  // is known so far) and the sweep looks again.
  if (aguardandoEstorno) return pendente;
  // `cobradas` is FINAL in the shared fold, so it waits until nothing can still
  // post — whatever the items' fonte: an open claim, a return not closed or with
  // `retained` money, a failed read, a Mercado Pago return HOLD, or a quoted
  // return cost not billed yet. Concluding earlier would freeze an incomplete
  // list (a return charge posting later would never be recorded).
  const custoJaFaturado = itens.some((i) => i.fonte === FONTE_AUDITORIA_ML.billing);
  if (itens.length > 0 && (retencoes > 0 || retornoAindaEmAberto(entrada, custoJaFaturado))) {
    return pendente;
  }
  if (itens.length > 0) return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas };
  // No line at all for these orders yet: the billing has not posted — not "none".
  // A Mercado Pago hold for return shipping is money still undecided: it is not
  // a charge (never an item), but it is not "none" either.
  if (linhas === 0 || retencoes > 0 || retornoAindaEmAberto(entrada)) return pendente;
  return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma };
}

/* -------------------------------------------------------------------------- */
/*   The whole result                                                          */
/* -------------------------------------------------------------------------- */

function semRepetir(valores: Iterable<string>): string[] {
  return [...new Set(valores)].slice(0, MAX_REFERENCIAS);
}

/** Is Mercado Pago holding return money of these orders? Never an item, so read apart. */
function temRetencaoDeDevolucao(entrada: EntradaAuditoriaMl): boolean {
  if (!entrada.faturamento.ok) return false;
  return faturamentoDosPedidos(entrada, entrada.faturamento.valor).some((p) =>
    p.details.some(
      ({ charge_info: info }) =>
        info !== null &&
        classificarLinhaFaturamento(info) === CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago,
    ),
  );
}

/**
 * Does Mercado Livre show a return or a claim for this sale? See `temDevolucao` in the
 * shared contract. An impact already found is proof on its own. An empty claim list
 * proves something only when real orders were searched: not with no order id, nor with
 * ids the mirror does not confirm.
 */
function temDevolucaoNoMl(
  entrada: EntradaAuditoriaMl,
  achados: Pick<ResultadoConferenciaAuditoria, 'tarifas' | 'reputacao'>,
): boolean | null {
  if (
    entrada.claims.length > 0 ||
    achados.tarifas.itens.length > 0 ||
    temRetencaoDeDevolucao(entrada) ||
    achados.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.afetada
  ) {
    return true;
  }
  const buscou = entrada.orderIds.length > 0 && entrada.pedidosConfirmados;
  return buscou && entrada.claimsCompletas.ok ? false : null;
}

/**
 * The check's result. `totalCentavos` is left at 0 — the shared fold
 * (`aplicarConferenciaAuditoria`) sums `itens` itself, so there is one sum.
 */
export function construirResultadoAuditoriaMl(
  entrada: EntradaAuditoriaMl,
): ResultadoConferenciaAuditoria {
  const devolucoes = entrada.claims
    .map((c) => (c.devolucao.ok ? c.devolucao.valor?.id : null))
    .filter((id): id is number => id !== null && id !== undefined)
    .map(String);
  const tarifas = construirTarifas(entrada);
  const reputacao = construirReputacao(entrada);
  return {
    tarifas,
    reputacao,
    referencias: {
      claimIds: semRepetir(entrada.claims.map((c) => String(c.claim.id))),
      returnSns: semRepetir(devolucoes),
      orderIds: semRepetir(entrada.orderIds),
    },
    escopo: entrada.escopo,
    motivoIndisponivel: null,
    temDevolucao: temDevolucaoNoMl(entrada, { tarifas, reputacao }),
  };
}
