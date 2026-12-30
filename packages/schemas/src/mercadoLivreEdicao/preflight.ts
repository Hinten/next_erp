import { z } from 'zod';
import { categoriaAtributosSchema } from './categoria';
import { mlChartId, mlSizeChartWriteSchema } from '../tabelaDeMedidasMercadoLivre';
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
// Declared beside the chart schemas that use it (this file imports that one,
// so the reverse would be a cycle); re-exported so this stays its import site.
export { mlChartId };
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
export const UPTIN_APPROVAL_TTL_MS = 600_000;
export const UPTIN_CONFIRMATION =
  'O anúncio original será encerrado e será criado um anúncio por variação.';
export const mlUptinPreview = z.strictObject({
  integracaoId: mlDocumentId,
  produtoId: mlDocumentId,
  linkDocId: mlDocumentId,
  itemId: z.string().regex(/^MLB\d{1,24}$/),
  sellerId: z.number().int().positive(),
  estado: z.enum(['elegivel', 'bloqueado', 'pendente', 'concluida']),
  status: z.string().nullable(),
  variacoes: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[1-9]\d*$/),
        produtoId: mlDocumentId,
        linkDocId: mlDocumentId,
        sku: z.string().nullable(),
      }),
    )
    .max(100),
  bloqueios: z.array(z.string()),
  versao: z.string().regex(/^[0-9a-f]{64}$/),
});
export type MlUptinPreview = z.infer<typeof mlUptinPreview>;

/** The server adds the dispatch outcome to the proposal's JSON envelope. */
export const mlUptinSend = z
  .strictObject({
    uptin: mlUptinPreview,
    attempt: z.uuid(),
    consumed: z.boolean(),
    erro: z.string(),
  })
  .partial({ consumed: true, erro: true });

export function isEligibleUptin(item: MlUptinPreview): boolean {
  const rows = item.variacoes;
  return (
    item.estado === 'elegivel' &&
    item.bloqueios.length === 0 &&
    !!item.status &&
    item.status !== 'closed' &&
    rows.length > 0 &&
    new Set(rows.map((v) => v.id)).size === rows.length &&
    new Set(rows.map((v) => v.produtoId)).size === rows.length
  );
}

export const mlPreflightSchema = z.strictObject({
  uid: mlDocumentId,
  integracaoId: mlDocumentId,
  consulta: z.discriminatedUnion('tipo', [
    z.strictObject({
      tipo: z.literal('uptin'),
      produtoId: mlDocumentId,
      linkDocId: mlDocumentId,
    }),
    z.strictObject({
      tipo: z.literal('anuncios'),
      produtoId: mlDocumentId,
      linkDocId: mlDocumentId.nullable(),
      categoria: mlCategory.nullable(),
      tabMediId: mlDocumentId.nullish(),
      checarUptin: z.boolean().nullish(),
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
    // `termo` suggests, `categoria` opens one node, neither lists the roots.
    z
      .strictObject({
        tipo: z.literal('categorias'),
        termo: z.string().trim().min(2).max(120).nullable(),
        categoria: mlCategory.nullable(),
      })
      .refine((q) => !(q.termo && q.categoria)),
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
  /** Names root-first, the category last. Absent from an older backend. */
  caminho: z.array(z.string()).nullish(),
});
/** Categories offered to a `categorias` query: suggestions, roots or direct children. */
export const mlCategoryNavigation = z.object({
  /** The opened node's own path; null for suggestions and roots. */
  caminho: z.array(z.string()).nullable(),
  itens: z.array(
    z.object({
      category_id: mlCategory,
      nome: z.string().nullable(),
      caminho: z.array(z.string()).nullable(),
      /** Null ⇒ not known at this level. Only a leaf takes a listing. */
      leaf: z.boolean().nullable(),
    }),
  ),
});
export const mlPreflightResult = z.object({
  sellerId: z.number().int().positive(),
  modeloUP: z.boolean(),
  uptin: mlUptinPreview.nullish(),
  categorias: z.array(mlCategoryFacts).nullish(),
  navegacao: mlCategoryNavigation.nullish(),
  guiasVinculo: z
    .array(z.object({ guia: mlSizeChartWriteSchema, versao: z.string().regex(/^[0-9a-f]{64}$/) }))
    .max(10)
    .nullish(),
  anuncios: z
    .array(
      z.object({
        linkDocId: mlDocumentId,
        id: z.string().nullable(),
        uptin: mlUptinPreview.nullish(),
        pendencias: z.array(z.string()),
        /**
         * The attributes every member of a published User Products family shares,
         * with the value ML holds: a republish cannot change them. Absent for any
         * other listing, and from an older backend.
         */
        agrupamento: z
          .array(
            z.object({
              id: z.string(),
              value_id: z.string().nullable(),
              value_name: z.string().nullable(),
            }),
          )
          .nullish(),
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
