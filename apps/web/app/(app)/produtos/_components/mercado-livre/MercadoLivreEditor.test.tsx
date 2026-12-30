import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  ESTADO_PUBLICACAO_ML,
  ML_CAUSA_TIPO,
  dimensoesEfetivas,
  type ProdutoMercadoLivreLink,
} from '@delfrance/schemas';

import { PERM } from '@delfrance/auth';

import { linkFixture } from '@/lib/mercado-livre/linkFixture';
import { MercadoLivreClientHttpError } from '@/lib/mercado-livre/client';

type ListingSaveOutcome = 'saved' | 'invalid' | 'conflict' | 'failed';
type ListingSaveFn = (mode: 'button' | 'flush') => Promise<ListingSaveOutcome>;

const h = vi.hoisted(() => ({
  contas: [] as Array<{ id: string; data: Record<string, unknown> }>,
  links: [] as Array<{ id: string; data: unknown }>,
  /** What the per-variation table's group query answers (#1142). */
  membros: [] as Array<{ id: string; data: Record<string, unknown> }>,
  /** The produto's variation children (`paiId ==`), read for a kit family's values (#2358). */
  filhos: [] as Array<{ id: string; data: Record<string, unknown> }>,
  /** Every ListingForm stub's registered save, keyed by link doc id. */
  saves: new Map<string, ReturnType<typeof vi.fn>>(),
  /** The control→messages map each ListingForm stub received, keyed by link doc id. */
  serverErrors: new Map<string, Record<string, string[]>>(),
  /** What each stubbed save reports back, so a test can force a shortfall. */
  outcomes: new Map<string, string>(),
  /** Lets a test mark one listing dirty, the way a real edit would. */
  markDirty: null as null | ((linkDocId: string, dirty: boolean) => void),
  /** Lets a test hold one listing's attribute metadata in flight. */
  markLoading: null as null | ((linkDocId: string, loading: boolean) => void),
  /** The produto doc snapshot's `loading` — it resolves AFTER the buttons render. */
  produtoLoading: false,
  /** The produto doc the snapshot answers with. */
  produtoDoc: {} as Record<string, unknown>,
  /** The kit weight/box loader (#2358) — what `fetchMedidasParaDimensoes` answers. */
  fetchMedidas: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  /** The `produtoMedidas` each ListingForm stub received, keyed by link doc id. */
  medidas: new Map<string, unknown>(),
  notify: vi.fn(),
  /**
   * What `useMercadoLivreClient()` answers. Empty by default — most tests here
   * assert on rendering and gating, not on calls — and populated per test by
   * the ones that drive an action.
   */
  client: {} as Record<string, unknown>,
  createListingDraft: vi.fn(async () => ({ docId: 'novo', outcome: 'created' as const })),
  removeListing: vi.fn(async () => 'removed' as const),
  descartarAnuncioRemovido: vi.fn(async () => 'descartado' as const),
  /**
   * Which permission bits `usePermission` grants.
   *
   * ⚠️ A single boolean here made the delete-permission test VACUOUS: it turned
   * off `integracao.write` and `produto.delete` together, so "absent without the
   * produto's delete permission" stayed green even if the control were gated on
   * the publish bit — which is the one thing that test's name claims to check.
   */
  permitidos: new Set<bigint>(),
}));

vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));

vi.mock('@delfrance/data', () => ({
  // ⚠️ `buildQuery` PASSES THE BASE THROUGH so a query can be told apart by what
  // it was built on — see the `useSnapshot` mock below for why that matters now.
  buildQuery: (base: unknown) => base ?? {},
  groupQuery: () => ({ __grupo: 'variacaoMercadoLivre' }),
  limit: () => ({}),
  whereEqual: () => ({}),
}));

vi.mock('@delfrance/data/hooks', () => ({
  // ⚠️ Discriminated by WHAT THE QUERY WAS BUILT ON, never by call order. This
  // used to be a per-render counter keyed on "the editor calls `useSnapshot`
  // twice, contas-then-links" — true when written, and silently wrong the moment
  // a third caller appeared: `VariacoesAnuncioTable` subscribes once per anúncio
  // (#1142) and, for a legacy listing, with a `null` query. Either way it
  // consumed a slot and shifted every later call by one, swapping contas and
  // links. Tagging is order-free, so a fourth caller cannot break it either.
  useSnapshot: (q: { __col?: string; __grupo?: string } | null) => {
    if (q?.__col === 'integracao') return { data: h.contas, loading: false, error: null };
    if (q?.__col === 'produtoMercadoLivre') return { data: h.links, loading: false, error: null };
    if (q?.__col === 'produtos') return { data: h.filhos, loading: false, error: null };
    // The per-variation table: its group query, or `null` on a legacy listing.
    return { data: h.membros, loading: false, error: null };
  },
  useDocSnapshot: () => ({
    data: { id: 'prod-1', data: h.produtoDoc },
    // Unlike the two `useSnapshot` queries above, this one does NOT hold back the
    // render — the editor paints its buttons and resolves this afterwards, which
    // is the window a publish could be fired in.
    loading: h.produtoLoading,
    error: null,
  }),
}));

vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: h.permitidos.has(bit) }),
}));
vi.mock('@/lib/mercado-livre/client', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/mercado-livre/client')>();
  return { ...actual, useMercadoLivreClient: () => h.client };
});
// ⚠️ Each `ref()` returns a TAGGED base so `useSnapshot` can tell the queries
// apart by what they were built on — see its mock above.
vi.mock('@/lib/data/integracaoCollection', () => ({
  integracaoCollection: { ref: () => ({ __col: 'integracao' }) },
}));
vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: { docRef: () => ({}), ref: () => ({ __col: 'produtos' }) },
}));
// Stubbed like its siblings so the real module's `defineCollection` call never
// runs against the `@delfrance/data` mock above.
vi.mock('@/lib/data/variacaoMercadoLivreLinkCollection', () => ({
  variacaoMercadoLivreLinkCollection: { converter: {} },
}));
// The editor reads `extraData.condicao` (the second input `resolveCondicaoAnuncio`
// uses). Stubbed like its siblings so the real module's `defineCollection` call
// never runs against the `@delfrance/data` mock above.
vi.mock('@/lib/data/produtoExtraDataCollection', () => ({
  produtoExtraDataCollection: { docRef: () => ({}) },
}));
vi.mock('@/lib/data/produtoMercadoLivreLinkCollection', () => ({
  produtoMercadoLivreLinkCollection: { ref: () => ({ __col: 'produtoMercadoLivre' }) },
}));
// The editor reads the produto's tabela de medidas so `TabelaMedidasResumo` can
// compare its guias against the anúncio's category (#1087). Stubbed like its
// siblings so the real module's `defineCollection` call never runs against the
// `@delfrance/data` mock above.
vi.mock('@/lib/data/tabelaDeMedidasCollection', () => ({
  tabelaDeMedidasCollection: { docRef: () => ({ __col: 'tabMedi' }) },
}));
vi.mock('@/lib/produtos/medidas', () => ({
  fetchMedidasParaDimensoes: h.fetchMedidas,
  medidasParaDimensoesQueryKey: (ids: string[]) => ['produto-medidas-dimensoes', ids],
}));
vi.mock('@/lib/mercado-livre/listingDraft', () => ({
  createListingDraft: h.createListingDraft,
  removeListing: h.removeListing,
  descartarAnuncioRemovido: h.descartarAnuncioRemovido,
}));

/**
 * Stub the listing form: it registers a save and exposes the dirty reporter, so
 * a test can drive the two things the editor's action group depends on without
 * rendering a whole RHF form.
 */
vi.mock('./ListingForm', () => ({
  ListingForm: ({
    linkDocId,
    onDirtyChange,
    onLoadingChange,
    registerFlush,
    serverErrors,
    produtoMedidas,
  }: {
    produtoMedidas?: unknown;
    linkDocId: string;
    onDirtyChange: (id: string, dirty: boolean) => void;
    onLoadingChange: (id: string, loading: boolean) => void;
    registerFlush: (id: string, save: ListingSaveFn | null) => void;
    serverErrors?: Record<string, string[]>;
  }) => {
    h.markDirty = onDirtyChange;
    h.markLoading = onLoadingChange;
    // Captured the same way the two reporters above are: the editor merges THREE
    // sources into this prop and a test needs to see the result (#1087).
    h.serverErrors.set(linkDocId, serverErrors ?? {});
    h.medidas.set(linkDocId, produtoMedidas);
    if (!h.saves.has(linkDocId))
      h.saves.set(
        linkDocId,
        vi.fn(async () => h.outcomes.get(linkDocId) ?? 'saved'),
      );
    registerFlush(linkDocId, h.saves.get(linkDocId)! as unknown as ListingSaveFn);
    return <div data-testid={`listing-form-${linkDocId}`} />;
  },
}));

const { MercadoLivreEditor } = await import('./MercadoLivreEditor');

function conta(id: string, nome: string) {
  return { id, data: { nome, tipo: 1, ativo: true } };
}

function link(id: string, over: Partial<ProdutoMercadoLivreLink> = {}) {
  return { id, data: linkFixture({ contaOuterRef: 'documents/integracao/conta-1', ...over }) };
}

function renderEditor() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MantineTestProvider>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </MantineTestProvider>
  );
  render(<MercadoLivreEditor produtoId="prod-1" db={{} as Firestore} />, { wrapper });
}

