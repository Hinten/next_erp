/**
 * What a Simples Nacional filial (CRT 1, outside the regular IBS/CBS regime)
 * puts on an NF-e about IBS and CBS from 01/03/2027 — NT 2026.005 v1.01 §2.2 to
 * §2.4 and CGSN 140 arts. 59 and 60 (as changed by CGSN 196).
 *
 * The note STATES the share of the Simples that is IBS and CBS; it adds nothing
 * to the price. Per item: `cAtivSN`, `CST` + `cClassTrib`, and — when the CST is
 * a taxed one — `gTribSN` with the effective rate and value of each.
 *
 * **Pure and total** — no clock, no network, no Firestore: the Simples tab, the
 * emission and the tests all read the same verdict.
 *
 * ⚠️ Everything this module cannot calculate is REFUSED, never guessed: CRT 2/3,
 * Anexo II, a year without a split in this file, a CST whose Simples treatment
 * nobody has read yet. A wrong rate on an authorized note has no
 * later signal.
 */
import { roundReais } from '@delfrance/core/money';

import { cstClassTribStructurallyValid } from '../imposto/cclasstrib';
import { CRT, type Crt } from '../imposto/tribute';
import {
  FIN_NFE_OPERACAO,
  TIPO_NFE,
  TP_NF_CREDITO,
  TP_NF_DEBITO,
  type FinNFeOperacao,
  type TipoNFe,
  type TpNFCredito,
  type TpNFDebito,
} from '../operacao';
import { receitaBrutaDeComponentes } from './aliquota';
import { C_ATIV_SN, type CAtivSN } from './cAtivSN';
import { ANEXO_I } from './tabelas';

/** The share of the Simples that is CBS and IBS, as fractions. */
export interface PartilhaIbsCbs {
  readonly cbs: number;
  readonly ibs: number;
}

/**
 * Anexo I, bands 1 to 5, years 2027 and 2028 (CGSN 140 Anexo I as changed by
 * CGSN 196): CBS 15,33 %, IBS 0,17 % — the same in all five bands.
 *
 * ⚠️ **Band 6 is not here, and the effective rate cannot reveal it**: its range
 * (8,4 % to 11,0 %) overlaps those of bands 4 and 5. There CBS is 34,02 % and IBS
 * follows the 5th band's formula. What reveals it is the 12-month revenue, when
 * the monthly runner has stored one: `receitaAcimaDaFaixa5`.
 *
 * ⚠️ From 2029 the IBS share changes every year and stops being the same in
 * every band, so another year is `null` — refused — instead of the last known
 * split.
 */
export function partilhaIbsCbsAnexoI(ano: number): PartilhaIbsCbs | null {
  return ano === 2027 || ano === 2028 ? { cbs: 0.1533, ibs: 0.0017 } : null;
}

/**
 * The effective rates bands 1 to 5 of Anexo I can produce: from band 1's 4 % to
 * the top of band 5 (R$ 3.600.000 → 11,875 %). A rate outside it was mistyped or
 * belongs to another anexo.
 */
export const ALIQUOTA_EFETIVA_ANEXO_I = {
  min: ANEXO_I[0].nominal,
  max: ANEXO_I[4].nominal - ANEXO_I[4].deduzir / ANEXO_I[4].ate,
} as const;

/** Why the IBS/CBS of the Simples cannot go on this note. */
export const RECUSA_IBS_CBS_SIMPLES = {
  /** `nfeConfig.emitirReformaTributaria` is on too: it sends `gIBSCBS`, which CRT 1 must not. */
  reformaTributariaLigada: 'reformaTributariaLigada',
  semAliquota: 'semAliquota',
  aliquotaForaDoAnexoI: 'aliquotaForaDoAnexoI',
  anexoNaoSuportado: 'anexoNaoSuportado',
  anoSemPartilha: 'anoSemPartilha',
  /** The stored RBT12 is above band 5: band 6's CBS share is more than double. */
  receitaAcimaDaFaixa5: 'receitaAcimaDaFaixa5',
  /** The filial's own code must be a sale's: with 90, every sale would state no tax. */
  atividadeDaFilialNaoEhVenda: 'atividadeDaFilialNaoEhVenda',
} as const;
export type RecusaIbsCbsSimples =
  (typeof RECUSA_IBS_CBS_SIMPLES)[keyof typeof RECUSA_IBS_CBS_SIMPLES];

