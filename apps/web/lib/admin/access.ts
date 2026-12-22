import {
  ACCESS_ACTION as A,
  ACCESS_CALLABLE,
  TIPO_COMANDO_ACESSO,
  TIPO_LEITURA_ACESSO,
  accessAcceptedSchema,
  accessOperationSchema,
  cargoEditorResultSchema,
  usuarioEditorResultSchema,
  type Cargo,
  type Usuario,
} from '@delfrance/schemas';
import { callAccess } from './users';

export const readCargo = (id: string) =>
  callAccess(ACCESS_CALLABLE.ler, { tipo: TIPO_LEITURA_ACESSO.cargo, id }, cargoEditorResultSchema);
export const readUsuario = (id: string) =>
  callAccess(
    ACCESS_CALLABLE.ler,
    { tipo: TIPO_LEITURA_ACESSO.usuario, id },
    usuarioEditorResultSchema,
  );
export const readAccessOperation = (id: string) =>
  callAccess(
    ACCESS_CALLABLE.ler,
    { tipo: TIPO_LEITURA_ACESSO.operacao, id },
    accessOperationSchema,
  );
export const retryAccessOperation = (id: string) =>
  callAccess(
    ACCESS_CALLABLE.comandar,
    { tipo: TIPO_COMANDO_ACESSO.retomar, operationId: id },
    accessAcceptedSchema,
  );

/**
 * Create (`id` null), update (`id` + `cargo`) or delete (`id`, `cargo` null) a
 * cargo. A creation names no target: the server targets its `operationId`.
 */
export function saveCargo(
  id: string | null,
  cargo: Cargo | null,
  version: string | null,
  operationId: string,
) {
  return callAccess(
    ACCESS_CALLABLE.comandar,
    {
      tipo: TIPO_COMANDO_ACESSO.editar,
      action: id === null ? A.createCargo : cargo ? A.updateCargo : A.deleteCargo,
      targetId: id,
      operationId,
      expectedVersion: version,
      cargo,
    },
    accessAcceptedSchema,
  );
}
export function saveUsuario(id: string, usuario: Usuario, version: string, operationId: string) {
  return callAccess(
    ACCESS_CALLABLE.comandar,
    {
      tipo: TIPO_COMANDO_ACESSO.editar,
      action: A.updateUser,
      targetId: id,
      operationId,
      expectedVersion: version,
      usuario,
    },
    accessAcceptedSchema,
  );
}
