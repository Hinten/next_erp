/**
 * Document-level NF-e rules of NT 2025.002 that SEFAZ would reject — decided
 * from primitives, so the SAME verdicts drive the pedido editor (non-blocking
 * warnings, apps/web), the operação form, and the emission pre-flight
 * (apps/nfe refuses a nota with a `bloqueia` violation before a número is
 * consumed).
 *
 * Pure and total: no clock, no network, no Firestore. Every verdict is DATA
 * (`ViolacaoDocumento`) with its SEFAZ cStat when there is one; the wording is
 * one shared pt-BR text per rule ({@link descreverViolacaoDocumento}). An input
 * the caller does not know (the editor has no emission date, no filial, no
 * resolved imposto) is `null` / absent, and every rule that needs it stays
 * silent rather than guessing.
 *
 * Coverage (#330):
 *  - Grupo VC — the item-level reference (`det/DFeReferenciado`), including
 *    the devolução's (VC02-14, #1683 — per item by this ERP's policy);
 *  - Grupo B — the finalidade crédito/débito (finNFe 5/6) and its tipo
 *    (B25-110/120, B25.1, B25.2), and the `NFref` a nota de crédito needs
 *    (B25-30/40/50/60/65, B25-100);
 *  - Grupo UB — the cClassTrib a tipo binds (UB14-60/70/80), and the amounts
 *    of the adjustment group that tipo puts on each item (UB106-40, UB112-30,
 *    UB113).
 * ⚠️ B25-30/40/50/60 also bind finNFe 2 (complementar). That is pre-RTC
 * behaviour this module deliberately does not take over: it covers the
 * crédito half only.
 *
 * ⚠️ The `VC…` ids below are NT 2025.002 v1.53's. v1.60 renumbered the group
 * (the `nfe` skill maps old to new), so go by the cStat; only 679 is cited by
 * its v1.60 id, VC02-40, which used to name 1193.
 *
 * Severity is deliberate:
 *  - `bloqueia` — SEFAZ rejects it, and this module can tell for sure (or it is
 *    our own policy, `cStat: null`);
 *  - `aviso` — SEFAZ may reject it, but this module cannot see everything the
 *    rule depends on (e.g. a Nota Fiscal Avulsa carries the SEFAZ CNPJ in its
 *    chave, the MOC's own exception to 1193/1194; 1194 judges only a referenced
 *    nota DE SAÍDA, and the chave does not say which), so refusing could turn
 *    away a valid nota. Warn, and let SEFAZ decide.
 */
import { normalizeDocumento } from '@delfrance/core/documents';

import { chaveAcessoValida, decomporChaveAcesso, type ChaveAcessoDecomposta } from '../chaveAcesso';
import { MUNICIPIOS_SUFRAMA_EMITENTE } from './ideRtc';
import {
  FIN_NFE_OPERACAO,
  TP_NF_CREDITO,
  TP_NF_DEBITO,
  type TpNFCredito,
  type TpNFDebito,
} from '../operacao';
import {
  CCLASSTRIB_DO_TP_NF_CREDITO,
  CCLASSTRIB_DO_TP_NF_DEBITO,
  COMPETENCIA_AAAA_MM,
  GRUPO_AJUSTE_RTC,
  cClassTribCompativelComTipo,
  grupoDeAjusteDoTipo,
  grupoExigeCompetencia,
  notaAjusteDispensaRtc,
  tpNFDebitoBloqueadoPelaSefaz,
  type TipoNotaAjuste,
} from './notaCreditoDebito';

export const SEVERIDADE_VIOLACAO = {
  bloqueia: 'bloqueia',
  aviso: 'aviso',
} as const;
export type SeveridadeViolacao = (typeof SEVERIDADE_VIOLACAO)[keyof typeof SEVERIDADE_VIOLACAO];

