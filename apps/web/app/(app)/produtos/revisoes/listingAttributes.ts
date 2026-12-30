import { mlAttributeWireSchema, type MlAttributeWire } from '@delfrance/schemas';
import { NA_VALUE_ID } from '@/lib/mercado-livre/attributeForm';
import { unitLabel } from '@/lib/mercado-livre/units';

export type AttributeChange = 'novo' | 'alterado' | 'removido' | 'igual';
export interface AttributeRow {
  id: string;
  change: AttributeChange;
  before: MlAttributeWire | null;
  after: MlAttributeWire | null;
}

/** What an attribute SAYS. `name` and `attribute_group_*` only describe it. */
const CONTENT = [
  ['value_id', 'Código'],
  ['value_name', 'Texto'],
  ['unit_id', 'Unidade'],
] as const;

const list = mlAttributeWireSchema.array();

/** One side by attribute id, or `null` when it cannot be read without losing a row. */
function side(value: unknown): Map<string, MlAttributeWire> | null {
  if (value == null) return new Map();
  const parsed = list.safeParse(value);
  if (!parsed.success) return null;
  const byId = new Map(parsed.data.map((a) => [a.id, a]));
  return byId.size === parsed.data.length ? byId : null;
}

/** The content fields that differ, exactly: only a missing key and `null` are the same. */
function differences(a: MlAttributeWire, b: MlAttributeWire) {
  return CONTENT.filter(([key]) => (a[key] ?? null) !== (b[key] ?? null));
}

/**
 * Both sides of a listing's attributes, one row per attribute. An edited attribute is
 * stored again without its `name` and group, so losing those is not a change.
 *
 * `null` when a side is unreadable or repeats an id: the caller must then show the raw
 * data, because a review never hides what it is approving.
 */
export function attributeRows(before: unknown, after: unknown): AttributeRow[] | null {
  const a = side(before);
  const b = side(after);
  if (!a || !b) return null;
  return [...new Set([...a.keys(), ...b.keys()])].map((id) => {
    const old = a.get(id) ?? null;
    const next = b.get(id) ?? null;
    const change = !old
      ? 'novo'
      : !next
        ? 'removido'
        : differences(old, next).length
          ? 'alterado'
          : 'igual';
    return { id, change, before: old, after: next };
  });
}

/** The attribute's name as Mercado Livre gives it, or `null` when nothing here knows it. */
export function attributeName(
  row: Pick<AttributeRow, 'before' | 'after'>,
  known?: string | null,
): string | null {
  return row.after?.name?.trim() || row.before?.name?.trim() || known?.trim() || null;
}

/** An imported measure carries its unit inside the text («55 cm») and may also repeat it. */
function carriesUnit(text: string, unit: string): boolean {
  return (
    text.toLowerCase().endsWith(unit.toLowerCase()) &&
    /^-?\d+(?:[.,]\d+)?$/.test(text.slice(0, -unit.length).trim())
  );
}

export function attributeValue(attribute: MlAttributeWire | null): string {
  if (!attribute) return '—';
  if (attribute.value_id === NA_VALUE_ID) return 'Não se aplica';
  const text = attribute.value_name?.trim() || attribute.value_id || '';
  if (!text) return '(vazio)';
  const unit = attribute.unit_id?.trim();
  return unit && !carriesUnit(text, unit) ? `${text} ${unitLabel(unit)}` : text;
}

/**
 * What tells a changed row's sides apart when both read the same, or `null`: without it
 * the operator would see a change with nothing different on the screen.
 */
export function hiddenDifference(row: AttributeRow): { before: string; after: string } | null {
  const { before, after } = row;
  if (!before || !after || attributeValue(before) !== attributeValue(after)) return null;
  const fields = differences(before, after);
  if (!fields.length) return null;
  const text = (a: MlAttributeWire) =>
    fields
      .map(([key, label]) => `${label}: ${a[key] === '' ? '(vazio)' : (a[key] ?? '—')}`)
      .join(' · ');
  return { before: text(before), after: text(after) };
}
