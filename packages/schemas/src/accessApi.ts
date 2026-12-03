/**
 * The contract of the three access-administration callables (#2264), shared by
 * the server (`apps/functions/src/access/accessApi.ts`) and its browser client
 * (`apps/web/lib/admin/users.ts` + `access.ts`). One copy of each side: the
 * client's payload types are the server's parse schemas, and the result schemas
 * the client parses answers with are the ones the server's tests check its
 * answers against (`accessApi.test.ts`'s "results"), so the two cannot drift.
 * The coordinator behind them: `apps/functions/src/access/ACCESS_OPERATIONS.md`.
 *
 * ⚠️ TRANSPORT. The callable SDK encodes an `undefined` value as `null` (the old
 * HTTP API's `JSON.stringify` body dropped it), and a `.default()` below fills
 * only `undefined`. A client therefore OMITS undefined keys — at every depth,
 * since `cargo`/`usuario` are whole documents — or a call the HTTP API accepted
 * fails `INVALID_INPUT`.
 */
import { z } from 'zod';
import { ACCESS_ACTION as A, accessIdSchema } from './accessOperation';
import { cargoSchema } from './cargo';
import { usuarioSchema } from './usuario';
import { cargoEditorReadSchema, usuarioEditorReadSchema } from './shared/accessRead';

/** The deployed callable names — each is an export key of `apps/functions/src/index.ts`. */
export const ACCESS_CALLABLE = {
  ler: 'lerAcesso',
  comandar: 'comandarAcesso',
  criarUsuario: 'criarUsuarioAcesso',
} as const;
export type AccessCallable = (typeof ACCESS_CALLABLE)[keyof typeof ACCESS_CALLABLE];

/** What `lerAcesso` reads: an editor's record, or an operation's progress. */
export const tipoLeituraAcessoSchema = z.enum(['cargo', 'usuario', 'operacao']);
export type TipoLeituraAcesso = z.infer<typeof tipoLeituraAcessoSchema>;

/** Named members of {@link tipoLeituraAcessoSchema} — see `delfrance/prefer-schema-enum`. */
export const TIPO_LEITURA_ACESSO = {
  cargo: 'cargo',
  usuario: 'usuario',
  operacao: 'operacao',
} as const satisfies Record<string, TipoLeituraAcesso>;

/** `comandarAcesso`'s discriminator. */
export const tipoComandoAcessoSchema = z.enum(['editar', 'recalcularClaims', 'retomar']);
export type TipoComandoAcesso = z.infer<typeof tipoComandoAcessoSchema>;

/** Named members of {@link tipoComandoAcessoSchema} — see `delfrance/prefer-schema-enum`. */
export const TIPO_COMANDO_ACESSO = {
  editar: 'editar',
  recalcularClaims: 'recalcularClaims',
  retomar: 'retomar',
} as const satisfies Record<string, TipoComandoAcesso>;

/** `lerAcesso` → `{ value, version }` for a cargo/usuario, or the `AccessOperation`. */
export const lerAcessoRequestSchema = z.object({
  tipo: tipoLeituraAcessoSchema,
  id: accessIdSchema,
});
export type LerAcessoRequest = z.input<typeof lerAcessoRequestSchema>;

/**
 * `comandarAcesso`. `editar.targetId` is null EXACTLY for `createCargo`, which
 * targets its own `operationId`; the handler enforces that pairing, since it
 * spans two fields. `createUser` and `refreshUser` are not `editar` actions:
 * they have their own entry points (`criarUsuarioAcesso`, `recalcularClaims`).
 */
export const comandarAcessoRequestSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal(TIPO_COMANDO_ACESSO.editar),
    action: z.enum([A.createCargo, A.updateCargo, A.deleteCargo, A.updateUser]),
    targetId: accessIdSchema.nullable(),
    operationId: accessIdSchema,
    expectedVersion: z.string().nullable(),
    cargo: cargoSchema.nullable().default(null),
    usuario: usuarioSchema.nullable().default(null),
  }),
  z.object({
    tipo: z.literal(TIPO_COMANDO_ACESSO.recalcularClaims),
    uid: accessIdSchema,
    operationId: accessIdSchema,
  }),
  z.object({
    tipo: z.literal(TIPO_COMANDO_ACESSO.retomar),
    operationId: accessIdSchema,
  }),
]);
export type ComandarAcessoRequest = z.input<typeof comandarAcessoRequestSchema>;

/**
 * `criarUsuarioAcesso` (the old `POST /users` body, verbatim). `senha` goes
 * only to `auth.createUser`: never log a parsed or raw request.
 */
export const criarUsuarioAcessoRequestSchema = z.object({
  operationId: accessIdSchema,
  email: z.string().email().max(255),
  nome: z.string().min(1).max(255),
  senha: z.string().min(6).max(128),
  cargos: z.array(accessIdSchema).default([]),
  colaborador: z.boolean().default(false),
  isSuperUser: z.boolean().default(false),
});
export type CriarUsuarioAcessoRequest = z.input<typeof criarUsuarioAcessoRequestSchema>;

/** `lerAcesso` `{ tipo: 'cargo' }`: the record plus the version a save must name. */
export const cargoEditorResultSchema = z.object({
  value: cargoEditorReadSchema,
  version: z.string(),
});
export type CargoEditorResult = z.infer<typeof cargoEditorResultSchema>;

/** `lerAcesso` `{ tipo: 'usuario' }`: the record plus the version a save must name. */
export const usuarioEditorResultSchema = z.object({
  value: usuarioEditorReadSchema,
  version: z.string(),
});
export type UsuarioEditorResult = z.infer<typeof usuarioEditorResultSchema>;

/**
 * `criarUsuarioAcesso`'s and `comandarAcesso` `recalcularClaims`' answer.
 * `operationId` is the durable operation whose completion confirms the change.
 * (`editar` and `retomar` answer `accessAcceptedSchema`; `lerAcesso`
 * `{ tipo: 'operacao' }` answers `accessOperationSchema`.)
 */
export const accessUidResultSchema = z.object({
  uid: z.string(),
  operationId: z.string(),
  targetId: z.string(),
});
export type AccessUidResult = z.infer<typeof accessUidResultSchema>;
