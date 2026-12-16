import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

import { useConversaFilters } from './useConversaFilters';

const STORAGE_KEY = 'delfrance:chat:operator-1:filters';

function renderFilters() {
  return renderHook(({ uid }: { uid: string | null } = { uid: 'operator-1' }) =>
    useConversaFilters(uid),
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('chat filter URL transitions', () => {
  it('selects and clears a cliente without losing the thread path or adding history', () => {
    window.history.replaceState(null, '', '/chat/thread?tab=pendentes&etiqueta=3#message');
    const historyLength = window.history.length;
    const { result, rerender } = renderFilters();

    act(() => result.current.setCliente('documents/clientes/empty'));
    rerender();
    expect(result.current.clienteRef).toBe('documents/clientes/empty');
    expect(result.current.tab).toBe('todas');
    expect(result.current.etiqueta).toBeNull();
    expect(window.location.pathname).toBe('/chat/thread');
    expect(window.location.hash).toBe('#message');
    expect(window.history.length).toBe(historyLength);

    act(() => result.current.setCliente(null));
    rerender();
    expect(result.current.clienteRef).toBeNull();
    expect(result.current.tab).toBe('todas');
    expect(window.location.search).toBe('?tab=todas');
  });

  it('composes changes made before the URL reader renders again', () => {
    window.history.replaceState(null, '', '/chat?tab=pendentes&etiqueta=3');
    const { result, rerender } = renderFilters();

    act(() => {
      result.current.setCliente('documents/clientes/empty');
      result.current.setBusca('');
    });
    rerender();
    expect(result.current.clienteRef).toBe('documents/clientes/empty');
    expect(result.current.tab).toBe('todas');
    expect(result.current.etiqueta).toBeNull();
    expect(result.current.busca).toBe('');
  });

  it('clears the cliente when a consecutive change adds an exclusive filter', () => {
    window.history.replaceState(null, '', '/chat?tab=pendentes');
    const { result, rerender } = renderFilters();

    act(() => {
      result.current.setCliente('documents/clientes/empty');
      result.current.setEtiqueta(3);
    });
    rerender();
    expect(result.current.clienteRef).toBeNull();
    expect(result.current.tab).toBe('todas');
    expect(result.current.etiqueta).toBe(3);
  });
});

describe('saved chat filters', () => {
  it('restores the last selections on a clean URL and keeps search and message targets out of storage', () => {
    window.history.replaceState(null, '', '/chat/thread?msg=message&ts=123');
    const { result, unmount } = renderFilters();
    act(() => {
      result.current.setTab('pendentes');
      result.current.setOrdem('cadastro_asc');
      result.current.setIntegracao('whatsapp');
      result.current.setEtiqueta(3);
      result.current.setBusca('private search');
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe(
      'tab=pendentes&ordem=cadastro_asc&integracao=whatsapp&etiqueta=3',
    );

    unmount();
    window.history.replaceState(null, '', '/chat');
    const reopened = renderFilters().result.current;
    expect(reopened).toMatchObject({
      tab: 'pendentes',
      ordem: 'cadastro_asc',
      integracaoId: 'whatsapp',
      etiqueta: 3,
      busca: null,
    });
    expect(reopened.buildHref('next')).toBe(
      '/chat/next?tab=pendentes&ordem=cadastro_asc&integracao=whatsapp&etiqueta=3',
    );
  });

  it('persists cleared filters and the default sort after editing restored selections', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      'tab=atendimento&ordem=cadastro_asc&integracao=whatsapp&etiqueta=3',
    );
    window.history.replaceState(null, '', '/chat');
    const { result, rerender } = renderFilters();
    act(() => {
      result.current.setOrdem('ultima');
      result.current.setIntegracao(null);
      result.current.setEtiqueta(null);
    });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('tab=atendimento');
    window.history.replaceState(null, '', '/chat');
    rerender();
    expect(result.current).toMatchObject({
      tab: 'atendimento',
      ordem: 'ultima',
      integracaoId: null,
      etiqueta: null,
    });
  });

  it('scopes the preference to the operator and uses explicit URL filters as a complete set', () => {
    window.localStorage.setItem(STORAGE_KEY, 'tab=todas&etiqueta=3');
    window.history.replaceState(null, '', '/chat?tab=pendentes');
    const { result, rerender } = renderFilters();
    expect(result.current).toMatchObject({ tab: 'pendentes', etiqueta: null });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('tab=todas&etiqueta=3');

    window.history.replaceState(null, '', '/chat');
    rerender({ uid: 'operator-2' });
    expect(result.current).toMatchObject({ tab: 'atendimento', etiqueta: null });
    rerender({ uid: null });
    expect(result.current).toMatchObject({ tab: 'atendimento', etiqueta: null });
    rerender({ uid: 'operator-1' });
    expect(result.current).toMatchObject({ tab: 'todas', etiqueta: 3 });
  });

  it('restores Cliente on Todas and clears it when another filter takes over', () => {
    window.history.replaceState(null, '', '/chat');
    const { result, rerender } = renderFilters();
    act(() => result.current.setCliente('documents/clientes/c1'));
    window.history.replaceState(null, '', '/chat');
    rerender();
    expect(result.current).toMatchObject({
      clienteRef: 'documents/clientes/c1',
      tab: 'todas',
      ordem: 'ultima',
      etiqueta: null,
      integracaoId: null,
    });

    act(() => result.current.setEtiqueta(3));
    window.history.replaceState(null, '', '/chat');
    rerender();
    expect(result.current).toMatchObject({ clienteRef: null, tab: 'todas', etiqueta: 3 });
  });

  it('ignores invalid stored values and clamps an incompatible Cliente', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      'tab=pendentes&ordem=invalid&etiqueta=3bad&integracao=bad/id&cliente=clientes/c1',
    );
    window.history.replaceState(null, '', '/chat');
    const { result, rerender } = renderFilters();
    expect(result.current).toMatchObject({
      tab: 'pendentes',
      ordem: 'prazo_asc',
      integracaoId: null,
      etiqueta: null,
      clienteRef: null,
    });
    window.localStorage.setItem(STORAGE_KEY, 'bad data');
    rerender();
    expect(result.current.tab).toBe('atendimento');
  });

  it('keeps URL filters usable when the browser blocks storage', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage blocked', 'SecurityError');
    });
    window.history.replaceState(null, '', '/chat');
    const { result, rerender } = renderFilters();
    expect(result.current.tab).toBe('atendimento');
    act(() => result.current.setTab('pendentes'));
    rerender();
    expect(result.current.tab).toBe('pendentes');
    expect(window.location.search).toBe('?tab=pendentes');
  });
});
