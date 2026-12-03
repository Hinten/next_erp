/**
 * `ReenviarNfeAmazonAction` — the pedido edit screen's NF-e re-drive: where it
 * renders (the outer gate and permission), why it is disabled, the confirm
 * modal, the click (the in-flight guard, the click-time re-read, the mark
 * written BEFORE the request), the two holds and their timer, every outcome
 * class, and another tab of the same browser.
 *
 * Only the I/O edges are replaced: `usePermission`, `useAmazonClient` (an
 * `amazonClientFalso`, so a call the button should not make rejects naming
 * itself), the latest-NF-e snapshot (a tiny external store, so an emission
 * re-renders the button as a live listener would), the Firestore singleton
 * (an offline test db, only to build the query) and the two notification
 * entries. The rules, the store, the error classes and the copy are the REAL
 * ones; the operator copy asserted here is TRANSCRIBED, never read off the
 * module under test. The ids are obviously fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError, initializeApp } from 'firebase/app';
import { getFirestore, queryEqual, type FirestoreError, type Query } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_NFE_AMAZON,
  ESTADO_FRETE,
  ESTADO_NFE,
  INTEGRACAO_FRETE,
  freteDoPedidoSchema,
  type EstadoFrete,
  type EstadoNFe,
  type IntegracaoFrete,
  type RespostaEnvioNfeAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import {
  AmazonBackendError,
  AmazonTempoEsgotadoError,
  MENSAGENS_CODIGO_ERRO_AMAZON,
} from '@/lib/amazon/erros';
import {
  CHAVE_REENVIO_NFE_AMAZON,
  ESPERA_REENVIO_NFE_AMAZON_MS,
  JANELA_REENVIO_NFE_AMAZON_MS,
  __resetReenvioNfeAmazonMemoria,
} from '@/lib/amazon/reenvioNfe';
import { nfeCollection } from '@/lib/data/nfeCollection';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

import {
  ReenviarNfeAmazonAction,
  type PedidoReenviarNfeAmazonAction,
} from './ReenviarNfeAmazonAction';

/** One row of the latest-NF-e snapshot: only what the hold reads. */
interface LinhaNfe {
  readonly id: string;
  readonly path: string;
  readonly data: { readonly estado: EstadoNFe; readonly data_autorizacao: number | null };
}

/** What the stubbed `useSnapshot` answers — the real hook's state shape. */
interface SnapshotNfe {
  readonly data: readonly LinhaNfe[] | undefined;
  readonly loading: boolean;
  readonly error: FirestoreError | undefined;
  /** The latest emission's metadata; absent = no Firestore metadata. */
  readonly fromCache?: boolean;
}

const h = vi.hoisted(() => ({
  permissao: { allowed: true, loading: false },
  /** The bit the action asked `usePermission` about. */
  bit: null as bigint | null,
  client: null as AmazonClient | null,
  /** How many renders read the client — 0 when the outer gate hid the button. */
  leiturasDoClient: 0,
  nfe: { data: [], loading: false, error: undefined } as SnapshotNfe,
  ouvintesNfe: new Set<() => void>(),
  /** Every query `useSnapshot` was handed, in render order. */
  consultas: [] as unknown[],
  copiavel: vi.fn(),
  erro: vi.fn(),
}));

vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: (bit: bigint) => {
    h.bit = bit;
    return h.permissao;
  },
}));
vi.mock('@/lib/amazon/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => {
    h.leiturasDoClient += 1;
    return h.client;
  },
}));
vi.mock('@delfrance/data/hooks', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react');
  const assinar = (ouvinte: () => void) => {
    h.ouvintesNfe.add(ouvinte);
    return () => {
      h.ouvintesNfe.delete(ouvinte);
    };
  };
  return {
    ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
    useSnapshot: (q: unknown) => {
      h.consultas.push(q);
      return useSyncExternalStore(assinar, () => h.nfe);
    },
  };
});
vi.mock('@/lib/firebase/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/firebase/client')>()),
  getFirebaseFirestore: () => db,
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showCopyableNotification: (n: unknown) => h.copiavel(n),
  showErrorNotification: (n: unknown) => h.erro(n),
}));

