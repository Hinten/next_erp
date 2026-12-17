import { buscaNumeroPedido, normalizeDocumento, rastreioCorreios } from '@delfrance/schemas';

export type ModoBusca = 'Inteligente' | 'Endereço' | 'Rastreio';

// Match the shape, independent of check digits, so even a typo stays an indexed lookup.
export function filtroDocumento(input: string) {
  const term = input.trim();
  const value = normalizeDocumento(term);
  if (
    /^(?:\d{3}\.?\d{3}\.?\d{3}-?\d{2}|[a-z0-9]{2}\.?[a-z0-9]{3}\.?[a-z0-9]{3}\/?[a-z0-9]{4}-?\d{2})$/i.test(
      term,
    )
  ) {
    return { op: 'eq' as const, value };
  }
  return { op: 'contains' as const, value: value || term };
}

export function identificarBusca(input: string, modo: ModoBusca, canReadOrders: boolean) {
  const value = input.trim();
  const endereco = { tipo: 'Endereço', value } as const;
  if (modo === 'Endereço') return endereco;
  const codigo =
    rastreioCorreios(value) ?? (/^BR\d{12}[A-Z]$/i.test(value) ? value.toUpperCase() : null);
  if (modo === 'Rastreio' || codigo) return { tipo: 'Rastreio', value: codigo ?? value } as const;
  const doc = filtroDocumento(value);
  const numero = buscaNumeroPedido(value);
  // A Shopee number ending in two digits can also be a CNPJ. Keep the
  // permission-dependent interpretation in the query key and the preview.
  if (canReadOrders && doc.op === 'eq' && doc.value.length === 14 && numero.op === 'eq')
    return { tipo: 'CNPJ ou pedido', value: doc.value } as const;
  if (doc.op === 'eq')
    return { tipo: doc.value.length === 11 ? 'CPF' : 'CNPJ', value: doc.value } as const;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { tipo: 'E-mail', value } as const;
  if (numero.op === 'eq') return { tipo: 'Pedido', value: numero.value } as const;
  return endereco;
}

export function lerBusca(term: string): { modo: ModoBusca; input: string } {
  for (const modo of ['Endereço', 'Rastreio'] as const) {
    if (term.startsWith(modo + ':')) return { modo, input: term.slice(modo.length + 1) };
  }
  return { modo: 'Inteligente', input: term };
}
