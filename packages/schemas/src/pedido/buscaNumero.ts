import { PEDIDO_AMAZON_REGEX } from '../notificacaoAmazon';

// Observed order/pack IDs and order_sn values. Unknown formats must remain
// searchable by substring, including ambiguous short Loja Integrada numbers.
const MERCADO_LIVRE = /^2000[0-9]{12}$/;
const SHOPEE = /^[0-9]{6}[A-Za-z0-9]{8}$/;

export function buscaNumeroPedido(input: string): { op: 'eq' | 'contains'; value: string } {
  const value = input.trim();
  if (SHOPEE.test(value)) return { op: 'eq', value: value.toUpperCase() };
  if (PEDIDO_AMAZON_REGEX.test(value) || MERCADO_LIVRE.test(value)) return { op: 'eq', value };
  return { op: 'contains', value };
}
