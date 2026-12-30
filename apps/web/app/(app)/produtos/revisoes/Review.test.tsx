import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { buildFotoRefsFromArquivoId, type Foto } from '@delfrance/schemas';
import { UPTIN_CONFIRMATION, type MlUptinPreview } from '@delfrance/schemas/mercado-livre';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi, type Proposal } from '@/lib/erp-mcp/console';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
} from '@/lib/mercado-livre/client';
import { Review } from './Review';

const mocks = vi.hoisted(() => ({
  token: vi.fn(),
  sync: vi.fn(),
  migrate: vi.fn(),
  attributes: vi.fn(),
  specs: vi.fn(),
  accounts: new Map<string, { nome: string }>(),
  allowed: true,
  credential: vi.fn(),
  reauth: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    user: {
      uid: 'u',
      email: 'review@example.test',
      getIdTokenResult: mocks.token,
      getIdToken: mocks.refresh,
    },
  }),
  usePermission: () => ({ allowed: mocks.allowed }),
}));
vi.mock('firebase/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/auth')>()),
  EmailAuthProvider: { credential: mocks.credential },
  reauthenticateWithCredential: mocks.reauth,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/produtos/fotoCapa', async (original) => ({
  ...(await original<typeof import('@/lib/produtos/fotoCapa')>()),
  useProdutoFotoUrl: (_db: unknown, ids: string[]) => ({
    resolved: true,
    photo: { url: 'https://fotos.example.test/' + ids[0] + '.jpg' },
  }),
}));
// No Firestore traffic: the stored attachments of a media proposal are not found.
vi.mock('@delfrance/storage', async (original) => ({
  ...(await original<typeof import('@delfrance/storage')>()),
  arquivoCollection: { docRef: (_db: unknown, _params: unknown, id: string) => ({ id }) },
}));
vi.mock('@delfrance/data/hooks', async (original) => ({
  ...(await original<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: () => ({ data: null, loading: false, error: undefined }),
}));
vi.mock('@/lib/mercado-livre/client', async (original) => ({
  ...(await original<typeof import('@/lib/mercado-livre/client')>()),
  useMercadoLivreClient: () => ({
    sizeChartSync: mocks.sync,
    migrarAnuncio: mocks.migrate,
    categoriaAtributos: mocks.attributes,
    sizeChartSpecs: mocks.specs,
  }),
}));
vi.mock('@/lib/data/useIntegracoes', () => ({
  useIntegracoes: () => ({ byId: mocks.accounts, status: 'success' }),
}));

const id = 'c8802d3f-0a92-4a2f-9430-73e1284efdb1';
const base: Proposal = {
  id,
  status: 'review',
  revision: 8,
  createdAt: 1,
  updatedAt: 2,
  input: { nome: 'Camisa' },
  preview: { antes: { nome: 'Antiga' }, depois: { nome: 'Camisa' } },
  confirmations: ['Conferi a composição do kit.'],
  warnings: ['Verifique o fornecedor.'],
  links: ['javascript:void(0)', '/produtos/abc/editar'],
  blocked: [],
  tool: 'propor_alteracao_produto',
};
const onResult = vi.fn();
function mount(proposal: Proposal) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <Review proposal={proposal} onResult={onResult} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.allowed = true;
  mocks.token.mockResolvedValue({ claims: { auth_time: Math.floor(Date.now() / 1000) } });
});
afterEach(() => vi.restoreAllMocks());

