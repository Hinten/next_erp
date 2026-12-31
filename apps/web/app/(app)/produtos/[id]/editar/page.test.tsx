import {
  Children,
  isValidElement,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
} from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { initializeApp } from 'firebase/app';
import { getFirestore, queryEqual, type Query } from 'firebase/firestore';
import { FormProvider, useForm, type FieldValues, type Resolver } from 'react-hook-form';
import { buildQuery, limit, whereEqual } from '@delfrance/data';
import {
  AfterSaveBlockedError,
  FieldRenderer,
  extractFieldsFromSchema,
  type FieldConfig,
  type FieldRenderProps,
} from '@delfrance/ui';
import { CAMPO_MUDANCAS_REFERENCIAS, CAMPO_REFERENCIAS } from '@/lib/produtos/fotosReferencia';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { MENSAGEM_RASCUNHO_SHOPEE_PENDENTE } from '@/lib/produtos/rascunhoShopeePendente';

/**
 * `/produtos/[id]/editar` — step 19's two web pieces (#1527, reconcile §2.10):
 *
 *  1. `deriveOnSave` switches «É kit virtual» off when «É kit» is off (O-8;
 *     M159's editar half, also pinned end-to-end by `produto-kit.cadastros`); the
 *     save transaction's `deriveTransactionPatch` re-applies the rule over the
 *     STORED doc, which is what holds when the form was painted from a stale
 *     cache copy — and the children kit-status sync reads the flip from that
 *     same transaction (`committed`), never from the form;
 *  2. the «É kit» field's NON-BLOCKING Shopee notice is fed by
 *     `useKitNativoShopee` over the kit ROOT (`paiId ?? id`) — the link decides,
 *     never the produto's `ehKitVirtual` (R-v; M160's page half).
 *
 * Plus #1911's leave-guard for the Shopee DRAFTS (P10, DC §2.8): the tab's
 * `onDirtyChange` arms `extraDirty`, and `onAfterSave` stops the navigation
 * AFTER the Mercado Livre flush — never flushing a draft.
 *
 * Plus the edit-only Amazon (step 9) and Loja Integrada (step 11) tabs: their
 * anchors never reach the produto write, and what the page hands them. Text typed in the Loja
 * Integrada one and not sent arms the same leave-guard and the same stop.
 *
 * `ObjectView` is stubbed to capture its props; only the I/O edges are doubled
 * (the snapshot hooks, the kit-status use-case, the Shopee link hook, the
 * channel tabs).
 */

interface Capturado {
  title?: ReactNode;
  schema?: { shape: Record<string, unknown> };
  sections?: string[];
  excludedFields?: string[];
  transientFields?: string[];
  canEdit?: boolean;
  canDelete?: boolean;
  extraDirty?: boolean;
  fields?: Record<string, FieldConfig>;
  transactionWrites?: (id: string, values: Record<string, unknown>) => unknown[];
  validate?: (values: Record<string, unknown>, context: never) => readonly unknown[];
  deriveOnSave?: (values: Record<string, unknown>) => Record<string, unknown>;
  deriveTransactionPatch?: (
    current: Record<string, unknown> | null,
    patch: Record<string, unknown>,
  ) => Record<string, unknown>;
  onAfterSave?: (
    id: string,
    values: Record<string, unknown>,
    committed?: { before: Record<string, unknown> | null; patch: Record<string, unknown> },
  ) => Promise<void>;
}

interface Snap {
  data: { id: string; data: Record<string, unknown> } | null;
  loading: boolean;
  error: undefined;
  fromCache: boolean;
}

const h = vi.hoisted(() => ({
  captured: null as Capturado | null,
  /** `produtos/{id}` → the doc-snapshot the page reads. */
  docs: new Map<string, Record<string, unknown>>(),
  /** Every root id the page asked `useKitNativoShopee` about, in order. */
  raizes: [] as (string | null)[],
  /** What the stubbed link hook answers. */
  temKitNativo: false,
  propagacoes: [] as Record<string, unknown>[],
  /** How many of the next propagations the stubbed use-case fails. */
  falhasDePropagacao: 0,
  /** The props the page handed the (stubbed) Shopee tab, last render. */
  shopeeTab: null as Record<string, unknown> | null,
  /** The props the page handed the (stubbed) Mercado Livre tab, last render. */
  mlTab: null as Record<string, unknown> | null,
  /** The props the page handed the (stubbed) Amazon tab, last render. */
  amazonTab: null as Record<string, unknown> | null,
  /** The props the page handed the (stubbed) Loja Integrada tab, last render. */
  liTab: null as Record<string, unknown> | null,
  /** A new produto's doc is still loading: the hook keeps the last one's meanwhile. */
  carregandoDoc: false,
  /**
   * The STORED variation children the page's `paiId == p1` query answers
   * (KNOWN #9 round 2); every other live query answers `[]`. Replace the
   * array (never mutate it) so the page's memo sees a new emission.
   */
  filhos: [] as { id: string; data: Record<string, unknown> }[],
  /** Whether that children answer came from the browser's cache. */
  filhosDoCache: false,
  /** That answer as last given: one object until it changes, as the hook keeps it. */
  snapDosFilhos: null as { data: unknown; fromCache: boolean } | null,
  /** One instance each, as in the app: a new one per render would rebuild every memo. */
  vazio: [] as never[],
  storage: {},
  mcp: false,
  parentChildren: [] as { id: string; data: Record<string, unknown> }[],
  replace: vi.fn(),
  /** The server re-read of a kit's variations, after every write. */
  exigirComposicao: vi.fn(async (_db: unknown, _id: string) => {}),
}));

vi.mock('@delfrance/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/ui')>()),
  ObjectView: (props: Capturado) => {
    h.captured = props;
    return null;
  },
}));
vi.mock('@/lib/erp-mcp/enabled', () => ({ ERP_MCP_ENABLED: true }));
vi.mock('@/lib/erp-mcp/useErpMcp', () => ({
  useErpMcp: () => ({ allowed: h.mcp, loading: false }),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'p1' }),
  useRouter: () => ({ replace: h.replace, push: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u1' } }),
  usePermission: () => ({ allowed: true }),
}));
vi.mock('@/lib/firebase/client', () => ({
  getFirebaseFirestore: () => db,
  getFirebaseStorage: () => h.storage,
}));
vi.mock('@delfrance/data/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
  useSnapshot: (q: Query | null) => {
    const filhos = q !== null && queryEqual(q, consultaDosFilhos());
    const snap = {
      data: filhos
        ? h.filhos
        : q &&
            queryEqual(
              q,
              buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', 'root'), limit(2)]),
            )
          ? h.parentChildren
          : h.vazio,
      loading: false,
      error: undefined,
      fromCache: filhos && h.filhosDoCache,
    };
    if (!filhos) return snap;
    const antes = h.snapDosFilhos;
    if (antes?.data === snap.data && antes.fromCache === snap.fromCache) return antes;
    h.snapDosFilhos = snap;
    return snap;
  },
  useDocSnapshot: (ref: { path: string } | null): Snap => {
    const data = ref ? h.docs.get(ref.path) : undefined;
    return {
      data: ref && data ? { id: ref.path.split('/').at(-1)!, data } : null,
      loading: h.carregandoDoc,
      error: undefined,
      fromCache: false,
    };
  },
}));
vi.mock('@delfrance/data/produto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/produto')>()),
  propagateKitStatusToChildren: async (
    _port: unknown,
    _id: string,
    status: Record<string, unknown>,
  ) => {
    h.propagacoes.push(status);
    if (h.falhasDePropagacao > 0) {
      h.falhasDePropagacao -= 1;
      throw new Error('rede caiu no meio da propagação');
    }
    return [];
  },
}));
vi.mock('@/lib/produtos/kitChildren', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/produtos/kitChildren')>()),
  exigirComposicaoDasVariacoes: h.exigirComposicao,
}));
// The component editor reads each component's produto from the server; the Kit
// tab's own behaviour (the grid, the refusal message) does not need it.
vi.mock('../../_components/KitManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../_components/KitManager')>()),
  KitManager: () => null,
}));
vi.mock('../../_components/shopee/ShopeeTab', () => ({
  ShopeeTab: (props: Record<string, unknown>) => {
    h.shopeeTab = props;
    return <div data-testid="shopee-tab-stub" />;
  },
}));
vi.mock('../../_components/mercado-livre/MercadoLivreTab', () => ({
  MercadoLivreTab: (props: Record<string, unknown>) => {
    h.mlTab = props;
    return <div data-testid="ml-tab-stub" />;
  },
}));
vi.mock('../../_components/amazon/AmazonVinculosTab', () => ({
  AmazonVinculosTab: (props: Record<string, unknown>) => {
    h.amazonTab = props;
    return <div data-testid="amazon-tab-stub" />;
  },
}));
vi.mock('../../_components/loja-integrada/LojaIntegradaTab', () => ({
  LojaIntegradaTab: (props: Record<string, unknown>) => {
    h.liTab = props;
    return <div data-testid="li-tab-stub" />;
  },
}));
vi.mock('@/lib/shopee/kitNativo', () => ({
  useKitNativoShopee: (_db: unknown, raiz: string | null) => {
    h.raizes.push(raiz);
    return { temKitNativo: raiz !== null && h.temKitNativo, carregando: false };
  },
}));