beforeEach(() => {
  h.contas = [conta('conta-1', 'Loja Principal')];
  h.links = [];
  h.membros = [];
  h.filhos = [];
  h.saves = new Map();
  h.serverErrors = new Map();
  h.outcomes = new Map();
  h.markDirty = null;
  h.markLoading = null;
  h.produtoLoading = false;
  h.produtoDoc = { nome: 'Camiseta Básica', fotos: ['a'], ehUsado: false };
  h.fetchMedidas.mockReset();
  h.fetchMedidas.mockResolvedValue({});
  h.medidas = new Map();
  h.notify.mockClear();
  h.client = {};
  h.createListingDraft.mockClear();
  h.removeListing.mockClear();
  h.descartarAnuncioRemovido.mockClear();
  h.permitidos = new Set([PERM.integracao.write, PERM.produto.delete]);
});

/** Open one account's tab — the panels are lazy, so nothing renders until then. */
async function abrirConta(nome: string) {
  fireEvent.click(await screen.findByRole('tab', { name: new RegExp(nome) }));
}

describe('UPtin', () => {
  const startLabel = 'Migrar para User Products (UPtin)';

  it('places the action between the listing status and fiscal actions and confirms the exact account and item', async () => {
    h.contas.push(conta('conta-2', 'Outra Loja'));
    h.links = [
      link('L-A', { id: 'MLB111' }),
      link('L-B', {
        id: 'MLB222',
        status: 'active',
        contaOuterRef: 'documents/integracao/conta-2',
      }),
      link('L-C', {
        id: 'MLB333',
        status: 'active',
        contaOuterRef: 'documents/integracao/conta-2',
      }),
    ];
    const migrarAnuncio = vi.fn(async () => ({ estado: 'iniciada' }));
    h.client = { migrarAnuncio };
    renderEditor();
    await abrirConta('Outra Loja');
    const listing = await screen.findByTestId('ml-anuncio-L-C');
    const buttons = [...listing.querySelectorAll('button')];
    const start = buttons.find((button) => button.textContent === startLabel)!;
    const index = buttons.indexOf(start);
    expect(buttons[index - 1]?.textContent).toBe('Pausar anúncio');
    expect(buttons[index + 1]?.textContent).toBe('Enviar dados fiscais');
    fireEvent.click(start);
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('MLB333');
    expect(dialog.textContent).toContain('Outra Loja');
    expect(migrarAnuncio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Migrar anúncio' }));
    await waitFor(() =>
      expect(migrarAnuncio).toHaveBeenCalledExactlyOnceWith({
        integracaoId: 'conta-2',
        produtoId: 'prod-1',
        linkDocId: 'L-C',
        acao: 'iniciar',
      }),
    );
  });

  it('uses the check action for a pending link and hides start on drafts and UP links', async () => {
    h.links = [
      link('L-WAIT', { id: 'MLB111', estado: ESTADO_PUBLICACAO_ML.aguardandoMigracao }),
      link('L-UP', { id: '123456', isUserProductModel: true }),
      link('L-DRAFT', { id: null }),
    ];
    const migrarAnuncio = vi.fn(async () => ({ estado: 'pendente' }));
    h.client = { migrarAnuncio };
    renderEditor();
    fireEvent.click(await screen.findByRole('button', { name: 'Verificar migração' }));
    await waitFor(() =>
      expect(migrarAnuncio).toHaveBeenCalledExactlyOnceWith({
        integracaoId: 'conta-1',
        produtoId: 'prod-1',
        linkDocId: 'L-WAIT',
        acao: 'reverificar',
      }),
    );
    expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
  });

  it('requires integration write permission', async () => {
    h.permitidos = new Set([PERM.produto.delete]);
    h.links = [link('L-A', { id: 'MLB111' })];
    renderEditor();
    await screen.findByTestId('ml-anuncio-L-A');
    expect(screen.queryByRole('button', { name: startLabel })).toBeNull();
  });
});

describe('Enviar estoque is offered only for a PUBLISHED listing', () => {
  it('is absent when the conta holds only an unpublished draft', async () => {
    // ⚠️ The bug this pins. A draft from "Preparar anúncio" is a link doc with
    // `id == null`, and the old gate was `contaLinks.length > 0` — so the button
    // rendered and was enabled on a listing the push can do nothing with. The
    // backend answers `sem-id-externo`; offering the action at all was a
    // guaranteed no-op dressed up as a control.
    h.links = [link('L-DRAFT', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-DRAFT')).toBeDefined();
    });
    expect(screen.queryByRole('button', { name: 'Enviar estoque' })).toBeNull();
  });

  it('is present when the conta holds a published listing', async () => {
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Enviar estoque' })).toBeDefined();
    });
  });

  it('treats an EMPTY id as unpublished, exactly like the backend does', async () => {
    // ⚠️ `id != null` was one value looser than `bulkEstoquePlan`, which takes
    // `link.id !== ''` as its test and answers `sem-item-id` otherwise. The
    // schema permits `''` (`z.string().nullable().default(null)`, no `.min(1)`)
    // and the migrated corpus really does carry links stored that way — the
    // value comes from the DATA, not from a second live writer (rule 8: no dual
    // run) — so the dead button survived at one specific value.
    h.links = [link('L-EMPTY', { id: '' })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-EMPTY')).toBeDefined();
    });
    expect(screen.queryByRole('button', { name: 'Enviar estoque' })).toBeNull();
  });

  it('is present when only SOME of the conta listings are published', async () => {
    // `some`, not `every` — a conta holding one live listing and one draft must
    // keep the action for the live one (#781: a conta can hold several).
    h.links = [link('L-DRAFT', { id: null }), link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Enviar estoque' })).toBeDefined();
    });
  });
});

