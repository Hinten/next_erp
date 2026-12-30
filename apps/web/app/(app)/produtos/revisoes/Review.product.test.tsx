import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { initializeApp } from 'firebase/app';
import { getFirestore, type DocumentReference } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildFotoRefsFromArquivoId,
  grupoDeVariacoesSchema,
  MCP_PRODUTO_CAMPOS_MERCHANT,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi, type Proposal } from '@/lib/erp-mcp/console';
import { AdminClientHttpError } from '@/lib/firebase/callable';
import { Review } from './Review';
import { useGrupos } from './variationNames';

const db = getFirestore(
  initializeApp({ projectId: 'demo-revisao-produto' }, 'revisao-produto'),
  'default',
);

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u', getIdTokenResult: vi.fn(), getIdToken: vi.fn() } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => db }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
// No Firestore traffic: the only document this screen reads is the replaced
// category (for its name); every list is empty.
vi.mock('@delfrance/data/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
  useSnapshot: () => ({ data: [], loading: false, error: undefined, fromCache: false }),
  useDocSnapshot: (ref: DocumentReference | null) =>
    ref?.path === 'categorias/cat-a'
      ? { data: { id: 'cat-a', data: { nome: 'Camisetas' } }, loading: false, fromCache: false }
      : ref?.path.startsWith('arquivos/')
        ? {
            data: { id: ref.id, data: { url: 'https://original.example.test/' + ref.id } },
            loading: false,
            fromCache: false,
          }
        : { data: null, loading: false, error: undefined, fromCache: false },
}));
// The thumbnail's url differs from the original's on purpose: were they equal, a viewer
// that only enlarged the thumbnail would pass.
vi.mock('@/lib/produtos/fotoCapa', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/produtos/fotoCapa')>()),
  useProdutoFotoUrl: (_db: unknown, ids: string[]) => ({
    resolved: true,
    photo: { id: ids[0], url: 'https://miniatura.example.test/' + ids[0] },
  }),
}));
// The groups the review names options from. Everything else in the module is real.
vi.mock('./variationNames', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./variationNames')>()),
  useGrupos: vi.fn(),
}));
const option = (grupo: string, id: string) =>
  'documents/grupoDeVariacoes/' + grupo + '/variacoes/' + id;
const tamanho = {
  id: 'tam',
  data: grupoDeVariacoesSchema.parse({
    nome: 'Tamanho',
    variacoes: [
      { id: 'p', nome: 'Pequena', codigo: '-P' },
      { id: 'm', nome: 'Média', codigo: '-M' },
      { id: 'g', nome: 'Grande', codigo: '-G' },
    ],
  }),
};

const product = {
  nome: 'Camiseta básica',
  sku: 'CAM-01',
  gtin: null,
  codPai: null,
  codFornecedor: null,
  categoriaProdutoOuterRef: 'documents/categorias/cat-a',
  tabelaDeMedidasModaUid: null,
  custo: 20,
  precos: null,
  propagatePriceToChildren: true,
  pesoBrutoKg: 0.3,
  pesoLiquidoKg: 0.25,
  larguraCm: 20,
  alturaCm: 3,
  profundidadeCm: 25,
  crossdocking: 0,
  ehUsado: false,
  ofereceFreteGratis: false,
  publicado: false,
  ehKit: false,
  ehKitVirtual: false,
  grupoDeVariacoesUid: null,
  variacoesUid: null,
  filhoUnicoId: 'p1-un',
  ordem: null,
  componentes: [],
};
const extra = {
  descricao: 'Algodão',
  marca: 'Marca A',
  metaDescricao: null,
  keyWords: null,
  youtube: null,
  condicao: 1,
  coteudoAdulto: false,
  itensNoKit: null,
  googleMerchantData: { title: 'Antigo' },
};
const input = {
  produtoId: 'p1',
  alteracoes: {
    nome: 'Camiseta premium',
    categoriaId: 'cat-b',
    extraData: { googleMerchantData: { title: 'Novo' } },
  },
};
const edit: Proposal = {
  id: 'c8802d3f-0a92-4a2f-9430-73e1284efdb1',
  revision: 3,
  tool: 'propor_alteracao_produto',
  status: 'review',
  createdAt: 1,
  updatedAt: 2,
  input,
  preview: {
    produtoId: 'p1',
    antes: { ...product, extraData: extra },
    depois: {
      ...product,
      nome: 'Camiseta premium',
      categoriaProdutoOuterRef: 'documents/categorias/cat-b',
      extraData: { ...extra, googleMerchantData: { title: 'Novo' } },
    },
  },
  warnings: [],
  confirmations: [],
  blocked: [],
  links: [],
};

