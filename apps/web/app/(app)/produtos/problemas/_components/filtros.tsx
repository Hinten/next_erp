'use client';

import { useMemo, useState } from 'react';
import { Box, Button, Group, Select, Stack, Text, TextInput } from '@mantine/core';
import { INTEGRACAO_TIPO, INTEGRACAO_TIPO_LABELS, type IntegracaoTipo } from '@delfrance/schemas';
import type { ColumnFilterValue } from '@delfrance/ui';
import type { UseIntegracoesResult } from '@/lib/data/useIntegracoes';

interface FiltroProps {
  value: ColumnFilterValue | undefined;
  onChange: (next: ColumnFilterValue | undefined) => void;
}

/** The channels that report listing problems. */
const TIPOS_COM_PROBLEMAS: ReadonlySet<IntegracaoTipo> = new Set([
  INTEGRACAO_TIPO.mercadoLivre,
  INTEGRACAO_TIPO.shopee,
  INTEGRACAO_TIPO.amazon,
]);

/** Filter by account. `contaId` holds the bare integração id, so the match is exact. */
export function FiltroDeConta({
  integracoes,
  value,
  onChange,
}: FiltroProps & { integracoes: Pick<UseIntegracoesResult, 'rows' | 'status'> }) {
  const { rows, status } = integracoes;
  const opcoes = useMemo(
    () =>
      rows
        .filter((r) => TIPOS_COM_PROBLEMAS.has(r.data.tipo as IntegracaoTipo))
        .map((r) => ({
          value: r.id,
          label:
            `${r.data.nome} (${INTEGRACAO_TIPO_LABELS[r.data.tipo as IntegracaoTipo]})` +
            (r.data.ativo ? '' : ' — inativo'),
        })),
    [rows],
  );
  return (
    <Box miw={280}>
      <Stack gap="xs">
        {status === 'error' ? (
          // Never an empty dropdown: it would read as "there are no accounts".
          <Text size="xs" c="dimmed">
            Sem permissão para ler os canais de venda.
          </Text>
        ) : (
          <Select
            label="Conta"
            placeholder={status === 'pending' ? 'Carregando…' : 'Todas'}
            data={opcoes}
            value={typeof value?.value === 'string' ? value.value : null}
            disabled={status === 'pending'}
            onChange={(next) => onChange(next ? { op: 'eq', value: next } : undefined)}
            searchable
            clearable
            nothingFoundMessage="Nenhuma conta encontrada"
            // Inline: an option click in a portal closes the surrounding popover.
            comboboxProps={{ withinPortal: false }}
          />
        )}
        <Limpar onChange={onChange} />
      </Stack>
    </Box>
  );
}

/** Filter by the marketplace's own code, exactly as it sent it. */
export function FiltroDeCodigo({ value, onChange }: FiltroProps) {
  const [texto, setTexto] = useState(typeof value?.value === 'string' ? value.value : '');
  const aplicar = () => {
    const codigo = texto.trim();
    onChange(codigo === '' ? undefined : { op: 'array-contains', value: codigo });
  };
  return (
    <Box miw={280}>
      <Stack gap="xs">
        <TextInput
          label="Código do problema"
          description="Exatamente como aparece na linha"
          value={texto}
          onChange={(e) => setTexto(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') aplicar();
          }}
        />
        <Group justify="flex-end" gap="xs">
          <Button
            size="xs"
            variant="subtle"
            onClick={() => {
              setTexto('');
              onChange(undefined);
            }}
          >
            Limpar
          </Button>
          <Button size="xs" onClick={aplicar}>
            Aplicar
          </Button>
        </Group>
      </Stack>
    </Box>
  );
}

function Limpar({ onChange }: Pick<FiltroProps, 'onChange'>) {
  return (
    <Group justify="flex-end" gap="xs">
      <Button size="xs" variant="subtle" onClick={() => onChange(undefined)}>
        Limpar
      </Button>
    </Group>
  );
}