describe('Salvar anúncio sits with the publish action', () => {
  it('is hidden until a listing reports itself dirty', async () => {
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-PUB')).toBeDefined();
    });
    expect(screen.queryByRole('button', { name: /Salvar an/ })).toBeNull();
  });

  it('appears on ANY reported edit, including an attribute-only one', async () => {
    // ⚠️ The regression this fixes. The old button read RHF's `isDirty`, which
    // does not move for an attribute edit (attributes are held beside the form,
    // not as an RHF field) — so editing only attributes left the sole save
    // button greyed out. The editor's `dirtyIds` is fed by
    // `onDirtyChange(id, isDirty || attrDirty)`, which does move.
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());

    act(() => {
      h.markDirty!('L-PUB', true);
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Salvar anúncio' })).toBeDefined();
    });
  });

  it('drives the listing save in BUTTON mode, not flush mode', async () => {
    // Flush mode throws AfterSaveBlockedError for ObjectView; a button click has
    // no outer save to block and must report its own failure instead.
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());
    act(() => {
      h.markDirty!('L-PUB', true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar anúncio' }));
    await waitFor(() => {
      expect(h.saves.get('L-PUB')).toHaveBeenCalledWith('button');
    });
  });

  it('saves EVERY dirty listing in the card, not just the first', async () => {
    // The button is conta-level, beside a conta-level Publicar, and a conta can
    // hold several listings — saving only the first would silently drop the rest.
    h.links = [link('L-A', { id: 'MLB1' }), link('L-B', { id: 'MLB2' })];
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());
    act(() => {
      h.markDirty!('L-A', true);
      h.markDirty!('L-B', true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar anúncios' }));
    await waitFor(() => {
      expect(h.saves.get('L-A')).toHaveBeenCalledWith('button');
    });
    expect(h.saves.get('L-B')).toHaveBeenCalledWith('button');
  });

  it('says so when one listing was silently skipped', async () => {
    // ⚠️ The partial-failure case a per-listing button could not produce. An
    // invalid listing returns SILENTLY (its errors render inline, above this
    // button) while the sibling fires an unqualified green "Anúncio salvo." —
    // so one click that saved half the work reported unqualified success.
    h.links = [link('L-A', { id: 'MLB1' }), link('L-B', { id: 'MLB2' })];
    h.outcomes.set('L-A', 'invalid');
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());
    act(() => {
      h.markDirty!('L-A', true);
      h.markDirty!('L-B', true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar anúncios' }));
    await waitFor(() => {
      expect(h.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          message: '1 de 2 anúncios salvos. Corrija os campos destacados.',
        }),
      );
    });
  });

  it('stays quiet when every listing landed', async () => {
    h.links = [link('L-A', { id: 'MLB1' }), link('L-B', { id: 'MLB2' })];
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());
    act(() => {
      h.markDirty!('L-A', true);
      h.markDirty!('L-B', true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar anúncios' }));
    await waitFor(() => {
      expect(h.saves.get('L-B')).toHaveBeenCalled();
    });
    // Each save showed its own green notification; a summary would be noise.
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('leaves a clean sibling listing alone', async () => {
    h.links = [link('L-A', { id: 'MLB1' }), link('L-B', { id: 'MLB2' })];
    renderEditor();
    await waitFor(() => expect(h.markDirty).not.toBeNull());
    act(() => {
      h.markDirty!('L-A', true);
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Salvar anúncio' }));
    await waitFor(() => {
      expect(h.saves.get('L-A')).toHaveBeenCalledWith('button');
    });
    expect(h.saves.get('L-B')).not.toHaveBeenCalled();
  });
});

describe('the publication facts come before the editable form', () => {
  it('renders the Publicação block above the listing form', async () => {
    // What the operator opens the tab to check — is it live, at what price, what
    // did ML reject — was previously buried under a long form.
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    const form = await screen.findByTestId('listing-form-L-PUB');
    const publicacao = screen.getByText('Publicação');
    // 4 = DOCUMENT_POSITION_FOLLOWING: the form follows the Publicação legend.
    expect(publicacao.compareDocumentPosition(form) & 4).toBeTruthy();
  });
});

/**
 * The write actions were live while the page was still loading.
 *
 * The editor already withholds its whole render until the contas and links
 * snapshots resolve, which made the remaining gap easy to miss: the produto doc,
 * its extraData, the tenant claims and each listing's category attributes all
 * land AFTER the buttons are on screen. A publish fired in that window is built
 * from data nobody saw — and the attribute grid is the worst of them, because it
 * renders EMPTY rather than absent, so a half-loaded form looks complete.
 */
describe('write actions wait for the data they act on', () => {
  // ⚠️ Anchored regexes so neither locator can claim the sibling button, and
  // `.disabled` rather than `toBeEnabled` — this suite loads no jest-dom, so the
  // DOM matchers silently do not exist (`Invalid Chai property`).
  const btn = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const publicar = () => btn(/^Republicar$/);
  const comPrecos = () => btn(/^Republicar e atualizar preços$/);

  beforeEach(() => {
    h.links = [link('ML-DOC-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
  });

  it('disables BOTH publish buttons while the produto doc is still loading', async () => {
    h.produtoLoading = true;
    renderEditor();
    await waitFor(() => expect(publicar().disabled).toBe(true));
    expect(comPrecos().disabled).toBe(true);
  });

  it('enables them once everything has settled', async () => {
    renderEditor();
    await waitFor(() => expect(publicar().disabled).toBe(false));
    expect(comPrecos().disabled).toBe(false);
  });

  it('disables them while a listing reports its attributes in flight', async () => {
    renderEditor();
    await waitFor(() => expect(publicar().disabled).toBe(false));

    act(() => h.markLoading!('ML-DOC-1', true));
    await waitFor(() => expect(publicar().disabled).toBe(true));
    expect(comPrecos().disabled).toBe(true);

    // ...and RELEASES. A gate that never opens is worse than the race it fixes.
    act(() => h.markLoading!('ML-DOC-1', false));
    await waitFor(() => expect(publicar().disabled).toBe(false));
  });

  it('disables them while the produto form is unsaved, and releases them once it is clean', async () => {
    function ComOFormularioDoProduto() {
      const form = useForm({ defaultValues: { nome: 'Camiseta' } });
      return (
        <FormProvider {...form}>
          <input aria-label="Nome do produto" {...form.register('nome')} />
          <MercadoLivreEditor produtoId="prod-1" db={{} as Firestore} />
        </FormProvider>
      );
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MantineTestProvider>
        <QueryClientProvider client={qc}>
          <ComOFormularioDoProduto />
        </QueryClientProvider>
      </MantineTestProvider>,
    );
    await waitFor(() => expect(publicar().disabled).toBe(false));
    const digitar = (value: string) =>
      fireEvent.change(screen.getByLabelText('Nome do produto'), { target: { value } });

    digitar('Camiseta nova');
    expect([publicar().disabled, comPrecos().disabled]).toEqual([true, true]);
    digitar('Camiseta');
    expect([publicar().disabled, comPrecos().disabled]).toEqual([false, false]);
  });

  it('holds the sibling write actions too, not just publish', async () => {
    // They act on the same half-arrived data; gating only publish would leave
    // the same bug one button over. (`Reverificar anúncio` is not asserted here
    // — it renders only for a stock-latched listing, which a published one is
    // not; it takes the same `contaLoading` through `ListingStatusStrip`.)
    h.produtoLoading = true;
    renderEditor();
    await waitFor(() => expect(btn(/^Enviar estoque$/).disabled).toBe(true));
  });

  it('holds Reverificar too, on the latched listing that offers it', async () => {
    h.links = [link('ML-DOC-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.erro })];
    h.produtoLoading = true;
    renderEditor();
    await waitFor(() => expect(btn(/^Reverificar anúncio$/).disabled).toBe(true));
  });
});

/**
 * #798 — publish and price are two calls, and this button is the only thing that
 * makes that split invisible to the operator.
 *
 * A publish deliberately omits `price` from the PUT it sends per listing, so a
 * republish (to fix a photo, a title, an attribute) cannot silently bypass the
 * price flow's "Permitir baixar preços" guard nor 400 on an item with an active
 * ML price automation. The price half rides the SHARED marketplace price rail
 * (#804's `POST /enviar-precos`), not the account-wide job — synchronous, so it
 * reports a per-listing outcome and cannot collide with a running bulk job.
 */
describe('Republicar e atualizar preços', () => {
  const PUBLISHED = { itemId: 'MLB1', estado: 'p', permalink: null, itemIds: ['MLB1'] };
  const PRICED = {
    canal: 'mercado-livre',
    integracaoId: 'conta-1',
    contaNome: null,
    solicitados: 1,
    familias: 1,
    resumo: { enviados: 1, pulados: 0, falhas: 0, naoTentados: 0 },
    listings: [],
    produtosSemEnvio: [],
    pausadoAte: null,
  };

  function wireClient(over: Record<string, unknown> = {}) {
    const publicar = vi.fn(async () => PUBLISHED);
    const enviarPrecos = vi.fn(async () => PRICED);
    h.client = { publicar, enviarPrecos, ...over };
    return { publicar, enviarPrecos };
  }

  it('publishes and THEN prices, through the shared rail, scoped to this produto', async () => {
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const { publicar, enviarPrecos } = wireClient();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Republicar e atualizar preços' }));
    });

    await waitFor(() => expect(enviarPrecos).toHaveBeenCalled());
    expect(publicar).toHaveBeenCalledOnce();
    // `baixarPreco` is FALSE: the first send never lowers a price — a decrease
    // comes back held and the dialog asks. `incluirNaoPublicados` stays `true`,
    // since this is the screen where a silent `NAO_PUBLICADO` skip would report
    // "nenhum anúncio elegível" about a live, selling listing.
    //
    // ⚠️ Deliberately an EXACT object, not `objectContaining`: this asserts the
    // whole request the produto tab sends, so a field silently appearing or
    // vanishing on the way to the backend fails here.
    expect(enviarPrecos).toHaveBeenCalledWith({
      integracaoId: 'conta-1',
      produtoIds: ['prod-1'],
      baixarPreco: false,
      incluirNaoPublicados: true,
    });
  });

  it('does NOT price when the publish failed', async () => {
    // Pricing a listing that failed to publish either 404s or updates the stale
    // version — neither is what the operator asked for.
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const { enviarPrecos } = wireClient({
      publicar: vi.fn(async () => {
        throw new MercadoLivreClientHttpError('falha no Mercado Livre', 500, null);
      }),
    });
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Republicar e atualizar preços' }));
    });

    await waitFor(() => expect(h.notify).toHaveBeenCalled());
    expect(enviarPrecos).not.toHaveBeenCalled();
  });

  it('a 200 carrying only failures is reported as a failure, not a success', async () => {
    // ⚠️ Per-listing failure is DATA on this rail. Treating "no throw" as success
    // would tell the operator the price went out when nothing did.
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    wireClient({
      enviarPrecos: vi.fn(async () => ({
        ...PRICED,
        resumo: { enviados: 0, pulados: 0, falhas: 1, naoTentados: 0 },
      })),
    });
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Republicar e atualizar preços' }));
    });

    await waitFor(() =>
      expect(h.notify).toHaveBeenCalledWith(
        expect.objectContaining({ color: 'yellow', title: 'Nenhum preço enviado' }),
      ),
    );
  });

  it('plain Republicar never touches prices', async () => {
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const { publicar, enviarPrecos } = wireClient();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Republicar' }));
    });

    await waitFor(() => expect(publicar).toHaveBeenCalled());
    expect(enviarPrecos).not.toHaveBeenCalled();
  });

  const TABELA = 'documents/tabelaPrecos/normal';

  /** One listing the ERP wants to sell for LESS than Mercado Livre shows. */
  const RETIDA = {
    produtoId: 'prod-1',
    produtoNome: null,
    variacaoProdutoId: null,
    anuncioId: 'MLB1',
    linkDocId: 'link-1',
    outcome: 'pulado',
    motivo: 'PRECO_ANTIGO_MAIOR',
    mensagem: 'Marque "Permitir baixar preços"',
    preco: null,
    precoAnterior: 200,
    variacoes: null,
  };
  const COM_RETIDA = {
    ...PRICED,
    resumo: { enviados: 0, pulados: 1, falhas: 0, naoTentados: 0 },
    listings: [RETIDA],
  };

  /** A conta with a price table, and a produto priced in it. */
  function comPrecoErp(valor: number) {
    h.contas = [
      { id: 'conta-1', data: { nome: 'Loja Principal', tipo: 1, tabelaNormalOuterRef: TABELA } },
    ];
    h.produtoDoc = { ...h.produtoDoc, precos: { normal: { valor } } };
  }

  async function clicar(nome: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: nome }));
    });
  }

  /** The text of the publish toast, with `Intl`'s no-break spaces made plain. */
  function mensagemDaPublicacao(): string {
    const toast = h.notify.mock.calls
      .map(([n]) => n as { title?: string; message: string })
      .find((n) => n.title === 'Publicado no Mercado Livre');
    return (toast?.message ?? '').replace(/\u00a0/g, ' ');
  }

  it('ASKS before lowering a price, and lowers it only on "Baixar preço"', async () => {
    comPrecoErp(150);
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const enviarPrecos = vi.fn(async (input: { baixarPreco: boolean }) =>
      input.baixarPreco ? PRICED : COM_RETIDA,
    );
    wireClient({ enviarPrecos });
    renderEditor();

    await clicar('Republicar e atualizar preços');

    const dialogo = await screen.findByRole('dialog', { name: 'Baixar o preço no Mercado Livre?' });
    expect((dialogo.textContent ?? '').replace(/\u00a0/g, ' ')).toContain(
      'Anúncio MLB1: de R$ 200,00 para R$ 150,00',
    );
    // Nothing has been lowered yet: one send, and it did not allow a decrease.
    expect(enviarPrecos.mock.calls.map(([i]) => i.baixarPreco)).toEqual([false]);

    await clicar('Baixar preço');

    expect(enviarPrecos.mock.calls.map(([i]) => i.baixarPreco)).toEqual([false, true]);
    expect(enviarPrecos).toHaveBeenLastCalledWith({
      integracaoId: 'conta-1',
      produtoIds: ['prod-1'],
      baixarPreco: true,
      incluirNaoPublicados: true,
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Manter o preço atual" sends nothing more', async () => {
    comPrecoErp(150);
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const enviarPrecos = vi.fn(async () => COM_RETIDA);
    wireClient({ enviarPrecos });
    renderEditor();

    await clicar('Republicar e atualizar preços');
    await screen.findByRole('dialog');
    await clicar('Manter o preço atual');

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(enviarPrecos).toHaveBeenCalledOnce();
  });

  it('an increase, or an equal price, never opens the question', async () => {
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    const { enviarPrecos } = wireClient();
    renderEditor();

    await clicar('Republicar e atualizar preços');

    await waitFor(() => expect(enviarPrecos).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('plain Republicar says the price was NOT sent, with both prices when known', async () => {
    comPrecoErp(189);
    h.links = [
      link('link-1', {
        id: 'MLB1',
        estado: ESTADO_PUBLICACAO_ML.publicado,
        precoPublicado: 149.22,
      }),
    ];
    wireClient();
    renderEditor();

    await clicar('Republicar');

    await waitFor(() =>
      expect(mensagemDaPublicacao()).toContain(
        'O preço não foi enviado: ERP R$ 189,00, anúncio R$ 149,22 (último registrado).',
      ),
    );
    expect(mensagemDaPublicacao()).toContain('“Republicar e atualizar preços”');
  });

  it('the reminder stays off where the price DID go: a first publish, and the paired button', async () => {
    h.links = [link('link-1', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    wireClient();
    renderEditor();
    await clicar('Publicar no Mercado Livre');
    await waitFor(() => expect(mensagemDaPublicacao()).toContain('MLB1'));
    expect(mensagemDaPublicacao()).not.toContain('não foi enviado');

    cleanup();
    h.notify.mockClear();
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    renderEditor();
    await clicar('Republicar e atualizar preços');
    await waitFor(() => expect(mensagemDaPublicacao()).toContain('MLB1'));
    expect(mensagemDaPublicacao()).not.toContain('não foi enviado');
  });

  it('spins ONLY the button that was clicked', async () => {
    // Both actions share one handler, so a bare conta id in the loading state lit
    // up both and the operator could not tell which was running.
    h.links = [link('link-1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado })];
    let release!: () => void;
    wireClient({
      publicar: vi.fn(async () => {
        await new Promise<void>((r) => (release = r));
        return PUBLISHED;
      }),
    });
    renderEditor();

    const paired = screen.getByRole('button', { name: 'Republicar e atualizar preços' });
    const plain = screen.getByRole('button', { name: 'Republicar' });
    fireEvent.click(paired);

    await waitFor(() => expect(paired.getAttribute('data-loading')).toBe('true'));
    expect(plain.getAttribute('data-loading')).not.toBe('true');

    await act(async () => {
      release();
    });
  });

  it('is absent until the conta has a link doc at all', async () => {
    // With NO link doc there is no `category_id`, so publish 422s before writing
    // anything and there would be nothing to price. A rascunho (a link doc with
    // `id == null`) DOES get it — see the next case.
    h.links = [];
    wireClient();
    renderEditor();

    expect(screen.queryByRole('button', { name: /atualizar preços/i })).toBeNull();
  });

  it('a rascunho offers the paired action as a FIRST publish', async () => {
    h.links = [link('link-1', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    wireClient();
    renderEditor();

    expect(screen.getByRole('button', { name: 'Publicar e atualizar preços' })).toBeInstanceOf(
      HTMLButtonElement,
    );
  });
});

describe('"ver no Mercado Livre" for a User-Products listing', () => {
  /** A published UP family: `id` is the family id, which addresses no page. */
  const FAMILIA = { id: '6264141844942250', isUserProductModel: true };

  /**
   * `window.open` is what a real click grants and jsdom does not implement.
   * Returning a handle lets the assertions cover the whole point of the flow:
   * the tab is claimed BEFORE the await, then navigated.
   */
  function stubWindowOpen() {
    const aba = { opener: {} as unknown, location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.fn(() => aba as unknown as Window);
    vi.stubGlobal('open', open);
    return { aba, open };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves the URL from the backend and sends the tab there', async () => {
    h.links = [link('link-1', FAMILIA)];
    const linkAnuncio = vi.fn(async () => ({ url: 'https://www.mercadolivre.com.br/up/MLBU1' }));
    h.client = { linkAnuncio };
    const { aba, open } = stubWindowOpen();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ver no Mercado Livre' }));
    });

    expect(linkAnuncio).toHaveBeenCalledWith({
      integracaoId: 'conta-1',
      produtoId: 'prod-1',
      linkDocId: 'link-1',
    });
    // ⚠️ The tab is claimed with a blank URL at click time — a `window.open`
    // issued after the await has lost the user activation and is popup-blocked.
    // The ORDER is the assertion: opening with the right args proves nothing if
    // it happens once the resolution has already come back.
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(open.mock.invocationCallOrder[0]!).toBeLessThan(
      linkAnuncio.mock.invocationCallOrder[0]!,
    );
    expect(aba.location.replace).toHaveBeenCalledWith('https://www.mercadolivre.com.br/up/MLBU1');
    // Severed by hand: the blank-target form cannot carry `noopener` (that flag
    // makes it return null, and the handle is what navigates the tab).
    expect(aba.opener).toBeNull();
  });

  it('turns into a plain anchor afterwards, so a second click costs nothing', async () => {
    h.links = [link('link-1', FAMILIA)];
    const linkAnuncio = vi.fn(async () => ({ url: 'https://www.mercadolivre.com.br/up/MLBU1' }));
    h.client = { linkAnuncio };
    stubWindowOpen();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ver no Mercado Livre' }));
    });

    const anchor = await screen.findByRole('link', { name: 'ver no Mercado Livre' });
    expect(anchor.getAttribute('href')).toBe('https://www.mercadolivre.com.br/up/MLBU1');
    expect(linkAnuncio).toHaveBeenCalledOnce();
  });

  it('closes the tab and reports the failure instead of leaving it blank', async () => {
    h.links = [link('link-1', FAMILIA)];
    h.client = {
      linkAnuncio: vi.fn(async () => {
        throw new MercadoLivreClientHttpError('O anúncio não existe mais.', 404, null);
      }),
    };
    const { aba } = stubWindowOpen();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ver no Mercado Livre' }));
    });

    expect(aba.close).toHaveBeenCalledOnce();
    expect(aba.location.replace).not.toHaveBeenCalled();
    expect(h.notify).toHaveBeenCalledWith({ color: 'red', message: 'O anúncio não existe mais.' });
  });

  it.each([
    ['a script scheme', 'javascript:alert(1)'],
    ['a data scheme', 'data:text/html,<b>x</b>'],
    ['a path on this origin', '/produtos'],
  ])('closes the tab and offers no anchor when the answer is %s', async (_caso, url) => {
    h.links = [link('link-1', FAMILIA)];
    h.client = { linkAnuncio: vi.fn(async () => ({ url })) };
    const { aba } = stubWindowOpen();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ver no Mercado Livre' }));
    });

    expect(aba.location.replace).not.toHaveBeenCalled();
    expect(aba.close).toHaveBeenCalledOnce();
    expect(h.notify).toHaveBeenCalledWith({
      color: 'red',
      message: 'O Mercado Livre respondeu com um endereço inválido para este anúncio.',
    });
    // Not cached either: the control stays a button, never an anchor.
    expect(screen.queryByRole('link', { name: 'ver no Mercado Livre' })).toBeNull();
    expect(screen.getByRole('button', { name: 'ver no Mercado Livre' })).toBeDefined();
  });

  it('still resolves when the browser refused the tab, leaving an anchor to click', async () => {
    h.links = [link('link-1', FAMILIA)];
    h.client = {
      linkAnuncio: vi.fn(async () => ({ url: 'https://www.mercadolivre.com.br/up/MLBU1' })),
    };
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ver no Mercado Livre' }));
    });

    expect(await screen.findByRole('link', { name: 'ver no Mercado Livre' })).toBeDefined();
  });

  it('a legacy listing needs no round trip at all', async () => {
    h.links = [link('link-1', { id: 'MLB777', isUserProductModel: false })];
    const linkAnuncio = vi.fn();
    h.client = { linkAnuncio };
    renderEditor();

    const anchor = await screen.findByRole('link', { name: 'ver no Mercado Livre' });
    expect(anchor.getAttribute('href')).toBe('https://produto.mercadolivre.com.br/MLB-777');
    expect(linkAnuncio).not.toHaveBeenCalled();
  });
});