describe('UPtin review', () => {
  const target = { integracaoId: 'loja', produtoId: 'p-1', linkDocId: 'v-1' };
  const uptin: MlUptinPreview = {
    ...target,
    itemId: 'MLB4321',
    sellerId: 786,
    estado: 'elegivel',
    status: 'active',
    variacoes: [
      { id: '11', sku: 'CAM-P', produtoId: 'p11', linkDocId: 'l11' },
      { id: '22', sku: 'CAM-G', produtoId: 'p22', linkDocId: 'l22' },
    ],
    bloqueios: [],
    versao: 'b'.repeat(64),
  };
  const preview = { uptin, motivo: 'Separar as ofertas por tamanho', conta: 'Loja Azul' };
  const proposal: Proposal = {
    ...base,
    tool: 'preparar_migracao_uptin',
    input: { ...target, motivo: preview.motivo },
    preview,
    confirmations: [UPTIN_CONFIRMATION],
    warnings: [],
  };
  const send = { uptin, attempt: id };
  const approved: Proposal = {
    ...proposal,
    status: 'sending',
    revision: 9,
    updatedAt: Date.now(),
    send,
  };
  const approval = 'Aprovar e migrar para UPtin';
  const launch = 'Iniciar migração UPtin';
  const check = 'Consultar recibo da migração';

  it('shows the seller and variations and approves a version without starting the migration', async () => {
    mocks.token.mockResolvedValue({ claims: { auth_time: 0 } });
    const review = vi.spyOn(consoleApi, 'review').mockResolvedValue(approved);
    mount(proposal);
    expect(screen.getByText('Anúncio MLB4321')).toBeTruthy();
    expect(screen.getByText(/Loja Azul · Vendedor 786/)).toBeTruthy();
    expect(screen.getByText(/Elegível/)).toBeTruthy();
    expect(screen.getByText(/active/)).toBeTruthy();
    expect(screen.getByText('CAM-P').closest('tr')?.textContent).toContain('p11');
    expect(button(approval).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(UPTIN_CONFIRMATION));
    fireEvent.click(button(approval));
    expect(review).not.toHaveBeenCalled();
    fireEvent.click(button('Confirmar aprovação'));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(approved));
    expect(review).toHaveBeenCalledWith(proposal, 'approve', [UPTIN_CONFIRMATION], undefined);
    expect(screen.queryByLabelText('Senha do ERP')).toBeNull();
    expect(mocks.migrate).not.toHaveBeenCalled();
  });

  it.each([
    ['blocked', { ...uptin, bloqueios: ['Vínculo duplicado.'] }],
    ['not eligible', { ...uptin, estado: 'pendente' }],
    ['incomplete mapping', { ...uptin, variacoes: [] }],
    ['invalid identity', { ...uptin, sellerId: 0 }],
  ])('does not allow approval for %s even if the general block list is empty', (_, value) => {
    mount({ ...proposal, preview: { ...preview, uptin: value } });
    fireEvent.click(screen.getByLabelText(UPTIN_CONFIRMATION));
    expect(button(approval).disabled).toBe(true);
    expect(mocks.migrate).not.toHaveBeenCalled();
  });

  it('requires a recent sign-in to start and checks the ERP receipt even for a provider success', async () => {
    mocks.token.mockResolvedValue({ claims: { auth_time: 0 } });
    mocks.migrate.mockResolvedValue({ estado: 'concluida' });
    const ack = vi
      .spyOn(consoleApi, 'sent')
      .mockResolvedValue({ ...approved, status: 'unconfirmed' });
    mount(approved);
    fireEvent.click(button(launch));
    expect(mocks.migrate).not.toHaveBeenCalled();
    fireEvent.click(button('Confirmar migração'));
    const password = await screen.findByLabelText('Senha do ERP');
    expect(mocks.migrate).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'example-test-password' } });
    fireEvent.click(button('Confirmar migração'));
    await waitFor(() => expect(ack).toHaveBeenCalledWith(approved, 'unconfirmed', undefined));
    expect(mocks.credential).toHaveBeenCalledWith('review@example.test', 'example-test-password');
    expect(mocks.refresh).toHaveBeenCalledWith(true);
    expect(JSON.stringify([mocks.migrate.mock.calls, ack.mock.calls])).not.toContain(
      'example-test-password',
    );
    expect(mocks.migrate).toHaveBeenCalledExactlyOnceWith({
      ...target,
      acao: 'iniciar',
      mcp: { id, revision: 9 },
    });
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'unconfirmed' }));
  });

  it('does not allow the send after permission loss', () => {
    mocks.allowed = false;
    mount(approved);
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
  });

  it('prevents a stale launch even when the confirmation dialog was opened in time', async () => {
    mount(approved);
    fireEvent.click(button(launch));
    vi.spyOn(Date, 'now').mockReturnValue(approved.updatedAt + 600_001);
    mocks.token.mockResolvedValue({ claims: { auth_time: Math.floor(Date.now() / 1000) } });
    fireEvent.click(button('Confirmar migração'));
    await screen.findByText(/A aprovação expirou/);
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
    expect(mocks.migrate).not.toHaveBeenCalled();
  });

  it('does not allow editing a consumed migration after a conflict', () => {
    mount({ ...approved, status: 'conflict', send: { ...send, consumed: true } });
    expect(screen.queryByRole('button', { name: 'Editar proposta' })).toBeNull();
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
  });

  it('refuses a near-miss between the displayed SKU and the approved mapping', () => {
    mount({
      ...approved,
      send: {
        ...send,
        uptin: { ...uptin, variacoes: uptin.variacoes.map((v) => ({ ...v, sku: v.sku + 'P' })) },
      },
    });
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
  });

  it.each(['sending', 'unconfirmed'] as const)(
    'recovers an interrupted %s migration without a second request to ML',
    async (status) => {
      const p = { ...approved, status, send: { ...send, consumed: status === 'sending' } };
      const ack = vi
        .spyOn(consoleApi, 'sent')
        .mockResolvedValue({ ...approved, status: 'applied' });
      mount(p);
      expect(screen.queryByRole('button', { name: launch })).toBeNull();
      fireEvent.click(button(check));
      await waitFor(() => expect(ack).toHaveBeenCalledWith(p, 'unconfirmed', undefined));
      expect(mocks.migrate).not.toHaveBeenCalled();
    },
  );

  it('keeps only receipt checks available if both the migration response and the first receipt are lost', async () => {
    mocks.migrate.mockRejectedValueOnce(new MercadoLivreClientNetworkError('offline'));
    const ack = vi
      .spyOn(consoleApi, 'sent')
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({ ...approved, status: 'unconfirmed' });
    mount(approved);
    fireEvent.click(button(launch));
    fireEvent.click(button('Confirmar migração'));
    await screen.findByText(/Não foi possível concluir a operação/);
    expect(ack).toHaveBeenCalledExactlyOnceWith(
      approved,
      'unconfirmed',
      expect.stringMatching(/resposta/),
    );
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
    fireEvent.click(button(check));
    await waitFor(() => expect(ack).toHaveBeenCalledTimes(2));
    expect(mocks.migrate).toHaveBeenCalledTimes(1);
  });

  it('matches the confirmed items by variation ID regardless of receipt order', () => {
    mount({
      ...approved,
      status: 'applied',
      preview: {
        ...preview,
        destinos: [
          { id: '22', itemId: 'MLB222' },
          { id: '11', itemId: 'MLB111' },
        ],
      },
    });
    expect(screen.getByText('Migração concluída')).toBeTruthy();
    expect(screen.getByText('MLB222').closest('tr')?.textContent).toContain('CAM-G');
    expect(screen.getByText('MLB111').closest('tr')?.textContent).toContain('CAM-P');
    expect(screen.queryByRole('button', { name: launch })).toBeNull();
  });
});