const db = getFirestore(
  initializeApp({ projectId: 'demo-produto-editar' }, 'produto-editar'),
  'default',
);
/** The page's children query, built as the page builds it. */
const consultaDosFilhos = () =>
  buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', 'p1')]);

import EditarProdutoPage from './page';
import { produtoCollection } from '@/lib/data/produtoCollection';
import {
  SECTION_AMAZON,
  SECTION_LOJA_INTEGRADA,
  SECTION_SHOPEE,
  produtoObjectViewSchema,
} from '../../_components/produtoFields';
import type { VariationConversion, VariationRow } from '../../_components/VariationManager';
import {
  KitVariacoesManager,
  type ComposicaoDasVariacoes,
  type KitVariacoesManagerProps,
} from '../../_components/KitVariacoesManager';

/** Mounts the page; the returned function re-renders it (a new `h.filhos` emission reaches it). */
function montar(): () => void {
  h.captured = null;
  const arvore = () => (
    <MantineTestProvider>
      <EditarProdutoPage />
    </MantineTestProvider>
  );
  const { rerender } = render(arvore());
  return () => rerender(arvore());
}

function capturado(): Capturado {
  if (!h.captured) throw new Error('the page rendered no ObjectView');
  return h.captured;
}

/** Render the page's «É kit» input as ObjectView would, with the form's value and error. */
function renderEhKit(value: boolean, error?: string): void {
  const renderInput = capturado().fields?.ehKit?.renderInput;
  if (!renderInput) throw new Error('the page overrides no «É kit» input');
  const props: FieldRenderProps = {
    name: 'ehKit',
    label: 'É kit',
    value,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    error,
    descriptor: {} as FieldRenderProps['descriptor'],
  };
  render(<MantineTestProvider>{renderInput(props) as ReactNode}</MantineTestProvider>);
}

const aviso = () => screen.queryByTestId('aviso-kit-nativo-shopee');

beforeEach(() => {
  h.docs.clear();
  h.raizes.length = 0;
  h.temKitNativo = false;
  h.propagacoes.length = 0;
  h.falhasDePropagacao = 0;
  h.shopeeTab = null;
  h.mlTab = null;
  h.amazonTab = null;
  h.liTab = null;
  h.carregandoDoc = false;
  h.filhos = [];
  h.filhosDoCache = false;
  h.parentChildren = [];
  h.replace.mockClear();
});

it('opens with the product settings in Dados gerais and ends with Histórico', () => {
  montar();

  const { sections, fields } = capturado();
  expect(sections?.[0]).toBe('Dados gerais');
  expect(sections?.at(-1)).toBe('Histórico');
  expect(fields).toMatchObject({
    ofereceFreteGratis: { label: 'Oferece frete grátis', section: 'Dados gerais' },
    permiteVendaSemEstoque: { label: 'Permite venda sem estoque', section: 'Dados gerais' },
    ehUsado: { label: 'Produto usado', section: 'Dados gerais' },
    modificacoes: { label: 'Histórico', section: 'Histórico' },
  });
});

it('the heading names the produto only once its own document is there', () => {
  function Cabecalho() {
    const form = useForm({ defaultValues: { nome: 'Camisa', sku: 'SKU-A' } });
    return <FormProvider {...form}>{capturado().title}</FormProvider>;
  }
  const titulo = () => {
    const { container, unmount } = render(
      <MantineTestProvider>
        <Cabecalho />
      </MantineTestProvider>,
    );
    const texto = container.querySelector('h2')?.textContent;
    unmount();
    return texto;
  };
  h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null });
  const atualizar = montar();
  expect(titulo()).toBe('Editar Camisa - SKU-A');
  // The last produto's document is still in hand.
  h.carregandoDoc = true;
  atualizar();
  expect(titulo()).toBe('Editar produto');
});

describe('direct variation editing', () => {
  const parent = { nome: 'Camiseta', sku: 'shopee', filhoUnicoId: 'p1', paiId: null };
  const child = { nome: 'Camiseta', sku: 'shopee-UN', paiId: 'root' };

  it('redirects a confirmed internal sellable record to the parent editor', () => {
    h.docs.set('produtos/root', parent);
    h.docs.set('produtos/p1', child);
    h.parentChildren = [{ id: 'p1', data: child }];
    montar();

    expect(h.captured).toBeNull();
    expect(h.replace).toHaveBeenCalledWith('/produtos/root/editar');
    expect(screen.getByRole('link', { name: 'cadastro principal' })).toBeTruthy();
  });

  it('keeps a genuine single variation editable and reserves deletion for the parent', () => {
    h.docs.set('produtos/root', parent);
    h.docs.set('produtos/p1', {
      ...child,
      variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/p'],
    });
    montar();

    expect(h.replace).not.toHaveBeenCalled();
    expect(capturado()).toMatchObject({ canEdit: true, canDelete: false });
  });
});

