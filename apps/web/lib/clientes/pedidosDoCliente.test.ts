import { resolveInitialTableState } from '@delfrance/ui';
import { describe, expect, it } from 'vitest';

import { pedidosDoClienteHref } from './pedidosDoCliente';

describe('pedidosDoClienteHref', () => {
  it.each(['/pedidos', '/pedidos/entradas'])('%s opens filtered to that cliente', (listPath) => {
    const url = new URL(pedidosDoClienteHref(listPath, 'cli-1'), 'https://erp.test');
    expect(url.pathname).toBe(listPath);
    // Read back by TableView's OWN hydration: a shape it does not know is
    // dropped silently, and the new tab would list every pedido.
    const { filters } = resolveInitialTableState({
      searchParams: url.searchParams,
      fields: [{ key: 'clientePedidoOuterRef', kind: 'string', label: 'Cliente' }],
      ownsSearch: true,
      memoryKey: null,
    });
    expect(filters).toEqual({
      clientePedidoOuterRef: { op: 'eq', value: 'documents/clientes/cli-1' },
    });
  });
});
