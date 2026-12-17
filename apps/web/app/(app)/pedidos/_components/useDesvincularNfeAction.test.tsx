import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Pedido } from '@delfrance/schemas';

const m = vi.hoisted(() => ({ permitido: true, desvincular: vi.fn() }));

vi.mock('./useDesvincularNfe', () => ({
  useDesvincularNfe: () => ({ permitido: m.permitido, desvincular: m.desvincular, element: null }),
}));

import { useDesvincularNfeAction } from './useDesvincularNfeAction';

function row(id: string) {
  return { id, path: `pedidos/${id}`, data: {} as Pedido };
}

afterEach(() => {
  m.permitido = true;
  vi.clearAllMocks();
});

describe('useDesvincularNfeAction', () => {
  it('is a single-selection action that refreshes the list', () => {
    const { action } = renderHook(() => useDesvincularNfeAction()).result.current;
    expect(action).toMatchObject({
      id: 'desvincular-nfe',
      label: 'Desvincular NF-e',
      requiresSelection: true,
      maxSelection: 1,
      refreshOnComplete: true,
    });
  });

  it('runs the shared flow on the selected pedido', async () => {
    const { action } = renderHook(() => useDesvincularNfeAction()).result.current;
    await action?.run([row('PED-1')]);
    expect(m.desvincular).toHaveBeenCalledWith('PED-1');
  });

  it('no-ops with no rows', async () => {
    const { action } = renderHook(() => useDesvincularNfeAction()).result.current;
    await action?.run([]);
    expect(m.desvincular).not.toHaveBeenCalled();
  });

  it('is absent without fiscal + pedido write — never a button that can only fail', () => {
    m.permitido = false;
    expect(renderHook(() => useDesvincularNfeAction()).result.current.action).toBeNull();
  });
});
