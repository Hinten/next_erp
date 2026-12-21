/**
 * "Recalcular preços" as a canal TableView action: who gets it, which contas it
 * refuses, and where it takes the operator — straight to the recalculation
 * screen for one lista, through the picker for two.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { SnapshotRow } from '@delfrance/data/hooks';
import type { Integracao } from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  allowed: true,
  push: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  usePermission: () => ({ allowed: h.allowed, loading: false }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push }),
}));

const {
  MOTIVO_SEM_TABELA,
  RecalcularPrecosDialog,
  listasParaRecalculo,
  useRecalcularPrecosAction,
} = await import('./useRecalcularPrecosAction');

function row(
  refs: { normal?: string | null; promocional?: string | null },
  nome = 'Conta A',
): SnapshotRow<Integracao> {
  return {
    id: 'conta-a',
    path: 'integracao/conta-a',
    data: {
      nome,
      tabelaNormalOuterRef: refs.normal ?? null,
      tabelaPromocionalOuterRef: refs.promocional ?? null,
    } as unknown as Integracao,
  };
}

beforeEach(() => {
  h.allowed = true;
  h.push.mockReset();
});

describe('useRecalcularPrecosAction — who gets it', () => {
  it('is absent without produto.write', () => {
    h.allowed = false;
    const { result } = renderHook(() => useRecalcularPrecosAction());
    expect(result.current.action).toBeNull();
  });

  it('is a one-conta action that declares every field it reads', () => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    const action = result.current.action;
    expect(action?.requiresSelection).toBe(true);
    expect(action?.maxSelection).toBe(1);
    // `row.data` is a projection: an undeclared field would refuse every row.
    expect(action?.rowEligibilityFields).toEqual(
      expect.arrayContaining(['tabelaNormalOuterRef', 'tabelaPromocionalOuterRef', 'nome']),
    );
  });
});

describe('useRecalcularPrecosAction — which contas it refuses', () => {
  it('refuses a conta with no price table', () => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    expect(result.current.action?.rowIneligibleReason?.(row({}))).toBe(MOTIVO_SEM_TABELA);
  });

  it('refuses a ref that names no id', () => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    expect(result.current.action?.rowIneligibleReason?.(row({ normal: '/' }))).toBe(
      MOTIVO_SEM_TABELA,
    );
  });

  it.each([
    ['normal only', { normal: 'listaPreco/normal-1' }],
    ['promocional only', { promocional: 'listaPreco/promo-1' }],
    ['both', { normal: 'listaPreco/normal-1', promocional: 'listaPreco/promo-1' }],
  ])('accepts a conta with %s', (_, refs) => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    expect(result.current.action?.rowIneligibleReason?.(row(refs))).toBeNull();
  });
});

describe('useRecalcularPrecosAction — where it goes', () => {
  it.each([
    ['normal', { normal: 'listaPreco/normal-1' }, 'normal-1'],
    ['promocional', { promocional: 'listaPreco/promo-1' }, 'promo-1'],
  ])('goes straight to the %s lista when it is the only one', (_, refs, listaId) => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    act(() => {
      void result.current.action?.run([row(refs)]);
    });
    expect(h.push).toHaveBeenCalledExactlyOnceWith(
      `/produtos/recalcular-precos?listaId=${listaId}`,
    );
    expect(result.current.state.opened).toBe(false);
  });

  it('opens the picker with both listas when the conta has two, without navigating', () => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    act(() => {
      void result.current.action?.run([
        row({ normal: 'listaPreco/normal-1', promocional: 'listaPreco/promo-1' }, 'Loja X'),
      ]);
    });
    expect(h.push).not.toHaveBeenCalled();
    expect(result.current.state.opened).toBe(true);
    expect(result.current.state.nome).toBe('Loja X');

    render(
      <MantineTestProvider>
        <RecalcularPrecosDialog state={result.current.state} />
      </MantineTestProvider>,
    );
    expect(screen.getByRole('link', { name: 'Tabela normal' }).getAttribute('href')).toBe(
      '/produtos/recalcular-precos?listaId=normal-1',
    );
    expect(screen.getByRole('link', { name: 'Tabela promocional' }).getAttribute('href')).toBe(
      '/produtos/recalcular-precos?listaId=promo-1',
    );
  });

  it('keeps both choices, with no key clash, when both tables point at the same lista', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useRecalcularPrecosAction());
    act(() => {
      void result.current.action?.run([
        row({ normal: 'listaPreco/mesma', promocional: 'listaPreco/mesma' }),
      ]);
    });

    render(
      <MantineTestProvider>
        <RecalcularPrecosDialog state={result.current.state} />
      </MantineTestProvider>,
    );
    for (const name of ['Tabela normal', 'Tabela promocional']) {
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe(
        '/produtos/recalcular-precos?listaId=mesma',
      );
    }
    expect(consoleError.mock.calls.some((args) => String(args[0]).includes('same key'))).toBe(
      false,
    );
    consoleError.mockRestore();
  });

  it('closes the picker', () => {
    const { result } = renderHook(() => useRecalcularPrecosAction());
    act(() => {
      void result.current.action?.run([row({ normal: 'n', promocional: 'p' })]);
    });
    act(() => result.current.state.close());
    expect(result.current.state.opened).toBe(false);
    expect(result.current.state.listas).toEqual([]);
  });
});

describe('listasParaRecalculo', () => {
  it('lists normal before promocional and reads the id off a full path', () => {
    expect(
      listasParaRecalculo({
        tabelaNormalOuterRef: 'listaPreco/normal-1',
        tabelaPromocionalOuterRef: 'listaPreco/promo-1',
      }),
    ).toEqual([
      { rotulo: 'Tabela normal', listaId: 'normal-1' },
      { rotulo: 'Tabela promocional', listaId: 'promo-1' },
    ]);
  });
});
