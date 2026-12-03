import type { ZodObject, ZodRawShape, ZodTypeAny } from 'zod';
import { parseZodDescription } from './describe';
import type { FieldDescriptor, FieldKind } from './types';

interface Unwrapped {
  inner: ZodTypeAny;
  optional: boolean;
  nullable: boolean;
  /** True when a `.default()` wrapper was found; its value is `defaultValue`. */
  hasDefault: boolean;
  defaultValue: unknown;
}

interface ZodInternalDef {
  type?: string;
  innerType?: ZodTypeAny;
  /** Zod 4 `ZodDefault`: a getter that returns the declared default. */
  defaultValue?: unknown;
  checks?: Array<{ _zod?: { def?: { check?: string; format?: string } } }>;
  entries?: Record<string, string | number>;
}

function defOf(t: ZodTypeAny): ZodInternalDef {
  return (t as unknown as { def?: ZodInternalDef }).def ?? {};
}

/** Strip Optional/Nullable/Default wrappers, recording the modifiers. */
function unwrap(type: ZodTypeAny): Unwrapped {
  let cur = type;
  let optional = false;
  let nullable = false;
  let hasDefault = false;
  let defaultValue: unknown = undefined;
  // Multiple levels of wrappers are possible (e.g. `.nullable().optional()`).
  for (let i = 0; i < 8; i += 1) {
    const def = defOf(cur);
    if (def.type === 'optional' && def.innerType) {
      optional = true;
      cur = def.innerType;
      continue;
    }
    if (def.type === 'nullable' && def.innerType) {
      nullable = true;
      cur = def.innerType;
      continue;
    }
    if (def.type === 'default' && def.innerType) {
      // The outermost `.default()` is the one a parse applies, so keep the first.
      if (!hasDefault) {
        hasDefault = true;
        defaultValue = def.defaultValue;
      }
      cur = def.innerType;
      continue;
    }
    break;
  }
  return { inner: cur, optional, nullable, hasDefault, defaultValue };
}

function humanizeKey(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());
}

function detectStringKind(def: ZodInternalDef): FieldKind {
  // Zod 4 records format-style checks under `check === 'string_format'`
  // with the specific format on `def.format` (e.g. 'email', 'datetime').
  for (const check of def.checks ?? []) {
    const cdef = check?._zod?.def;
    if (!cdef) continue;
    if (cdef.check === 'string_format') {
      if (cdef.format === 'email') return 'email';
      if (cdef.format === 'url') return 'url';
      if (cdef.format === 'datetime' || cdef.format === 'date') return 'date';
    }
  }
  return 'string';
}

function detectKind(inner: ZodTypeAny, override?: string): FieldKind {
  if (override) {
    const valid: FieldKind[] = [
      'string',
      'longText',
      'email',
      'tel',
      'url',
      'number',
      'integer',
      'currency',
      'boolean',
      'enum',
      'date',
      'datetime',
      'reference',
      'array',
      'object',
      'unknown',
    ];
    if ((valid as string[]).includes(override)) return override as FieldKind;
  }
  const def = defOf(inner);
  switch (def.type) {
    case 'string':
      return detectStringKind(def);
    case 'number': {
      // `z.number().int()` lands in checks as { check: 'number_format', format: 'safeint' }.
      const isInt = (def.checks ?? []).some(
        (c) => c?._zod?.def?.check === 'number_format' && c?._zod?.def?.format === 'safeint',
      );
      return isInt ? 'integer' : 'number';
    }
    case 'boolean':
      return 'boolean';
    case 'date':
      return 'date';
    case 'enum':
      return 'enum';
    case 'array':
      return 'array';
    case 'object':
      return 'object';
    case 'unknown':
      return 'unknown';
    case undefined:
    default:
      return 'unknown';
  }
}

function deriveEnumValues(inner: ZodTypeAny): Array<{ value: string; label: string }> | undefined {
  const def = defOf(inner);
  if (def.type !== 'enum' || !def.entries) return undefined;
  // Optional human-readable labels attached at the schema level via
  // `.meta({ labels: { ... } })`. Without it we fall back to the enum
  // key, which is fine for codes like UF but not for `'0' | '1' | '2'`.
  const labels = (
    inner as { meta?: () => { labels?: Record<string, string> } | undefined }
  ).meta?.()?.labels;
  return Object.entries(def.entries).map(([k, v]) => ({
    value: String(v),
    label: labels?.[String(v)] ?? k,
  }));
}