const onResult = vi.fn();
function mount(p: Proposal) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MantineTestProvider>
        <Review proposal={p} onResult={onResult} />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const tab = (name: RegExp) => screen.getByRole('tab', { name });

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(useGrupos).mockReturnValue({ grupos: [] });
  onResult.mockReset();
});

describe('product proposal in the product editor', () => {
  it('shows the edit screen tabs with a count on each changed tab and no diff table', () => {
    mount(edit);
    expect(within(tab(/Dados gerais/)).getByRole('img', { name: '2 campos alterados pela IA' }));
    expect(within(tab(/Descrição/)).getByRole('img', { name: '1 campo alterado pela IA' }));
    expect(tab(/Dimensões e peso/).getAttribute('data-assistant-section')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Antes' })).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Nome' }).value).toBe(
      'Camiseta premium',
    );
  });

  it('tells the current value of a changed field, with the category by name', async () => {
    mount(edit);
    const [nome, categoria] = screen
      .getAllByText('Alterado pela IA')
      .filter((el) => el.getAttribute('tabindex') === '0');
    fireEvent.focus(nome!);
    expect(await screen.findByText('Valor atual: Camiseta básica')).toBeTruthy();
    fireEvent.focus(categoria!);
    expect(await screen.findByText('Valor atual: Camisetas')).toBeTruthy();
  });

  it('turns an edit into a new revision through the server, never approving the old one', async () => {
    const next = { ...edit, revision: 4 };
    const call = vi.spyOn(consoleApi, 'edit').mockResolvedValue(next);
    const review = vi.spyOn(consoleApi, 'review');
    mount(edit);
    expect(button('Aprovar versão 3').disabled).toBe(false);
    fireEvent.change(screen.getByRole('textbox', { name: 'GTIN / EAN' }), {
      target: { value: '7890000000000' },
    });
    await waitFor(() => expect(button('Aprovar versão 3').disabled).toBe(true));
    expect(screen.getByText('Gere uma nova prévia com as suas edições antes de aprovar.'));
    await act(async () => {
      fireEvent.click(button('Gerar nova prévia'));
    });
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith(edit, {
        produtoId: 'p1',
        alteracoes: { ...input.alteracoes, gtin: '7890000000000' },
      }),
    );
    expect(onResult).toHaveBeenCalledWith(next);
    expect(review).not.toHaveBeenCalled();
  });

  it('keeps the edit and says why when the server refuses it', async () => {
    vi.spyOn(consoleApi, 'edit').mockRejectedValue(
      new AdminClientHttpError('Esta revisão não está mais disponível. Recarregue.', 409, null),
    );
    mount(edit);
    fireEvent.change(screen.getByRole('textbox', { name: 'GTIN / EAN' }), {
      target: { value: '789' },
    });
    await act(async () => {
      fireEvent.click(button('Gerar nova prévia'));
    });
    expect(await screen.findByText(/Esta revisão não está mais disponível/)).toBeTruthy();
    expect(onResult).not.toHaveBeenCalled();
    expect(button('Aprovar versão 3').disabled).toBe(true);
  });

  it.each(['applied', 'rejected'] as const)('shows a %s proposal read-only', (status) => {
    mount({ ...edit, status });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Nome' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Gerar nova prévia' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Editar dados avançados' })).toBeNull();
    expect(screen.getAllByText('Alterado pela IA').length).toBeGreaterThan(0);
  });

  it('keeps the fields the tool cannot take read-only, and the cost of a kit', () => {
    mount({
      ...edit,
      preview: {
        ...edit.preview,
        depois: {
          ...(edit.preview.depois as object),
          ehKit: true,
          componentes: [{ produtoId: 'c1', quantidade: 2 }],
        },
      },
    });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Nome' }).disabled).toBe(false);
    fireEvent.click(tab(/Preço e custo/));
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Custo' }).disabled).toBe(true);
    fireEvent.click(tab(/Kit/));
    expect(screen.getByRole('cell', { name: 'c1' })).toBeTruthy();
  });

  describe('the components of a new kit', () => {
    const child = (id: string, sku: string, componentes: unknown[]) => ({
      produtoId: id,
      versao: null,
      antes: null,
      depois: {
        ...product,
        nome: 'Kit ' + id,
        sku,
        filhoUnicoId: null,
        ordem: 0,
        ehKit: true,
        componentes,
      },
    });
    const kit = (variacoes: unknown[], filhoUnicoId: string | null = null): Proposal => ({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Kit', componentes: [{ produtoId: 'pai', quantidade: 1 }] },
      preview: {
        produtoId: 'k1',
        antes: null,
        depois: {
          ...product,
          nome: 'Kit',
          sku: 'KIT',
          filhoUnicoId,
          ehKit: true,
          componentes: [{ produtoId: 'pai', quantidade: 1 }],
        },
        variacoes,
        componentes: [
          { produtoId: 'pai', nome: 'Camisa', sku: 'CAM', custo: 10 },
          { produtoId: 'cp', nome: 'Camisa P', sku: 'CAM-P', custo: 10 },
          { produtoId: 'cm', nome: 'Camisa M', sku: 'CAM-M', custo: 10 },
        ],
      },
    });

    it('shows each variation with its own components by name, and marks an empty one', () => {
      mount(
        kit([
          child('kp', 'KIT-P', [{ produtoId: 'cp', quantidade: 2 }]),
          child('km', 'KIT-M', [{ produtoId: 'cm', quantidade: 3 }]),
          child('kg', 'KIT-G', []),
        ]),
      );
      fireEvent.click(tab(/^Kit/));
      const p = screen.getByRole('table', { name: 'Componentes: KIT-P – Kit kp' });
      expect(within(p).getByRole('cell', { name: 'Camisa P' })).toBeTruthy();
      expect(within(p).getByRole('cell', { name: '2' })).toBeTruthy();
      expect(within(p).queryByRole('cell', { name: 'Camisa M' })).toBeNull();
      const m = screen.getByRole('table', { name: 'Componentes: KIT-M – Kit km' });
      expect(within(m).getByRole('cell', { name: 'Camisa M' })).toBeTruthy();
      expect(screen.getAllByText('Sem componentes')).toHaveLength(1);
      expect(screen.getByText('KIT-G – Kit kg')).toBeTruthy();
    });

    it('does not list the hidden member of a kit without variations', () => {
      const member = child('un', 'KIT', [{ produtoId: 'pai', quantidade: 1 }]);
      mount(kit([{ ...member, depois: { ...member.depois, nome: 'Kit' } }], 'un'));
      fireEvent.click(tab(/^Kit/));
      expect(screen.getAllByRole('table', { name: /^Componentes: / })).toHaveLength(1);
    });
  });

  it('lists the input keys the editor does not show, for a new produto', () => {
    mount({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Caneca', sku: 'CAN-01', tabelaFutura: 't9' },
      preview: { produtoId: 'p2', antes: null, depois: { ...product, nome: 'Caneca' } },
    });
    expect(screen.getByText('Outros dados da proposta')).toBeTruthy();
    expect(screen.getByText('tabelaFutura: t9')).toBeTruthy();
  });

  it('opens a bare new produto preview clean, so it can be approved as proposed', async () => {
    mount({
      ...edit,
      tool: 'propor_produto',
      input: {},
      preview: { produtoId: 'p3', antes: null, depois: { nome: 'Camisa', sku: 'CAM-01' } },
    });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: /^SKU/ }).value).toBe('CAM-01');
    // Give any mount-time normalisation a chance to dirty the form before reading the button.
    await act(async () => {});
    expect(button('Aprovar versão 3').disabled).toBe(false);
  });

  it('shows the photos, videos and attachments of a new product from its single proposal', async () => {
    const cover = { ...buildFotoRefsFromArquivoId('capa'), variantePath: null };
    const blue = {
      ...buildFotoRefsFromArquivoId('azul'),
      variantePath: 'documents/grupoDeVariacoes/cor/variacoes/azul',
    };
    vi.spyOn(consoleApi, 'photo').mockImplementation(async (id) => ({
      base64: id === 'capa' ? 'CCCC' : 'DDDD',
    }));
    mount({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Camisa', fotos: [{ uploadId: 'capa' }, { uploadId: 'azul' }] },
      preview: {
        produtoId: 'p4',
        antes: null,
        depois: { nome: 'Camisa' },
        fotos: {
          before: [],
          after: [cover, blue],
          removidas: [],
          fotosNovas: [
            { ...cover, uploadId: 'capa' },
            { ...blue, uploadId: 'azul' },
          ],
        },
        videos: [{ uploadId: 'v', nome: 'giro.mp4', tamanho: 20, tipo: 'video/mp4' }],
        anexos: [{ uploadId: 'a', nome: 'ficha.pdf', tamanho: 10, tipo: 'application/pdf' }],
      },
    });
    // The product editor's tab markers are icons with role="img" and no src.
    await waitFor(() =>
      expect(screen.getAllByRole('img').flatMap((img) => img.getAttribute('src') ?? [])).toEqual([
        'data:image/jpeg;base64,CCCC',
        'data:image/jpeg;base64,DDDD',
      ]),
    );
    expect(screen.queryByText('Outros dados da proposta')).toBeNull();
    expect(screen.getAllByText(/Foto nova/)).toHaveLength(2);
    expect(screen.getByText(blue.variantePath)).toBeTruthy();
    expect(screen.getByText('giro.mp4').closest('li')?.textContent).toContain('MP4 · 1 KB');
    expect(screen.getByText('ficha.pdf').closest('li')?.textContent).toContain('PDF · 1 KB');
    expect(screen.getByText('Entra 1 anexo novo.')).toBeTruthy();
  });

  describe('photo zoom', () => {
    const foto = (id: string) => ({ ...buildFotoRefsFromArquivoId(id), variantePath: null });
    const viewer = () => screen.getByRole('dialog');
    const zoomed = () => within(viewer()).getByRole('img').getAttribute('src');

    it('pages from a private photo to one already in the catalog without fetching twice', async () => {
      const photo = vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: 'CCCC' });
      const nova = foto('nova');
      const atual = foto('atual');
      mount({
        ...edit,
        tool: 'organizar_fotos',
        input: {},
        preview: {
          owner: 'product',
          id: 'p1',
          before: [foto('fora'), atual],
          after: [nova, atual],
          removidas: [0],
          fotosNovas: [{ ...nova, uploadId: 'envio' }],
        },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Ampliar foto 1' }));
      expect(within(viewer()).getByText('Foto 1 de 2')).toBeTruthy();
      expect(zoomed()).toBe('data:image/jpeg;base64,CCCC');
      fireEvent.click(button('Próxima foto'));
      expect(zoomed()).toBe('https://original.example.test/atual');
      expect(button('Próxima foto').disabled).toBe(true);
      fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
      expect(zoomed()).toBe('data:image/jpeg;base64,CCCC');
      await act(async () => {});
      expect(photo).toHaveBeenCalledExactlyOnceWith('envio');

      // The removed photo is a gallery of its own: the arrows cannot reach it from the others.
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(button('Ampliar foto removida 1'));
      expect(within(viewer()).getByText('Foto 1 de 1')).toBeTruthy();
      expect(zoomed()).toBe('https://original.example.test/fora');
      // Photos carry no server link: the produto comes from the proposal itself.
      expect(
        screen
          .getAllByRole('link', { name: 'Abrir produto', hidden: true })[0]!
          .getAttribute('href'),
      ).toBe('/produtos/p1/editar');
    });

    it('keeps archived and removed photos in separate viewers', () => {
      mount({
        ...edit,
        tool: 'organizar_fotos',
        input: {},
        preview: {
          owner: 'product',
          id: 'p1',
          before: [foto('some'), foto('guardada')],
          after: [],
          removidas: [0, 1],
          arquivadas: [1],
          fotosNovas: [],
        },
      });
      for (const [name, id] of [
        ['Ampliar foto arquivada 1', 'guardada'],
        ['Ampliar foto removida 1', 'some'],
      ] as const) {
        fireEvent.click(button(name));
        expect(within(viewer()).getByText('Foto 1 de 1')).toBeTruthy();
        expect(zoomed()).toBe('https://original.example.test/' + id);
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
      }
    });

    it('zooms the evidence photos, and offers none for a photo that expired', async () => {
      vi.spyOn(consoleApi, 'photo').mockImplementation(async (id) => {
        if (id === 'velha') throw new AdminClientHttpError('Foto ausente.', 409, null);
        return { base64: 'DDDD' };
      });
      mount({
        ...edit,
        preview: { ...edit.preview, evidencias: [{ uploadId: 'velha' }, { uploadId: 'boa' }] },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Ampliar foto 2' }));
      expect(zoomed()).toBe('data:image/jpeg;base64,DDDD');
      expect(await screen.findByText('Foto indisponível ou expirada.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Ampliar foto 1', hidden: true })).toBeNull();
    });
  });

  describe('a complete edit of one produto', () => {
    const foto = (id: string) => ({ ...buildFotoRefsFromArquivoId(id), variantePath: null });
    const family = { ...product, filhoUnicoId: null, extraData: extra };
    const child = (id: string, over: object) => {
      const antes = { ...product, filhoUnicoId: null, nome: 'Camiseta ' + id, sku: 'CAM-' + id };
      return { produtoId: id, versao: 'v', antes, depois: { ...antes, ...over } };
    };
    const media = (antes: string[], depois: string[], removidos: number[], novos: string[]) => ({
      antes: antes.map((nome) => ({ nome })),
      depois: depois.map((nome) => ({ nome })),
      removidos,
      novos,
    });
    const input = {
      produtoId: 'p1',
      alteracoes: { nome: 'Camiseta premium', extraData: { marca: 'Marca B' } },
      variacoes: { variacoes: [{ produtoId: 'P', gtin: '7891234567895' }] },
      fotos: { uploadIds: ['envio'], remover: [0] },
      videos: { remover: [0] },
      precos: [{ listaId: 'varejo', regra: {} }],
    };
    const complete: Proposal = {
      ...edit,
      tool: 'propor_edicao_produto',
      input,
      preview: {
        produtoId: 'p1',
        nome: 'Camiseta premium',
        antes: family,
        depois: { ...family, nome: 'Camiseta premium', extraData: { ...extra, marca: 'Marca B' } },
        variacoes: [child('P', { gtin: '7891234567895' }), child('M', {})],
        fotos: {
          before: [foto('velha')],
          after: [foto('nova')],
          removidas: [0],
          arquivadas: [0],
          restauradas: [],
          fotosNovas: [{ ...foto('nova'), uploadId: 'envio' }],
        },
        videos: media(['giro.mp4'], [], [0], []),
        precos: [
          {
            listaId: 'varejo',
            nomeLista: 'Varejo',
            alteracoes: [
              { produtoId: 'P', nome: 'Camiseta P', sku: 'CAM-P', precoAtual: 50, precoNovo: 65 },
            ],
          },
        ],
      },
    };
    const parts = () =>
      within(screen.getByRole('table', { name: 'O que muda' }))
        .getAllByRole('row')
        .map((row) => row.textContent);

    beforeEach(() => {
      vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: 'CCCC' });
    });

    it('lists every part with what approval changes, and shows each one', () => {
      mount(complete);
      expect(parts()).toEqual([
        'Dados das variações1 variação editadaTirar da proposta',
        'Dados do produto2 campos: Nome, MarcaTirar da proposta',
        'Fotos1 foto nova1 foto sai da galeria e vai para as referênciasTirar da proposta',
        'Vídeos1 arquivo excluídoTirar da proposta',
        expect.stringMatching(/^PreçosVarejo: R\$\s50,00 → R\$\s65,00Tirar da proposta$/),
      ]);
      expect(screen.getByText(/giro\.mp4/)).toBeTruthy();
      expect(screen.getByText('Preços · Varejo')).toBeTruthy();
      expect(screen.queryByText('Outros dados da proposta')).toBeNull();
      fireEvent.click(tab(/Variações/));
      expect(screen.getByText('7891234567895')).toBeTruthy();
      expect(screen.getByText('Atual: —')).toBeTruthy();
      expect(screen.getAllByText('Sem mudança')).toHaveLength(1);
      expect(button('Aprovar versão 3').disabled).toBe(false);
    });

    it('takes one part out through a new preview, keeping the others', async () => {
      const next = { ...complete, revision: 4 };
      const call = vi.spyOn(consoleApi, 'edit').mockResolvedValue(next);
      mount(complete);
      fireEvent.click(button('Tirar da proposta: Vídeos'));
      expect(call).not.toHaveBeenCalled();
      const dialog = await screen.findByRole('dialog');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Gerar nova prévia' }));
      });
      const { videos: _videos, ...kept } = input;
      expect(call).toHaveBeenCalledExactlyOnceWith(complete, kept);
      expect(onResult).toHaveBeenCalledWith(next);
    });

    it('offers no removal for the only part, nor on a decided proposal', () => {
      const { alteracoes, produtoId } = input;
      mount({ ...complete, input: { produtoId, alteracoes } });
      expect(screen.queryByRole('button', { name: /^Tirar da proposta/ })).toBeNull();
      cleanup();
      mount({ ...complete, status: 'applied' });
      expect(screen.queryByRole('button', { name: /^Tirar da proposta/ })).toBeNull();
    });

    it.each(['fotos', 'videos', 'precos', 'variacoes'] as const)(
      'refuses approval when the preview does not describe the %s part',
      (part) => {
        mount({ ...complete, preview: { ...complete.preview, [part]: null } });
        expect(screen.getByText(/verificar todas as partes desta edição/)).toBeTruthy();
        expect(button('Aprovar versão 3').disabled).toBe(true);
      },
    );

    const unit = (id: string, over: object) => ({ ...child(id, over), antes: null });
    const recipe = [{ produtoId: 'c1', quantidade: 2 }];
    const kitPreview = {
      ...complete.preview,
      depois: { ...family, componentes: recipe },
      componentes: [],
      variacoes: [child('P', { componentes: recipe }), child('M', { componentes: recipe })],
    };
    const kitInput = {
      componentes: recipe,
      variacoes: ['P', 'M'].map((produtoId) => ({ produtoId, componentes: recipe })),
    };
    // The single unit of a simple product becomes its only variation: no row is born new.
    const reused = child('P', { variacoesUid: [option('tam', 'p')] });
    const open = () => {
      const blocked = !!screen.queryByText(/verificar todas as partes desta edição/);
      expect(button('Aprovar versão 3').disabled).toBe(blocked);
      return !blocked;
    };

    it.each([
      ['a price list with no row', { precos: input.precos }, { precos: [] }],
      [
        'a price list with no change',
        { precos: input.precos },
        { precos: [{ listaId: 'varejo' }] },
      ],
      [
        'one of two price lists',
        { precos: [...input.precos, { listaId: 'atacado', regra: {} }] },
        {},
      ],
      ['an edited variation', { variacoes: input.variacoes }, { variacoes: [child('M', {})] }],
      ['new variations', { novasVariacoes: {} }, {}],
      [
        'a kit recipe that cannot be read',
        { kit: kitInput },
        {
          ...kitPreview,
          variacoes: [
            child('P', { componentes: [{ produtoId: 'c1', quantidade: 'dois' }] }),
            kitPreview.variacoes[1],
          ],
        },
      ],
      [
        'a kit variation without a recipe',
        { kit: kitInput },
        { ...kitPreview, variacoes: [child('P', {}), kitPreview.variacoes[1]] },
      ],
      ['a new photo', { fotos: { uploadIds: ['envio', 'outro'], remover: [0] } }, {}],
      ['a removed video', { videos: { remover: [0, 1] } }, {}],
      [
        'another size chart',
        { tabelaMedidas: { tabMediId: 't1' } },
        { tabelaMedidas: { tabMediId: 't2' } },
      ],
    ])('refuses approval when the preview leaves out %s', (_name, parts, preview) => {
      mount({
        ...complete,
        input: { produtoId: 'p1', ...parts },
        preview: { ...complete.preview, ...preview },
      });
      expect(open()).toBe(false);
    });

    it.each([
      ['a kit', { kit: kitInput }, kitPreview, 'Composição do produto pai e de 2 variações'],
      [
        'a created variation',
        { novasVariacoes: {} },
        { variacoes: [child('P', {}), unit('G', {})] },
        '1 variação criada',
      ],
      [
        'the single unit reused as a variation',
        { novasVariacoes: {} },
        { variacoes: [reused] },
        '1 variação criada',
      ],
    ])('opens approval when the preview describes %s', (_name, parts, preview, line) => {
      mount({
        ...complete,
        input: { produtoId: 'p1', ...parts },
        preview: { ...complete.preview, ...preview },
      });
      expect(screen.getByText(line)).toBeTruthy();
      expect(open()).toBe(true);
    });

    it('names the Google Merchant fields as the product screen does', () => {
      const googleMerchantData = Object.fromEntries(
        MCP_PRODUTO_CAMPOS_MERCHANT.map((key) => [key, 'x']),
      );
      mount({
        ...complete,
        input: { produtoId: 'p1', alteracoes: { extraData: { titulo: 'x', googleMerchantData } } },
      });
      expect(parts()).toEqual([
        'Dados do produto9 campos: Título, ID do Google Merchant, Título (Google Merchant), ' +
          'Categoria de produto do Google (Google Merchant), Tipo de produto (Google Merchant), ' +
          'Faixa etária (Google Merchant), Gênero (Google Merchant), ' +
          'Material (Google Merchant), Padrão (Google Merchant)',
      ]);
    });

    it('shows the joined proposals and what the agent chose between them', () => {
      const [a, b] = ['aaaaaaaa-0', 'bbbbbbbb-0'] as const;
      mount({
        ...complete,
        juncao: {
          propostas: [
            { id: a, tool: 'propor_alteracao_produto', comentario: 'Troque a marca.' },
            { id: b, tool: 'organizar_fotos', comentario: null },
          ],
          decisoes: [
            {
              campo: 'variacoes.P.gtin',
              opcoes: [
                { proposta: a, valor: '111' },
                { proposta: null, valor: null },
              ],
              escolhido: '222',
            },
          ],
          motivo: 'Usei o código da etiqueta.',
        },
      });
      expect(screen.getByText('Propostas juntadas (2)')).toBeTruthy();
      expect(screen.getByText('Usei o código da etiqueta.')).toBeTruthy();
      expect(screen.getByText(/Seu comentário: Troque a marca\./)).toBeTruthy();
      const row = within(screen.getByRole('table', { name: 'Decisões do agente' })).getAllByRole(
        'row',
      )[1]!;
      expect(row.textContent).toBe(
        'Dados das variações · CAM-P · GTINEditar produto aaaaaaaa: 111Cadastro atual: —222',
      );
    });
  });

  it('shows the options selected on the parent beside the variations they generate', () => {
    vi.mocked(useGrupos).mockReturnValue({ grupos: [tamanho] });
    const foto = { ...buildFotoRefsFromArquivoId('x'), variantePath: option('tam', 'm') };
    vi.spyOn(consoleApi, 'photo').mockResolvedValue({ base64: 'CCCC' });
    mount({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Camisa', detalhesVariacoes: [{ gtin: '7891234567895' }] },
      preview: {
        produtoId: 'p6',
        antes: null,
        depois: {
          nome: 'Camisa',
          grupoDeVariacoesUid: ['tam', 'sumiu'],
          variacoesUid: [option('tam', 'p'), option('tam', 'm'), option('sumiu', 'x9')],
        },
        fotos: {
          before: [],
          after: [foto],
          removidas: [],
          fotosNovas: [{ ...foto, uploadId: 'x' }],
        },
        variacoes: [
          {
            produtoId: 'p6-v1',
            antes: null,
            depois: { nome: 'Camisa Pequena', sku: 'C-P', gtin: '7891234567895' },
          },
        ],
      },
    });
    fireEvent.click(tab(/Variações/));
    expect(screen.getByText('Opções selecionadas no produto pai')).toBeTruthy();
    const pills = [...document.querySelectorAll('.mantine-Pill-label')].map((e) => e.textContent);
    // The unselected «Grande» is absent; what cannot be resolved is named, never dropped.
    expect(pills).toEqual([
      'Tamanho',
      'sumiu (grupo não carregado)',
      'Pequena (-P)',
      'Média (-M)',
      'x9 (opção não encontrada)',
    ]);
    expect(screen.getByRole('cell', { name: '7891234567895' })).toBeTruthy();
    expect(screen.getByText('Tamanho: Média')).toBeTruthy();
    expect(screen.queryByText('Outros dados da proposta')).toBeNull();
  });

  it('shows the size chart a new product is created with, and marks the field it links', () => {
    const tabelaMedidas = {
      tabMediId: 't1',
      integracaoId: 'acc',
      nome: 'Camisetas adulto',
      codigo: null,
      guias: [
        {
          chartIndex: 0,
          nome: 'Guia básica',
          guia: null,
          dominio: 'MLB-T_SHIRTS',
          enviada: false,
          completa: false,
          cobertura: [
            { produtoId: 'p-v1', linha: 1, tamanho: 'P' },
            { produtoId: 'p-v2', linha: null, tamanho: null },
          ],
        },
      ],
    };
    mount({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Camiseta', tabelaMedidas: { tabMediId: 't1', integracaoId: 'acc' } },
      preview: {
        produtoId: 'p5',
        antes: null,
        depois: { nome: 'Camiseta', tabelaDeMedidasModaUid: 'documents/tabMedi/t1' },
        tabelaMedidas,
      },
    });
    expect(screen.getByText('Tabela de medidas · Camisetas adulto')).toBeTruthy();
    expect(screen.getByText('Não enviada')).toBeTruthy();
    expect(screen.getByText('p-v1').closest('tr')?.textContent).toContain('P');
    expect(screen.getByText('p-v2').closest('tr')?.textContent).toContain(
      'Sem linha correspondente',
    );
    // The chart input is shown, not dumped as raw data; nome + the chart field are marked.
    expect(screen.queryByText('Outros dados da proposta')).toBeNull();
    expect(within(tab(/Dados gerais/)).getByRole('img', { name: '2 campos alterados pela IA' }));
  });

  it('names the account of each guide when the chart was chosen without one, or says there is none', () => {
    const proposal = (guias: unknown[]) => ({
      ...edit,
      tool: 'propor_produto',
      input: { nome: 'Camiseta', tabelaMedidas: { tabMediId: 't1' } },
      preview: {
        produtoId: 'p5',
        antes: null,
        depois: { nome: 'Camiseta', tabelaDeMedidasModaUid: 'documents/tabMedi/t1' },
        tabelaMedidas: { tabMediId: 't1', integracaoId: null, nome: 'Adulto', guias },
      },
    });
    const guia = { chartIndex: 0, nome: 'Básica', enviada: false, cobertura: [] };
    mount(
      proposal([
        { ...guia, integracaoId: 'loja-a' },
        { ...guia, integracaoId: 'loja-b' },
      ]),
    );
    expect(screen.getByText('Conta loja-a')).toBeTruthy();
    expect(screen.getByText('Conta loja-b')).toBeTruthy();
    cleanup();
    mount(proposal([]));
    expect(screen.getByText('Tabela de medidas · Adulto')).toBeTruthy();
    expect(screen.getByText(/não tem guias de tamanhos no ERP/)).toBeTruthy();
  });
});