describe('produtos/[id]/editar — the Amazon tab (step 9)', () => {
  function abaAmazon() {
    const renderInput = capturado().fields?.amazon?.renderInput;
    if (!renderInput) throw new Error('the page overrides no «amazon» input');
    render(
      <MantineTestProvider>{renderInput({} as FieldRenderProps) as ReactNode}</MantineTestProvider>,
    );
    return h.amazonTab;
  }

  it('every key the EDIT screen adds to the page model is transient: no tab anchor reaches the produto write', () => {
    montar();
    const { schema, transientFields, sections, fields } = capturado();
    const daTela = Object.keys(schema?.shape ?? {}).filter(
      (chave) => !(chave in produtoObjectViewSchema.shape),
    );
    expect(daTela).toEqual([
      'modificacoes',
      'amazon',
      'lojaIntegrada',
      CAMPO_REFERENCIAS,
      ...(ERP_MCP_ENABLED ? ['contextoMcp'] : []),
    ]);
    // The save-only key is not in the schema, so the list above cannot see it.
    expect(transientFields).toContain(CAMPO_MUDANCAS_REFERENCIAS);
    if (ERP_MCP_ENABLED) expect(fields?.contextoMcp?.section).toBe('Contexto MCP');
    expect(transientFields).toEqual(expect.arrayContaining(daTela));
    expect(fields?.amazon?.section).toBe(SECTION_AMAZON);
    expect(sections).toContain(SECTION_AMAZON);
  });

  it('shows the MCP tab only to whoever may use the MCP', () => {
    montar();
    expect(capturado().sections).not.toContain('Contexto MCP');
    expect(capturado().excludedFields).toContain('contextoMcp');
    h.mcp = true;
    try {
      montar();
      expect(capturado().sections).toContain('Contexto MCP');
      expect(capturado().excludedFields).not.toContain('contextoMcp');
    } finally {
      h.mcp = false;
    }
  });

  it('hands the tab the produto’s family fields and the live children', () => {
    h.docs.set('produtos/p1', { nome: 'Camiseta', paiId: null, filhoUnicoId: 'm1' });
    h.filhos = [{ id: 'm1', data: { nome: 'Camiseta', paiId: 'p1' } }];
    montar();
    expect(abaAmazon()).toMatchObject({
      produtoId: 'p1',
      produto: { paiId: null, filhoUnicoId: 'm1' },
      filhos: { data: h.filhos, loading: false },
    });
  });

  it.each([true, false])(
    '⭐ …and where those children came from (fromCache %s), which the unlink waits on',
    (doCache) => {
      h.filhosDoCache = doCache;
      montar();
      expect(abaAmazon()?.filhos).toMatchObject({ data: [], fromCache: doCache });
    },
  );

  it('⭐ the server confirming the SAME children reaches the tab, or the unlink would wait forever', () => {
    h.filhosDoCache = true;
    const atualizar = montar();
    expect(abaAmazon()?.filhos).toMatchObject({ fromCache: true });
    h.filhosDoCache = false;
    atualizar();
    expect(abaAmazon()?.filhos).toMatchObject({ fromCache: false });
  });

  it('a produto that becomes a family of one reaches the tab', () => {
    h.docs.set('produtos/p1', { nome: 'Camiseta', paiId: null, filhoUnicoId: null });
    const atualizar = montar();
    expect(abaAmazon()?.produto).toEqual({ paiId: null, filhoUnicoId: null });
    h.docs.set('produtos/p1', { nome: 'Camiseta', paiId: null, filhoUnicoId: 'm1' });
    atualizar();
    expect(abaAmazon()?.produto).toEqual({ paiId: null, filhoUnicoId: 'm1' });
  });

  it('NEAR-MISS: the produto doc not loaded ⇒ `null`, so the tab reads nothing', () => {
    montar();
    expect(abaAmazon()?.produto).toBeNull();
  });
});

describe('produtos/[id]/editar — the Loja Integrada tab (step 11)', () => {
  function abaLi() {
    const campo = capturado().fields?.lojaIntegrada;
    if (!campo?.renderInput) throw new Error('the page overrides no «lojaIntegrada» input');
    expect(campo.section).toBe(SECTION_LOJA_INTEGRADA);
    render(
      <MantineTestProvider>
        {campo.renderInput({} as FieldRenderProps) as ReactNode}
      </MantineTestProvider>,
    );
    return h.liTab;
  }

  it('hands the tab the main product, the names and SKUs', () => {
    h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null, ehKit: false });
    h.filhos = [
      { id: 'prod-filho-1', data: { nome: 'Camisa M', sku: 'SKU-A-M', paiId: 'p1' } },
      { id: 'prod-filho-2', data: { nome: 'Camisa G', paiId: 'p1' } },
    ];
    montar();
    expect(abaLi()).toEqual({
      produtoId: 'p1',
      db,
      produto: { paiId: null, nome: 'Camisa', sku: 'SKU-A' },
      filhos: [
        { id: 'prod-filho-1', nome: 'Camisa M', sku: 'SKU-A-M' },
        { id: 'prod-filho-2', nome: 'Camisa G', sku: null },
      ],
      produtoSujoForaDoFormulario: false,
      onDirtyChange: expect.any(Function),
    });
  });

  it('an unsaved variation price reaches the tab, and its save does too', () => {
    h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null, ehKit: false });
    montar();
    act(() => variationManager().onPriceDirtyChange(true));
    expect(abaLi()?.produtoSujoForaDoFormulario).toBe(true);
    act(() => variationManager().onPriceDirtyChange(false));
    expect(abaLi()?.produtoSujoForaDoFormulario).toBe(false);
  });

  it('a variation’s page says whose variation it is', () => {
    h.docs.set('produtos/p1', { nome: 'Camisa M', sku: 'SKU-A-M', paiId: 'root' });
    montar();
    expect(abaLi()?.produto).toEqual({ paiId: 'root', nome: 'Camisa M', sku: 'SKU-A-M' });
  });

  it('a stored rename reaches the tab, the main product’s and a variation’s', () => {
    h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null });
    h.filhos = [{ id: 'prod-filho-1', data: { nome: 'Camisa M', sku: 'SKU-A-M', paiId: 'p1' } }];
    const atualizar = montar();
    abaLi();
    h.docs.set('produtos/p1', { nome: 'Camisa Nova', sku: 'SKU-B', paiId: null });
    atualizar();
    expect(abaLi()?.produto).toEqual({ paiId: null, nome: 'Camisa Nova', sku: 'SKU-B' });
    h.filhos = [
      { id: 'prod-filho-1', data: { nome: 'Camisa Média', sku: 'SKU-B-M', paiId: 'p1' } },
    ];
    atualizar();
    expect(abaLi()?.filhos).toEqual([{ id: 'prod-filho-1', nome: 'Camisa Média', sku: 'SKU-B-M' }]);
  });

  it('a raw document (it failed its schema) hands over no name the tab would trip on', () => {
    h.docs.set('produtos/p1', { nome: 7, sku: 7001 });
    h.filhos = [
      { id: 'prod-filho-1', data: { nome: null, sku: 7002, paiId: 'p1' } },
      { id: 'prod-filho-2', data: { nome: 8, sku: null, paiId: 'p1' } },
    ];
    montar();
    expect(abaLi()).toMatchObject({
      produto: { paiId: null, nome: null, sku: null },
      filhos: [
        { id: 'prod-filho-1', nome: null, sku: null },
        { id: 'prod-filho-2', nome: null, sku: null },
      ],
    });
  });

  it('nothing to hand over yet: no document, or the last produto’s while this one loads', () => {
    const atualizar = montar();
    expect(abaLi()?.produto).toBeUndefined();
    h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null });
    atualizar();
    expect(abaLi()?.produto).toEqual({ paiId: null, nome: 'Camisa', sku: 'SKU-A' });
    // The same document, still in hand while the hook waits for another one.
    h.carregandoDoc = true;
    atualizar();
    expect(abaLi()?.produto).toBeUndefined();
  });
});