export const RECUSA_IBS_CBS_SIMPLES_LABELS: Record<RecusaIbsCbsSimples, string> = {
  reformaTributariaLigada:
    'desligue "Emitir Reforma Tributária (IBS/CBS/IS)" da filial: aquele grupo não vale para o Simples Nacional sem regime regular',
  semAliquota: 'informe a alíquota efetiva do Simples Nacional da filial',
  aliquotaForaDoAnexoI:
    'a alíquota efetiva informada não existe nas faixas 1 a 5 do Anexo I (4% a 11,875%)',
  anexoNaoSuportado: 'só o Anexo I (comércio) é calculado',
  anoSemPartilha: 'a partilha de IBS/CBS do Simples só está cadastrada para 2027 e 2028',
  receitaAcimaDaFaixa5:
    'a receita de 12 meses passou de R$ 3.600.000,00 (6ª faixa), onde a parte da CBS é outra e não é calculada: desligue o envio do IBS/CBS do Simples e fale com a contabilidade',
  atividadeDaFilialNaoEhVenda:
    'o código de atividade da filial precisa ser 01 ou 02; use o 90 só no cadastro de uma operação não tributável',
};

/**
 * The codes a filial may have as its default: the sales ones. 90 belongs to an
 * operação; as the default it would send every ordinary sale as not taxable.
 */
export const C_ATIV_SN_DA_FILIAL = [
  C_ATIV_SN.mercadoriaAnexoI,
  C_ATIV_SN.demaisBensSemIcmsAnexoI,
] as const satisfies readonly CAtivSN[];

/** The filial's settings this rule reads (a subset of `SimplesNacionalConfig`). */
export interface ConfigIbsCbsSimples {
  readonly enviarIbsCbsNaNfe: boolean;
  readonly cAtivSN: CAtivSN;
  readonly anexo: 'I' | 'II';
  /**
   * The rate a person informs — on purpose the ONLY one the note states. The
   * monthly runner's `aliquotaEfetiva` is left out: the PGDAS-D the accountant
   * files prevails over the note (CGSN 140 art. 38-A §2-A), and the runner only
   * sums the notas this ERP holds. It is there to check this one against.
   */
  readonly aliquotaDeclarada: number | null;
  /** The 12-month revenue the monthly runner stored; `null` = none computed yet. */
  readonly rbt12: number | null;
}

/** What every item of the note shares. */
export interface IbsCbsSimplesDaNota {
  /** The filial's activity code; an operação may override it. */
  readonly cAtivSNPadrao: CAtivSN;
  /** Percent, 4 decimals — exactly what the XML carries. */
  readonly pIBSSN: number;
  readonly pCBSSN: number;
}

export type ResultadoIbsCbsSimples =
  /** The switch is off: the XML is today's, byte for byte. */
  | { readonly tipo: 'desligado' }
  | { readonly tipo: 'recusado'; readonly motivos: readonly RecusaIbsCbsSimples[] }
  | { readonly tipo: 'ligado'; readonly nota: IbsCbsSimplesDaNota };

/** A fraction as a percent with the XML's 4 decimals (`TDec_0302a04`). */
function percentual4(fracao: number): number {
  return Number((fracao * 100).toFixed(4));
}

/**
 * The note-level verdict. `ano` is the year of emission in the emitente's legal
 * time; `config` is `null` when the filial has no Simples document yet.
 *
 * Every reason is reported, so the operator fixes them in one pass.
 */
