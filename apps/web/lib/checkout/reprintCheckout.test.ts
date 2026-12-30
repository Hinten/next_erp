import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EtiquetaProviderUi } from './etiqueta/types';

// Hoisted mocks (vi.mock factories can't close over normal consts).
const h = vi.hoisted(() => ({
  getDoc: vi.fn(),
  /** Whether the SERVER holds the document, asked directly when it looks missing. */
  existe: false,
  docRef: vi.fn((_db: unknown, _ctx: unknown, id: string) => ({ __pedidoRef: id })),
  dereferenceOuterRef: vi.fn(),
  emitirOuImprimirEtiqueta: vi.fn(),
  ensureNfeAprovada: vi.fn(),
  printDanfeForCheckout: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  getDoc: h.getDoc,
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => h.existe }) }),
}));
vi.mock('../data/pedidoCollection', () => ({ pedidoCollection: { docRef: h.docRef } }));
vi.mock('../data/dereferenceOuterRef', () => ({ dereferenceOuterRef: h.dereferenceOuterRef }));
vi.mock('./etiqueta/registry', () => ({ emitirOuImprimirEtiqueta: h.emitirOuImprimirEtiqueta }));
vi.mock('./nfeFlow', () => ({
  ensureNfeAprovada: h.ensureNfeAprovada,
  printDanfeForCheckout: h.printDanfeForCheckout,
}));

import { reprintCheckoutDanfe, reprintCheckoutEtiqueta } from './reprintCheckout';

const db = { __db: true } as never;
const ui: EtiquetaProviderUi = {
  confirmRisk: vi.fn(),
  notify: vi.fn(),
  openUrl: vi.fn(),
  comprarEtiqueta: vi.fn(),
  escolherEnvio: vi.fn(),
  confirmarCiente: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  h.existe = false;
  h.docRef.mockImplementation((_db: unknown, _ctx: unknown, id: string) => ({ __pedidoRef: id }));
});