export const REGRA_DOCUMENTO = {
  // ── Grupo VC — item-level references ────────────────────────────────────
  /**
   * Policy: item references ride only with the Reforma Tributária on — except on a
   * devolução, where SEFAZ authorizes them without it (#1683) and this ERP always
   * uses them (`devolucaoSoReferenciaNoCabecalho`), and on a crédito 06 or débito
   * 09, which go out without it (`notaAjusteDispensaRtc`) and must carry them (1038).
   */
  refItemSemReformaTributaria: 'refItemSemReformaTributaria',
  /** The referenced chave is not a 44-character chave with a valid check digit. */
  refItemChaveInvalida: 'refItemChaveInvalida',
  /** `nItem` outside the XSD's 1–990. */
  refItemNItemInvalido: 'refItemNItemInvalido',
  /**
   * Policy — an item reference without the original item's `nItem`. It was SEFAZ's
   * 1048 (VC03-20) until NT 2025.002 v1.53 made `nItem` optional ("implementação
   * futura"). Kept blocking: the rule is announced, VC02-20 (announced too)
   * compares two nItem-less references by chave alone, and the origin's
   * authorized XML names the line (`referenciarItensDaDevolucao`).
   */
  refItemSemNItem: 'refItemSemNItem',
  /** 1039 (VC03-10) — débito 03 references whole notas: `nItem` is forbidden. */
  refItemNItemIndevido: 'refItemNItemIndevido',
  /** 1010 (VC02-05) — note-level `NFref` AND item-level references together. */
  refItemComRefNota: 'refItemComRefNota',
  /** 1042 (VC02-07) — a nota de crédito referencing by item. */
  refItemEmNotaDeCredito: 'refItemEmNotaDeCredito',
  /**
   * 1038 (VC02-10) — débito 03/04/09 or crédito 06 without any item reference.
   * SEFAZ applies it to 09 from 2027-04-26 (produção); refused here before that.
   */
  refItemAusente: 'refItemAusente',
  /** 1038 (VC02-10) — débito 03/04 or crédito 06: this item has none while others do (per item: uncertain). */
  refItemAusenteNoItem: 'refItemAusenteNoItem',
  /**
   * Policy — débito 09: this item has no reference while others do. It BLOCKS,
   * where the other tipos only warn, because nothing at SEFAZ would catch it:
   * 09 joins the 1038 rule only in the third stage of v1.60 (homologação
   * 2027-03-29, produção 2027-04-26), while the nota is due from 2027-01-01.
   */
  debitoRetornoItemSemReferencia: 'debitoRetornoItemSemReferencia',
  /**
   * 679 (VC02-40 of v1.60, produção 2026-12-14) — a saída referencing by item an
   * NFC-e (65) or a CF-e (59), except finNFe 2/4 and débito 03/04. The rule also
   * bars an NF-e printed as DANFE Simplificado Tipo 2 (`tpImp` 6), which no
   * chave tells: that one is left to SEFAZ.
   */
  refItemModeloInvalido: 'refItemModeloInvalido',
  /**
   * Policy — the same chave + nItem referenced twice. It was SEFAZ's 1072
   * (VC02-20) until NT 2025.002 v1.53 made that rule "implementação futura".
   * Kept blocking: one line of the origin is returned by one line, which is
   * also how `referenciarItensDaDevolucao` claims them.
   */
  refItemDuplicada: 'refItemDuplicada',
  /** 1130 (VC02-30) — items referencing more than one document. */
  refItemMaisDeUmaChave: 'refItemMaisDeUmaChave',
  /** 1193 (VC02-40) — devolução: items referencing notas of different emitentes (CNPJ root or CPF). */
  devolucaoEmitentesDiferentes: 'devolucaoEmitentesDiferentes',
  /**
   * 1194 (VC02-50) — devolução de saída: the emitente (CNPJ root or CPF) of a
   * referenced nota de saída is not the destinatário.
   */
  devolucaoEmitenteNaoEhDestinatario: 'devolucaoEmitenteNaoEhDestinatario',
  /** 321 (VC02-14) — a devolução referencing nothing: no item reference and no note-level `NFref`. */
  devolucaoSemReferenciaPorItem: 'devolucaoSemReferenciaPorItem',
  /**
   * Policy — a devolução referencing its origin by note-level `NFref` alone. SEFAZ
   * accepts that again since NT 2025.002 v1.53; this ERP references per item.
   */
  devolucaoSoReferenciaNoCabecalho: 'devolucaoSoReferenciaNoCabecalho',
  /** 321 (VC02-14) — a devolução item without a reference while others have one. */
  devolucaoItemSemReferencia: 'devolucaoItemSemReferencia',

  // ── Grupo B — finalidade crédito/débito and its tipo ────────────────────
  /** 1161 (B25-110) — a nota de crédito must be an entrada. */
  creditoNaoEhEntrada: 'creditoNaoEhEntrada',
  /** 1162 (B25-120) — a nota de débito must be a saída. */
  debitoNaoEhSaida: 'debitoNaoEhSaida',
  /** 1139 (B25.1-10) — `tpNFDebito` on a nota that is not de débito. */
  tpNFDebitoIndevido: 'tpNFDebitoIndevido',
  /** 1009 (B25.1-20) — a nota de débito without its `tpNFDebito`. */
  tpNFDebitoAusente: 'tpNFDebitoAusente',
  /**
   * 1289 (B25.1-30, NT 2025.002 v1.60) — débito 03 or 08, which SEFAZ blocks:
   * see `TP_NF_DEBITO_BLOQUEADOS`.
   */
  tpNFDebitoBloqueado: 'tpNFDebitoBloqueado',
  /** 1163 (B25.2-10) — `tpNFCredito` on a nota that is not de crédito. */
  tpNFCreditoIndevido: 'tpNFCreditoIndevido',
  /** 1164 (B25.2-20) — a nota de crédito without its `tpNFCredito`. */
  tpNFCreditoAusente: 'tpNFCreditoAusente',
  /** 1145 (B25.2-30) — crédito 02 (crédito presumido ZFM) only from 2029. */
  creditoZfmAntesDe2029: 'creditoZfmAntesDe2029',
  /** 1152 (B25.2-40) — crédito 03 (retorno) must be an entrada. */
  creditoRetornoNaoEhEntrada: 'creditoRetornoNaoEhEntrada',

  // ── Grupo B — the NFref of a nota de crédito ────────────────────────────
  /** 254 (B25-30) — crédito 01/03/04 without a referenced NF. */
  creditoSemNFref: 'creditoSemNFref',
  /** 255 (B25-40) — crédito 01/03/04 with more than one referenced NF. */
  creditoMaisDeUmaNFref: 'creditoMaisDeUmaNFref',
  /** 269 (B25-50) — crédito 03/04 referencing a nota of another emitente. */
  creditoNFrefOutroEmitente: 'creditoNFrefOutroEmitente',
  /** 678 (B25-60) — crédito 03/04 referencing a nota of another UF. */
  creditoNFrefOutraUF: 'creditoNFrefOutraUF',
  /** 1027 (B25-65) — crédito 02 must not reference a nota. */
  creditoNFrefIndevida: 'creditoNFrefIndevida',
  /** 1003 (B25-100) — a nota de crédito references only modelo 55 (65 too for crédito 03). */
  creditoNFrefModeloInvalido: 'creditoNFrefModeloInvalido',

  // ── Grupo UB — the cClassTrib a tipo binds ──────────────────────────────
  /** 1202 (UB14-60) — a cClassTrib only another tipo of nota may carry. */
  cClassTribIncompativelComTipoNota: 'cClassTribIncompativelComTipoNota',
  /** 1200 (UB14-70) — the tipo de débito binds another cClassTrib. */
  cClassTribIncompativelComDebito: 'cClassTribIncompativelComDebito',
  /** 1201 (UB14-80) — the tipo de crédito binds another cClassTrib. */
  cClassTribIncompativelComCredito: 'cClassTribIncompativelComCredito',

  // ── Policy — what this ERP emits of finNFe 5/6 ──────────────────────────
  /**
   * A nota de débito is an IBS/CBS document: the filial must emit the RTC — except
   * for débito 09, which keeps its ordinary groups (`notaAjusteDispensaRtc`).
   */
  notaAjusteSemReformaTributaria: 'notaAjusteSemReformaTributaria',
  /**
   * The same for a nota de crédito, except 03/04/06 (`notaAjusteDispensaRtc`).
   * Its own rule because its text names those three: the operator may only have
   * picked the wrong tipo.
   */
  notaCreditoSemReformaTributaria: 'notaCreditoSemReformaTributaria',
  /** Crédito 02 (ZFM) and 05 (sucessão): not emitted — see {@link tipoAindaNaoEmitido}. */
  notaAjusteTipoNaoSuportado: 'notaAjusteTipoNaoSuportado',
  /** Every item of a nota de crédito/débito carries IBS/CBS. */
  notaAjusteItemSemIbsCbs: 'notaAjusteItemSemIbsCbs',

  // ── The adjustment amounts (gTransfCred / gAjusteCompet / gEstornoCred) ──
  /** A tipo with an adjustment group, and an item without its amounts. */
  ajusteAusente: 'ajusteAusente',
  /** An amount that is not a finite, non-negative number. */
  ajusteValorInvalido: 'ajusteValorInvalido',
  /** 1129 (UB106-40) — gTransfCred with neither IBS nor CBS above zero. */
  ajusteTransfCredZerado: 'ajusteTransfCredZerado',
  /** 1171 (UB112-30) — gAjusteCompet with neither IBS nor CBS above zero. */
  ajusteCompetZerado: 'ajusteCompetZerado',
  /**
   * gAjusteCompet (UB113) or gTransfCred (UB106a, NT 2025.002 v1.60) without a
   * valid `competApur` (AAAA-MM) — see `grupoExigeCompetencia`.
   */
  ajusteCompetenciaInvalida: 'ajusteCompetenciaInvalida',
  /** UB106a / UB113 — `competApur` is "período atual ou retroativo", never a later month. */
  ajusteCompetenciaFutura: 'ajusteCompetenciaFutura',
  /** Amounts on an item of a nota whose tipo has no adjustment group: ignored. */
  ajusteIndevido: 'ajusteIndevido',

  // ── Grupo BC / C — pagamento antecipado and the emitente's SUFRAMA (#331) ─
  /** Policy: pagamento-antecipado references ride only with the Reforma Tributária on. */
  pagAntecipadoSemReformaTributaria: 'pagAntecipadoSemReformaTributaria',
  /** BC02: a referenced chave that is not an NF-e modelo 55 with a valid check digit. */
  pagAntecipadoChaveInvalida: 'pagAntecipadoChaveInvalida',
  /** BC01: at most 99 references (XSD `maxOccurs`). */
  pagAntecipadoExcesso: 'pagAntecipadoExcesso',
  /** 1185 (C22-10) — ISUFEmit from a municipality outside the ZFM / ALC. */
  isufEmitForaDaAreaIncentivada: 'isufEmitForaDaAreaIncentivada',
} as const;
export type RegraDocumento = (typeof REGRA_DOCUMENTO)[keyof typeof REGRA_DOCUMENTO];