describe('produtos/[id]/editar — «É kit virtual» needs «É kit» (step 19, O-8, M159)', () => {
  beforeEach(() => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true, ehKitVirtual: true });
    montar();
  });

  it('deriveOnSave: «É kit» OFF + «É kit virtual» ON ⇒ the flag is saved OFF', () => {
    const out = capturado().deriveOnSave!({ ehKit: false, ehKitVirtual: true, fotos: null });
    expect(out.ehKitVirtual).toBe(false);
    expect(out).toMatchObject({ componentesKit: null, componentesKitKeys: null });
  });

  it('deriveOnSave: a kit keeps its «É kit virtual» (near-miss), and a non-kit OFF stays OFF', () => {
    const kit = { c1: { quantidade: 2, limitarEstoque: true } };
    expect(
      capturado().deriveOnSave!({
        ehKit: true,
        ehKitVirtual: true,
        componentesKit: kit,
        fotos: null,
      }).ehKitVirtual,
    ).toBe(true);
    expect(
      capturado().deriveOnSave!({
        ehKit: true,
        ehKitVirtual: false,
        componentesKit: kit,
        fotos: null,
      }).ehKitVirtual,
    ).toBe(false);
    expect(
      capturado().deriveOnSave!({ ehKit: false, ehKitVirtual: false, fotos: null }).ehKitVirtual,
    ).toBe(false);
  });

  it('the children kit-status sync reads the flip the TRANSACTION wrote, never the raw switch', async () => {
    await capturado().onAfterSave!(
      'p1',
      { ehKit: false, ehKitVirtual: true },
      {
        before: { ehKit: true, ehKitVirtual: true },
        patch: {
          ehKit: false,
          ehKitVirtual: false,
          componentesKit: null,
          componentesKitKeys: null,
        },
      },
    );
    expect(h.propagacoes).toHaveLength(1);
    expect(h.propagacoes[0]).toMatchObject({
      ehKit: false,
      ehKitVirtual: false,
      oldEhKit: true,
      oldEhKitVirtual: true,
    });
  });

  it('a kit that keeps «É kit virtual» reports no flip (near-miss)', async () => {
    await capturado().onAfterSave!(
      'p1',
      { ehKit: true, ehKitVirtual: true },
      { before: { ehKit: true, ehKitVirtual: true }, patch: { nome: 'x' } },
    );
    expect(h.propagacoes[0]).toMatchObject({
      ehKit: true,
      ehKitVirtual: true,
      oldEhKit: true,
      oldEhKitVirtual: true,
    });
  });

  // ⚠️ The bug this replaced: a form painted from a stale cache copy (here «É kit»
  // OFF) and saved with an unrelated edit used to diff that FORM against server
  // truth and un-kit every child while the parent stayed a kit.
  it('a STALE form that never touched «É kit» propagates no flip', async () => {
    const flushRecipes = vi.fn(async () => {});
    kitVariacoesManager().flushRef.current = flushRecipes;
    await capturado().onAfterSave!(
      'p1',
      { ehKit: false, ehKitVirtual: false, componentesKit: null, nome: 'x' },
      {
        before: { ehKit: true, ehKitVirtual: true, componentesKit: { c1: { quantidade: 1 } } },
        patch: { nome: 'x' },
      },
    );
    expect(h.propagacoes[0]).toMatchObject({
      ehKit: true,
      ehKitVirtual: true,
      oldEhKit: true,
      oldEhKitVirtual: true,
      componentesKit: { c1: { quantidade: 1 } },
    });
    expect(flushRecipes).toHaveBeenCalledExactlyOnceWith('p1', {}, 'confirm-non-kit');
  });

  it('the sole member mirrors the COMMITTED map and pointer, not the form’s', async () => {
    const gravado = { c1: { quantidade: 2, limitarEstoque: true } };
    await capturado().onAfterSave!(
      'p1',
      { ehKit: true, componentesKit: { velho: { quantidade: 9 } } },
      {
        before: { ehKit: false, filhoUnicoId: 'm1' },
        patch: { ehKit: true, componentesKit: gravado },
      },
    );
    expect(h.propagacoes[0]).toMatchObject({
      ehKit: true,
      oldEhKit: false,
      componentesKit: gravado,
      membroUnicoId: 'm1',
    });
  });

  it('no transaction ran ("nothing changed") and nothing pending ⇒ no propagation', async () => {
    // The form disagrees with the stored doc, but this save wrote nothing.
    await capturado().onAfterSave!('p1', { ehKit: false, ehKitVirtual: false });
    expect(h.propagacoes).toHaveLength(0);
  });

  it('discards drafts when the saved product was and remains a non-kit', async () => {
    const flushRecipes = vi.fn(async () => {});
    kitVariacoesManager().flushRef.current = flushRecipes;

    await capturado().onAfterSave!(
      'p1',
      { ehKit: false, nome: 'Edited' },
      { before: { ehKit: false }, patch: { nome: 'Edited' } },
    );

    expect(flushRecipes).toHaveBeenCalledExactlyOnceWith('p1', {}, 'discard');
  });

  it('asks for persisted confirmation before discarding drafts on a pristine save', async () => {
    const flushRecipes = vi.fn(async () => {});
    kitVariacoesManager().flushRef.current = flushRecipes;

    await capturado().onAfterSave!('p1', { ehKit: false });

    expect(flushRecipes).toHaveBeenCalledExactlyOnceWith('p1', {}, 'confirm-non-kit');
  });

  it('preserves the conflict check when the kit tab was on and the transaction read a non-kit', async () => {
    const flushRecipes = vi.fn(async () => {});
    kitVariacoesManager().flushRef.current = flushRecipes;

    await capturado().onAfterSave!(
      'p1',
      { ehKit: true, nome: 'Edited' },
      { before: { ehKit: false }, patch: { nome: 'Edited' } },
    );

    expect(flushRecipes).toHaveBeenCalledExactlyOnceWith('p1', {}, 'save');
  });

  it('a FAILED propagation is retried by the next save, even a "nothing changed" one, then cleared', async () => {
    const unkit = {
      before: { ehKit: true, ehKitVirtual: false },
      patch: { ehKit: false, componentesKit: null, componentesKitKeys: null },
    };
    const flushRecipes = vi.fn(async () => {});
    kitVariacoesManager().flushRef.current = flushRecipes;
    h.falhasDePropagacao = 1;
    await expect(capturado().onAfterSave!('p1', { ehKit: false }, unkit)).rejects.toThrow(
      'rede caiu',
    );
    expect(flushRecipes).not.toHaveBeenCalled();
    await capturado().onAfterSave!('p1', { ehKit: false });
    expect(flushRecipes).toHaveBeenCalledExactlyOnceWith('p1', {}, 'discard');
    expect(h.propagacoes).toHaveLength(2);
    expect(h.propagacoes[1]).toEqual(h.propagacoes[0]);
    expect(h.propagacoes[1]).toMatchObject({ ehKit: false, oldEhKit: true });
    // Succeeded ⇒ cleared: the next pristine save propagates nothing.
    await capturado().onAfterSave!('p1', { ehKit: false });
    expect(h.propagacoes).toHaveLength(2);
  });

  it('a pending retry keeps its OLD side when the next save writes the doc', async () => {
    h.falhasDePropagacao = 1;
    await expect(
      capturado().onAfterSave!(
        'p1',
        {},
        { before: { ehKit: true }, patch: { ehKit: false, componentesKit: null } },
      ),
    ).rejects.toThrow('rede caiu');
    // The un-kit never reached the children, so they are still kits: the next
    // save (an unrelated edit) must still un-kit them…
    await capturado().onAfterSave!('p1', {}, { before: { ehKit: false }, patch: { nome: 'x' } });
    expect(h.propagacoes[1]).toMatchObject({ ehKit: false, oldEhKit: true });
  });

  it('NEAR-MISS: a pending retry the next save reverted propagates no flip', async () => {
    h.falhasDePropagacao = 1;
    await expect(
      capturado().onAfterSave!(
        'p1',
        {},
        { before: { ehKit: true }, patch: { ehKit: false, componentesKit: null } },
      ),
    ).rejects.toThrow('rede caiu');
    // …but turning «É kit» back ON leaves the children exactly where they are.
    await capturado().onAfterSave!('p1', {}, { before: { ehKit: false }, patch: { ehKit: true } });
    expect(h.propagacoes[1]).toMatchObject({ ehKit: true, oldEhKit: true });
  });

  // The `produto-kit.cadastros` flake: the form painted a stale cache copy
  // («É kit virtual» OFF) while the server held it ON, so `deriveOnSave` saw "no
  // change" and the patch never carried the flag. The transaction hook decides
  // over the doc it READ, so the switch-off reaches Firestore anyway.
  it('the save transaction switches «É kit virtual» off over the STORED doc, not the form', () => {
    const derivar = capturado().deriveTransactionPatch;
    expect(derivar).toBeDefined();
    expect(
      derivar!(
        {
          ehKit: true,
          ehKitVirtual: true,
          componentesKit: { c1: { quantidade: 2, limitarEstoque: true } },
          componentesKitKeys: ['c1'],
        },
        { ehKit: false, componentesKit: null, componentesKitKeys: null },
      ),
    ).toEqual({ ehKitVirtual: false });
  });

  it('the save transaction leaves a kit that stays a kit alone (near-miss)', () => {
    expect(
      capturado().deriveTransactionPatch!({ ehKit: true, ehKitVirtual: true }, { nome: 'x' }),
    ).toEqual({});
  });
});

