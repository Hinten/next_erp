import {
  MCP_PRODUTO_CAMPOS,
  MCP_PRODUTO_CAMPOS_DO_KIT,
  MCP_PRODUTO_CAMPOS_EXTRA,
  MCP_PRODUTO_CAMPOS_MERCHANT,
  googleMerchantDataSchema,
  idFromRefOrNull,
  produtoExtraDataSchema,
} from '@delfrance/schemas';
import type { Proposal } from '@/lib/erp-mcp/console';
import { object, price, shown } from './presentation';

/**
 * The catalog review shows these proposals in the product editor (the other
 * tools keep their specialised views). Everything here is pure: it maps the
 * server's preview onto the editor's form value, lists what changed for the
 * markers, and turns the operator's edits back into a tool input that the
 * console `edit` action re-validates.
 */
export const PRODUCT_TOOLS = [
  'propor_produto',
  'propor_alteracao_produto',
  'propor_edicao_completa',
] as const;
export type ProductTool = (typeof PRODUCT_TOOLS)[number];
type Bag = Record<string, unknown>;

/** The input key `categoriaId` is the form's `categoriaProdutoOuterRef`. */
const CATEGORIA_FORM_KEY = 'categoriaProdutoOuterRef';
const formKeyOf = (key: string) => (key === 'categoriaId' ? CATEGORIA_FORM_KEY : key);
const CATEGORIA_PREFIX = 'documents/categorias/';

/** The edits that carry the parent's fields in `alteracoes`; a new product has them at the top. */
const patches = (view: ProductProposal) => view.tool !== 'propor_produto';
/** Shown by `ProductMedia` beside the editor. */
const MEDIA_KEYS = ['fotos', 'videos', 'anexos'];
/** Shown by the Variações tab, as the parent's selection and the variations table. */
const VARIATION_KEYS = [
  'variacoes',
  'reaproveitarEmSku',
  'detalhesVariacoes',
  'edicoesVariacoes',
  'ordemVariacoes',
];
/** Follow from the variation change that `variacoesUid` already marks. */
const DERIVED = ['grupoDeVariacoesUid', 'filhoUnicoId'];

/** Input keys the editor shows read-only, with the form field that shows them. */
const STRUCTURAL: Record<string, string> = {
  componentes: 'componentesKit',
  variacoes: 'variacoesUid',
  listasDePrecoIds: 'precos',
  // #2611: the chart a new product is created with, linked by this field.
  tabelaMedidas: 'tabelaDeMedidasModaUid',
};

export interface ProductProposal {
  tool: ProductTool;
  produtoId: string;
  /** The produto before the proposal (`null` for a new one). */
  before: Bag | null;
  /** The produto as approval would leave it. */
  after: Bag;
  /** A kit's composition determines its cost and dimensions. */
  kit: boolean;
}

export interface Change {
  /** Top-level form field holding the change. */
  formKey: string;
  /** Dotted path from the form root, e.g. `extraData.googleMerchantData.title`. */
  path: string;
  before: unknown;
  after: unknown;
}

/**
 * Structural equality for proposal values. Folds exactly two things: key order,
 * and an absent (or `undefined`) key with a `null` one — every schema field
 * here defaults to `null`, so the two mean the same stored value. Nothing else:
 * `null`, `''`, `0` and `false` stay distinct, as do `'1'` and `1`, and arrays
 * compare in order.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  }
  if (object(a) && object(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => sameValue(a[k] ?? null, b[k] ?? null));
  }
  return false;
}

export function isProductTool(tool: string): tool is ProductTool {
  return (PRODUCT_TOOLS as readonly string[]).includes(tool);
}

/** The proposal as the editor reads it, or `null` to fall back to the diff view. */
export function productProposal(p: Proposal): ProductProposal | null {
  if (!isProductTool(p.tool)) return null;
  const { antes, depois, produtoId } = p.preview;
  if (!object(depois) || typeof depois.nome !== 'string' || typeof produtoId !== 'string')
    return null;
  if (antes != null && !object(antes)) return null;
  const componentes = Array.isArray(depois.componentes) ? depois.componentes : [];
  return {
    tool: p.tool,
    produtoId,
    before: antes ?? null,
    after: depois,
    kit: depois.ehKit === true || componentes.length > 0,
  };
}

