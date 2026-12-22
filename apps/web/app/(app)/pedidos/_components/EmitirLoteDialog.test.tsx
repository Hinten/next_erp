/**
 * `EmitirLoteDialog` — the cStat 805 guidance under a lote row (#852).
 *
 * The modal is where a sync single-member chunk's 805 lands, with the NF
 * column's HoverCard unreachable behind it, so the row itself must explain the
 * rejection. Offline: the NF-e client, Firebase and the rejection-context loader
 * are mocked; the loader's own reads are proved in `lib/nfe/contextoRejeicao.test.ts`.
 *
 * ⚠️ The QueryClient carries the APP's defaults (`QUERY_DEFAULT_OPTIONS`:
 * staleTime 30 s, retry 1), never test-friendly ones — the row's own
 * `staleTime: 0` / `gcTime: 0` / `retry: false` are only proved load-bearing
 * against the defaults they override.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  NFeAuthError,
  NFeBadRequestError,
  NFeNetworkError,
  NFeRuntimeNotReadyError,
  NFeServerError,
  type NFeBatchEmitResult,
} from '@delfrance/integrations-nfe/http-provider';
import { ESTADO_NFE, IE_SENTINELA, TIPO_CLIENTE } from '@delfrance/schemas';

import type { ContextoRejeicaoNFe } from '@/lib/nfe/errors';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => {
  const emitirLote = vi.fn();
  return {
    // ONE client object: the dialog's effect depends on the client's identity,
    // so a fresh object per render would re-fire the lote forever.
    client: { emitirLote },
    emitirLote,
    carregador: vi.fn(),
    loader: vi.fn(),
    db: { __db: true },
    /** Live nfev4 listeners by doc path: push a snapshot with `emit`. */
    escutas: new Map<string, { emit: (snap: unknown) => void; unsub: ReturnType<typeof vi.fn> }>(),
  };
});

vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => h.client }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => h.db }));
vi.mock('@/lib/data/nfeCollection', () => ({
  nfeCollection: {
    docRef: (_db: unknown, ctx: { pedidoId: string }, id: string) => ({
      path: `pedidos/${ctx.pedidoId}/nfev4/${id}`,
    }),
  },
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  onSnapshot: (ref: { path: string }, _opts: unknown, next: (snap: unknown) => void) => {
    const unsub = vi.fn();
    h.escutas.set(ref.path, { emit: next, unsub });
    return unsub;
  },
}));
vi.mock('@/lib/nfe/contextoRejeicao', () => ({
  carregadorContextoRejeicao: (db: unknown) => {
    h.carregador(db);
    return h.loader;
  },
}));

import { EmitirLoteDialog } from './EmitirLoteDialog';

const XMOTIVO_805 =
  'Rejeição: A SEFAZ do destinatário não permite Contribuinte Isento de Inscrição Estadual';
const XMOTIVO_226 = 'Rejeição: Código da UF do Emitente diverge da UF autorizadora';
const CHAVE = '35260911222333000181550010000000011000000010';
const PEDIDO_IDS: ReadonlyArray<string> = ['p1', 'p2', 'p3'];

const REJEITADA_805 = {
  nfeId: 'n1',
  pedidoId: 'p1',
  estado: ESTADO_NFE.rejeitada,
  chave: CHAVE,
  nRec: null,
  cStat: '805',
  xMotivo: XMOTIVO_805,
} satisfies NFeBatchEmitResult['results'][number];

const RESULTADO: NFeBatchEmitResult = {
  results: [
    REJEITADA_805,
    {
      nfeId: 'n2',
      pedidoId: 'p2',
      estado: ESTADO_NFE.rejeitada,
      chave: CHAVE,
      nRec: null,
      cStat: '226',
      xMotivo: XMOTIVO_226,
    },
    { pedidoId: 'p3', errorCode: 'EMIT_FAILED', errorMessage: 'Falha ao montar o XML' },
  ],
};