/**
 * #1087. ML's policy moderation names a content SECTION (`title`, `category`,
 * `pictures`), and two of those are form controls — so a moderação joins the
 * causa map and the pre-flight refusal on the same inputs instead of growing a
 * fourth channel.
 */
describe('a moderação reaches the control it names', () => {
  const moderacao = (over: Record<string, unknown> = {}) => ({
    nome: 'POOR_QUALITY_THUMBNAIL',
    dataCriacao: null,
    motivo: 'O título infringe nossas políticas.',
    remedio: 'Ajuste o título.',
    secoes: ['title'],
    evidencias: [],
    ...over,
  });

  it('pins a title moderation to the título control', async () => {
    h.links = [
      link('L-MOD', {
        id: 'MLB777',
        moderacoes: [moderacao()],
      } as Partial<ProdutoMercadoLivreLink>),
    ];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-MOD')).toBeDefined();
    });

    expect(h.serverErrors.get('L-MOD')?.title).toEqual(['O título infringe nossas políticas.']);
  });

  /**
   * ⚠️ THE ADDITIVE RULE. `listingCausas.ts` records this repo shipping a banner
   * that depended on the control mapping, and a rejection pinned to a control the
   * form did not render then displayed NOWHERE. Resolving to a control is not the
   * same as being visible on one, so the strip lists the moderation whether or
   * not a control also shows it.
   */
  it('still lists it in the strip, even though a control also shows it', async () => {
    h.links = [
      link('L-MOD', {
        id: 'MLB777',
        moderacoes: [moderacao()],
      } as Partial<ProdutoMercadoLivreLink>),
    ];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-MOD')).toBeDefined();
    });

    expect(h.serverErrors.get('L-MOD')?.title).toBeDefined();
    expect(screen.getByTestId('ml-moderacoes').textContent).toContain('infringe nossas políticas');
  });

  /**
   * `pictures` has no form control — the photos are managed outside this form —
   * which is precisely why the strip cannot depend on the mapping.
   */
  it('leaves the controls untouched for a moderation on the photos', async () => {
    h.links = [
      link('L-FOTO', {
        id: 'MLB777',
        moderacoes: [moderacao({ secoes: ['pictures'] })],
      } as Partial<ProdutoMercadoLivreLink>),
    ];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-FOTO')).toBeDefined();
    });

    expect(h.serverErrors.get('L-FOTO')).toEqual({});
    // …and yet the operator still learns about it.
    expect(screen.getByTestId('ml-moderacoes').textContent).toContain('infringe nossas políticas');
  });

  it('merges a moderation and a causa onto the same control', async () => {
    // They answer different questions — "ML moderated the listing" vs "ML refused
    // this write" — and a listing can legitimately carry both at once.
    h.links = [
      link('L-BOTH', {
        id: 'MLB777',
        moderacoes: [moderacao()],
        causas: [
          {
            code: null,
            causaId: null,
            tipo: ML_CAUSA_TIPO.erro,
            departamento: null,
            mensagem: 'Título muito curto',
            referencias: [],
            campos: ['title'],
          },
        ],
      } as Partial<ProdutoMercadoLivreLink>),
    ];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-BOTH')).toBeDefined();
    });

    expect(h.serverErrors.get('L-BOTH')?.title).toEqual([
      'Título muito curto',
      'O título infringe nossas políticas.',
    ]);
  });

  it('sends no control errors at all for a listing with no moderation', async () => {
    h.links = [link('L-LIMPO', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-LIMPO')).toBeDefined();
    });

    expect(h.serverErrors.get('L-LIMPO')).toEqual({});
    expect(screen.queryByTestId('ml-moderacoes')).toBeNull();
  });
});

