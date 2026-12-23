import { formatCpfCnpj, normalizeDocumento, validateCpfCnpj } from '@delfrance/core/documents';

/**
 * Both stored shapes of a normalized CPF/CNPJ: the digits, and the punctuated
 * form legacy migrated clientes may still hold. Query `cpf_cnpj in` these.
 */
export function formasDocumento(value: string) {
  return [value, formatCpfCnpj(value)];
}

export function documentoCliente(term: string): string | null {
  const value = normalizeDocumento(term);
  return /^(?:[0-9]{11}|[A-Z0-9]{12}[0-9]{2})$/.test(value) && validateCpfCnpj(value)
    ? value
    : null;
}
