'use client';

import type { Firestore } from 'firebase/firestore';
import { documentoCliente } from '@/lib/clientes/documento';
import { useState } from 'react';
import { Anchor, Button, Stack } from '@mantine/core';
import { IconExternalLink } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { RECENCY_SORT, type Cliente } from '@delfrance/schemas';
import { buscarClientesPorTelefone, describeClienteOption } from './clientePhoneSearch';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { lookupByValue } from '@/lib/data/lookupByValue';
import { refDeClienteOuNull } from '@/lib/data/readClienteByRef';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { usePermission } from '@/lib/auth';
import { CollectionSelect } from '@/components/collection-select/CollectionSelect';
import { ClienteQuickCreateModal } from './ClienteQuickCreateModal';

/**
 * Optimized cliente selector — the shared picker for every field that
 * references a cliente (pedido Principal, Frete "Quem recebe", …).
 *
 * - Initial load capped at **5** docs, ordered by recency
 *   (`ultimaModificacao desc, timestamp desc` — `clienteSchema` already
 *   carries the stamp; pipeline sorts treat a missing field as null, so
 *   legacy Flutter-written clientes sort last instead of being excluded).
 * - Valid CPF/CNPJ terms use only indexed equality. Other typing triggers the pipeline **regex** search (case/accent-insensitive
 *   `regexContains`) across nome, CPF/CNPJ, idEstrangeiro, e-mail and
 *   telefone — any cliente is reachable regardless of the 5-doc initial
 *   window.
 * - Emits the Flutter-ODM doc-path string `documents/clientes/<id>` for every
 *   cliente ref (`clientePedidoOuterRef`, `clienteRecebedorOuterReference`, …).
 * - "+ Novo cliente" opens the quick-create modal (issue #143): minimal
 *   fields, dedup by CPF/CNPJ/idEstrangeiro (blocking) and telefone/e-mail
 *   (warning); on create or on picking an existing candidate the cliente is
 *   emitted into the form. Gated on the cliente write permission.
 */

const INITIAL_LIMIT = 5;
const SEARCH_FIELDS = ['nome', 'cpf_cnpj', 'idEstrangeiro', 'email', 'telefone'];

/**
 * A valid CPF/CNPJ is answered by exact equality alone — one-shot, like the
 * phone search: a live `cpf_cnpj ==` Listen walked all of `clientes` on
 * Firestore Enterprise (131,582 docs, 138k read units and 20.8 s for a miss,
 * measured on production). Rows are RAW, like the primary pipeline's.
 */
const BUSCA_POR_DOCUMENTO = {
  match: documentoCliente,
  run: async (db: Firestore, cpf_cnpj: string, max: number) => {
    const rows = await lookupByValue(db, {
      source: { collection: clienteCollection },
      where: { field: 'cpf_cnpj', op: '==', value: cpf_cnpj },
      limit: max,
    });
    return rows.map((r) => ({ id: r.id, data: r.data as Cliente }));
  },
};

export interface ClientePickerProps {
  /** RHF field path — keys the per-instance "Recentes" cache. */
  fieldName: string;
  value: unknown;
  /** Emits a `documents/clientes/<id>` doc-path string, or null. */
  onChange: (next: unknown) => void;
  onBlur?: () => void;
  label?: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  allowCreate?: boolean;
  showCustomerLink?: boolean;
}

export function ClientePicker({
  fieldName,
  value,
  onChange,
  onBlur,
  label = 'Cliente',
  hint,
  required,
  disabled,
  error,
  allowCreate = true,
  showCustomerLink = false,
}: ClientePickerProps) {
  const { allowed: canCreateCliente } = usePermission(PERM.cliente.write);
  const { allowed: canReadCliente } = usePermission(PERM.cliente.read);
  const [modalOpen, setModalOpen] = useState(false);
  const clienteRef =
    showCustomerLink && canReadCliente ? refDeClienteOuNull(getFirebaseFirestore(), value) : null;

  return (
    <Stack gap={2}>
      <CollectionSelect
        collection={clienteCollection}
        labelField="nome"
        searchFields={SEARCH_FIELDS}
        optionHintField="cpf_cnpj"
        exclusiveSearch={BUSCA_POR_DOCUMENTO}
        extraSearch={buscarClientesPorTelefone}
        optionDescription={describeClienteOption}
        fieldName={fieldName}
        label={label}
        hint={hint}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        required={required}
        disabled={disabled}
        error={error}
        limit={INITIAL_LIMIT}
        orderBy={RECENCY_SORT}
      />
      {clienteRef && (
        <Button
          component="a"
          href={`/clientes/${encodeURIComponent(clienteRef.id)}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Abrir cadastro do cliente em nova aba"
          rightSection={<IconExternalLink size={14} aria-hidden />}
          size="xs"
          variant="light"
          w="fit-content"
        >
          Abrir cadastro do cliente
        </Button>
      )}
      {!disabled && allowCreate && canCreateCliente && (
        <Anchor component="button" type="button" size="xs" onClick={() => setModalOpen(true)}>
          + Novo cliente
        </Anchor>
      )}
      <ClienteQuickCreateModal
        opened={modalOpen}
        onClose={() => setModalOpen(false)}
        onResolve={({ id }) => {
          setModalOpen(false);
          // Same emit shape as CollectionSelect.handleChange — the picker's
          // locked chip resolves the label by dereferencing the value.
          onChange(`documents/${clienteCollection.resolvePath({})}/${id}`);
        }}
      />
    </Stack>
  );
}
