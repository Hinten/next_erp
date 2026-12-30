import {
  CAMPOS_DIMENSOES_KIT,
  MCP_PRODUTO_CAMPOS,
  MCP_PRODUTO_CAMPOS_DO_KIT,
  MCP_PRODUTO_CAMPOS_EXTRA,
  MCP_PRODUTO_CAMPOS_MERCHANT,
  MCP_EDICAO_AREAS,
  ehMembroUnicoImplicito,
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
  'propor_edicao_produto',
] as const;
export type ProductTool = (typeof PRODUCT_TOOLS)[number];
type Bag = Record<string, unknown>;

/** The input key `categoriaId` is the form's `categoriaProdutoOuterRef`. */
const CATEGORIA_FORM_KEY = 'categoriaProdutoOuterRef';
const formKeyOf = (key: string) => (key === 'categoriaId' ? CATEGORIA_FORM_KEY : key);
const CATEGORIA_PREFIX = 'documents/categorias/';

/** Input keys the editor shows read-only, with the form field that shows them. */
const STRUCTURAL: Record<string, string> = {
  componentes: 'componentesKit',
  variacoes: 'variacoesUid',
  listasDePrecoIds: 'precos',
  // #2611: the chart a new product is created with, linked by this field.
  tabelaMedidas: 'tabelaDeMedidasModaUid',
};

/** One real variation, before (`null` when the proposal creates it) and after approval. */
export interface VariationRow {
  id: string;
  before: Bag | null;
  after: Bag;
}

export interface ProductProposal {
  tool: ProductTool;
  produtoId: string;
  /** The produto before the proposal (`null` for a new one). */
  before: Bag | null;
  /** The produto as approval would leave it. */
  after: Bag;
  /** A kit's composition determines its cost and dimensions. */
  kit: boolean;
  /** The variations the preview lists, without the hidden member of a simple produto. */
  children: VariationRow[];
}

export interface Change {
  /** Top-level form field holding the change. */
  formKey: string;
  /** Dotted path from the form root, e.g. `extraData.googleMerchantData.title`. */
  path: string;
  before: unknown;
  after: unknown;
  /** The ERP's default weight or box, used because the proposal gave none. */
  padrao?: true;
  /** Replaces the old value in the tooltip, for a change that sits in the variations. */
  hint?: string;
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

/** The top-level fields of a previewed produto that differ. Key order never counts. */
export function changedKeys(before: Bag, after: Bag): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !sameValue(before[key] ?? null, after[key] ?? null),
  );
}

function variationRows(produtoId: string, parent: Bag, variacoes: unknown): VariationRow[] {
  const rows = (Array.isArray(variacoes) ? variacoes.filter(object) : []).flatMap((row) =>
    typeof row.produtoId === 'string' && object(row.depois)
      ? [{ id: row.produtoId, before: object(row.antes) ? row.antes : null, after: row.depois }]
      : [],
  );
  const identity = (data: Bag) => {
    const text = (key: string) => (typeof data[key] === 'string' ? data[key] : null);
    const list = (key: string) => {
      const value = data[key];
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
    };
    return {
      nome: text('nome'),
      sku: text('sku'),
      filhoUnicoId: text('filhoUnicoId'),
      variacoesUid: list('variacoesUid'),
      grupoDeVariacoesUid: list('grupoDeVariacoesUid'),
      ordem: typeof data.ordem === 'number' ? data.ordem : null,
    };
  };
  return rows.filter(
    ({ id, after }) =>
      !ehMembroUnicoImplicito(
        { ...identity(parent), id: produtoId },
        { ...identity(after), id, paiId: produtoId },
        rows.length,
      ),
  );
}

export function isProductTool(tool: string): tool is ProductTool {
  return (PRODUCT_TOOLS as readonly string[]).includes(tool);
}

/** The proposal as the editor reads it, or `null` to fall back to the diff view. */
export function productProposal(p: Proposal): ProductProposal | null {
  if (!isProductTool(p.tool)) return null;
  const { antes, depois, produtoId, variacoes } = p.preview;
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
    children: variationRows(produtoId, depois, variacoes),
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
  return view.before
    ? withVariations(view, editChanges(view.before, view.after))
    : newChanges(view, input);
}

/**
 * A change that sits only in the variations still marks the tab that shows it:
 * the recipes on the kit tab, everything else on the variations tab.
 */
function withVariations(view: ProductProposal, out: Change[]): Change[] {
  const add = (formKey: string, count: number, one: string, many: string) => {
    if (count && !out.some((c) => c.formKey === formKey))
      out.push({
        formKey,
        path: formKey,
        before: null,
        after: null,
        hint: (count === 1 ? one : count + ' ' + many) + ': veja os valores atuais abaixo',
      });
  };
  const keys = view.children.map((c) => (c.before ? changedKeys(c.before, c.after) : null));
  add(
    'variacoesUid',
    keys.filter((k) => !k || k.some((key) => key !== 'componentes')).length,
    '1 variação alterada',
    'variações alteradas',
  );
  add(
    'componentesKit',
    keys.filter((k) => k?.includes('componentes')).length,
    '1 composição alterada',
    'composições alteradas',
  );
  return out;
}

function editChanges(before: Bag, after: Bag): Change[] {
  const out: Change[] = [];
  const { extraData: _a, ...top } = after;
  for (const [key, value] of Object.entries(top)) {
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
    // So did an omitted weight or box; a kit's are computed from its components.
    else if (
      !view.kit &&
      (CAMPOS_DIMENSOES_KIT as readonly string[]).includes(key) &&
      view.after[key] != null
    )
      out.push({ formKey, path: formKey, before: null, after: view.after[key], padrao: true });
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
    const hint =
      c.hint ??
      (c.padrao
        ? 'Valor padrão do ERP: confira com o produto real'
        : view.before
          ? 'Valor atual: ' + shownBefore
          : 'Proposto pela IA');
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
  const patch: Bag =
    view.tool !== 'propor_produto'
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
  // Fields are one part of a complete edit: without any, the part leaves the proposal.
  if (view.tool === 'propor_edicao_produto' && !Object.keys(patch).length) delete next.alteracoes;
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
    ...(view.tool === 'propor_produto' ? ['fotos', 'videos', 'anexos', 'detalhesVariacoes'] : []),
  ]);
  const edit = view.tool !== 'propor_produto';
  const source = edit ? (object(input.alteracoes) ? input.alteracoes : {}) : input;
  // `EditSummary` lists every part of a complete edit.
  const shownParts: readonly string[] =
    view.tool === 'propor_edicao_produto' ? MCP_EDICAO_AREAS : ['alteracoes'];
  const top = edit
    ? Object.keys(input).filter((k) => k !== 'produtoId' && !shownParts.includes(k))
    : [];
  return [...top, ...Object.keys(source).filter((k) => !known.has(k))];
}
