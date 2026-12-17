import { z } from 'zod';
import { wireInt } from '@delfrance/core/wire';
export const categoriaAtributoSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /** `string | number | number_unit | boolean | list`, or whatever ML adds. */
  valueType: z.string().nullable(),
  values: z.array(z.object({ id: z.string().nullable(), name: z.string().nullable() })),
  /** Helper text (`hint`, falling back to `tooltip`). */
  hint: z.string().nullable(),
  /** ML-sourced, hence tolerant (rule 3). */
  valueMaxLength: wireInt().nullable(),
  defaultUnit: z.string().nullable(),
  /**
   * ⚠️ `.default([])`, because `attributeForm.ts` already reads this as
   * `attr.allowedUnits ?? []` "despite the type saying otherwise" — a response
   * predating the field would otherwise blank the WHOLE attribute grid over a
   * unit. That `??` is the evidence; this is where it gets written down.
   */
  allowedUnits: z
    .array(z.object({ id: z.string().nullable(), name: z.string().nullable() }))
    .default([]),
  groupId: z.string().nullable(),
  groupName: z.string().nullable(),
  required: z.boolean(),
  multivalued: z.boolean(),
  readOnly: z.boolean(),
  relevance: wireInt().nullable(),
});
export type MercadoLivreCategoriaAtributo = z.infer<typeof categoriaAtributoSchema>;

export const categoriaAtributosSchema = z.object({
  /** False ⇒ a mid-tree category; keep the operator in the cascade. */
  leaf: z.boolean(),
  atributos: z.array(categoriaAtributoSchema),
  /** Why an attribute was withheld, so a gap is explainable. */
  omitidos: z.array(z.object({ id: z.string(), motivo: z.string() })),
});
export type MercadoLivreCategoriaAtributos = z.infer<typeof categoriaAtributosSchema>;
