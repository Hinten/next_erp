import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';

import { AMBIENTE_NFE, CONTINGENCIA_MODO, type NFeConfig } from '@delfrance/schemas';

import { MantineTestProvider } from '@/lib/testing/mantine';

vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));
vi.mock('@/lib/data/nfeConfigCollection', () => ({
  NFE_CONFIG_DOC_ID: 'default',
  nfeConfigCollection: { docRef: () => ({ doc: 'nfe' }) },
}));
vi.mock('@/lib/data/simplesNacionalConfigCollection', () => ({
  SIMPLES_CONFIG_DOC_ID: 'default',
  simplesNacionalConfigCollection: { docRef: () => ({ doc: 'simples' }) },
}));
const { update, docs, servidor } = vi.hoisted(() => ({
  update: vi.fn(),
  /** What the SERVER holds, asked directly when a document looks missing. */
  servidor: { existe: false, semRede: false },
  docs: {} as Record<string, unknown>,
}));
vi.mock('@/lib/nfe/nfeConfigPort', () => ({
  createNfeConfigPort: () => ({ now: () => 1, update }),
}));
vi.mock('firebase/firestore', () => ({
  getDoc: async (ref: { doc: string }) => {
    // Offline, the SDK rejects a document that the cache does not hold.
    if (servidor.semRede) throw new FirebaseError('unavailable', 'the client is offline');
    return { exists: () => docs[ref.doc] !== undefined, data: () => docs[ref.doc] };
  },
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => servidor.existe }) }),
}));

import { NfeConfigPanel } from './NfeConfigPanel';

const cfg = (over: Partial<NFeConfig> = {}): NFeConfig =>
  ({
    serie: 1,
    numeracao_atual: 10,
    idLote: 5,
    ambiente: AMBIENTE_NFE.homologacao,
    contingencia_modo: CONTINGENCIA_MODO.svc,
    contingencia_justificativa: 'SEFAZ fora do ar desde 08h',
    contingencia_dataInicio: 1,
    emitirReformaTributaria: false,
    timestamp: 1,
    ...over,
  }) as NFeConfig;

const AVISO = /com as duas opções ligadas/i;
const salvar = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /salvar configuração/i });

async function abrir(nfe: NFeConfig, enviarIbsCbsNaNfe: boolean) {
  docs.nfe = nfe;
  docs.simples = { enviarIbsCbsNaNfe };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MantineTestProvider>
      <QueryClientProvider client={client}>
        <NfeConfigPanel filialId="f1" />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  const rtc = await screen.findByRole('switch', { name: /reforma tributária/i });
  await waitFor(() =>
    expect(client.getQueryData(['simplesnacional', 'f1'])).toEqual({ enviarIbsCbsNaNfe }),
  );
  return rtc;
}

describe('NfeConfigPanel — the two IBS/CBS switches never go together', () => {
  beforeEach(() => {
    update.mockReset();
  });

  it('does not turn the Reforma Tributária on over the Simples one', async () => {
    const rtc = await abrir(cfg(), true);
    expect(screen.queryByText(AVISO)).toBeNull();
    fireEvent.click(rtc);
    expect(screen.getByText(AVISO)).toBeTruthy();
    expect(salvar().disabled).toBe(true);
  });

  it('near-miss: without the Simples one it is an ordinary edit', async () => {
    fireEvent.click(await abrir(cfg(), false));
    expect(screen.queryByText(AVISO)).toBeNull();
    expect(salvar().disabled).toBe(false);
  });

  it('⚠️ with both already on it warns, and contingency can still be saved', async () => {
    await abrir(cfg({ emitirReformaTributaria: true }), true);
    expect(screen.getByText(AVISO)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/justificativa da contingência/i), {
      target: { value: 'SEFAZ fora do ar desde 09h' },
    });
    expect(salvar().disabled).toBe(false);
    fireEvent.click(salvar());
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
  });
});

describe('NfeConfigPanel — is the configuration really missing?', () => {
  const AUSENTE = 'Configuração NF-e não encontrada';
  const mostrar = () =>
    render(
      <MantineTestProvider>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <NfeConfigPanel filialId="f1" />
        </QueryClientProvider>
      </MantineTestProvider>,
    );

  beforeEach(() => {
    delete docs.nfe;
    delete docs.simples;
    servidor.existe = false;
    servidor.semRede = false;
  });
  afterEach(() => onlineManager.setOnline(true));

  it('absence confirmed by the server is "não encontrada"', async () => {
    mostrar();
    expect(await screen.findByText(AUSENTE)).toBeTruthy();
  });

  it('absence reported by a damaged cache is not', async () => {
    servidor.existe = true;
    mostrar();
    expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
    expect(screen.queryByText(AUSENTE)).toBeNull();
  });

  it('offline says that it could not check, and the retry opens the panel', async () => {
    // The browser itself knows that it is offline: a paused query would have no data either.
    onlineManager.setOnline(false);
    servidor.semRede = true;
    mostrar();
    const tentar = await screen.findByRole('button', { name: 'Tentar de novo' });
    expect(screen.queryByText(AUSENTE)).toBeNull();
    onlineManager.setOnline(true);
    servidor.semRede = false;
    docs.nfe = cfg();
    fireEvent.click(tentar);
    expect(await screen.findByLabelText(/justificativa da contingência/i)).toBeTruthy();
  });
});