export function resolverIbsCbsSimples(args: {
  readonly config: ConfigIbsCbsSimples | null;
  readonly emitirReformaTributaria: boolean;
  readonly ano: number;
}): ResultadoIbsCbsSimples {
  const { config, emitirReformaTributaria, ano } = args;
  if (config == null || !config.enviarIbsCbsNaNfe) return { tipo: 'desligado' };

  const motivos: RecusaIbsCbsSimples[] = [];
  if (emitirReformaTributaria) motivos.push(RECUSA_IBS_CBS_SIMPLES.reformaTributariaLigada);
  if (config.anexo !== 'I') motivos.push(RECUSA_IBS_CBS_SIMPLES.anexoNaoSuportado);
  const partilha = partilhaIbsCbsAnexoI(ano);
  if (partilha == null) motivos.push(RECUSA_IBS_CBS_SIMPLES.anoSemPartilha);
  const aliquota = config.aliquotaDeclarada;
  if (aliquota == null) {
    motivos.push(RECUSA_IBS_CBS_SIMPLES.semAliquota);
  } else if (!aliquotaCabeNoAnexoI(aliquota)) {
    motivos.push(RECUSA_IBS_CBS_SIMPLES.aliquotaForaDoAnexoI);
  }
  if (config.rbt12 != null && config.rbt12 > ANEXO_I[4].ate) {
    motivos.push(RECUSA_IBS_CBS_SIMPLES.receitaAcimaDaFaixa5);
  }
  if (!(C_ATIV_SN_DA_FILIAL as readonly CAtivSN[]).includes(config.cAtivSN)) {
    motivos.push(RECUSA_IBS_CBS_SIMPLES.atividadeDaFilialNaoEhVenda);
  }

  if (motivos.length > 0 || partilha == null || aliquota == null) {
    return { tipo: 'recusado', motivos };
  }
  return {
    tipo: 'ligado',
    nota: {
      cAtivSNPadrao: config.cAtivSN,
      pIBSSN: percentual4(aliquota * partilha.ibs),
      pCBSSN: percentual4(aliquota * partilha.cbs),
    },
  };
}

/** Whether a rate can come from bands 1 to 5 of Anexo I ({@link ALIQUOTA_EFETIVA_ANEXO_I}). */
export function aliquotaCabeNoAnexoI(aliquota: number): boolean {
  // The bounds are compared with the precision the operator can type (0,0001 %),
  // so 11,875 % itself is inside whatever its double looks like.
  const p = percentual4(aliquota);
  return (
    p >= percentual4(ALIQUOTA_EFETIVA_ANEXO_I.min) && p <= percentual4(ALIQUOTA_EFETIVA_ANEXO_I.max)
  );
}

/** Where the `<IBSCBS>` of a note's items comes from. */
export const MODO_IBS_CBS_SIMPLES = {
  /** Calculated here: a sale (finNFe 1) or a complementar (2). */
  calculado: 'calculado',
  /**
   * An entrada that is not a return: the filial supplies nothing, so it is no
   * revenue of the Simples (`sinalDe`) and must not state a rate. Only an
   * operação with code 90 can say what it is; without it the note is refused.
   */
  soComCodigo90: 'soComCodigo90',
  /** A copy of the referenced sale item's group (NT 2026.005 §2.4). */
  espelho: 'espelho',
  /** Must not be sent: a nota de ajuste (finNFe 3), NT 2025.002 — cStat 1307. */
  ausente: 'ausente',
  /** Another nota de crédito/débito: an IBS/CBS adjustment CRT 1 does not make here. */
  naoSuportado: 'naoSuportado',
} as const;
export type ModoIbsCbsSimples = (typeof MODO_IBS_CBS_SIMPLES)[keyof typeof MODO_IBS_CBS_SIMPLES];

/**
 * ⚠️ A return and a refused delivery are NOT calculated with the current rate:
 * their group mirrors the sale item they refer to, whatever month it is from.
 * Débito 09 is the same refusal issued by the buyer, so the nota it mirrors is
 * the SUPPLIER's, as on a purchase return.
 */
export function modoIbsCbsSimples(args: {
  readonly tpNF: TipoNFe;
  readonly finNFe: FinNFeOperacao;
  readonly tpNFCredito: TpNFCredito | null;
  readonly tpNFDebito: TpNFDebito | null;
}): ModoIbsCbsSimples {
  switch (args.finNFe) {
    case FIN_NFE_OPERACAO.normal:
    case FIN_NFE_OPERACAO.complementar:
      return args.tpNF === TIPO_NFE.saida
        ? MODO_IBS_CBS_SIMPLES.calculado
        : MODO_IBS_CBS_SIMPLES.soComCodigo90;
    case FIN_NFE_OPERACAO.devolucao:
      return MODO_IBS_CBS_SIMPLES.espelho;
    case FIN_NFE_OPERACAO.ajuste:
      return MODO_IBS_CBS_SIMPLES.ausente;
    case FIN_NFE_OPERACAO.credito:
      return args.tpNFCredito === TP_NF_CREDITO.retornoRecusaTotal ||
        args.tpNFCredito === TP_NF_CREDITO.retornoRecusaParcial
        ? MODO_IBS_CBS_SIMPLES.espelho
        : MODO_IBS_CBS_SIMPLES.naoSuportado;
    case FIN_NFE_OPERACAO.debito:
      return args.tpNFDebito === TP_NF_DEBITO.retornoRecusaParcial
        ? MODO_IBS_CBS_SIMPLES.espelho
        : MODO_IBS_CBS_SIMPLES.naoSuportado;
  }
}

