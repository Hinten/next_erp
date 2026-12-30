import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { HoverCard } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  INTEGRACAO_FRETE,
  MOTIVO_ROTA_ETIQUETA_LI,
  type Pedido,
  type RespostaConferenciaPagamentoLi,
  type RespostaRotaEtiquetaLi,
  type TipoAlvoMapaFreteLi,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { LojaIntegradaClientHttpError } from '@/lib/loja-integrada/client';
import { MENSAGEM_MOTIVO_ROTA_ETIQUETA_LI } from '@/lib/loja-integrada/rotaEtiqueta';
import { alvoFreteLiDoDoc } from '@/lib/loja-integrada/useAlvosMapaFreteLi';

import type { EtiquetaOutcome, EtiquetaProviderInput } from '@/lib/checkout/etiqueta/types';

const {
  clientes,
  emitirMock,
  getDocMock,
  showErrorMock,
  showCopyableMock,
  firestoreDb,
  preverMock,
  alvosLi,
  capsFalsas,
  servidor,
} = vi.hoisted(() => ({
  // Whether the SERVER holds the int_frete, asked directly when it looks missing.
  servidor: { existe: false },
  // `null` = logged out / not built; each test sets what it needs.
  clientes: {
    freight: null as unknown,
    ml: null as unknown,
    shopee: null as unknown,
    li: null as unknown,
    amazon: null as unknown,
  },
  // Whether the `@delfrance/schemas` mock below fakes Magalu as fetchable.
  capsFalsas: { magaluBuscaEtiqueta: true },
  emitirMock: vi.fn(),
  getDocMock: vi.fn(),
  showErrorMock: vi.fn(),
  showCopyableMock: vi.fn(),
  firestoreDb: { __db: true },
  // The read-only routing preview the carrier picker preselects from.
  preverMock: vi.fn(),
  // The shared targets query's answer (`useAlvosMapaFreteLi`).
  alvosLi: { current: [] as unknown[], carregando: false, erro: null as Error | null },
}));

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => firestoreDb }));
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => clientes.freight }));
vi.mock('./etiquetaActions', async (importActual) => ({
  ...(await importActual<typeof import('./etiquetaActions')>()),
  resolveEtiquetaCartInput: vi.fn(async () => ({
    ok: true,
    intFreteId: 'if-me',
    payload: { service: 1 },
    remetente: { estado: null, cidade: null },
  })),
}));
vi.mock('@/lib/mercado-livre/client', () => ({ useMercadoLivreClient: () => clientes.ml }));
vi.mock('@/lib/shopee/client', () => ({ useShopeeClient: () => clientes.shopee }));
vi.mock('@/lib/amazon/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => clientes.amazon,
}));
// Partial: the soft gate narrows on the client's REAL error classes.
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useLojaIntegradaClient: () => clientes.li,
}));
// Partial: the REAL routing wrapper (its copy is what the row shows); only the
// read-only preview, which reads Firestore, is stood in for.
vi.mock('@/lib/loja-integrada/rotaEtiqueta', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/rotaEtiqueta')>()),
  preverRotaEtiquetaLi: (...args: unknown[]) => preverMock(...args),
}));
vi.mock('@/lib/loja-integrada/useAlvosMapaFreteLi', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/useAlvosMapaFreteLi')>()),
  useAlvosMapaFreteLi: () => ({
    alvos: alvosLi.current,
    armazenados: new Map(),
    carregando: alvosLi.carregando,
    erro: alvosLi.erro,
  }),
}));
vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/checkout/etiqueta/registry', () => ({
  emitirOuImprimirEtiqueta: (input: EtiquetaProviderInput) => emitirMock(input),
}));
vi.mock('@/lib/print-agent/printJob', () => ({ printJob: vi.fn() }));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showErrorNotification: (n: unknown) => showErrorMock(n),
  showCopyableNotification: (n: unknown) => showCopyableMock(n),
}));
// A string outer ref → a fake doc ref; anything else → no ref (the real rule's
// shape, without a Firestore instance). Shared by the row AND `resolverIntFrete`.
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, ref: unknown) =>
    typeof ref === 'string'
      ? { id: ref.split('/').pop(), path: ref.replace(/^documents\//, '') }
      : null,
}));
vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    getDoc: (ref: unknown) => getDocMock(ref),
    waitForPendingWrites: () => Promise.resolve(),
    runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ get: () => Promise.resolve({ exists: () => servidor.existe }) }),
  };
});
// A FUTURE fetch provider (Q4-3): Magalu's caps flipped to `canFetchLabel`
// WITHOUT the row learning its client — the shape of "flip the caps and forget
// the row". Every other tipo keeps its real caps, and a test that needs
// Magalu's REAL caps turns the fake off (`capsFalsas`).
vi.mock('@delfrance/schemas', async () => {
  const actual = await vi.importActual<typeof import('@delfrance/schemas')>('@delfrance/schemas');
  return {
    ...actual,
    freightCapsFor: (tipo: string | null | undefined) =>
      tipo === actual.INTEGRACAO_FRETE.magalu && capsFalsas.magaluBuscaEtiqueta
        ? { ...actual.freightCapsFor(tipo), canFetchLabel: true }
        : actual.freightCapsFor(tipo),
  };
});

import { EtiquetaAcaoHost, useEtiquetaAcao, type RotaRegistrada } from './EtiquetaAcaoHost';
import { resolveEtiquetaCartInput } from './etiquetaActions';
import { EtiquetaRowAction } from './EtiquetaRowAction';

const SHOPEE_CLIENT = { __shopee: true };
const AMAZON_CLIENT = { __amazon: true };
const DEFINIR = 'Definir transportadora';
const ESCOLHER = 'Escolher transportadora…';
const ML_CLIENT = { __ml: true };
const ZPL2 = 'Imprimir Etiqueta Transporte (ZPL2)';
const PDF = 'Imprimir Etiqueta Transporte (PDF)';

function pedidoCom(frete: Record<string, unknown>): Pedido {
  return {
    ehSaida: true,
    freteInicial: {
      integracaoFreteOuterRef: null,
      externalOptionIntegracao: null,
      printLabelId: null,
      externalOptionId: null,
      externalId: null,
      estado: ESTADO_FRETE.aguardandoPostagem,
      ehReverso: false,
      ...frete,
    },
  } as unknown as Pedido;
}

/**
 * The ref-less Shopee shape: the block names the tipo, and there is NO int_frete
 * ref — a pedido created while its conta had no active doc (or, on staging only,
 * one imported before 2026-11-18): the importer stamps its conta's ref on CREATE
 * only, and nothing backfills it.
 */
const PEDIDO_SHOPEE = pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.shopee });
const PEDIDO_ML = pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.mercadoLivre });
/** The imported Amazon shape: the block names the tipo, and there is NO int_frete ref. */
const PEDIDO_AMAZON = pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.amazon });

