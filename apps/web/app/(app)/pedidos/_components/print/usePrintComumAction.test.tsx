import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { Pedido } from '@delfrance/schemas';

import { usePrintComumAction } from './usePrintComumAction';
import { useEmitirNFeAction } from '@/lib/nfe/bulkEmit';
import { ESTADO_FRETE, ESTADO_PEDIDO } from '@delfrance/schemas';

const emitir = vi.hoisted(() => vi.fn());
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => ({ emitir }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showErrorNotification: vi.fn(),
  showCopyableNotification: vi.fn(),
}));

function useActions() {
  const { action, loteModal } = useEmitirNFeAction();
  return { ...usePrintComumAction(action), loteModal, emit: action };
}

function row(id: string, foiImpresso: boolean) {
  return { id, path: `pedidos/${id}`, data: { foiImpresso } as Pedido };
}

describe('usePrintComumAction', () => {
  it('opens the modal and counts already-printed pedidos', () => {
    const { result } = renderHook(useActions);

    act(() => {
      void result.current.action.run([row('a', true), row('b', false), row('c', true)]);
    });

    expect(result.current.printModal.opened).toBe(true);
    expect(result.current.printModal.pedidoIds).toEqual(['a', 'b', 'c']);
    expect(result.current.printModal.alreadyPrintedCount).toBe(2);
    expect(result.current.printModal.onEmit).toBeUndefined();
  });

  it('reports zero when none were printed', () => {
    const { result } = renderHook(useActions);
    act(() => {
      void result.current.action.run([row('a', false), row('b', false)]);
    });
    expect(result.current.printModal.alreadyPrintedCount).toBe(0);
  });

  it('counts pedidos printed via dtImpressao when foiImpresso is not projected', () => {
    // The /pedidos TableView projects only column fields, so `foiImpresso` is
    // often absent; `dtImpressao` (the "Imp." column) is the reliable signal.
    const { result } = renderHook(useActions);
    act(() => {
      void result.current.action.run([
        { id: 'a', path: 'pedidos/a', data: { dtImpressao: 1_700_000_000_000_000 } as Pedido },
        { id: 'b', path: 'pedidos/b', data: {} as Pedido },
      ]);
    });
    expect(result.current.printModal.alreadyPrintedCount).toBe(1);
  });

  it('keeps the NF-e eligibility checks but defers confirmation until after printing', () => {
    const { result } = renderHook(useActions);
    const { printAndEmitAction: combined, emit, action } = result.current;
    expect(emit.confirm).toBeDefined();
    expect(combined.confirm).toBeUndefined();
    expect(action.rowIneligibleReason).toBeUndefined();
    expect(combined.rowEligibilityFields).toEqual(emit.rowEligibilityFields);
    const pedido = row('a', false);
    expect(combined.rowIneligibleReason?.(pedido)).toBeNull();
    pedido.data.estado = ESTADO_PEDIDO.cancelado;
    expect(combined.rowIneligibleReason?.(pedido)).toMatch(/cancelado/i);
    const freight = row('b', false);
    freight.data.freteInicial = { estado: ESTADO_FRETE.cancelado } as Pedido['freteInicial'];
    expect(combined.rowIneligibleReason?.(freight)).toContain('frete cancelado');
  });

  it('opens the batch with the printed subset even if the selection changes', async () => {
    const { result } = renderHook(useActions);
    const rows = [row('a', true), row('b', false), row('c', false)];
    act(() => {
      void result.current.printAndEmitAction.run(rows);
    });
    rows.splice(0, 3, row('d', false));
    expect(result.current.printModal.alreadyPrintedCount).toBe(1);
    await act(async () => {
      await result.current.printModal.onEmit?.(['a', 'c']);
    });
    expect(result.current.loteModal.pedidoIds).toEqual(['a', 'c']);
    expect(result.current.loteModal.opened).toBe(true);
  });

  it('uses single emission when just one model succeeded', async () => {
    emitir.mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(useActions);
    act(() => {
      void result.current.printAndEmitAction.run([row('a', false), row('b', false)]);
    });
    await act(async () => {
      await result.current.printModal.onEmit?.(['b']);
    });
    expect(emitir).toHaveBeenCalledExactlyOnceWith('b');
    expect(result.current.loteModal.opened).toBe(false);
  });
});
