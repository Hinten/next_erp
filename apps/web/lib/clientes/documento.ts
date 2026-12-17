import { normalizeDocumento, validateCpfCnpj } from '@delfrance/core/documents';

export function documentoCliente(term: string): string | null {
  const value = normalizeDocumento(term);
  return /^(?:[0-9]{11}|[A-Z0-9]{12}[0-9]{2})$/.test(value) && validateCpfCnpj(value)
    ? value
    : null;
}