describe('publishing names the listing it means', () => {
  const PUBLISHED = { itemId: 'MLB777', estado: 'p', permalink: null, itemIds: ['MLB777'] };

  it('sends the link doc id of the anúncio whose button was clicked', async () => {
    // Without it the backend resolves the account's FIRST link doc, so
    // publishing the second would silently re-publish the first.
    h.links = [link('L-UM', { id: 'MLB111' }), link('L-DOIS', { id: 'MLB222' })];
    const publicar = vi.fn(async () => PUBLISHED);
    h.client = { publicar };
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DOIS')).toBeDefined());

    const segundo = screen.getByTestId('ml-anuncio-L-DOIS');
    await act(async () => {
      fireEvent.click(
        [...segundo.querySelectorAll('button')].find((b) => b.textContent === 'Republicar')!,
      );
    });

    expect(publicar).toHaveBeenCalledWith({
      integracaoId: 'conta-1',
      produtoId: 'prod-1',
      linkDocId: 'L-DOIS',
    });
  });

  it('marks only the listing a blocked publish came from', async () => {
    // A 422 describes ONE publish. Keyed by conta, it painted every sibling
    // listing's fields red for a rejection that was never about them.
    h.links = [link('L-UM', { id: 'MLB111' }), link('L-DOIS', { id: 'MLB222' })];
    h.client = {
      publicar: vi.fn(async () => {
        throw new MercadoLivreClientHttpError('bloqueado', 422, 'ML_PUBLISH_BLOCKED', [
          'produto sem título',
        ]);
      }),
    };
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DOIS')).toBeDefined());

    const segundo = screen.getByTestId('ml-anuncio-L-DOIS');
    await act(async () => {
      fireEvent.click(
        [...segundo.querySelectorAll('button')].find((b) => b.textContent === 'Republicar')!,
      );
    });

    await waitFor(() => expect(segundo.textContent).toContain('produto sem título'));
    expect(screen.getByTestId('ml-anuncio-L-UM').textContent).not.toContain('produto sem título');
  });

  it("spins only the clicked listing's button", async () => {
    // The two publish actions share one handler, and both listings share the
    // account — so the in-flight marker has to name the listing AND the variant.
    h.links = [link('L-UM', { id: 'MLB111' }), link('L-DOIS', { id: 'MLB222' })];
    let solta: (() => void) | null = null;
    h.client = {
      publicar: vi.fn(
        () =>
          new Promise((resolve) => {
            solta = () => resolve(PUBLISHED);
          }),
      ),
    };
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DOIS')).toBeDefined());

    const segundo = screen.getByTestId('ml-anuncio-L-DOIS');
    fireEvent.click(
      [...segundo.querySelectorAll('button')].find((b) => b.textContent === 'Republicar')!,
    );

    await waitFor(() => {
      expect(segundo.querySelector('button[data-loading]')).not.toBeNull();
    });
    // The sibling listing is untouched — same account, different anúncio.
    expect(screen.getByTestId('ml-anuncio-L-UM').querySelector('button[data-loading]')).toBeNull();

    await act(async () => {
      solta?.();
    });
  });
});

describe('Novo anúncio', () => {
  it('creates the FIRST draft on an account that has none', async () => {
    renderEditor();
    fireEvent.click(await screen.findByTestId('ml-novo-anuncio-conta-1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar anúncio' }));
    });

    expect(h.createListingDraft).toHaveBeenCalledWith(
      expect.anything(),
      'prod-1',
      expect.objectContaining({ integracaoId: 'conta-1', modo: 'primeiro' }),
    );
  });

  it('creates an ADDITIONAL draft on an account that already has one', async () => {
    // The mode is decided from what the account holds, not from which button was
    // pressed — there is only one button.
    h.links = [link('L-UM', { id: 'MLB111' })];
    renderEditor();
    fireEvent.click(await screen.findByTestId('ml-novo-anuncio-conta-1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar anúncio' }));
    });

    expect(h.createListingDraft).toHaveBeenCalledWith(
      expect.anything(),
      'prod-1',
      expect.objectContaining({ modo: 'adicional' }),
    );
  });

  it('is offered whether or not the account already has an anúncio', async () => {
    // The old "Preparar anúncio" was gated on `contaLinks.length === 0`, which
    // is exactly what made a second listing impossible to create.
    h.links = [link('L-UM', { id: 'MLB111' })];
    renderEditor();
    expect(await screen.findByTestId('ml-novo-anuncio-conta-1')).toBeDefined();
  });
});

describe('one account at a time', () => {
  it('builds only the account whose tab is open', async () => {
    // Each ListingForm fetches its category metadata and attribute grid, so an
    // account nobody opened must cost nothing.
    h.contas = [conta('conta-1', 'Loja A'), conta('conta-2', 'Loja B')];
    h.links = [
      link('L-UM', { id: 'MLB111' }),
      { id: 'L-DOIS', data: linkFixture({ contaOuterRef: 'documents/integracao/conta-2' }) },
    ];
    renderEditor();

    await waitFor(() => expect(screen.getByTestId('listing-form-L-UM')).toBeDefined());
    expect(screen.queryByTestId('listing-form-L-DOIS')).toBeNull();

    await abrirConta('Loja B');
    await waitFor(() => expect(screen.getByTestId('listing-form-L-DOIS')).toBeDefined());
  });

  it('keeps a hidden account registered for the produto save', async () => {
    // The invariant the whole tab strip rests on: an off-screen account's
    // listings stay mounted, so their save closures stay in the flush registry
    // and the produto's "Salvar alterações" still reaches them.
    h.contas = [conta('conta-1', 'Loja A'), conta('conta-2', 'Loja B')];
    h.links = [
      link('L-UM', { id: 'MLB111' }),
      { id: 'L-DOIS', data: linkFixture({ contaOuterRef: 'documents/integracao/conta-2' }) },
    ];
    const flushRef: { current: (() => Promise<void>) | null } = { current: null };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MantineTestProvider>
        <QueryClientProvider client={qc}>
          <MercadoLivreEditor produtoId="prod-1" db={{} as Firestore} flushRef={flushRef} />
        </QueryClientProvider>
      </MantineTestProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('listing-form-L-UM')).toBeDefined());
    await abrirConta('Loja B');
    await waitFor(() => expect(screen.getByTestId('listing-form-L-DOIS')).toBeDefined());
    // Back to the first account: its listing is now the hidden one.
    await abrirConta('Loja A');

    await act(async () => {
      await flushRef.current?.();
    });

    // BOTH saves ran — the wiring reaches an account that is not on screen.
    //
    // ⚠️ This does NOT guard `keepMountedMode`: under `env="test"` Mantine skips
    // `<Activity>` whatever the mode says, so it would pass with the prop
    // deleted. `ContaTabs.persistence.test.tsx` is what pins that, through a
    // bare provider. This pins the other half — that the registry is keyed and
    // enumerated so a hidden account's listings are actually in it.
    expect(h.saves.get('L-UM')).toHaveBeenCalledWith('flush');
    expect(h.saves.get('L-DOIS')).toHaveBeenCalledWith('flush');
  });
});

