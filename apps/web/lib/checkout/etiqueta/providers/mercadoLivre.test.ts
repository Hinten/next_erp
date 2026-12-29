import { describe, expect, it, vi } from 'vitest';

import { ESTADO_NFE, INTEGRACAO_FRETE } from '@delfrance/schemas';

import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  type MercadoLivreEtiquetaArtifact,
} from '@/lib/mercado-livre/client';

import { createMercadoLivreProvider, resolveApprovedNfeId } from './mercadoLivre';
import type { EtiquetaProviderInput } from '../types';

const h = vi.hoisted(() => ({
  getDocs: vi.fn(),
  collectionRef: { path: 'pedidos/p1/nfev4' },
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs: h.getDocs,
}));
vi.mock('@/lib/data/nfeCollection', () => ({ nfeCollection: { ref: () => h.collectionRef } }));

/* -------------------------------- fixtures -------------------------------- */

const LEGACY_NO_SHIPMENT_MSG =
  'Não foi possível encontrar o frete no Mercado Livre deste pedido. ' +
  'Entre em contato com o suporte para que o problema possa ser verificado.';

const NO_ELIGIBLE_NFE_MSG =
  'Não foi possível obter a etiqueta do Mercado Livre, pois o pedido não possui ' +
  'NF-e de venda aprovada em produção apta para envio.';

const pendingError = () =>
  new MercadoLivreClientHttpError('etiqueta pendente de NF-e', 409, 'ML_INVOICE_PENDING');

function makeArtifact(
  over: Partial<MercadoLivreEtiquetaArtifact> = {},
): MercadoLivreEtiquetaArtifact {
  return {
    blob: new Blob(['label-bytes']),
    filename: 'etiqueta-1234.zip',
    contentType: 'application/zip',
    ...over,
  };
}

function makeUi(over: Partial<EtiquetaProviderInput['ui']> = {}): EtiquetaProviderInput['ui'] {
  return {
    confirmRisk: vi.fn(async () => true),
    notify: vi.fn(),
    openUrl: vi.fn(),
    comprarEtiqueta: vi.fn(),
    escolherEnvio: vi.fn(),
    confirmarCiente: vi.fn(),
    ...over,
  };
}

function makeInput(over: {
  externalId?: string | null;
  formato?: 'pdf' | 'zpl2';
  mercadoLivreClient?: unknown;
  printJob?: EtiquetaProviderInput['deps']['printJob'];
  sleep?: (ms: number) => Promise<void>;
  ui?: EtiquetaProviderInput['ui'];
}): EtiquetaProviderInput {
  return {
    db: {} as never,
    pedido: { numero: '1234' } as never,
    pedidoId: 'p1',
    frete: { externalId: over.externalId === undefined ? 'SHIP-1' : over.externalId } as never,
    intFrete: { fonte: 'doc', id: 'if1', tipo: INTEGRACAO_FRETE.mercadoLivre, data: {} as never },
    formato: over.formato ?? 'zpl2',
    deps: {
      freightClient: null,
      nfeClient: null,
      mercadoLivreClient: (over.mercadoLivreClient ?? null) as never,
      shopeeClient: null,
      lojaIntegradaClient: null,
      amazonClient: null,
      printJob: over.printJob ?? (vi.fn(async () => 'printed' as const) as never),
      sleep: over.sleep,
    },
    ui: over.ui ?? makeUi(),
  };
}

/** Provider bound to a fake NF-e resolver (the Firestore seam stays untouched). */
function makeProvider(nfeId: string | null = 'nfe-7') {
  const resolveNfeId = vi.fn(async () => nfeId);
  return { provider: createMercadoLivreProvider(resolveNfeId), resolveNfeId };
}

/* --------------------------------- tests ---------------------------------- */

describe('resolveApprovedNfeId', () => {
  const doc = (id: string, mod: number, xml: string) => ({
    id,
    data: () => ({ estado: ESTADO_NFE.aprovada, ultima_modificacao: mod, xml_nfe_proc: xml }),
  });
  const sale = '<nfeProc><ide><tpAmb>1</tpAmb><tpNF>1</tpNF><finNFe>1</finNFe></ide></nfeProc>';
  const adjustment = sale.replace('finNFe>1', 'finNFe>3');
  const homologacao = sale.replace('tpAmb>1', 'tpAmb>2');

  it('selects the newest eligible sale from one query even if another invoice is newer', async () => {
    h.getDocs.mockClear().mockResolvedValueOnce({
      docs: [
        doc('old-sale', 1, sale),
        doc('adjustment', 4, adjustment),
        doc('sale', 2, sale),
        doc('test-sale', 3, homologacao),
      ],
    });

    await expect(resolveApprovedNfeId({} as never, 'p1')).resolves.toBe('sale');
    expect(h.getDocs).toHaveBeenCalledExactlyOnceWith(h.collectionRef);
  });

  it('returns null when the query yields no eligible invoice', async () => {
    h.getDocs.mockClear().mockResolvedValueOnce({ docs: [doc('adjustment', 1, adjustment)] });

    await expect(resolveApprovedNfeId({} as never, 'p1')).resolves.toBeNull();
    expect(h.getDocs).toHaveBeenCalledExactlyOnceWith(h.collectionRef);
  });
});

