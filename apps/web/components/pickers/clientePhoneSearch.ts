import {
  formatTelefoneInternacional,
  isValidTelefone,
  normalizeTelefone,
  telefoneQueryShapes,
} from '@delfrance/core/phone';
import type { Cliente } from '@delfrance/schemas';

/** Only full phone terms trigger array lookup; a name or partial number remains a scalar search. */
export function clientePhoneSearchShapes(term: string): string[] {
  if (!/^\+?[\d\s().-]+$/.test(term.trim())) return [];
  const normalized = normalizeTelefone(term);
  if (!isValidTelefone(normalized)) return [];
  return telefoneQueryShapes(term);
}

export function describeClienteOption(cliente: Cliente, term: string): string | undefined {
  const shapes = clientePhoneSearchShapes(term);
  // Pipeline rows can predate this field and bypass the schema's default.
  const historicalMatch =
    Array.isArray(cliente.telefonesAdicionais) &&
    cliente.telefonesAdicionais.some((phone) => shapes.includes(phone));
  return (
    [
      cliente.cpf_cnpj || cliente.idEstrangeiro,
      cliente.telefone
        ? `Principal: ${formatTelefoneInternacional(cliente.telefone)}`
        : 'Sem telefone principal',
      historicalMatch ? 'Histórico inativo' : null,
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}
