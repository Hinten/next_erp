import { render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { RequireErpMcp } from '@/components/erp-mcp/RequireErpMcp';
import { useErpMcp } from './useErpMcp';

const h = vi.hoisted(() => ({ uid: 'u', access: { allowed: false, loading: false } }));
vi.mock('./enabled', () => ({ ERP_MCP_ENABLED: true }));
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ user: { uid: h.uid } }) }));
vi.mock('../auth/useIsSuperUser', () => ({ useSuperUserAccess: () => h.access }));

const yes = { allowed: true, loading: false };
const no = { allowed: false, loading: false };
const unknown = { allowed: false, loading: true };
beforeEach(() => {
  h.uid = 'u';
  h.access = unknown;
});

describe('useErpMcp', () => {
  it('keeps a confirmed access while the connection drops, and ends it on a refusal', () => {
    const { result, rerender } = renderHook(() => useErpMcp());
    expect(result.current).toEqual(unknown);
    h.access = yes;
    rerender();
    expect(result.current).toEqual(yes);
    h.access = unknown;
    rerender();
    expect(result.current).toEqual(yes);
    h.access = no;
    rerender();
    expect(result.current).toEqual(no);
    // A later drop must not bring back what was refused.
    h.access = unknown;
    rerender();
    expect(result.current).toEqual(unknown);
  });

  it('never carries the access to another user', () => {
    h.access = yes;
    const { result, rerender } = renderHook(() => useErpMcp());
    expect(result.current).toEqual(yes);
    h.uid = 'other';
    h.access = unknown;
    rerender();
    expect(result.current).toEqual(unknown);
  });
});

describe('RequireErpMcp', () => {
  const page = () =>
    render(
      <RequireErpMcp disabled="Desativado">
        <p>Fila de revisões</p>
      </RequireErpMcp>,
      { wrapper: MantineTestProvider },
    );
  it('shows the page only to an active superuser', () => {
    h.access = yes;
    page();
    expect(screen.getByText('Fila de revisões')).toBeTruthy();
  });
  it('explains the refusal, and refuses nobody while the answer is unknown', () => {
    page();
    expect(screen.queryByText('Fila de revisões')).toBeNull();
    expect(screen.queryByText('Acesso restrito')).toBeNull();
    h.access = no;
    page();
    expect(screen.queryByText('Fila de revisões')).toBeNull();
    expect(screen.getByText('Acesso restrito')).toBeTruthy();
  });
});