const db = getFirestore(
  initializeApp({ projectId: 'demo-reenvio-nfe-acao' }, 'reenvio-nfe-acao'),
  'default',
);

const PEDIDO = 'pedido-falso-1';
const T0 = Date.UTC(2026, 11, 3, 13, 0, 0);

/* ----------------------------- transcribed copy ---------------------------- */

const ROTULO = 'Reenviar NF-e à Amazon';
const TITULO = 'Reenvio da NF-e à Amazon';
const AGUARDE =
  'Não reenvie agora: o reenvio pode ter sido enfileirado. Aguarde o botão de reenvio voltar ' +
  '(o horário aparece nele) e confira o aviso de envio de NF-e do pedido; se nada mudar, ' +
  'reenvie uma vez.';
const PARAGRAFO_1 =
  'O ERP envia a NF-e autorizada à Amazon automaticamente. Use o reenvio quando o aviso de ' +
  'envio de NF-e deste pedido pedir, ou depois de corrigir o que impediu o envio.';
const PARAGRAFO_2 =
  'Reenvie uma vez e aguarde. Nos 5 minutos seguintes à autorização da NF-e o ERP já está ' +
  'enviando a nota, e depois de um reenvio o botão fica bloqueado neste navegador por cerca de ' +
  '11 minutos: um segundo envio nesses intervalos pode mandar a mesma NF-e duas vezes à Amazon.';
const ENFILEIRADO =
  'Reenvio enfileirado — a NF-e ainda não foi enviada. O ERP consulta a Amazon e envia a nota ' +
  'se ela ainda não tiver sido aceita. Em alguns minutos o aviso de envio de NF-e do pedido é ' +
  'atualizado, ou resolvido se a Amazon aceitar a nota; se nada mudar, confira o pedido na ' +
  'Seller Central. O reenvio fica bloqueado neste navegador por cerca de 11 minutos.';
const BLOQUEADA = 'Emissão de NF-e bloqueada para este pedido';
const CARREGANDO = 'Carregando a NF-e do pedido…';
const SEM_CLIENT =
  'O backend da Amazon não está disponível nesta sessão (faça login de novo ou avise o suporte).';
const FALHOU = `Não foi possível confirmar o reenvio da NF-e. ${AGUARDE}`;

/** The click hold's tooltip (and wait notice) for a click at `em`. */
function textoClique(em: number): string {
  return (
    `Reenvio pedido em ${formatarInstanteJob(em)}. O botão volta em ` +
    `${formatarInstanteJob(em + 660_000)}: um segundo reenvio antes disso pode enviar a mesma ` +
    'NF-e duas vezes à Amazon.'
  );
}

/** The authorization hold's tooltip (and wait notice) for a note approved at `aut`. */
function textoAutorizacao(aut: number): string {
  return (
    `NF-e autorizada em ${formatarInstanteJob(aut)}: o ERP já está enviando a nota à Amazon. ` +
    `O reenvio volta em ${formatarInstanteJob(aut + 300_000)}.`
  );
}

/* --------------------------------- fixtures -------------------------------- */

function pedido(
  over: {
    readonly estado?: EstadoFrete;
    readonly ehSaida?: boolean;
    readonly integracao?: IntegracaoFrete;
    readonly semFrete?: boolean;
    readonly bloquear?: boolean | null;
  } = {},
): PedidoReenviarNfeAmazonAction {
  const frete = freteDoPedidoSchema.parse({
    estado: over.estado ?? ESTADO_FRETE.aguardandoNFe,
    externalOptionIntegracao: over.integracao ?? INTEGRACAO_FRETE.amazon,
  });
  return {
    ehSaida: over.ehSaida ?? true,
    freteInicial: over.semFrete === true ? null : frete,
    bloquearEmissaoNFe: over.bloquear ?? null,
  };
}

