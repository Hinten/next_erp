import { readFileSync } from 'node:fs';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const chain = {
    where: vi.fn(),
    select: vi.fn(),
    limit: vi.fn(),
    get: vi.fn(),
  };
  chain.where.mockImplementation(() => chain);
  chain.select.mockImplementation(() => chain);
  chain.limit.mockImplementation(() => chain);
  return { chain, tracking: vi.fn(), loadContext: vi.fn() };
});

process.env.MELHOR_ENVIO_SANDBOX = 'true';
process.env.MELHOR_ENVIO_PUBLIC_URL = 'https://melhor-envio.example.com';

vi.mock('./melhorEnvio', () => ({ loadMelhorEnvioContext: h.loadContext }));

vi.mock('@delfrance/data/admin/collections', () => ({
  notificacaoMelhorEnvioCollection: {},
  pedidoCollection: { ref: () => h.chain },
}));

const { ESTADOS_FRETE_RASTREAVEIS, rastrearEtiquetasPendentes } =
  await import('./rastreioPeriodico');

const db = { __db: true } as unknown as Firestore;

beforeEach(() => {
  h.chain.where.mockClear();
  h.chain.select.mockClear();
  h.chain.limit.mockClear();
  h.chain.get.mockReset();
  h.tracking.mockReset();
  h.loadContext.mockReset();
  h.loadContext.mockResolvedValue({ api: { tracking: h.tracking } });
});

describe('default tracking-poll adapters', () => {
  it('lists labelled pedidos in a trackable state, the shape the composite index serves', async () => {
    h.chain.get.mockResolvedValue({
      docs: [
        {
          id: 'pedido-1',
          data: () => ({
            freteInicial: {
              estado: 'aguardandoPostagem',
              printLabelId: 'label-1',
              codRastreio: null,
              integracaoFreteOuterRef: 'documents/int_frete/int-me',
            },
          }),
        },
        {
          id: 'pedido-sem-ref',
          data: () => ({
            freteInicial: { estado: 'postado', printLabelId: 'label-2', codRastreio: 'T2' },
          }),
        },
      ],
    });
    h.tracking.mockResolvedValue({ 'label-1': { status: 'released' } });

    const result = await rastrearEtiquetasPendentes(db);

    expect(h.chain.where.mock.calls).toEqual([
      ['freteInicial.estado', 'in', [...ESTADOS_FRETE_RASTREAVEIS]],
      ['freteInicial.printLabelId', '>', ''],
    ]);
    expect(h.chain.limit).toHaveBeenCalledWith(1000);
    expect(h.loadContext).toHaveBeenCalledWith(db, 'int-me');
    expect(h.tracking).toHaveBeenCalledWith(['label-1']);
    expect(result.contagem).toEqual({
      'integracao-ausente-ou-invalida': 1,
      'sem-status-mapeado': 1,
    });
  });

  it('refuses to call Melhor Envio without an explicit sandbox setting', async () => {
    h.chain.get.mockResolvedValue({
      docs: [
        {
          id: 'pedido-1',
          data: () => ({
            freteInicial: {
              estado: 'aguardandoPostagem',
              printLabelId: 'label-1',
              integracaoFreteOuterRef: 'documents/int_frete/int-me',
            },
          }),
        },
      ],
    });
    const anterior = process.env.MELHOR_ENVIO_SANDBOX;
    delete process.env.MELHOR_ENVIO_SANDBOX;
    try {
      await expect(rastrearEtiquetasPendentes(db)).rejects.toThrow(/MELHOR_ENVIO_SANDBOX/);
    } finally {
      process.env.MELHOR_ENVIO_SANDBOX = anterior;
    }
    expect(h.tracking).not.toHaveBeenCalled();
  });

  it('declares the (estado, printLabelId) index, equality field first and no __name__', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
    ) as {
      indexes: Array<{
        collectionGroup: string;
        queryScope: string;
        fields: Array<{ fieldPath: string; order: string }>;
      }>;
    };
    const fields = [
      { fieldPath: 'freteInicial.estado', order: 'ASCENDING' },
      { fieldPath: 'freteInicial.printLabelId', order: 'ASCENDING' },
    ];
    const matches = manifest.indexes.filter(
      (index) =>
        index.collectionGroup === 'pedidos' &&
        index.queryScope === 'COLLECTION' &&
        JSON.stringify(index.fields) === JSON.stringify(fields),
    );
    expect(matches).toHaveLength(1);
  });
});