/** Why ONE item cannot carry the IBS/CBS of the Simples. */
export const RECUSA_ITEM_IBS_CBS_SIMPLES = {
  crtNaoSuportado: 'crtNaoSuportado',
  atividadeNaoSuportada: 'atividadeNaoSuportada',
  classificacaoIncompleta: 'classificacaoIncompleta',
  cstNaoSuportado: 'cstNaoSuportado',
  naoTributavelComCstTributado: 'naoTributavelComCstTributado',
} as const;
export type RecusaItemIbsCbsSimples =
  (typeof RECUSA_ITEM_IBS_CBS_SIMPLES)[keyof typeof RECUSA_ITEM_IBS_CBS_SIMPLES];

export const RECUSA_ITEM_IBS_CBS_SIMPLES_LABELS: Record<RecusaItemIbsCbsSimples, string> = {
  crtNaoSuportado: 'o imposto do item não é CRT 1 (Simples Nacional)',
  atividadeNaoSuportada:
    'os códigos de atividade 03 e 04 (Zona Franca de Manaus, Anexo II) não são calculados',
  classificacaoIncompleta:
    'CST e cClassTrib do IBS/CBS precisam ser preenchidos juntos, e os 3 primeiros dígitos do cClassTrib iguais ao CST',
  cstNaoSuportado:
    'só os CST de IBS/CBS 000, 200, 400 e 410 são enviados por uma filial do Simples Nacional',
  naoTributavelComCstTributado:
    'o código de atividade 90 (não tributável) não combina com um CST tributado',
};

/** `gTribSN` of one item: percents (4 decimals) and values in reais. */
export interface GTribSNItem {
  readonly pIBSSN: number;
  readonly vIBSSN: number;
  readonly pCBSSN: number;
  readonly vCBSSN: number;
}

/** Everything one item states. */
export interface IbsCbsSimplesItem {
  readonly cAtivSN: CAtivSN;
  readonly CST: string;
  readonly cClassTrib: string;
  /** `null` = the CST is not a taxed one, and the group is not sent. */
  readonly gTribSN: GTribSNItem | null;
}

export type ResultadoItemIbsCbsSimples =
  | { readonly ok: true; readonly item: IbsCbsSimplesItem }
  | { readonly ok: false; readonly motivo: RecusaItemIbsCbsSimples };

/**
 * The CSTs this rule knows how to state, and whether `gTribSN` goes with them.
 *
 * An allow-list on purpose: the CST table's indicators say which groups the
 * REGULAR regime needs, and by them a suspended operation (550) looks exactly
 * like a full sale (000). Diferimento, suspensão, monofásica and the credit
 * adjustments are refused until somebody needs one and its rule is read.
 */
const CST_TRIBUTADO: Readonly<Record<string, boolean>> = {
  '000': true, // tributação integral
  '200': true, // alíquota reduzida — the Simples' own rate is not reduced by it
  '400': false, // isenção
  '410': false, // imunidade e não incidência
};

/** The activity codes calculated here — what an operação may choose. 03 and 04 are Anexo II. */
export const C_ATIV_SN_CALCULADOS = [
  C_ATIV_SN.mercadoriaAnexoI,
  C_ATIV_SN.demaisBensSemIcmsAnexoI,
  C_ATIV_SN.naoTributavel,
] as const satisfies readonly CAtivSN[];

/** `000001` — full taxation: every ordinary sale. */
const CLASSIFICACAO_TRIBUTADA = { CST: '000', cClassTrib: '000001' } as const;
/** `410999` — "operações não onerosas sem previsão de tributação". */
const CLASSIFICACAO_NAO_TRIBUTAVEL = { CST: '410', cClassTrib: '410999' } as const;