describe('reprintCheckoutEtiqueta — targets the row.pedidoId, its OWN live frete', () => {
  it('fetches the given pedido and dispatches the registry with that pedido + live frete', async () => {
    const freteA = {
      printLabelId: 'LBL-A',
      integracaoFreteOuterRef: 'documents/int_frete/INT1',
      modalidade: '0',
      estado: 'checkFinalizado',
    };
    h.getDoc
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ freteInicial: freteA }) }) // pedido
      .mockResolvedValueOnce({
        exists: () => true,
        id: 'INT1',
        data: () => ({ tipo: 'melhorEnvios' }),
      }); // int_frete
    h.dereferenceOuterRef.mockReturnValue({ __intRef: 'INT1' });
    h.emitirOuImprimirEtiqueta.mockResolvedValue({ status: 'opened' });

    const mlClient = { __ml: true } as never;
    const res = await reprintCheckoutEtiqueta({
      db,
      pedidoId: 'PEDA',
      freightClient: {} as never,
      nfeClient: null,
      mercadoLivreClient: mlClient,
      shopeeClient: null,
      lojaIntegradaClient: null,
      amazonClient: null,
      formato: 'pdf',
      ui,
    });

    // The pedido fetched is the one we asked for — never a shared "current pedido".
    expect(h.docRef).toHaveBeenCalledWith(db, {}, 'PEDA');
    const input = h.emitirOuImprimirEtiqueta.mock.calls[0]![0] as {
      pedidoId: string;
      frete: typeof freteA;
      intFrete: unknown;
      formato: string;
      deps: { mercadoLivreClient: unknown };
    };
    expect(input.pedidoId).toBe('PEDA');
    expect(input.frete).toBe(freteA); // the fetched pedido's OWN live frete block
    expect(input.intFrete).toEqual({
      fonte: 'doc',
      id: 'INT1',
      tipo: 'melhorEnvios',
      data: { tipo: 'melhorEnvios' },
    });
    expect(input.formato).toBe('pdf');
    // The ML client threads through to the provider deps untouched.
    expect(input.deps.mercadoLivreClient).toBe(mlClient);
    expect(res).toEqual({ status: 'opened' });
  });

  it('returns no-pedido when the pedido is gone (registry never runs)', async () => {
    h.getDoc.mockResolvedValueOnce({ exists: () => false });
    const res = await reprintCheckoutEtiqueta({
      db,
      pedidoId: 'GONE',
      freightClient: {} as never,
      nfeClient: null,
      mercadoLivreClient: null,
      shopeeClient: null,
      lojaIntegradaClient: null,
      amazonClient: null,
      formato: 'pdf',
      ui,
    });
    expect(res).toEqual({ status: 'no-pedido' });
    expect(h.emitirOuImprimirEtiqueta).not.toHaveBeenCalled();
  });

  it.each([
    ['pedido', []],
    [
      'int_frete',
      [
        {
          exists: () => true,
          data: () => ({ freteInicial: { integracaoFreteOuterRef: 'x', modalidade: '0' } }),
        },
      ],
    ],
  ])('a live %s hidden by a damaged cache is an error, never "não existe"', async (_doc, lidos) => {
    h.existe = true;
    h.dereferenceOuterRef.mockReturnValue({ __intRef: 'INT1' });
    for (const snap of lidos) h.getDoc.mockResolvedValueOnce(snap);
    h.getDoc.mockResolvedValueOnce({ exists: () => false });
    const res = await reprintCheckoutEtiqueta({
      db,
      pedidoId: 'P',
      freightClient: {} as never,
      nfeClient: null,
      mercadoLivreClient: null,
      shopeeClient: null,
      lojaIntegradaClient: null,
      amazonClient: null,
      formato: 'pdf',
      ui,
    });
    expect(res).toMatchObject({
      status: 'error',
      message: expect.stringContaining('O registro existe'),
    });
    expect(h.emitirOuImprimirEtiqueta).not.toHaveBeenCalled();
  });

  it('returns no-frete / no-integration on the respective gaps', async () => {
    h.getDoc.mockResolvedValueOnce({ exists: () => true, data: () => ({ freteInicial: null }) });
    expect(
      await reprintCheckoutEtiqueta({
        db,
        pedidoId: 'P',
        freightClient: {} as never,
        nfeClient: null,
        mercadoLivreClient: null,
        shopeeClient: null,
        lojaIntegradaClient: null,
        amazonClient: null,
        formato: 'pdf',
        ui,
      }),
    ).toEqual({ status: 'no-frete' });

    h.getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        freteInicial: { integracaoFreteOuterRef: null, modalidade: '0', estado: 'iniciado' },
      }),
    });
    h.dereferenceOuterRef.mockReturnValue(null);
    expect(
      await reprintCheckoutEtiqueta({
        db,
        pedidoId: 'P',
        freightClient: {} as never,
        nfeClient: null,
        mercadoLivreClient: null,
        shopeeClient: null,
        lojaIntegradaClient: null,
        amazonClient: null,
        formato: 'pdf',
        ui,
      }),
    ).toEqual({ status: 'no-integration' });
  });

  it('a Shopee pedido with NO int_frete ref reprints on the block, not no-integration (#1523)', async () => {
    const freteShopee = {
      integracaoFreteOuterRef: null,
      externalOptionIntegracao: 'shopee',
      modalidade: '0',
      estado: 'aguardandoPostagem',
    };
    h.getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ freteInicial: freteShopee }),
    });
    h.dereferenceOuterRef.mockReturnValue(null);
    h.emitirOuImprimirEtiqueta.mockResolvedValue({ status: 'printed' });
    const shopeeClient = { __shopee: true } as never;
    const lojaIntegradaClient = { __lojaIntegrada: true } as never;

    const res = await reprintCheckoutEtiqueta({
      db,
      pedidoId: 'PEDS',
      freightClient: null,
      nfeClient: null,
      mercadoLivreClient: null,
      shopeeClient,
      lojaIntegradaClient,
      amazonClient: null,
      formato: 'zpl2',
      ui,
    });

    expect(res).toEqual({ status: 'printed' });
    // Only the pedido was read — no int_frete document exists to read.
    expect(h.getDoc).toHaveBeenCalledTimes(1);
    const input = h.emitirOuImprimirEtiqueta.mock.calls[0]![0] as {
      frete: unknown;
      intFrete: unknown;
      deps: { shopeeClient: unknown; lojaIntegradaClient: unknown };
    };
    expect(input.frete).toBe(freteShopee);
    expect(input.intFrete).toEqual({ fonte: 'bloco', id: null, tipo: 'shopee', data: null });
    expect(input.deps.shopeeClient).toBe(shopeeClient);
    // The Loja Integrada client threads through too: the soft gates ask it (step 15).
    expect(input.deps.lojaIntegradaClient).toBe(lojaIntegradaClient);
  });

  it('an Amazon pedido reprints on the block, and the Amazon client threads through untouched (step 15)', async () => {
    const freteAmazon = {
      integracaoFreteOuterRef: null,
      externalOptionIntegracao: 'amz',
      modalidade: '0',
      estado: 'aguardandoPostagem',
    };
    h.getDoc.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({ freteInicial: freteAmazon }),
    });
    h.dereferenceOuterRef.mockReturnValue(null);
    h.emitirOuImprimirEtiqueta.mockResolvedValue({ status: 'printed' });
    const amazonClient = { __amazon: true } as never;

    const res = await reprintCheckoutEtiqueta({
      db,
      pedidoId: 'PEDZ',
      freightClient: null,
      nfeClient: null,
      mercadoLivreClient: null,
      shopeeClient: null,
      lojaIntegradaClient: null,
      amazonClient,
      formato: 'zpl2',
      ui,
    });

    expect(res).toEqual({ status: 'printed' });
    const input = h.emitirOuImprimirEtiqueta.mock.calls[0]![0] as {
      intFrete: unknown;
      deps: { amazonClient: unknown };
    };
    expect(input.intFrete).toEqual({ fonte: 'bloco', id: null, tipo: 'amz', data: null });
    expect(input.deps.amazonClient).toBe(amazonClient);
  });
});

