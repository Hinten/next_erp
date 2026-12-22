import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import type { CollectionMetadata } from './types';

// Permission bits live in @delfrance/auth. Duplicating literal values here
// would create a circular dep; mirror the bit positions instead. Cargos and
// Usuarios are gated by the existing `configuracoes` domain.
const PERM_CONFIG_READ = 1n << 40n;
const PERM_CONFIG_WRITE = 1n << 41n;

/**
 * Cargo (role/position). Bundles a set of permissions assignable to users.
 * Replaces the Flutter `permissoes_base` + `permissoes_fields` arrays with a
 * single BigInt bitmask encoded as a decimal string in Firestore — same wire
 * format as the `permissions` custom claim.
 */
export const cargoSchema = z.object({
  nome: z.string().min(1).max(255).describe('Nome'),
  // Firebase JS SDK v12 rejects `undefined` in addDoc/setDoc payloads, so
  // optional Firestore fields must resolve to `T | null` after parse — never
  // `T | null | undefined`. Forms default empty inputs to `null`.
  descricao: z.string().max(500).nullable().describe('Descrição'),
  permissoes: z.string().regex(/^\d+$/, 'apenas dígitos').default('0'),
  // The access service preserves the creation date and stamps each modification.
  timestamp: millisSinceEpoch('Data de cadastro').nullable().default(null),
  ultimaModificacao: millisSinceEpoch('Última modificação').nullable().default(null),
});

export type Cargo = z.infer<typeof cargoSchema>;

export const cargoMeta: CollectionMetadata = {
  collectionPath: 'cargos',
  // Mutation and actor authorization must precede the durable claims fan-out.
  serverOwned: true,
  permissions: {
    read: PERM_CONFIG_READ,
    write: PERM_CONFIG_WRITE,
    delete: PERM_CONFIG_WRITE,
  },
  defaultQuery: {
    orderBy: [{ field: 'nome', direction: 'asc' }],
    limit: 50,
    columns: ['nome', 'descricao', 'permissoesCount', 'timestamp', 'ultimaModificacao'],
  },
};

export const cargo = { schema: cargoSchema, meta: cargoMeta };

export function decodePermissoes(c: Pick<Cargo, 'permissoes'>): bigint {
  try {
    return BigInt(c.permissoes ?? '0');
  } catch (err) {
    // BigInt() conversion throws exactly three classes: SyntaxError (malformed
    // string), RangeError (non-integer number), TypeError (Symbol/nullish).
    // Any of them here means corrupted stored data — zodParse returns raw docs
    // on schema mismatch, so permissoes can arrive as any shape — and the
    // contract is "corruption reads as no permissions", not a crashed screen.
    if (
      !(err instanceof SyntaxError) &&
      !(err instanceof RangeError) &&
      !(err instanceof TypeError)
    ) {
      throw err;
    }
    return 0n;
  }
}

export function encodePermissoes(p: bigint): string {
  return p.toString();
}