function nota(estado: EstadoNFe, dataAutorizacao: number | null): LinhaNfe {
  return {
    id: 'nfe-falsa-1',
    path: `pedidos/${PEDIDO}/nfev4/nfe-falsa-1`,
    data: { estado, data_autorizacao: dataAutorizacao },
  };
}

/** Push a new latest-NF-e emission to every mounted listener. */
function emitirNfe(proximo: SnapshotNfe): void {
  act(() => {
    h.nfe = proximo;
    for (const ouvinte of h.ouvintesNfe) ouvinte();
  });
}

/** The query PedidoForm keeps live on this page — transcribed. */
function consultaDoFormulario(): Query {
  return buildQuery(nfeCollection.ref(db, { pedidoId: PEDIDO }), [
    orderByField('ultima_modificacao', 'desc'),
    limit(1),
  ]);
}

function arvore(p: PedidoReenviarNfeAmazonAction) {
  return (
    <MantineTestProvider>
      <ReenviarNfeAmazonAction pedidoId={PEDIDO} pedido={p} />
    </MantineTestProvider>
  );
}

function montar(p: PedidoReenviarNfeAmazonAction = pedido()) {
  return render(arvore(p));
}

function botao(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: ROTULO });
}

function confirmar(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Reenviar' });
}

/**
 * Opens the button's Tooltip. ⚠️ On the WRAPPER: floating-ui registers
 * `mouseenter` natively on the reference element (the `<span>` around the
 * button), and `mouseenter` does not bubble.
 */
function tooltip(): void {
  const wrapper = botao().parentElement;
  expect(wrapper).not.toBeNull();
  act(() => {
    fireEvent.mouseEnter(wrapper!);
  });
}

