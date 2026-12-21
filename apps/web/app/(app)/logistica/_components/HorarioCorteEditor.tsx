'use client';

import { useEditorDeletion } from '@/lib/auth/savedDeletion';
import {
  ActionIcon,
  Box,
  Button,
  Fieldset,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
} from '@mantine/core';
import { IconArrowBackUp, IconTrash } from '@tabler/icons-react';
import { DIA_DA_SEMANA_LABELS, diaDaSemanaSchema, type DiaDaSemana } from '@delfrance/schemas';
import { DELETE_MARK, type FieldRenderProps } from '@delfrance/ui';
import { rootError, rowError, rowFieldError, validatedIndices } from './editorErrors';

/**
 * Editable rows of `intFrete.horarioDeCorte` — the cut-off schedule
 * `getPrazoDespacho` consumes. Same staged-deletion convention as
 * `FaixaCepEditor` (DELETE_MARK + `prepareForSave: stripMarkedForDeletion`).
 */
interface HorarioRow {
  diaDaSemana?: DiaDaSemana;
  horaDeCorte?: number | null;
  minutosDeCorte?: number | null;
  prazoDePostagem?: number | null;
  horaPostagem?: number | null;
  minutosPostagem?: number | null;
  [DELETE_MARK]?: boolean;
  [key: string]: unknown;
}

const EMPTY_ROW: HorarioRow = {
  diaDaSemana: 1,
  horaDeCorte: null,
  minutosDeCorte: null,
  prazoDePostagem: null,
  horaPostagem: null,
  minutosPostagem: null,
};

/**
 * The weekday the Select shows: the stored one when the schema accepts it,
 * otherwise NONE (absent, `null`, the text `'1'`, an out-of-range 9). Never a
 * Monday fallback — an edit saves the row as stored, so a fallback showed a
 * weekday the row did not have, and Select fires no change for the value it
 * already shows, so picking that Monday could never save it. Empty, the cell
 * carries the schema's own "required" message and any pick is a change.
 */
function diaExibido(dia: unknown): string | null {
  return diaDaSemanaSchema.safeParse(dia).success ? String(dia) : null;
}

const DIA_OPTIONS = (Object.entries(DIA_DA_SEMANA_LABELS) as [string, string][]).map(
  ([value, label]) => ({ value, label }),
);