/**
 * The item verdict.
 *
 * - **Activity**: the operação's code when it has one, else the filial's.
 * - **Classification**: a CST + cClassTrib already saved on the item's resolved
 *   `configuracaoIBSCBS` wins; without one, `000`/`000001`, or `410`/`410999`
 *   for code 90.
 * - **Base**: the item's gross revenue (`receitaBrutaDeComponentes`). The NT
 *   defines none; this is what the Simples itself is charged on.
 * - **Values** come from the ROUNDED percent, the one the XML shows, so
 *   `v = base × p` can be checked by whoever reads the note.
 */
export function ibsCbsSimplesDoItem(args: {
  readonly nota: IbsCbsSimplesDaNota;
  readonly cAtivSNOperacao: CAtivSN | null;
  /** The CRT of the item's `configuracaoICMS`. */
  readonly crt: Crt | null;
  readonly classificacao: {
    readonly CST?: string | null;
    readonly cClassTrib?: string | null;
  } | null;
  readonly componentes: Parameters<typeof receitaBrutaDeComponentes>[0];
}): ResultadoItemIbsCbsSimples {
  const { nota, crt, componentes } = args;
  const cAtivSN = args.cAtivSNOperacao ?? nota.cAtivSNPadrao;
  const recusa = (motivo: RecusaItemIbsCbsSimples) => ({ ok: false, motivo }) as const;

  if (crt !== CRT.simplesNacional) return recusa(RECUSA_ITEM_IBS_CBS_SIMPLES.crtNaoSuportado);
  if (!(C_ATIV_SN_CALCULADOS as readonly CAtivSN[]).includes(cAtivSN)) {
    return recusa(RECUSA_ITEM_IBS_CBS_SIMPLES.atividadeNaoSuportada);
  }

  const naoTributavel = cAtivSN === C_ATIV_SN.naoTributavel;
  const salvo = {
    CST: args.classificacao?.CST?.trim() ?? '',
    cClassTrib: args.classificacao?.cClassTrib?.trim() ?? '',
  };
  const temSalvo = salvo.CST !== '' || salvo.cClassTrib !== '';
  if (temSalvo && !cstClassTribStructurallyValid(salvo.CST, salvo.cClassTrib)) {
    return recusa(RECUSA_ITEM_IBS_CBS_SIMPLES.classificacaoIncompleta);
  }
  const { CST, cClassTrib } = temSalvo
    ? salvo
    : naoTributavel
      ? CLASSIFICACAO_NAO_TRIBUTAVEL
      : CLASSIFICACAO_TRIBUTADA;

  const tributado = CST_TRIBUTADO[CST];
  if (tributado == null) return recusa(RECUSA_ITEM_IBS_CBS_SIMPLES.cstNaoSuportado);
  if (naoTributavel && tributado) {
    return recusa(RECUSA_ITEM_IBS_CBS_SIMPLES.naoTributavelComCstTributado);
  }

  if (!tributado) return { ok: true, item: { cAtivSN, CST, cClassTrib, gTribSN: null } };
  const base = receitaBrutaDeComponentes(componentes);
  return {
    ok: true,
    item: {
      cAtivSN,
      CST,
      cClassTrib,
      gTribSN: {
        pIBSSN: nota.pIBSSN,
        vIBSSN: roundReais((base * nota.pIBSSN) / 100),
        pCBSSN: nota.pCBSSN,
        vCBSSN: roundReais((base * nota.pCBSSN) / 100),
      },
    },
  };
}

/**
 * The group of a returned item: a copy of the sale item's (NT 2026.005 §2.4),
 * with the same codes and rates. The values follow the quantity — a full return
 * states exactly what the sale stated, freight share included.
 *
 * `null` when the quantity is not a part of the sale item's (zero, or more than
 * was sold): there is no item to be the mirror of.
 */
export function espelharIbsCbsSimples(
  origem: IbsCbsSimplesItem,
  quantidadeOrigem: number,
  quantidadeDevolvida: number,
): IbsCbsSimplesItem | null {
  if (!(quantidadeDevolvida > 0 && quantidadeDevolvida <= quantidadeOrigem)) return null;
  if (origem.gTribSN == null || quantidadeDevolvida === quantidadeOrigem) return origem;
  const parte = (valor: number) => roundReais((valor * quantidadeDevolvida) / quantidadeOrigem);
  return {
    ...origem,
    gTribSN: {
      ...origem.gTribSN,
      vIBSSN: parte(origem.gTribSN.vIBSSN),
      vCBSSN: parte(origem.gTribSN.vCBSSN),
    },
  };
}