/** The editor's form value: the produto after approval, in the page-model shape. */
export function formValues(view: ProductProposal): Bag {
  const { componentes: _componentes, extraData, ...fields } = view.after;
  return { ...fields, id: view.produtoId, extraData: object(extraData) ? extraData : null };
}

/** Whether the operator may edit this form field in this proposal. */
export function editableField(view: ProductProposal, formKey: string): boolean {
  if (formKey === 'extraData') return true;
  const key = formKey === CATEGORIA_FORM_KEY ? 'categoriaId' : formKey;
  if (!(MCP_PRODUTO_CAMPOS as readonly string[]).includes(key)) return false;
  return !(view.kit && (MCP_PRODUTO_CAMPOS_DO_KIT as readonly string[]).includes(key));
}

function extraOf(data: Bag | null): Bag {
  return data && object(data.extraData) ? data.extraData : {};
}
function merchantOf(extra: Bag): Bag {
  return object(extra.googleMerchantData) ? extra.googleMerchantData : {};
}

const EXTRA_KEYS = MCP_PRODUTO_CAMPOS_EXTRA.filter((k) => k !== 'googleMerchantData');
/**
 * What the Descrição tab shows for a produto without a complement: the editor
 * fills every default in on the first keystroke, so an edit is judged against
 * these, not against an empty object, or the defaults would ride along.
 */
const EMPTY_EXTRA: Bag = produtoExtraDataSchema.parse({});
const EMPTY_MERCHANT: Bag = googleMerchantDataSchema.parse({});

/** What the proposal changes, field by field, for the markers. */
export function changes(view: ProductProposal, input: Bag): Change[] {
  if (!view.before) return newChanges(view, input);
  const list = editChanges(view.before, view.after);
  // New, renamed or reordered variations may leave the parent's own selection as it is.
  if (
    VARIATION_KEYS.some((key) => input[key] != null) &&
    !list.some((c) => c.formKey === 'variacoesUid')
  )
    list.push({
      formKey: 'variacoesUid',
      path: 'variacoesUid',
      before: view.before.variacoesUid ?? null,
      after: view.after.variacoesUid ?? null,
    });
  return list;
}

function editChanges(before: Bag, after: Bag): Change[] {
  const out: Change[] = [];
  const { extraData: _a, ...top } = after;
  for (const [key, value] of Object.entries(top)) {
    if (DERIVED.includes(key)) continue;
    const formKey = key === 'componentes' ? 'componentesKit' : key;
    if (!sameValue(before[key] ?? null, value ?? null))
      out.push({ formKey, path: formKey, before: before[key] ?? null, after: value ?? null });
  }
  const b = extraOf(before);
  const a = extraOf(after);
  for (const key of EXTRA_KEYS)
    if (!sameValue(b[key] ?? null, a[key] ?? null))
      out.push({
        formKey: 'extraData',
        path: 'extraData.' + key,
        before: b[key] ?? null,
        after: a[key] ?? null,
      });
  const bm = merchantOf(b);
  const am = merchantOf(a);
  for (const key of MCP_PRODUTO_CAMPOS_MERCHANT)
    if (!sameValue(bm[key] ?? null, am[key] ?? null))
      out.push({
        formKey: 'extraData',
        path: 'extraData.googleMerchantData.' + key,
        before: bm[key] ?? null,
        after: am[key] ?? null,
      });
  return out;
}