const B = SEVERIDADE_VIOLACAO.bloqueia;

/** The fixed facts of each rule: SEFAZ's cStat (null = our own policy/shape), severity, text. */
export const REGRAS_DOCUMENTO = {
  refItemSemReformaTributaria: {
    cStat: null,
    severidade: B,
    texto:
      'A referência por item (DF-e referenciado) só é emitida com a Reforma Tributária ativa nesta filial.',
  },
  refItemChaveInvalida: {
    cStat: null,
    severidade: B,
    texto:
      'Chave de acesso referenciada inválida: 44 caracteres com dígito verificador correto (letras A-Z só nas posições 7 a 18).',
  },
  refItemNItemInvalido: {
    cStat: null,
    severidade: B,
    texto: 'O item da nota referenciada deve ser um número de 1 a 990.',
  },
  refItemSemNItem: {
    cStat: null,
    severidade: B,
    texto: 'Informe o número do item da nota referenciada (nItem).',
  },
  refItemNItemIndevido: {
    cStat: '1039',
    severidade: B,
    texto:
      'Na nota de débito de notas não processadas na apuração, referencie a nota inteira: não informe o item (nItem).',
  },
  refItemComRefNota: {
    cStat: '1010',
    severidade: B,
    texto:
      'A nota não pode referenciar documentos por nota (chaves referenciadas) e por item ao mesmo tempo.',
  },
  refItemEmNotaDeCredito: {
    cStat: '1042',
    severidade: B,
    texto: 'A nota de crédito referencia a nota original pelas chaves referenciadas, não por item.',
  },
  refItemAusente: {
    cStat: '1038',
    severidade: B,
    texto: 'Este tipo de nota exige a referência por item (DF-e referenciado) à nota de origem.',
  },
  refItemAusenteNoItem: {
    cStat: '1038',
    severidade: SEVERIDADE_VIOLACAO.aviso,
    texto: 'Este item está sem referência (DF-e referenciado) à nota de origem.',
  },
  debitoRetornoItemSemReferencia: {
    cStat: null,
    severidade: B,
    texto:
      'No retorno por recusa parcial, cada item recusado deve referenciar o item da nota do fornecedor.',
  },
  refItemModeloInvalido: {
    cStat: '679',
    severidade: B,
    texto:
      'O documento referenciado é uma NFC-e (modelo 65) ou um CF-e (modelo 59), que esta nota não pode referenciar.',
  },
  refItemDuplicada: {
    cStat: null,
    severidade: B,
    texto: 'O mesmo item de nota referenciada aparece em mais de um item.',
  },
  refItemMaisDeUmaChave: {
    cStat: '1130',
    severidade: B,
    texto: 'Os itens devem referenciar uma única nota.',
  },
  devolucaoEmitentesDiferentes: {
    cStat: '1193',
    severidade: SEVERIDADE_VIOLACAO.aviso,
    texto:
      'Na devolução, todas as notas referenciadas devem ser do mesmo emitente (mesma raiz de CNPJ, ou o mesmo CPF).',
  },
  devolucaoEmitenteNaoEhDestinatario: {
    cStat: '1194',
    severidade: SEVERIDADE_VIOLACAO.aviso,
    texto:
      'Na devolução de saída, se a nota referenciada for de saída, o emitente dela deve ser o destinatário desta nota (mesma raiz de CNPJ, ou o mesmo CPF).',
  },
  devolucaoSemReferenciaPorItem: {
    cStat: '321',
    severidade: B,
    texto:
      'Na devolução, cada item deve referenciar o item da nota de origem (aba Fiscal → Referência por item).',
  },
  devolucaoSoReferenciaNoCabecalho: {
    cStat: null,
    severidade: B,
    texto:
      'Na devolução, este sistema referencia cada item ao item da nota de origem (aba Fiscal → Referência por item), e não só a chave da nota.',
  },
  devolucaoItemSemReferencia: {
    cStat: '321',
    severidade: B,
    texto: 'Este item da devolução está sem a referência ao item da nota de origem.',
  },
  creditoNaoEhEntrada: {
    cStat: '1161',
    severidade: B,
    texto: 'A nota de crédito deve ser uma operação de entrada.',
  },
  debitoNaoEhSaida: {
    cStat: '1162',
    severidade: B,
    texto: 'A nota de débito deve ser uma operação de saída.',
  },
  tpNFDebitoIndevido: {
    cStat: '1139',
    severidade: B,
    texto: 'O tipo de nota de débito só se informa com a finalidade "Nota de débito".',
  },
  tpNFDebitoAusente: {
    cStat: '1009',
    severidade: B,
    texto: 'Informe o tipo da nota de débito.',
  },
  tpNFDebitoBloqueado: {
    cStat: '1289',
    severidade: B,
    texto:
      'A SEFAZ bloqueou este tipo de nota de débito (NT 2025.002 v1.60): os tipos 03 (débitos de notas não processadas na apuração) e 08 (desenquadramento do Simples Nacional) não podem ser emitidos.',
  },
  tpNFCreditoIndevido: {
    cStat: '1163',
    severidade: B,
    texto: 'O tipo de nota de crédito só se informa com a finalidade "Nota de crédito".',
  },
  tpNFCreditoAusente: {
    cStat: '1164',
    severidade: B,
    texto: 'Informe o tipo da nota de crédito.',
  },
  creditoZfmAntesDe2029: {
    cStat: '1145',
    severidade: B,
    texto: 'A nota de crédito presumido de IBS na ZFM só pode ser emitida a partir de 2029.',
  },
  creditoRetornoNaoEhEntrada: {
    cStat: '1152',
    severidade: B,
    texto: 'A nota de crédito de retorno deve ser uma operação de entrada.',
  },
  creditoSemNFref: {
    cStat: '254',
    severidade: B,
    texto: 'Este tipo de nota de crédito exige a chave da nota original (chaves referenciadas).',
  },
  creditoMaisDeUmaNFref: {
    cStat: '255',
    severidade: B,
    texto: 'Este tipo de nota de crédito referencia uma única nota.',
  },
  creditoNFrefOutroEmitente: {
    cStat: '269',
    severidade: B,
    texto: 'A nota referenciada deve ter sido emitida por esta mesma empresa (CNPJ).',
  },
  creditoNFrefOutraUF: {
    cStat: '678',
    severidade: B,
    texto: 'A nota referenciada deve ser da mesma UF do emitente.',
  },
  creditoNFrefIndevida: {
    cStat: '1027',
    severidade: B,
    texto: 'A nota de crédito presumido de IBS na ZFM não referencia outra nota.',
  },
  creditoNFrefModeloInvalido: {
    cStat: '1003',
    severidade: B,
    texto: 'A nota de crédito só referencia NF-e modelo 55 (e NFC-e modelo 65 no tipo "Retorno").',
  },
  cClassTribIncompativelComTipoNota: {
    cStat: '1202',
    severidade: B,
    texto:
      'A classificação tributária (cClassTrib) deste item é exclusiva de outro tipo de nota de crédito/débito.',
  },
  cClassTribIncompativelComDebito: {
    cStat: '1200',
    severidade: B,
    texto:
      'A classificação tributária (cClassTrib) deste item não é a exigida por este tipo de nota de débito.',
  },
  cClassTribIncompativelComCredito: {
    cStat: '1201',
    severidade: B,
    texto:
      'A classificação tributária (cClassTrib) deste item não é a exigida por este tipo de nota de crédito.',
  },
  notaAjusteSemReformaTributaria: {
    cStat: null,
    severidade: B,
    texto:
      'Nota de crédito/débito só é emitida com a Reforma Tributária (IBS/CBS) ativa nesta filial.',
  },
  notaCreditoSemReformaTributaria: {
    cStat: null,
    severidade: B,
    texto:
      'Com a Reforma Tributária (IBS/CBS) desligada nesta filial, só são emitidas notas de crédito dos tipos 03, 04 e 06.',
  },
  notaAjusteTipoNaoSuportado: {
    cStat: null,
    severidade: B,
    texto: 'Este tipo de nota de crédito ainda não é emitido pelo ERP.',
  },
  notaAjusteItemSemIbsCbs: {
    cStat: null,
    severidade: B,
    texto:
      'Todo item de nota de crédito/débito precisa da configuração de IBS/CBS (CST e cClassTrib).',
  },
  ajusteAusente: {
    cStat: null,
    severidade: B,
    texto: 'Informe os valores de IBS e CBS do ajuste deste item (aba Fiscal).',
  },
  ajusteValorInvalido: {
    cStat: null,
    severidade: B,
    texto: 'Os valores de IBS e CBS do ajuste devem ser iguais ou maiores que zero.',
  },
  ajusteTransfCredZerado: {
    cStat: '1129',
    severidade: B,
    texto: 'Na transferência de crédito, o valor do IBS ou da CBS deve ser maior que zero.',
  },
  ajusteCompetZerado: {
    cStat: '1171',
    severidade: B,
    texto: 'No ajuste de competência, o valor do IBS ou da CBS deve ser maior que zero.',
  },
  ajusteCompetenciaInvalida: {
    cStat: null,
    severidade: B,
    texto: 'Informe a competência do ajuste no formato AAAA-MM (ex.: 2026-09).',
  },
  ajusteCompetenciaFutura: {
    cStat: null,
    severidade: B,
    texto: 'A competência do ajuste deve ser o mês da emissão ou um mês anterior.',
  },
  ajusteIndevido: {
    cStat: null,
    severidade: SEVERIDADE_VIOLACAO.aviso,
    texto:
      'Este item tem valores de ajuste de IBS/CBS, mas o tipo desta nota não os usa — serão ignorados.',
  },
  pagAntecipadoSemReformaTributaria: {
    cStat: null,
    severidade: B,
    texto:
      'As NF-e de pagamento antecipado só são referenciadas com a Reforma Tributária ativa nesta filial.',
  },
  pagAntecipadoChaveInvalida: {
    cStat: null,
    severidade: B,
    texto:
      'Chave de NF-e de pagamento antecipado inválida: deve ser uma NF-e modelo 55 com dígito verificador correto.',
  },
  pagAntecipadoExcesso: {
    cStat: null,
    severidade: B,
    texto: 'Uma nota referencia no máximo 99 NF-e de pagamento antecipado.',
  },
  isufEmitForaDaAreaIncentivada: {
    cStat: '1185',
    severidade: B,
    texto:
      'A inscrição SUFRAMA do emitente só vale em município da Zona Franca de Manaus ou de Área de Livre Comércio.',
  },
} as const satisfies Record<
  RegraDocumento,
  { readonly cStat: string | null; readonly severidade: SeveridadeViolacao; readonly texto: string }