/** What the loader finds: the XML sent the cliente as Isento; the cadastro still says so. */
const CONTEXTO: ContextoRejeicaoNFe = {
  destinatario: { idDest: '1', indIEDest: '2', uf: 'SP' },
  cliente: {
    id: 'cli-1',
    cadastro: { nome: 'ACME LTDA', tipo: TIPO_CLIENTE.pessoaJuridica, ie: IE_SENTINELA.isento },
  },
};

/** The same rejection, after the operator fixed the cadastro (a real IE). */
const CONTEXTO_ALTERADO: ContextoRejeicaoNFe = {
  destinatario: CONTEXTO.destinatario,
  cliente: {
    id: 'cli-1',
    cadastro: { nome: 'ACME LTDA', tipo: TIPO_CLIENTE.pessoaJuridica, ie: '123456789' },
  },
};

const GUIDANCE = /foi enviada com o cliente ACME LTDA/;
/** The `corrigirCadastro` text — the cadastro still declares ISENTO. */
const CORRIGIR = /Corrija o cadastro/;
/** The `reemitir` text ("Cadastro do cliente já alterado") — the row renders the texto, not the título. */
const REEMITIR = /já não está como Isento: emita a NF-e novamente/;
const CONTEXTO_KEY = ['nfeContextoRejeicao', 'p1', 'n1'];

let queryClient: QueryClient;

interface DialogProps {
  readonly opened?: boolean;
  readonly pedidoIds?: ReadonlyArray<string>;
}

function dialog({ opened = true, pedidoIds = PEDIDO_IDS }: DialogProps = {}) {
  return (
    <QueryClientProvider client={queryClient}>
      <MantineTestProvider>
        <EmitirLoteDialog opened={opened} pedidoIds={pedidoIds} onClose={() => {}} />
      </MantineTestProvider>
    </QueryClientProvider>
  );
}

function renderDialog(props?: DialogProps) {
  return render(dialog(props));
}

