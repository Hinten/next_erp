import { varianteFakePath, type GrupoComId } from './variacoes';

export interface ProductAssistantVariationOption {
  grupoId: string;
  varianteId: string;
}

export const ASSISTANT_VARIATION_COMBINATION_LIMIT = 50;

/** Count the catalog options the shared Cartesian generator will actually use. */
export function assistantVariationsWithinLimit(
  grupos: readonly GrupoComId[],
  canonicalUids: readonly string[],
): boolean {
  const selected = new Set(canonicalUids);
  let combinations = 1;
  for (const { id, data } of grupos) {
    const count = data.variacoes?.filter((option) =>
      selected.has(varianteFakePath(id, option.id)),
    ).length;
    // The generator skips groups with no selected catalog options.
    combinations *= count || 1;
    if (combinations > ASSISTANT_VARIATION_COMBINATION_LIMIT) return false;
  }
  return true;
}

export function resolveAssistantVariationOptions(
  options: readonly ProductAssistantVariationOption[],
  grupos: readonly GrupoComId[],
) {
  const optionsByUid = new Set<string>();
  const groups = new Set<string>();
  for (const { grupoId, varianteId } of options) {
    const group = grupos.find((candidate) => candidate.id === grupoId);
    if (!group?.data.variacoes?.some((variant) => variant.id === varianteId)) return null;
    const uid = varianteFakePath(grupoId, varianteId);
    if (optionsByUid.has(uid)) return null;
    optionsByUid.add(uid);
    groups.add(grupoId);
  }
  const uids = [...optionsByUid];
  if (uids.length === 0 || !assistantVariationsWithinLimit(grupos, uids)) return null;
  return { uids, groups: [...groups] };
}
