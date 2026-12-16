'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  CloseButton,
  Combobox,
  InputBase,
  Loader,
  ScrollArea,
  Stack,
  Text,
  useCombobox,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { pesquisarProdutos } from '@/lib/produtos/pesquisaProduto';
import type { DocumentReference, Firestore } from 'firebase/firestore';
import { useDocSnapshot } from '@delfrance/data/hooks';
import type { Produto } from '@delfrance/schemas';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';

const PAGE_SIZE = 20;

export interface ProdutoPickerResult {
  ref: DocumentReference<Produto>;
  id: string;
  data: Produto;
}

export interface ProdutoPickerProps {
  db: Firestore;
  value: unknown;
  onChange: (next: ProdutoPickerResult | null) => void;
  label?: string;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  placeholder?: string;
}

export function ProdutoPicker({
  db,
  value,
  onChange,
  label = 'Produto',
  required,
  disabled,
  error,
  placeholder = 'Buscar produto…',
}: ProdutoPickerProps) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
  });

  const [search, setSearch] = useState('');
  const [debouncedSearch] = useDebouncedValue(search, 250);

  const currentRef = useMemo(() => {
    const r = dereferenceOuterRef(db, value);
    return r ? produtoCollection.docRef(db, {}, r.id) : null;
  }, [db, value]);
  const { data: currentDoc, loading: loadingCurrent } = useDocSnapshot(currentRef);
  const currentLabel = currentDoc?.data.nome ?? '';

  const term = debouncedSearch.trim();
  const pending = term !== search.trim();
  const query = useQuery({
    queryKey: ['produtosPicker', term],
    queryFn: async ({ signal }) => {
      const { rows } = await pesquisarProdutos(db, term, { limit: PAGE_SIZE, signal });
      return rows.map((row) => ({ ...row, ref: produtoCollection.docRef(db, {}, row.id) }));
    },
    enabled: combobox.dropdownOpened && !pending,
  });

  useEffect(() => {
    if (!combobox.dropdownOpened) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs the input to the selected label while the dropdown is closed
      setSearch(currentLabel);
    }
  }, [currentLabel, combobox.dropdownOpened]);

  const rows = pending || query.isError ? [] : (query.data ?? []);

  return (
    <Combobox
      store={combobox}
      onOptionSubmit={(optionId) => {
        const row = rows.find((r) => r.id === optionId);
        if (row) {
          onChange({
            ref: row.ref as DocumentReference<Produto>,
            id: row.id,
            data: row.data,
          });
          setSearch(row.data.nome);
        }
        combobox.closeDropdown();
      }}
      disabled={disabled}
    >
      <Combobox.Target>
        <InputBase
          label={label}
          required={required}
          disabled={disabled}
          error={error ?? (combobox.dropdownOpened && !pending ? query.error?.message : undefined)}
          rightSection={
            // Gate the fetch-loader on THIS picker being open. The query key is
            // shared across all picker instances (same search), so TanStack's
            // `isFetching` is shared too — without this, opening one picker shows
            // the Loader on every other picker on the screen.
            loadingCurrent || ((pending || query.isFetching) && combobox.dropdownOpened) ? (
              <Loader size={16} />
            ) : currentRef ? (
              <CloseButton
                size="sm"
                aria-label="Limpar"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onChange(null);
                  setSearch('');
                }}
              />
            ) : (
              <Combobox.Chevron />
            )
          }
          rightSectionPointerEvents={currentRef ? 'auto' : 'none'}
          value={search}
          onChange={(e) => {
            setSearch(e.currentTarget.value);
            combobox.openDropdown();
            combobox.updateSelectedOptionIndex();
          }}
          onClick={() => combobox.openDropdown()}
          onFocus={() => combobox.openDropdown()}
          onBlur={() => combobox.closeDropdown()}
          placeholder={placeholder}
        />
      </Combobox.Target>

      <Combobox.Dropdown>
        {/* Scroll the options so a full page of results isn't clipped. */}
        <ScrollArea.Autosize mah={280} type="scroll">
          <Combobox.Options>
            {(pending || query.isLoading) && <Combobox.Empty>Carregando…</Combobox.Empty>}
            {!pending && !query.isError && !query.isLoading && rows.length === 0 && (
              <Combobox.Empty>Nenhum produto encontrado.</Combobox.Empty>
            )}
            {rows.map((row) => (
              <Combobox.Option key={row.id} value={row.id}>
                <Stack gap={0}>
                  <Text size="sm">{row.data.nome}</Text>
                  {row.data.sku && (
                    <Text size="xs" c="dimmed">
                      SKU: {row.data.sku}
                    </Text>
                  )}
                </Stack>
              </Combobox.Option>
            ))}
          </Combobox.Options>
        </ScrollArea.Autosize>
      </Combobox.Dropdown>
    </Combobox>
  );
}
