import type { ProductAssistantVariationOption, GrupoComId } from '@delfrance/schemas';

export interface ProductAssistantKitComponent {
  produtoId: string;
  quantidade: number;
}

export interface ProductAssistantKitStage {
  componentIds: string[];
  promoted: boolean;
  undo: () => boolean;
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

export {
  ASSISTANT_VARIATION_COMBINATION_LIMIT,
  assistantVariationsWithinLimit,
  resolveAssistantVariationOptions,
  type ProductAssistantVariationOption,
} from '@delfrance/schemas';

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
