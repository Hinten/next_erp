import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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
const { update, docs } = vi.hoisted(() => ({
  update: vi.fn(),
  docs: {} as Record<string, unknown>,
}));
vi.mock('@/lib/nfe/nfeConfigPort', () => ({
  createNfeConfigPort: () => ({ now: () => 1, update }),
}));
vi.mock('firebase/firestore', () => ({
  getDoc: async (ref: { doc: string }) => ({
    exists: () => docs[ref.doc] !== undefined,
    data: () => docs[ref.doc],
  }),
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
