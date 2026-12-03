'use client';

import { DatePickerInput } from '@mantine/dates';
import type { FieldRenderProps } from '@delfrance/ui';

const DATA_CIVIL = /^\d{4}-\d{2}-\d{2}$/;

/**
 * `renderInput` for a `dataCivilSchema` field — a DAY stored as the civil text
 * `YYYY-MM-DD`, with no time and no timezone. First consumer:
 * `filial.inicioAtividade` (#1562).
 *
 * Exists because the generic `kind: 'date'` renderer in `@delfrance/ui`
 * promotes the picker's day to a full ISO datetime (`…T00:00:00.000Z`), which
 * `dataCivilSchema` rejects — and which is the very UTC-midnight value the
 * civil date was chosen to avoid (21:00 of the previous day in São Paulo).
 * Mantine 9's `DatePickerInput` already speaks `YYYY-MM-DD` strings, so the
 * value passes through untouched in both directions.
 *
 * A stored value that is not a civil date shows as empty rather than being
 * coerced into one: the schema owns what a valid value is, and a guessed day
 * here would be saved on the next edit as if someone had typed it.
 */
export function DataCivilInput({
  value,
  onChange,
  onBlur,
  error,
  label,
  hint,
  disabled,
}: FieldRenderProps) {
  const atual = typeof value === 'string' && DATA_CIVIL.test(value) ? value : null;
  return (
    <DatePickerInput
      label={label}
      description={hint}
      valueFormat="DD/MM/YYYY"
      placeholder="Não informada"
      clearable
      clearButtonProps={{ 'aria-label': 'Limpar data' }}
      value={atual}
      onChange={(next) => onChange(next ?? null)}
      onBlur={onBlur}
      error={error}
      disabled={disabled}
    />
  );
}