/** Let the click's promise chain (and the re-render it causes) settle. */
async function assentar(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

/** Open the modal and confirm; the client's answer settles. */
async function reenviar(): Promise<void> {
  fireEvent.click(botao());
  await act(async () => {
    fireEvent.click(confirmar());
  });
  await assentar();
}

/** The stored click marks, or `null` when the key is absent. */
function marcasArmazenadas(): Record<string, unknown> | null {
  const texto = window.localStorage.getItem(CHAVE_REENVIO_NFE_AMAZON);
  return texto === null ? null : (JSON.parse(texto) as Record<string, unknown>);
}

function guardarMarca(em: number): void {
  window.localStorage.setItem(CHAVE_REENVIO_NFE_AMAZON, JSON.stringify({ [PEDIDO]: em }));
}

/** A promise the test settles by hand. */
function adiado<T>() {
  let resolver!: (valor: T) => void;
  let rejeitar!: (motivo: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

const RESPOSTA: RespostaEnvioNfeAmazon = {
  enfileirado: true,
  pedidoId: PEDIDO,
  nfeId: 'nfe-falsa-1',
};

/**
 * The rejections `fn` leaves unhandled — what a click handler's failure
 * becomes, since React drops the promise it returns. The runner's own
 * listeners are set aside meanwhile and put back afterwards.
 */
async function rejeicoesNaoTratadas(fn: () => Promise<void>): Promise<unknown[]> {
  const capturadas: unknown[] = [];
  const anteriores = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  const ouvir = (motivo: unknown) => {
    capturadas.push(motivo);
  };
  process.on('unhandledRejection', ouvir);
  try {
    await fn();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  } finally {
    process.off('unhandledRejection', ouvir);
    for (const l of anteriores) process.on('unhandledRejection', l);
  }
  return capturadas;
}

let enviarNfe: ReturnType<typeof vi.fn<AmazonClient['enviarNfe']>>;

beforeEach(() => {
  window.localStorage.clear();
  __resetReenvioNfeAmazonMemoria();
  h.permissao = { allowed: true, loading: false };
  h.bit = null;
  h.leiturasDoClient = 0;
  h.nfe = { data: [], loading: false, error: undefined };
  h.consultas = [];
  enviarNfe = vi.fn<AmazonClient['enviarNfe']>().mockResolvedValue(RESPOSTA);
  h.client = amazonClientFalso({ enviarNfe });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */

describe('ReenviarNfeAmazonAction — where it renders', () => {
  it.each([
    ['an entrada', pedido({ ehSaida: false })],
    ['a non-Amazon freight block', pedido({ integracao: INTEGRACAO_FRETE.mercadoLivre })],
    ['no freight block', pedido({ semFrete: true })],
    ["Amazon's own warehouse", pedido({ estado: ESTADO_FRETE.fulfillment })],
    ['a scheduled pickup', pedido({ estado: ESTADO_FRETE.aguardandoPostagem })],
    // A pedido the schema cannot parse reaches the screen RAW (the soft read):
    // no `.default(null)` ran, so the freight key is ABSENT — and the page must
    // still render.
    ['a raw document with no freight key', { ehSaida: true }],
  ])('%s renders nothing and mounts nothing', (_caso, p) => {
    const { container } = montar(p);
    expect(container.querySelector('button')).toBeNull();
    // The wrapper shape: no listener, no client, no storage read behind a hidden button.
    expect(h.consultas).toEqual([]);
    expect(h.leiturasDoClient).toBe(0);
  });

  it('a denied permission renders nothing', () => {
    h.permissao = { allowed: false, loading: false };
    const { container } = montar();
    expect(container.querySelector('button')).toBeNull();
    expect(h.consultas).toEqual([]);
  });

  it('a permission still loading renders nothing (loading = denied)', () => {
    h.permissao = { allowed: false, loading: true };
    const { container } = montar();
    expect(container.querySelector('button')).toBeNull();
    expect(h.consultas).toEqual([]);
  });

  it('a saída on Amazon awaiting its NF-e, for a user who may write pedidos, renders the button', () => {
    montar();
    expect(botao().disabled).toBe(false);
    // The route's bit, never another.
    expect(h.bit).toBe(PERM.pedido.write);
    expect(h.leiturasDoClient).toBeGreaterThan(0);
  });

  it("listens to EXACTLY the pedido form's latest-NF-e query (one shared listener, no read)", () => {
    montar();
    expect(h.consultas.length).toBeGreaterThan(0);
    for (const q of h.consultas) {
      expect(queryEqual(q as Query, consultaDoFormulario())).toBe(true);
    }
    // Near miss: a second note in the window is a DIFFERENT query.
    expect(
      queryEqual(
        h.consultas[0] as Query,
        buildQuery(nfeCollection.ref(db, { pedidoId: PEDIDO }), [
          orderByField('ultima_modificacao', 'desc'),
          limit(2),
        ]),
      ),
    ).toBe(false);
  });
});

describe('ReenviarNfeAmazonAction — why it is disabled', () => {
  it('a pedido whose NF-e emission is blocked holds the button and says why', () => {
    montar(pedido({ bloquear: true }));
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(BLOQUEADA)).toBeTruthy();
  });

  it.each([false, null])('near miss: bloquearEmissaoNFe = %s leaves it enabled and silent', (b) => {
    montar(pedido({ bloquear: b }));
    expect(botao().disabled).toBe(false);
    tooltip();
    expect(screen.queryByText(BLOQUEADA)).toBeNull();
  });

  it('no client holds the button with the no-client sentence', () => {
    h.client = null;
    montar();
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(SEM_CLIENT)).toBeTruthy();
  });

  it('the blocked emission outranks the missing client in the tooltip', () => {
    h.client = null;
    montar(pedido({ bloquear: true }));
    tooltip();
    expect(screen.getByText(BLOQUEADA)).toBeTruthy();
    expect(screen.queryByText(SEM_CLIENT)).toBeNull();
  });

  it('holds the button while the latest-NF-e snapshot loads (default-deny)', () => {
    h.nfe = { data: undefined, loading: true, error: undefined };
    montar();
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(CARREGANDO)).toBeTruthy();

    // The snapshot lands empty: no note, no authorization hold.
    emitirNfe({ data: [], loading: false, error: undefined });
    expect(botao().disabled).toBe(false);
  });

  it('a CACHE-first emission still holds it as loading: the server may know of an approval', () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // The persistent cache answers first, from before the note was approved.
    h.nfe = { data: [], loading: false, error: undefined, fromCache: true };
    montar();
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(CARREGANDO)).toBeTruthy();

    // The server's answer: approved a minute ago — the authorization hold.
    const aut = T0 - 60_000;
    emitirNfe({
      data: [nota(ESTADO_NFE.aprovada, aut)],
      loading: false,
      error: undefined,
      fromCache: false,
    });
    expect(botao().disabled).toBe(true);
    expect(screen.getByText(textoAutorizacao(aut))).toBeTruthy();

    // Near miss: the server's answer with no note releases it.
    emitirNfe({ data: [], loading: false, error: undefined, fromCache: false });
    expect(botao().disabled).toBe(false);
  });

  it('near miss: a snapshot ERROR fails open (the click hold and the route still apply)', () => {
    const erro = new FirebaseError('permission-denied', 'sem permissão') as FirestoreError;
    h.nfe = { data: undefined, loading: false, error: erro };
    montar();
    expect(botao().disabled).toBe(false);
  });
});