>;

export interface DfeReferenciadoEntrada {
  readonly chaveAcesso: string;
  readonly nItem: number | null;
}

export interface ItemRegrasDocumento {
  /** The det's own `nItem` in the nota being built (1-based). */
  readonly nItem: number;
  readonly dfeReferenciado: DfeReferenciadoEntrada | null;
  /**
   * The item's IBS/CBS `cClassTrib`: `null` = the item carries no IBS/CBS
   * configuration; ABSENT = not known here (the editor, before the imposto
   * cascade resolves it) — every rule that needs it stays silent.
   */
  readonly cClassTrib?: string | null;
  /**
   * The item's adjustment amounts (`itens[*].ajusteRtc`): `null` = none
   * entered; ABSENT = not known here — the rules that need them stay silent.
   */
  readonly ajusteRtc?: AjusteRtcEntrada | null;
}

export interface AjusteRtcEntrada {
  readonly vIBS: number;
  readonly vCBS: number;
  readonly competApur: string | null;
}

/** The operação-level facts (`ide`) of a nota — also all the operação form knows. */
export interface EntradaRegrasOperacao {
  /** `ide.finNFe` (1 normal … 4 devolução, 5 crédito, 6 débito). */
  readonly finNFe: number;
  /** `ide.tpNF`: '1' saída, '0' entrada. */
  readonly tpNF: '0' | '1';
  readonly tpNFDebito: TpNFDebito | null;
  readonly tpNFCredito: TpNFCredito | null;
  /** Year of `dhEmi` in the emitente's time zone; `null` when unknown (the forms). */
  readonly anoEmissao: number | null;
}

