import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import {
  DIMENSOES_PADRAO,
  estimarDimensoes,
  volumePadrao,
  type Pedido,
  type ProdutoMedidas,
} from '@delfrance/schemas';

/**
 * The volumes a Melhor Envio label is bought with (`volumesDoCarrinho`): the pedido's stored ones,
 * or the Frete tab's default Volume built for the payload alone — so a pedido that stores none (a
 * paid, edit-locked marketplace import) is never bought for Melhor Envio's fabricated box.
 */

const h = vi.hoisted(() => ({
  fetch: vi.fn(),
  docs: {} as Record<string, unknown>,
  /** Whether the SERVER holds a document that `docs` lacks, asked directly. */
  existe: false,
}));

vi.mock('./tabs/frete/produtoPeso', async (importActual) => ({
  ...(await importActual<typeof import('./tabs/frete/produtoPeso')>()),
  fetchMedidasDoPedido: h.fetch,
}));

// `resolveEtiquetaCartInput`'s other reads, served from `h.docs` keyed by the outerRef itself.
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, ref: unknown) =>
    typeof ref === 'string' ? { id: ref, path: ref } : null,
}));
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: { ref: () => ({}) } }));
vi.mock('firebase/firestore', async (importActual) => ({
  ...(await importActual<typeof import('firebase/firestore')>()),
  getDoc: vi.fn(async (ref: { id: string }) => ({
    exists: () => h.docs[ref.id] !== undefined,
    data: () => h.docs[ref.id],
  })),
  getDocs: vi.fn(async () => ({ docs: [] })),
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => h.existe }) }),
}));

const { volumesDoCarrinho, resolveEtiquetaCartInput } = await import('./etiquetaActions');

const db = {} as Firestore;
type Frete = NonNullable<Pedido['freteInicial']>;

function medidas(over: Partial<ProdutoMedidas> = {}): ProdutoMedidas {
  return {
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
    paiId: null,
    ...over,
  };
}

const VOLUME_GRAVADO = {
  quantidade: 1,
  especie: 'Caixa',
  marca: null,
  numero: null,
  pesoBruto: 3,
  pesoLiquido: 2.7,
  dimensoes: { altura: 30, largura: 30, comprimento: 30 },
  lacres: null,
};

const ITENS_KIT = [{ produtoUid: 'produtos/k', quantidade: 1 }] as Parameters<
  typeof volumesDoCarrinho
>[2];

const ITENS = [{ produtoUid: 'produtos/p1', quantidade: 2 }] as Parameters<
  typeof volumesDoCarrinho
>[2];

/** What `fetchMedidasDoPedido` answers for a pedido with no kit problem. */
const lido = (medidasPorId: Record<string, ProdutoMedidas | null>) => ({
  medidas: medidasPorId,
  recusas: {},
  kitsSemCaixa: [] as string[],
});

beforeEach(() => {
  h.fetch.mockReset();
});