describe('produtos/[id]/editar — the Shopee native-kit notice (step 19, R-v, M160)', () => {
  it('asks about the produto itself when it is a root', () => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true });
    montar();
    expect(h.raizes.at(-1)).toBe('p1');
  });

  it('asks about the kit ROOT when the produto is a family child (paiId)', () => {
    h.docs.set('produtos/p1', { nome: 'Kit P', paiId: 'k1', ehKit: true });
    h.docs.set('produtos/k1', { nome: 'Kit', paiId: null, ehKit: true });
    montar();
    expect(h.raizes.at(-1)).toBe('k1');
    expect(h.raizes).not.toContain('p1');
  });

  it('asks nothing until the produto doc has loaded', () => {
    montar();
    expect(h.raizes.length).toBeGreaterThan(0);
    expect(h.raizes.every((r) => r === null)).toBe(true);
  });

  it('flag OFF + an active native link ⇒ the notice shows', () => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true, ehKitVirtual: false });
    h.temKitNativo = true;
    montar();
    renderEhKit(true);
    expect(aviso()).not.toBeNull();
  });

  it('flag ON + no native link ⇒ no notice (the flag is intent, not a live kit)', () => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true, ehKitVirtual: true });
    h.temKitNativo = false;
    montar();
    renderEhKit(true);
    expect(aviso()).toBeNull();
  });
});

/** Render one of the page's self-contained tabs as ObjectView would. */
function renderAba(nome: 'shopee' | 'mercadoLivre' | 'lojaIntegrada', disabled = false): void {
  const renderInput = capturado().fields?.[nome]?.renderInput;
  if (!renderInput) throw new Error(`the page gives the ${nome} tab no input`);
  const props: FieldRenderProps = {
    name: nome,
    label: nome,
    value: null,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    descriptor: {} as FieldRenderProps['descriptor'],
    disabled,
  };
  render(<MantineTestProvider>{renderInput(props) as ReactNode}</MantineTestProvider>);
}

/** The Shopee tab's dirty reporter, as the (stubbed) tab received it on its last render. */
function reporterShopee(): (dirty: boolean) => void {
  const reporter = h.shopeeTab?.onDirtyChange;
  if (typeof reporter !== 'function') throw new Error('the Shopee tab got no onDirtyChange');
  return reporter as (dirty: boolean) => void;
}

/** What the Shopee editor does on a keystroke / after a save: report, outside any render. */
function reportarShopee(dirty: boolean): void {
  act(() => reporterShopee()(dirty));
}

/**
 * Registers `flush` as the Mercado Livre tab's flush, the way the real tab
 * fills the page's `flushRef` once it has been opened.
 */
function registrarFlushMl(flush: () => Promise<void>): void {
  renderAba('mercadoLivre');
  const ref = h.mlTab?.flushRef as MutableRefObject<(() => Promise<void>) | null> | undefined;
  if (!ref) throw new Error('the page gives the Mercado Livre tab no flushRef');
  ref.current = flush;
}

/** Settles `p` into an observable state without awaiting it. */
function observar(p: Promise<void>): { estado: 'pendente' | 'ok' | 'erro'; erro: unknown } {
  const obs = { estado: 'pendente' as 'pendente' | 'ok' | 'erro', erro: undefined as unknown };
  void p.then(
    () => {
      obs.estado = 'ok';
    },
    (err: unknown) => {
      obs.estado = 'erro';
      obs.erro = err;
    },
  );
  return obs;
}

/** Lets every already-queued microtask (and the next macrotask) run. */
const drenar = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('produtos/[id]/editar — the Shopee tab (step 21, #1529; drafts #1911)', () => {
  it('renders the tab for THIS produto with a dirty reporter and still no flush', () => {
    montar();
    expect(capturado().fields?.shopee?.section).toBe(SECTION_SHOPEE);
    renderAba('shopee', true);
    expect(screen.getByTestId('shopee-tab-stub')).toBeDefined();
    expect(h.shopeeTab).toMatchObject({ produtoId: 'p1', disabled: true });
    // #1911 P10 inverts the dirty-reporter half ON PURPOSE (DC §2.8): the tab
    // now holds unsaved drafts the leave-guard must see. A flush stays absent —
    // drafts are written only by their own «Salvar rascunho», and a flush here
    // would be a fourth registration the persistent-section backstop
    // (`produtoFields.test.ts`) does not know about.
    expect(h.shopeeTab).not.toHaveProperty('flushRef');
    expect(h.shopeeTab).toHaveProperty('onDirtyChange');
    expect(typeof h.shopeeTab?.onDirtyChange).toBe('function');
  });
});

describe('produtos/[id]/editar — text typed in the Loja Integrada tab and not sent (step 11)', () => {
  const PENDENTE =
    'A aba Loja Integrada tem alterações não enviadas: use «Enviar» ou «Desfazer alterações». O ' +
    'que você alterou no produto já foi salvo.';
  const reporter = () => {
    const onDirtyChange = h.liTab?.onDirtyChange;
    if (typeof onDirtyChange !== 'function') throw new Error('the tab got no onDirtyChange');
    return onDirtyChange as (sujo: boolean) => void;
  };
  /** What the tab says from its effect: outside any render of the page. */
  const reportar = (sujo: boolean) => act(() => reporter()(sujo));
  /** What ends in the way out of the page, when nothing stops it. */
  const terminarSalvar = () => capturado().onAfterSave!('p1', {});

  beforeEach(() => {
    h.docs.set('produtos/p1', { nome: 'Camisa', sku: 'SKU-A', paiId: null, ehKit: false });
    montar();
  });

  it.each<[string, () => void]>([
    ['the tab was never opened', () => undefined],
    [
      'the tab was opened, and nothing was typed',
      () => {
        renderAba('lojaIntegrada');
        reportar(false);
      },
    ],
  ])('%s: the page is not even drawn again, and a save leaves it', async (_caso, usarAba) => {
    const antes = capturado();
    usarAba();
    expect(capturado()).toBe(antes);
    expect(antes.extraDirty).toBe(false);
    await expect(terminarSalvar()).resolves.toBeUndefined();
  });

  it('typed: the guard is armed and a save stays on the page; sent or undone: both let go', async () => {
    renderAba('lojaIntegrada');
    reportar(true);
    expect(capturado().extraDirty).toBe(true);
    const parada = await terminarSalvar().catch((err: unknown) => err);
    expect(parada).toBeInstanceOf(AfterSaveBlockedError);
    expect(parada).toHaveProperty('message', PENDENTE);

    reportar(false);
    expect(capturado().extraDirty).toBe(false);
    await expect(terminarSalvar()).resolves.toBeUndefined();
  });

  it('a stopped save leaves the page as it was, the assistant’s marks included', async () => {
    renderAba('lojaIntegrada');
    reportar(true);
    const antes = capturado();
    await act(async () => {
      await terminarSalvar().catch(() => undefined);
    });
    expect(capturado()).toBe(antes);
  });

  it('the stop comes after every write of the save', async () => {
    let terminarMl: () => void = () => undefined;
    const flushMl = vi.fn(() => new Promise<void>((pronto) => (terminarMl = pronto)));
    registrarFlushMl(flushMl);
    renderAba('lojaIntegrada');
    reportar(true);
    const obs = observar(terminarSalvar());
    await drenar();
    expect(flushMl).toHaveBeenCalledTimes(1);
    expect(obs.estado).toBe('pendente');
    terminarMl();
    await drenar();
    expect(obs.estado).toBe('erro');
  });

  it('each tab answers for itself: a clean one hides nothing of the other', async () => {
    renderAba('shopee');
    renderAba('lojaIntegrada');
    reportarShopee(true);
    reportar(true);
    // One stop at a time, each with its own way out.
    await expect(terminarSalvar()).rejects.toThrow(MENSAGEM_RASCUNHO_SHOPEE_PENDENTE);
    reportarShopee(false);
    expect(capturado().extraDirty).toBe(true);
    await expect(terminarSalvar()).rejects.toThrow(PENDENTE);

    reportarShopee(true);
    reportar(false);
    expect(capturado().extraDirty).toBe(true);
    await expect(terminarSalvar()).rejects.toThrow(MENSAGEM_RASCUNHO_SHOPEE_PENDENTE);
  });

  it('a save under way looks at the text when it ends, not when it began', async () => {
    renderAba('lojaIntegrada');
    const comecouLimpo = capturado().onAfterSave!;
    reportar(true);
    await expect(comecouLimpo('p1', {})).rejects.toBeInstanceOf(AfterSaveBlockedError);
    const comecouSujo = capturado().onAfterSave!;
    reportar(false);
    await expect(comecouSujo('p1', {})).resolves.toBeUndefined();
  });

  it('the reporter keeps ONE identity across page renders: the tab’s effect depends on it', () => {
    renderAba('lojaIntegrada');
    const antes = reporter();
    reportar(true);
    renderAba('lojaIntegrada');
    expect(reporter()).toBe(antes);
  });
});