describe('ReenviarNfeAmazonAction — the click', () => {
  it('a click opens the modal stating the rule, and calls nothing', () => {
    montar();
    fireEvent.click(botao());
    const dialogo = screen.getByRole('dialog');
    expect(dialogo.textContent).toContain(ROTULO);
    expect(screen.getByText(PARAGRAFO_1)).toBeTruthy();
    expect(screen.getByText(PARAGRAFO_2)).toBeTruthy();
    expect(enviarNfe).not.toHaveBeenCalled();
    expect(marcasArmazenadas()).toBeNull();
  });

  it('Cancelar closes the modal and sends nothing', () => {
    montar();
    fireEvent.click(botao());
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(enviarNfe).not.toHaveBeenCalled();
    expect(botao().disabled).toBe(false);
  });

  it('a client lost while the modal is open (a logout) sends nothing, marks nothing, says nothing', async () => {
    const { rerender } = montar();
    fireEvent.click(botao());
    h.client = null;
    rerender(arvore(pedido()));
    expect(botao().disabled).toBe(true);

    await act(async () => {
      fireEvent.click(confirmar());
    });
    await assentar();

    expect(enviarNfe).not.toHaveBeenCalled();
    expect(marcasArmazenadas()).toBeNull();
    expect(h.copiavel).not.toHaveBeenCalled();
    expect(h.erro).not.toHaveBeenCalled();
  });

  it('confirm sends ONE call with exactly the pedido id, writing the mark BEFORE it, and spins the header button', async () => {
    const resposta = adiado<RespostaEnvioNfeAmazon>();
    let marcaNaChamada: Record<string, unknown> | null = null;
    enviarNfe.mockImplementation(() => {
      marcaNaChamada = marcasArmazenadas();
      return resposta.promessa;
    });
    montar();

    fireEvent.click(botao());
    await act(async () => {
      fireEvent.click(confirmar());
    });

    expect(enviarNfe).toHaveBeenCalledTimes(1);
    expect(enviarNfe.mock.calls[0]![0]).toStrictEqual({ pedidoId: PEDIDO });
    // The mark was in storage when the request left.
    expect(marcaNaChamada).not.toBeNull();
    expect(typeof marcaNaChamada![PEDIDO]).toBe('number');
    // The modal closed at confirm; the header button carries the wait.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(botao().getAttribute('data-loading')).toBe('true');
    expect(botao().disabled).toBe(true);

    await act(async () => {
      resposta.resolver(RESPOSTA);
    });
    await assentar();
    expect(botao().getAttribute('data-loading')).toBeNull();
  });

  it('two clicks on Reenviar inside ONE act send one call and raise NO wait notice', async () => {
    const resposta = adiado<RespostaEnvioNfeAmazon>();
    enviarNfe.mockReturnValue(resposta.promessa);
    montar();
    fireEvent.click(botao());
    const confirma = confirmar();

    await act(async () => {
      // Both before any re-render: without the in-flight guard the second one
      // reads the first one's mark as a hold and shows the wait copy.
      fireEvent.click(confirma);
      fireEvent.click(confirma);
    });

    expect(enviarNfe).toHaveBeenCalledTimes(1);
    expect(h.copiavel).not.toHaveBeenCalled();
    expect(h.erro).not.toHaveBeenCalled();

    await act(async () => {
      resposta.resolver(RESPOSTA);
    });
    await assentar();
    // Only the 202's notice, never a wait notice.
    expect(h.copiavel).toHaveBeenCalledTimes(1);
    expect(h.copiavel).toHaveBeenCalledWith({ title: TITULO, message: ENFILEIRADO, color: 'blue' });
  });
});

