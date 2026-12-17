import type { Firestore } from 'firebase/firestore';
import {
  formatTelefoneInternacional,
  isValidTelefone,
  normalizeTelefone,
  telefoneQueryShapes,
} from '@delfrance/core/phone';
import type { Cliente } from '@delfrance/schemas';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { lookupByValue } from '@/lib/data/lookupByValue';

const PHONE_RESULTS_LIMIT = 15;

/** Only full phone terms trigger array lookup; a name or partial number remains a scalar search. */
export function clientePhoneSearchShapes(term: string): string[] {
  if (!/^\+?[\d\s().-]+$/.test(term.trim())) return [];
  const normalized = normalizeTelefone(term);
  if (!isValidTelefone(normalized)) return [];
  return telefoneQueryShapes(term);
}

/**
 * Explicit operator search only. A historical phone never establishes an automatic identity.
 *
 * ⚠️ Two lookups merged by id, NOT one `OR` query. On Firestore Enterprise the
 * `OR(telefone in, telefonesAdicionais array-contains-any)` Listen walked all of
 * `clientes` — 138k read units and 21 s per search, measured on production —
 * and the same `OR` still full-scans as a pipeline (18k read units), because no
 * single index serves two fields. Each half alone rides its own index.
 *
 * Rows are RAW stored data, like the picker's primary pipeline rows: a legacy
 * cliente may lack `telefonesAdicionais` (see `describeClienteOption`).
 */
export async function buscarClientesPorTelefone(
  db: Firestore,
  term: string,
): Promise<Array<{ id: string; data: Cliente }>> {
  const shapes = clientePhoneSearchShapes(term);
  if (shapes.length === 0) return [];
  const source = { collection: clienteCollection };
  const [principal, historico] = await Promise.all([
    lookupByValue(db, {
      source,
      where: { field: 'telefone', op: 'in', value: shapes },
      limit: PHONE_RESULTS_LIMIT,
    }),
    lookupByValue(db, {
      source,
      where: { field: 'telefonesAdicionais', op: 'array-contains-any', value: shapes },
      limit: PHONE_RESULTS_LIMIT,
    }),
  ]);
  const porId = new Map<string, { id: string; data: Cliente }>();
  for (const row of [...principal, ...historico])
    if (!porId.has(row.id)) porId.set(row.id, { id: row.id, data: row.data as Cliente });
  return [...porId.values()].slice(0, PHONE_RESULTS_LIMIT);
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