describe('produtos/[id]/editar — the Shopee drafts leave-guard (#1911 P10, DC §2.8)', () => {
  beforeEach(() => {
    h.docs.set('produtos/p1', { nome: 'Camiseta', paiId: null, ehKit: false });
    montar();
    renderAba('shopee');
  });

  it('a dirty report arms ObjectView’s extraDirty, and a clean one disarms it', () => {
    expect(capturado().extraDirty).toBe(false);
    reportarShopee(true);
    expect(capturado().extraDirty).toBe(true);
    reportarShopee(false);
    expect(capturado().extraDirty).toBe(false);
  });

  it('NEAR-MISS: the Mercado Livre flag still arms the guard on its own (an OR, not a replacement)', () => {
    renderAba('mercadoLivre');
    const ml = h.mlTab?.onDirtyChange as (dirty: boolean) => void;
    act(() => ml(true));
    expect(capturado().extraDirty).toBe(true);
    // …and a clean Shopee report never clears another tab's pending work.
    reportarShopee(false);
    expect(capturado().extraDirty).toBe(true);
  });

  it('the reporter keeps ONE identity across page renders (the editor’s report effect depends on it)', () => {
    const antes = reporterShopee();
    reportarShopee(true);
    renderAba('shopee');
    expect(reporterShopee()).toBe(antes);
  });

  it('dirty ⇒ onAfterSave rejects with AfterSaveBlockedError only AFTER the Mercado Livre flush settled', async () => {
    let liberarMl!: () => void;
    const flushMl = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          liberarMl = resolve;
        }),
    );
    registrarFlushMl(flushMl);
    reportarShopee(true);

    // The "nothing changed" path (no `committed`): ObjectView runs it too.
    const obs = observar(capturado().onAfterSave!('p1', {}));
    await drenar();
    // The ML flush was reached and is still running: the Shopee check has not
    // fired before it (blocking first would skip the ML writes).
    expect(flushMl).toHaveBeenCalledTimes(1);
    expect(obs.estado).toBe('pendente');

    liberarMl();
    await drenar();
    expect(obs.estado).toBe('erro');
    expect(obs.erro).toBeInstanceOf(AfterSaveBlockedError);
    expect((obs.erro as Error).message).toBe(MENSAGEM_RASCUNHO_SHOPEE_PENDENTE);
  });

  it('dirty ⇒ the block holds on a save that WROTE the produto too (committed present)', async () => {
    const flushMl = vi.fn(async () => {});
    registrarFlushMl(flushMl);
    reportarShopee(true);
    await expect(
      capturado().onAfterSave!(
        'p1',
        { nome: 'Camiseta nova' },
        { before: { nome: 'Camiseta', ehKit: false }, patch: { nome: 'Camiseta nova' } },
      ),
    ).rejects.toBeInstanceOf(AfterSaveBlockedError);
    expect(flushMl).toHaveBeenCalledTimes(1);
  });

  it('NEAR-MISS: clean ⇒ onAfterSave resolves (the navigation goes ahead) after the same ML flush', async () => {
    const flushMl = vi.fn(async () => {});
    registrarFlushMl(flushMl);
    reportarShopee(true);
    reportarShopee(false);
    await expect(capturado().onAfterSave!('p1', {})).resolves.toBeUndefined();
    expect(flushMl).toHaveBeenCalledTimes(1);
  });

  it('re-reads the variations of a kit only after the Mercado Livre write, and blocks', async () => {
    const ordem: string[] = [];
    registrarFlushMl(async () => {
      await Promise.resolve();
      ordem.push('ml');
    });
    h.exigirComposicao.mockImplementationOnce(async () => {
      ordem.push('kit');
      throw new AfterSaveBlockedError('Sem componentes: G');
    });
    await expect(capturado().onAfterSave!('p1', { ehKit: true })).rejects.toThrow(
      'Sem componentes: G',
    );
    expect(ordem).toEqual(['ml', 'kit']);

    // A complete kit goes on, and a produto that is not a kit is not re-read.
    h.exigirComposicao.mockClear();
    await capturado().onAfterSave!('p1', { ehKit: true });
    expect(h.exigirComposicao).toHaveBeenCalledTimes(1);
    expect(h.exigirComposicao.mock.calls[0]![1]).toBe('p1');
    await capturado().onAfterSave!('p1', { ehKit: false });
    expect(h.exigirComposicao).toHaveBeenCalledTimes(1);
  });

  it('a Mercado Livre block keeps its OWN message — the Shopee check sits after it', async () => {
    registrarFlushMl(async () => {
      throw new AfterSaveBlockedError('Mercado Livre: conflito');
    });
    reportarShopee(true);
    await expect(capturado().onAfterSave!('p1', {})).rejects.toThrow('Mercado Livre: conflito');
  });

  it('the check reads the flag WHEN IT RUNS: a closure taken while clean still blocks once the tab turns dirty', async () => {
    // ObjectView may hold the `onAfterSave` of an earlier render while its save
    // transaction is in flight; the operator can type in the tab meanwhile.
    const anterior = capturado().onAfterSave!;
    reportarShopee(true);
    await expect(anterior('p1', {})).rejects.toBeInstanceOf(AfterSaveBlockedError);
  });

  it('NEAR-MISS: a closure taken while dirty lets the save navigate once the draft was saved', async () => {
    reportarShopee(true);
    const anterior = capturado().onAfterSave!;
    reportarShopee(false);
    await expect(anterior('p1', {})).resolves.toBeUndefined();
  });
});

/** The VariationManager element the page's «Variações» input builds — its callbacks, never rendered. */
function variationManager(): {
  conversionRef?: MutableRefObject<VariationConversion | null>;
  onPriceDirtyChange: (dirty: boolean) => void;
  onRowsChange: (rows: VariationRow[]) => void;
} {
  const renderInput = capturado().fields?.variacoesUid?.renderInput;
  if (!renderInput) throw new Error('the page gives «Variações» no input');
  const el = renderInput({
    name: 'variacoesUid',
    label: 'Variações',
    value: null,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    descriptor: {} as FieldRenderProps['descriptor'],
  }) as ReactElement<{
    conversionRef?: MutableRefObject<VariationConversion | null>;
    onPriceDirtyChange: (dirty: boolean) => void;
    onRowsChange: (rows: VariationRow[]) => void;
  }>;
  return el.props;
}