describe('ReenviarNfeAmazonAction — a 202 and the click hold', () => {
  it('a 202 says it was QUEUED, holds the button, and the hold survives a reload', async () => {
    const { unmount } = montar();
    await reenviar();

    expect(h.copiavel).toHaveBeenCalledWith({ title: TITULO, message: ENFILEIRADO, color: 'blue' });
    expect(h.erro).not.toHaveBeenCalled();
    expect(botao().disabled).toBe(true);
    const marca = marcasArmazenadas()?.[PEDIDO];
    expect(typeof marca).toBe('number');
    tooltip();
    expect(screen.getByText(textoClique(marca as number))).toBeTruthy();

    // A reload: a new mount with this tab's memory gone — storage still holds it.
    unmount();
    __resetReenvioNfeAmazonMemoria();
    montar();
    expect(botao().disabled).toBe(true);
  });

  it('the click hold lasts the full 11 minutes: held at 5 min and at ESPERA − 1 ms, back at ESPERA', async () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    montar();
    await reenviar();
    expect(marcasArmazenadas()).toEqual({ [PEDIDO]: T0 });
    expect(botao().disabled).toBe(true);

    // Near miss: the authorization window alone is NOT the click hold.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(JANELA_REENVIO_NFE_AMAZON_MS);
    });
    expect(botao().disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        ESPERA_REENVIO_NFE_AMAZON_MS - JANELA_REENVIO_NFE_AMAZON_MS - 1,
      );
    });
    expect(Date.now()).toBe(T0 + 659_999);
    expect(botao().disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(botao().disabled).toBe(false);
  });
});

describe('ReenviarNfeAmazonAction — the authorization hold', () => {
  it('a note approved under 5 minutes ago holds the button, says so, and lets go when the window ends', async () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const aut = T0 - (JANELA_REENVIO_NFE_AMAZON_MS - 1_000);
    h.nfe = { data: [nota(ESTADO_NFE.aprovada, aut)], loading: false, error: undefined };
    montar();
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(textoAutorizacao(aut))).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(botao().disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(botao().disabled).toBe(false);
  });

  it('near miss: a note approved exactly 5 minutes ago leaves it enabled at mount', () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    h.nfe = {
      data: [nota(ESTADO_NFE.aprovada, T0 - JANELA_REENVIO_NFE_AMAZON_MS)],
      loading: false,
      error: undefined,
    };
    montar();
    expect(botao().disabled).toBe(false);
  });

  it('near miss: a CANCELLED latest note with a recent authorization holds nothing', () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    h.nfe = { data: [nota(ESTADO_NFE.cancelada, T0 - 1_000)], loading: false, error: undefined };
    montar();
    expect(botao().disabled).toBe(false);
  });

  it('a note approved while the modal is open turns the confirm into the wait notice', async () => {
    montar();
    fireEvent.click(botao());
    const aut = Date.now() - 1_000;
    emitirNfe({ data: [nota(ESTADO_NFE.aprovada, aut)], loading: false, error: undefined });
    expect(botao().disabled).toBe(true);

    await act(async () => {
      fireEvent.click(confirmar());
    });
    await assentar();

    expect(enviarNfe).not.toHaveBeenCalled();
    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: textoAutorizacao(aut),
      color: 'blue',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    // Nothing was sent, so no click mark either.
    expect(marcasArmazenadas()).toBeNull();
  });
});