/** A new produto has no "before": mark what the proposal itself set. */
function newChanges(view: ProductProposal, input: Bag): Change[] {
  const out: Change[] = [];
  const add = (formKey: string, path: string, after: unknown) =>
    out.push({ formKey, path, before: null, after });
  for (const key of MCP_PRODUTO_CAMPOS) {
    const formKey = formKeyOf(key);
    // An omitted SKU is generated by the server: it changed all the same.
    if (Object.hasOwn(input, key) || (key === 'sku' && view.after.sku))
      add(formKey, formKey, view.after[formKey] ?? null);
  }
  for (const [key, formKey] of Object.entries(STRUCTURAL)) {
    const v = input[key];
    if (Array.isArray(v) ? v.length > 0 : v != null)
      add(formKey, formKey, view.after[formKey === 'componentesKit' ? 'componentes' : formKey]);
  }
  const extra = object(input.extraData) ? input.extraData : {};
  const after = extraOf(view.after);
  for (const key of EXTRA_KEYS)
    if (Object.hasOwn(extra, key)) add('extraData', 'extraData.' + key, after[key] ?? null);
  const merchant = merchantOf(extra);
  for (const key of MCP_PRODUTO_CAMPOS_MERCHANT)
    if (Object.hasOwn(merchant, key))
      add('extraData', 'extraData.googleMerchantData.' + key, merchantOf(after)[key] ?? null);
  return out;
}

/** A value as the operator reads it in a tooltip. */
export function describe(path: string, value: unknown): string {
  if (value == null || value === '' || (Array.isArray(value) && !value.length)) return 'vazio';
  if (path === 'custo') return price(value);
  if (path === CATEGORIA_FORM_KEY && typeof value === 'string')
    return value.startsWith(CATEGORIA_PREFIX) ? value.slice(CATEGORIA_PREFIX.length) : value;
  if (typeof value === 'number') return value.toLocaleString('pt-BR');
  if (path === 'precos' && object(value))
    return Object.keys(value).length === 1 ? '1 preço' : Object.keys(value).length + ' preços';
  if (path === 'componentesKit' && Array.isArray(value))
    return value.length === 1 ? '1 componente' : value.length + ' componentes';
  if (path === 'variacoesUid' && Array.isArray(value))
    return value.length === 1 ? '1 variação' : value.length + ' variações';
  if (Array.isArray(value)) return value.map((v) => shown(v)).join(', ');
  return shown(value);
}

export interface Marks {
  /** Top-level fields with a change (ObjectView `assistantFields`). */
  fields: Set<string>;
  /** Changes per top-level field (ObjectView `assistantCounts`). */
  counts: Map<string, number>;
  /** Tooltip per top-level field (ObjectView `assistantHints`). */
  hints: Map<string, string>;
  /** `extraData.<path>` marks (ExtraDataManager `aiMarks`). */
  extraMarks: Set<string>;
  /** `extraData.<path>` tooltips (ExtraDataManager `aiHints`). */
  extraHints: Map<string, string>;
}

export function marks(
  view: ProductProposal,
  list: Change[],
  name?: (formKey: string, value: unknown) => string | undefined,
): Marks {
  const out: Marks = {
    fields: new Set(),
    counts: new Map(),
    hints: new Map(),
    extraMarks: new Set(),
    extraHints: new Map(),
  };
  for (const c of list) {
    out.fields.add(c.formKey);
    out.counts.set(c.formKey, (out.counts.get(c.formKey) ?? 0) + 1);
    const shownBefore = name?.(c.formKey, c.before) ?? describe(c.path, c.before);
    const hint = view.before ? 'Valor atual: ' + shownBefore : 'Proposto pela IA';
    if (c.formKey === 'extraData') {
      out.extraMarks.add(c.path);
      out.extraHints.set(c.path, hint);
    } else out.hints.set(c.formKey, hint);
  }
  return out;
}

