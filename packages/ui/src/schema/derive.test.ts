import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { microsSinceEpoch, millisSinceEpoch } from '@delfrance/schemas';
import { buildEmptyDefaults, extractFieldsFromSchema } from './derive';

describe('extractFieldsFromSchema', () => {
  it('produces a descriptor per top-level key with default kinds', () => {
    const schema = z.object({
      nome: z.string(),
      idade: z.number(),
      ativo: z.boolean(),
    });
    const fields = extractFieldsFromSchema(schema);
    expect(fields.map((f) => f.key)).toEqual(['nome', 'idade', 'ativo']);
    expect(fields.map((f) => f.kind)).toEqual(['string', 'number', 'boolean']);
  });

  it('detects optional and nullable wrappers in either order', () => {
    const schema = z.object({
      a: z.string().nullable().optional(),
      b: z.string().optional().nullable(),
    });
    const fields = extractFieldsFromSchema(schema);
    const a = fields.find((f) => f.key === 'a')!;
    const b = fields.find((f) => f.key === 'b')!;
    expect(a.optional).toBe(true);
    expect(a.nullable).toBe(true);
    expect(b.optional).toBe(true);
    expect(b.nullable).toBe(true);
  });

  it('detects email, url, datetime as specialized string kinds', () => {
    const schema = z.object({
      e: z.string().email(),
      u: z.string().url(),
      d: z.string().datetime(),
    });
    const fields = extractFieldsFromSchema(schema);
    expect(fields.find((f) => f.key === 'e')!.kind).toBe('email');
    expect(fields.find((f) => f.key === 'u')!.kind).toBe('url');
    expect(fields.find((f) => f.key === 'd')!.kind).toBe('date');
  });

  it('detects integer for z.number().int()', () => {
    const schema = z.object({ n: z.number().int() });
    expect(extractFieldsFromSchema(schema)[0]!.kind).toBe('integer');
  });

  it('detects datetime kind + unit for the numeric-epoch builders', () => {
    // Proves the describe-JSON metadata the builders attach (on the preprocess
    // node) survives `.nullable().default()` and drives kind + unit detection,
    // so numeric-epoch fields render as date pickers, not bare integers.
    const schema = z.object({
      us: microsSinceEpoch('Criação').nullable().default(null),
      ms: millisSinceEpoch(),
    });
    const fields = extractFieldsFromSchema(schema);
    const us = fields.find((f) => f.key === 'us')!;
    expect(us.kind).toBe('datetime');
    expect(us.dateUnit).toBe('us');
    expect(us.label).toBe('Criação');
    const ms = fields.find((f) => f.key === 'ms')!;
    expect(ms.kind).toBe('datetime');
    expect(ms.dateUnit).toBe('ms');
  });

  it('keeps a refined string introspectable (Zod 4 refine stays in-class)', () => {
    // clienteSchema relies on this: `.refine()` must not wrap the ZodString
    // in a pipe/effects type, or kind/nullable detection would break.
    const schema = z.object({
      doc: z
        .string()
        .regex(/^[0-9A-Z]*$/)
        .refine((v) => v.length !== 1)
        .nullable()
        .default(null),
    });
    const f = extractFieldsFromSchema(schema)[0]!;
    expect(f.kind).toBe('string');
    expect(f.nullable).toBe(true);
  });

  it('returns ZodDate as date', () => {
    const schema = z.object({ d: z.date() });
    expect(extractFieldsFromSchema(schema)[0]!.kind).toBe('date');
  });

  it('detects enum and lists values', () => {
    const schema = z.object({ t: z.enum(['a', 'b', 'c']) });
    const f = extractFieldsFromSchema(schema)[0]!;
    expect(f.kind).toBe('enum');
    expect(f.enumValues).toEqual([
      { value: 'a', label: 'a' },
      { value: 'b', label: 'b' },
      { value: 'c', label: 'c' },
    ]);
  });

  it('detects object-based enums (Zod 4 unified z.enum)', () => {
    // In Zod 4, `z.nativeEnum` is removed — `z.enum` accepts either an
    // array of strings or an object mapping label → value, the latter
    // being the native-enum-style flow.
    const schema = z.object({ c: z.enum({ Red: 'red', Blue: 'blue' }) });
    const f = extractFieldsFromSchema(schema)[0]!;
    expect(f.kind).toBe('enum');
    expect(f.enumValues).toEqual([
      { value: 'red', label: 'Red' },
      { value: 'blue', label: 'Blue' },
    ]);
  });

  it('marks arrays, objects, and unknowns', () => {
    const schema = z.object({
      arr: z.array(z.string()),
      obj: z.object({ x: z.string() }),
      un: z.unknown(),
    });
    const map = Object.fromEntries(extractFieldsFromSchema(schema).map((f) => [f.key, f.kind]));
    expect(map).toEqual({ arr: 'array', obj: 'object', un: 'unknown' });
  });

  it('reads a plain-string describe() as label', () => {
    const schema = z.object({ nome: z.string().describe('Razão social') });
    expect(extractFieldsFromSchema(schema)[0]!.label).toBe('Razão social');
  });

  it('reads a JSON describe() for reference fields', () => {
    const schema = z.object({
      clienteId: z
        .string()
        .describe('{"label":"Cliente","kind":"reference","collection":"clientes"}'),
    });
    const f = extractFieldsFromSchema(schema)[0]!;
    expect(f.kind).toBe('reference');
    expect(f.label).toBe('Cliente');
    expect(f.referenceCollection).toBe('clientes');
  });

  it('humanizes snake/camel case keys when no describe is set', () => {
    const schema = z.object({
      cpf_cnpj: z.string(),
      nomeCompleto: z.string(),
    });
    const map = Object.fromEntries(extractFieldsFromSchema(schema).map((f) => [f.key, f.label]));
    expect(map['cpf_cnpj']).toBe('Cpf cnpj');
    expect(map['nomeCompleto']).toBe('Nome Completo');
  });

  it('unwraps ZodDefault', () => {
    const schema = z.object({ s: z.string().default('x') });
    const f = extractFieldsFromSchema(schema)[0]!;
    expect(f.kind).toBe('string');
  });
});

