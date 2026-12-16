import { escolherClienteAmbiguo } from '@delfrance/schemas';
import { equal, ms, stableJson, text, type Raw } from './valores';

/**
 * Lucas's standing decisions of 2026-12-08, applied when the `--decisions` file
 * says nothing about the case (an explicit entry always wins). Every document a
 * rule touches becomes an {@link AppliedRule}: logged, kept in the manifest and
 * counted in the summary.
 */
export const REGRA = {
  envioPendente: 'envio-pendente-vira-erro',
  mesmoMidDatas: 'mesmo-mid-data-mais-antiga',
  mesmoMidConteudo: 'mesmo-mid-copia-mais-nova',
  estado: 'estado-da-conversa-mais-nova',
  foraAtendimento: 'fora-atendimento-mais-recente',
  duranteAtendimento: 'durante-atendimento-mais-recente',
  clienteAmbiguo: 'cliente-ambiguo-escolhido',
  semCliente: 'sem-cliente-conversa-excluida',
  semClienteMensagem: 'sem-cliente-mensagem-excluida',
  semClienteResumo: 'sem-cliente-resumo-excluido',
} as const;
export type Regra = (typeof REGRA)[keyof typeof REGRA];

export interface AppliedRule {
  rule: Regra;
  path: string;
  /** Which source won, as a path. Never document content. */
  detail: string;
}

export interface RuleOptions {
  /**
   * Delete WhatsApp conversas with no cliente, as long as there are at most this
   * many. Absent: they stay `pending`. A broken `clientes` import makes EVERY
   * conversa look like this, hence a number the operator states beforehand.
   */
  maxSemCliente?: number;
}

/** One count per rule, zeros included: a rule that stopped matching must show. */
export function countRules(applied: readonly AppliedRule[]): Record<Regra, number> {
  const out = Object.fromEntries(Object.values(REGRA).map((r) => [r, 0])) as Record<Regra, number>;
  for (const { rule } of applied) out[rule] += 1;
  return out;
}

/** Rules whose outcome is a document's content, so `decisions.documentos` overrides them. */
export const CONTENT_RULES: ReadonlySet<Regra> = new Set([
  REGRA.envioPendente,
  REGRA.mesmoMidDatas,
  REGRA.mesmoMidConteudo,
  REGRA.estado,
  REGRA.foraAtendimento,
  REGRA.duranteAtendimento,
]);

interface Doc {
  path: string;
  data: Raw;
}

/**
 * The newest items, reading the clocks in order: each one only breaks the tie
 * the previous left. A missing clock is older than any date. More than one item
 * back = the clocks cannot tell them apart.
 */
export function newest<T extends Doc>(items: readonly T[], clocks: readonly string[]): T[] {
  let top = [...items];
  for (const clock of clocks) {
    const times = top.map((item) => ms(item.data[clock]) ?? -Infinity);
    const max = times.reduce((a, b) => Math.max(a, b), -Infinity);
    top = top.filter((_item, i) => times[i] === max);
  }
  return top;
}

/** Same definition the old pairwise merge had: an absent key never diverges. */
const diverges = (copies: readonly Doc[], key: string): boolean => {
  const defined = copies.map((c) => c.data[key]).filter((v) => v !== undefined);
  return defined.some((v) => !equal(v, defined[0]));
};

/** The raw value with the smallest/largest instant; undefined = an unreadable date. */
function pickDate(values: readonly unknown[], want: 'min' | 'max'): unknown {
  const present = values.filter((v) => v !== undefined && v !== null);
  let best: { value: unknown; at: number } | undefined;
  for (const value of present) {
    const at = ms(value);
    if (at === null) return undefined;
    if (!best || (want === 'min' ? at < best.at : at > best.at)) best = { value, at };
  }
  return best ? best.value : null;
}

/* ------------------------------ conversa rules ----------------------------- */

