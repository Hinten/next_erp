import { z } from 'zod';
import { produtoExtraDataSchema } from './collection/extraData';
import { produtoSchema } from './collection/produto';

/**
 * The deployed callable names (#2264) — each is an export key of
 * `apps/functions/src/index.ts` (`src/produtos/assistente/assistente.ts`), and the
 * browser calls them through `apps/web/lib/produtos/assistente/client.ts`. One
 * constant for both sides: rename one and the other moves with it.
 */
export const PRODUTO_ASSISTENTE_CALLABLE = {
  /** `produtoAssistenteRequestSchema` → `produtoAssistenteResponseSchema`. */
  sugerir: 'sugerirProdutoAssistente',
  /** `produtoAssistentePesquisaRequestSchema` → `produtoAssistentePesquisaResponseSchema`. */
  pesquisar: 'pesquisarProdutoAssistente',
  /** No data → the settings page's model list (`apps/web`'s `iaModelosSchema`). */
  modelos: 'modelosProdutoAssistente',
} as const;
export type ProdutoAssistenteCallable =
  (typeof PRODUTO_ASSISTENTE_CALLABLE)[keyof typeof PRODUTO_ASSISTENTE_CALLABLE];

export const PRODUTO_ASSISTENTE_MAX_FOTOS = 3;
export const PRODUTO_ASSISTENTE_MAX_FOTO_BYTES = 2 * 1024 * 1024;

const produtoAssistenteFotoSchema = z.strictObject({
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']),
  base64: z
    .base64()
    .min(1)
    .max(Math.ceil(PRODUTO_ASSISTENTE_MAX_FOTO_BYTES / 3) * 4),
});

const dimensoesConfirmadas = {
  pesoLiquidoKg: z.number().positive().nullable().optional(),
  pesoBrutoKg: z.number().positive().nullable().optional(),
  alturaCm: z.number().positive().nullable().optional(),
  larguraCm: z.number().positive().nullable().optional(),
  profundidadeCm: z.number().positive().nullable().optional(),
};

const categoria = z
  .string()
  .max(512)
  .regex(/^documents\/categorias\/[^/]+$/);
const marca = produtoExtraDataSchema.shape.marca.unwrap().unwrap().trim().min(1);
const palavras = z.array(z.string().trim().min(1).max(100)).min(1).max(30);

// This wire describes a draft that can still be incomplete or invalid. Only
// the proposed replacement values need to meet the product's write schema.
const cadastro = z.strictObject({
  nome: z.string().max(500).nullable().optional(),
  descricao: z.string().max(6000).nullable().optional(),
  marca: z.string().max(500).nullable().optional(),
  metaDescricao: z.string().max(500).nullable().optional(),
  keyWords: z.array(z.string().max(150)).max(50).nullable().optional(),
  dados: z
    .record(
      z.string().min(1).max(80),
      z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]),
    )
    .refine((dados) => Object.keys(dados).length <= 40)
    .nullable()
    .optional(),
});

export const produtoAssistenteRequestSchema = z.strictObject({
  pedido: z.string().trim().min(1).max(2000),
  cadastro,
  fotos: z
    .array(produtoAssistenteFotoSchema)
    .max(PRODUTO_ASSISTENTE_MAX_FOTOS)
    .nullable()
    .optional(),
  confirmados: z
    .strictObject({
      ...dimensoesConfirmadas,
      marca: marca.nullable().optional(),
      categoriaProdutoOuterRef: categoria.nullable().optional(),
      observacoes: z.string().trim().min(1).max(2000).nullable().optional(),
    })
    .nullable()
    .optional(),
});

const fundamentacao = {
  motivo: z.string().trim().min(1).max(400),
  evidencias: z
    .array(
      z.strictObject({
        fonte: z.string().min(1).max(90),
        trecho: z.string().trim().min(1).max(250),
      }),
    )
    .min(1)
    .max(8),
};

