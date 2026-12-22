import { wireNumber } from '@delfrance/core/wire';
import { z } from 'zod';
import { calculateResponseSchema, type CartInsertRequest } from './types';

const numeroPedido = z.number();
const id = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^/]+$/);
const alvo = { pedidoId: id, incidenteId: id };
const operacao = z.enum(['devolucao', 'codigo', 'reenvio']);
const volume = z.strictObject({
  height: numeroPedido.positive(),
  length: numeroPedido.positive(),
  width: numeroPedido.positive(),
  weight: numeroPedido.positive(),
});
const selecao = z.strictObject({
  linha: numeroPedido.int().nonnegative(),
  quantidade: numeroPedido.positive(),
});
const base = { ...alvo, intFreteId: id, operacao };
const dados = z.strictObject({
  itens: z.array(selecao).min(1),
  volumes: z.array(volume).min(1),
  seguro: numeroPedido.min(1),
  email: z.union([z.email(), z.literal('')]),
  telefone: z.string().max(30),
  chave: z.string().max(44),
  declaracao: z.boolean(),
});
const cotar = { ...base, dados, versao: id };
export const pedidoFreteIncidenteSchema = z.discriminatedUnion('acao', [
  z.strictObject({ ...base, acao: z.literal('preparar') }),
  z.strictObject({ ...cotar, acao: z.literal('cotar') }),
  z.strictObject({
    ...cotar,
    acao: z.literal('comprar'),
    servico: numeroPedido.positive().int(),
    /** The quoted price the operator confirmed; the server re-quotes and must find it again. */
    preco: numeroPedido.positive(),
    /**
     * A cart price ABOVE `preco` that the operator accepted after a refusal.
     * Pays only a cart that costs exactly this — never a cap on anything else.
     * Sent only on that retry, so a browser ahead of its server still buys.
     */
    precoAceito: numeroPedido.positive().nullable().optional(),
    agencia: numeroPedido.int().positive().nullable(),
    confirmacao: operacao,
  }),
  z.strictObject({ ...alvo, acao: z.literal('retomar'), confirmacao: operacao }),
  z.strictObject({ ...alvo, acao: z.enum(['consultar', 'imprimir', 'dace']) }),
]);
export type PedidoFreteIncidente = z.infer<typeof pedidoFreteIncidenteSchema>;
export type DadosFreteIncidente = z.infer<typeof dados>;

const parte = z.object({
  nome: z.string(),
  endereco: z.string(),
  cidade: z.string(),
  uf: z.string(),
  cep: z.string(),
});
export const resumoFreteIncidenteSchema = z.object({
  versao: id,
  remetente: parte,
  destinatario: parte,
  telefone: z.string(),
  email: z.string(),
  itens: z.array(z.object({ nome: z.string(), quantidade: wireNumber(), unitario: wireNumber() })),
  volumes: z.array(volume),
});
export type ResumoFreteIncidente = z.infer<typeof resumoFreteIncidenteSchema>;
export const resultadoFreteIncidenteSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('preparo'), resumo: resumoFreteIncidenteSchema }),
  z.object({ tipo: z.literal('cotacao'), opcoes: calculateResponseSchema }),
  z.object({ tipo: z.literal('documento'), url: z.url({ protocol: /^https$/ }) }),
  z.object({ tipo: z.literal('situacao'), id, gerado: z.boolean(), codigo: z.string().nullable() }),
]);
export type ResultadoFreteIncidente = z.infer<typeof resultadoFreteIncidenteSchema>;

export interface ReverseCart {
  service: 1 | 2;
  new_sender_mail: string;
  new_sender_phone: string;
  insurance_value: number;
  package: DadosFreteIncidente['volumes'][number];
  options: { own_hand: false; receipt: false };
  order_id?: string;
  from?: unknown;
  to?: unknown;
  products?: unknown;
}

/** /cart/reverse has its own schema. Never switch to /cart on failure. */
export function montarReversa(
  cart: CartInsertRequest,
  dados: DadosFreteIncidente,
  original: string | null,
): ReverseCart {
  const box = dados.volumes[0];
  if (
    !box ||
    dados.volumes.length !== 1 ||
    (cart.service !== 1 && cart.service !== 2) ||
    !dados.email ||
    !dados.telefone
  )
    throw new RangeError('Código exige PAC ou SEDEX, contato e um volume.');
  return {
    service: cart.service,
    new_sender_mail: dados.email,
    new_sender_phone: dados.telefone,
    insurance_value: dados.seguro,
    package: box,
    options: { own_hand: false, receipt: false },
    ...(original
      ? { order_id: original }
      : { from: cart.from, to: cart.to, products: cart.products }),
  };
}