export interface EntradaRegrasDocumento extends EntradaRegrasOperacao {
  /** `nfeConfig.emitirReformaTributaria` of the emitting filial. */
  readonly emitRtc: boolean;
  /** Note-level references (`NFref`), non-empty entries only. */
  readonly chNFeReferenciadas: readonly string[];
  /** The destinatário's CPF/CNPJ, any punctuation (null when unknown). */
  readonly destinatarioDocumento: string | null;
  /** The emitente's CNPJ, any punctuation (null when unknown). */
  readonly emitenteDocumento: string | null;
  /** The emitente's UF as its 2-digit IBGE code (`ide.cUF`), null when unknown. */
  readonly emitenteCUF: string | null;
  /** Month (1–12) of `dhEmi` in the emitente's time zone; `null` when unknown. */
  readonly mesEmissao: number | null;
  /** `ide/gPagAntecipado/refNFe` — the NF-e de pagamento antecipado this nota settles. */
  readonly chNFePagamentoAntecipado: readonly string[];
  /** The emitente's SUFRAMA inscription (`emit/ISUFEmit`), null when it has none. */
  readonly emitenteISUF: string | null;
  /** The emitente's municipality (IBGE, 7 digits), null when unknown. */
  readonly emitenteCMun: string | null;
  readonly itens: readonly ItemRegrasDocumento[];
}

export interface ViolacaoDocumento {
  readonly regra: RegraDocumento;
  readonly cStat: string | null;
  readonly severidade: SeveridadeViolacao;
  /** The offending det (1-based), or null for a document-level violation. */
  readonly nItem: number | null;
}

function violacao(regra: RegraDocumento, nItem: number | null): ViolacaoDocumento {
  const { cStat, severidade } = REGRAS_DOCUMENTO[regra];
  return { regra, cStat, severidade, nItem };
}

/** A chave's emitente field is 14 characters; a CPF sits in it left-padded with zeros. */
function documentoNaChave(documento: string | null): string | null {
  const d = normalizeDocumento(documento ?? '');
  return d.length > 0 ? d.padStart(14, '0') : null;
}

/**
 * VC02-40/50 compare "CNPJ Base ou CPF" (NT 2025.002 v1.53; v1.51 compared the
 * whole "CNPJ/CPF"): a CNPJ by its 8-character root, the company every filial
 * shares, and a CPF whole. The chave's 14-character field does not say which it
 * holds; its série does — NT 2018.001: séries 910–969 are a CPF emitente, the
 * CPF left-padded with three zeros. So a CPF is never folded onto the root its
 * padded field happens to start with.
 */
function emitenteDaChave(p: ChaveAcessoDecomposta): string {
  const serie = Number(p.serie);
  return serie >= 910 && serie <= 969
    ? `cpf:${p.cnpjCpfEmitente.slice(3)}`
    : `cnpj:${p.cnpjCpfEmitente.slice(0, 8)}`;
}

/** The destinatário on {@link emitenteDaChave}'s terms; any other length is unknown (silent). */
function destinatarioComoEmitente(documento: string | null): string | null {
  const d = normalizeDocumento(documento ?? '');
  if (d.length === 11) return `cpf:${d}`;
  if (d.length === 14) return `cnpj:${d.slice(0, 8)}`;
  return null;
}

/**
 * Grupo B rules an operação alone decides (B25-110/120, B25.1, B25.2) — what
 * the operação form checks, and the first thing {@link violacoesDoDocumento}
 * checks.
 */
export function violacoesDaOperacao(e: EntradaRegrasOperacao): ViolacaoDocumento[] {
  const out: ViolacaoDocumento[] = [];
  const credito = e.finNFe === FIN_NFE_OPERACAO.credito;
  const debito = e.finNFe === FIN_NFE_OPERACAO.debito;
  if (credito && e.tpNF !== '0') out.push(violacao(REGRA_DOCUMENTO.creditoNaoEhEntrada, null));
  if (debito && e.tpNF !== '1') out.push(violacao(REGRA_DOCUMENTO.debitoNaoEhSaida, null));
  if (e.tpNFDebito != null && !debito) {
    out.push(violacao(REGRA_DOCUMENTO.tpNFDebitoIndevido, null));
  }
  if (debito && e.tpNFDebito == null) out.push(violacao(REGRA_DOCUMENTO.tpNFDebitoAusente, null));
  if (debito && tpNFDebitoBloqueadoPelaSefaz(e.tpNFDebito)) {
    out.push(violacao(REGRA_DOCUMENTO.tpNFDebitoBloqueado, null));
  }
  if (e.tpNFCredito != null && !credito) {
    out.push(violacao(REGRA_DOCUMENTO.tpNFCreditoIndevido, null));
  }
  if (credito && e.tpNFCredito == null) {
    out.push(violacao(REGRA_DOCUMENTO.tpNFCreditoAusente, null));
  }
  if (
    e.tpNFCredito === TP_NF_CREDITO.creditoPresumidoZfm &&
    e.anoEmissao != null &&
    e.anoEmissao < 2029
  ) {
    out.push(violacao(REGRA_DOCUMENTO.creditoZfmAntesDe2029, null));
  }
  if (e.tpNFCredito === TP_NF_CREDITO.retornoRecusaTotal && e.tpNF !== '0') {
    out.push(violacao(REGRA_DOCUMENTO.creditoRetornoNaoEhEntrada, null));
  }
  return out;
}