describe('volumesDoCarrinho', () => {
  it('stored volumes are bought as they are — no produto read', async () => {
    const frete = { volumes: [VOLUME_GRAVADO] } as unknown as Frete;
    expect(await volumesDoCarrinho(db, frete, ITENS)).toEqual([VOLUME_GRAVADO]);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('⭐ none stored ⇒ the Frete tab’s default Volume, from the produto measures', async () => {
    const m = {
      p1: medidas({ pesoBrutoKg: 0.25, alturaCm: 3, larguraCm: 25, profundidadeCm: 19 }),
    };
    h.fetch.mockResolvedValue(lido(m));
    for (const vazio of [null, []]) {
      const frete = { volumes: vazio } as unknown as Frete;
      const volumes = await volumesDoCarrinho(db, frete, ITENS);
      expect(volumes).toEqual([volumePadrao(0.5, estimarDimensoes(ITENS, m))]);
    }
    // Normalized ids: the legacy full path reads the bare produto.
    expect(h.fetch).toHaveBeenCalledWith(db, ['p1']);
  });

  it('an unresolvable produto weighs 1 kg per unit with the default box (never Melhor Envio’s 20 cm cube)', async () => {
    h.fetch.mockResolvedValue(lido({ p1: null }));
    const [v] = (await volumesDoCarrinho(db, { volumes: null } as unknown as Frete, ITENS))!;
    expect(v).toMatchObject({ pesoBruto: 2, dimensoes: DIMENSOES_PADRAO });
  });

  it('⚠️ a produto read failure REJECTS — the buy shows it instead of pricing a guess', async () => {
    const falha = new Error('unavailable');
    h.fetch.mockRejectedValue(falha);
    await expect(volumesDoCarrinho(db, { volumes: null } as unknown as Frete, ITENS)).rejects.toBe(
      falha,
    );
  });
});

describe('resolveEtiquetaCartInput — a kit whose weight cannot be computed (#2358)', () => {
  const pedido = {
    numero: 7,
    clientePedidoOuterRef: null,
    freteInicial: {
      volumes: null,
      integracaoFreteOuterRef: 'intFrete/me',
      enderecoFreteOuterReference: 'enderecos/destino',
    },
    itens: {
      'produtos/k': [{ produtoUid: 'produtos/k', quantidade: 1, nomeDeVenda: 'Kit Presente' }],
    },
  } as unknown as Pedido;

  beforeEach(() => {
    h.existe = false;
    h.docs = {
      'intFrete/me': {
        enderecoDeOrigem: { estado: 'SP', cidade: 'São Paulo' },
        filialIntegracaoFreteOuterRef: 'filiais/f1',
      },
      'filiais/f1': {},
      'enderecos/destino': { estado: 'RJ', nome: 'Destinatária de Teste' },
    };
  });

  it('⭐ a refused kit is an {ok:false} naming the kit by its line and the reason — never a throw', async () => {
    h.fetch.mockResolvedValue({
      medidas: { k: medidas() },
      recusas: { k: { origem: 'recusado', motivo: 'ciclo', ids: ['k', 'k'] } },
      kitsSemCaixa: [],
    });
    const r = await resolveEtiquetaCartInput(db, pedido, 'ped-1');
    expect(r.ok).toBe(false);
    const error = r.ok ? '' : r.error;
    expect(error).toContain('Kit Presente');
    expect(error).toContain('contém a si mesmo');
  });

  it('⭐ a kit whose weight computed but whose components carry NO box: {ok:false} naming the kit — never a silent standard-package label', async () => {
    h.fetch.mockResolvedValue({
      medidas: { k: medidas({ pesoBrutoKg: 0.5, pesoLiquidoKg: 0.4 }) },
      recusas: {},
      kitsSemCaixa: ['k'],
    });
    const r = await resolveEtiquetaCartInput(db, pedido, 'ped-1');
    expect(r.ok).toBe(false);
    const error = r.ok ? '' : r.error;
    expect(error).toContain('Kit Presente');
    expect(error).toContain('pacote padrão');
  });

  it('near miss: a kit WITH a computed box buys normally', async () => {
    h.fetch.mockResolvedValue(
      lido({
        k: medidas({
          pesoBrutoKg: 0.5,
          pesoLiquidoKg: 0.4,
          alturaCm: 5,
          larguraCm: 10,
          profundidadeCm: 15,
        }),
      }),
    );
    const v = await volumesDoCarrinho(db, { volumes: null } as unknown as Frete, ITENS_KIT);
    expect(v).toHaveLength(1);
  });

  it('near miss: any OTHER produto read failure still rejects, as before', async () => {
    const falha = new Error('unavailable');
    h.fetch.mockRejectedValue(falha);
    await expect(resolveEtiquetaCartInput(db, pedido, 'ped-1')).rejects.toBe(falha);
  });

  it('refuses a pedido with no cliente whose address names no recipient', async () => {
    h.fetch.mockResolvedValue(lido({ k: medidas({ pesoBrutoKg: 0.5, alturaCm: 5 }) }));
    h.docs['enderecos/destino'] = { estado: 'RJ', nome: ' ' };
    expect(await resolveEtiquetaCartInput(db, pedido, 'ped-1')).toEqual({
      ok: false,
      error: 'Informe o cliente do pedido antes de comprar a etiqueta.',
    });
    // Near miss: the cliente alone is enough.
    h.docs['clientes/c1'] = { nome: 'Cliente de Teste' };
    const comCliente = {
      ...pedido,
      clientePedidoOuterRef: 'clientes/c1',
      freteInicial: { ...pedido.freteInicial, externalOptionId: '3', volumes: [VOLUME_GRAVADO] },
    } as unknown as Pedido;
    expect((await resolveEtiquetaCartInput(db, comCliente, 'ped-1')).ok).toBe(true);
  });

  it.each([
    ['intFrete/me', 'Integração de frete não encontrada.'],
    ['filiais/f1', 'Filial da integração de frete não encontrada.'],
    ['enderecos/destino', 'Pedido sem endereço de entrega.'],
  ])('%s: called missing only when the server confirms it', async (id, mensagem) => {
    delete h.docs[id];
    expect(await resolveEtiquetaCartInput(db, pedido, 'ped-1')).toEqual({
      ok: false,
      error: mensagem,
    });
    h.existe = true;
    expect(await resolveEtiquetaCartInput(db, pedido, 'ped-1')).toEqual({
      ok: false,
      error: expect.stringContaining('O registro existe'),
    });
  });

  it('a cliente this browser cannot open refuses the label instead of buying it without them', async () => {
    h.fetch.mockResolvedValue(lido({}));
    const comCliente = {
      ...pedido,
      clientePedidoOuterRef: 'clientes/c1',
      freteInicial: { ...pedido.freteInicial, externalOptionId: '3', volumes: [VOLUME_GRAVADO] },
    } as unknown as Pedido;
    h.existe = true;
    expect(await resolveEtiquetaCartInput(db, comCliente, 'ped-1')).toEqual({
      ok: false,
      error: expect.stringContaining('O registro existe'),
    });
    // Near miss: a cliente that is really gone does not block, as before.
    h.existe = false;
    expect((await resolveEtiquetaCartInput(db, comCliente, 'ped-1')).ok).toBe(true);
  });

  it('hands over the integration default agencies — but not on a reverse shipment', async () => {
    const agenciasPadrao = [{ companyId: 2, agenciaId: 12 }];
    Object.assign(h.docs['intFrete/me'] as object, { agenciasPadrao });
    const ler = (ehReverso: boolean) =>
      resolveEtiquetaCartInput(
        db,
        {
          ...pedido,
          freteInicial: {
            ...pedido.freteInicial,
            externalOptionId: '3',
            volumes: [VOLUME_GRAVADO],
            ehReverso,
          },
        } as Pedido,
        'ped-1',
      );
    expect(await ler(false)).toMatchObject({ ok: true, reverso: false, agenciasPadrao });
    expect(await ler(true)).toMatchObject({ ok: true, reverso: true, agenciasPadrao: [] });
  });
});
