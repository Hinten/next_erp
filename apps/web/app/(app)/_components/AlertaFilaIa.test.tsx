import { beforeEach, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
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
  chega([linha('a'), linha('b')]);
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

it('muted, the message still shows', () => {
  h.ligado = false;
  const chega = montar();
  chega([]);
  chega([linha('a')]);
  expect(h.mostrar).toHaveBeenCalledOnce();
  expect(h.tocar).not.toHaveBeenCalled();
});