describe('Mercado Livre listing review', () => {
  const group = { attribute_group_id: 'OTHERS', attribute_group_name: 'Outros' };
  const brand = { id: 'BRAND', value_id: '10', name: 'Marca', value_name: 'Marca Teste', ...group };
  const listing = (attributes: unknown) => ({
    title: 'Camiseta',
    descricao: 'Texto',
    category_id: 'MLB1234',
    listing_type_id: 'gold_special',
    attributes,
  });
  const before = [
    brand,
    { id: 'COMPOSITION', name: 'Composição', value_name: '100% Algodão penteado', ...group },
    {
      id: 'FABRIC_TYPE',
      value_id: '20',
      name: 'Tipo de tecido',
      value_name: 'Poliéster',
      ...group,
    },
  ];
  const named = [
    brand,
    { id: 'FABRIC_TYPE', value_name: 'Algodão' },
    { id: 'COMPOSITION', value_name: '100% Algodão' },
  ];
  const listingProposal = (antes: unknown, depois: unknown, extra = {}): Proposal => ({
    ...base,
    tool: 'propor_anuncio',
    input: {},
    confirmations: [],
    preview: {
      produtoId: 'abc',
      integracaoId: 'conta-1',
      linkDocId: 'vinculo-1',
      itemId: 'MLB4321',
      sellerId: 786,
      estado: 'pa',
      status: 'paused',
      motivo: 'Alinhar ao cadastro',
      antes,
      depois,
      pendencias: [],
      ...extra,
    },
  });
  const cells = (row: HTMLElement) =>
    within(row)
      .getAllByRole('cell')
      .map((c) => c.textContent);
  const changed = () =>
    within(screen.getByRole('table', { name: 'Atributos alterados' }))
      .getAllByRole('row')
      .slice(1);
  beforeEach(() => {
    mocks.accounts = new Map([['conta-1', { nome: 'Loja Azul' }]]);
  });

  it('shows only the changed attributes, by name, and asks for nothing when every name is known', () => {
    mount(listingProposal(listing(before), listing(named)));
    expect(changed().map(cells)).toEqual([
      ['ComposiçãoAlterado', '100% Algodão penteado', '100% Algodão'],
      ['Tipo de tecidoAlterado', 'Poliéster', 'Algodão'],
    ]);
    expect(screen.queryByRole('table', { name: 'Atributos sem alteração' })).toBeNull();
    fireEvent.click(button('Ver 1 atributo sem alteração'));
    const same = screen.getByRole('table', { name: 'Atributos sem alteração' });
    expect(same.textContent).toContain('MarcaMarca Teste');
    // The raw keys stay only under «Todos os dados da proposta».
    expect(screen.queryByText(/attribute_group_id = /)).toBeNull();
    expect(screen.queryByText(/value_id = /)).toBeNull();
    expect(mocks.attributes).not.toHaveBeenCalled();
  });

  it('names the account and the states, and links the listing', () => {
    mount(listingProposal(listing(before), listing(named)));
    expect(screen.getByText('Loja Azul')).toBeTruthy();
    expect(screen.getByText('Situação no ERP').parentElement!.textContent).toContain('Pausado');
    expect(screen.getByText('Situação no Mercado Livre').parentElement!.textContent).toContain(
      'Pausado',
    );
    expect(screen.getByRole('link', { name: 'MLB4321' }).getAttribute('href')).toBe(
      'https://produto.mercadolivre.com.br/MLB-4321',
    );
    expect(screen.queryByText('vinculo-1')).toBeNull();
  });

  it('does not link a User Products family id', () => {
    mount(listingProposal(listing(before), listing(named), { itemId: '998877' }));
    expect(screen.getByText('998877')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '998877' })).toBeNull();
  });

  it('takes a missing name from the category, also in the pending issues', async () => {
    mocks.attributes.mockResolvedValue({
      leaf: true,
      omitidos: [],
      atributos: [
        { id: 'UNITS_PER_PACK', name: 'Unidades por pacote' },
        { id: 'GENDER', name: 'Gênero' },
      ],
    });
    mount(
      listingProposal(
        listing(before),
        listing([...before, { id: 'UNITS_PER_PACK', value_name: '1' }]),
        { pendencias: ['Atributo obrigatório: GENDER', 'Preencha o título.'] },
      ),
    );
    expect(await screen.findByText('Unidades por pacote')).toBeTruthy();
    expect(changed().map(cells)).toEqual([['Unidades por pacoteNovo', '—', '1']]);
    expect(screen.getByText('Atributo obrigatório: Gênero')).toBeTruthy();
    expect(screen.getByText('Preencha o título.')).toBeTruthy();
    expect(mocks.attributes).toHaveBeenCalledExactlyOnceWith({
      integracaoId: 'conta-1',
      categoryId: 'MLB1234',
    });
  });

  it('shows the code and still allows approval when the names cannot be read', async () => {
    mocks.attributes.mockRejectedValue(
      new MercadoLivreClientHttpError('reconecte', 409, 'ML_REAUTH_REQUIRED'),
    );
    mount(
      listingProposal(
        listing(before),
        listing([...before, { id: 'UNITS_PER_PACK', value_name: '1' }]),
      ),
    );
    expect(await screen.findByText(/Alguns nomes não estão disponíveis/)).toBeTruthy();
    expect(screen.getByText('UNITS_PER_PACK')).toBeTruthy();
    expect(button('Aprovar versão 8').disabled).toBe(false);
  });

  it('keeps an unreadable attribute list on the screen as raw data', () => {
    const repeated = [brand, { ...brand, value_name: 'Outra marca' }];
    mount(listingProposal(listing(before), listing(repeated)));
    expect(screen.queryByRole('table', { name: 'Atributos alterados' })).toBeNull();
    expect(screen.getByText(/value_name = Outra marca/)).toBeTruthy();
  });

  it('lists every attribute of a new listing without a column for the past', () => {
    mount(listingProposal(null, listing([brand]), { itemId: null, estado: 'r', status: null }));
    expect(
      within(screen.getByRole('table', { name: 'Atributos do novo anúncio' })).getByText('Marca'),
    ).toBeTruthy();
    expect(screen.getByText('Ainda não publicado')).toBeTruthy();
    expect(screen.getByText('Clássico')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Atributos alterados' })).toBeNull();
  });
});

