import { beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MODO_ATENDIMENTO_IA, STATUS_SESSAO_IA } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  estado: {} as { data?: unknown[]; fromCache?: boolean },
  mostrar: vi.fn(),
  tocar: vi.fn(async () => {}),
  ligado: true,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true, loading: false }) }));
vi.mock('@/lib/data/conversaCollection', () => ({ conversaCollection: { ref: () => ({}) } }));
vi.mock('@delfrance/data', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data')>()),
  buildQuery: () => ({}),
}));
vi.mock('@delfrance/data/hooks', () => ({ useSnapshot: () => h.estado }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.mostrar } }));
vi.mock('@/lib/chat/somFilaIa', () => ({ somLigado: () => h.ligado, tocarSomFilaIa: h.tocar }));

import { AlertaFilaIa } from './AlertaFilaIa';

const linha = (id: string, desde = 1) => ({
  id,
  path: `chat/${id}`,
  data: {
    nome: 'Maria',
    atendimentoIa: {
      status: STATUS_SESSAO_IA.ativa,
      modo: MODO_ATENDIMENTO_IA.sugestao,
      aguardandoPessoaDesde: desde,
    },
  },
});
function montar() {
  const no = (
    <MantineTestProvider>
      <AlertaFilaIa />
    </MantineTestProvider>
  );
  const { rerender } = render(no);
  return (data: unknown[], fromCache = false) => {
    h.estado = { data, fromCache };
    rerender(
      <MantineTestProvider>
        <AlertaFilaIa />
      </MantineTestProvider>,
    );
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.estado = {};
  h.ligado = true;
});

it('tells only who started waiting after the page opened', () => {
  const chega = montar();
  // The copy of yesterday in this browser is no baseline: the server still has news.
  chega([], true);
  chega([linha('a')]);
  expect(h.mostrar).not.toHaveBeenCalled();
  chega([linha('a'), linha('b', 2)]);
  expect(h.mostrar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'fila-ia-b' }));
  expect(h.tocar).toHaveBeenCalledOnce();
});

it('is quiet when a person enters and leaves, and rings for a new wait', () => {
  const chega = montar();
  chega([linha('a')]);
  chega([]);
  chega([linha('a')]);
  expect(h.mostrar).not.toHaveBeenCalled();
  chega([linha('a', 2)]);
  expect(h.mostrar).toHaveBeenCalledOnce();
});

it('is quiet for an old wait that only now fits in the list', () => {
  const chega = montar();
  chega([linha('c', 30), linha('b', 20)]);
  chega([linha('c', 30), linha('a', 10)]);
  expect(h.mostrar).not.toHaveBeenCalled();
  chega([linha('d', 31), linha('c', 30)]);
  expect(h.mostrar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'fila-ia-d' }));
});

it('takes its turn to play only after a click, or a tab in the background would silence all', () => {
  const request = vi.fn(async (_nome: string, _op: unknown, comTrava: () => Promise<void>) => {
    void comTrava();
  });
  vi.stubGlobal('navigator', { locks: { request } });
  try {
    const chega = montar();
    chega([]);
    chega([linha('a')]);
    expect(h.mostrar).toHaveBeenCalledOnce();
    expect(request).not.toHaveBeenCalled();
    expect(h.tocar).not.toHaveBeenCalled();
    fireEvent.pointerDown(window);
    fireEvent.keyDown(window);
    expect(request).toHaveBeenCalledOnce();
    chega([linha('b', 2)]);
    expect(h.tocar).toHaveBeenCalledOnce();
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it('muted, the message still shows', () => {
  h.ligado = false;
  const chega = montar();
  chega([]);
  chega([linha('a')]);
  expect(h.mostrar).toHaveBeenCalledOnce();
  expect(h.tocar).not.toHaveBeenCalled();
});
