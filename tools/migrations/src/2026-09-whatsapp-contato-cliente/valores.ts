import { coerceToMillis } from '@delfrance/core/datetime';

/** All data arrives losslessly encoded by codec.ts. Unknown fields stay opaque. */
export type Raw = Record<string, unknown>;

export class WhatsappMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WhatsappMigrationError';
  }
}

/** Strict structural equality: '01' != '1', null != absent, arrays keep order. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson((value as Raw)[key])}`)
      .join(',')}}`;
  }
  throw new WhatsappMigrationError('Valor não codificado no manifesto.');
}

export function equal(a: unknown, b: unknown): boolean {
  return a === undefined || b === undefined ? a === b : stableJson(a) === stableJson(b);
}

export const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
export const ms = (value: unknown): number | null => coerceToMillis(value);