describe('size-guide review', () => {
  const column = (id: string, name: string, tags: string[] = []) => ({
    component: 'TEXT_INPUT',
    label: name,
    attributes: [{ id, name, value_type: 'string', tags }],
  });
  const domainSpec = {
    input: {
      groups: [
        {
          components: [
            {
              component: 'COMBO',
              label: 'Gênero',
              attributes: [
                {
                  id: 'GENDER',
                  name: 'Gênero',
                  value_type: 'list',
                  tags: ['grid_template_required', 'grid_filter'],
                  values: [{ id: '1', name: 'Feminino' }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const gridSpec = {
    input: {
      groups: [
        {
          components: [
            {
              component: 'GRID',
              components: [
                column('SIZE', 'Tamanho', ['main_attribute_candidate']),
                column('CHEST', 'Contorno do peito', ['BODY_MEASURE']),
                {
                  component: 'LINKED_BY_CONNECTOR_INPUT',
                  label: 'Altura',
                  attributes: [
                    { id: 'HEIGHT_FROM', name: 'Altura de', value_type: 'number_unit' },
                    { id: 'HEIGHT_TO', name: 'Altura até', value_type: 'number_unit' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  };
  const grupoDeVariacoesUid = '/grupoDeVariacoes/g1';
  const guide = (chest: string, extra = {}) => ({
    nome: 'Guia de blusas',
    domain_id: 'MLB-T_SHIRTS',
    tipo: 'BODY_MEASURE',
    grupoDeVariacoesUid,
    attributes: [{ id: 'GENDER', value_id: '1', value_name: 'Feminino' }],
    rows: [
      {
        varianteUid: '/grupoDeVariacoes/g1/variante/v-p',
        attributes: [
          { id: 'SIZE', value_name: 'P' },
          { id: 'CHEST', value_name: chest, unit_id: 'cm' },
          { id: 'HEIGHT_FROM', value_name: '150', unit_id: 'cm' },
          { id: 'HEIGHT_TO', value_name: '160', unit_id: 'cm' },
        ],
      },
    ],
    ...extra,
  });
  const guideProposal = (depois: unknown, antes: unknown = null, extra = {}): Proposal => ({
    ...base,
    tool: 'propor_alteracao_tabela',
    input: {},
    confirmations: [],
    preview: {
      tabMediId: 't1',
      integracaoId: 'conta-1',
      chartIndex: 0,
      antes,
      depois,
      variantes: [{ id: 'v-p', nome: 'Pequeno' }],
    },
    ...extra,
  });
  const headings = () => screen.getAllByRole('columnheader').map((h) => h.textContent);
  const answer = (input: { attributes?: unknown }) =>
    Promise.resolve(input.attributes ? gridSpec : domainSpec);

  it('names the columns, the guide attributes, the sizes and the measure type', async () => {
    mocks.specs.mockImplementation(answer);
    mount(guideProposal(guide('91'), guide('90,5')));
    expect(await screen.findAllByText('Contorno do peito')).toHaveLength(2);
    const columns = ['Variação', 'Tamanho', 'Contorno do peito', 'Altura de', 'Altura até'];
    expect(headings()).toEqual([...columns, ...columns]);
    expect(screen.getAllByText('Gênero:')[0]!.parentElement!.textContent).toBe('Gênero: Feminino');
    expect(screen.getAllByText('1. Pequeno')).toHaveLength(2);
    expect(screen.getByText('Tamanhos do grupo').parentElement!.textContent).toContain('Pequeno');
    expect(screen.queryByText(/id = v-p/)).toBeNull();
    expect(screen.getAllByText('Medidas do corpo')).toHaveLength(2);
    expect(screen.getByText('90,5 cm')).toBeTruthy();
    expect(screen.getByText('91 cm')).toBeTruthy();
    expect(screen.queryByText(/Alguns nomes não/)).toBeNull();
    // The two reads of the guide editor, whatever the number of guides on the screen.
    expect(mocks.specs.mock.calls).toEqual([
      [{ integracaoId: 'conta-1', domainId: 'MLB-T_SHIRTS' }],
      [
        {
          integracaoId: 'conta-1',
          domainId: 'MLB-T_SHIRTS',
          attributes: [
            {
              id: 'GENDER',
              value_id: '1',
              value_name: 'Feminino',
              values: [{ id: '1', name: 'Feminino' }],
            },
          ],
        },
      ],
    ]);
  });

  it('asks for nothing when the guide already carries every name', () => {
    mount(
      guideProposal({
        ...guide('91'),
        attributes: [{ id: 'GENDER', name: 'Gênero', value_name: 'Feminino' }],
        rows: [
          { varianteUid: 'P', attributes: [{ id: 'SIZE', name: 'Tamanho', value_name: 'P' }] },
        ],
      }),
    );
    expect(headings()).toEqual(['Variação', 'Tamanho']);
    expect(screen.getByText('1. P')).toBeTruthy();
    expect(mocks.specs).not.toHaveBeenCalled();
  });

  it('names a choice stored as a code alone, even when every attribute has its name', async () => {
    mocks.specs.mockImplementation(answer);
    const coded = (code: string) => ({
      ...guide('91'),
      attributes: [{ id: 'GENDER', name: 'Gênero', value_id: code }],
      rows: [{ varianteUid: 'P', attributes: [{ id: 'SIZE', name: 'Tamanho', value_name: 'P' }] }],
    });
    const view = mount(guideProposal(coded('1')));
    expect(await screen.findByText('Feminino')).toBeTruthy();
    expect(screen.queryByText(/Alguns nomes não/)).toBeNull();
    view.unmount();
    // An option the specification does not have keeps its code, and the screen says so.
    mount(guideProposal(coded('99')));
    expect(await screen.findByText(/Alguns nomes não estão disponíveis/)).toBeTruthy();
    expect(screen.getByText('Gênero:').parentElement!.textContent).toBe('Gênero: 99');
  });

  it('shows the codes and still allows approval when the names cannot be read', async () => {
    mocks.specs.mockRejectedValue(
      new MercadoLivreClientHttpError('reconecte', 409, 'ML_REAUTH_REQUIRED'),
    );
    mount(guideProposal(guide('91')));
    expect(await screen.findByText(/Alguns nomes não estão disponíveis/)).toBeTruthy();
    expect(headings()).toEqual(['Variação', 'SIZE', 'CHEST', 'HEIGHT_FROM', 'HEIGHT_TO']);
    expect(button('Aprovar versão 8').disabled).toBe(false);
  });

  it('keeps the code of a refused cell beside its column name', async () => {
    mocks.specs.mockImplementation(answer);
    mount(
      guideProposal(guide('91'), null, {
        status: 'validation',
        comment: 'Linha 1 · CHEST · Medida inválida',
      }),
    );
    expect(await screen.findByText('Contorno do peito')).toBeTruthy();
    expect(headings()).toEqual([
      'Variação',
      'Tamanho',
      'Contorno do peitoCHEST',
      'Altura de',
      'Altura até',
    ]);
  });
});

describe('catalog review', () => {
  it('gates approval by every impact and a separate human confirmation on the reviewed revision', async () => {
    const call = vi
      .spyOn(consoleApi, 'review')
      .mockResolvedValue({ ...base, status: 'applied', revision: 9 });
    mount(base);
    expect(screen.getByText('Antiga')).toBeTruthy();
    // The unsafe link is dropped; the produto opens from the header and from the bottom row.
    expect(screen.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual(
      [
        ['Abrir produto', '/produtos/abc/editar'],
        ['Abrir produto', '/produtos/abc/editar'],
      ],
    );
    expect(button('Aprovar versão 8').disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Conferi a composição do kit.'));
    fireEvent.click(button('Aprovar versão 8'));
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(button('Confirmar aprovação'));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ status: 'applied' })),
    );
    expect(call).toHaveBeenCalledWith(base, 'approve', base.confirmations, undefined);
    expect(mocks.reauth).not.toHaveBeenCalled();
  });
  it('approves from an old login without asking for the password', async () => {
    mocks.token.mockResolvedValue({ claims: { auth_time: 0 } });
    const applied: Proposal = { ...base, status: 'applied', revision: 9 };
    const call = vi.spyOn(consoleApi, 'review').mockResolvedValue(applied);
    const proposal = { ...base, confirmations: [] };
    mount(proposal);
    fireEvent.click(button('Aprovar versão 8'));
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(button('Confirmar aprovação'));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(applied));
    expect(call).toHaveBeenCalledExactlyOnceWith(proposal, 'approve', [], undefined);
    expect(screen.queryByLabelText('Senha do ERP')).toBeNull();
    expect(mocks.reauth).not.toHaveBeenCalled();
  });
  it('allows a corrected preview without applying the blocked version', async () => {
    const edit = vi.spyOn(consoleApi, 'edit').mockResolvedValue({ ...base, revision: 9 });
    const review = vi.spyOn(consoleApi, 'review');
    const input = {
      produtoId: 'p1',
      alteracoes: { nome: 'Camisa', extraData: { marca: 'Marca antiga', keyWords: ['camisa'] } },
    };
    const proposal = { ...base, input, blocked: ['Confirme a marca.'], confirmations: [] };
    mount(proposal);
    expect(button('Aprovar versão 8').disabled).toBe(true);
    fireEvent.click(button('Editar proposta'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Nome' }), {
      target: { value: 'Camisa azul' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Marca' }), {
      target: { value: 'Marca nova' },
    });
    fireEvent.click(button('Gerar nova prévia'));
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(proposal, {
        produtoId: 'p1',
        alteracoes: {
          nome: 'Camisa azul',
          extraData: { marca: 'Marca nova', keyWords: ['camisa'] },
        },
      }),
    );
    expect(review).not.toHaveBeenCalled();
  });
  it('shows the source image and grid, sends only after a recent sign-in and identifies a rejected cell', async () => {
    mocks.token.mockResolvedValue({ claims: { auth_time: 0 } });
    const uploadId = '59be6a0b-6cd5-400a-a4de-542f072034e8';
    vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: '/9j/' });
    const chart = {
      nome: 'Guia de calças',
      domain_id: 'MLB-PANTS',
      rows: [{ varianteUid: 'P', attributes: [{ id: 'LARGO', value_name: '58 cm' }] }],
    };
    const send = {
      operationId: id,
      integracaoId: 'conta',
      tabMediId: 't1',
      chartIndex: 0,
      chart,
      reviewedSellerId: 7,
      reviewedBaseline: null,
    };
    const proposal: Proposal = {
      ...base,
      tool: 'preparar_envio_tabela_ml',
      status: 'sending',
      preview: { depois: chart, uploadId },
      send,
    };
    const ack = vi
      .spyOn(consoleApi, 'sent')
      .mockResolvedValue({ ...proposal, status: 'validation' });
    mocks.sync.mockResolvedValue({
      status: 'validation',
      operationId: id,
      chartIndex: 0,
      validationErrors: [{ message: 'Medida inválida', attributeIds: ['LARGO'], rowIndex: 0 }],
    });
    mount(proposal);
    expect(screen.getByText('58 cm')).toBeTruthy();
    expect(await screen.findByRole('img')).toBeTruthy();
    fireEvent.click(button('Enviar guia ao Mercado Livre'));
    expect(mocks.sync).not.toHaveBeenCalled();
    fireEvent.click(button('Enviar agora'));
    const password = await screen.findByLabelText('Senha do ERP');
    expect(mocks.sync).not.toHaveBeenCalled();
    fireEvent.change(password, { target: { value: 'example-test-password' } });
    fireEvent.click(button('Enviar agora'));
    await waitFor(() =>
      expect(ack).toHaveBeenCalledWith(proposal, 'validation', 'Linha 1 · LARGO · Medida inválida'),
    );
    expect(mocks.sync).toHaveBeenCalledWith(send);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  });
  it.each(['applied', 'rejected', 'changes'] as const)(
    'still opens the produto of an edit once it is %s',
    (status) => {
      mount({ ...base, status, confirmations: [] });
      const links = screen.getAllByRole('link', { name: 'Abrir produto' });
      expect(links[0]!.getAttribute('href')).toBe('/produtos/abc/editar');
    },
  );
  it('opens a new produto only once the approval created it', () => {
    const created: Proposal = {
      ...base,
      tool: 'propor_produto',
      preview: { produtoId: 'novo', antes: null, depois: {} },
      links: ['/produtos/novo/editar'],
    };
    const { unmount } = mount({ ...created, status: 'rejected' });
    expect(screen.queryAllByRole('link')).toEqual([]);
    unmount();
    mount({ ...created, status: 'applied' });
    expect(screen.getAllByRole('link', { name: 'Abrir produto' })[0]!.getAttribute('href')).toBe(
      '/produtos/novo/editar',
    );
  });
  it('opens each produto of a price proposal from its row', () => {
    mount({
      ...base,
      tool: 'propor_precos',
      links: [],
      input: {},
      preview: {
        alteracoes: [
          { nome: 'Camisa', produtoId: 'p1', precoAtual: 10, precoNovo: 12 },
          { nome: 'Calça', produtoId: 'p2', precoAtual: 20, precoNovo: 22 },
        ],
      },
    });
    expect(screen.getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual(
      [
        ['Camisa', '/produtos/p1/editar'],
        ['Calça', '/produtos/p2/editar'],
      ],
    );
  });
  it('shows a proposal the agent withdrew as final, with its reason and no decision or edit', () => {
    mount({
      ...base,
      status: 'withdrawn',
      revision: 9,
      comment: 'Retirada pelo agente: substituída pela proposta corrigida.',
    });
    expect(screen.getByText('Retirada pelo agente')).toBeTruthy();
    expect(screen.getByText(/substituída pela proposta corrigida/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Aprovar/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Editar proposta' })).toBeNull();
    expect(screen.queryByText('Sua decisão')).toBeNull();
  });
  it('does not offer approval for changes that have not been resubmitted', () => {
    mount({ ...base, status: 'changes', confirmations: [] });
    expect(button('Aprovar versão 8').disabled).toBe(true);
  });
  it('recovers an uncertain operation from the ERP without repeating the ML send', async () => {
    const proposal: Proposal = {
      ...base,
      tool: 'preparar_envio_tabela_ml',
      status: 'unconfirmed',
      preview: { tabMediId: 't1' },
    };
    const ack = vi.spyOn(consoleApi, 'sent').mockResolvedValue({ ...proposal, status: 'applied' });
    mount(proposal);
    expect(screen.queryByRole('button', { name: 'Enviar guia ao Mercado Livre' })).toBeNull();
    fireEvent.click(button('Consultar recibo sem reenviar'));
    await waitFor(() => expect(ack).toHaveBeenCalledWith(proposal, 'unconfirmed', undefined));
    expect(mocks.sync).not.toHaveBeenCalled();
  });
  describe('size-chart send refused by the backend', () => {
    const proposal: Proposal = {
      ...base,
      tool: 'preparar_envio_tabela_ml',
      status: 'sending',
      preview: { tabMediId: 't1' },
      send: {
        operationId: id,
        integracaoId: 'conta',
        tabMediId: 't1',
        chartIndex: 0,
        chart: { nome: 'Guia de calças', domain_id: 'MLB-PANTS', rows: [] },
        reviewedSellerId: 7,
        reviewedBaseline: null,
      },
    };
    const open = 'Enviar guia ao Mercado Livre';
    const receipt = 'Consultar recibo sem reenviar';
    const refusal = 'Envio recusado: entre novamente no ERP. Nada foi enviado.';
    const refuse = (code: string | null) =>
      mocks.sync.mockRejectedValueOnce(new MercadoLivreClientHttpError(refusal, 403, code));

    it('keeps the approval ready to send when the login was not recent enough', async () => {
      refuse('ML_LOGIN_RECENTE_NECESSARIO');
      const applied: Proposal = { ...proposal, status: 'applied' };
      const ack = vi.spyOn(consoleApi, 'sent').mockResolvedValue(applied);
      mount(proposal);
      fireEvent.click(button(open));
      fireEvent.click(button('Enviar agora'));
      expect(await screen.findByText(refusal)).toBeTruthy();
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Enviar agora' })).toBeNull(),
      );
      expect(ack).not.toHaveBeenCalled();
      expect(onResult).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: receipt })).toBeNull();

      mocks.sync.mockResolvedValueOnce({
        status: 'completed',
        operationId: id,
        chartIndex: 0,
        validationErrors: [],
      });
      fireEvent.click(button(open));
      fireEvent.click(button('Enviar agora'));
      await waitFor(() => expect(onResult).toHaveBeenCalledWith(applied));
      expect(ack).toHaveBeenCalledExactlyOnceWith(proposal, 'applied', undefined);
      expect(mocks.sync).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(refusal)).toBeNull();
    });

    it.each([null, 'ML_REAUTH_REQUIRED'])(
      'records another 403 (code %s) as unconfirmed and does not offer to send again',
      async (code) => {
        refuse(code);
        const ack = vi
          .spyOn(consoleApi, 'sent')
          .mockResolvedValue({ ...proposal, status: 'unconfirmed' });
        mount(proposal);
        fireEvent.click(button(open));
        fireEvent.click(button('Enviar agora'));
        await waitFor(() =>
          expect(ack).toHaveBeenCalledExactlyOnceWith(proposal, 'unconfirmed', refusal),
        );
        expect(screen.queryByRole('button', { name: open })).toBeNull();
        expect(button(receipt)).toBeTruthy();
      },
    );
  });
  it('pairs private thumbnails with the proposed order instead of the upload order', async () => {
    const first = { ...buildFotoRefsFromArquivoId('one'), variantePath: null };
    const second = { ...buildFotoRefsFromArquivoId('two'), variantePath: null };
    vi.spyOn(consoleApi, 'photo').mockImplementation(async (id) => ({
      base64: id === 'one' ? 'AAAA' : 'BBBB',
    }));
    mount({
      ...base,
      tool: 'organizar_fotos',
      preview: {
        before: [],
        after: [second, first],
        uploadIds: ['one', 'two'],
        fotosNovas: [
          { ...first, uploadId: 'one' },
          { ...second, uploadId: 'two' },
        ],
      },
    });
    await waitFor(() =>
      expect(screen.getAllByRole('img').map((img) => img.getAttribute('src'))).toEqual([
        'data:image/jpeg;base64,BBBB',
        'data:image/jpeg;base64,AAAA',
      ]),
    );
  });
  it('shows the photos a proposal removes, next to the remaining order', () => {
    const kept = { ...buildFotoRefsFromArquivoId('kept'), variantePath: null };
    const gone = { ...buildFotoRefsFromArquivoId('gone'), variantePath: null };
    const photo = vi.spyOn(consoleApi, 'photo');
    mount({
      ...base,
      tool: 'organizar_fotos',
      preview: {
        before: [gone, kept],
        after: [kept],
        uploadIds: [],
        fotosNovas: [],
        removidas: [0],
      },
    });
    expect(screen.getByText('Fotos removidas')).toBeTruthy();
    expect(screen.getByText('Removida da posição 1')).toBeTruthy();
    expect(screen.getByText('1 · Antes na posição 2')).toBeTruthy();
    expect(photo).not.toHaveBeenCalled();
  });
  it('separates photos kept as references from removed ones, and names a restored photo', () => {
    const foto = (id: string) => ({ ...buildFotoRefsFromArquivoId(id), variantePath: null });
    const [kept, archived, removed, restored] = ['kept', 'archived', 'removed', 'restored'].map(
      foto,
    ) as [Foto, Foto, Foto, Foto];
    mount({
      ...base,
      tool: 'organizar_fotos',
      preview: {
        before: [archived, removed, kept],
        after: [kept, restored],
        uploadIds: [],
        fotosNovas: [],
        removidas: [0, 1],
        arquivadas: [0],
        restauradas: [
          { arquivoId: 'restored', arquivoOuterRef: restored.arquivoOuterRef, variantePath: null },
        ],
      },
    });
    expect(screen.getByText('Vão para as referências')).toBeTruthy();
    expect(screen.getByText('Sai da posição 1')).toBeTruthy();
    expect(screen.getByText('Fotos removidas')).toBeTruthy();
    expect(screen.getByText('Removida da posição 2')).toBeTruthy();
    expect(screen.queryByText('Removida da posição 1')).toBeNull();
    expect(screen.getByText('1 · Antes na posição 3')).toBeTruthy();
    expect(screen.getByText('2 · Restaurada das referências')).toBeTruthy();
    expect(screen.queryByText('arquivadas')).toBeNull();
  });
  it('shows the recipe of each variation of propor_kit by name, without opening anything', () => {
    const side = (nome: string, componentes: unknown[]) => ({ nome, sku: nome, componentes });
    mount({
      ...base,
      tool: 'propor_kit',
      preview: {
        produtoId: 'k',
        antes: side('KIT', []),
        depois: side('KIT', [{ produtoId: 'c', quantidade: 1 }]),
        variacoes: [
          {
            produtoId: 'kp',
            // Same name and quantity, another product: still a change.
            antes: side('KIT-P', [{ produtoId: 'velho', quantidade: 2 }]),
            depois: side('KIT-P', [{ produtoId: 'cp', quantidade: 2 }]),
          },
        ],
        componentes: [
          { produtoId: 'c', nome: 'Camisa', sku: 'CAM', custo: 10 },
          { produtoId: 'cp', nome: 'Camisa P', sku: 'CAM-P', custo: 10 },
          { produtoId: 'velho', nome: 'Camisa P', sku: 'OLD-P', custo: 9 },
        ],
      },
    });
    const table = screen.getByRole('table', { name: 'Componentes: KIT-P – KIT-P' });
    expect(within(table).getByRole('cell', { name: 'CAM-P' })).toBeTruthy();
    expect(screen.getByText('Composição atual: 2 × Camisa P')).toBeTruthy();
  });
  it('lists videos and attachments by name and never asks for a private photo', () => {
    const photo = vi.spyOn(consoleApi, 'photo');
    mount({
      ...base,
      tool: 'organizar_midia',
      input: { id: 'p', tipo: 'anexo', uploadIds: ['c8802d3f-0a92-4a2f-9430-73e1284efdb2'] },
      preview: {
        nome: 'Camisa',
        id: 'p',
        tipo: 'anexo',
        antes: [{ indice: 0, arquivoId: 'old', nome: null }],
        depois: [
          { indice: 0, arquivoId: 'old', nome: null },
          { indice: 1, arquivoId: 'new', nome: 'ficha.pdf' },
        ],
        uploadIds: ['c8802d3f-0a92-4a2f-9430-73e1284efdb2'],
      },
    });
    expect(screen.getByText('Vídeos e anexos', { exact: false })).toBeTruthy();
    expect(screen.getByText('ficha.pdf')).toBeTruthy();
    expect(photo).not.toHaveBeenCalled();
  });
});

describe('a Shopee listing proposal', () => {
  const material = (value_id: number | null, texto: string) => ({
    attribute_id: 1,
    nome: 'Material',
    valores: [{ value_id, texto }],
  });
  const gender = {
    attribute_id: 5,
    nome: 'Gênero',
    valores: [{ value_id: 51, texto: 'Feminino' }],
  };
  const side = (extra = {}) => ({
    item_name: 'Camiseta básica',
    description: null,
    category_id: 200,
    categoria: 'Roupas > Camisetas',
    brand_id: 7,
    marca: 'Acme',
    attributes: [material(11, 'Algodão'), gender],
    ...extra,
  });
  const shopee = (extra = {}): Proposal => ({
    ...base,
    tool: 'propor_anuncio_shopee',
    input: {},
    confirmations: [],
    preview: {
      produtoId: 'abc',
      integracaoId: 'conta-2',
      linkDocId: 'vinculo-2',
      itemId: 987,
      shopId: 555,
      tipo: 'publicado',
      motivo: 'Alinhar ao cadastro',
      antes: side(),
      depois: side(),
      pendencias: [],
      ...extra,
    },
  });
  const rows = () =>
    screen
      .getAllByRole('row')
      .map((row) =>
        within(row)
          .queryAllByRole('cell')
          .map((cell) => cell.textContent),
      )
      .filter((cells) => cells.length);
  beforeEach(() => {
    mocks.accounts = new Map([['conta-2', { nome: 'Loja Laranja' }]]);
  });

  it('shows what changes in words, the account, and the listing on Shopee', () => {
    mount(
      shopee({
        depois: side({
          item_name: 'Camiseta azul',
          brand_id: 0,
          marca: 'Sem marca',
          attributes: [material(12, 'Lã'), gender],
        }),
      }),
    );
    expect(rows()).toEqual([
      ['Título', 'Camiseta básica', 'Camiseta azul'],
      ['Marca', 'Acme', 'Sem marca'],
      ['Material', 'Algodão', 'Lã'],
    ]);
    expect(screen.getAllByText('Anúncio da Shopee').length).toBeGreaterThan(0);
    expect(screen.getByText('Loja Laranja')).toBeTruthy();
    expect(screen.getByRole('link', { name: '987' }).getAttribute('href')).toBe(
      'https://shopee.com.br/product/555/987',
    );
    expect(screen.getByText(/depois de «Republicar»/)).toBeTruthy();
  });

  it('shows a new draft whole, with its pending issues and no link', () => {
    mount(shopee({ tipo: 'novo', itemId: null, antes: null, pendencias: ['Escolha a marca.'] }));
    expect(rows()).toEqual([
      ['Título', '—', 'Camiseta básica'],
      ['Descrição', '—', 'A descrição do produto'],
      ['Categoria', '—', 'Roupas > Camisetas'],
      ['Marca', '—', 'Acme'],
      ['Material', '—', 'Algodão'],
      ['Gênero', '—', 'Feminino'],
    ]);
    expect(screen.getByText('Novo rascunho')).toBeTruthy();
    expect(screen.getByText('Escolha a marca.')).toBeTruthy();
    expect(screen.getByText(/antes de «Publicar»/)).toBeTruthy();
  });

  it('tells a typed value from the option with the same words', () => {
    mount(shopee({ antes: side({ attributes: [material(null, 'Algodão'), gender] }) }));
    expect(rows()).toEqual([['Material', 'Algodão (texto digitado)', 'Algodão (opção da Shopee)']]);
  });

  it('keeps two attributes with the same name apart', () => {
    const other = { ...material(21, 'Forro de lã'), attribute_id: 2 };
    mount(shopee({ depois: side({ attributes: [other, gender] }) }));
    expect(rows()).toEqual([
      ['Material', 'Algodão', '—'],
      ['Material (2)', '—', 'Forro de lã'],
    ]);
  });
});
