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
 * 5xx — none of them can reassure the operator.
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
 * - billing unreadable ⇒ `desconhecido` (`sem-permissao-faturamento` on 401/403,
 *   `erro-do-canal` otherwise);
 * - a return charge among the lines ⇒ `cobradas`, with the lines as `itens`;
 * - otherwise `pendente` while anything may still bill: an open claim, a return
 *   whose money is `retained`, a return-cost ML quotes but has not billed, a
 *   return or return-cost we could not read, a Mercado Pago return HOLD still
 *   on the orders, no claim, or NO billing line yet for the orders;
 * - otherwise `nenhuma`;
 * - credits for the sale fee or a return charge are listed in `estornadas`
 *   whatever the verdict.
 *
 * ⚠️ Mercado PAGO `shipping_return` / `reserve_for_bpp_shipping_return` are HOLDS
 * on the seller's balance, not charges — a line carrying either token is never a
 * fee, whatever its type says. But a hold is not "none" either: the return
 * shipping money is still undecided, so a hold with no return charge is
 * `pendente`, never `nenhuma`.
 *
 * ⚠️ None of the provider shapes behind this has been captured from a real MLB
 * response (plan step 0); every fixture in the tests is a mock.
 */
import { parseIsoToMicros } from '@delfrance/core/datetime';
import { centavosDeReais } from '@delfrance/core/money';
import {
  ML_AFFECTS_REPUTATION,
  ML_BILLING_DETAIL_TYPE,
  ML_RETURN_STATUS_MONEY,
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
  /** The ML order ids of the origin pedido (a pack has several). */
  orderIds: readonly string[];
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
  let motivo: string | null = null;

  // An incomplete claim set cannot vouch for "not affected": a claim we failed
  // to see may be the one that counts.
  if (veredito === VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada && !entrada.claimsCompletas.ok) {
    veredito = VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido;
    motivo = entrada.claimsCompletas.motivo;
  } else if (veredito === VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido) {
    motivo =
      porClaim.find((p) => p.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido)?.motivo ??
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
  }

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

/** What one billing line means for the audit. */
export const CLASSE_LINHA_FATURAMENTO = {
  /** A charge the return caused (return shipping, a return fee). Counted in `itens`. */
  cobrancaDevolucao: 'cobrancaDevolucao',
  /** A credit giving back the SALE fee. Listed in `estornadas`. */
  estornoTarifaVenda: 'estornoTarifaVenda',
  /** A credit reversing a return charge. Listed in `estornadas`. */
  estornoDevolucao: 'estornoDevolucao',
  /** A Mercado Pago HOLD token — never a fee, but it keeps the verdict `pendente`. */
  retencaoMercadoPago: 'retencaoMercadoPago',
  /** Anything else on the order (the sale fee itself, shipping at sale time …). Ignored. */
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
 * Lower-case and drop the accents, so "Devolução" and "DEVOLUCAO" read alike.
 * A CLASSIFICATION fold for the regexes below, never an equality between two
 * values.
 */
function dobrar(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * "Clearly return-related": ML's billing has no published sub-type list for
 * returns on MLB (plan step 0 — uncaptured), so the documented `detail_type`
 * (CHARGE / BONUS) decides the DIRECTION and the label or code decides the
 * SUBJECT. Deliberately narrow: `devolu…` / `devolv…` / `return…` and nothing
 * else — a broader net ("envio", "frete") would count the sale's own shipping fee
 * as a return charge.
 */
const RELACIONADA_A_DEVOLUCAO = /devolu|devolv|return/;
/** The sale fee itself ("Tarifa de venda", "sale fee", "comissão"). */
const TARIFA_DE_VENDA = /tarifa de venda|sale[ _]fee|comissao/;

function textosDaLinha(info: MlBillingChargeInfo): string {
  return dobrar(
    [info.transaction_detail, info.detail_sub_type].filter((t) => t !== null).join(' | '),
  );
}

/**
 * Classify ONE billing line. Exported for the near-miss tests: a return charge
 * and an unrelated charge on the same order must come out different.
 *
 * - a Mercado Pago hold token in either code ⇒ `retencaoMercadoPago`;
 * - `CHARGE` + return-related ⇒ `cobrancaDevolucao`;
 * - `BONUS` + return-related ⇒ `estornoDevolucao`; `BONUS` + sale fee ⇒
 *   `estornoTarifaVenda`;
 * - an UNKNOWN type is kept only when clearly return-related, as a charge
 *   (`cobrancaDevolucao`) — anything else is `naoRelacionada` and ignored.
 */
export function classificarLinhaFaturamento(info: MlBillingChargeInfo): ClasseLinhaFaturamento {
  const codigos = [info.detail_sub_type, info.detail_type, info.transaction_detail]
    .filter((c): c is string => c !== null)
    .map((c) => c.trim().toLowerCase());
  if (codigos.some((c) => RETENCOES_MERCADO_PAGO.has(c))) {
    return CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago;
  }

  const texto = textosDaLinha(info);
  const devolucao = RELACIONADA_A_DEVOLUCAO.test(texto);
  const tipo = info.detail_type?.trim().toUpperCase() ?? null;

  if (tipo === ML_BILLING_DETAIL_TYPE.bonus) {
    if (devolucao) return CLASSE_LINHA_FATURAMENTO.estornoDevolucao;
    if (TARIFA_DE_VENDA.test(texto)) return CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda;
    return CLASSE_LINHA_FATURAMENTO.naoRelacionada;
  }
  // CHARGE, or a type we do not know: only a clearly return-related line counts.
  return devolucao
    ? CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao
    : CLASSE_LINHA_FATURAMENTO.naoRelacionada;
}

/** A billing line as an audit item: the provider's own code and label, the amount in centavos. */
function valorDaLinha(info: MlBillingChargeInfo): ValorAuditoriaDevolucao {
  const codigo = info.detail_sub_type ?? info.detail_type ?? 'billing';
  return {
    codigo: cortar(codigo, MAX_CODIGO) || 'billing',
    descricao:
      info.transaction_detail === null ? null : cortar(info.transaction_detail, MAX_DESCRICAO),
    // ML signs some credits negative; the item carries the magnitude and the
    // list it sits in carries the direction. An unreadable amount stays a line
    // (0) — dropping it could turn a real charge into "nenhuma".
    valorCentavos: info.detail_amount === null ? 0 : Math.abs(centavosDeReais(info.detail_amount)),
    fonte: 'billing',
  };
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

/** Is something about the return still able to produce (or reverse) a charge? */
function retornoAindaEmAberto(entrada: EntradaAuditoriaMl): boolean {
  if (entrada.claims.length === 0 || !entrada.claimsCompletas.ok) return true;
  return entrada.claims.some((c) => {
    if (claimAberta(c.claim)) return true;
    if (!c.devolucao.ok) return true;
    if (c.devolucao.valor?.status_money === ML_RETURN_STATUS_MONEY.retained) return true;
    // A FAILED return-cost read (403/5xx/network/drifted body) is not "no cost
    // quoted" — only a 404 (`ok` with `null`) is. Same rule as `devolucao` above.
    if (!c.custoDevolucao.ok) return true;
    // ML quotes a return cost the billing has not shown (yet): not "nenhuma".
    const custo = c.custoDevolucao.valor?.amount;
    return custo !== null && custo !== undefined && custo > 0;
  });
}

export function construirTarifas(entrada: EntradaAuditoriaMl): TarifasAuditoriaDevolucao {
  if (!entrada.faturamento.ok) return semFaturamento(entrada.faturamento.motivo);

  const pedidos = new Set(entrada.orderIds);
  const itens: ValorAuditoriaDevolucao[] = [];
  const estornadas: ValorAuditoriaDevolucao[] = [];
  let linhas = 0;
  let retencoes = 0;

  for (const pedido of entrada.faturamento.valor) {
    // The request named our orders; a row for another one is not ours to count.
    if (pedido.order_id !== null && !pedidos.has(String(pedido.order_id))) continue;
    for (const detalhe of pedido.details) {
      const info = detalhe.charge_info;
      if (info === null) continue;
      linhas += 1;
      const classe = classificarLinhaFaturamento(info);
      if (classe === CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao) {
        itens.push(valorDaLinha(info));
      } else if (classe === CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago) {
        retencoes += 1;
      } else if (
        classe === CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda ||
        classe === CLASSE_LINHA_FATURAMENTO.estornoDevolucao
      ) {
        estornadas.push(valorDaLinha(info));
      }
    }
  }

  const base = {
    totalCentavos: 0,
    itens: itens.slice(0, MAX_ITENS),
    estornadas: estornadas.slice(0, MAX_ITENS),
    motivo: null,
  };
  if (itens.length > 0) return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas };
  // No line at all for these orders yet: the billing has not posted — not "none".
  // A Mercado Pago hold for return shipping is money still undecided: it is not
  // a charge (never an item), but it is not "none" either.
  if (linhas === 0 || retencoes > 0 || retornoAindaEmAberto(entrada)) {
    return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente };
  }
  return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma };
}

/* -------------------------------------------------------------------------- */
/*   The whole result                                                          */
/* -------------------------------------------------------------------------- */

function semRepetir(valores: Iterable<string>): string[] {
  return [...new Set(valores)].slice(0, MAX_REFERENCIAS);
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
  return {
    tarifas: construirTarifas(entrada),
    reputacao: construirReputacao(entrada),
    referencias: {
      claimIds: semRepetir(entrada.claims.map((c) => String(c.claim.id))),
      returnSns: semRepetir(devolucoes),
      orderIds: semRepetir(entrada.orderIds),
    },
    motivoIndisponivel: null,
  };
}