/**
 * The KitVariacoesManager element the page's «Componentes do kit» input builds
 * (the second child of its `Stack`, beside the parent's `KitManager`) — its
 * props, never rendered.
 */
function kitVariacoesManager(): KitVariacoesManagerProps {
  const renderInput = capturado().fields?.componentesKit?.renderInput;
  if (!renderInput) throw new Error('the page gives «Componentes do kit» no input');
  const pilha = renderInput({
    name: 'componentesKit',
    label: 'Componentes do kit',
    value: null,
    onChange: vi.fn(),
    onBlur: vi.fn(),
    descriptor: {} as FieldRenderProps['descriptor'],
  }) as ReactElement<{ children: ReactNode }>;
  const grade = Children.toArray(pilha.props.children).find(
    (c): c is ReactElement<KitVariacoesManagerProps> =>
      isValidElement(c) && c.type === KitVariacoesManager,
  );
  if (!grade) throw new Error('the Kit tab renders no KitVariacoesManager');
  return grade.props;
}

it('keeps the converted variation’s reused ID through a failed recipe flush and retry', async () => {
  const pairing = { draft: 'original-member' };
  const complete = vi.fn(() => ({ reusedByKey: pairing }));
  const conversion = variationManager().conversionRef!;
  conversion.current = { filhoUnicoId: null, prepare: () => ({ writes: [], complete }) };

  const flushRecipes = vi.fn(async () => {});
  flushRecipes.mockRejectedValueOnce(new AfterSaveBlockedError('Receita pendente'));
  kitVariacoesManager().flushRef.current = flushRecipes;
  // `deriveOnSave` always runs before `transactionWrites` in a real save, and adds this key.
  const values = { ehKit: true, [CAMPO_MUDANCAS_REFERENCIAS]: { arquivar: [], excluir: [] } };
  capturado().transactionWrites!('p1', values);
  await expect(
    capturado().onAfterSave!('p1', values, { before: values, patch: {} }),
  ).rejects.toThrow('Receita pendente');

  await capturado().onAfterSave!('p1', values);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(flushRecipes).toHaveBeenNthCalledWith(1, 'p1', pairing, 'save');
  expect(flushRecipes).toHaveBeenNthCalledWith(2, 'p1', pairing, 'save');

  await capturado().onAfterSave!('p1', values);
  expect(flushRecipes).toHaveBeenNthCalledWith(3, 'p1', {}, 'save');
});

describe('produtos/[id]/editar — every variation of a kit needs components before the save', () => {
  const receita = { c: { quantidade: 1 } };
  const validar = (values: Record<string, unknown>) =>
    capturado().validate!({ componentesKit: receita, ...values }, {} as never);
  const publicar = (composicao: ComposicaoDasVariacoes | null) => {
    kitVariacoesManager().composicaoRef!.current = composicao;
  };
  beforeEach(() => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true });
    montar();
  });

  it('blocks on the Kit tab, naming the variation, whatever the save changed', () => {
    publicar({
      estado: 'pronto',
      variacoes: [
        { rotulo: 'KIT-P', componentesKit: receita },
        { rotulo: 'KIT-M', componentesKit: null },
      ],
    });
    expect(validar({ ehKit: true })).toEqual([
      { path: 'componentesKit', message: expect.stringContaining('Sem componentes: KIT-M.') },
    ]);
    expect(validar({ ehKit: false })).toEqual([]);
  });

  it('accepts a complete family', () => {
    publicar({ estado: 'pronto', variacoes: [{ rotulo: 'KIT-P', componentesKit: receita }] });
    expect(validar({ ehKit: true })).toEqual([]);
  });

  it.each([
    [null, 'Aguarde o carregamento'],
    [{ estado: 'carregando', variacoes: [] } as const, 'Aguarde o carregamento'],
    [{ estado: 'falhou', variacoes: [] } as const, 'Recarregue a página'],
  ])('waits for the recipes of a kit: %o', (composicao, texto) => {
    publicar(composicao && { ...composicao, variacoes: [] });
    expect(validar({ ehKit: true })).toEqual([
      { path: 'componentesKit', message: expect.stringContaining(texto) },
    ]);
    // NEAR-MISS: a produto that is not a kit never waits for them.
    expect(validar({ ehKit: false })).toEqual([]);
  });
});

describe('produtos/[id]/editar — a refused save says why, on the tab it points at', () => {
  const receita = { c: { quantidade: 1 } };
  const AGUARDE = 'Aguarde o carregamento dos componentes das variações.';
  const descritor = extractFieldsFromSchema(produtoObjectViewSchema).find(
    (campo) => campo.key === 'componentesKit',
  )!;
  /** The page's `validate` as the form's resolver: an issue lands on its field, as in ObjectView. */
  const resolver: Resolver = async (values) => {
    const issues = capturado().validate!(values, {} as never) as {
      path: string;
      message: string;
    }[];
    const errors: Record<string, { type: string; message: string }> = {};
    for (const { path, message } of issues) errors[path] ??= { type: 'custom', message };
    return issues.length > 0 ? { values: {}, errors } : { values, errors: {} };
  };
  /** The Kit tab's field, drawn by the real `FieldRenderer`, and a save button. */
  function AbaKit() {
    const form = useForm<FieldValues>({
      resolver,
      defaultValues: { ehKit: true, componentesKit: receita },
    });
    return (
      <FormProvider {...form}>
        <FieldRenderer
          control={form.control}
          descriptor={descritor}
          config={capturado().fields!.componentesKit}
        />
        <button type="button" onClick={() => void form.handleSubmit(() => {})()}>
          Salvar
        </button>
      </FormProvider>
    );
  }
  const aba = () => (
    <MantineTestProvider>
      <AbaKit />
    </MantineTestProvider>
  );

  it('shows the wait for the variation recipes on the Kit tab, and drops it once they are read', async () => {
    h.docs.set('produtos/p1', { nome: 'Kit', paiId: null, ehKit: true });
    h.filhos = [{ id: 'v1', data: { nome: 'Kit P', paiId: 'p1', componentesKit: receita } }];
    // Only the browser's cache answered: the recipes are not read yet.
    h.filhosDoCache = true;
    const atualizar = montar();
    const { rerender } = render(aba());
    // NEAR-MISS: nothing was refused yet, so the tab accuses nothing.
    expect(screen.queryByText(AGUARDE)).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' })));
    expect(screen.getByText(AGUARDE)).toBeTruthy();

    h.filhosDoCache = false;
    await act(async () => {
      atualizar();
      rerender(aba());
    });
    expect(screen.queryByText(AGUARDE)).toBeNull();
  });

  it('shows why a kit’s variation cannot stop being a kit, under «É kit»', () => {
    h.docs.set('produtos/p1', { nome: 'Kit P', paiId: 'k1', ehKit: true });
    h.docs.set('produtos/k1', { nome: 'Kit', paiId: null, ehKit: true });
    montar();
    const [issue] = capturado().validate!({ ehKit: false }, {} as never) as {
      path: string;
      message: string;
    }[];
    expect(issue).toMatchObject({ path: 'ehKit' });
    renderEhKit(false, issue!.message);
    expect(screen.getByText(issue!.message)).toBeTruthy();
  });
});

/** What the grid does when a composition is staged / flushed: report, outside any render. */
function reportarKitVariacoes(dirty: boolean): void {
  const reporter = kitVariacoesManager().onDirtyChange;
  if (typeof reporter !== 'function') throw new Error('the page gives the grid no onDirtyChange');
  act(() => reporter(dirty));
}

