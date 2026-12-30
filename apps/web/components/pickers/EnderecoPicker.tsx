'use client';

import { useMemo, useState } from 'react';
import { Anchor, Select, Stack, Text } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { buildQuery, orderByField } from '@delfrance/data';
import { ehEnderecoSemCliente } from '@delfrance/data/pedido';
import { ENDERECO_SEM_CLIENTE_ID } from '@delfrance/schemas';
import { enderecoCollection } from '@/lib/data/enderecoCollection';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { refDeClienteOuNull } from '@/lib/data/readClienteByRef';
import { usePermission } from '@/lib/auth';
import { EnderecoFormModal } from './EnderecoFormModal';

/**
 * The subset of the endereco doc the picker reads. Docs come back from a
 * generic deref (`getDoc` on an arbitrary path), so every field is treated
 * as possibly missing.
 */
export interface EnderecoLike {
  cep?: string | null;
  logradouro?: string | null;
  numero?: string | null;
  bairro?: string | null;
  cidade?: string | null;
  estado?: string | null;
  complemento?: string | null;
}

/**
 * Display label — mirror of the legacy `Endereco.toString`
 * (`.old/packages/clientes/lib/src/models.dart:776-778`):
 * `01310-100: Av Paulista, 1000, Bela Vista, São Paulo - SP`.
 */
export function enderecoLabel(e: EnderecoLike): string {
  const cep =
    e.cep && /^\d{8}$/.test(e.cep) ? `${e.cep.slice(0, 5)}-${e.cep.slice(5)}` : (e.cep ?? '');
  return `${cep}: ${e.logradouro ?? ''}, ${e.numero ?? ''}, ${e.bairro ?? ''}, ${e.cidade ?? ''} - ${e.estado ?? ''} ${e.complemento ?? ''}`.trim();
}

/**
 * Resolve an endereço outer ref (string `documents/...` path, opaque ref or
 * native DocumentReference) to its doc. Used by the picker for the current
 * selection and by the Frete tab for the destination CEP.
 */
export function useEnderecoFromRef(
  db: Firestore,
  outerRef: unknown,
): { endereco: EnderecoLike | null; path: string | null; loading: boolean } {
  const ref = useMemo(() => dereferenceOuterRef(db, outerRef), [db, outerRef]);
  const query = useQuery({
    queryKey: ['enderecoFromRef', ref?.path ?? null],
    enabled: ref != null,
    queryFn: async () => {
      const snap = await getDoc(ref!);
      return snap.exists() ? (snap.data() as EnderecoLike) : null;
    },
  });
  return {
    endereco: ref ? (query.data ?? null) : null,
    path: ref?.path ?? null,
    loading: ref != null && query.isLoading,
  };
}

export interface EnderecoPickerProps {
  db: Firestore;
  /** The cliente whose `enderecos` subcollection feeds the dropdown. */
  clienteOuterRef: unknown;
  /** Current outer ref (any legacy shape). */
  value: unknown;
  /** Emits the Flutter-ODM path string `documents/<path>` (or null). */
  onChange: (docPath: string | null) => void;
  label?: string;
  disabled?: boolean;
  error?: string;
  /**
   * Offer "+ Novo endereço" while there is NO cliente (a null ref — an invalid
   * one stays blocked). The address is registered under
   * {@link ENDERECO_SEM_CLIENTE_ID} and the pedido save copies it to the
   * cliente's cadastro once one is informed. Off by default: only the delivery
   * address, which the freight quote needs, may exist without a cliente.
   */
  permitirSemCliente?: boolean;
}

/**
 * Endereço dropdown — port of the legacy `SeletorDeEnderecoWidget`
 * (`.old/lib/pedido/widgets.dart:549`): lists the selected cliente's
 * endereços ordered by logradouro and keeps an out-of-list current value
 * visible (e.g. an endereço belonging to another cliente). It can create one
 * inline; editing endereços stays on the cliente screen.
 */
