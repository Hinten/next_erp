import { z } from 'zod';
import { categoriaAtributosSchema } from './categoria';
import { mlSizeChartWriteSchema } from '../tabelaDeMedidasMercadoLivre';
import { naoDocId } from '../shared/outerRef';

export const mlDocumentId = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .refine(
    (value) => !naoDocId(value) && !['__proto__', 'constructor', 'prototype'].includes(value),
  );
export const mlDomain = z.string().regex(/^MLB-[A-Z0-9_-]{1,100}$/);
export const mlCategory = z.string().regex(/^MLB[0-9]{1,18}$/);
export const mlChartId = z.string().regex(/^[0-9]{1,24}$/);
const attrId = z.string().regex(/^[A-Za-z0-9_]{1,100}$/);
const val = z.string().trim().min(1).max(240).nullable().optional();
const attrValue = z
  .strictObject({ value_id: val, value_name: val })
  .refine((v) => !!(v.value_id || v.value_name));
export const mlAttrInput = z.strictObject({
  id: attrId,
  value_id: val,
  value_name: val,
  unit_id: val,
});
export const mlChartFilters = z.array(mlAttrInput).max(20);
export const mlChartCell = mlAttrInput.extend({
  valueList: z.array(attrValue).max(50).nullable().optional(),
});
export const mlStrictChart = z.strictObject({
  nome: z.string().trim().min(1).max(60),
  domain_id: mlDomain,
  tipo: z.enum(['BODY_MEASURE', 'CLOTHING_MEASURE']).nullable(),
  main_attribute_id: attrId,
  attributes: mlChartFilters,
  rows: z
    .array(
      z.strictObject({
        varianteId: mlDocumentId,
        attributes: z.array(mlChartCell).min(1).max(64),
      }),
    )
    .min(1)
    .max(100),
});
export const mlPreflightSchema = z.strictObject({
  uid: mlDocumentId,
  integracaoId: mlDocumentId,
  consulta: z.discriminatedUnion('tipo', [
    z.strictObject({
      tipo: z.literal('anuncios'),
      produtoId: mlDocumentId,
      linkDocId: mlDocumentId.nullable(),
      categoria: mlCategory.nullable(),
      tabMediId: mlDocumentId.nullish(),
    }),
    z.strictObject({
      tipo: z.literal('buscar'),
      dominio: mlDomain,
      atributos: mlChartFilters,
      offset: z.number().int().min(0).max(5000),
      limite: z.number().int().min(1).max(10),
    }),
    z.strictObject({ tipo: z.literal('guia'), chartId: mlChartId }),
    z.strictObject({
      tipo: z.literal('grade'),
      dominio: mlDomain,
      atributos: mlChartFilters,
      medida: z.enum(['BODY_MEASURE', 'CLOTHING_MEASURE']).nullable(),
    }),
    z.strictObject({
      tipo: z.literal('envio'),
      tabMediId: mlDocumentId,
      chartIndex: z.number().int().min(0).max(200),
    }),
  ]),
});
export type MlPreflight = z.infer<typeof mlPreflightSchema>;
const options = z.array(z.object({ id: z.string(), name: z.string() }));
export const mlGrade = z.object({
  dominio: mlDomain,
  filtros: z.array(
    z.object({ id: z.string(), required: z.boolean(), kind: z.string(), values: options }),
  ),
  tipos: z.array(z.string()),
  maximo: z.number().int().nullable(),
  principais: z.array(z.string()),
  colunas: z.array(
    z.object({
      key: z.string(),
      required: z.boolean(),
      sizeEquivalence: z.boolean().default(false),
      unit: z.object({ default: z.string().nullable(), options }),
      parts: z.array(z.object({ attributeId: z.string(), kind: z.string(), values: options })),
    }),
  ),
});
export const mlCategoryFacts = categoriaAtributosSchema.extend({
  category_id: mlCategory,
  dominio: z.string().nullable(),
  usaGuia: z.boolean(),
});
export const mlPreflightResult = z.object({
  sellerId: z.number().int().positive(),
  modeloUP: z.boolean(),
  categorias: z.array(mlCategoryFacts).nullish(),
  guiasVinculo: z
    .array(z.object({ guia: mlSizeChartWriteSchema, versao: z.string().regex(/^[0-9a-f]{64}$/) }))
    .max(10)
    .nullish(),
  anuncios: z
    .array(
      z.object({
        linkDocId: mlDocumentId,
        id: z.string().nullable(),
        pendencias: z.array(z.string()),
        itens: z.array(
          z.object({
            id: z.string(),
            estado: z.string().nullable(),
            motivos: z.array(z.string()),
            preco: z.number().nullable(),
            vendas: z.number().nullable(),
          }),
        ),
      }),
    )
    .nullish(),
  grade: mlGrade.nullish(),
  guia: mlSizeChartWriteSchema.nullish(),
  versao: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullish(),
  busca: z
    .object({
      guias: z.array(z.object({ id: mlChartId, nome: z.string().nullable(), dominio: mlDomain })),
      proximo: z.number().nullable(),
    })
    .nullish(),
});
export type MlPreflightResult = z.infer<typeof mlPreflightResult>;