describe('produtos/[id]/editar — staged variation edits reach a Shopee draft’s «Publicar» gate (#1911 P11 review, KNOWN #9)', () => {
  const salvo: VariationRow = {
    key: 'c1',
    id: 'c1',
    nome: 'Camiseta P',
    sku: 'CAM-P',
    variacoesUid: [],
    precos: null,
    deleteMark: false,
  };
  /** What the page handed the (stubbed) Shopee tab on its last render. */
  const fora = () => {
    renderAba('shopee');
    return h.shopeeTab?.produtoSujoForaDoFormulario;
  };
  /** `salvo` as the page's `paiId` query stores it. */
  const gravado = (dados: Partial<Record<'nome' | 'sku', string>> = {}) => ({
    id: 'c1',
    data: { nome: salvo.nome, sku: salvo.sku, paiId: 'p1', ordem: 0, precos: null, ...dados },
  });
  let reRenderizar: () => void;

  beforeEach(() => {
    h.docs.set('produtos/p1', { nome: 'Camiseta', paiId: null, ehKit: false });
    h.filhos = [gravado()];
    reRenderizar = montar();
  });

  it('a staged independent variation price ⇒ `true`; cleared again ⇒ `false`', () => {
    expect(fora()).toBe(false);
    act(() => variationManager().onPriceDirtyChange(true));
    expect(fora()).toBe(true);
    act(() => variationManager().onPriceDirtyChange(false));
    expect(fora()).toBe(false);
  });

  it('a child staged as NEW (no document yet) or marked for deletion ⇒ `true` ⟷ NEAR-MISS the saved children alone ⇒ `false`', () => {
    act(() => variationManager().onRowsChange([salvo]));
    expect(fora()).toBe(false);
    act(() => variationManager().onRowsChange([salvo, { ...salvo, key: 'n1', id: null }]));
    expect(fora()).toBe(true);
    act(() => variationManager().onRowsChange([{ ...salvo, deleteMark: true }]));
    expect(fora()).toBe(true);
    act(() => variationManager().onRowsChange([salvo]));
    expect(fora()).toBe(false);
  });

  // Round 2 (KNOWN #9 PARTIAL): `VariationRow` has no per-row dirty flag, so a
  // staged patch of a SAVED child is read by comparing the published row with
  // the stored child. Exact, no fold: each patch below is something the flush
  // WRITES, so each must hold the gate.
  it.each<[string, Partial<VariationRow>]>([
    ['its SKU', { sku: 'CAM-P-NOVO' }],
    ['its SKU by a trailing space only', { sku: 'CAM-P ' }],
    ['its name', { nome: 'Camiseta P (nova)' }],
    ['its options', { variacoesUid: ['cor/azul'] }],
  ])(
    'a staged patch of a SAVED child — %s — ⇒ `true` ⟷ NEAR-MISS the same rows unchanged ⇒ `false`',
    (_caso, patch) => {
      act(() => variationManager().onRowsChange([salvo]));
      expect(fora()).toBe(false);
      act(() => variationManager().onRowsChange([{ ...salvo, ...patch }]));
      expect(fora()).toBe(true);
      // Undone in the editor: a NEW array of the same values, never the gate's own memo.
      act(() => variationManager().onRowsChange([{ ...salvo }]));
      expect(fora()).toBe(false);
    },
  );

  it('NEAR-MISS: a stored child with no SKU and no options (`null`) reads as the published `""` / `[]` — no dirt', () => {
    h.filhos = [{ ...gravado(), data: { ...gravado().data, sku: null, variacoesUid: null } }];
    reRenderizar();
    act(() => variationManager().onRowsChange([{ ...salvo, sku: '', variacoesUid: [] }]));
    expect(fora()).toBe(false);
    act(() => variationManager().onRowsChange([{ ...salvo, sku: 'CAM-P', variacoesUid: [] }]));
    expect(fora()).toBe(true);
  });

  it('the same options in ANOTHER order hold the gate (no re-derived normalisation: it errs closed until the save) ⟷ NEAR-MISS the stored order ⇒ `false`', () => {
    h.filhos = [{ ...gravado(), data: { ...gravado().data, variacoesUid: ['cor/azul', 'tam/p'] } }];
    reRenderizar();
    const comOpcoes = { ...salvo, variacoesUid: ['cor/azul', 'tam/p'] };
    act(() => variationManager().onRowsChange([comOpcoes]));
    expect(fora()).toBe(false);
    act(() =>
      variationManager().onRowsChange([{ ...comOpcoes, variacoesUid: ['tam/p', 'cor/azul'] }]),
    );
    expect(fora()).toBe(true);
  });

  it('a snapshot LAG only closes the gate: the stored child still old, or not there yet ⇒ `true`, then the echo alone reopens it', () => {
    // After the save: the VariationManager already publishes the written SKU,
    // the page's own listener still holds the old one.
    act(() => variationManager().onRowsChange([{ ...salvo, sku: 'CAM-P-NOVO' }]));
    expect(fora()).toBe(true);
    h.filhos = [gravado({ sku: 'CAM-P-NOVO' })];
    reRenderizar();
    expect(fora()).toBe(false);
    // A saved id the page's snapshot does not hold yet.
    act(() =>
      variationManager().onRowsChange([
        { ...salvo, sku: 'CAM-P-NOVO' },
        { ...salvo, key: 'c2', id: 'c2', sku: 'CAM-M' },
      ]),
    );
    expect(fora()).toBe(true);
    h.filhos = [
      gravado({ sku: 'CAM-P-NOVO' }),
      { id: 'c2', data: { nome: salvo.nome, sku: 'CAM-M', paiId: 'p1', ordem: 1, precos: null } },
    ];
    reRenderizar();
    expect(fora()).toBe(false);
  });

  // Round 3 (KNOWN #9 PARTIAL): the Kit tab's per-variation grid keeps each
  // child's staged `componentesKit` in its own state, flushed only by the
  // produto's save — and the publish derives each kit model's `seller_stock`
  // from the STORED child composition.
  it('a per-variation kit composition staged in the Kit tab ⇒ `true` and the leave-guard armed; the report clearing after the flush ⇒ both `false` again ⟷ NEAR-MISS nothing staged ⇒ `false`', () => {
    // Nothing staged: never reported, then reported clean (the grid's mount).
    expect(fora()).toBe(false);
    expect(capturado().extraDirty).toBe(false);
    reportarKitVariacoes(false);
    expect(fora()).toBe(false);
    expect(capturado().extraDirty).toBe(false);

    reportarKitVariacoes(true);
    expect(fora()).toBe(true);
    expect(capturado().extraDirty).toBe(true);

    // The save's flush wrote every staged map: the grid reports clean.
    reportarKitVariacoes(false);
    expect(fora()).toBe(false);
    expect(capturado().extraDirty).toBe(false);
  });

  it('NEAR-MISS: the kit report is an OR — its clean report never reopens a gate another staged edit holds', () => {
    act(() => variationManager().onPriceDirtyChange(true));
    reportarKitVariacoes(true);
    reportarKitVariacoes(false);
    expect(fora()).toBe(true);
    expect(capturado().extraDirty).toBe(true);
    act(() => variationManager().onPriceDirtyChange(false));
    expect(fora()).toBe(false);
    expect(capturado().extraDirty).toBe(false);
  });

  it('NEAR-MISS: the Mercado Livre flag arms the leave-guard but is NOT handed to the Shopee gate (the Shopee publish reads no ML edit), nor is the tab’s own draft flag fed back', () => {
    renderAba('mercadoLivre');
    act(() => (h.mlTab?.onDirtyChange as (dirty: boolean) => void)(true));
    expect(capturado().extraDirty).toBe(true);
    expect(fora()).toBe(false);
    act(() => (h.shopeeTab?.onDirtyChange as (dirty: boolean) => void)(true));
    expect(fora()).toBe(false);
  });
});
