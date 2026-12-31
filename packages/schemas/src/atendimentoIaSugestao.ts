import { z } from 'zod';

/** The most WhatsApp takes in a text message, and under a picture. */
export const MAX_TEXTO_WHATSAPP = 4_096;
export const MAX_LEGENDA_WHATSAPP = 1_024;

const idSchema = z.string().regex(/^[^/]+$/);

/** `POST /api/whatsapp/ia/sugestao`: what a person decided about a suggestion. */
export const responderSugestaoIaSchema = z.discriminatedUnion('acao', [
  z.object({ acao: z.literal('descartar'), conversaId: idSchema, turnoId: idSchema }),
  z.object({
    acao: z.literal('enviar'),
    conversaId: idSchema,
    turnoId: idSchema,
    texto: z.string().trim().min(1).max(MAX_TEXTO_WHATSAPP),
    comImagem: z.boolean(),
    /** Send it although the customer wrote after it was made. */
    mesmoAssim: z.boolean(),
  }),
]);
export type ResponderSugestaoIa = z.infer<typeof responderSugestaoIaSchema>;

/** The refusal that `mesmoAssim` overrules. */
export const CODIGO_SUGESTAO_MENSAGEM_NOVA = 'IA_SUGESTAO_MENSAGEM_NOVA';
