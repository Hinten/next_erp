import { isValidElement } from 'react';
import { describe, expect, it } from 'vitest';
import type { SnapshotRow } from '@delfrance/data/hooks';
import { pedidoMeta, pedidoSchema, type Pedido } from '@delfrance/schemas';
import { extractFieldsFromSchema } from '@delfrance/ui';

import type { Direcao } from './direcao';
import type { IntegracaoLookup } from './integracaoLookup';
import { ClienteCell, NFCell } from './PedidoCells';
import { PEDIDO_ROW_LINK_COLUMN, pedidoVirtualColumns } from './PedidosListView';

/**
 * Guards the invariant that let the `disputa` column ship invisible.
 *
 * `disputa` (#1322) is declared in the virtual-column list with a `renderCell`
 * and a `dependsOn`, but its key was never added to
 * `pedidoMeta.defaultQuery.columns` — and `TableView` derives the visible set
 * from `defaultQuery.columns`, not from the virtual-column list. So on a fresh
 * browser the column rendered NOWHERE; the ColumnPicker was its only route on
 * screen, and nothing failed. Its own docstring calls this list "the dispatch
 * surface" and notes every other cell reads healthy while a mediation is open.
 *
 * A declared-but-unlisted column is invisible by construction, so only a test
 * that compares the two lists can catch it.
 */
describe('pedidos list column set', () => {
  const declared = pedidoMeta.defaultQuery?.columns ?? [];
  // The factory's argument only feeds cell/chip CLOSURES; every key, `dependsOn`
  // and `filter` is declared unconditionally, which is what makes an empty
  // lookup a faithful stand-in here.
  const lookup: IntegracaoLookup = { rows: [], byId: new Map(), status: 'success' };
  const columns = pedidoVirtualColumns(lookup, 'saida');
  const virtualKeys = columns.map((c) => c.key);

  // TableView's OWN visibility rule, not `Object.keys(schema.shape)`: a listed
  // key whose descriptor is `kind === 'unknown'` is skipped and renders nowhere
  // (`visibleColumns`). On this schema that is `itens` and `itensDevolvidos` —
  // both real shape keys — so a looser check would call them "visible" and let
  // the very defect this file exists to catch back in through the other door.
  const renderableSchemaKeys = extractFieldsFromSchema(pedidoSchema)
    .filter((d) => d.kind !== 'unknown')
    .map((d) => d.key);

  it('renders every virtual column it declares', () => {
    const unreachable = virtualKeys.filter((k) => !declared.includes(k));
    expect(
      unreachable,
      'declared in pedidoVirtualColumns but missing from pedidoMeta.defaultQuery.columns — they render nowhere',
    ).toEqual([]);
  });

  it('has no dead entry in defaultQuery.columns', () => {
    const dead = declared.filter(
      (k) => !virtualKeys.includes(k) && !renderableSchemaKeys.includes(k),
    );
    expect(
      dead,
      'listed in columns but renders nothing: it is neither a virtual column nor a schema field TableView will draw',
    ).toEqual([]);
  });

  it('keeps the projection on — every virtual column declares dependsOn', () => {
    // A visible virtual column WITHOUT `dependsOn` disables the Pipelines
    // `select()` entirely (TableView `selectFields`), turning every row into a
    // full-document read on the heaviest collection in the app.
    const undeclared = columns.filter((c) => c.dependsOn === undefined).map((c) => c.key);
    expect(
      undeclared,
      'missing dependsOn — this silently disables the select() projection',
    ).toEqual([]);
  });

  it('keeps the row-link column visible', () => {
    // Reads the prop's value rather than restating it, so retargeting
    // `rowLinkColumn` at a key `columns` never lists fails here. `TableView`
    // warns about an inert `rowLinkColumn`, but `rowLinkInertReason` only checks
    // that the key RESOLVES — never that it is among the visible columns, which
    // is exactly the gap this covers.
    expect(declared).toContain(PEDIDO_ROW_LINK_COLUMN);
  });

  it('Frete column projects the Loja Integrada identity the paid re-check hashes (step 15)', () => {
    // The etiqueta row reads both through the Frete cell alone: with the Canal
    // or Número column hidden, a projection without them would hand the soft
    // gate a pedido with no conta and no numero — "not imported", no check.
    const frete = columns.find((c) => c.key === 'frete');
    expect(frete?.dependsOn).toEqual(
      expect.arrayContaining(['freteInicial', 'ehSaida', 'integracaoPedidoOuterRef', 'numero']),
    );
  });

  it('NF column projects the cliente ref AND hands it to NFCell (#852)', () => {
    // NFCell's prop is OPTIONAL — so its 19 test renders compile unchanged —
    // which means dropping this wiring would fail nothing else: the 805
    // guidance would silently lose the cliente's name and cadastro link.
    const nf = columns.find((c) => c.key === 'nf');
    expect(nf?.dependsOn).toContain('clientePedidoOuterRef');

    const ref = 'documents/clientes/cli-1';
    const row = {
      id: 'p1',
      path: 'pedidos/p1',
      data: { clientePedidoOuterRef: ref } as unknown as Pedido,
    } satisfies SnapshotRow<Pedido>;
    const cell = nf?.renderCell(row);
    expect(isValidElement(cell)).toBe(true);
    if (!isValidElement<{ pedidoId: string; clientePedidoOuterRef?: unknown }>(cell)) return;
    expect(cell.type).toBe(NFCell);
    expect(cell.props).toEqual({ pedidoId: 'p1', clientePedidoOuterRef: ref });
  });

  it.each(['saida', 'entrada'] as const)(
    'Cliente column hands its own direction to the card (%s)',
    (direcao) => {
      const cliente = pedidoVirtualColumns(lookup, direcao).find((c) => c.key === 'cliente');
      const cell = cliente?.renderCell({
        id: 'p1',
        path: 'pedidos/p1',
        data: { clientePedidoOuterRef: 'documents/clientes/cli-1' } as unknown as Pedido,
      });
      expect(isValidElement(cell)).toBe(true);
      if (!isValidElement<{ direcao: Direcao }>(cell)) return;
      expect(cell.type).toBe(ClienteCell);
      expect(cell.props.direcao).toBe(direcao);
    },
  );
});
