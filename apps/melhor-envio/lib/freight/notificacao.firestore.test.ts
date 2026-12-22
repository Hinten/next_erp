import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  binding: vi.fn(async () => ({ exists: false }) as { exists: boolean; data?: () => unknown }),
  inc: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  get: vi.fn(),
  update: vi.fn(async () => {}),
  docRef: vi.fn(),
  getOrder: vi.fn(),
}));

process.env.MELHOR_ENVIO_SANDBOX = 'true';
process.env.MELHOR_ENVIO_PUBLIC_URL = 'https://melhor-envio.example.com';

vi.mock('./melhorEnvio', () => ({
  loadMelhorEnvioContext: vi.fn(async () => ({ api: { getOrder: h.getOrder } })),
}));

vi.mock('@delfrance/data/admin/collections', () => ({
  etiquetaIncidenteCollection: { docRef: () => ({ get: h.binding }), parse: (v: unknown) => v },
  incidenteCollection: {
    docRef: () => ({ get: h.inc, update: h.update }),
    parseRead: (v: unknown) => v,
  },
  notificacaoMelhorEnvioCollection: {},
  pedidoCollection: {
    ref: () => ({ where: h.where }),
    docRef: (...args: unknown[]) => {
      h.docRef(...args);
      return { update: h.update };
    },
  },
}));

const { processMelhorEnvioNotification } = await import('./notificacao');

describe('default Melhor Envio Firestore adapter', () => {
  it('queries one label and updates against the read updateTime precondition', async () => {
    const updateTime = { seconds: 123 };
    const db = { __db: true } as unknown as Firestore;
    h.where.mockReturnValue({ limit: h.limit });
    h.limit.mockReturnValue({ get: h.get });
    h.get.mockResolvedValue({
      docs: [
        {
          id: 'pedido-1',
          data: () => ({
            freteInicial: {
              estado: 'aguardandoPostagem',
              codRastreio: null,
              integracaoFreteOuterRef: 'documents/int_frete/int-1',
            },
          }),
          updateTime,
        },
      ],
    });
    h.getOrder.mockResolvedValue({ id: 'label-1', status: 'posted', tracking: 'ME123BR' });

    await processMelhorEnvioNotification(db, {
      labelId: 'label-1',
      event: 'order.posted',
      providerStatus: 'posted',
      tracking: 'ME123BR',
    });

    expect(h.where).toHaveBeenCalledWith('freteInicial.printLabelId', '==', 'label-1');
    expect(h.limit).toHaveBeenCalledWith(1);
    expect(h.getOrder).toHaveBeenCalledWith('label-1');
    expect(h.docRef).toHaveBeenCalledWith(db, {}, 'pedido-1');
    expect(h.update).toHaveBeenCalledWith(
      {
        'freteInicial.estado': 'postado',
        'freteInicial.codRastreio': 'ME123BR',
      },
      { lastUpdateTime: updateTime },
    );
  });
});

it('routes the mapped label only to its incident, guarding concurrent edits', async () => {
  h.where.mockClear();
  h.update.mockClear();
  h.binding.mockResolvedValueOnce({
    exists: true,
    data: () => ({ pedidoId: 'p', incidenteId: 'i', intFreteId: 'me', operacao: 'codigo' }),
  });
  h.inc.mockResolvedValueOnce({
    exists: true,
    updateTime: { seconds: 123 },
    data: () => ({
      resolucao: {
        frete: {
          printLabelId: 'x',
          compraPendente: true,
          estado: 'aguardandoPostagem',
          integracaoFreteOuterRef: 'documents/int_frete/me',
        },
      },
    }),
  });
  h.getOrder.mockResolvedValueOnce({
    id: 'x',
    status: 'posted',
    tracking: 'RET1',
    generated_at: '2026-12-01',
  });
  await processMelhorEnvioNotification({} as Firestore, {
    labelId: 'x',
    event: 'order.posted',
    providerStatus: 'posted',
    tracking: null,
  });
  expect(h.where).not.toHaveBeenCalled();
  expect(h.update).toHaveBeenCalledWith(
    expect.objectContaining({
      'resolucao.frete.estado': 'postado',
      'resolucao.frete.codigoDevolucao': 'RET1',
      'resolucao.frete.geradoEm': '2026-12-01',
      'resolucao.frete.compraPendente': false,
    }),
    { lastUpdateTime: { seconds: 123 } },
  );
});