describe('mercadoLivreProvider', () => {
  it('fetches + prints a zpl2 label (printJob args pinned)', async () => {
    const art = makeArtifact();
    const etiqueta = vi.fn(async () => art);
    const printJob = vi.fn(async () => 'printed' as const);
    const { provider } = makeProvider();
    const input = makeInput({
      formato: 'zpl2',
      mercadoLivreClient: { etiqueta },
      printJob: printJob as never,
    });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'printed' });
    expect(etiqueta).toHaveBeenCalledWith('p1', 'zpl2');
    expect(printJob).toHaveBeenCalledWith(art.blob, {
      fileName: 'etiqueta-1234.zip',
      contentType: 'application/zip',
      tamanho: 'etq',
    });
  });

  it('fetches + prints a pdf label', async () => {
    const art = makeArtifact({ filename: 'etiqueta-1234.pdf', contentType: 'application/pdf' });
    const etiqueta = vi.fn(async () => art);
    const printJob = vi.fn(async () => 'printed' as const);
    const { provider } = makeProvider();
    const input = makeInput({
      formato: 'pdf',
      mercadoLivreClient: { etiqueta },
      printJob: printJob as never,
    });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'printed' });
    expect(etiqueta).toHaveBeenCalledWith('p1', 'pdf');
    expect(printJob).toHaveBeenCalledWith(art.blob, {
      fileName: 'etiqueta-1234.pdf',
      contentType: 'application/pdf',
      tamanho: 'etq',
    });
  });

  it("maps a print-agent 'downloaded' fallback to printed (both deliver the label)", async () => {
    const etiqueta = vi.fn(async () => makeArtifact());
    const printJob = vi.fn(async () => 'downloaded' as const);
    const { provider } = makeProvider();
    const input = makeInput({ mercadoLivreClient: { etiqueta }, printJob: printJob as never });

    expect(await provider.emitirOuImprimir(input)).toEqual({ status: 'printed' });
  });

  it('errors when the Mercado Livre client is null', async () => {
    const { provider } = makeProvider();
    const out = await provider.emitirOuImprimir(makeInput({ mercadoLivreClient: null }));
    expect(out).toEqual({
      status: 'error',
      message: 'Cliente do Mercado Livre indisponível. Faça login novamente e tente de novo.',
    });
  });

  it('errors with the legacy support message when the frete has no externalId', async () => {
    const etiqueta = vi.fn();
    const { provider } = makeProvider();
    for (const externalId of [null, '']) {
      const out = await provider.emitirOuImprimir(
        makeInput({ externalId, mercadoLivreClient: { etiqueta } }),
      );
      expect(out).toEqual({ status: 'error', message: LEGACY_NO_SHIPMENT_MSG });
    }
    expect(etiqueta).not.toHaveBeenCalled();
  });

  it('invoice_pending recovery: resends the resolved NF-e, waits, refetches once, prints', async () => {
    const art = makeArtifact();
    const etiqueta = vi.fn().mockRejectedValueOnce(pendingError()).mockResolvedValueOnce(art);
    const enviarNfe = vi.fn(async () => ({ enqueued: true }));
    const printJob = vi.fn(async () => 'printed' as const);
    const sleep = vi.fn(async () => {});
    const ui = makeUi();
    const { provider, resolveNfeId } = makeProvider('nfe-7');
    const input = makeInput({
      mercadoLivreClient: { etiqueta, enviarNfe },
      printJob: printJob as never,
      sleep,
      ui,
    });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'printed' });
    expect(resolveNfeId).toHaveBeenCalledWith(input.db, 'p1');
    expect(enviarNfe).toHaveBeenCalledWith({ pedidoId: 'p1', nfeId: 'nfe-7' });
    expect(ui.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Enviando NF-e ao Mercado Livre — aguarde...' }),
    );
    expect(sleep).toHaveBeenCalledWith(15_000);
    expect(etiqueta).toHaveBeenCalledTimes(2);
    expect(printJob).toHaveBeenCalledTimes(1);
  });

  it('invoice_pending with no approved NF-e → legacy error, no resend, no retry', async () => {
    const etiqueta = vi.fn().mockRejectedValue(pendingError());
    const enviarNfe = vi.fn();
    const sleep = vi.fn(async () => {});
    const { provider } = makeProvider(null);
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe }, sleep });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'error', message: NO_ELIGIBLE_NFE_MSG });
    expect(enviarNfe).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(etiqueta).toHaveBeenCalledTimes(1);
  });

  it('a second invoice_pending after the retry → error, exactly 2 fetches (never loops)', async () => {
    const etiqueta = vi.fn().mockRejectedValue(pendingError());
    const enviarNfe = vi.fn(async () => ({ enqueued: true }));
    const sleep = vi.fn(async () => {});
    const { provider } = makeProvider('nfe-7');
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe }, sleep });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({
      status: 'error',
      message: 'A NF-e ainda não foi processada pelo Mercado Livre. Tente novamente em instantes.',
    });
    expect(etiqueta).toHaveBeenCalledTimes(2);
    expect(enviarNfe).toHaveBeenCalledTimes(1);
  });

  it('surfaces the enviar-nfe 409 message and does not retry the fetch', async () => {
    const etiqueta = vi.fn().mockRejectedValue(pendingError());
    const enviarNfe = vi
      .fn()
      .mockRejectedValue(
        new MercadoLivreClientHttpError(
          'A NF-e não está no estado aprovada.',
          409,
          'NFE_NAO_ELEGIVEL',
        ),
      );
    const sleep = vi.fn(async () => {});
    const { provider } = makeProvider('nfe-7');
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe }, sleep });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'error', message: 'A NF-e não está no estado aprovada.' });
    expect(etiqueta).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('maps a non-pending http error to an error outcome carrying the route message', async () => {
    const etiqueta = vi
      .fn()
      .mockRejectedValue(
        new MercadoLivreClientHttpError(
          'Etiqueta indisponível no Mercado Livre.',
          409,
          'ML_ETIQUETA_INDISPONIVEL',
        ),
      );
    const enviarNfe = vi.fn();
    const { provider } = makeProvider();
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe } });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'error', message: 'Etiqueta indisponível no Mercado Livre.' });
    expect(enviarNfe).not.toHaveBeenCalled();
  });

  it('ML_ETIQUETA_AGENDADA (a shipment ML holds for a later day) shows the release time and does NOT resend the NF-e', async () => {
    // The NF-e cannot be accepted before ML releases the shipment; the backend
    // has already scheduled the upload, so a resend here would only be refused.
    const message =
      'O Mercado Livre libera esta etiqueta em 18/12 às 13:00. ' +
      'A NF-e será enviada automaticamente; imprima a etiqueta a partir desse horário.';
    const etiqueta = vi
      .fn()
      .mockRejectedValue(new MercadoLivreClientHttpError(message, 409, 'ML_ETIQUETA_AGENDADA'));
    const enviarNfe = vi.fn();
    const sleep = vi.fn(async () => {});
    const { provider } = makeProvider();
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe }, sleep });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'error', message });
    expect(enviarNfe).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(etiqueta).toHaveBeenCalledTimes(1);
  });

  it('ML_ETIQUETA_EM_PROCESSAMENTO (ML has the NF-e, no label yet) shows the message and does NOT resend it', async () => {
    const message =
      'O Mercado Livre já recebeu a NF-e deste envio, mas ainda não liberou a etiqueta.';
    const etiqueta = vi
      .fn()
      .mockRejectedValue(
        new MercadoLivreClientHttpError(message, 409, 'ML_ETIQUETA_EM_PROCESSAMENTO'),
      );
    const enviarNfe = vi.fn();
    const sleep = vi.fn(async () => {});
    const { provider } = makeProvider();
    const input = makeInput({ mercadoLivreClient: { etiqueta, enviarNfe }, sleep });

    const out = await provider.emitirOuImprimir(input);
    expect(out).toEqual({ status: 'error', message });
    expect(enviarNfe).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(etiqueta).toHaveBeenCalledTimes(1);
  });

  it('after a resend, the retry can answer ML_ETIQUETA_EM_PROCESSAMENTO: shown as is, sent once', async () => {
    const message =
      'O Mercado Livre já recebeu a NF-e deste envio, mas ainda não liberou a etiqueta.';
    const etiqueta = vi
      .fn()
      .mockRejectedValueOnce(pendingError())
      .mockRejectedValueOnce(
        new MercadoLivreClientHttpError(message, 409, 'ML_ETIQUETA_EM_PROCESSAMENTO'),
      );
    const enviarNfe = vi.fn(async () => ({ enqueued: true }));
    const { provider } = makeProvider('nfe-7');
    const input = makeInput({
      mercadoLivreClient: { etiqueta, enviarNfe },
      sleep: vi.fn(async () => {}),
    });

    expect(await provider.emitirOuImprimir(input)).toEqual({ status: 'error', message });
    expect(enviarNfe).toHaveBeenCalledTimes(1);
  });

  it('maps a network error to an error outcome (not a rethrow)', async () => {
    const etiqueta = vi.fn().mockRejectedValue(new MercadoLivreClientNetworkError('down'));
    const { provider } = makeProvider();
    const out = await provider.emitirOuImprimir(makeInput({ mercadoLivreClient: { etiqueta } }));
    expect(out.status).toBe('error');
  });

  it('rethrows an unrecognized error', async () => {
    const boom = new RangeError('boom');
    const etiqueta = vi.fn().mockRejectedValue(boom);
    const { provider } = makeProvider();
    await expect(
      provider.emitirOuImprimir(makeInput({ mercadoLivreClient: { etiqueta } })),
    ).rejects.toBe(boom);
  });
});