describe('Excluir anúncio', () => {
  function botaoExcluir(linkDocId: string) {
    return [...screen.getByTestId(`ml-anuncio-${linkDocId}`).querySelectorAll('button')].find(
      (b) => b.textContent === 'Excluir anúncio',
    );
  }

  it('is offered on a listing that never reached Mercado Livre', async () => {
    h.links = [link('L-DRAFT', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DRAFT')).toBeDefined());

    expect(botaoExcluir('L-DRAFT')).toBeDefined();
  });

  it('is absent on a PUBLISHED listing', async () => {
    // Removing one would orphan a live anúncio: the status sync would stop
    // resolving it, both sweeps would stop reaching it, and its child
    // variação link docs would dangle. Delisting remotely first is #476.
    h.links = [link('L-PUB', { id: 'MLB777' })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-PUB')).toBeDefined());

    expect(botaoExcluir('L-PUB')).toBeUndefined();
  });

  it("is absent without the produto's delete permission, WITH publish still granted", async () => {
    // ⚠️ The discriminating case, and the only one that proves the claim.
    // Firestore gates a `produtoMercadoLivre` doc by the PARENT produto's
    // permissions, so the control follows the rule that would actually reject
    // the write — a different bit from the one gating publish. Revoking both at
    // once would leave this green even if the control were gated on
    // `integracao.write`, so publish is deliberately left granted: Republicar is
    // asserted enabled, and Excluir absent, in the same render.
    h.permitidos = new Set([PERM.integracao.write]);
    h.links = [link('L-DRAFT', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DRAFT')).toBeDefined());

    const bloco = screen.getByTestId('ml-anuncio-L-DRAFT');
    const publicar = [...bloco.querySelectorAll('button')].find(
      (b) => b.textContent === 'Publicar no Mercado Livre',
    );
    expect(publicar).toBeDefined();
    expect(publicar!.disabled).toBe(false);
    expect(botaoExcluir('L-DRAFT')).toBeUndefined();
  });

  it('asks before removing, then removes the listing it was opened for', async () => {
    h.links = [
      link('L-A', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho }),
      link('L-B', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho }),
    ];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-B')).toBeDefined());

    fireEvent.click(botaoExcluir('L-B')!);
    expect(h.removeListing).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    });
    expect(h.removeListing).toHaveBeenCalledWith(expect.anything(), 'prod-1', 'L-B');
  });

  it("drops the listing's blocked-publish issues with the listing", async () => {
    // ⚠️ The FIRST draft on an account takes the integração id as its doc id, so
    // a recreated draft lands on the same `blockedIssues` key. Without the clear,
    // publicar → 422 → excluir → novo anúncio greets the operator with a red
    // alert from a publish that was never attempted on the new draft.
    h.links = [link('L-DRAFT', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    h.client = {
      publicar: vi.fn(async () => {
        throw new MercadoLivreClientHttpError('bloqueado', 422, 'ML_PUBLISH_BLOCKED', [
          'produto sem título',
        ]);
      }),
    };
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DRAFT')).toBeDefined());

    const bloco = screen.getByTestId('ml-anuncio-L-DRAFT');
    await act(async () => {
      fireEvent.click(
        [...bloco.querySelectorAll('button')].find(
          (b) => b.textContent === 'Publicar no Mercado Livre',
        )!,
      );
    });
    await waitFor(() => expect(bloco.textContent).toContain('produto sem título'));

    fireEvent.click(botaoExcluir('L-DRAFT')!);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    });

    // The live snapshot has not dropped the doc in this harness, so the block is
    // still on screen — which is what lets us see that the ISSUES went even
    // though the listing's key did not change.
    await waitFor(() =>
      expect(screen.getByTestId('ml-anuncio-L-DRAFT').textContent).not.toContain(
        'produto sem título',
      ),
    );
  });

  it('says so when the listing was published while the confirm was open', async () => {
    // The race the transaction catches. It is reported, not retried: the doc is
    // a live anúncio now and deleting it is no longer the right action.
    h.links = [link('L-DRAFT', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho })];
    h.removeListing.mockResolvedValueOnce('published' as never);
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-DRAFT')).toBeDefined());

    fireEvent.click(botaoExcluir('L-DRAFT')!);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Excluir' }));
    });

    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        color: 'yellow',
        message: expect.stringContaining('publicado enquanto você confirmava'),
      }),
    );
  });

  /**
   * #1226. The delete's own refusal rests on "removing a PUBLISHED one would
   * orphan a live anúncio" — which is exactly what does NOT hold once ML has
   * removed the listing, and that produto is otherwise stuck for ever.
   */
  it('IS offered on a listing Mercado Livre removed, despite its item id', async () => {
    h.links = [link('L-RM', { id: 'MLB777', estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    expect(botaoExcluir('L-RM')).toBeDefined();
  });

  it('warns that the copy is lost, which the draft wording never had to', async () => {
    // ⚠️ The old modal asserted "Este anúncio nunca foi publicado" — false, and
    // reassuring, on precisely the listing that carries member links and hours
    // of authored copy with it.
    h.links = [link('L-RM', { id: 'MLB777', estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    fireEvent.click(botaoExcluir('L-RM')!);
    const dialogo = screen.getByRole('dialog');
    expect(dialogo.textContent).not.toContain('nunca foi publicado');
    expect(dialogo.textContent).toContain('Descartar anúncio removido');
  });
});

/* ------------------- Descartar anúncio removido (#1226) ------------------- */

describe('Descartar anúncio removido', () => {
  function botaoDescartar(linkDocId: string) {
    return [...screen.getByTestId(`ml-anuncio-${linkDocId}`).querySelectorAll('button')].find(
      (b) => b.textContent === 'Descartar anúncio removido',
    );
  }

  const REMOVIDO = { id: 'MLB777', estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao };

  it('is offered only on a listing Mercado Livre removed', async () => {
    h.links = [
      link('L-RM', REMOVIDO),
      // ⚠️ The near-miss: same ML `status`, a listing still under review — the
      // one that must NOT be written off.
      link('L-REV', { id: 'MLB888', estado: ESTADO_PUBLICACAO_ML.emRevisao }),
      link('L-PUB', { id: 'MLB999' }),
    ];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    expect(botaoDescartar('L-RM')).toBeDefined();
    expect(botaoDescartar('L-REV')).toBeUndefined();
    expect(botaoDescartar('L-PUB')).toBeUndefined();
  });

  it("follows the produto's DELETE permission, not integracao.write", async () => {
    // Same argument as the delete's: it destroys the link doc's ML identity, and
    // Firestore gates the subcollection by the parent produto's permissions.
    // Publish is deliberately left granted so a control gated on the wrong bit
    // would still be visible here.
    h.permitidos = new Set([PERM.integracao.write]);
    h.links = [link('L-RM', REMOVIDO)];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    expect(botaoDescartar('L-RM')).toBeUndefined();
  });

  it('asks before discarding, then discards the listing it was opened for', async () => {
    h.links = [link('L-A', REMOVIDO), link('L-B', REMOVIDO)];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-B')).toBeDefined());

    fireEvent.click(botaoDescartar('L-B')!);
    expect(h.descartarAnuncioRemovido).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    });
    expect(h.descartarAnuncioRemovido).toHaveBeenCalledWith(expect.anything(), 'prod-1', 'L-B');
  });

  it('says so when the listing left the removed state while the confirm was open', async () => {
    // The mirror of the delete's `'published'` race: discarding the identity of
    // a listing that is live again would abandon a real anúncio.
    h.links = [link('L-RM', REMOVIDO)];
    h.descartarAnuncioRemovido.mockResolvedValueOnce('nao-removido' as never);
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    fireEvent.click(botaoDescartar('L-RM')!);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    });

    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        color: 'yellow',
        message: expect.stringContaining('mudou de estado'),
      }),
    );
  });

  it('refuses the republish and says why, rather than round-tripping to a 422', async () => {
    h.links = [link('L-RM', REMOVIDO)];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('ml-anuncio-L-RM')).toBeDefined());

    const bloco = screen.getByTestId('ml-anuncio-L-RM');
    const republicar = [...bloco.querySelectorAll('button')].find(
      (b) => b.textContent === 'Republicar',
    );
    expect(republicar).toBeDefined();
    expect(republicar!.disabled).toBe(true);
    expect(bloco.textContent).toContain('removeu este anúncio');
  });
});

/**
 * The two entry points into `handleReverificar` want different feedback (#1239).
 * Nothing covered this flow before — the older tests only assert the latch
 * button's GATING — so both branches are pinned here.
 */
describe('reverificar — the reason decides what the operator is told', () => {
  const RESULT = {
    estado: ESTADO_PUBLICACAO_ML.pausado,
    status: 'paused',
    subStatus: [],
    enviavel: false,
  };

  function wireReverificar() {
    const reverificarAnuncio = vi.fn(async () => RESULT);
    h.client = { reverificarAnuncio };
    return reverificarAnuncio;
  }

  it('"Consultar motivo" re-checks the listing and does NOT talk about stock', async () => {
    h.links = [
      link('L-MOD', {
        id: 'MLB1',
        estado: ESTADO_PUBLICACAO_ML.pausado,
        status: 'paused',
        sub_status: ['moderation_penalty'],
        moderacoes: null,
      }),
    ];
    const reverificarAnuncio = wireReverificar();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consultar motivo' }));
    });

    expect(reverificarAnuncio).toHaveBeenCalledWith({
      integracaoId: 'conta-1',
      produtoId: 'prod-1',
      linkDocId: 'L-MOD',
    });
    const shown = h.notify.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(shown?.message).not.toContain('estoque');
  });

  /**
   * ⚠️ The stock wording must survive untouched on its own button. It is correct
   * there and only there — the latch IS about stock.
   */
  it('the latch button keeps its stock wording', async () => {
    h.links = [link('L-LATCH', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.erro })];
    wireReverificar();
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reverificar anúncio' }));
    });

    const shown = h.notify.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(shown?.message).toContain('estoque');
  });
});