/** Every rule this module knows, evaluated over one prospective nota. */
export function violacoesDoDocumento(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  return [
    ...violacoesDaOperacao(e),
    ...violacoesDaNotaDeAjuste(e),
    ...violacoesDoCClassTrib(e),
    ...violacoesDaNFrefDoCredito(e),
    ...violacoesDaReferenciaDaDevolucao(e),
    ...violacoesDaReferenciaPorItem(e),
    ...violacoesDoPagamentoAntecipado(e),
    ...violacoesDoIsufEmit(e),
  ];
}

/**
 * The two tipos this ERP does not emit, each for a reason in the NT itself
 * (v1.40, and both unchanged in v1.51 — B25.2-30, UB106-30 and the CST 800
 * indicator read the same):
 *  - crédito 02 (crédito presumido de IBS na ZFM) cannot be emitted before
 *    2029 (1145), and needs the item-level `prod/tpCredPresIBSZFM` (I05k) this
 *    ERP does not model;
 *  - crédito 05 (sucessão) binds 800001, whose CST 800 REQUIRES `gTransfCred`
 *    (1132), while UB106-30 accepts `gTransfCred` only on a nota de DÉBITO
 *    (1133). No item can satisfy both.
 */
export function tipoAindaNaoEmitido(t: TipoNotaAjuste): boolean {
  return (
    t.finNFe === FIN_NFE_OPERACAO.credito &&
    (t.tpNFCredito === TP_NF_CREDITO.creditoPresumidoZfm ||
      t.tpNFCredito === TP_NF_CREDITO.transferenciaCreditoSucessao)
  );
}

/** Policy: what this ERP emits of a nota de crédito/débito (finNFe 5/6). */
function violacoesDaNotaDeAjuste(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  const grupo = grupoDeAjusteDoTipo(e);
  if (e.finNFe !== FIN_NFE_OPERACAO.credito && e.finNFe !== FIN_NFE_OPERACAO.debito) {
    return violacoesDeAjusteIndevido(e);
  }
  const out: ViolacaoDocumento[] = [];
  if (!e.emitRtc && !notaAjusteDispensaRtc(e)) {
    const regra =
      e.finNFe === FIN_NFE_OPERACAO.credito
        ? REGRA_DOCUMENTO.notaCreditoSemReformaTributaria
        : REGRA_DOCUMENTO.notaAjusteSemReformaTributaria;
    out.push(violacao(regra, null));
  }
  if (tipoAindaNaoEmitido(e)) {
    out.push(violacao(REGRA_DOCUMENTO.notaAjusteTipoNaoSuportado, null));
    return out;
  }
  // B25.1-30 (1289) is violacoesDaOperacao's; the amounts of a tipo SEFAZ
  // refuses outright are moot, so they raise nothing of their own.
  if (e.finNFe === FIN_NFE_OPERACAO.debito && tpNFDebitoBloqueadoPelaSefaz(e.tpNFDebito)) {
    return out;
  }
  if (grupo == null) {
    // An ordinary gIBSCBS item: its classification comes from its own config.
    if (e.emitRtc) {
      for (const item of e.itens) {
        if (item.cClassTrib === null) {
          out.push(violacao(REGRA_DOCUMENTO.notaAjusteItemSemIbsCbs, item.nItem));
        }
      }
    }
    return [...out, ...violacoesDeAjusteIndevido(e)];
  }
  // An adjustment item: the tipo supplies CST + cClassTrib, the item the amounts.
  for (const item of e.itens) {
    const a = item.ajusteRtc;
    if (a === undefined) continue;
    if (a === null) {
      out.push(violacao(REGRA_DOCUMENTO.ajusteAusente, item.nItem));
      continue;
    }
    if (!valorValido(a.vIBS) || !valorValido(a.vCBS)) {
      out.push(violacao(REGRA_DOCUMENTO.ajusteValorInvalido, item.nItem));
      continue;
    }
    const algumPositivo = a.vIBS > 0 || a.vCBS > 0;
    if (grupo === GRUPO_AJUSTE_RTC.transfCred && !algumPositivo) {
      out.push(violacao(REGRA_DOCUMENTO.ajusteTransfCredZerado, item.nItem));
    }
    if (grupo === GRUPO_AJUSTE_RTC.ajusteCompet && !algumPositivo) {
      out.push(violacao(REGRA_DOCUMENTO.ajusteCompetZerado, item.nItem));
    }
    if (grupoExigeCompetencia(grupo)) {
      if (a.competApur == null || !COMPETENCIA_AAAA_MM.test(a.competApur)) {
        out.push(violacao(REGRA_DOCUMENTO.ajusteCompetenciaInvalida, item.nItem));
      } else if (competenciaPosterior(a.competApur, e.anoEmissao, e.mesEmissao)) {
        out.push(violacao(REGRA_DOCUMENTO.ajusteCompetenciaFutura, item.nItem));
      }
    }
    // gEstornoCred: 1174's "IBS or CBS above zero" does not apply to débito 07,
    // the only tipo that carries it (UB116-30's own exception).
  }
  return out;
}

/** Amounts on the items of a nota whose tipo carries no adjustment group. */
function violacoesDeAjusteIndevido(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  return e.itens
    .filter((item) => item.ajusteRtc != null)
    .map((item) => violacao(REGRA_DOCUMENTO.ajusteIndevido, item.nItem));
}

function valorValido(v: number): boolean {
  return Number.isFinite(v) && v >= 0;
}

/** `AAAA-MM` strictly after the emission month; `false` when the month is unknown. */
function competenciaPosterior(competApur: string, ano: number | null, mes: number | null): boolean {
  if (ano == null || mes == null) return false;
  const [a, m] = competApur.split('-').map(Number) as [number, number];
  return a > ano || (a === ano && m > mes);
}

/** UB14-60/70/80 — only with the IBS/CBS group on the wire, i.e. the RTC on. */
function violacoesDoCClassTrib(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  if (!e.emitRtc) return [];
  const out: ViolacaoDocumento[] = [];
  const exigidoDebito = e.tpNFDebito != null ? CCLASSTRIB_DO_TP_NF_DEBITO[e.tpNFDebito] : undefined;
  const exigidoCredito =
    e.tpNFCredito != null ? CCLASSTRIB_DO_TP_NF_CREDITO[e.tpNFCredito] : undefined;
  for (const item of e.itens) {
    const c = item.cClassTrib;
    if (typeof c !== 'string') continue;
    if (!cClassTribCompativelComTipo(c, e)) {
      out.push(violacao(REGRA_DOCUMENTO.cClassTribIncompativelComTipoNota, item.nItem));
    }
    if (exigidoDebito !== undefined && c !== exigidoDebito) {
      out.push(violacao(REGRA_DOCUMENTO.cClassTribIncompativelComDebito, item.nItem));
    }
    if (exigidoCredito !== undefined && c !== exigidoCredito) {
      out.push(violacao(REGRA_DOCUMENTO.cClassTribIncompativelComCredito, item.nItem));
    }
  }
  return out;
}

