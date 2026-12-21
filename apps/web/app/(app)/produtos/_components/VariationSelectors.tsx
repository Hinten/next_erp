'use client';

import { MultiSelect } from '@mantine/core';
import { type GrupoComId, idFromRefOrNull, parseFakePath } from '@delfrance/schemas';

/** Bare group ids named by a parent's `grupoDeVariacoesUid` and its selected options. */
export function impliedGroupIds(groups: readonly string[] | null, uids: readonly string[]) {
  const fromDoc = (groups ?? []).map(idFromRefOrNull).filter((id): id is string => id !== null);
  const fromUids = uids
    .map((u) => parseFakePath(u)?.grupoId)
    .filter((g): g is string => g !== undefined);
  return [...new Set([...fromDoc, ...fromUids])];
}

/**
 * The parent's variation selection: one select for the groups and one per group
 * for its options. Shared by the product editor (`VariationManager`, which stages
 * the changes) and the proposal review, which shows it with `readOnly`.
 *
 * A selected group the snapshot does not carry (still loading, over the query
 * limit, no permission) gets a placeholder option: Mantine renders pills only for
 * values present in `data`, so it would otherwise vanish and be dropped on the
 * next edit. `readOnly` also names selected options that cannot be resolved, so a
 * reviewer never approves something the screen left out.
 */
export function VariationSelectors({
  grupos,
  groupsSelected,
  uids,
  onGroupsChange,
  onVariantesChange,
  disabled,
  readOnly = false,
}: {
  grupos: readonly GrupoComId[];
  groupsSelected: string[];
  uids: readonly string[];
  onGroupsChange?: (ids: string[]) => void;
  onVariantesChange?: (grupoId: string, varianteIds: string[]) => void;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const groupOptions = [
    ...grupos.map((g) => ({ value: g.id, label: g.data.nome })),
    ...groupsSelected
      .filter((id) => !grupos.some((g) => g.id === id))
      .map((id) => ({ value: id, label: `${id} (grupo não carregado)` })),
  ];
  return (
    <>
      <MultiSelect
        label="Grupos de variação"
        description={
          readOnly
            ? 'Grupos (Tamanho, Cor, …) selecionados no produto pai'
            : 'Selecione os grupos (Tamanho, Cor, …) aplicados a este produto'
        }
        data={groupOptions}
        value={groupsSelected}
        onChange={onGroupsChange}
        disabled={disabled}
        readOnly={readOnly}
        searchable={!readOnly}
      />

      {groupsSelected.map((grupoId) => {
        const grupo = grupos.find((g) => g.id === grupoId);
        if (!grupo && !readOnly) return null;
        const variantes = grupo?.data.variacoes ?? [];
        const selectedIds = uids.flatMap((u) => {
          const parsed = parseFakePath(u);
          return parsed?.grupoId === grupoId ? [parsed.varianteId] : [];
        });
        const unknown = selectedIds.filter((id) => !variantes.some((v) => v.id === id));
        return (
          <MultiSelect
            key={grupoId}
            label={grupo?.data.nome ?? grupoId}
            data={[
              ...variantes.map((v) => ({
                value: v.id,
                label: v.codigo ? `${v.nome} (${v.codigo})` : v.nome,
              })),
              ...(readOnly
                ? unknown.map((id) => ({ value: id, label: `${id} (opção não encontrada)` }))
                : []),
            ]}
            value={readOnly ? selectedIds : selectedIds.filter((id) => !unknown.includes(id))}
            onChange={(ids) => onVariantesChange?.(grupoId, ids)}
            disabled={disabled}
            readOnly={readOnly}
            searchable={!readOnly}
          />
        );
      })}
    </>
  );
}