/** `b` comes after `a` in document order. */
function following(a: Node, b: Node): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS });
  h.emitirLote.mockReset();
  h.emitirLote.mockResolvedValue(RESULTADO);
  h.carregador.mockReset();
  h.loader.mockReset();
  h.loader.mockResolvedValue(CONTEXTO);
  h.escutas.clear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe('EmitirLoteDialog — cStat 805 guidance per row (#852)', () => {
  it('shows the missing operation guidance without the technical code', async () => {
    const errorCode = 'OPERACAO_FISCAL_AUSENTE';
    const errorMessage = 'O pedido nº 12345 está sem operação fiscal. Abra o pedido.';
    h.emitirLote.mockResolvedValue({ results: [{ pedidoId: 'p3', errorCode, errorMessage }] });
    renderDialog();
    await screen.findByText('Operação fiscal não informada');
    expect(screen.getByText(errorMessage)).toBeTruthy();
    expect(screen.queryByText(errorCode)).toBeNull();
  });

  it('explains the 805 row with the cadastro link; the 226 and EmitError rows stay raw', async () => {
    renderDialog();

    const guidance = await screen.findByText(GUIDANCE);
    expect(guidance.textContent).toContain('SEFAZ-SP');
    const link = screen.getByRole('link', { name: 'Abrir cadastro de ACME LTDA' });
    expect(link.getAttribute('href')).toBe('/clientes/cli-1');

    // The loader ran ONCE, for the 805 row only, with that row's own ids.
    expect(h.loader).toHaveBeenCalledTimes(1);
    expect(h.loader).toHaveBeenCalledWith({ pedidoId: 'p1', nfeId: 'n1' });
    expect(h.carregador).toHaveBeenCalledWith(h.db);

    // The guidance sits under row p1 — after it, before row p2.
    expect(following(screen.getByText('p1'), guidance)).toBe(true);
    expect(following(guidance, screen.getByText('p2'))).toBe(true);

    // Every raw row is intact, the 805 one included.
    for (const raw of ['805', XMOTIVO_805, '226', XMOTIVO_226, 'EMIT_FAILED']) {
      expect(screen.getByText(raw)).toBeTruthy();
    }
    expect(screen.getByText('Falha ao montar o XML')).toBeTruthy();
    // No other row got guidance or a link.
    expect(screen.getAllByText(GUIDANCE)).toHaveLength(1);
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  it('a loader failure leaves the 805 row raw — no guidance, nothing thrown, and NO retry', async () => {
    h.loader.mockRejectedValue(new TypeError('boom'));
    renderDialog();

    // Wait for the query to REACH its error state, so the absence below is
    // not just "still loading".
    await waitFor(() => expect(queryClient.getQueryState(CONTEXTO_KEY)?.status).toBe('error'));
    expect(screen.getByText('805')).toBeTruthy();
    expect(screen.getByText(XMOTIVO_805)).toBeTruthy();
    expect(screen.queryByText(GUIDANCE)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    // Exactly once, under the app's `retry: 1` default: the row's `retry: false`
    // is what stops a defect from being re-run.
    expect(h.loader).toHaveBeenCalledTimes(1);
  });

  it('a re-run re-reads the context: close, fix the cadastro, reopen → "já alterado" (the nfeId is reused)', async () => {
    const view = renderDialog();
    expect(await screen.findByText(CORRIGIR)).toBeTruthy();
    expect(h.loader).toHaveBeenCalledTimes(1);

    // The operator fixes the cadastro and closes the modal…
    h.loader.mockResolvedValue(CONTEXTO_ALTERADO);
    view.rerender(dialog({ opened: false }));
    expect(screen.queryByText('p1')).toBeNull();
    // …and with the row unmounted, `gcTime: 0` DROPS the previous run's context
    // — under the app's 5-minute default it would survive to describe the next run.
    await waitFor(() => expect(queryClient.getQueryState(CONTEXTO_KEY)).toBeUndefined());

    // …then re-emits the same selection: the rejeitada nota reuses nfeId n1.
    view.rerender(dialog({ opened: true }));
    expect(await screen.findByText(REEMITIR)).toBeTruthy();
    expect(screen.queryByText(CORRIGIR)).toBeNull();
    expect(h.emitirLote).toHaveBeenCalledTimes(2);
    expect(h.loader).toHaveBeenCalledTimes(2);
  });

  it('a re-emission without closing (a new pedidoIds identity) re-reads the still-cached context', async () => {
    const view = renderDialog();
    expect(await screen.findByText(CORRIGIR)).toBeTruthy();

    h.loader.mockResolvedValue(CONTEXTO_ALTERADO);
    // The lote re-fires on a new array identity; its reply lands before
    // TanStack's gc timer runs, so the row remounts onto the CACHED previous
    // context — only `staleTime: 0` (vs the app's 30 s) makes it re-read.
    await act(async () => {
      view.rerender(dialog({ pedidoIds: [...PEDIDO_IDS] }));
    });
    expect(await screen.findByText(REEMITIR)).toBeTruthy();
    expect(h.emitirLote).toHaveBeenCalledTimes(2);
    expect(h.loader).toHaveBeenCalledTimes(2);
  });

  it('an 805 on a NON-rejeitada estado gets no guidance and costs no read', async () => {
    h.emitirLote.mockResolvedValue({
      results: [
        {
          nfeId: 'n4',
          pedidoId: 'p4',
          estado: ESTADO_NFE.error,
          chave: CHAVE,
          nRec: null,
          cStat: '805',
          xMotivo: XMOTIVO_805,
        },
        REJEITADA_805,
      ],
    } satisfies NFeBatchEmitResult);
    renderDialog({ pedidoIds: ['p4', 'p1'] });

    const guidance = await screen.findByText(GUIDANCE);
    // One guidance, from the rejeitada row's read only — p4's ids were never loaded.
    expect(screen.getAllByText(GUIDANCE)).toHaveLength(1);
    expect(h.loader).toHaveBeenCalledTimes(1);
    expect(h.loader).toHaveBeenCalledWith({ pedidoId: 'p1', nfeId: 'n1' });
    expect(h.loader).not.toHaveBeenCalledWith(expect.objectContaining({ pedidoId: 'p4' }));
    // …and it sits under p1 (the LAST row), so nothing sits under p4.
    expect(following(screen.getByText('p1'), guidance)).toBe(true);
    expect(following(screen.getByText('p4'), screen.getByText('p1'))).toBe(true);
  });

  it('an 805 whose context has no guidance (indIEDest 9) renders the raw row only', async () => {
    h.loader.mockResolvedValue({
      ...CONTEXTO,
      destinatario: { idDest: '1', indIEDest: '9', uf: 'SP' },
    } satisfies ContextoRejeicaoNFe);
    renderDialog();

    await waitFor(() => expect(queryClient.getQueryState(CONTEXTO_KEY)?.status).toBe('success'));
    expect(screen.getByText(XMOTIVO_805)).toBeTruthy();
    expect(screen.queryByText(GUIDANCE)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

/**
 * A lote whose request failed (#1654 §3). `POST /emitir-lote` answers 500 for a
 * failure of an unknown class, and by then sibling chunks may already have
 * sent their lotes — only the reports are lost. The web no longer re-POSTs it,
 * so the operator decides, and must not read "0 of N" off counters that count
 * nothing.
 */
describe('EmitirLoteDialog — a lote whose request failed (#1654)', () => {
  const DESCONHECIDO = /O resultado do lote é desconhecido/;
  const CONFIRA = /Confira a coluna NF antes de emitir novamente/;

  it.each<[string, () => Error]>([
    [
      'the route’s 500 for a bug',
      () =>
        new NFeServerError("Cannot read properties of undefined (reading 'itens')", 500, {
          error: "Cannot read properties of undefined (reading 'itens')",
          code: 'TypeError',
        }),
    ],
    ['a network failure', () => new NFeNetworkError('Failed to fetch')],
    [
      'a 503 without apps/nfe’s marker (the platform’s own)',
      () =>
        new NFeRuntimeNotReadyError('<html>Service Unavailable</html>', {
          error: '<html>Service Unavailable</html>',
        }),
    ],
  ])(
    '%s: no 0/N counters, the outcome is called unknown, and the technical message stays',
    async (_caso, erro) => {
      const falha = erro();
      h.emitirLote.mockRejectedValue(falha);
      renderDialog();

      expect(await screen.findByText(DESCONHECIDO)).toBeTruthy();
      expect(screen.getByText(CONFIRA)).toBeTruthy();
      expect(screen.getByText(falha.message)).toBeTruthy();
      expect(screen.queryByText(`0/${PEDIDO_IDS.length}`)).toBeNull();
      expect(screen.queryByText(/Sucesso/)).toBeNull();
    },
  );

  it.each<[string, () => Error]>([
    ['a 401', () => new NFeAuthError('Token inválido ou expirado.', 401, {})],
    ['a 400', () => new NFeBadRequestError('Bad body', { error: 'Bad body' })],
    [
      'apps/nfe’s own pre-send 503',
      () =>
        new NFeRuntimeNotReadyError('NF-e runtime not ready', {
          error: 'NF-e runtime not ready',
          code: 'NFE_AMBIENTE inválido',
        }),
    ],
  ])(
    '%s is refused before any send: its message, no counters, and no unknown-outcome warning',
    async (_caso, erro) => {
      const falha = erro();
      h.emitirLote.mockRejectedValue(falha);
      renderDialog();

      expect(await screen.findByText(falha.message)).toBeTruthy();
      expect(screen.queryByText(DESCONHECIDO)).toBeNull();
      expect(screen.queryByText(`0/${PEDIDO_IDS.length}`)).toBeNull();
    },
  );
});

/**
 * An async lote answers cStat 103 and the reconcile authorizes it later: the
 * rows that came back in flight follow their nfev4 docs, so the counters move
 * without closing the dialog.
 */
describe('EmitirLoteDialog — in-flight notes update live', () => {
  const EM_VOO = (pedidoId: string, nfeId: string) =>
    ({
      nfeId,
      pedidoId,
      estado: ESTADO_NFE.aguardandoResposta,
      chave: CHAVE,
      nRec: '351000000000001',
      cStat: '103',
      xMotivo: 'Lote recebido com sucesso',
    }) satisfies NFeBatchEmitResult['results'][number];

  const snap = (estado: string, cStat: string, xMotivo: string, fromCache = false) => ({
    metadata: { fromCache },
    data: () => ({ estado, cStat, xMotivo }),
  });

  function contador(label: string): string | null {
    const rotulo = screen.getByText(`${label}:`);
    return rotulo.parentElement?.lastElementChild?.textContent ?? null;
  }

  beforeEach(() => {
    h.emitirLote.mockResolvedValue({
      results: [EM_VOO('p1', 'n1'), EM_VOO('p2', 'n2'), REJEITADA_805],
    } satisfies NFeBatchEmitResult);
  });

  it('moves rows from "Em processamento" as their docs land, and stops at the final estado', async () => {
    renderDialog();
    await screen.findByText(/Atualizando automaticamente/);
    expect(contador('Em processamento')).toBe('2/3');
    // Only the in-flight rows are watched — never the rejeitada one.
    expect([...h.escutas.keys()].sort()).toEqual(['pedidos/p1/nfev4/n1', 'pedidos/p2/nfev4/n2']);

    const n1 = h.escutas.get('pedidos/p1/nfev4/n1')!;
    act(() => n1.emit(snap(ESTADO_NFE.aprovada, '100', 'Autorizado o uso da NF-e')));
    expect(contador('Sucesso')).toBe('1/3');
    expect(contador('Em processamento')).toBe('1/3');
    expect(screen.getByText('Autorizado o uso da NF-e')).toBeTruthy();
    expect(n1.unsub).toHaveBeenCalled();
    expect(screen.getByText(/Atualizando automaticamente/)).toBeTruthy();

    act(() =>
      h.escutas.get('pedidos/p2/nfev4/n2')!.emit(snap(ESTADO_NFE.rejeitada, '539', 'Duplicidade')),
    );
    expect(contador('Falhas')).toBe('2/3');
    expect(contador('Em processamento')).toBe('0/3');
    expect(screen.queryByText(/Atualizando automaticamente/)).toBeNull();
  });

  it('ignores a CACHED snapshot — it may be the previous attempt of a reused nfeId', async () => {
    renderDialog();
    await screen.findByText(/Atualizando automaticamente/);
    const n1 = h.escutas.get('pedidos/p1/nfev4/n1')!;

    act(() => n1.emit(snap(ESTADO_NFE.rejeitada, '539', 'Duplicidade', true)));
    expect(contador('Em processamento')).toBe('2/3');
    expect(n1.unsub).not.toHaveBeenCalled();

    act(() => n1.emit(snap(ESTADO_NFE.aprovada, '100', 'Autorizado o uso da NF-e')));
    expect(contador('Sucesso')).toBe('1/3');
  });

  it('a doc still in flight keeps its row processando and its listener open', async () => {
    renderDialog();
    await screen.findByText(/Atualizando automaticamente/);
    const n1 = h.escutas.get('pedidos/p1/nfev4/n1')!;

    act(() => n1.emit(snap(ESTADO_NFE.aguardandoResposta, '105', 'Lote em processamento')));
    expect(contador('Em processamento')).toBe('2/3');
    expect(screen.getByText('Lote em processamento')).toBeTruthy();
    expect(n1.unsub).not.toHaveBeenCalled();
  });

  it('closing the dialog drops every listener', async () => {
    const view = renderDialog();
    await screen.findByText(/Atualizando automaticamente/);
    const escutas = [...h.escutas.values()];
    view.rerender(dialog({ opened: false }));
    await waitFor(() => {
      for (const e of escutas) expect(e.unsub).toHaveBeenCalled();
    });
  });
});
