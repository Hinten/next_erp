'use client';

import { useState } from 'react';
import { Button, Group, Paper, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import {
  IconFileInvoice,
  IconReceiptRefund,
  IconSearch,
  IconShoppingBag,
  IconTruck,
} from '@tabler/icons-react';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  buscarDevolucoes,
  erroReferencia,
  lerReferencia,
  modos,
  type Modo,
} from './referenciaDevolucaoBusca';

const opcoes = [
  { value: 'pedido', icon: IconShoppingBag, hint: 'VEN-42 ou ID do marketplace' },
  { value: 'nfe', icon: IconFileInvoice, hint: 'Número ou chave de 44 dígitos' },
  { value: 'transporte', icon: IconTruck, hint: 'ID do envio ou código de rastreio' },
] as const;
const segmentos = opcoes.map(({ value, icon: Icon }) => ({
  value,
  label: (
    <Group gap={4} wrap="nowrap" justify="center">
      <Icon size={16} aria-hidden />
      {modos[value]}
    </Group>
  ),
}));

interface Props {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}

export function ReferenciaDevolucaoFilter({ value, onChange, loading }: Props) {
  const inicial = lerReferencia(value);
  const [modo, setModo] = useState(inicial.modo);
  const [termo, setTermo] = useState(inicial.termo);
  const [erro, setErro] = useState<string>();
  const limpar = () => {
    setTermo('');
    setErro(undefined);
    onChange('');
  };
  return (
    <Paper withBorder radius="md" p="sm">
      <form
        role="search"
        aria-label="Referência da devolução"
        onSubmit={(event) => {
          event.preventDefault();
          const texto = termo.trim();
          const mensagem = erroReferencia(modo, texto);
          setErro(mensagem);
          if (!mensagem) onChange(modo + ':' + texto);
        }}
      >
        <Stack gap="xs">
          <Group gap={6} c="var(--mantine-primary-color-filled)">
            <IconReceiptRefund size={18} aria-hidden />
            <Text size="sm" fw={600} c="var(--mantine-color-text)">
              Referência da devolução
            </Text>
          </Group>
          <Group gap="xs" align="flex-start">
            <SegmentedControl
              size="xs"
              radius="md"
              data={segmentos}
              value={modo}
              onChange={(next) => {
                setModo(next as Modo);
                setTermo('');
                setErro(undefined);
              }}
            />
            <TextInput
              flex="1 1 250px"
              miw={0}
              size="sm"
              aria-label={modos[modo] + ' de origem'}
              placeholder={opcoes.find((item) => item.value === modo)?.hint}
              inputMode={modo === 'nfe' ? 'numeric' : 'text'}
              value={termo}
              error={erro}
              onChange={(event) => {
                setTermo(event.currentTarget.value);
                setErro(undefined);
              }}
            />
            <Group gap={4} wrap="nowrap">
              <Button
                type="submit"
                loading={loading && value === modo + ':' + termo.trim()}
                leftSection={<IconSearch size={16} aria-hidden />}
              >
                Buscar
              </Button>
              <Button
                type="button"
                variant="subtle"
                color="gray"
                onClick={limpar}
                disabled={!value && !termo && !erro}
              >
                Limpar
              </Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Paper>
  );
}

export const buscaReferenciaDevolucao = {
  renderControl: (props: Props) => <ReferenciaDevolucaoFilter key={props.value} {...props} />,
  formatChip: (value: string) => {
    const { modo, termo } = lerReferencia(value);
    return modos[modo] + ' de origem · ' + termo;
  },
  emptyMessage: 'Nenhuma devolução encontrada. Confira a referência da venda e os filtros ativos.',
  resolveIds: (value: string) => buscarDevolucoes(getFirebaseFirestore(), value),
  toFilters: () => [],
};