describe('buildEmptyDefaults', () => {
  it('gives a z.null() field (a transient UI anchor) a null default, like a nullable one', () => {
    const schema = z.object({
      ancora: z.null().default(null),
      talvez: z.string().nullable().default(null),
    });
    expect(buildEmptyDefaults(extractFieldsFromSchema(schema))).toEqual({
      ancora: null,
      talvez: null,
    });
  });

  // A legacy produto never stored `propagatePriceToChildren` (`.default(true)`);
  // when `parseSoftRead` falls back to the raw doc, THIS value fills the gap, so
  // a hardcoded `false` showed price propagation OFF against the server's `true`.
  it('a boolean with a declared `.default(true)` defaults to true, wherever the wrapper sits', () => {
    const schema = z.object({
      propaga: z.boolean().default(true),
      ativoOpcional: z.boolean().default(true).optional(),
    });
    expect(buildEmptyDefaults(extractFieldsFromSchema(schema))).toEqual({
      propaga: true,
      ativoOpcional: true,
    });
  });

  it('EQUAL pair: `.default(false)` and a bare boolean both default to false', () => {
    const schema = z.object({ desligado: z.boolean().default(false), nu: z.boolean() });
    expect(buildEmptyDefaults(extractFieldsFromSchema(schema))).toEqual({
      desligado: false,
      nu: false,
    });
  });

  it('NEAR-MISS: a nullable boolean defaulting to null stays null, never coerced to a boolean', () => {
    const schema = z.object({ talvez: z.boolean().nullable().default(null) });
    expect(buildEmptyDefaults(extractFieldsFromSchema(schema))).toEqual({ talvez: null });
  });

  it('records the declared default on the descriptor only when one exists', () => {
    const [comDefault, semDefault] = extractFieldsFromSchema(
      z.object({ a: z.boolean().default(true), b: z.boolean() }),
    );
    expect(comDefault?.defaultValue).toBe(true);
    expect(Object.hasOwn(semDefault!, 'defaultValue')).toBe(false);
  });

  it('NEAR-MISS: a required number with no default stays ABSENT (a real validation error at submit)', () => {
    const schema = z.object({ ancora: z.null().default(null), n: z.number() });
    const out = buildEmptyDefaults(extractFieldsFromSchema(schema));
    expect(out).toEqual({ ancora: null });
    expect(Object.hasOwn(out, 'n')).toBe(false);
  });
});