const CONVERSA_CLOCKS = ['ultima_modificacao', 'ultimaModificacaoIntegracao', 'data_cadastro'];

/**
 * The newest conversa of a group, by its own clock. Null when none carries any
 * date: "newest" is then unknowable and the conflict stays. A full tie goes to
 * the first one (the canonical conversa).
 */
export function newestConversa<T extends Doc>(conversas: readonly T[]): T | null {
  if (!conversas.some((c) => CONVERSA_CLOCKS.some((f) => ms(c.data[f]) !== null))) return null;
  return newest(conversas, CONVERSA_CLOCKS)[0]!;
}

/**
 * When the contact last got each daily auto-reply (`enviarMsgAutomatica`):
 * in business hours, and out of them. The sender allows one of each per 24 h.
 * The merged conversa did get the LATEST of them; any earlier value could send
 * the contact a second one. Lucas extended rule 5 to the in-hours field on
 * 2026-12-09.
 */
export const AUTO_REPLY_FIELDS = {
  recebido_fora_atendimento: REGRA.foraAtendimento,
  recebido_durante_atendimento: REGRA.duranteAtendimento,
} as const satisfies Record<string, Regra>;
export type AutoReplyField = keyof typeof AUTO_REPLY_FIELDS;
export const isAutoReplyField = (field: string): field is AutoReplyField =>
  Object.hasOwn(AUTO_REPLY_FIELDS, field);

/** The latest value of `field`. Undefined = an unreadable date, which stays a conflict. */
export const latestAutoReply = (conversas: readonly Doc[], field: AutoReplyField): unknown =>
  pickDate(
    conversas.map((c) => c.data[field]),
    'max',
  );

/**
 * Two or three clientes claim the contact: rule 6, the SAME function the live
 * WhatsApp resolver uses (`escolherClienteAmbiguo`, `@delfrance/schemas`) — valid
 * CPF/CNPJ first, then the newest `timestamp` (creation date; `ultimaModificacao`
 * is NOT used, a migration backfilled it, #2265), then the smallest path. Paths
 * share the `clientes/` prefix, so ordering them orders the ids.
 */
export function pickClaimant<T extends Doc>(claims: readonly T[]): T {
  return escolherClienteAmbiguo(
    claims.map((doc) => ({
      id: doc.path,
      cpf_cnpj: text(doc.data.cpf_cnpj),
      timestamp: ms(doc.data.timestamp),
      doc,
    })),
  ).doc;
}

/* ------------------------------ mensagem rules ----------------------------- */

const DATES = ['data_cadastro', 'timestamp'] as const;
const ATTACHMENT = [
  'anexo',
  'anexo_url',
  'anexoStorage',
  'audio',
  'image',
  'video',
  'sticker',
  'genericDocument',
] as const;
/** What the message says. Author, destination and unknown fields are NOT here. */
const BODY = ['tipo', 'conteudo', 'anexoDescription', 'button', 'reaction', ...ATTACHMENT] as const;
const RESOLVABLE: ReadonlySet<string> = new Set([...DATES, 'midGroup', ...BODY]);
/** Delivery metadata: merged by its own clock, never part of these rules. */
export const DELIVERY_FIELDS: ReadonlySet<string> = new Set([
  'estadoEnvio',
  'lastExternalUpdateDateTime',
  'visualizado',
  'errors',
]);

/** Absent and null both mean "nothing there"; absent vs. a value is a difference. */
const bodyDiffers = (copies: readonly Doc[]): boolean =>
  BODY.some((key) => new Set(copies.map((c) => stableJson(c.data[key] ?? null))).size > 1);

const bodyFields = ({ data }: Doc): number =>
  BODY.filter((key) => data[key] !== undefined && data[key] !== null).length;
const hasAttachment = ({ data }: Doc): boolean =>
  ATTACHMENT.some((key) => data[key] !== undefined && data[key] !== null && data[key] !== '');
