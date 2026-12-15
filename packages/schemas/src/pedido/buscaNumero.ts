import { PEDIDO_AMAZON_REGEX } from '../notificacaoAmazon';

// Keep unknown formats searchable by substring. A numeric prefix followed by
// a dash could be an incomplete Amazon ID, so it doesn't qualify as an ERP ID.
const ERP = /^(?![0-9]+-)[\p{L}0-9]{1,3}-[0-9]{6,}$/u;
const LOJA_INTEGRADA = /^[25][0-9]{4}$/;
const MERCADO_LIVRE = /^2000[0-9]{12}$/;
const SHOPEE = /^[0-9]{6}[A-Za-z0-9]{8}$/;

export function buscaNumeroPedido(input: string): { op: 'eq' | 'contains'; value: string } {
  const value = input.trim();
  if (ERP.test(value) || SHOPEE.test(value)) return { op: 'eq', value: value.toUpperCase() };
  if (LOJA_INTEGRADA.test(value) || PEDIDO_AMAZON_REGEX.test(value) || MERCADO_LIVRE.test(value)) {
    return { op: 'eq', value };
  }
  return { op: 'contains', value };
}
