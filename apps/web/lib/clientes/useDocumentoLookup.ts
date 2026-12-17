'use client';

import { useEffect, useRef, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useNFeClient } from '@/lib/nfe/client';
import { findClientesByDocumento } from './dedup';
import { documentoCliente } from './documento';
import { resolveCnpj } from './resolveCnpj';

export const CPF_NOVO = 'CPF não encontrado. Preencha os dados do cliente para cadastrá-lo.';

export function useDocumentoLookup(filialId?: string) {
  const nfe = useNFeClient();
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  function invalidate() {
    sequence.current++;
    setLoading(false);
  }

  async function lookup(term: string, creating: boolean) {
    const id = ++sequence.current;
    const value = documentoCliente(term);
    if (!value || (!creating && value.length === 11)) {
      return {
        kind: 'error',
        message: creating
          ? 'Informe um CPF ou CNPJ válido para buscar os dados.'
          : 'Informe um CNPJ válido para atualizar os dados da empresa.',
      } as const;
    }
    setLoading(true);
    try {
      // When editing, the current customer would always match itself.
      if (creating) {
        const matches = await findClientesByDocumento(getFirebaseFirestore(), value);
        if (sequence.current !== id) return;
        if (matches.length) return { kind: 'existing', matches } as const;
        if (value.length === 11) return { kind: 'cpf' } as const;
      }
      const outcome = await resolveCnpj(value, nfe, filialId);
      if (sequence.current === id) return { kind: 'company', outcome } as const;
    } catch (err) {
      if (!(err instanceof FirebaseError)) throw err;
      if (sequence.current === id)
        return {
          kind: 'error',
          message: 'Não foi possível consultar os clientes. Tente novamente.',
        } as const;
    } finally {
      if (sequence.current === id) setLoading(false);
    }
  }
  return { lookup, loading, invalidate };
}