describe('reprintCheckoutEtiqueta — why an imported Loja Integrada order has no carrier', () => {
  const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
  const ID_LI = sha256('lojaIntegradaCONTA1-165');
  const args = (pedidoId: string) => ({
    db,
    pedidoId,
    freightClient: {} as never,
    nfeClient: null,
    mercadoLivreClient: null,
    shopeeClient: null,
    lojaIntegradaClient: null,
    amazonClient: null,
    formato: 'pdf' as const,
    ui,
  });
  const pedidoSemRef = (enderecoFreteOuterReference: string | null) => ({
    exists: () => true,
    data: () => ({
      numero: '165',
      integracaoPedidoOuterRef: 'documents/integracao/CONTA1',
      freteInicial: {
        integracaoFreteOuterRef: null,
        enderecoFreteOuterReference,
        modalidade: '0',
        estado: 'checkFinalizado',
      },
    }),
  });

  it('no endereço, or an endereço with no Loja Integrada freight — each says so', async () => {
    h.dereferenceOuterRef.mockReturnValue(null);
    h.getDoc.mockResolvedValueOnce(pedidoSemRef(null));
    expect(await reprintCheckoutEtiqueta(args(ID_LI))).toEqual({
      status: 'no-integration',
      mensagem: 'Pedido sem endereço de entrega: não há transportadora para gerar a etiqueta.',
    });

    h.getDoc.mockResolvedValueOnce(pedidoSemRef('documents/clientes/c1/enderecos/e1'));
    expect(await reprintCheckoutEtiqueta(args(ID_LI))).toEqual({
      status: 'no-integration',
      mensagem:
        'A conta Loja Integrada não tem integração de frete: não há transportadora para gerar a ' +
        'etiqueta.',
    });
  });

  it('⚠️ NEAR-MISS: the same pedido read as another channel’s order keeps the plain no-integration', async () => {
    h.dereferenceOuterRef.mockReturnValue(null);
    h.getDoc.mockResolvedValueOnce(pedidoSemRef(null));
    expect(await reprintCheckoutEtiqueta(args(sha256('mercadoLivreCONTA1-165')))).toEqual({
      status: 'no-integration',
    });
  });
});

