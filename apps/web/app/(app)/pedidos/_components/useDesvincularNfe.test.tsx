import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { PERM } from '@delfrance/auth';
import {
  NFeDesvinculoRecusadoError,
  NFeServerError,
  NFeTimeoutError,
} from '@delfrance/integrations-nfe/http-provider';
import { ESTADO_NFE, ESTADO_PEDIDO, type EstadoNFe } from '@delfrance/schemas';

const CHAVE = '35261212345678000199550010000012341000012345';

const m = vi.hoisted(() => ({
  usePermission: vi.fn(),
  useNFeClient: vi.fn(),
  getDoc: vi.fn(),
  getDocs: vi.fn(),
  confirm: vi.fn(),
  showCopyable: vi.fn(),
  showError: vi.fn(),
  clientDesvincular: vi.fn(),
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: m.getDoc,
  getDocs: m.getDocs,
}));
vi.mock('@/lib/auth/usePermission', () => ({ usePermission: m.usePermission }));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: m.useNFeClient }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: { ref: () => ({}) } }));
vi.mock('@/lib/data/pedidoCollection', () => ({ pedidoCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showCopyableNotification: m.showCopyable,
  showErrorNotification: m.showError,
}));
vi.mock('./ConfirmDialog', () => ({
  useConfirmDialog: () => ({ confirm: m.confirm, element: null }),
}));

import { useDesvincularNfe } from './useDesvincularNfe';

interface NotaFake {
  id: string;
  estado: EstadoNFe;
  ultima_modificacao: number;
  chave?: string | null;
}

function dadoQue({
  pedido = { estado: ESTADO_PEDIDO.pago, ehSaida: true, nfeDesvinculadaDe: null },
  notas = [{ id: 's1', estado: ESTADO_NFE.cancelada, ultima_modificacao: 10 }],
}: {
  pedido?: Record<string, unknown> | null;
  notas?: NotaFake[];
} = {}) {
  m.getDoc.mockResolvedValue({ exists: () => pedido !== null, data: () => pedido });
  m.getDocs.mockResolvedValue({
    docs: notas.map((n) => ({
      id: n.id,
      data: () => ({
        estado: n.estado,
        chave: n.chave === undefined ? CHAVE : n.chave,
        numeracao: 1234,
        serie: 1,
        ultima_modificacao: n.ultima_modificacao,
        data_autorizacao: null,
      }),
    })),
  });
}

function montar() {
  return renderHook(() => useDesvincularNfe()).result;
}

