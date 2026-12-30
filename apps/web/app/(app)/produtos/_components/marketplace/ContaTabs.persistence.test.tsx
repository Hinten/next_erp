import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import {
  INTEGRACAO_TIPO,
  MODO_LI,
  type RespostaAnuncioLi,
  type RespostaPublicarLi,
} from '@delfrance/schemas';
import { SectionTabs } from '@delfrance/ui';

import {
  type LojaIntegradaClient,
  LojaIntegradaClientNetworkError,
} from '@/lib/loja-integrada/client';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { PAI_LI, respostaAnuncioLiFalsa } from '@/lib/testing/respostaAnuncioLiFalsa';
import { LojaIntegradaTab } from '../loja-integrada/LojaIntegradaTab';
import { ContaTabs } from './ContaTabs';

const h = vi.hoisted(() => ({ client: null as LojaIntegradaClient | null }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocs: () => {
    const conta = (id: string, nome: string) => ({
      id,
      data: () => ({ nome, tipo: INTEGRACAO_TIPO.lojaIntegrada, ativo: true }),
    });
    return Promise.resolve({ docs: [conta('conta-1', 'Loja A'), conta('conta-2', 'Loja B')] });
  },
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useBackendLojaIntegrada: () => ({ client: h.client, indisponivel: null }),
  useLojaIntegradaClient: () => h.client,
}));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true, loading: false }) }));

/**
 * ⚠️ These tests deliberately render WITHOUT `env="test"`.
 *
 * Under `MantineProvider env="test"` Mantine skips `<Activity>` entirely
 * (`TabsPanel.mjs:19`), which is exactly the machinery `ContaTabs` opts out of
 * with `keepMountedMode="display-none"`. An `env="test"` render therefore cannot
 * tell the two modes apart: delete the prop and the assertion still passes,
 * green and meaningless. Every other `ContaTabs` test keeps
 * `MantineTestProvider`; this file needs the real thing — the same carve-out,
 * for the same reason, as `SectionTabs.persistence.test.tsx`.
 *
 * What it pins is the invariant the produto's "Salvar alterações" rests on: each
 * `ListingForm` registers its save closure into the editor's `flushesRef` from
 * an effect, and the editor enumerates that registry at click time. Under
 * `<Activity>` an off-screen account's effects unmount, so its listings vanish
 * from the registry and their edits are skipped in silence — while the form's
 * own state survives, so the screen still looks right.
 */
function Probe({ log, name }: { log: string[]; name: string }) {
  useEffect(() => {
    log.push(`${name}:mount`);
    return () => {
      log.push(`${name}:unmount`);
    };
  }, [log, name]);
  return <div data-testid={`probe-${name}`}>painel {name}</div>;
}

function Harness({ log }: { log: string[] }) {
  return (
    <MantineProvider>
      <ContaTabs
        items={[
          { id: 'conta-a', label: 'Loja A' },
          { id: 'conta-b', label: 'Loja B' },
        ]}
        renderPanel={(contaId) => <Probe log={log} name={contaId} />}
        testIdPrefix="ml"
      />
    </MantineProvider>
  );
}

function switchTo(name: string) {
  fireEvent.click(screen.getByRole('tab', { name }));
}

describe('ContaTabs persistence', () => {
  it('never mounts an account nobody opened', () => {
    const log: string[] = [];
    render(<Harness log={log} />);

    expect(log).toEqual(['conta-a:mount']);
    expect(screen.queryByTestId('probe-conta-b')).toBeNull();
  });

  it('keeps every opened account mounted across tab switches', () => {
    const log: string[] = [];
    render(<Harness log={log} />);

    switchTo('Loja B');
    expect(log).toEqual(['conta-a:mount', 'conta-b:mount']);

    switchTo('Loja A');
    switchTo('Loja B');

    // Not one unmount in three switches. Under Mantine's default
    // `keepMountedMode='activity'` this log would be littered with them.
    expect(log).toEqual(['conta-a:mount', 'conta-b:mount']);
    expect(screen.getByTestId('probe-conta-a')).toBeTruthy();
    expect(screen.getByTestId('probe-conta-b')).toBeTruthy();
  });
});

/**
 * The Loja Integrada tab, one level up: `SectionTabs` suspends it (it is not a persistent section),
 * so its cards stop reading while it is hidden, and React Query forgets what nobody reads. What a
 * person typed there has to outlive both.
 */
