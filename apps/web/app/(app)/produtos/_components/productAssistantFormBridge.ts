import { varianteFakePath, type GrupoComId } from '@delfrance/schemas';

export interface ProductAssistantKitComponent {
  produtoId: string;
  quantidade: number;
}

export interface ProductAssistantKitStage {
  componentIds: string[];
  promoted: boolean;
  undo: () => boolean;
}

export interface ProductAssistantVariationOption {
  grupoId: string;
  varianteId: string;
}

export interface ProductAssistantVariationStage {
  undo: () => boolean;
}

export type StageAssistantKit = (
  changes: readonly ProductAssistantKitComponent[],
) => Promise<ProductAssistantKitStage | null>;

export type StageAssistantVariations = (
  options: readonly ProductAssistantVariationOption[],
) => ProductAssistantVariationStage | null;

export interface ProductAssistantFormBridge {
  grupos: readonly GrupoComId[];
  resetRevision: number;
  ensureDescriptionReady: () => Promise<boolean>;
  stageKitComponents: StageAssistantKit;
  stageVariations: StageAssistantVariations;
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

// Only the next edit of the product just created can use the accepted options.
// The handoff remains in memory and is consumed once the editor can stage it.
const pendingVariations = new Map<string, readonly ProductAssistantVariationOption[]>();

export function handOffAssistantVariations(
  produtoId: string,
  options: readonly ProductAssistantVariationOption[],
) {
  pendingVariations.clear();
  pendingVariations.set(produtoId, options);
}

export function getAssistantVariationHandoff(produtoId: string) {
  return pendingVariations.get(produtoId);
}

export function clearAssistantVariationHandoff(produtoId: string) {
  pendingVariations.delete(produtoId);
}

export function assistantObjectViewFields(marks: ReadonlySet<string>) {
  return new Set(
    [...marks].map((mark) => {
      const field = mark.split('.')[0]!;
      return field === 'variacoes' ? 'variacoesUid' : field;
    }),
  );
}