describe('reprintCheckoutEtiqueta — a stalled stage becomes a reported failure', () => {
  /**
   * The reported bug: clicking "Reimprimir Frete" left BOTH modal buttons
   * spinning on the shared `usePrintInFlight` flag, with no `/imprimir` request
   * and no toast. Root cause of the stall is still open, but an unbounded await
   * behind a spinner is a defect on its own — whatever hangs, the operator must
   * get a result instead of a permanent spinner.
   */
  it('returns a NAMED timeout when the pedido read never settles', async () => {
    vi.useFakeTimers();
    try {
      h.getDoc.mockReturnValue(new Promise(() => {})); // never settles
      h.dereferenceOuterRef.mockReturnValue({ __intRef: 'INT1' });

      const p = reprintCheckoutEtiqueta({
        db,
        pedidoId: 'PEDA',
        freightClient: {} as never,
        nfeClient: null,
        mercadoLivreClient: null,
        shopeeClient: null,
        lojaIntegradaClient: null,
        amazonClient: null,
        formato: 'pdf',
        ui,
        timeoutMs: 30_000,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      const res = await p;

      expect(res.status).toBe('timeout');
      expect(res).toMatchObject({ stage: 'carregar o pedido' });
      // The registry must never have run — nothing was printed.
      expect(h.emitirOuImprimirEtiqueta).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the integração stage when THAT is the one that hangs', async () => {
    // Discriminating: the two bounded stages must be distinguishable in the
    // report, or the toast tells the operator nothing a spinner did not.
    vi.useFakeTimers();
    try {
      h.getDoc
        .mockResolvedValueOnce({
          exists: () => true,
          data: () => ({
            freteInicial: {
              printLabelId: 'LBL-A',
              integracaoFreteOuterRef: 'documents/int_frete/INT1',
              modalidade: '0',
              estado: 'checkFinalizado',
            },
          }),
        })
        .mockReturnValue(new Promise(() => {})); // int_frete read hangs
      h.dereferenceOuterRef.mockReturnValue({ __intRef: 'INT1' });

      const p = reprintCheckoutEtiqueta({
        db,
        pedidoId: 'PEDA',
        freightClient: {} as never,
        nfeClient: null,
        mercadoLivreClient: null,
        shopeeClient: null,
        lojaIntegradaClient: null,
        amazonClient: null,
        formato: 'pdf',
        ui,
        timeoutMs: 30_000,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      const res = await p;

      expect(res).toMatchObject({
        status: 'timeout',
        stage: 'resolver a integração de frete',
      });
      expect(h.emitirOuImprimirEtiqueta).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('reprintCheckoutDanfe — bounded on the same terms as its twin', () => {
  it('returns a NAMED timeout when the NF-e lookup never settles', async () => {
    // Not a nice-to-have symmetry: this button shares `usePrintInFlight` with
    // the frete one and BOTH render `loading={printInFlight.inFlight}`, so a
    // stall here spins both and looks identical to the bug being hardened
    // against. Leaving it unbounded meant the operator could not tell which of
    // the two buttons they were protected on.
    vi.useFakeTimers();
    try {
      h.ensureNfeAprovada.mockReturnValue(new Promise(() => {})); // never settles

      const p = reprintCheckoutDanfe({
        db,
        nfeClient: {} as never,
        pedidoId: 'PEDA',
        formato: 'simplificadoPdf',
        timeoutMs: 30_000,
      });

      await vi.advanceTimersByTimeAsync(30_000);
      const res = await p;

      expect(res).toMatchObject({ status: 'timeout', stage: 'carregar a NF-e' });
      // Nothing was printed — the deadline sits before the side effect.
      expect(h.printDanfeForCheckout).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does NOT bound the print itself, so a timeout can never double-print', async () => {
    // The invariant every deadline in this module rests on: each bounded stage
    // is BEFORE a side effect, so "timeout, then re-click" is safe. If a future
    // change wraps `printDanfeForCheckout` (or the etiqueta registry that opens
    // the label), that stops being true and a re-click prints twice. The
    // transports' own deadlines (#1094) fire BEFORE the print: a timed-out
    // download prints nothing.
    vi.useFakeTimers();
    try {
      h.ensureNfeAprovada.mockResolvedValue({ ok: true, nfeId: 'NFE1' });
      h.printDanfeForCheckout.mockReturnValue(new Promise(() => {})); // hangs

      let settled = false;
      void reprintCheckoutDanfe({
        db,
        nfeClient: {} as never,
        pedidoId: 'PEDA',
        formato: 'simplificadoPdf',
        timeoutMs: 1_000,
      }).then(() => (settled = true));

      await vi.advanceTimersByTimeAsync(60_000);
      expect(settled).toBe(false);
      expect(h.printDanfeForCheckout).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('reprintCheckoutDanfe', () => {
  it('ensures the NF-e then prints, keyed to the given pedidoId', async () => {
    h.ensureNfeAprovada.mockResolvedValue({ ok: true, nfeId: 'N1', chave: 'c', reused: true });
    h.printDanfeForCheckout.mockResolvedValue('printed');

    const res = await reprintCheckoutDanfe({
      db,
      nfeClient: {} as never,
      pedidoId: 'PEDA',
      formato: 'simplificadoPdf',
    });

    expect(h.ensureNfeAprovada).toHaveBeenCalledWith(db, expect.anything(), 'PEDA');
    expect(h.printDanfeForCheckout).toHaveBeenCalledWith(
      expect.anything(),
      'PEDA',
      'N1',
      'simplificadoPdf',
      undefined,
    );
    expect(res).toEqual({ status: 'printed' });
  });

  it('surfaces a pending NF-e distinctly and never prints it', async () => {
    h.ensureNfeAprovada.mockResolvedValue({ ok: false, pending: true });
    const res = await reprintCheckoutDanfe({
      db,
      nfeClient: {} as never,
      pedidoId: 'PEDA',
      formato: 'simplificadoPdf',
    });
    expect(res).toEqual({ status: 'pending' });
    expect(h.printDanfeForCheckout).not.toHaveBeenCalled();
  });

  it('returns no-nfe without emitting when the NF-e client is unavailable', async () => {
    const res = await reprintCheckoutDanfe({
      db,
      nfeClient: null,
      pedidoId: 'PEDA',
      formato: 'simplificadoPdf',
    });
    expect(res.status).toBe('no-nfe');
    expect(h.ensureNfeAprovada).not.toHaveBeenCalled();
  });
});