const hasText = ({ data }: Doc): boolean =>
  [
    data.conteudo,
    data.anexoDescription,
    ...ATTACHMENT.map((key) => (data[key] as { caption?: unknown } | null | undefined)?.caption),
  ].some((value) => typeof value === 'string' && value.trim() !== '');

export type CopiesVerdict =
  /** No rule applies: merge as always, and any difference is a conflict. */
  | { kind: 'merge' }
  | { kind: 'resolved'; rule: Regra; copies: Raw[]; detail: string }
  | { kind: 'conflict'; reason: string };

/**
 * Copies of ONE message (same integração and `mid`), in path order.
 *
 * - Same body, different dates or `midGroup`: one message with the earliest
 *   dates, and the `midGroup` of the earliest copy that has one.
 * - Different body: ONE whole copy, the newest; never a mix of two. A body field
 *   one copy has and another lacks is a difference too, even when nothing else
 *   differs. When no clock tells them apart, a copy without an attachment (or
 *   text) that another copy has cannot win, and if every copy lacks something the
 *   conflict stays; among the rest, the one with the most body fields, then path.
 *
 * The result is the copies made to agree, for the caller's usual merge: that
 * keeps the delivery metadata and its own conflicts exactly as they were.
 */
export function resolveCopies(copies: readonly Doc[]): CopiesVerdict {
  const keys = new Set(copies.flatMap((c) => Object.keys(c.data)));
  const diverging = [...keys].filter((k) => !DELIVERY_FIELDS.has(k) && diverges(copies, k));
  if (diverging.some((k) => !RESOLVABLE.has(k))) return { kind: 'merge' };
  // `diverging` skips absent values; the body must not: merging a text-only copy
  // with an attachment-only one would mix two messages.
  const bodyDiffer = bodyDiffers(copies);
  if (!diverging.length && !bodyDiffer) return { kind: 'merge' };

  if (!bodyDiffer) {
    const agreed: Raw = {};
    for (const key of DATES) {
      if (!diverging.includes(key)) continue;
      const earliest = pickDate(
        copies.map((c) => c.data[key]),
        'min',
      );
      if (earliest === undefined) return { kind: 'merge' };
      agreed[key] = earliest;
    }
    const at = ({ data }: Doc): number => ms(data.timestamp) ?? ms(data.data_cadastro) ?? Infinity;
    const byAge = [...copies].sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
    if (diverging.includes('midGroup'))
      agreed.midGroup = byAge.map((c) => text(c.data.midGroup)).find((g) => g !== null) ?? null;
    return {
      kind: 'resolved',
      rule: REGRA.mesmoMidDatas,
      copies: copies.map((c) => ({ ...c.data, ...agreed })),
      detail: byAge[0]!.path,
    };
  }

  const tied = newest(copies, ['timestamp', 'data_cadastro', 'lastExternalUpdateDateTime']);
  const complete = tied.filter(
    (c) => (hasAttachment(c) || !tied.some(hasAttachment)) && (hasText(c) || !tied.some(hasText)),
  );
  const winner =
    tied.length === 1
      ? tied[0]
      : complete.reduce<Doc | undefined>(
          (best, c) => (!best || bodyFields(c) > bodyFields(best) ? c : best),
          undefined,
        );
  if (!winner)
    return {
      kind: 'conflict',
      reason: 'Mesmo mid e mesma data: uma cópia só tem texto, a outra só anexo; revisar',
    };
  const content = Object.fromEntries(
    Object.entries(winner.data).filter(([key]) => !DELIVERY_FIELDS.has(key)),
  );
  return {
    kind: 'resolved',
    rule: REGRA.mesmoMidConteudo,
    copies: copies.map((c) => ({
      ...content,
      ...Object.fromEntries(Object.entries(c.data).filter(([key]) => DELIVERY_FIELDS.has(key))),
    })),
    detail: winner.path,
  };
}