describe('ReenviarNfeAmazonAction — refusals and unknown outcomes', () => {
  it('a 409 with a motivo shows the backend sentence, releases the hold and the stored mark', async () => {
    const frase = 'Este pedido não está pronto para a Amazon; nada foi enfileirado.';
    enviarNfe.mockRejectedValue(
      new AmazonBackendError(frase, 409, CODIGO_ERRO_NFE_AMAZON.NFE_NAO_ELEGIVEL, [], 'motivo-x'),
    );
    montar();
    await reenviar();

    expect(h.erro).toHaveBeenCalledWith({ title: TITULO, message: frase });
    expect(h.copiavel).not.toHaveBeenCalled();
    expect(botao().disabled).toBe(false);
    expect(marcasArmazenadas()).toBeNull();
  });

  it('a 503 read-switch refusal shows its copy with the Seller Central exit, and releases the hold', async () => {
    enviarNfe.mockRejectedValue(
      new AmazonBackendError('desligado', 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS),
    );
    montar();
    await reenviar();

    expect(h.erro).toHaveBeenCalledWith({
      title: TITULO,
      message:
        `${MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS]} ` +
        'Enquanto isso, a NF-e pode ser enviada pela Seller Central.',
    });
    expect(botao().disabled).toBe(false);
    expect(marcasArmazenadas()).toBeNull();
  });

  it('a token failure (nothing was sent) is a refusal', async () => {
    enviarNfe.mockRejectedValue(new FirebaseError('auth/network-request-failed', 'rede'));
    montar();
    await reenviar();

    expect(h.erro).toHaveBeenCalledWith({
      title: TITULO,
      message:
        'Não foi possível confirmar sua sessão para falar com o backend da Amazon; nada foi ' +
        'enviado. Recarregue a página.',
    });
    expect(botao().disabled).toBe(false);
  });

  it("a refusal releases only THIS click's mark: another tab's newer one keeps the button held", async () => {
    let outraAba = 0;
    enviarNfe.mockImplementation(async () => {
      // Another tab of this browser re-drives while this request is in flight.
      outraAba = Date.now() + 1;
      guardarMarca(outraAba);
      throw new AmazonBackendError(
        'recusado',
        409,
        CODIGO_ERRO_NFE_AMAZON.NFE_NAO_ELEGIVEL,
        [],
        'motivo-x',
      );
    });
    montar();
    await reenviar();

    expect(h.erro).toHaveBeenCalledTimes(1);
    expect(marcasArmazenadas()).toEqual({ [PEDIDO]: outraAba });
    expect(botao().disabled).toBe(true);
  });

  it('our deadline is UNKNOWN: the yellow wait copy stays up, and the hold and the mark stay', async () => {
    enviarNfe.mockRejectedValue(new AmazonTempoEsgotadoError());
    montar();
    await reenviar();

    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: `O backend da Amazon não respondeu a tempo. ${AGUARDE}`,
      color: 'yellow',
      autoClose: false,
    });
    expect(h.erro).not.toHaveBeenCalled();
    expect(botao().disabled).toBe(true);
    expect(typeof marcasArmazenadas()?.[PEDIDO]).toBe('number');
  });

  it('a 5xx code this build does not know is UNKNOWN: the backend sentence plus the wait, mark kept', async () => {
    enviarNfe.mockRejectedValue(
      new AmazonBackendError('Algo novo falhou no backend.', 503, 'AMAZON_X_NOVO'),
    );
    montar();
    await reenviar();

    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: `Algo novo falhou no backend. ${AGUARDE}`,
      color: 'yellow',
      autoClose: false,
    });
    expect(botao().disabled).toBe(true);
    expect(typeof marcasArmazenadas()?.[PEDIDO]).toBe('number');
  });

  it('an error it cannot classify is logged, treated as unknown, and never escapes the handler', async () => {
    const estranho = new Error('x');
    enviarNfe.mockRejectedValue(estranho);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();

    const escapadas = await rejeicoesNaoTratadas(reenviar);

    expect(escapadas).toEqual([]);
    expect(log).toHaveBeenCalledWith('[amazon] reenvio da NF-e falhou', estranho);
    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: FALHOU,
      color: 'yellow',
      autoClose: false,
    });
    expect(botao().disabled).toBe(true);
    expect(typeof marcasArmazenadas()?.[PEDIDO]).toBe('number');
  });

  it('a store failure it cannot classify is caught too: logged, nothing sent, and the confirm still works later', async () => {
    vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const estranho = new TypeError('armazenamento quebrado');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw estranho;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    montar();

    await reenviar();

    expect(enviarNfe).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('[amazon] reenvio da NF-e falhou', estranho);
    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: FALHOU,
      color: 'yellow',
      autoClose: false,
    });
    expect(botao().disabled).toBe(true);

    // Near miss of a dead button: once the hold ends, a confirm sends — the
    // in-flight guard was released.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESPERA_REENVIO_NFE_AMAZON_MS);
    });
    expect(botao().disabled).toBe(false);
    await reenviar();
    expect(enviarNfe).toHaveBeenCalledTimes(1);
  });

  it('after an unmount the answer still notifies and still releases a refused mark', async () => {
    const resposta = adiado<RespostaEnvioNfeAmazon>();
    enviarNfe.mockReturnValue(resposta.promessa);
    const { unmount } = montar();
    fireEvent.click(botao());
    await act(async () => {
      fireEvent.click(confirmar());
    });
    expect(typeof marcasArmazenadas()?.[PEDIDO]).toBe('number');

    unmount();
    await act(async () => {
      resposta.rejeitar(
        new AmazonBackendError('vazio', 503, CODIGO_ERRO_NFE_AMAZON.TAREFAS_DESLIGADAS),
      );
    });
    await assentar();

    expect(h.erro).toHaveBeenCalledWith({
      title: TITULO,
      message:
        'A fila de envio de NF-e à Amazon está desligada no backend; nada foi enfileirado. Avise ' +
        'quem cuida do deploy e reenvie depois que a fila for religada.',
    });
    expect(marcasArmazenadas()).toBeNull();
  });
});

describe('ReenviarNfeAmazonAction — another tab of this browser', () => {
  it('a live mark stored before the render holds the button and names its end', () => {
    const em = Date.now() - 60_000;
    guardarMarca(em);
    montar();
    expect(botao().disabled).toBe(true);
    tooltip();
    expect(screen.getByText(textoClique(em))).toBeTruthy();
  });

  it('near miss: an expired stored mark holds nothing', () => {
    guardarMarca(Date.now() - ESPERA_REENVIO_NFE_AMAZON_MS);
    montar();
    expect(botao().disabled).toBe(false);
  });

  it('a mark stored AFTER the render but before the confirm sends nothing and shows the wait', async () => {
    montar();
    fireEvent.click(botao());
    const em = Date.now() - 1_000;
    guardarMarca(em);

    await act(async () => {
      fireEvent.click(confirmar());
    });
    await assentar();

    expect(enviarNfe).not.toHaveBeenCalled();
    expect(h.copiavel).toHaveBeenCalledWith({
      title: TITULO,
      message: textoClique(em),
      color: 'blue',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(botao().disabled).toBe(true);
    // The other tab's mark is left as it was.
    expect(marcasArmazenadas()).toEqual({ [PEDIDO]: em });
  });
});
