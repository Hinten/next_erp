'use client';

import { useMemo, useState } from 'react';
import { Button, Combobox, Group, Loader, ScrollArea, Text, useCombobox } from '@mantine/core';
import { IconCheck, IconChevronDown, IconUser, IconUserCircle } from '@tabler/icons-react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { httpsCallable } from 'firebase/functions';
import {
  vendedorPedidoPredicado,
  vendedoresPedidoSchema,
  vendedorUidSchema,
} from '@delfrance/schemas';
import type { TablePresetFilter } from '@delfrance/ui';
import { useAuth } from '@/lib/auth/useAuth';
import { getFirebaseFunctions } from '@/lib/firebase/client';

function directory(uid: string | undefined) {
  return queryOptions({
    queryKey: ['vendedoresPedido', uid],
    queryFn: async () => {
      const call = httpsCallable<Record<string, never>, unknown>(
        getFirebaseFunctions(),
        'listarVendedoresPedido',
      );
      return vendedoresPedidoSchema.parse((await call({})).data);
    },
    staleTime: 60_000,
    retry: false,
  });
}

type Props = Parameters<NonNullable<TablePresetFilter['renderToolbar']>>[0] & {
  uid: string | undefined;
};

function VendedorFiltro({ value, onChange, uid }: Props) {
  const [search, setSearch] = useState('');
  const store = useCombobox({
    onDropdownOpen: () => store.focusSearchInput(),
    onDropdownClose: () => {
      store.resetSelectedOption();
      setSearch('');
      store.focusTarget();
    },
  });
  const selected = value?.value;
  const { data, isPending, isError, refetch } = useQuery({
    ...directory(uid),
    enabled: !!uid && (store.dropdownOpened || (!!selected && selected !== uid)),
  });
  const term = search.trim().toLocaleLowerCase('pt-BR');
  const options = data?.filter(({ nome }) => nome.toLocaleLowerCase('pt-BR').includes(term)) ?? [];
  const duplicates = useMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const { nome } of data ?? []) {
      if (seen.has(nome)) repeated.add(nome);
      seen.add(nome);
    }
    return repeated;
  }, [data]);

  return (
    <Combobox
      store={store}
      width={300}
      position="bottom-start"
      shadow="md"
      onOptionSubmit={(id) => {
        onChange(id === selected ? undefined : { op: 'eq', value: id });
        store.closeDropdown();
      }}
    >
      <Combobox.Target>
        <Button
          variant={value ? 'light' : 'default'}
          size="compact-sm"
          leftSection={<IconUser size={16} />}
          rightSection={<IconChevronDown size={14} />}
          onClick={() => store.toggleDropdown()}
        >
          Vendedor
        </Button>
      </Combobox.Target>
      <Combobox.Dropdown maw="calc(100vw - 24px)">
        <Combobox.Search
          placeholder="Buscar vendedor..."
          aria-label="Buscar vendedor"
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            store.resetSelectedOption();
          }}
        />
        <Combobox.Options>
          {!term && uid && (
            <Combobox.Option value={uid} active={selected === uid}>
              <Group gap="xs" c="var(--mantine-primary-color-light-color)">
                <IconUserCircle size={18} />
                <Text size="sm" fw={600}>
                  Meus pedidos
                </Text>
                {selected === uid && <IconCheck size={16} />}
              </Group>
            </Combobox.Option>
          )}
          <ScrollArea.Autosize mah="min(280px, 40vh)">
            {options
              .filter(({ uid: id }) => term || id !== uid)
              .map(({ uid: id, nome }) => (
                <Combobox.Option key={id} value={id} active={selected === id}>
                  <Group justify="space-between" wrap="nowrap" gap="xs">
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                      {nome}
                      {duplicates.has(nome) && (
                        <Text span c="dimmed" size="xs">
                          {' '}
                          · {id.slice(-8)}
                        </Text>
                      )}
                    </Text>
                    {selected === id && <IconCheck size={16} />}
                  </Group>
                </Combobox.Option>
              ))}
          </ScrollArea.Autosize>
          {isPending ? (
            <Combobox.Empty>
              <Loader size="xs" aria-label="Carregando vendedores" />
            </Combobox.Empty>
          ) : isError ? (
            <Combobox.Empty>Não foi possível carregar os vendedores.</Combobox.Empty>
          ) : (
            !options.length && <Combobox.Empty>Nenhum vendedor encontrado</Combobox.Empty>
          )}
        </Combobox.Options>
        {(isError || value) && (
          <Combobox.Footer>
            <Group justify="space-between">
              {isError && (
                <Button variant="subtle" size="compact-sm" onClick={() => void refetch()}>
                  Tentar novamente
                </Button>
              )}
              {value && (
                <Button
                  variant="subtle"
                  size="compact-sm"
                  onClick={() => {
                    onChange(undefined);
                    store.closeDropdown();
                  }}
                >
                  Limpar vendedor
                </Button>
              )}
            </Group>
          </Combobox.Footer>
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
}

export function useVendedorPreset(): TablePresetFilter {
  const { user } = useAuth();
  const uid = user?.uid;
  // Observe the picker's cache for chip labels without fetching on list mount.
  const { data } = useQuery({ ...directory(uid), enabled: false });
  return useMemo<TablePresetFilter>(
    () => ({
      key: 'vendedor',
      label: 'Vendedor',
      renderToolbar: (props) => <VendedorFiltro {...props} uid={uid} />,
      formatValue: (raw) => {
        const id = vendedorUidSchema.safeParse(raw);
        if (!id.success) return 'Filtro inválido';
        if (id.data === uid) return 'Meus pedidos';
        return data?.find((row) => row.uid === id.data)?.nome ?? `Usuário ${id.data.slice(-8)}`;
      },
      resolve: (filter) => {
        const id = vendedorUidSchema.safeParse(filter.value);
        return filter.op === 'eq' && id.success
          ? { predicate: vendedorPedidoPredicado(id.data) }
          : { error: 'O filtro de vendedor é inválido. Remova-o para consultar os pedidos.' };
      },
    }),
    [data, uid],
  );
}