function snap(id: string, data: Record<string, unknown> | null) {
  return { id, exists: () => data !== null, data: () => data };
}

function Providers({ children }: { children: ReactNode }) {
  const [qc] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
  );
  return (
    <QueryClientProvider client={qc}>
      <MantineTestProvider>{children}</MantineTestProvider>
    </QueryClientProvider>
  );
}

/** The row inside a page host, with a toggle standing in for the HoverCard closing. */
function PaginaComHost({ pedido, pedidoId = 'p1' }: { pedido: Pedido; pedidoId?: string }) {
  const [aberto, setAberto] = useState(true);
  return (
    <EtiquetaAcaoHost>
      <button onClick={() => setAberto((a) => !a)}>alternar hovercard</button>
      <RegistrarRota pedidoId={pedidoId} />
      {aberto && <EtiquetaRowAction pedido={pedido} pedidoId={pedidoId} />}
    </EtiquetaAcaoHost>
  );
}

/**
 * Registers a routed freight with the host directly, the way the `'rotear'`
 * branch does after the route answers — so the host's map is tested apart from
 * the routing click (whose own tests are at the bottom of this file).
 */
const rotaParaRegistrar = { registro: null as RotaRegistrada | null };
function RegistrarRota({ pedidoId }: { pedidoId: string }) {
  const host = useEtiquetaAcao();
  return (
    <button
      onClick={() => {
        if (rotaParaRegistrar.registro !== null) {
          host?.registrarRota(pedidoId, rotaParaRegistrar.registro);
        }
      }}
    >
      registrar rota
    </button>
  );
}

function renderComHost(pedido: Pedido, pedidoId?: string) {
  return render(
    <Providers>
      <PaginaComHost pedido={pedido} {...(pedidoId === undefined ? {} : { pedidoId })} />
    </Providers>,
  );
}

function botao(nome: string) {
  return screen.getByRole('button', { name: nome }) as HTMLButtonElement;
}