/**
 * Inspect a Zod object and produce one `FieldDescriptor` per top-level key.
 * Drives both the TableView column list and the ObjectView field renderer.
 *
 * Heads up: returns descriptors in declaration order (Object.keys on the
 * Zod shape preserves insertion order in V8).
 */
export function extractFieldsFromSchema<T extends ZodRawShape>(
  schema: ZodObject<T>,
): FieldDescriptor[] {
  const shape = schema.shape as ZodRawShape;
  const out: FieldDescriptor[] = [];
  for (const key of Object.keys(shape)) {
    const raw = shape[key] as ZodTypeAny;
    const { inner, optional, nullable, hasDefault, defaultValue } = unwrap(raw);
    // Description can live on either the wrapper or the inner type; check
    // the wrapper first since `.describe()` is usually chained last.
    const wrapDesc = parseZodDescription(raw);
    const desc = wrapDesc.label !== undefined ? wrapDesc : parseZodDescription(inner);
    const kind = detectKind(inner, desc.kind);
    out.push({
      key,
      kind,
      optional,
      nullable,
      label: desc.label ?? humanizeKey(key),
      hint: desc.hint,
      enumValues: deriveEnumValues(inner),
      referenceCollection: kind === 'reference' ? desc.collection : undefined,
      dateUnit: kind === 'datetime' ? (desc.unit ?? 'ms') : undefined,
      ...(hasDefault ? { defaultValue } : {}),
      zodType: inner,
    });
  }
  return out;
}

/**
 * Build a defaults object for `react-hook-form`'s `defaultValues`. After the
 * schema sweep every nullable field has `.default(null)` baked in, so calling
 * `schema.parse({})` would also work — but consumers (TableView/ObjectView)
 * already have descriptors in hand and want to merge over caller-provided
 * defaults, so deriving from descriptors stays cheap and explicit.
 *
 *  - nullable fields, and `z.null()` fields → `null` (RHF treats this as "value
 *    present, equal to null")
 *  - object fields → a nested defaults object (recursion) so Mantine inputs
 *    inside the fieldset start controlled
 *  - boolean → its declared `.default()` when that is a boolean, else `false`.
 *    ⚠️ The declared default matters on EDIT too, not just on create:
 *    `parseSoftRead` returns the RAW document when it fails the schema, so no
 *    Zod default is applied and a field the document never stored falls through
 *    to THIS value. A legacy Flutter produto has no `propagatePriceToChildren`
 *    (`.default(true)`, and every server reader treats a missing value as
 *    `true`), and a hardcoded `false` here made the editor show its price
 *    propagation OFF, disagreeing with the server.
 *  - text-ish strings → `''` (Mantine inputs reject `undefined` controlled value)
 *  - everything else → left out; required-without-default surfaces a real
 *    validation error at submit, which is the intended behavior.
 */
export function buildEmptyDefaults(descriptors: FieldDescriptor[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const d of descriptors) {
    // A `z.null()` field — the transient UI anchors (`mercadoLivre: z.null().default(null)`)
    // — can only ever hold `null`. Without a default here its key is absent from
    // RHF's defaults while its Controller registers it as `undefined`, and RHF's
    // `isDirty` compares key COUNTS: the first edit then leaves the form dirty
    // for good, even after it is reverted.
    if (d.nullable || defOf(d.zodType).type === 'null') {
      out[d.key] = null;
    } else if (d.kind === 'object') {
      out[d.key] = buildEmptyDefaults(extractFieldsFromSchema(d.zodType as ZodObject<ZodRawShape>));
    } else if (
      d.kind === 'string' ||
      d.kind === 'longText' ||
      d.kind === 'email' ||
      d.kind === 'tel' ||
      d.kind === 'url'
    ) {
      out[d.key] = '';
    } else if (d.kind === 'boolean') {
      out[d.key] = typeof d.defaultValue === 'boolean' ? d.defaultValue : false;
    }
  }
  return out;
}
