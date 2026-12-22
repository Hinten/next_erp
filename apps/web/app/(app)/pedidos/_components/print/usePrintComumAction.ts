'use client';

/**
 * The `/pedidos` TableView "Imprimir" bulk action — opens the
 * {@link PrintComumDialog} with the selected pedido ids. Mirrors the shape of
 * `useEmitirNFeAction` (action + modal state the page binds to the dialog).
 */
import { useState } from 'react';
import type { SnapshotRow } from '@delfrance/data/hooks';
import type { Pedido } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

export interface PrintComumModalState {
  readonly opened: boolean;
  readonly pedidoIds: ReadonlyArray<string>;
  /** How many of the selected pedidos were already printed (`foiImpresso`). */
  readonly alreadyPrintedCount: number;
  readonly onEmit: ((ids: readonly string[]) => Promise<void>) | undefined;
  readonly close: () => void;
}

export function usePrintComumAction(emitAction: ActionConfig<Pedido>): {
  readonly action: ActionConfig<Pedido>;
  readonly printAndEmitAction: ActionConfig<Pedido>;
  readonly printModal: PrintComumModalState;
} {
  const [state, setState] = useState<{
    opened: boolean;
    pedidoIds: string[];
    rows: SnapshotRow<Pedido>[];
    emit: boolean;
  }>({ opened: false, pedidoIds: [], rows: [], emit: false });

  function open(rows: typeof state.rows, emit: boolean) {
    if (!rows.length) return;
    setState({ opened: true, pedidoIds: rows.map((r) => r.id), rows: [...rows], emit });
  }

  const action: ActionConfig<Pedido> = {
    id: 'print-comum',
    label: 'Imprimir',
    color: 'blue',
    requiresSelection: true,
    run: (rows) => open(rows, false),
  };

  // TableView applies the same eligibility checks and reports refusals.
  // The operator confirms issuance only after the browser print dialog.
  const { confirm: _confirm, ...eligibleAction } = emitAction;
  const printAndEmitAction: ActionConfig<Pedido> = {
    ...eligibleAction,
    id: 'print-comum-emit-nfe',
    label: 'Imprimir + Emitir NF-e',
    run: (rows) => open(rows, true),
  };

  const printModal: PrintComumModalState = {
    opened: state.opened,
    pedidoIds: state.pedidoIds,
    // The table projects dtImpressao even when foiImpresso is absent.
    alreadyPrintedCount: state.rows.filter(
      (r) => r.data.foiImpresso === true || r.data.dtImpressao != null,
    ).length,
    onEmit: state.emit
      ? async (ids) => {
          const printed = new Set(ids);
          const rows = state.rows.filter((r) => printed.has(r.id));
          if (rows.length) await emitAction.run(rows);
        }
      : undefined,
    close: () => setState((s) => ({ ...s, opened: false })),
  };

  return { action, printAndEmitAction, printModal };
}
