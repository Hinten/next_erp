import { useMemo } from 'react';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import { type GrupoComId, parseFakePath } from '@delfrance/schemas';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { grupoDeVariacoesCollection } from '@/lib/data/grupoDeVariacoesCollection';

/** The variation groups, by the edit page's own bounded query. `enabled: false` reads nothing. */
export function useGrupos(enabled = true): { grupos: GrupoComId[]; error?: string } {
  const db = getFirebaseFirestore();
  const query = useMemo(
    () =>
      enabled
        ? buildQuery(grupoDeVariacoesCollection.ref(db, {}), [orderByField('ordem'), limit(200)])
        : null,
    [db, enabled],
  );
  const snap = useSnapshot(query);
  return { grupos: snap.data ?? [], error: snap.error?.message };
}

/**
 * An option's stored path as the operator reads it («Cor: Azul»). A path that
 * cannot be resolved stays as it is: the review must never hide what it is
 * approving behind a guess.
 */
export function optionName(grupos: readonly GrupoComId[], path: string): string {
  const parsed = parseFakePath(path);
  const grupo = parsed && grupos.find((g) => g.id === parsed.grupoId);
  const variante = grupo?.data.variacoes?.find((v) => v.id === parsed?.varianteId);
  return grupo && variante ? `${grupo.data.nome}: ${variante.nome}` : path;
}

const PATHS = 'variacoesUid';
const GROUPS = 'grupoDeVariacoesUid';

/** Whether a produto side of a diff names options or groups at all. */
export function hasOptions(...sides: unknown[]): boolean {
  return sides.some(
    (side) =>
      typeof side === 'object' &&
      side !== null &&
      [PATHS, GROUPS].some((key) => {
        const list = (side as Record<string, unknown>)[key];
        return Array.isArray(list) && list.length > 0;
      }),
  );
}

/** A diff cell with its option paths and group ids named. Other fields are returned as is. */
export function namedValue(grupos: readonly GrupoComId[], key: string, value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (key === PATHS) return value.map((v) => (typeof v === 'string' ? optionName(grupos, v) : v));
  if (key === GROUPS) return value.map((v) => grupos.find((g) => g.id === v)?.data.nome ?? v);
  return value;
}
