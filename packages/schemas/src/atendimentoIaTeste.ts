import { z } from 'zod';
import { motivoTransferenciaIaSchema, resumoSessaoIaSchema } from './atendimentoIa';
import { configAtendimentoIaSchema, promptAtendimentoIaSchema } from './configAtendimentoIa';
import { ferramentaTurnoIaSchema, usoTurnoIaSchema } from './turnoIa';

/**
 * `POST /api/whatsapp/ia/testar`: one turn of the attendant with the settings as they are
 * on the page, saved or not. Stateless: the page sends the whole chat every time.
 */

export const mensagemDeTurnoIaSchema = z.object({
  de: z.enum(['cliente', 'loja']),
  texto: z.string().trim().min(1).max(4_096),
});
export type MensagemDeTurnoIa = z.infer<typeof mensagemDeTurnoIaSchema>;

/** An answer the check did not let through, and why. */
export const respostaRecusadaIaSchema = z.object({
  texto: z.string(),
  problemas: z.array(z.string()),
});
export type RespostaRecusadaIa = z.infer<typeof respostaRecusadaIaSchema>;

/**
 * Who the test customer is. No real customer is read by a test. What the page tells the
 * person testing and what the tools compare are this same record.
 */
export const CLIENTE_DE_TESTE_IA = {
  nome: 'Maria Teste da Silva',
  email: 'maria.teste@exemplo.com',
  cep: '01310-100',
  numeroPedido: '1001',
} as const;

/** The confirmation of the test customer, carried by the page between turns. */
export const clienteDeTesteIaSchema = z.object({
  confirmado: z.boolean().default(false),
  falhas: z.number().int().min(0).max(100).default(0),
});
export type ClienteDeTesteIa = z.infer<typeof clienteDeTesteIaSchema>;

export const MAX_MENSAGENS_TESTE_IA = 60;

export const testarIaPedidoSchema = z.object({
  /** The WhatsApp account whose price list and depósito are used. */
  contaId: z.string().min(1).max(1_500),
  config: configAtendimentoIaSchema.pick({
    modelo: true,
    temperatura: true,
    maxOutputTokens: true,
    raciocinio: true,
    politicas: true,
    limites: true,
    integracoesFrete: true,
  }),
  prompt: promptAtendimentoIaSchema,
  mensagens: z
    .array(mensagemDeTurnoIaSchema)
    .min(1)
    .max(MAX_MENSAGENS_TESTE_IA)
    .refine((m) => m.at(-1)?.de === 'cliente', 'A última mensagem deve ser do cliente.'),
  cliente: clienteDeTesteIaSchema.prefault({}),
});
export type TestarIaPedido = z.input<typeof testarIaPedidoSchema>;

export const testarIaRespostaSchema = z.object({
  /** What the customer would read. Null = a person takes over. */
  resposta: z.string().nullable(),
  imagemUrl: z.string().nullable(),
  transferencia: z
    .object({
      motivo: motivoTransferenciaIaSchema,
      resumo: resumoSessaoIaSchema.nullable(),
      detalhe: z.string().nullable(),
    })
    .nullable(),
  recusadas: z.array(respostaRecusadaIaSchema),
  /** Unlike the log of a real turn, with what was asked and answered, as JSON text. */
  ferramentas: z.array(
    ferramentaTurnoIaSchema.extend({ argumentos: z.string(), resultado: z.string() }),
  ),
  modelo: z.string(),
  uso: usoTurnoIaSchema,
  /** Null when the price of the model is not known here. */
  custoUsd: z.number().nullable(),
  duracaoMs: z.number().nonnegative(),
  cliente: clienteDeTesteIaSchema,
});
export type TestarIaResposta = z.infer<typeof testarIaRespostaSchema>;