/**
 * The input to send back after the operator edited the form. It starts from
 * the stored input and overwrites ONLY the fields the operator changed in the
 * form (`initial` is the form value the editor opened with), so:
 *  - an untouched field keeps the agent's exact input — an omitted SKU stays
 *    omitted, and the server keeps generating it;
 *  - keys the form does not cover (`componentes`, `variacoes`,
 *    `listasDePrecoIds`, anything newer) travel verbatim;
 *  - in an edit, a field set back to the produto's current value leaves the
 *    patch, because the tool takes only what changes.
 */
export function nextInput(view: ProductProposal, input: Bag, initial: Bag, values: Bag): Bag {
  const next: Bag = structuredClone(input);
  const patch: Bag = patches(view)
    ? object(next.alteracoes)
      ? next.alteracoes
      : (next.alteracoes = {})
    : next;
  const before = view.before;
  const write = (target: Bag, key: string, value: unknown, current: unknown) => {
    if (before && sameValue(value, current)) delete target[key];
    else target[key] = value;
  };
  for (const key of MCP_PRODUTO_CAMPOS) {
    const formKey = formKeyOf(key);
    const now = values[formKey] ?? null;
    if (sameValue(initial[formKey] ?? null, now) || !editableField(view, formKey)) continue;
    write(
      patch,
      key,
      key === 'categoriaId' ? (typeof now === 'string' ? idFromRefOrNull(now) : null) : now,
      key === 'categoriaId'
        ? typeof before?.[formKey] === 'string'
          ? idFromRefOrNull(before[formKey])
          : null
        : (before?.[formKey] ?? null),
    );
  }
  const startExtra = object(initial.extraData) ? initial.extraData : EMPTY_EXTRA;
  const nowExtra = object(values.extraData) ? values.extraData : {};
  const beforeExtra = extraOf(before);
  const extra: Bag = object(patch.extraData) ? patch.extraData : {};
  for (const key of EXTRA_KEYS) {
    const now = nowExtra[key] ?? null;
    if (!sameValue(startExtra[key] ?? null, now)) write(extra, key, now, beforeExtra[key] ?? null);
  }
  const merchant: Bag = merchantOf(extra);
  const startMerchant = object(startExtra.googleMerchantData)
    ? startExtra.googleMerchantData
    : EMPTY_MERCHANT;
  const nowMerchant = merchantOf(nowExtra);
  const beforeMerchant = merchantOf(beforeExtra);
  for (const key of MCP_PRODUTO_CAMPOS_MERCHANT) {
    const now = nowMerchant[key] ?? null;
    if (!sameValue(startMerchant[key] ?? null, now))
      write(merchant, key, now, beforeMerchant[key] ?? null);
  }
  if (Object.keys(merchant).length) extra.googleMerchantData = merchant;
  else if (object(extra.googleMerchantData)) delete extra.googleMerchantData;
  if (Object.keys(extra).length) patch.extraData = extra;
  else delete patch.extraData;
  if (view.tool === 'propor_edicao_completa' && !Object.keys(patch).length) delete next.alteracoes;
  return next;
}

/** Input keys the editor does not show, listed so nothing in the proposal is hidden. */
export function otherInputKeys(view: ProductProposal, input: Bag): string[] {
  const known = new Set<string>([
    ...MCP_PRODUTO_CAMPOS,
    'extraData',
    ...Object.keys(STRUCTURAL),
    // A new product's media, shown by `ProductMedia` beside the editor, and the
    // per-variation data, shown in the variations table.
    ...(view.tool === 'propor_produto' ? [...MEDIA_KEYS, 'detalhesVariacoes'] : []),
  ]);
  if (!patches(view)) return Object.keys(input).filter((k) => !known.has(k));
  const source = object(input.alteracoes) ? input.alteracoes : {};
  const beside = new Set([
    'produtoId',
    'alteracoes',
    ...(view.tool === 'propor_edicao_completa' ? [...MEDIA_KEYS, ...VARIATION_KEYS] : []),
  ]);
  const top = Object.keys(input).filter((k) => !beside.has(k));
  return [...top, ...Object.keys(source).filter((k) => !known.has(k))];
}
