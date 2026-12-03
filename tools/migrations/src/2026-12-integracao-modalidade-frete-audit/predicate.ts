import {
  INTEGRACAO_TIPO,
  INTEGRACAO_TIPO_LABELS,
  MODALIDADE_FRETE,
  modalidadeFreteSchema,
  type IntegracaoTipo,
  type ModalidadeFrete,
} from '@delfrance/schemas';

/**
 * Pure half of the #1091 audit: which `integracao` contas carry a
 * `modalidadeFreteImportacao` that makes an order import charge freight into
 * the NF-e — or otherwise seed a modalidade nobody meant.
 *
 * No Firestore here — `audit.ts` owns the walk. The decision lives here so the
 * part that can be wrong is the part vitest reaches (contract point 5).
 *
 * ## Why the audit exists
 *
 * The NF-e computes `vFrete` (→ `det.prod.vFrete`, `ICMSTot.vFrete`, `vNF`)
 * ONLY when `freteInicial.modalidade === '0'` (CIF). An order import seeds that
 * block from the conta's `modalidadeFreteImportacao`, FOB (`'1'`) when unset.
 * A conta stored with `'0'` therefore makes EVERY order imported for that
 * seller carry the freight the buyer already paid the marketplace in the nota,
 * silently — the store pays tax on a charge a third party collected.
 *
 * The field is hidden from every canal panel in the new app, so its only
 * sources are the legacy Flutter integration screen and console edits on the
 * legacy project. Staging proves nothing (every fixture holds `null`): this
 * can only be answered over the imported production corpus.
 *
 * ## Four importers read it now, and one of them differently
 *
 * #1091 was written when only Mercado Livre read the field. Today:
 *
 * | tipo | importer | rule |
 * | --- | --- | --- |
 * | Mercado Livre, Shopee, Amazon | `orderShipmentMapping.ts`, `modalidadeDoPedidoShopee`, `pedidoMapeamento.ts` | conta value, else FOB — a `'0'` puts freight in the nota |
 * | Loja Integrada | `modalidadeFreteLi` | CIF WHENEVER the order has freight (the LI payment includes it), whatever the conta says; the conta value decides only freight-free orders, and unset means CIF there too |
 * | every other tipo | none | inert |
 *
 * So a `'0'` is the headline finding on the first row and harmless on the
 * second, and the audit says which.
 */

export type ClasseDoValor =
  /** Absent or `null` — the importer's own default applies. */
  | 'sem-valor'
  /** `'1'` (destinatário) or `'2'` (terceiros): the freight is declared, never charged. */
  | 'segura'
  /** `'0'` — CIF, the one modalidade that charges freight into the nota. */
  | 'cif'
  /** `'3'`, `'4'` or `'9'` — transporte próprio / sem transporte: wrong for a marketplace shipment. */
  | 'outra-modalidade'
  /** Present, not null, not an enum STRING (`0`, `''`, `'CIF'`…) — `integracaoSchema` rejects it. */
  | 'valor-invalido';

export type EfeitoNaImportacao =
  /** `'0'` on ML / Shopee / Amazon — THE finding: marketplace freight enters `vNF` and `vFrete`. */
  | 'frete-na-nota'
  /** `'3'`/`'4'`/`'9'` on ML / Shopee / Amazon — the seeded `modFrete` misdescribes the shipment (`'9'` drops `<transp>`). */
  | 'modalidade-nao-padrao'
  /** `'0'` on Loja Integrada — no effect: LI imports CIF with freight anyway, and CIF is its own unset default. */
  | 'li-sem-efeito'
  /** `'3'`/`'4'`/`'9'` on Loja Integrada — decides the modalidade of FREIGHT-FREE LI orders only. */
  | 'li-so-pedido-sem-frete'
  /** A tipo whose import never reads the field — inert today. */
  | 'sem-importador'
  /** An invalid stored value: a reader that parses the conta refuses it. Review by hand. */
  | 'schema-recusa';

/** The tipos whose order import seeds `freteInicial.modalidade` from the conta, FOB when unset. */
export const TIPOS_SEMENTE_DA_CONTA: readonly IntegracaoTipo[] = [
  INTEGRACAO_TIPO.mercadoLivre,
  INTEGRACAO_TIPO.shopee,
  INTEGRACAO_TIPO.amazon,
];

/** Safe values per #1091: the freight is declared in `<transp>`, never charged. */
const SEGURAS: readonly ModalidadeFrete[] = [MODALIDADE_FRETE.fob, MODALIDADE_FRETE.terceiros];

/** The stored fields of one `integracao` the audit reads — raw, never coerced. */
export interface ContaLida {
  readonly id: string;
  /** `true` when the doc HAS the key (a stored `null` included). */
  readonly temCampo: boolean;
  readonly modalidadeFreteImportacao: unknown;
  readonly tipo: unknown;
  readonly nome: unknown;
  readonly ativo: unknown;
}