function toRows(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/**
 * The fields of one stored row — what the row SHOWS, and what an edit of it
 * starts from. A row that is not an object (`null`, a string — imported shapes
 * the schema does not model) reads as the blank row "Adicionar horário" starts
 * from, instead of crashing the editor and with it every screen that mounts it.
 * It is kept verbatim until the operator edits or deletes it; then the edit
 * lands on that blank row, so the weekday the Select shows is the weekday
 * saved (Select fires no change for the value it already shows, so a row saved
 * without it could not be fixed by confirming it).
 */
function camposDe(row: unknown): HorarioRow {
  return row !== null && typeof row === 'object' ? (row as HorarioRow) : EMPTY_ROW;
}

export function HorarioCorteEditor({
  label,
  hint,
  value,
  onChange,
  onBlur,
  disabled,
  error,
  errorTree,
}: FieldRenderProps) {
  const { canRemove, mayRemove, newRow } = useEditorDeletion();
  const rows = toRows(value);

  const patchRow = (index: number, patch: Partial<HorarioRow>) => {
    if (patch[DELETE_MARK] && !mayRemove(rows[index])) return;
    onChange(rows.map((r, i) => (i === index ? { ...camposDe(r), ...patch } : r)));
  };

  const numberCell = (
    index: number,
    errIdx: number,
    marked: boolean,
    key: keyof HorarioRow & string,
    cellLabel: string,
    max: number,
  ) => (
    <NumberInput
      label={cellLabel}
      aria-label={`${cellLabel} ${index + 1}`}
      value={(camposDe(rows[index])[key] as number | null | undefined) ?? ''}
      onChange={(v) => patchRow(index, { [key]: typeof v === 'number' ? Math.trunc(v) : null })}
      onBlur={onBlur}
      disabled={disabled || marked}
      error={rowFieldError(errorTree, errIdx, key)}
      min={0}
      max={max}
      allowDecimal={false}
      w={92}
    />
  );

  // Validation runs on the value with marked rows stripped — see
  // FaixaCepEditor for the index-mapping rationale.
  const errIndices = validatedIndices(rows, DELETE_MARK);

  return (
    <Fieldset legend={label}>
      <Stack gap="sm">
        {hint && (
          <Text size="xs" c="dimmed">
            {hint}
          </Text>
        )}
        {rows.length === 0 && (
          <Text size="sm" c="dimmed">
            Nenhum horário de corte cadastrado.
          </Text>
        )}
        {rows.map((stored, i) => {
          const row = camposDe(stored);
          const marked = row[DELETE_MARK] === true;
          const errIdx = errIndices[i] ?? -1;
          const erroDaLinha = rowError(errorTree, errIdx);
          return (
            <Stack key={i} gap={4}>
              <Group align="flex-start" gap="xs" opacity={marked ? 0.45 : 1} wrap="nowrap">
                <Select
                  label="Dia da semana"
                  aria-label={`Dia da semana ${i + 1}`}
                  data={DIA_OPTIONS}
                  value={diaExibido(row.diaDaSemana)}
                  placeholder="Selecione"
                  onChange={(v) => {
                    if (v) patchRow(i, { diaDaSemana: Number(v) as DiaDaSemana });
                  }}
                  onBlur={onBlur}
                  disabled={disabled || marked}
                  error={rowFieldError(errorTree, errIdx, 'diaDaSemana')}
                  allowDeselect={false}
                  w={150}
                />
                {numberCell(i, errIdx, marked, 'horaDeCorte', 'Corte (h)', 23)}
                {numberCell(i, errIdx, marked, 'minutosDeCorte', 'Corte (min)', 59)}
                {numberCell(i, errIdx, marked, 'prazoDePostagem', 'Dias úteis', 31)}
                {numberCell(i, errIdx, marked, 'horaPostagem', 'Postagem (h)', 23)}
                {numberCell(i, errIdx, marked, 'minutosPostagem', 'Postagem (min)', 59)}
                <Box pt={25}>
                  {marked ? (
                    <Group gap={4} wrap="nowrap">
                      <Text size="xs" c="red" fw={500}>
                        Será excluído
                      </Text>
                      <ActionIcon
                        type="button"
                        variant="subtle"
                        aria-label={`Desfazer exclusão do horário ${i + 1}`}
                        onClick={() => patchRow(i, { [DELETE_MARK]: false })}
                        disabled={disabled}
                      >
                        <IconArrowBackUp size={16} />
                      </ActionIcon>
                    </Group>
                  ) : canRemove(stored) ? (
                    <ActionIcon
                      type="button"
                      variant="subtle"
                      color="red"
                      aria-label={`Excluir horário ${i + 1}`}
                      onClick={() => patchRow(i, { [DELETE_MARK]: true })}
                      disabled={disabled}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  ) : null}
                </Box>
              </Group>
              {erroDaLinha && (
                <Text size="xs" c="red">
                  {erroDaLinha}
                </Text>
              )}
            </Stack>
          );
        })}
        {rootError(errorTree, error) && (
          <Text size="xs" c="red">
            {rootError(errorTree, error)}
          </Text>
        )}
        <Group>
          <Button
            // Inside the ObjectView <form> an untyped button defaults to
            // type="submit" — row management must never submit.
            type="button"
            variant="light"
            size="xs"
            onClick={() => onChange([...rows, newRow(EMPTY_ROW)])}
            disabled={disabled}
          >
            Adicionar horário
          </Button>
        </Group>
      </Stack>
    </Fieldset>
  );
}