beforeEach(() => {
  clientes.freight = null;
  clientes.ml = null;
  clientes.shopee = SHOPEE_CLIENT;
  clientes.li = null;
  clientes.amazon = null;
  capsFalsas.magaluBuscaEtiqueta = true;
  rotaParaRegistrar.registro = null;
  alvosLi.current = [];
  alvosLi.carregando = false;
  alvosLi.erro = null;
  preverMock.mockResolvedValue({ tipo: 'recusa', motivo: 'sem-mapeamento', mensagem: '' });
  emitirMock.mockResolvedValue({ status: 'printed' } satisfies EtiquetaOutcome);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('EtiquetaRowAction — alcance da Shopee (#1523)', () => {
  it('tracks an ML shipment from the row without requesting a label', async () => {
    const rastrear = vi
      .fn()
      .mockResolvedValue({ name: 'Carrier', url: 'https://carrier.example/track' });
    clientes.ml = { rastrear };
    const replace = vi.fn();
    vi.spyOn(window, 'open').mockReturnValue({
      opener: null,
      closed: false,
      location: { replace },
    } as unknown as Window);
    renderComHost(
      pedidoCom({
        externalOptionIntegracao: INTEGRACAO_FRETE.mercadoLivre,
        externalId: '555',
        codRastreio: null,
      }),
    );
    fireEvent.click(botao('Rastrear'));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('https://carrier.example/track'));
    expect(rastrear).toHaveBeenCalledExactlyOnceWith('p1');
    expect(emitirMock).not.toHaveBeenCalled();
  });

  it('um pedido Shopee SEM integracaoFreteOuterRef mostra os dois botões, sem ler int_frete', () => {
    renderComHost(PEDIDO_SHOPEE);
    expect(botao(ZPL2)).toBeTruthy();
    expect(botao(PDF)).toBeTruthy();
    expect(getDocMock).not.toHaveBeenCalled();
  });

  it('W15: os botões da Shopee ficam LIGADOS com o cliente do Mercado Livre null', () => {
    clientes.ml = null;
    clientes.shopee = SHOPEE_CLIENT;
    renderComHost(PEDIDO_SHOPEE);
    expect(botao(ZPL2).disabled).toBe(false);
    expect(botao(PDF).disabled).toBe(false);
  });

  it('near-miss: sem o cliente da SHOPEE, os botões da Shopee ficam desligados', () => {
    clientes.ml = ML_CLIENT;
    clientes.shopee = null;
    renderComHost(PEDIDO_SHOPEE);
    expect(botao(ZPL2).disabled).toBe(true);
    expect(botao(PDF).disabled).toBe(true);
  });

  it('Q4-3: um tipo de fetch SEM ramo de cliente na linha fica DESLIGADO (falha fechada), mesmo com todos os clientes', () => {
    clientes.freight = { __freight: true };
    clientes.ml = ML_CLIENT;
    clientes.shopee = SHOPEE_CLIENT;
    clientes.amazon = AMAZON_CLIENT;
    renderComHost(pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.magalu }));
    // It reaches the fetch action (the caps say so)…
    expect(botao(ZPL2).disabled).toBe(true);
    expect(botao(PDF).disabled).toBe(true);
    // …and a click starts nothing.
    fireEvent.click(botao(ZPL2));
    expect(emitirMock).not.toHaveBeenCalled();
  });

  it('o Mercado Livre continua dependendo do SEU cliente (e não do da Shopee)', () => {
    clientes.ml = null;
    clientes.shopee = SHOPEE_CLIENT;
    const semMl = renderComHost(PEDIDO_ML);
    expect(botao(ZPL2).disabled).toBe(true);
    semMl.unmount();

    clientes.ml = ML_CLIENT;
    clientes.shopee = null;
    renderComHost(PEDIDO_ML);
    expect(botao(ZPL2).disabled).toBe(false);
  });

  it('um bloco de marketplace NÃO lê o tipo do int_frete, mesmo com um ref de outro tipo', () => {
    renderComHost(
      pedidoCom({
        externalOptionIntegracao: INTEGRACAO_FRETE.shopee,
        integracaoFreteOuterRef: 'documents/int_frete/if-retirada',
      }),
    );
    // The block wins (`tipoDeDespacho`): the fetch buttons, no tipo read.
    expect(botao(ZPL2)).toBeTruthy();
    expect(getDocMock).not.toHaveBeenCalled();
  });

  it('o clique despacha pelo registry com fonte bloco, o cliente da Shopee e a pergunta do host', async () => {
    clientes.ml = null;
    renderComHost(PEDIDO_SHOPEE);
    fireEvent.click(botao(ZPL2));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
    const input = emitirMock.mock.calls[0]![0] as EtiquetaProviderInput;
    expect(input.intFrete).toEqual({
      fonte: 'bloco',
      id: null,
      tipo: INTEGRACAO_FRETE.shopee,
      data: null,
    });
    expect(input.formato).toBe('zpl2');
    expect(input.pedidoId).toBe('p1');
    expect(input.deps.shopeeClient).toBe(SHOPEE_CLIENT);
    expect(input.deps.mercadoLivreClient).toBeNull();
    expect(typeof input.ui.escolherEnvio).toBe('function');
    // No int_frete document exists to read.
    expect(getDocMock).not.toHaveBeenCalled();
  });

  it('a pergunta de envio sobrevive ao HoverCard fechar e é respondida pelo mouse', async () => {
    let resposta: unknown = 'pendente';
    emitirMock.mockImplementation(async (input: EtiquetaProviderInput) => {
      resposta = await input.ui.escolherEnvio({
        pedidoRotulo: null,
        pacoteRotulo: null,
        mensagem: 'Escolha como enviar o pacote.',
        enderecos: [
          {
            id: '200001',
            rotulo: 'Rua A, 10',
            principal: true,
            horarios: [{ id: 'slot-1', rotulo: 'Amanhã 08:00–12:00', recomendado: true }],
          },
        ],
        permiteDropoff: false,
        escolhaInvalida: false,
      });
      return { status: 'printed' };
    });
    renderComHost(PEDIDO_SHOPEE);
    fireEvent.click(botao(ZPL2));
    const confirmar = await screen.findByRole('button', { name: 'Confirmar' });
    // The HoverCard closes (the row unmounts) — the dialog is the HOST's.
    fireEvent.click(screen.getByText('alternar hovercard'));
    expect(screen.queryByRole('button', { name: ZPL2 })).toBeNull();
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(resposta).toEqual({ modo: 'pickup', enderecoId: '200001', horarioId: 'slot-1' }),
    );
  });

  it('em andamento sobrevive ao remontar da linha: não há segunda execução', async () => {
    let terminar!: () => void;
    emitirMock.mockImplementation(
      () =>
        new Promise<EtiquetaOutcome>((resolve) => {
          terminar = () => resolve({ status: 'printed' });
        }),
    );
    renderComHost(PEDIDO_SHOPEE);
    fireEvent.click(botao(ZPL2));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
    expect(botao(PDF).disabled).toBe(true);

    // HoverCard closes and re-opens: a fresh row mount.
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));
    expect(botao(ZPL2).disabled).toBe(true);
    expect(botao(PDF).disabled).toBe(true);
    fireEvent.click(botao(PDF));
    expect(emitirMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      terminar();
    });
    await waitFor(() => expect(botao(PDF).disabled).toBe(false));
  });

  it('um int_frete que sumiu entre a leitura do tipo e o clique ⇒ "Integração de frete não encontrada."', async () => {
    getDocMock
      .mockResolvedValueOnce(snap('if-motoboy', { tipo: INTEGRACAO_FRETE.motoboy }))
      .mockResolvedValueOnce(snap('if-motoboy', null));
    renderComHost(pedidoCom({ integracaoFreteOuterRef: 'documents/int_frete/if-motoboy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' }));
    await waitFor(() =>
      expect(showErrorMock).toHaveBeenCalledWith({
        title: 'Etiqueta',
        message: 'Integração de frete não encontrada.',
      }),
    );
    expect(emitirMock).not.toHaveBeenCalled();
  });

  it('um int_frete que o servidor tem, mas o cache danificado esconde, não é "não encontrada"', async () => {
    servidor.existe = true;
    getDocMock
      .mockResolvedValueOnce(snap('if-motoboy', { tipo: INTEGRACAO_FRETE.motoboy }))
      .mockResolvedValueOnce(snap('if-motoboy', null));
    renderComHost(pedidoCom({ integracaoFreteOuterRef: 'documents/int_frete/if-motoboy' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' }));
    await waitFor(() =>
      expect(showErrorMock).toHaveBeenCalledWith({
        title: 'Etiqueta',
        message: expect.stringContaining('O registro existe'),
      }),
    );
    servidor.existe = false;
    expect(emitirMock).not.toHaveBeenCalled();
  });

  it('um bloco NÃO-marketplace continua lendo o tipo do documento (o rótulo genérico)', async () => {
    getDocMock.mockResolvedValue(snap('if-motoboy', { tipo: INTEGRACAO_FRETE.motoboy }));
    renderComHost(
      pedidoCom({
        externalOptionIntegracao: INTEGRACAO_FRETE.melhorEnvios,
        integracaoFreteOuterRef: 'documents/int_frete/if-motoboy',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Imprimir etiqueta (ZPL2)' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: ZPL2 })).toBeNull();
  });

  it('sem host, a linha usa e renderiza os próprios diálogos', async () => {
    emitirMock.mockImplementation(async (input: EtiquetaProviderInput) => {
      await input.ui.confirmRisk('Frete já postado.');
      return { status: 'printed' };
    });
    render(
      <Providers>
        <EtiquetaRowAction pedido={PEDIDO_SHOPEE} pedidoId="p1" />
      </Providers>,
    );
    fireEvent.click(botao(ZPL2));
    expect(await screen.findByText('Frete já postado.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(botao(ZPL2).disabled).toBe(false));
  });
});

/**
 * Amazon (step 15): the row's fetch buttons follow the Amazon client — and
 * ONLY it. Without its branch in the row the buttons fail closed to disabled
 * (Q4-3), so the enabled case below is what kills a missing branch.
 */
describe('EtiquetaRowAction — a etiqueta Amazon (step 15)', () => {
  it('★ os botões ficam LIGADOS com o cliente da Amazon, sem os do ML e da Shopee', () => {
    clientes.ml = null;
    clientes.shopee = null;
    clientes.amazon = AMAZON_CLIENT;
    renderComHost(PEDIDO_AMAZON);
    expect(botao(ZPL2).disabled).toBe(false);
    expect(botao(PDF).disabled).toBe(false);
    // The block names the tipo: no int_frete read.
    expect(getDocMock).not.toHaveBeenCalled();
  });

  it('★ near-miss: sem o cliente da AMAZON os botões ficam desligados — com os do ML e da Shopee presentes', () => {
    clientes.ml = ML_CLIENT;
    clientes.shopee = SHOPEE_CLIENT;
    clientes.amazon = null;
    renderComHost(PEDIDO_AMAZON);
    expect(botao(ZPL2).disabled).toBe(true);
    expect(botao(PDF).disabled).toBe(true);
    fireEvent.click(botao(ZPL2));
    expect(emitirMock).not.toHaveBeenCalled();
  });

  it('o clique despacha pelo registry com fonte bloco e o cliente da Amazon', async () => {
    clientes.amazon = AMAZON_CLIENT;
    renderComHost(PEDIDO_AMAZON);
    fireEvent.click(botao(PDF));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
    const input = emitirMock.mock.calls[0]![0] as EtiquetaProviderInput;
    expect(input.intFrete).toEqual({
      fonte: 'bloco',
      id: null,
      tipo: INTEGRACAO_FRETE.amazon,
      data: null,
    });
    expect(input.formato).toBe('pdf');
    expect(input.deps.amazonClient).toBe(AMAZON_CLIENT);
  });
});

/**
 * The twins of "a pergunta de envio sobrevive ao HoverCard fechar" for the
 * row's two CONFIRMS (#1523 review 2 mutation pass, R7/R8). Under a host the
 * row renders no dialog of its own (`dialogosLocais` is null), so a confirm
 * routed through the row-local instance opens on NOTHING: the click awaits an
 * invisible dialog and the row stays "em andamento" for good.
 */
describe('EtiquetaRowAction — os confirms da linha são do HOST', () => {
  it('R7: o confirm de risco (frete já postado) abre pelo host, sobrevive ao HoverCard fechar e responde', async () => {
    clientes.ml = ML_CLIENT;
    let risco: unknown = 'pendente';
    emitirMock.mockImplementation(async (input: EtiquetaProviderInput) => {
      risco = await input.ui.confirmRisk('Frete já postado.');
      return { status: 'printed' };
    });
    renderComHost(
      pedidoCom({
        externalOptionIntegracao: INTEGRACAO_FRETE.mercadoLivre,
        estado: ESTADO_FRETE.postado,
      }),
    );
    fireEvent.click(botao(ZPL2));
    expect(await screen.findByText('Frete já postado.')).toBeTruthy();
    // The HoverCard closes (the row unmounts) — the confirm is the HOST's.
    fireEvent.click(screen.getByText('alternar hovercard'));
    expect(screen.queryByRole('button', { name: ZPL2 })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(risco).toBe(true));
  });

  it('R8: o confirm de direção (frete reverso numa saída) abre pelo host, sobrevive ao HoverCard fechar, e só então despacha', async () => {
    renderComHost(
      pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.shopee, ehReverso: true }),
    );
    fireEvent.click(botao(ZPL2));
    expect(await screen.findByText(/Este pedido é uma Saída/)).toBeTruthy();
    // Asked BEFORE the registry is reached.
    expect(emitirMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('alternar hovercard'));
    expect(screen.queryByRole('button', { name: ZPL2 })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
  });

  it('R8 near-miss: Cancelar no confirm de direção não despacha nada e libera a linha', async () => {
    renderComHost(
      pedidoCom({ externalOptionIntegracao: INTEGRACAO_FRETE.shopee, ehReverso: true }),
    );
    fireEvent.click(botao(ZPL2));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(botao(ZPL2).disabled).toBe(false));
    expect(emitirMock).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/*                      Loja Integrada (master plan step 15)                   */
/* -------------------------------------------------------------------------- */

const ID_LI = createHash('sha256').update('lojaIntegradaCONTA1-165').digest('hex');
const IDENTIDADE_LI = { numero: '165', integracaoPedidoOuterRef: 'documents/integracao/CONTA1' };
const LI_CLIENT_SEM_CHAMADA = lojaIntegradaClientFalso();

function respostaLi(veredito: 'pago' | 'nao-pago'): RespostaConferenciaPagamentoLi {
  return {
    aplicavel: true,
    fonte: 'loja',
    veredito,
    codigo: veredito === 'pago' ? 'pedido_pago' : 'pagamento_em_disputa',
    motivoContestacao: veredito === 'pago' ? null : 'disputa',
    conferidoEmMs: 0,
    correlationId: null,
  };
}

/** Answers each `int_frete` read by the doc id the ref names. */
function docsPorId(docs: Record<string, Record<string, unknown>>) {
  getDocMock.mockImplementation(async (ref: { id: string }) => snap(ref.id, docs[ref.id] ?? null));
}

describe('EtiquetaRowAction — Melhor Envio purchase', () => {
  const pedido = pedidoCom({
    integracaoFreteOuterRef: 'documents/int_frete/if-me',
    externalOptionId: '1',
    estado: ESTADO_FRETE.postado,
  });
  const comprar = vi.fn();
  const conta = vi.fn();
  const nome = 'Comprar etiqueta';

  beforeEach(() => {
    docsPorId({ 'if-me': { tipo: INTEGRACAO_FRETE.melhorEnvios } });
    conta.mockResolvedValue({ balance: { balance: 500 } });
    comprar.mockResolvedValue({ printUrl: 'https://example.com/label', tracking: 'ME123' });
    clientes.freight = { conta, comprar };
  });

  it('keeps the purchase and print controls usable when the mouse leaves the dropdown', async () => {
    const abrir = vi.spyOn(window, 'open').mockReturnValue(null);
    render(
      <Providers>
        <EtiquetaAcaoHost>
          <HoverCard>
            <HoverCard.Target>
              <button>Frete</button>
            </HoverCard.Target>
            <HoverCard.Dropdown>
              <EtiquetaRowAction pedido={pedido} pedidoId="p1" />
            </HoverCard.Dropdown>
          </HoverCard>
        </EtiquetaAcaoHost>
      </Providers>,
    );
    const badge = botao('Frete');
    fireEvent.mouseEnter(badge);
    const card = await screen.findByRole('dialog', { name: 'Frete' });
    fireEvent.mouseLeave(badge);
    fireEvent.mouseEnter(card);
    const acao = await screen.findByRole('button', { name: nome });
    expect(resolveEtiquetaCartInput).not.toHaveBeenCalled();
    fireEvent.click(acao);
    const modal = await screen.findByRole('dialog', { name: nome });
    fireEvent.mouseLeave(card);
    await waitFor(() => expect(card.isConnected).toBe(false));
    expect(modal.isConnected).toBe(true);
    expect(conta).toHaveBeenCalledWith('if-me');
    expect(resolveEtiquetaCartInput).toHaveBeenCalledWith(firestoreDb, pedido, 'p1');

    const confirmar = within(modal).getByRole('button', { name: nome });
    expect(confirmar).toHaveProperty('disabled', true);
    fireEvent.click(within(modal).getByLabelText('Estou ciente do risco'));
    await waitFor(() => expect(confirmar).toHaveProperty('disabled', false));
    fireEvent.click(confirmar);
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir etiqueta' }));
    expect(comprar).toHaveBeenCalledTimes(1);
    expect(comprar).toHaveBeenCalledWith('if-me', 'p1', { service: 1 }, null);
    expect(abrir).toHaveBeenCalledWith(
      'https://example.com/label',
      '_blank',
      'noopener,noreferrer',
    );
    fireEvent.click(botao('Fechar'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('guards the remounted row until cancellation and reopens with a fresh acknowledgement', async () => {
    renderComHost(pedido);
    fireEvent.click(await screen.findByRole('button', { name: nome }));
    const modal = await screen.findByRole('dialog', { name: nome });
    fireEvent.click(within(modal).getByLabelText('Estou ciente do risco'));
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));
    await waitFor(() => {
      const rowButton = screen
        .getAllByRole('button', { name: nome })
        .find((el) => !modal.contains(el));
      expect(rowButton).toHaveProperty('disabled', true);
    });
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(botao(nome).disabled).toBe(false));
    fireEvent.click(botao(nome));
    const reaberto = await screen.findByRole('dialog', { name: nome });
    expect(within(reaberto).getByLabelText('Estou ciente do risco')).toHaveProperty(
      'checked',
      false,
    );
    expect(comprar).not.toHaveBeenCalled();
  });
});

describe('EtiquetaRowAction — buying over the label the pedido holds', () => {
  const NOVA = 'Comprar nova etiqueta…';
  const comEtiqueta = (extra: Record<string, unknown> = {}) =>
    pedidoCom({
      integracaoFreteOuterRef: 'documents/int_frete/if-me',
      externalOptionId: '1',
      printLabelId: 'old-label',
      estado: ESTADO_FRETE.cancelado,
      ...extra,
    });
  const situacaoEtiqueta = vi.fn();

  beforeEach(() => {
    docsPorId({
      'if-me': { tipo: INTEGRACAO_FRETE.melhorEnvios },
      'if-moto': { tipo: INTEGRACAO_FRETE.motoboy },
    });
    situacaoEtiqueta.mockResolvedValue({
      printLabelId: 'old-label',
      situacao: 'cancelada',
      tracking: 'OLD1BR',
      impedimento: null,
    });
    clientes.freight = {
      situacaoEtiqueta,
      conta: vi.fn().mockResolvedValue({ balance: { balance: 500 } }),
    };
  });

  it('⭐ a cancelled freight offers it FIRST, and it opens the window that asks about the label', async () => {
    renderComHost(comEtiqueta(), 'p1');
    const nova = await screen.findByRole('button', { name: NOVA });
    const nomes = screen.getAllByRole('button').map((b) => b.textContent);
    expect(nomes.indexOf(NOVA)).toBeLessThan(nomes.indexOf('Imprimir etiqueta'));
    // Hovering a row asks Melhor Envio nothing.
    expect(situacaoEtiqueta).not.toHaveBeenCalled();
    fireEvent.click(nova);
    const modal = await screen.findByRole('dialog', { name: 'Comprar nova etiqueta' });
    expect(await within(modal).findByText('Etiqueta atual cancelada')).toBeDefined();
    expect(situacaoEtiqueta).toHaveBeenCalledWith('p1');
  });

  it('goods still here: offered after the print, which stays the first button', async () => {
    renderComHost(comEtiqueta({ estado: ESTADO_FRETE.aguardandoPostagem }));
    await screen.findByRole('button', { name: NOVA });
    const nomes = screen.getAllByRole('button').map((b) => b.textContent);
    expect(nomes.indexOf('Imprimir etiqueta')).toBeLessThan(nomes.indexOf(NOVA));
  });

  it.each<[string, Pedido]>([
    ['goods out', comEtiqueta({ estado: ESTADO_FRETE.postado })],
    ['a cancelled pedido', { ...comEtiqueta(), estado: ESTADO_PEDIDO.cancelado }],
    ['no freight service to buy', comEtiqueta({ externalOptionId: null })],
  ])('NEAR-MISS: %s — print and track only', async (_r, pedido) => {
    renderComHost(pedido);
    await screen.findByRole('button', { name: 'Imprimir etiqueta' });
    expect(screen.queryByRole('button', { name: NOVA })).toBeNull();
  });

  it('NEAR-MISS: a carrier with nothing to buy never offers it', async () => {
    renderComHost(comEtiqueta({ integracaoFreteOuterRef: 'documents/int_frete/if-moto' }));
    await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' });
    expect(screen.queryByRole('button', { name: NOVA })).toBeNull();
  });
});

describe('EtiquetaRowAction — the routed freight the host keeps across HoverCard remounts', () => {
  const PEDIDO_NO_DOC_LI = pedidoCom({
    integracaoFreteOuterRef: 'documents/int_frete/li-doc',
    estado: ESTADO_FRETE.iniciado,
  });

  beforeEach(() => {
    docsPorId({
      'li-doc': { tipo: INTEGRACAO_FRETE.lojaIntegrada },
      'if-motoboy': { tipo: INTEGRACAO_FRETE.motoboy },
      'if-me': { tipo: INTEGRACAO_FRETE.melhorEnvios },
    });
    rotaParaRegistrar.registro = {
      refAnterior: 'documents/int_frete/li-doc',
      rota: {
        integracaoFreteOuterRef: 'documents/int_frete/if-motoboy',
        externalOptionId: null,
        integracaoTargetOuterRef: null,
        estado: null,
      },
    };
  });

  it('⚠️ NEAR-MISS: once the LIST catches up, its newer copy wins — a label bought after routing shows the reprint, never the buy again', async () => {
    rotaParaRegistrar.registro = {
      refAnterior: 'documents/int_frete/li-doc',
      rota: {
        integracaoFreteOuterRef: 'documents/int_frete/if-me',
        externalOptionId: '1',
        integracaoTargetOuterRef: null,
        estado: null,
      },
    };
    const view = renderComHost(PEDIDO_NO_DOC_LI);
    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();

    fireEvent.click(screen.getByText('registrar rota'));
    expect(await screen.findByRole('button', { name: 'Comprar etiqueta' })).toBeTruthy();

    // The live list delivers the pedido as the buy left it: routed, with a label.
    const comprado = pedidoCom({
      integracaoFreteOuterRef: 'documents/int_frete/if-me',
      externalOptionId: '1',
      printLabelId: 'lbl-1',
      estado: ESTADO_FRETE.iniciado,
    });
    view.rerender(
      <Providers>
        <PaginaComHost pedido={comprado} />
      </Providers>,
    );

    expect(await screen.findByRole('button', { name: 'Imprimir etiqueta' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Comprar etiqueta' })).toBeNull();
  });

  it("⭐ after the HoverCard remounts, the row reads the host's routed freight — its target's action, and the registry gets THAT freight", async () => {
    renderComHost(PEDIDO_NO_DOC_LI);
    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();

    fireEvent.click(screen.getByText('registrar rota'));
    // The HoverCard closes and re-opens: a fresh row mount.
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' }));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
    const input = emitirMock.mock.calls[0]![0] as EtiquetaProviderInput;
    expect(input.frete.integracaoFreteOuterRef).toBe('documents/int_frete/if-motoboy');
    expect(input.pedido.freteInicial).toBe(input.frete);
    expect(input.intFrete).toMatchObject({ fonte: 'doc', id: 'if-motoboy' });
  });

  it('⚠️ NEAR-MISS: with nothing registered, the remounted row keeps the list freight', async () => {
    renderComHost(PEDIDO_NO_DOC_LI);
    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();

    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));

    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Imprimir etiqueta (PDF)' })).toBeNull();
  });

  it('a route registered for ANOTHER pedido does not leak into this row', async () => {
    render(
      <Providers>
        <EtiquetaAcaoHost>
          <RegistrarRota pedidoId="outro" />
          <EtiquetaRowAction pedido={PEDIDO_NO_DOC_LI} pedidoId="p1" />
        </EtiquetaAcaoHost>
      </Providers>,
    );
    fireEvent.click(screen.getByText('registrar rota'));

    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();
  });
});

describe('EtiquetaRowAction — the paid re-check before a print', () => {
  const PEDIDO_ME_LI = {
    ...pedidoCom({
      integracaoFreteOuterRef: 'documents/int_frete/if-me',
      printLabelId: 'lbl-1',
      estado: ESTADO_FRETE.aguardandoPostagem,
    }),
    ...IDENTIDADE_LI,
  } as Pedido;

  function cenario(veredito: 'pago' | 'nao-pago') {
    const conferirPagamento = vi.fn(async () => respostaLi(veredito));
    clientes.li = lojaIntegradaClientFalso({ conferirPagamento });
    const imprimir = vi.fn(async () => ({ url: 'https://me/label.pdf' }));
    clientes.freight = { imprimir, rastrear: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(null);
    docsPorId({ 'if-me': { tipo: INTEGRACAO_FRETE.melhorEnvios } });
    return { conferirPagamento, imprimir };
  }

  it('⭐ the Melhor Envio REPRINT with `nao-pago`: Continuar stays off until "Estou ciente do risco", then prints', async () => {
    const s = cenario('nao-pago');
    renderComHost(PEDIDO_ME_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta' }));
    expect(
      await screen.findByText('Pedido 165 — Pagamento não confirmado na Loja Integrada'),
    ).toBeTruthy();
    const continuar = screen.getByRole<HTMLButtonElement>('button', { name: 'Continuar' });
    expect(continuar.disabled).toBe(true);
    expect(s.imprimir).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Estou ciente do risco' }));
    expect(continuar.disabled).toBe(false);
    fireEvent.click(continuar);

    await waitFor(() => expect(s.imprimir).toHaveBeenCalledWith('if-me', 'lbl-1'));
    expect(s.conferirPagamento).toHaveBeenCalledWith(ID_LI, undefined);
  });

  it('⚠️ NEAR-MISS: Cancelar on the warning prints nothing and frees the row', async () => {
    const s = cenario('nao-pago');
    renderComHost(PEDIDO_ME_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(botao('Imprimir etiqueta').disabled).toBe(false));
    expect(s.imprimir).not.toHaveBeenCalled();
  });

  it('`pago` prints with no dialog', async () => {
    const s = cenario('pago');
    renderComHost(PEDIDO_ME_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta' }));

    await waitFor(() => expect(s.imprimir).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Pagamento não confirmado na Loja Integrada/)).toBeNull();
  });

  it('a pedido that is not an imported order (another id) never calls the backend', async () => {
    const s = cenario('nao-pago');
    renderComHost(PEDIDO_ME_LI, 'p1');

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta' }));

    await waitFor(() => expect(s.imprimir).toHaveBeenCalledTimes(1));
    expect(s.conferirPagamento).not.toHaveBeenCalled();
  });

  it('Rastrear never runs the check', async () => {
    const s = cenario('nao-pago');
    const rastrear = vi.fn(async () => ({ tracking: {} }));
    clientes.freight = { imprimir: s.imprimir, rastrear };
    renderComHost(PEDIDO_ME_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: 'Rastrear' }));

    await waitFor(() => expect(rastrear).toHaveBeenCalledTimes(1));
    expect(s.conferirPagamento).not.toHaveBeenCalled();
  });

  it("the registry path gets the row's Loja Integrada client and a `confirmarCiente` with the required tick", async () => {
    clientes.li = LI_CLIENT_SEM_CHAMADA;
    docsPorId({ 'if-motoboy': { tipo: INTEGRACAO_FRETE.motoboy } });
    let resposta: unknown = 'pendente';
    emitirMock.mockImplementation(async (input: EtiquetaProviderInput) => {
      resposta = await input.ui.confirmarCiente({ titulo: 'Risco', mensagem: 'Aviso de risco.' });
      return { status: 'printed' };
    });
    renderComHost(pedidoCom({ integracaoFreteOuterRef: 'documents/int_frete/if-motoboy' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' }));
    const continuar = await screen.findByRole<HTMLButtonElement>('button', { name: 'Continuar' });
    expect(continuar.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Estou ciente do risco' }));
    fireEvent.click(continuar);

    await waitFor(() => expect(resposta).toBe(true));
    const input = emitirMock.mock.calls[0]![0] as EtiquetaProviderInput;
    expect(input.deps.lojaIntegradaClient).toBe(LI_CLIENT_SEM_CHAMADA);
  });
});

describe("EtiquetaRowAction — a pedido still on its Loja Integrada doc ('rotear', step 15)", () => {
  const REF_DOC_LI = 'documents/int_frete/li-doc';
  const PEDIDO_NO_DOC_LI = {
    ...pedidoCom({
      integracaoFreteOuterRef: REF_DOC_LI,
      externalOptionData: { id: 1001, code: 'A' },
      estado: ESTADO_FRETE.iniciado,
    }),
    numero: '165',
  } as Pedido;

  function roteado(
    tipo: 'roteado' | 'ja-roteado',
    alvoId: string,
    alvoTipo: TipoAlvoMapaFreteLi,
    rota: Partial<RotaRegistrada['rota']> = {},
  ): RespostaRotaEtiquetaLi {
    return {
      tipo,
      alvo: { id: alvoId, tipo: alvoTipo, nome: `Alvo ${alvoId}` },
      rota: {
        integracaoFreteOuterRef: `documents/int_frete/${alvoId}`,
        externalOptionId: null,
        integracaoTargetOuterRef: null,
        estado: null,
        ...rota,
      },
    };
  }

  beforeEach(() => {
    docsPorId({
      'li-doc': { tipo: INTEGRACAO_FRETE.lojaIntegrada },
      'if-motoboy': { tipo: INTEGRACAO_FRETE.motoboy },
      'if-me': { tipo: INTEGRACAO_FRETE.melhorEnvios },
    });
    alvosLi.current = [
      alvoFreteLiDoDoc('if-motoboy', {
        tipo: INTEGRACAO_FRETE.motoboy,
        nome: 'Motoboy Centro',
        ativo: true,
      }),
      alvoFreteLiDoDoc('if-me', {
        tipo: INTEGRACAO_FRETE.melhorEnvios,
        nome: 'Melhor Envio',
        ativo: true,
      }),
    ];
  });

  it('offers the two routing buttons — and no label action — while the pedido names the Loja Integrada doc', async () => {
    clientes.li = lojaIntegradaClientFalso();
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    expect(await screen.findByRole('button', { name: DEFINIR })).toBeTruthy();
    expect(botao(ESCOLHER)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Imprimir etiqueta (PDF)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comprar etiqueta' })).toBeNull();
    expect(screen.queryByText(/ainda não suportada/)).toBeNull();
  });

  it('⭐ "Definir transportadora" routes once with NO escolha, toasts the target, and the remounted row prints through it', async () => {
    const rotearEtiqueta = vi.fn(async () =>
      roteado('roteado', 'if-motoboy', INTEGRACAO_FRETE.motoboy),
    );
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    await waitFor(() =>
      expect(showCopyableMock).toHaveBeenCalledWith({
        title: 'Transportadora',
        message: 'Transportadora definida: Alvo if-motoboy (Motoboy).',
        color: 'green',
      }),
    );
    expect(rotearEtiqueta).toHaveBeenCalledExactlyOnceWith(ID_LI, { escolha: null });
    // It routes only: no label is printed or bought from the same click.
    expect(emitirMock).not.toHaveBeenCalled();
    // The picker was never asked.
    expect(preverMock).not.toHaveBeenCalled();

    // The HoverCard closes and re-opens — the list copy is still the stale one.
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(await screen.findByRole('button', { name: 'Imprimir etiqueta (PDF)' }));
    await waitFor(() => expect(emitirMock).toHaveBeenCalledTimes(1));
    const input = emitirMock.mock.calls[0]![0] as EtiquetaProviderInput;
    expect(input.frete.integracaoFreteOuterRef).toBe('documents/int_frete/if-motoboy');
    expect(input.intFrete).toMatchObject({ fonte: 'doc', id: 'if-motoboy' });
  });

  it('`ja-roteado` (another tab routed it first) registers the route the same way', async () => {
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: async () =>
        roteado('ja-roteado', 'if-me', INTEGRACAO_FRETE.melhorEnvios, { externalOptionId: '1' }),
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    // Routed to Melhor Envio with a service: the next action is the BUY, as a
    // deliberate click of its own.
    expect(await screen.findByRole('button', { name: 'Comprar etiqueta' })).toBeTruthy();
  });

  it('⚠️ NEAR-MISS: `ja-roteado` with no stored option asks for a QUOTE — the list’s option came with the Loja Integrada doc, never the target', async () => {
    // The stale list copy still names the Loja Integrada doc and carries an
    // option from before the pedido was re-pointed; the route found it routed
    // to Melhor Envio with none. Buying that option would buy a service nobody
    // chose for this target.
    const comOpcaoAntiga = {
      ...PEDIDO_NO_DOC_LI,
      freteInicial: { ...PEDIDO_NO_DOC_LI.freteInicial, externalOptionId: '3' },
    } as Pedido;
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: async () => roteado('ja-roteado', 'if-me', INTEGRACAO_FRETE.melhorEnvios),
    });
    renderComHost(comOpcaoAntiga, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    expect(
      await screen.findByText('Cote e selecione um frete no pedido para comprar a etiqueta.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Comprar etiqueta' })).toBeNull();
  });

  it('routed to a pickup target, the remounted row says the checkout prints its label — never "ainda não suportada"', async () => {
    docsPorId({
      'li-doc': { tipo: INTEGRACAO_FRETE.lojaIntegrada },
      'if-retirada': { tipo: INTEGRACAO_FRETE.retiradaNaLoja },
    });
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: async () =>
        roteado('roteado', 'if-retirada', INTEGRACAO_FRETE.retiradaNaLoja),
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));
    await waitFor(() =>
      expect(showCopyableMock).toHaveBeenCalledWith({
        title: 'Transportadora',
        message:
          'Transportadora definida: Alvo if-retirada (Retirar na Loja). A etiqueta é impressa no checkout.',
        color: 'green',
      }),
    );

    // The HoverCard closes and re-opens over the still-stale list copy.
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(screen.getByText('alternar hovercard'));
    expect(await screen.findByText('A etiqueta deste frete é impressa no checkout.')).toBeTruthy();
    expect(screen.queryByText(/ainda não suportada/)).toBeNull();
  });

  it('⚠️ NEAR-MISS: a marketplace with no label flow still says "ainda não suportada"', async () => {
    // Magalu with its REAL caps (this file otherwise fakes it as fetchable).
    capsFalsas.magaluBuscaEtiqueta = false;
    docsPorId({ 'if-magalu': { tipo: INTEGRACAO_FRETE.magalu } });
    renderComHost(pedidoCom({ integracaoFreteOuterRef: 'documents/int_frete/if-magalu' }));

    expect(
      await screen.findByText('Emissão de etiqueta para esta transportadora ainda não suportada.'),
    ).toBeTruthy();
    expect(screen.queryByText('A etiqueta deste frete é impressa no checkout.')).toBeNull();
  });

  it('⚠️ NEAR-MISS: a refusal shows its motivo copy and registers NOTHING — the row still offers the routing', async () => {
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: async () => ({
        tipo: 'recusado',
        motivo: MOTIVO_ROTA_ETIQUETA_LI.semMapeamento,
      }),
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    await waitFor(() =>
      expect(showCopyableMock).toHaveBeenCalledWith({
        title: 'Transportadora',
        message: MENSAGEM_MOTIVO_ROTA_ETIQUETA_LI[MOTIVO_ROTA_ETIQUETA_LI.semMapeamento],
        color: 'yellow',
      }),
    );
    await waitFor(() => expect(botao(DEFINIR).disabled).toBe(false));
    expect(screen.queryByRole('button', { name: 'Imprimir etiqueta (PDF)' })).toBeNull();
  });

  it('a 403 shows the permission copy, never the raw message', async () => {
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: async () => {
        throw new LojaIntegradaClientHttpError('Forbidden: missing frete.write', 403, 'FORBIDDEN');
      },
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    await waitFor(() =>
      expect(showErrorMock).toHaveBeenCalledWith({
        title: 'Transportadora',
        message: 'Você não tem permissão para definir a transportadora deste pedido.',
      }),
    );
    expect(JSON.stringify(showErrorMock.mock.calls)).not.toContain('frete.write');
  });

  it('FAIL CLOSED: with no Loja Integrada client both buttons are disabled and a click routes nothing', async () => {
    clientes.li = null;
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    const definir = await screen.findByRole<HTMLButtonElement>('button', { name: DEFINIR });
    expect(definir.disabled).toBe(true);
    expect(botao(ESCOLHER).disabled).toBe(true);
    fireEvent.click(definir);
    fireEvent.click(botao(ESCOLHER));
    expect(showCopyableMock).not.toHaveBeenCalled();
    expect(showErrorMock).not.toHaveBeenCalled();
    expect(preverMock).not.toHaveBeenCalled();
  });

  it('⭐ "Escolher transportadora…" asks the HOST picker (preselecting the preview’s target), then routes WITH the choice', async () => {
    const rotearEtiqueta = vi.fn(async () =>
      roteado('roteado', 'if-me', INTEGRACAO_FRETE.melhorEnvios, {
        externalOptionId: '1',
        integracaoTargetOuterRef: 'documents/int_frete/if-me',
      }),
    );
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta });
    preverMock.mockResolvedValue({
      tipo: 'rota',
      alvoId: 'if-motoboy',
      tipoAlvo: INTEGRACAO_FRETE.motoboy,
      externalOptionId: null,
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: ESCOLHER }));
    const dialogo = await screen.findByRole('dialog', {
      name: 'Pedido 165 — Escolher transportadora',
    });
    // The preview read THIS pedido, and its target is preselected.
    expect(preverMock).toHaveBeenCalledTimes(1);
    expect(preverMock.mock.calls[0]![1]).toMatchObject({
      freteInicial: { integracaoFreteOuterRef: REF_DOC_LI },
    });
    const campo = () =>
      within(dialogo).getByRole('combobox', { name: 'Transportadora' }) as HTMLInputElement;
    expect(campo().value).toBe('Motoboy Centro (Motoboy)');
    // Nothing is routed while the question is open.
    expect(rotearEtiqueta).not.toHaveBeenCalled();

    // The HoverCard closes: the picker is the HOST's, so it stays.
    fireEvent.click(screen.getByText('alternar hovercard'));
    fireEvent.click(campo());
    fireEvent.click(
      await within(dialogo).findByRole('option', { name: 'Melhor Envio (Melhor Envios)' }),
    );
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Confirmar' }));

    await waitFor(() =>
      expect(rotearEtiqueta).toHaveBeenCalledExactlyOnceWith(ID_LI, { escolha: 'if-me' }),
    );
    await waitFor(() =>
      expect(showCopyableMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Transportadora', color: 'green' }),
      ),
    );
  });

  it('⚠️ NEAR-MISS: Cancelar on the picker routes NOTHING and frees the row', async () => {
    const rotearEtiqueta = vi.fn();
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: ESCOLHER }));
    const dialogo = await screen.findByRole('dialog', {
      name: 'Pedido 165 — Escolher transportadora',
    });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(botao(ESCOLHER).disabled).toBe(false));
    expect(rotearEtiqueta).not.toHaveBeenCalled();
    expect(showCopyableMock).not.toHaveBeenCalled();
  });

  it('while the targets load, "Escolher transportadora…" waits — "Definir transportadora" does not need them', async () => {
    clientes.li = lojaIntegradaClientFalso();
    alvosLi.carregando = true;
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    expect((await screen.findByRole<HTMLButtonElement>('button', { name: DEFINIR })).disabled).toBe(
      false,
    );
    expect(botao(ESCOLHER).disabled).toBe(true);
  });

  it('⚠️ a targets read that FAILED disables the picker and says so — never "Nenhuma transportadora ativa"', async () => {
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta: vi.fn() });
    alvosLi.erro = new FirebaseError('permission-denied', 'sem acesso');
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    expect((await screen.findByRole<HTMLButtonElement>('button', { name: DEFINIR })).disabled).toBe(
      false,
    );
    expect(botao(ESCOLHER).disabled).toBe(true);
    expect(
      screen.getByText(
        'Não foi possível carregar as transportadoras. Recarregue a página para escolher uma.',
      ),
    ).toBeTruthy();
    fireEvent.click(botao(ESCOLHER));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/Nenhuma transportadora ativa/)).toBeNull();
  });

  it('NEAR-MISS: with the targets read, no failure copy is shown', async () => {
    clientes.li = lojaIntegradaClientFalso();
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    expect(await screen.findByRole('button', { name: ESCOLHER })).toBeTruthy();
    expect(screen.queryByText(/Não foi possível carregar as transportadoras/)).toBeNull();
  });

  it('the spinner sits on the button the operator pressed: "Escolher transportadora…"', async () => {
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta: vi.fn() });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: ESCOLHER }));
    await screen.findByRole('dialog', { name: 'Pedido 165 — Escolher transportadora' });

    const pelo = (nome: string) => screen.getByText(nome).closest('button')!;
    expect(pelo(ESCOLHER).getAttribute('data-loading')).toBe('true');
    expect(pelo(DEFINIR).getAttribute('data-loading')).toBeNull();
    expect(pelo(DEFINIR).disabled).toBe(true);
  });

  it('NEAR-MISS: "Definir transportadora" spins itself, not the picker button', async () => {
    let responder: (r: RespostaRotaEtiquetaLi) => void = () => undefined;
    clientes.li = lojaIntegradaClientFalso({
      rotearEtiqueta: () =>
        new Promise<RespostaRotaEtiquetaLi>((resolve) => {
          responder = resolve;
        }),
    });
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: DEFINIR }));

    const pelo = (nome: string) => screen.getByText(nome).closest('button')!;
    await waitFor(() => expect(pelo(DEFINIR).getAttribute('data-loading')).toBe('true'));
    expect(pelo(ESCOLHER).getAttribute('data-loading')).toBeNull();
    expect(pelo(ESCOLHER).disabled).toBe(true);
    await act(async () => {
      responder({ tipo: 'recusado', motivo: MOTIVO_ROTA_ETIQUETA_LI.semMapeamento });
    });
  });

  it('a preview that cannot read Firestore preselects nothing — the picker still opens', async () => {
    clientes.li = lojaIntegradaClientFalso({ rotearEtiqueta: vi.fn() });
    preverMock.mockRejectedValue(new FirebaseError('permission-denied', 'sem acesso'));
    renderComHost(PEDIDO_NO_DOC_LI, ID_LI);

    fireEvent.click(await screen.findByRole('button', { name: ESCOLHER }));
    const dialogo = await screen.findByRole('dialog', {
      name: 'Pedido 165 — Escolher transportadora',
    });
    expect(
      (within(dialogo).getByRole('combobox', { name: 'Transportadora' }) as HTMLInputElement).value,
    ).toBe('');
  });
});