/** B25-30/40/50/60/65 and B25-100 — the note-level `NFref` of a nota de crédito. */
function violacoesDaNFrefDoCredito(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  if (e.finNFe !== FIN_NFE_OPERACAO.credito) return [];
  const out: ViolacaoDocumento[] = [];
  const tp = e.tpNFCredito;
  const refs = e.chNFeReferenciadas;
  const retornoOuReducao =
    tp === TP_NF_CREDITO.retornoRecusaTotal || tp === TP_NF_CREDITO.reducaoValores;
  if (tp === TP_NF_CREDITO.multaJuros || retornoOuReducao) {
    if (refs.length === 0) out.push(violacao(REGRA_DOCUMENTO.creditoSemNFref, null));
    if (refs.length > 1) out.push(violacao(REGRA_DOCUMENTO.creditoMaisDeUmaNFref, null));
  }
  if (tp === TP_NF_CREDITO.creditoPresumidoZfm && refs.length > 0) {
    out.push(violacao(REGRA_DOCUMENTO.creditoNFrefIndevida, null));
  }

  // The chave-derived rules read only chaves that decompose (valid DV): a
  // malformed one is `ide`'s to refuse, and guessing its fields would invent
  // a second violation out of the first.
  const partes = refs.map(decomporChaveAcesso).filter((p) => p != null);
  const modelosAceitos = tp === TP_NF_CREDITO.retornoRecusaTotal ? ['55', '65'] : ['55'];
  if (partes.some((p) => !modelosAceitos.includes(p.mod))) {
    out.push(violacao(REGRA_DOCUMENTO.creditoNFrefModeloInvalido, null));
  }
  if (retornoOuReducao) {
    const emitente = documentoNaChave(e.emitenteDocumento);
    if (emitente != null && partes.some((p) => p.cnpjCpfEmitente !== emitente)) {
      out.push(violacao(REGRA_DOCUMENTO.creditoNFrefOutroEmitente, null));
    }
    if (e.emitenteCUF != null && partes.some((p) => p.cUF !== e.emitenteCUF)) {
      out.push(violacao(REGRA_DOCUMENTO.creditoNFrefOutraUF, null));
    }
  }
  return out;
}

/**
 * A devolução references its origin PER ITEM (`det/DFeReferenciado`) — this
 * ERP's policy, partly SEFAZ's rule. With every item referenced and an `NFref`
 * beside them, it is 1010's to refuse (VC02-05), so this needs no rule of its own.
 *
 * VC02-14 (cStat 321) since NT 2025.002 v1.53 (Portal NF-e 30/10/2026, produção
 * 16/11/2026): the chave goes in the header (`refNFe`, one occurrence — B25-40)
 * OR per item, and 321 refuses a devolução carrying NEITHER. v1.40–v1.52 forbade
 * `refNFe` outright, which is what #1683 measured (SEFAZ-SP homologação, run
 * 37629331453, 2026-10-07: `NFref` alone → 321 with and without the RTC, one line
 * of two referenced → 321 `[nItem: 2]`); SEFAZ-SP homologação has authorized
 * `NFref` alone since 2026-11-16 (#2256). So:
 *  - nothing referenced → 321, SEFAZ's verdict;
 *  - `NFref` alone → `devolucaoSoReferenciaNoCabecalho`, OUR policy (cStat null):
 *    SEFAZ would authorize it, this ERP still references per item;
 *  - some items referenced, others not → 321 per item, as measured.
 *
 * ⚠️ NOT gated on the Reforma Tributária, and NOT a warning — the same run
 * authorized (100) a devolução without the RTC that referenced by item, which
 * is why `refItemSemReformaTributaria` exempts finNFe 4.
 */
function violacoesDaReferenciaDaDevolucao(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  if (e.finNFe !== FIN_NFE_OPERACAO.devolucao) return [];
  const semRef = e.itens.filter((item) => item.dfeReferenciado == null);
  if (semRef.length === 0) return [];
  if (semRef.length === e.itens.length) {
    const regra =
      e.chNFeReferenciadas.length > 0
        ? REGRA_DOCUMENTO.devolucaoSoReferenciaNoCabecalho
        : REGRA_DOCUMENTO.devolucaoSemReferenciaPorItem;
    return [violacao(regra, null)];
  }
  return semRef.map((item) => violacao(REGRA_DOCUMENTO.devolucaoItemSemReferencia, item.nItem));
}