beforeEach(() => {
  m.usePermission.mockReturnValue({ allowed: true, loading: false });
  m.useNFeClient.mockReturnValue({ desvincular: m.clientDesvincular });
  m.confirm.mockResolvedValue(true);
  m.clientDesvincular.mockResolvedValue({
    pedidoCopiaId: `desvinc-${CHAVE}`,
    numeroCopia: 'VEN-000042',
    chave: CHAVE,
    reused: false,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useDesvincularNfe', () => {
  it('requires fiscal write AND pedido write — the route needs both', () => {
    m.usePermission.mockReturnValue({ allowed: false, loading: false });
    expect(montar().current.permitido).toBe(false);
    expect(m.usePermission).toHaveBeenCalledWith(PERM.fiscal.write | PERM.pedido.write);
  });

  it('confirms, moves the latest note by its chave and links to the copy', async () => {
    dadoQue({
      notas: [
        { id: 's1', estado: ESTADO_NFE.cancelada, ultima_modificacao: 10 },
        { id: 's4', estado: ESTADO_NFE.rejeitada, ultima_modificacao: 20 },
      ],
    });

    await expect(montar().current.desvincular('PED-1')).resolves.toBe(true);

    expect(m.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Desvincular NF-e?', confirmLabel: 'Desvincular' }),
    );
    expect(m.clientDesvincular).toHaveBeenCalledWith('PED-1', 's4', CHAVE);
    expect(m.showCopyable).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'NF-e desvinculada',
        color: 'green',
        message: expect.stringContaining('foi movida para o pedido VEN-000042'),
        link: { href: `/pedidos/desvinc-${CHAVE}/editar`, label: 'Abrir pedido cópia' },
      }),
    );
  });

  it('an aprovada note asks for the risk tick; a cancelada one does not (near-miss)', async () => {
    dadoQue({ notas: [{ id: 's1', estado: ESTADO_NFE.aprovada, ultima_modificacao: 1 }] });
    await montar().current.desvincular('PED-1');
    expect(m.confirm.mock.calls[0]?.[0]).toMatchObject({ ciencia: true });

    m.confirm.mockClear();
    dadoQue();
    await montar().current.desvincular('PED-1');
    expect(m.confirm.mock.calls[0]?.[0]).not.toHaveProperty('ciencia');
  });

  it('an entrada links to the entradas editor', async () => {
    dadoQue({ pedido: { estado: ESTADO_PEDIDO.pago, ehSaida: false, nfeDesvinculadaDe: null } });
    await montar().current.desvincular('PED-1');
    expect(m.showCopyable).toHaveBeenCalledWith(
      expect.objectContaining({
        link: expect.objectContaining({ href: `/pedidos/entradas/desvinc-${CHAVE}/editar` }),
      }),
    );
  });

  it('a named nfeId moves THAT note even when another is newer', async () => {
    dadoQue({
      notas: [
        { id: 's1', estado: ESTADO_NFE.cancelada, ultima_modificacao: 10 },
        { id: 's4', estado: ESTADO_NFE.rejeitada, ultima_modificacao: 20 },
      ],
    });
    await montar().current.desvincular('PED-1', { nfeId: 's1' });
    expect(m.clientDesvincular).toHaveBeenCalledWith('PED-1', 's1', CHAVE);
  });

  it('declining the confirmation moves nothing', async () => {
    dadoQue();
    m.confirm.mockResolvedValue(false);
    await expect(montar().current.desvincular('PED-1')).resolves.toBe(false);
    expect(m.clientDesvincular).not.toHaveBeenCalled();
  });

  it('semConfirmacao skips the question (the post-cancel prompt already asked)', async () => {
    dadoQue();
    await montar().current.desvincular('PED-1', { semConfirmacao: true });
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.clientDesvincular).toHaveBeenCalledOnce();
  });

  it('a note still in flight is refused with the shared reason, before any question', async () => {
    dadoQue({ notas: [{ id: 's1', estado: ESTADO_NFE.enviando, ultima_modificacao: 1 }] });
    await expect(montar().current.desvincular('PED-1')).resolves.toBe(false);
    expect(m.showError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/processamento/) }),
    );
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.clientDesvincular).not.toHaveBeenCalled();
  });

  it('the copy pedido itself is refused — it already holds the moved note', async () => {
    dadoQue({
      pedido: {
        estado: ESTADO_PEDIDO.cancelado,
        ehSaida: true,
        nfeDesvinculadaDe: 'pedidos/PED-0',
      },
    });
    await montar().current.desvincular('PED-1');
    expect(m.showError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/já é a cópia/) }),
    );
    expect(m.clientDesvincular).not.toHaveBeenCalled();
  });

  it('a pedido with no NF-e, or gone, is refused', async () => {
    dadoQue({ notas: [] });
    await montar().current.desvincular('PED-1');
    expect(m.showError).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'Este pedido não tem NF-e.' }),
    );

    dadoQue({ pedido: null });
    await montar().current.desvincular('PED-1');
    expect(m.showError).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: 'Pedido não encontrado.' }),
    );
    expect(m.clientDesvincular).not.toHaveBeenCalled();
  });

  it('a repeat after a lost answer reports the existing copy (reused)', async () => {
    dadoQue();
    m.clientDesvincular.mockResolvedValue({
      pedidoCopiaId: `desvinc-${CHAVE}`,
      numeroCopia: 'VEN-000042',
      chave: CHAVE,
      reused: true,
    });
    await montar().current.desvincular('PED-1');
    expect(m.showCopyable).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringMatching(/já estava no pedido VEN-000042/) }),
    );
  });

  it("a server refusal (409) shows the server's own reason", async () => {
    dadoQue();
    m.clientDesvincular.mockRejectedValue(
      new NFeDesvinculoRecusadoError('Há uma carta de correção em andamento.', {
        code: 'CCE_PENDENTE',
      }),
    );
    await expect(montar().current.desvincular('PED-1')).resolves.toBe(false);
    expect(m.showError).toHaveBeenCalledWith({
      title: 'NF-e não desvinculada',
      message: 'Há uma carta de correção em andamento.',
    });
  });

  it('a timeout says the move may have landed and that repeating is safe', async () => {
    dadoQue();
    m.clientDesvincular.mockRejectedValue(
      new NFeTimeoutError('t', { origem: 'prazo', timeoutMs: 1, operacao: 'desvincular' }),
    );
    await montar().current.desvincular('PED-1');
    expect(m.showCopyable).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Tempo esgotado', color: 'yellow' }),
    );
    expect(m.showError).not.toHaveBeenCalled();
  });

  it('another NF-e HTTP failure is a plain error notification', async () => {
    dadoQue();
    m.clientDesvincular.mockRejectedValue(new NFeServerError('boom', 500, null));
    await montar().current.desvincular('PED-1');
    expect(m.showError).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Falha ao desvincular a NF-e' }),
    );
  });

  it('anything that is not an NF-e transport error is rethrown (rule 6)', async () => {
    dadoQue();
    m.clientDesvincular.mockRejectedValue(new TypeError('bug'));
    await expect(montar().current.desvincular('PED-1')).rejects.toThrow(TypeError);
  });

  it('a Firestore read failure is reported and moves nothing', async () => {
    m.getDoc.mockRejectedValue(new FirebaseError('unavailable', 'offline'));
    m.getDocs.mockResolvedValue({ docs: [] });
    await expect(montar().current.desvincular('PED-1')).resolves.toBe(false);
    expect(m.showError).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Desvincular NF-e', message: 'offline' }),
    );
    expect(m.clientDesvincular).not.toHaveBeenCalled();
  });

  it('signed out → no read, no call', async () => {
    m.useNFeClient.mockReturnValue(null);
    await expect(montar().current.desvincular('PED-1')).resolves.toBe(false);
    expect(m.getDoc).not.toHaveBeenCalled();
    expect(m.showError).toHaveBeenCalledWith(expect.objectContaining({ title: 'Não autenticado' }));
  });
});
