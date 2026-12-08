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

export function resolveAssistantVariationOptions(
  options: readonly ProductAssistantVariationOption[],
  grupos: readonly GrupoComId[],
) {
  const uids = new Set<string>();
  const countByGroup = new Map<string, number>();
  for (const { grupoId, varianteId } of options) {
    const group = grupos.find((candidate) => candidate.id === grupoId);
    if (!group?.data.variacoes?.some((variant) => variant.id === varianteId)) return null;
    const uid = varianteFakePath(grupoId, varianteId);
    if (uids.has(uid)) return null;
    uids.add(uid);
    countByGroup.set(grupoId, (countByGroup.get(grupoId) ?? 0) + 1);
  }
  const combinations = [...countByGroup.values()].reduce((total, count) => total * count, 1);
  if (uids.size === 0 || combinations > 50) return null;
  return { uids: [...uids], groups: [...countByGroup.keys()] };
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
