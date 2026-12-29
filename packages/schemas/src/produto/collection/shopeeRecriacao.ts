/**
 * The 409 a Shopee republish answers when it would RE-CREATE the listing's
 * variations: what is on Shopee now, what the ERP would put there, and what each
 * price does. Nothing is changed until the operator sends `assinatura` back in
 * `confirmarRecriarVariacoes`.
 *
 * One envelope (#1369): `apps/shopee` builds its body against it and the
 * produto's Shopee tab parses it. Not a collection; pure, no clock.
 */
import { z } from 'zod';

export const CODIGO_RECRIAR_VARIACOES_SHOPEE = 'SHOPEE_RECRIAR_VARIACOES';

/** Why the republish stopped to ask. */
export const motivoRecriacaoShopeeSchema = z.enum([
  /** No confirmation came with the request. */
  'confirmar',
  /** One came, for a summary that is no longer true. */
  'mudou',
  /** Confirmed, but a price goes down and "Permitir baixar preços" is off. */
  'preco-menor',
  /** A price moves past the change cap. No tick lets it through. */
  'preco-bloqueado',
]);
export type MotivoRecriacaoShopee = z.infer<typeof motivoRecriacaoShopeeSchema>;
export const MOTIVO_RECRIACAO_SHOPEE = {
  confirmar: 'confirmar',
  mudou: 'mudou',
  precoMenor: 'preco-menor',
  precoBloqueado: 'preco-bloqueado',
} as const satisfies Record<string, MotivoRecriacaoShopee>;

/** What one variation's price needs before the re-creation may run. */
export const precoNaRecriacaoShopeeSchema = z.enum(['livre', 'autorizar', 'bloqueado']);
export type PrecoNaRecriacaoShopee = z.infer<typeof precoNaRecriacaoShopeeSchema>;
export const PRECO_NA_RECRIACAO_SHOPEE = {
  livre: 'livre',
  autorizar: 'autorizar',
  bloqueado: 'bloqueado',
} as const satisfies Record<string, PrecoNaRecriacaoShopee>;

/** One side of a variation. `null` ⇔ Shopee sent no readable value. */
const ladoDaVariacaoShopeeSchema = z.object({
  nome: z.string(),
  preco: z.number().nullable(),
  estoque: z.number().nullable(),
});

export const respostaRecriarVariacoesShopeeSchema = z.object({
  code: z.literal(CODIGO_RECRIAR_VARIACOES_SHOPEE),
  motivo: motivoRecriacaoShopeeSchema,
  /** Opaque. Changes when a live variation, an option or a price does; never with stock. */
  assinatura: z.string().min(1),
  /** The option types (Tamanho, Cor), in order. */
  tiersAntes: z.array(z.string()),
  tiersDepois: z.array(z.string()),
  /** A variation has less stock than Shopee's minimum: the listing is paused meanwhile. */
  pausaDuranteATroca: z.boolean(),
  /** The drop cap in force, as a percentage; `null` = none. */
  maxQuedaPct: z.number().nullable(),
  /** `antes: null` ⇒ new on Shopee; `depois: null` ⇒ leaves the listing. Never both. */
  variacoes: z.array(
    z.object({
      produtoId: z.string().nullable(),
      antes: ladoDaVariacaoShopeeSchema.nullable(),
      depois: ladoDaVariacaoShopeeSchema.nullable(),
      preco: precoNaRecriacaoShopeeSchema,
    }),
  ),
});
export type RespostaRecriarVariacoesShopee = z.infer<typeof respostaRecriarVariacoesShopeeSchema>;