/**
 * The per-variation table is rendered by `AnuncioBlock`, so only a test that
 * drives the whole tab proves it is actually WIRED — its own spec renders the
 * component directly and would stay green if nothing ever mounted it.
 */
describe('variações de uma família User-Products (#1142)', () => {
  const membro = (over: Record<string, unknown> = {}) => ({
    itemId: 'MLB-A',
    produtoVariacaoOuterRef: 'documents/produtos/child-1',
    produtoMercadoLivreOuterRef: 'documents/produtos/prod-1/produtoMercadoLivre/L-FAM',
    sku: 'CAM-AZ-M',
    attributes: [{ id: 'COLOR', name: 'Cor', value_name: 'Azul' }],
    status: 'active',
    sub_status: [],
    moderacoes: null,
    ...over,
  });

  it('lists each member under the anúncio it belongs to', async () => {
    h.links = [link('L-FAM', { id: '6264141844942250', isUserProductModel: true })];
    h.membros = [
      { id: 'v1', data: membro() },
      {
        id: 'v2',
        data: membro({
          itemId: 'MLB-B',
          sku: 'CAM-VD-G',
          attributes: [{ id: 'COLOR', name: 'Cor', value_name: 'Verde' }],
          status: 'paused',
        }),
      },
    ];
    renderEditor();

    expect(await screen.findByText('Variações no Mercado Livre')).toBeDefined();
    expect(screen.getByText('Cor: Azul')).toBeDefined();
    expect(screen.getByText('Cor: Verde')).toBeDefined();
  });

  it('links the família\'s "ver no Mercado Livre" to a live member, with no round trip', async () => {
    // The production case: ML stopped resolving the stored família id, so the
    // backend answered "o anúncio não existe mais" while every member's own link
    // in the table opened fine. With the members on hand, the parent link is a
    // plain anchor to one of them — an ACTIVE one, never the paused MLB-A.
    h.links = [link('L-FAM', { id: '6264141844942250', isUserProductModel: true })];
    h.membros = [
      { id: 'v1', data: membro({ itemId: 'MLB-1', status: 'paused' }) },
      { id: 'v2', data: membro({ itemId: 'MLB-2', status: 'active' }) },
    ];
    const linkAnuncio = vi.fn();
    h.client = { linkAnuncio };
    renderEditor();

    const strip = await screen.findByText('Anúncio 6264141844942250');
    const anchor = within(strip.parentElement!).getByRole('link', {
      name: 'ver no Mercado Livre',
    });
    expect(anchor.getAttribute('href')).toBe('https://produto.mercadolivre.com.br/MLB-2');
    expect(screen.queryByRole('button', { name: 'ver no Mercado Livre' })).toBeNull();
    expect(linkAnuncio).not.toHaveBeenCalled();
  });

  it('shows nothing for a LEGACY listing, whose variations are not listings', async () => {
    h.links = [link('L-LEG', { id: 'MLB1', isUserProductModel: false })];
    h.membros = [{ id: 'v1', data: membro() }];
    renderEditor();

    await waitFor(() => {
      expect(screen.getByTestId('listing-form-L-LEG')).toBeDefined();
    });
    expect(screen.queryByText('Variações no Mercado Livre')).toBeNull();
  });

  it('a família re-check reports HOW MANY variations were re-read', async () => {
    // The title only ever shows the FOLD, so without this the operator cannot
    // tell a família from a simple anúncio — nor that the status above is a
    // summary of several listings.
    h.links = [
      link('L-FAM', {
        id: '6264141844942250',
        isUserProductModel: true,
        estado: ESTADO_PUBLICACAO_ML.erro,
      }),
    ];
    h.client = {
      reverificarAnuncio: vi.fn(async () => ({
        estado: ESTADO_PUBLICACAO_ML.publicado,
        status: 'active',
        subStatus: [],
        enviavel: true,
        membros: [
          {
            itemId: 'MLB-A',
            memberDocId: 'v1',
            lido: true,
            status: 'active',
            subStatus: [],
            enviavel: true,
          },
          {
            itemId: 'MLB-B',
            memberDocId: 'v2',
            lido: false,
            status: null,
            subStatus: null,
            enviavel: false,
          },
        ],
      })),
    };
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reverificar anúncio' }));
    });

    const shown = h.notify.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(shown?.message).toContain('2 variações reverificadas');
    // ⚠️ A member ML could not answer for keeps its stored status, so a silent
    // partial refresh would read as a complete one.
    expect(shown?.message).toContain('1 não respondeu');
  });

  it('a SIMPLE listing gets no variation preamble', async () => {
    h.links = [link('L-SIMPLES', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.erro })];
    h.client = {
      reverificarAnuncio: vi.fn(async () => ({
        estado: ESTADO_PUBLICACAO_ML.publicado,
        status: 'active',
        subStatus: [],
        enviavel: true,
      })),
    };
    renderEditor();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reverificar anúncio' }));
    });

    const shown = h.notify.mock.calls.at(-1)?.[0] as { message: string } | undefined;
    expect(shown?.message).not.toContain('variaç');
  });
});

/**
 * Pausar / Reativar — the only lifecycle control this app has over a LIVE
 * listing (#476 closed by decision: deleting a produto leaves the marketplace
 * untouched, so an operator's way to take an anúncio off the air is here).
 *
 * ⚠️ Which control is offered is `acaoStatusAnuncio` in `packages/schemas`, the
 * SAME predicate the backend route refuses by. These tests pin the WIRING —
 * that the label follows the link's stored state, that a pause is confirmed and
 * a reactivate is not, and that the toast repeats the backend's wording rather
 * than the request. The predicate's own rungs are pinned beside it.
 */
describe('Pausar / Reativar anúncio', () => {
  const pausarBtn = () => screen.queryByRole('button', { name: /^Pausar anúncio$/ });
  const reativarBtn = () => screen.queryByRole('button', { name: /^Reativar anúncio$/ });

  const RESPOSTA = (over: Record<string, unknown> = {}) => ({
    canal: 'mercado-livre',
    integracaoId: 'conta-1',
    acao: 'pausar',
    solicitados: 1,
    familias: 1,
    resumo: { aplicados: 1, pulados: 0, falhas: 0, naoTentados: 0 },
    listings: [{ mensagem: 'Anúncio pausado.', outcome: 'enviado' }],
    produtosSemAnuncio: [],
    pausadoAte: null,
    ...over,
  });

  it('offers Pausar on a live listing and Reativar on a paused one', async () => {
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado, status: 'active' }),
    ];
    renderEditor();
    await waitFor(() => expect(pausarBtn()).toBeDefined());
    expect(reativarBtn()).toBeNull();

    cleanup();
    h.links = [link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.pausado, status: 'paused' })];
    renderEditor();
    await waitFor(() => expect(reativarBtn()).not.toBeNull());
    expect(pausarBtn()).toBeNull();
  });

  it('offers NEITHER on a draft or a cancelled listing', async () => {
    h.links = [link('L1', { id: null, estado: ESTADO_PUBLICACAO_ML.rascunho, status: null })];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('listing-form-L1')).toBeDefined());
    expect(pausarBtn()).toBeNull();
    expect(reativarBtn()).toBeNull();

    cleanup();
    // `closed` is TERMINAL on ML — both directions would only earn a 400.
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.cancelado, status: 'closed' }),
    ];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('listing-form-L1')).toBeDefined());
    expect(pausarBtn()).toBeNull();
    expect(reativarBtn()).toBeNull();
  });

  it('is absent while ML is mid-UPtin-migration, despite a live stored status', async () => {
    // ⚠️ `stampAguardandoMigracao` writes `estado` ALONE, so the link carries a
    // stale `status: 'active'` — the shape that looks most eligible. ML 404s any
    // change to a migrating item and the backend's 404 branch records `closed`,
    // dropping the produto out of both ML sweeps.
    h.links = [
      link('L1', {
        id: 'MLB1',
        estado: ESTADO_PUBLICACAO_ML.aguardandoMigracao,
        status: 'active',
      }),
    ];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('listing-form-L1')).toBeDefined());
    expect(pausarBtn()).toBeNull();
    expect(reativarBtn()).toBeNull();
  });

  it('is absent without `integracao.write` — the bit the backend route enforces', async () => {
    h.permitidos = new Set([PERM.produto.delete]);
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado, status: 'active' }),
    ];
    renderEditor();
    await waitFor(() => expect(screen.getByTestId('listing-form-L1')).toBeDefined());
    expect(pausarBtn()).toBeNull();
  });

  it('CONFIRMS a pause before calling ML, and sends `pausar` for this listing only', async () => {
    const definir = vi.fn().mockResolvedValue(RESPOSTA());
    h.client = { definirStatusAnuncios: definir };
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado, status: 'active' }),
    ];
    renderEditor();
    await waitFor(() => expect(pausarBtn()).not.toBeNull());

    fireEvent.click(pausarBtn()!);
    // The click alone must not reach ML — a pause stops a live sale.
    expect(definir).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByRole('button', { name: /^Pausar$/ }));
    await waitFor(() => expect(definir).toHaveBeenCalledTimes(1));
    expect(definir.mock.calls[0]![0]).toMatchObject({
      integracaoId: 'conta-1',
      acao: 'pausar',
      linkDocId: 'L1',
      produtoIds: ['prod-1'],
    });
  });

  it('reactivates WITHOUT a confirm — the safe direction, and the way back', async () => {
    const definir = vi
      .fn()
      .mockResolvedValue(
        RESPOSTA({ acao: 'reativar', listings: [{ mensagem: 'Anúncio reativado.' }] }),
      );
    h.client = { definirStatusAnuncios: definir };
    h.links = [link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.pausado, status: 'paused' })];
    renderEditor();
    await waitFor(() => expect(reativarBtn()).not.toBeNull());

    fireEvent.click(reativarBtn()!);
    await waitFor(() => expect(definir).toHaveBeenCalledTimes(1));
    expect(definir.mock.calls[0]![0]).toMatchObject({ acao: 'reativar' });
  });

  it('repeats the BACKEND’s wording, plus the save-reactivates warning', async () => {
    const definir = vi.fn().mockResolvedValue(RESPOSTA());
    h.client = { definirStatusAnuncios: definir };
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado, status: 'active' }),
    ];
    renderEditor();
    await waitFor(() => expect(pausarBtn()).not.toBeNull());
    fireEvent.click(pausarBtn()!);
    fireEvent.click(await screen.findByRole('button', { name: /^Pausar$/ }));

    await waitFor(() => expect(h.notify).toHaveBeenCalled());
    const toast = h.notify.mock.calls.at(-1)![0] as { color: string; message: string };
    expect(toast.color).toBe('green');
    expect(toast.message).toContain('Anúncio pausado.');
    // ⚠️ The half that must never be dropped: `buildItemPayload` sends
    // `status: 'active'` on every update, so an ordinary save undoes this.
    expect(toast.message).toContain('reativa no Mercado Livre');
  });

  it('does NOT claim success when ML applied nothing', async () => {
    // The row is the backend's, and it already says what ML reported. Inventing
    // "Anúncio pausado" from the REQUEST is the failure this pins.
    const definir = vi.fn().mockResolvedValue(
      RESPOSTA({
        resumo: { aplicados: 0, pulados: 0, falhas: 1, naoTentados: 0 },
        listings: [{ mensagem: 'O Mercado Livre não aceitou pausado nenhum anúncio.' }],
      }),
    );
    h.client = { definirStatusAnuncios: definir };
    h.links = [
      link('L1', { id: 'MLB1', estado: ESTADO_PUBLICACAO_ML.publicado, status: 'active' }),
    ];
    renderEditor();
    await waitFor(() => expect(pausarBtn()).not.toBeNull());
    fireEvent.click(pausarBtn()!);
    fireEvent.click(await screen.findByRole('button', { name: /^Pausar$/ }));

    await waitFor(() => expect(h.notify).toHaveBeenCalled());
    const toast = h.notify.mock.calls.at(-1)![0] as { color: string; message: string };
    expect(toast.color).toBe('red');
    expect(toast.message).not.toContain('reativa no Mercado Livre');
  });
});

