import type { Route } from 'next';

/**
 * Link to a pedidos list (`/pedidos` or `/pedidos/entradas`) already filtered to
 * one cliente, shared by the Clientes list's actions and the pedidos list's
 * cliente card.
 *
 * The value is the `<op>:<value>` form `TableView` reads from its URL, over the
 * canonical `documents/clientes/<id>` ref a pedido stores.
 *
 * ⚠️ `TableView` reads its URL once, on mount. Open this in a new tab: from the
 * same list, a same-tab navigation changes the address and filters nothing.
 */
export function pedidosDoClienteHref(listPath: string, clienteId: string): Route {
  const params = new URLSearchParams({
    clientePedidoOuterRef: `eq:documents/clientes/${clienteId}`,
  });
  return `${listPath}?${params}` as Route;
}