export const produtoAssistenteSugestaoSchema = z.discriminatedUnion('campo', [
  z.strictObject({
    campo: z.literal('nome'),
    valor: z.string().trim().pipe(produtoSchema.shape.nome),
    ...fundamentacao,
  }),
  z.strictObject({
    campo: z.literal('descricao'),
    valor: produtoExtraDataSchema.shape.descricao.unwrap().unwrap().trim().min(1),
    ...fundamentacao,
  }),
  z.strictObject({
    campo: z.literal('metaDescricao'),
    valor: produtoExtraDataSchema.shape.metaDescricao.unwrap().unwrap().trim().min(1),
    ...fundamentacao,
  }),
  z.strictObject({ campo: z.literal('keyWords'), valor: palavras, ...fundamentacao }),
  z.strictObject({ campo: z.literal('marca'), valor: marca, ...fundamentacao }),
  z.strictObject({
    campo: z.literal('categoriaProdutoOuterRef'),
    valor: categoria,
    ...fundamentacao,
  }),
  z.strictObject({
    campo: z.literal('pesoLiquidoKg'),
    valor: z.number().positive(),
    ...fundamentacao,
  }),
  z.strictObject({
    campo: z.literal('pesoBrutoKg'),
    valor: z.number().positive(),
    ...fundamentacao,
  }),
  z.strictObject({ campo: z.literal('alturaCm'), valor: z.number().positive(), ...fundamentacao }),
  z.strictObject({ campo: z.literal('larguraCm'), valor: z.number().positive(), ...fundamentacao }),
  z.strictObject({
    campo: z.literal('profundidadeCm'),
    valor: z.number().positive(),
    ...fundamentacao,
  }),
]);

export const produtoAssistenteResponseSchema = z.strictObject({
  resposta: z.string().trim().min(1).max(2400),
  sugestoes: z.array(produtoAssistenteSugestaoSchema).max(11),
  pendencias: z.array(z.string().trim().min(1).max(400)).max(12),
  acoes: z
    .array(
      z.discriminatedUnion('tipo', [
        z.strictObject({ tipo: z.literal('precos') }),
        z.strictObject({ tipo: z.literal('pesquisa') }),
        z.strictObject({
          tipo: z.literal('kit'),
          componentes: z
            .array(
              z.strictObject({
                nome: z.string().trim().min(1).max(120),
                quantidade: z.number().int().positive().max(999).nullable(),
              }),
            )
            .min(1)
            .max(12),
        }),
        z.strictObject({
          tipo: z.literal('variacoes'),
          opcoes: z
            .array(
              z.strictObject({
                grupo: z.string().trim().min(1).max(100),
                valor: z.string().trim().min(1).max(100),
              }),
            )
            .min(1)
            .max(24),
        }),
      ]),
    )
    .max(4)
    .default([]),
});

export const produtoAssistentePesquisaRequestSchema = z.strictObject({
  consulta: z.string().trim().min(2).max(250),
});

export const produtoAssistentePesquisaResponseSchema = z.strictObject({
  resposta: z.string().min(1).max(8000),
  fontes: z
    .array(
      z.strictObject({ titulo: z.string().min(1).max(500), url: z.url({ protocol: /^https$/ }) }),
    )
    .min(1)
    .max(12),
  sugestoesHtml: z.string().min(1).max(24_000),
});

export type ProdutoAssistenteRequest = z.input<typeof produtoAssistenteRequestSchema>;
export type ProdutoAssistenteResponse = z.output<typeof produtoAssistenteResponseSchema>;
export type ProdutoAssistenteSugestao = z.output<typeof produtoAssistenteSugestaoSchema>;
export type ProdutoAssistenteAcao = ProdutoAssistenteResponse['acoes'][number];
export type ProdutoAssistentePesquisaRequest = z.input<
  typeof produtoAssistentePesquisaRequestSchema
>;
export type ProdutoAssistentePesquisaResponse = z.output<
  typeof produtoAssistentePesquisaResponseSchema
>;