describe('the Loja Integrada tab hidden behind another produto tab', () => {
  const db = getFirestore(initializeApp({ projectId: 'demo-oculta-li' }, 'oculta-li'), 'default');
  const anuncio = vi.fn<LojaIntegradaClient['anuncio']>();
  const publicarAnuncio = vi.fn<LojaIntegradaClient['publicarAnuncio']>();
  const onDirtyChange = vi.fn<(sujo: boolean) => void>();
  const GUARDADA = {
    ficha: {
      categorias: null,
      marca: null,
      destaque: null,
      usado: null,
      descricao: 'Texto guardado.',
    },
    fichaEm: 1_000,
    atualizadoEm: 1_000,
    primeiraTerminada: false,
  };
  let qc: QueryClient;

  beforeEach(() => {
    h.client = lojaIntegradaClientFalso({ anuncio, publicarAnuncio });
    anuncio.mockReset().mockResolvedValue(respostaAnuncioLiFalsa(GUARDADA));
    publicarAnuncio.mockReset();
    onDirtyChange.mockReset();
  });
  afterEach(() => qc.clear());

  /** `gcTime`: how long a read that nobody shows is remembered. */
  async function abrir(gcTime?: number) {
    const { queries } = QUERY_DEFAULT_OPTIONS;
    qc = new QueryClient({ defaultOptions: { queries: { ...queries, gcTime } } });
    const pagina = (produtoSujo: boolean) => (
      <MantineProvider>
        <QueryClientProvider client={qc}>
          <SectionTabs
            sections={['Dados gerais', 'Loja Integrada']}
            contents={{
              'Dados gerais': <div>dados</div>,
              'Loja Integrada': (
                <LojaIntegradaTab
                  produtoId={PAI_LI}
                  db={db}
                  produto={{ paiId: null, nome: 'Camisa Exemplo', sku: 'SKU-A' }}
                  filhos={[]}
                  produtoSujoForaDoFormulario={produtoSujo}
                  onDirtyChange={onDirtyChange}
                />
              ),
            }}
          />
        </QueryClientProvider>
      </MantineProvider>
    );
    const { rerender } = render(pagina(false));
    switchTo('Loja Integrada');
    await screen.findByRole('status', { name: 'Situação do anúncio' });
    return { mudarProduto: (sujo: boolean) => rerender(pagina(sujo)) };
  }
  const descricao = () =>
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Descrição só para esta loja' });
  const mostrar = () =>
    screen.getByRole<HTMLInputElement>('checkbox', { name: 'Mostrar na loja quando terminar' });
  const avisos = () => onDirtyChange.mock.calls.map(([sujo]) => sujo);

  it('keeps the typed text and the choice, and the page is never told that they are gone', async () => {
    await abrir(1);
    fireEvent.change(descricao(), { target: { value: 'Texto novo.' } });
    fireEvent.click(mostrar());
    switchTo('Loja B');
    await waitFor(() => expect(anuncio).toHaveBeenLastCalledWith('conta-2', PAI_LI));
    switchTo('Dados gerais');
    // Hidden for longer than its reads are remembered, the one of the contas included.
    await waitFor(() => expect(qc.getQueryCache().getAll()).toEqual([]));
    expect(avisos()).toEqual([false, true]);

    switchTo('Loja Integrada');
    expect(screen.getByRole('status', { name: 'Carregando as contas' })).toBeTruthy();
    await screen.findByRole('status', { name: 'Situação do anúncio' });
    expect(descricao().value).toBe('Texto novo.');
    expect(mostrar().checked).toBe(false);
    expect(avisos().slice(1)).not.toContain(false);
  });

  it('the product changed and saved meanwhile: one read when it shows, and the Enviar waits for it', async () => {
    const { mudarProduto } = await abrir();
    const enviar = () => screen.getByRole('button', { name: 'Enviar' }).hasAttribute('disabled');
    mudarProduto(true);
    switchTo('Dados gerais');
    mudarProduto(false);
    expect(anuncio).toHaveBeenCalledTimes(1);
    let ler: (card: RespostaAnuncioLi) => void = () => undefined;
    anuncio.mockReturnValue(
      new Promise((resolve) => {
        ler = resolve;
      }),
    );
    switchTo('Loja Integrada');
    await waitFor(() => expect(anuncio).toHaveBeenCalledTimes(2));
    expect(enviar()).toBe(true);
    ler(respostaAnuncioLiFalsa({ ...GUARDADA, fotosErp: 2 }));
    await waitFor(() => expect(enviar()).toBe(false));
    expect(screen.getByText('Vão 2 fotos do ERP.')).toBeTruthy();
    expect(anuncio).toHaveBeenCalledTimes(2);
  });

  it('a send answered while it is hidden has started when it shows again', async () => {
    await abrir();
    fireEvent.change(descricao(), { target: { value: 'Texto novo.' } });
    let responder: (resposta: RespostaPublicarLi) => void = () => undefined;
    publicarAnuncio.mockReturnValue(
      new Promise((resolve) => {
        responder = resolve;
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    switchTo('Dados gerais');
    // No read tells it from here on: what shows can only come from the answer.
    anuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
    await act(async () => {
      responder({ execucao: 'exec-1', modo: MODO_LI.on, fichaEm: 2_000 });
      await new Promise((pronto) => setTimeout(pronto, 0));
    });
    // Told at once: until the tab shows again the page would hold back a save with nothing unsent.
    expect(avisos()).toEqual([false, true, false]);

    switchTo('Loja Integrada');
    expect(screen.getByText('Enviando')).toBeTruthy();
    expect(descricao().value).toBe('Texto novo.');
    expect(screen.queryByRole('button', { name: 'Desfazer alterações' })).toBeNull();
    expect(avisos()).toEqual([false, true, false]);
  });
});
