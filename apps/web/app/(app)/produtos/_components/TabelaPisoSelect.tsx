'use client';

import { Select } from '@mantine/core';

export interface TabelaPisoSelectProps {
  /** Every active lista de preços; the target one is left out here. */
  listaOptions: ReadonlyArray<{ value: string; label: string }>;
  /** The lista being repriced — it can never be its own floor. */
  targetListaId: string | null;
  value: string | null;
  onChange: (listaId: string | null) => void;
  disabled?: boolean;
}

/** Is the chosen floor table missing from the active listas (deactivated or deleted)? */
export function pisoIndisponivel(
  pisoListaId: string | null,
  listaOptions: TabelaPisoSelectProps['listaOptions'],
): boolean {
  return pisoListaId !== null && !listaOptions.some((o) => o.value === pisoListaId);
}

/**
 * The floor each run may pick on the two bulk price screens
 * (`/produtos/recalcular-precos` and `/produtos/alterar-precos`): a price that
 * comes out below the produto's price in this table is raised to it. The rule
 * itself is `precoComPiso` in `@delfrance/schemas`.
 */
export function TabelaPisoSelect({
  listaOptions,
  targetListaId,
  value,
  onChange,
  disabled,
}: TabelaPisoSelectProps) {
  return (
    <Select
      label="Tabela de piso (opcional)"
      description="Se o preço calculado for menor que o preço do produto nesta tabela, usa o preço dela."
      placeholder="Sem piso"
      data={listaOptions.filter((o) => o.value !== targetListaId)}
      value={value}
      onChange={onChange}
      disabled={disabled}
      error={
        pisoIndisponivel(value, listaOptions)
          ? 'Esta tabela não está mais ativa. Escolha outra ou limpe o campo.'
          : undefined
      }
      searchable
      clearable
    />
  );
}
