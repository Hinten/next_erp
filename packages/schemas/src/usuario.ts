import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import type { CollectionMetadata } from './types';
import { type Cargo, decodePermissoes } from './cargo';

const PERM_CONFIG_READ = 1n << 40n;
const PERM_CONFIG_WRITE = 1n << 41n;

/**
 * Usuario — ERP user document. The Firestore doc ID matches the Firebase Auth
 * UID. Mirrors the Flutter `Usuario` model shape but drops field-level perms
 * and the paired Cliente sync — both deferred for now (see plan).
 *
 * `cargos` is an array of `cargos/<id>` document IDs (matches Flutter's
 * `cargo: List<String>` which stored doc IDs as plain strings).
 */
export const usuarioSchema = z.object({
  nome: z.string().min(1).max(255).describe('Nome'),
  // Nullable: sem-auth external-channel contacts (see `externalId` below) are
  // never real Firebase Auth accounts, so they carry no email at all — only
  // a `usuarios` doc identified by `externalId`. Every collaborator/admin
  // account created through `criarUsuarioAcesso` still requires a real email
  // at the Firebase Auth layer; this field just stops rejecting the docs
  // that legitimately have none.
  email: z.string().email().max(255).nullable().default(null).describe('E-mail'),
  cargos: z.array(z.string()).default([]).describe('Cargos'),
  colaborador: z.boolean().default(false).describe('Colaborador'),
  ativo: z.boolean().default(true).describe('Status'),
  isSuperUser: z.boolean().default(false),
  jaFoiColaborador: z.boolean().default(false).describe('Já foi colaborador'),
  jaFoiSuperUser: z.boolean().default(false),
  // Datetime fields — millisecondsSinceEpoch INT wire format (#484/#486, legacy
  // `maybeDateTimeToJson` parity); reads tolerate a stray ISO/µs value via the codec.
  ultimoAcesso: millisSinceEpoch().nullable().default(null),
  // System stamps — create-only `timestamp` and last-modified on every write.
  timestamp: millisSinceEpoch('Data de cadastro').nullable().default(null),
  ultimaModificacao: millisSinceEpoch('Última modificação').nullable().default(null),
  /**
   * Sem-auth external-channel contact key — legacy `generateExternalId`:
   * `sha256('<canal>-<externalId>')` (e.g. `'whatsapp-5511999999999'`),
   * used to identify a chat participant that never signs into Firebase Auth
   * (a WhatsApp/Facebook end customer). Used by the WhatsApp
   * `discover_user`/contact-resolution port (#527) to find-or-create a
   * `usuarios` doc for an inbound message's sender without an Auth account.
   * Null for every real (authenticated) user.
   */
  externalId: z.string().nullable().default(null),
});

export type Usuario = z.infer<typeof usuarioSchema>;

export const usuarioMeta: CollectionMetadata = {
  collectionPath: 'usuarios',
  serverOwned: true,
  permissions: {
    read: PERM_CONFIG_READ,
    write: PERM_CONFIG_WRITE,
    delete: PERM_CONFIG_WRITE,
  },
  defaultQuery: {
    orderBy: [{ field: 'nome', direction: 'asc' }],
    limit: 50,
    columns: [
      'nome',
      'email',
      'cargosExibidos',
      'ativo',
      'colaborador',
      'jaFoiColaborador',
      'timestamp',
      'ultimaModificacao',
    ],
  },
};

export const usuario = { schema: usuarioSchema, meta: usuarioMeta };

/**
 * Superuser sentinel — "all bits granted" for any current or near-future
 * domain. Stored as the user's `permissions` custom claim when isSuperUser
 * is true.
 *
 * Was `(1n << 64n) - 1n` until the frete domain landed: PERM had already
 * outgrown 64 bits (estoque=64+, fiscal=72+, arquivo=80+, frete=88+), and
 * `hasPerm` is a plain bit-AND, so superusers minted with the old mask are
 * missing those domains — re-mint their claims (toggle isSuperUser or run
 * grant-all-perms) after deploying this change.
 */
export const SUPERUSER_MASK = (1n << 128n) - 1n;

/**
 * Detector for superuser identity from a raw bitmask: a superuser claim
 * carries every `SUPERUSER_MASK` bit. Used by both UI (toggle visibility)
 * and the backend cascade-guard (to gate creation/promotion of other
 * superusers).
 *
 * The previous heuristic (`bits >= 2^60`) broke once PERM domains crossed
 * bit 60 — any user holding estoque/fiscal/arquivo/frete bits was
 * mis-detected as superuser and could promote superusers. Claims minted
 * with the old 64-bit mask no longer qualify; re-mint them.
 */
export function isSuperUserBits(bits: bigint): boolean {
  return (bits & SUPERUSER_MASK) === SUPERUSER_MASK;
}

/**
 * Aggregate a user's effective permission bitmask from their cargos.
 * Caller must pass the Cargo docs for every id in `user.cargos`; missing
 * cargos contribute 0n (treated as having been deleted).
 */
export function aggregatePermissoes(
  user: Pick<Usuario, 'cargos' | 'isSuperUser'>,
  cargosById: Map<string, Pick<Cargo, 'permissoes'>>,
): bigint {
  if (user.isSuperUser) return SUPERUSER_MASK;
  let bits = 0n;
  for (const id of user.cargos) {
    const c = cargosById.get(id);
    if (c) bits |= decodePermissoes(c);
  }
  return bits;
}

/** Auth eligibility is shared by creation, manual refresh and cargo propagation.
 * External contacts never receive Auth claims. An inactive account is revoked;
 * an active superuser does not need the independent collaborator flag.
 */
export function effectiveUsuarioPermissoes(
  user: Pick<Usuario, 'cargos' | 'isSuperUser' | 'ativo' | 'colaborador' | 'externalId'>,
  cargosById: Map<string, Pick<Cargo, 'permissoes'>>,
): bigint {
  if (user.externalId != null || !user.ativo || (!user.colaborador && !user.isSuperUser)) {
    return 0n;
  }
  return aggregatePermissoes(user, cargosById);
}