export interface Classificacao {
  readonly classe: ClasseDoValor;
  /** Set for a valid enum value; `null` otherwise. */
  readonly modalidade: ModalidadeFrete | null;
}

export function classificarValor(temCampo: boolean, valor: unknown): Classificacao {
  if (!temCampo || valor === null) return { classe: 'sem-valor', modalidade: null };
  const lida = modalidadeFreteSchema.safeParse(valor);
  if (!lida.success) return { classe: 'valor-invalido', modalidade: null };
  const m = lida.data;
  if (SEGURAS.includes(m)) return { classe: 'segura', modalidade: m };
  if (m === MODALIDADE_FRETE.cif) return { classe: 'cif', modalidade: m };
  return { classe: 'outra-modalidade', modalidade: m };
}

/** Whether a class is listed in the JSONL — #1091's "anything other than null, '1' or '2'". */
export function ehAchado(
  classe: ClasseDoValor,
): classe is Exclude<ClasseDoValor, 'sem-valor' | 'segura'> {
  return classe !== 'sem-valor' && classe !== 'segura';
}

/**
 * What a listed value DOES in the import of a conta of this tipo. `tipo` is
 * read strictly — a number of the enum — because the importers dispatch on the
 * parsed conta; anything else is a tipo no importer serves.
 */
export function efeitoNaImportacao(
  classe: Exclude<ClasseDoValor, 'sem-valor' | 'segura'>,
  tipo: unknown,
): EfeitoNaImportacao {
  if (classe === 'valor-invalido') return 'schema-recusa';
  if (tipo === INTEGRACAO_TIPO.lojaIntegrada) {
    return classe === 'cif' ? 'li-sem-efeito' : 'li-so-pedido-sem-frete';
  }
  if ((TIPOS_SEMENTE_DA_CONTA as readonly unknown[]).includes(tipo)) {
    return classe === 'cif' ? 'frete-na-nota' : 'modalidade-nao-padrao';
  }
  return 'sem-importador';
}

/** The tipo's label, or `null` for a value outside the enum. */
function rotuloDoTipo(tipo: unknown): string | null {
  return typeof tipo === 'number' && Object.hasOwn(INTEGRACAO_TIPO_LABELS, tipo)
    ? INTEGRACAO_TIPO_LABELS[tipo as IntegracaoTipo]
    : null;
}

function primitivoOuNull(valor: unknown): string | number | boolean | null {
  return typeof valor === 'string' || typeof valor === 'number' || typeof valor === 'boolean'
    ? valor
    : null;
}

/** One JSONL row, for a listed conta. */
export interface LinhaDaConta {
  readonly integracaoId: string;
  readonly nome: string | null;
  readonly tipo: string | number | boolean | null;
  readonly tipoRotulo: string | null;
  /** The raw `ativo` — an inactive conta imports nothing, but the value would apply on reactivation. */
  readonly ativo: string | number | boolean | null;
  readonly classe: Exclude<ClasseDoValor, 'sem-valor' | 'segura'>;
  readonly efeito: EfeitoNaImportacao;
  /** The stored value when it is a primitive; `null` otherwise (read `tipoDoValor`). */
  readonly valorArmazenado: string | number | boolean | null;
  readonly tipoDoValor: string;
}

export function montarLinhaDaConta(conta: ContaLida, classe: LinhaDaConta['classe']): LinhaDaConta {
  const v = conta.modalidadeFreteImportacao;
  return {
    integracaoId: conta.id,
    nome: typeof conta.nome === 'string' ? conta.nome : null,
    tipo: primitivoOuNull(conta.tipo),
    tipoRotulo: rotuloDoTipo(conta.tipo),
    ativo: primitivoOuNull(conta.ativo),
    classe,
    efeito: efeitoNaImportacao(classe, conta.tipo),
    valorArmazenado: primitivoOuNull(v),
    tipoDoValor: Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v,
  };
}

/** Totals the run prints. */
export interface ResumoDasContas {
  total: number;
  semValor: number;
  segura: number;
  porEfeito: Partial<Record<EfeitoNaImportacao, number>>;
}

export function resumir(classes: readonly ClasseDoValor[], linhas: readonly LinhaDaConta[]) {
  const r: ResumoDasContas = { total: classes.length, semValor: 0, segura: 0, porEfeito: {} };
  for (const c of classes) {
    if (c === 'sem-valor') r.semValor += 1;
    else if (c === 'segura') r.segura += 1;
  }
  for (const l of linhas) r.porEfeito[l.efeito] = (r.porEfeito[l.efeito] ?? 0) + 1;
  return r;
}