describe('a kit shows the weight and box COMPUTED from its components (#2358)', () => {
  const ERRADO = {
    pesoBrutoKg: 99,
    pesoLiquidoKg: 99,
    alturaCm: 99,
    larguraCm: 99,
    profundidadeCm: 99,
  };
  const componente = (over: Record<string, unknown>) => ({
    pesoBrutoKg: 0.2,
    pesoLiquidoKg: 0.18,
    alturaCm: 2,
    larguraCm: 20,
    profundidadeCm: 30,
    paiId: null,
    ehKit: false,
    componentesKit: null,
    ...over,
  });
  const RECEITA = { 'comp-a': { quantidade: 2, limitarEstoque: true } };

  it('passes the computed values, flagged as a kit — never the stored 99s', async () => {
    h.produtoDoc = { nome: 'Kit', fotos: ['a'], ehKit: true, componentesKit: RECEITA, ...ERRADO };
    h.fetchMedidas.mockResolvedValue({
      'prod-1': componente({ ehKit: true, componentesKit: RECEITA, ...ERRADO }),
      'comp-a': componente({}),
    });
    h.links = [link('L-K', { id: 'MLB1' })];
    renderEditor();
    await abrirConta('Loja Principal');

    await waitFor(() => {
      expect(h.medidas.get('L-K')).toMatchObject({
        pesoBrutoKg: 0.4,
        pesoLiquidoKg: 0.36,
        calculadoDoKit: { recusa: null },
      });
    });
    expect(JSON.stringify(h.medidas.get('L-K'))).not.toMatch(/99/);
    expect(h.fetchMedidas).toHaveBeenCalledWith(expect.anything(), ['prod-1']);
  });

  it('a kit with no computable box carries the refusal, naming the components', async () => {
    h.produtoDoc = { nome: 'Kit', fotos: ['a'], ehKit: true, componentesKit: RECEITA, ...ERRADO };
    h.fetchMedidas.mockResolvedValue({
      'prod-1': componente({ ehKit: true, componentesKit: RECEITA, ...ERRADO }),
      'comp-a': componente({ alturaCm: null }),
    });
    h.links = [link('L-K', { id: 'MLB1' })];
    renderEditor();
    await abrirConta('Loja Principal');

    await waitFor(() => {
      expect(h.medidas.get('L-K')).toMatchObject({
        alturaCm: null,
        pesoLiquidoKg: null,
        calculadoDoKit: { recusa: expect.stringContaining('comp-a') },
      });
    });
  });

  describe('a kit FAMILY (recipes on the variations) shows what publish sends for THAT listing model', () => {
    const KIT_P = { 'comp-p': { quantidade: 1, limitarEstoque: true } };
    const KIT_G = { 'comp-g': { quantidade: 1, limitarEstoque: true } };
    function familia() {
      // The root: `ehKit`, NO recipe of its own, a stale imported 9.9 kg / 99 cm.
      h.produtoDoc = {
        nome: 'Kit',
        fotos: ['a'],
        ehKit: true,
        componentesKit: null,
        paiId: null,
        pesoBrutoKg: 9.9,
        pesoLiquidoKg: 9.9,
        alturaCm: 99,
        larguraCm: 99,
        profundidadeCm: 99,
      };
      h.filhos = [
        { id: 'K-P', data: { nome: 'Kit P', paiId: 'prod-1', componentesKit: KIT_P } },
        { id: 'K-G', data: { nome: 'Kit G', paiId: 'prod-1', componentesKit: KIT_G } },
      ];
      const mapa = {
        'prod-1': componente({ ehKit: true, componentesKit: null, ...ERRADO }),
        'K-P': componente({ paiId: 'prod-1', componentesKit: KIT_P, ...ERRADO }),
        'K-G': componente({ paiId: 'prod-1', componentesKit: KIT_G, ...ERRADO }),
        'comp-p': componente({ pesoBrutoKg: 0.3, pesoLiquidoKg: 0.25, ...caixa(2, 20, 25) }),
        'comp-g': componente({ pesoBrutoKg: 0.8, pesoLiquidoKg: 0.7, ...caixa(8, 25, 30) }),
      };
      h.fetchMedidas.mockResolvedValue(mapa);
      return mapa;
    }
    const caixa = (a: number, l: number, p: number) => ({
      alturaCm: a,
      larguraCm: l,
      profundidadeCm: p,
    });

    it('legacy `variations[]`: the heaviest member’s computed values — never the root’s stored 9.9 / 99', async () => {
      const mapa = familia();
      // K-G is both the heaviest AND the largest member, so the envelope is its box.
      const kg = dimensoesEfetivas('K-G', mapa as Parameters<typeof dimensoesEfetivas>[1]);
      if (kg.origem !== 'kit') throw new Error('K-G must compute');
      h.links = [link('L-LEG', { id: 'MLB1', isUserProductModel: false })];
      renderEditor();
      await abrirConta('Loja Principal');
      await waitFor(() =>
        expect(h.medidas.get('L-LEG')).toMatchObject({
          pesoBrutoKg: 0.8,
          pesoLiquidoKg: 0.7,
          alturaCm: kg.dimensoes.alturaCm,
          larguraCm: kg.dimensoes.larguraCm,
          profundidadeCm: kg.dimensoes.profundidadeCm,
          calculadoDoKit: { recusa: null, nota: expect.stringMatching(/único pacote/) },
        }),
      );
      expect(JSON.stringify(h.medidas.get('L-LEG'))).not.toMatch(/9\.9|99/);
      expect(h.fetchMedidas).toHaveBeenCalledWith(expect.anything(), ['prod-1', 'K-P', 'K-G']);
    });

    it('User Products: the root’s own values, captioned as what non-kit members inherit', async () => {
      familia();
      h.links = [link('L-UP', { id: 'MLB2', isUserProductModel: true })];
      renderEditor();
      await abrirConta('Loja Principal');
      await waitFor(() =>
        expect(h.medidas.get('L-UP')).toMatchObject({
          calculadoDoKit: { recusa: null, nota: expect.stringMatching(/Cada variação kit/) },
        }),
      );
    });
  });

  it('near-miss: a non-kit shows its own fields and reads nothing', async () => {
    h.produtoDoc = { nome: 'Camiseta', fotos: ['a'], ...ERRADO, componentesKit: RECEITA };
    h.links = [link('L-N', { id: 'MLB1' })];
    renderEditor();
    await abrirConta('Loja Principal');

    await waitFor(() => {
      expect(h.medidas.get('L-N')).toEqual({
        alturaCm: 99,
        larguraCm: 99,
        profundidadeCm: 99,
        pesoBrutoKg: 99,
        pesoLiquidoKg: 99,
      });
    });
    expect(h.fetchMedidas).not.toHaveBeenCalled();
  });
});
