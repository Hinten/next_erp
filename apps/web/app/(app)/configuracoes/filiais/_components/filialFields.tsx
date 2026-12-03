import type { FieldConfig } from '@delfrance/ui';
import { enderecoNestedFields } from '@/components/inputs/enderecoFields';
import { CnpjInput } from '@/components/inputs/CnpjInput';
import { DataCivilInput } from '@/components/inputs/DataCivilInput';

/**
 * `fields` overrides shared by the Filial create and edit `ObjectView`s.
 *
 * - `cnpj` → masked CNPJ-only input.
 * - `inicioAtividade` → a civil-date picker that stores `YYYY-MM-DD` (#1562).
 *   The generic date renderer would store a UTC-midnight ISO datetime, which
 *   `dataCivilSchema` rejects.
 * - `sede` → the embedded `enderecoSchema`. Reuses the shared
 *   `enderecoNestedFields`: hides the recebedor/system fields that don't belong
 *   to a branch's physical address and wires the CEP "Buscar CEP" (ViaCEP)
 *   lookup — the same address config the cliente modal and freight origin use.
 */
export const filialObjectFields: Record<string, FieldConfig> = {
  cnpj: { renderInput: CnpjInput },
  inicioAtividade: { renderInput: DataCivilInput },
  sede: { fields: enderecoNestedFields },
};