export function EnderecoPicker({
  db,
  clienteOuterRef,
  value,
  onChange,
  label = 'Endereço de entrega',
  disabled,
  error,
  permitirSemCliente = false,
}: EnderecoPickerProps) {
  const clienteRef = useMemo(() => refDeClienteOuNull(db, clienteOuterRef), [db, clienteOuterRef]);
  const current = useEnderecoFromRef(db, value);
  const queryClient = useQueryClient();
  const { allowed: canWrite } = usePermission(PERM.endereco.write);
  const semCliente = permitirSemCliente && clienteOuterRef == null;
  // Who receives a new address. An object, compared by identity: a modal opened
  // for one owner closes when the pedido's cliente changes, and stays closed.
  const dono = useMemo(() => {
    if (clienteRef) return { id: clienteRef.id, path: clienteRef.path };
    return semCliente
      ? { id: ENDERECO_SEM_CLIENTE_ID, path: `clientes/${ENDERECO_SEM_CLIENTE_ID}` }
      : null;
  }, [clienteRef, semCliente]);
  const [modalDono, setModalDono] = useState<typeof dono>(null);

  // Listed for a real cliente only, never for ENDERECO_SEM_CLIENTE_ID: those
  // addresses belong to other pedidos.
  const list = useQuery({
    queryKey: ['enderecoPicker', clienteRef?.path ?? null],
    enabled: clienteRef != null,
    queryFn: async () => {
      const base = enderecoCollection.ref(db, { clienteId: clienteRef!.id });
      const snap = await getDocs(buildQuery(base, [orderByField('logradouro')]));
      return snap.docs.map((d) => ({ path: d.ref.path, data: d.data() as EnderecoLike }));
    },
  });

  const rows = useMemo(() => {
    const fromList = clienteRef ? (list.data ?? []) : [];
    if (current.path && current.endereco && !fromList.some((r) => r.path === current.path)) {
      return [{ path: current.path, data: current.endereco }, ...fromList];
    }
    return fromList;
  }, [clienteRef, list.data, current.path, current.endereco]);

  const podeCriar = !disabled && canWrite && dono != null;
  const placeholder = clienteRef
    ? 'Selecione um endereço…'
    : podeCriar
      ? 'Cadastre um endereço ou selecione um cliente na aba Principal'
      : 'Selecione um cliente na aba Principal';
  const enderecoSemCliente =
    current.path != null && ehEnderecoSemCliente(`documents/${current.path}`);

  return (
    <Stack gap={2}>
      <Select
        label={label}
        data={rows.map((r) => ({ value: r.path, label: enderecoLabel(r.data) }))}
        value={current.path}
        onChange={(path) => onChange(path ? `documents/${path}` : null)}
        placeholder={placeholder}
        nothingFoundMessage="Nenhum endereço cadastrado para o cliente."
        clearable
        searchable
        disabled={disabled || (!clienteRef && !current.path)}
        error={error}
      />
      {permitirSemCliente && enderecoSemCliente && (
        <Text size="xs" c="dimmed">
          {clienteOuterRef == null
            ? 'Endereço sem cliente — será incluído no cadastro quando você informar o cliente.'
            : 'Endereço sem cliente — será incluído no cadastro do cliente ao salvar o pedido.'}
        </Text>
      )}
      {podeCriar && (
        <Anchor component="button" type="button" size="xs" onClick={() => setModalDono(dono)}>
          + Novo endereço
        </Anchor>
      )}
      {dono && (
        <EnderecoFormModal
          key={dono.path}
          opened={modalDono === dono}
          onClose={() => setModalDono(null)}
          clienteId={dono.id}
          onSaved={(newId) => {
            setModalDono(null);
            // Select the just-created endereço immediately. `useEnderecoFromRef`
            // resolves it as the out-of-list "current" value even before the
            // list query refetches; invalidating the list folds it in too.
            const newPath = enderecoCollection.docRef(db, { clienteId: dono.id }, newId).path;
            void queryClient.invalidateQueries({ queryKey: ['enderecoPicker', dono.path] });
            onChange(`documents/${newPath}`);
          }}
        />
      )}
    </Stack>
  );
}