/** Grupo VC — the item-level reference (`det/DFeReferenciado`). */
function violacoesDaReferenciaPorItem(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  const out: ViolacaoDocumento[] = [];
  const comRef = e.itens.filter(
    (i): i is ItemRegrasDocumento & { dfeReferenciado: DfeReferenciadoEntrada } =>
      i.dfeReferenciado != null,
  );
  // VC02-10 is keyed on the tipo fields alone (a finNFe mismatch is B25.1/B25.2's).
  const debitoNaoProcessado = e.tpNFDebito === TP_NF_DEBITO.debitoNotaNaoProcessada;
  const creditoRetornoParcial = e.tpNFCredito === TP_NF_CREDITO.retornoRecusaParcial;
  const debitoRetornoParcial = e.tpNFDebito === TP_NF_DEBITO.retornoRecusaParcial;
  const debitoMultaJuros = e.tpNFDebito === TP_NF_DEBITO.multaJuros;
  if (debitoNaoProcessado || debitoMultaJuros || debitoRetornoParcial || creditoRetornoParcial) {
    if (comRef.length === 0) {
      out.push(violacao(REGRA_DOCUMENTO.refItemAusente, null));
    } else {
      // Whether SEFAZ judges VC02-10 per item or per nota the NT does not say,
      // so an item left out of a partly-referenced nota is only a warning —
      // except on débito 09, which SEFAZ does not judge yet (see the rule).
      const regra = debitoRetornoParcial
        ? REGRA_DOCUMENTO.debitoRetornoItemSemReferencia
        : REGRA_DOCUMENTO.refItemAusenteNoItem;
      for (const item of e.itens) {
        if (item.dfeReferenciado == null) out.push(violacao(regra, item.nItem));
      }
    }
  }
  if (comRef.length === 0) return out;

  // A devolução is exempt: SEFAZ authorizes its item references without the RTC,
  // and this ERP references every devolução per item (see
  // `violacoesDaReferenciaDaDevolucao`). So is a nota that goes out without the
  // RTC: crédito 06 and débito 09 MUST reference their items (1038), and crédito
  // 03/04 have their own 1042.
  const devolucao = e.finNFe === FIN_NFE_OPERACAO.devolucao;
  if (!e.emitRtc && !devolucao && !notaAjusteDispensaRtc(e)) {
    out.push(violacao(REGRA_DOCUMENTO.refItemSemReformaTributaria, null));
  }
  if (e.chNFeReferenciadas.length > 0) out.push(violacao(REGRA_DOCUMENTO.refItemComRefNota, null));
  // VC02-07 — except crédito 06, which references the returned items (VC02-10).
  if (e.finNFe === FIN_NFE_OPERACAO.credito && !creditoRetornoParcial) {
    out.push(violacao(REGRA_DOCUMENTO.refItemEmNotaDeCredito, null));
  }

  // VC02-40 (v1.60): which notas may not reference an NFC-e / CF-e by item.
  const recusaModelo65e59 =
    e.tpNF === '1' &&
    !devolucao &&
    e.finNFe !== FIN_NFE_OPERACAO.complementar &&
    !debitoNaoProcessado &&
    !debitoMultaJuros;

  const vistos = new Set<string>();
  const chavesValidas = new Set<string>();
  for (const item of comRef) {
    const { chaveAcesso, nItem } = item.dfeReferenciado;
    const chaveOk = chaveAcessoValida(chaveAcesso);
    if (!chaveOk) out.push(violacao(REGRA_DOCUMENTO.refItemChaveInvalida, item.nItem));
    else chavesValidas.add(chaveAcesso);
    if (chaveOk && recusaModelo65e59) {
      const mod = decomporChaveAcesso(chaveAcesso)?.mod;
      if (mod === '65' || mod === '59') {
        out.push(violacao(REGRA_DOCUMENTO.refItemModeloInvalido, item.nItem));
      }
    }

    if (debitoNaoProcessado) {
      // VC03-10 forbids it; VC03-20 (1048) exempts exactly this tipo.
      if (nItem !== null) out.push(violacao(REGRA_DOCUMENTO.refItemNItemIndevido, item.nItem));
    } else if (nItem === null) {
      out.push(violacao(REGRA_DOCUMENTO.refItemSemNItem, item.nItem));
    } else if (!Number.isInteger(nItem) || nItem < 1 || nItem > 990) {
      out.push(violacao(REGRA_DOCUMENTO.refItemNItemInvalido, item.nItem));
    }

    // VC02-20's key — "caso nItem não informado, considerar somente a
    // chaveAcesso" — kept as our policy while SEFAZ's rule is "implementação
    // futura" (v1.53).
    const chave = `${chaveAcesso}#${nItem ?? ''}`;
    if (vistos.has(chave)) out.push(violacao(REGRA_DOCUMENTO.refItemDuplicada, item.nItem));
    vistos.add(chave);
  }

  // VC02-30 exceptions: devolução, débito 03 (one nota per unprocessed
  // document) and — since v1.51 — débito 07 (perda em estoque).
  const perdaEstoque = e.tpNFDebito === TP_NF_DEBITO.perdaEstoque;
  if (chavesValidas.size > 1 && !devolucao && !debitoNaoProcessado && !perdaEstoque) {
    out.push(violacao(REGRA_DOCUMENTO.refItemMaisDeUmaChave, null));
  }

  // VC02-40/50 (v1.53): "CNPJ Base ou CPF" — see `emitenteDaChave`. VC02-50
  // also asks whether the referenced nota is a saída, which no chave carries:
  // one more reason it is a warning.
  if (devolucao && chavesValidas.size > 0) {
    const emitentes = new Set(
      [...chavesValidas].map((c) => emitenteDaChave(decomporChaveAcesso(c)!)),
    );
    if (emitentes.size > 1) out.push(violacao(REGRA_DOCUMENTO.devolucaoEmitentesDiferentes, null));
    const destinatario = destinatarioComoEmitente(e.destinatarioDocumento);
    if (e.tpNF === '1' && destinatario != null) {
      if ([...emitentes].some((em) => em !== destinatario)) {
        out.push(violacao(REGRA_DOCUMENTO.devolucaoEmitenteNaoEhDestinatario, null));
      }
    }
  }
  return out;
}

/** BC01/BC02 — the NF-e de pagamento antecipado a nota settles (#331). */
function violacoesDoPagamentoAntecipado(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  const refs = e.chNFePagamentoAntecipado;
  if (refs.length === 0) return [];
  const out: ViolacaoDocumento[] = [];
  if (!e.emitRtc) out.push(violacao(REGRA_DOCUMENTO.pagAntecipadoSemReformaTributaria, null));
  if (refs.some((c) => decomporChaveAcesso(c)?.mod !== '55')) {
    out.push(violacao(REGRA_DOCUMENTO.pagAntecipadoChaveInvalida, null));
  }
  if (refs.length > 99) out.push(violacao(REGRA_DOCUMENTO.pagAntecipadoExcesso, null));
  return out;
}

/**
 * C22-10 (1185) — only with the RTC on, the only time `ISUFEmit` is on the
 * wire. C22-20 (the inscription's check digit) is left to SEFAZ: the NT does
 * not publish the algorithm, and a guessed one would refuse valid inscriptions.
 */
function violacoesDoIsufEmit(e: EntradaRegrasDocumento): ViolacaoDocumento[] {
  if (!e.emitRtc || e.emitenteISUF == null || e.emitenteCMun == null) return [];
  return MUNICIPIOS_SUFRAMA_EMITENTE.has(e.emitenteCMun)
    ? []
    : [violacao(REGRA_DOCUMENTO.isufEmitForaDaAreaIncentivada, null)];
}

/** True when any violation must stop the emission. */
export function bloqueiaEmissao(violacoes: readonly ViolacaoDocumento[]): boolean {
  return violacoes.some((v) => v.severidade === SEVERIDADE_VIOLACAO.bloqueia);
}

/** One line of pt-BR text for a violation — shared by the editor and the emission error. */
export function descreverViolacaoDocumento(v: ViolacaoDocumento): string {
  const base = REGRAS_DOCUMENTO[v.regra].texto;
  const onde = v.nItem === null ? '' : `Item ${v.nItem}: `;
  const codigo = v.cStat === null ? '' : ` (SEFAZ ${v.cStat})`;
  return `${onde}${base}${codigo}`;
}
