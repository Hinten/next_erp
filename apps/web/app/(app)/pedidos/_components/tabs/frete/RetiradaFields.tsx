'use client';

import { Group, Stack } from '@mantine/core';
import type { Firestore } from 'firebase/firestore';
import { FreteDateTimeField, FreteNumberField, type PedidoFormHandle } from './fields';
import { TransportadoraFields } from './TransportadoraFields';
import { VolumesEditor } from './VolumesEditor';

export function RetiradaFields({
  form,
  db,
  disabled,
}: {
  form: PedidoFormHandle;
  db: Firestore;
  disabled?: boolean;
}) {
  return (
    <Stack gap="sm">
      <VolumesEditor form={form} db={db} disabled={disabled} />

      <Group gap="xs" grow align="end">
        <FreteNumberField
          form={form}
          name="valorCobrado"
          label="Valor cobrado"
          description="Valor cobrado do cliente"
          disabled={disabled}
        />
        <FreteNumberField
          form={form}
          name="custoCalculado"
          label="Custo calculado"
          disabled={disabled}
        />
        <FreteNumberField form={form} name="custoFinal" label="Custo final" disabled={disabled} />
      </Group>

      <Group gap="xs" grow align="end">
        <FreteDateTimeField
          form={form}
          name="dataPrevisaoEntrega"
          label="Previsão de entrega"
          disabled={disabled}
        />
        <FreteDateTimeField
          form={form}
          name="dataEntrega"
          label="Data de entrega"
          disabled={disabled}
        />
        <FreteNumberField
          form={form}
          name="prazoExtra"
          label="Prazo extra (dias)"
          decimalScale={0}
          disabled={disabled}
        />
      </Group>

      <TransportadoraFields form={form} disabled={disabled} />
    </Stack>
  );
}
