import { type ComponentProps, type ReactNode, useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_ILEGIVEL_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  corpoPublicarLiSchema,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  type LinhaAnuncioStatusLi,
  MAX_DESCRICAO_FICHA_LI,
  mensagemAnuncioLi,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MODO_LI,
  type RespostaAnuncioLi,
  type RespostaAnuncioStatusLi,
  type RespostaDesvincularLi,
  type RespostaPublicarLi,
  RESULTADO_ENVIO_PRECO_LI,
} from '@delfrance/schemas';

import { INTERVALO_CARTAO_LI_MS } from '@/lib/loja-integrada/anuncio';
import {
  type LojaIntegradaClient,
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
} from '@/lib/loja-integrada/client';
import { type RascunhoCartaoLi, SEM_RASCUNHO_LI } from '@/lib/loja-integrada/fichaAnuncio';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';
import {
  FILHO_LI,
  PAI_LI,
  respostaAnuncioLiFalsa as cartao,
  semVinculoLi,
  vinculadoLi,
  vinculoComProblemaLi,
} from '@/lib/testing/respostaAnuncioLiFalsa';

import { CartaoAnuncioLi } from './CartaoAnuncioLi';

/**
 * The listing card on the produto page (master plan step 11): what a person reads on it, and what
 * each click sends and leaves behind. It sits inside a REAL outer form, as on the page: no click may
 * ever save the produto. No request leaves this file: the client is a double, and an unexpected call
 * rejects with its own name.
 */

interface Dubles {
  client: LojaIntegradaClient | null;
  bits: Set<bigint>;
  /** The person's permissions were not read yet. */
  lendoBits: boolean;
  /** The confirm button of the unlink dialog, as it was last drawn. */
  confirmarDesvinculo: () => void;
  /** Each drawing of the ficha: the card it was of, the description it showed, typed or stored. */
  desenhos: { fichaEm: number | null; descricao: string | null; digitada: boolean }[];
}
const h = vi.hoisted(
  (): Dubles => ({
    client: null,
    bits: new Set(),
    lendoBits: false,
    confirmarDesvinculo: () => undefined,
    desenhos: [],
  }),
);
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useLojaIntegradaClient: () => h.client,
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: h.bits.has(bit), loading: h.lendoBits }),
}));
vi.mock('./DesvincularLiModal', async (importActual) => {
  const { DesvincularLiModal } = await importActual<typeof import('./DesvincularLiModal')>();
  return {
    DesvincularLiModal: (props: ComponentProps<typeof DesvincularLiModal>) => {
      h.confirmarDesvinculo = props.onConfirmar;
      return <DesvincularLiModal {...props} />;
    },
  };
});

vi.mock('./FichaAnuncioLi', async (importActual) => {
  const { FichaAnuncioLi } = await importActual<typeof import('./FichaAnuncioLi')>();
  return {
    FichaAnuncioLi: (props: ComponentProps<typeof FichaAnuncioLi>) => {
      const { card, edicao } = props;
      h.desenhos.push({
        fichaEm: card.fichaEm,
        descricao: (edicao?.valores ?? card.ficha).descricao,
        digitada: edicao !== null,
      });
      return <FichaAnuncioLi {...props} />;
    },
  };
});

const { enviar, pausar, reativar } = ACAO_ANUNCIO_LI;
const { executando, erro, concluido } = ESTADO_ANUNCIO_LI;
const FILHO_2 = 'prod-filho-2';
const rodando = (acao: string) => ({ emAndamento: true, estado: executando, acao });

const anuncio = vi.fn<LojaIntegradaClient['anuncio']>();
const publicarAnuncio = vi.fn<LojaIntegradaClient['publicarAnuncio']>();
const mudarStatusAnuncio = vi.fn<LojaIntegradaClient['mudarStatusAnuncio']>();
const desvincularAnuncio = vi.fn<LojaIntegradaClient['desvincularAnuncio']>();
const salvarProduto = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
let qc: QueryClient;

beforeEach(() => {
  h.client = lojaIntegradaClientFalso({
    anuncio,
    publicarAnuncio,
    mudarStatusAnuncio,
    desvincularAnuncio,
  });
  h.bits = new Set([PERM.integracao.write]);
  h.lendoBits = false;
  anuncio.mockReset();
  publicarAnuncio.mockReset();
  mudarStatusAnuncio.mockReset();
  desvincularAnuncio.mockReset();
  salvarProduto.mockClear();
  qc = new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS });
});
afterEach(() => {
  onlineManager.setOnline(true);
  qc.clear();
  vi.useRealTimers();
  expect(salvarProduto).not.toHaveBeenCalled();
});

function FormularioDoProduto({ children }: { children: ReactNode }) {
  const form = useForm({ defaultValues: { nome: 'Camisa Exemplo' } });
  return (
    <FormProvider {...form}>
      <form onSubmit={salvarProduto}>
        <input aria-label="Nome do produto" {...form.register('nome')} />
        {children}
        <button type="submit">Salvar</button>
        {/* What a save leaves behind: the same values, as the stored ones. */}
        <button type="button" onClick={() => form.reset(form.getValues())}>
          Produto gravado
        </button>
      </form>
    </FormProvider>
  );
}

type PropsDoCartao = Omit<ComponentProps<typeof CartaoAnuncioLi>, 'rascunho' | 'onRascunho'>;

/** What was typed is held above the card, as in the tab. */
function CartaoComRascunho(props: PropsDoCartao) {
  const [rascunho, setRascunho] = useState(SEM_RASCUNHO_LI);
  return <CartaoAnuncioLi {...props} rascunho={rascunho} onRascunho={setRascunho} />;
}

const PROPS: PropsDoCartao = {
  contaId: 'conta-1',
  produtoId: PAI_LI,
  produto: { nome: 'Camisa Exemplo', sku: 'SKU-A' },
  filhos: [{ id: FILHO_LI, nome: 'Camisa Exemplo M', sku: 'SKU-A-M' }],
  produtoSujoForaDoFormulario: false,
};
const desenhar = (oCartao: ReactNode) =>
  render(
    <MantineTestProvider>
      <QueryClientProvider client={qc}>
        <FormularioDoProduto>{oCartao}</FormularioDoProduto>
      </QueryClientProvider>
    </MantineTestProvider>,
  );
const montar = (over: Partial<PropsDoCartao> = {}) =>
  desenhar(<CartaoComRascunho {...PROPS} {...over} />);

/** The card on screen, `over` a linked product nothing ran on. */
async function abrir(over: Partial<RespostaAnuncioLi> = {}) {
  anuncio.mockResolvedValue(cartao(over));
  montar();
  await screen.findByRole('status', { name: 'Situação do anúncio' });
}

const situacao = () => screen.getByRole('status', { name: 'Situação do anúncio' });
const resultado = () => screen.getByRole('status', { name: 'Resultado do último clique' });
const botao = (name: string) => screen.getByRole('button', { name });
const temBotao = (name: string) => screen.queryByRole('button', { name }) !== null;
const desligado = (name: string) => botao(name).hasAttribute('disabled');
const TRES = ['Enviar', 'Pausar', 'Reativar'];
/** The line under the buttons, or the banner, that says why one is off. */
const razaoDe = (nome: string) =>
  document.getElementById(botao(nome).getAttribute('aria-describedby') ?? '')?.textContent;
const quadroDe = (texto: string | RegExp) => screen.getByText(texto).closest('[role="alert"]');

/** The one row an answer to one product carries. */
const linha = (over: Partial<LinhaAnuncioStatusLi> = {}): RespostaAnuncioStatusLi => ({
  contaId: 'conta-1',
  acao: pausar,
  modo: MODO_LI.on,
  listings: [
    {
      produtoId: PAI_LI,
      solicitadoId: PAI_LI,
      produtoNome: 'Camisa Exemplo',
      idLi: null,
      resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
      motivo: null,
      mensagem: 'Frase da linha.',
      ...over,
    },
  ],
  produtosSemEnvio: [],
});

/** A promise the test ends when it wants. */
function adiada<T>() {
  let resolver: (valor: T) => void = () => undefined;
  let recusar: (err: Error) => void = () => undefined;
  const promessa = new Promise<T>((resolve, reject) => {
    resolver = resolve;
    recusar = reject;
  });
  return { promessa, resolver, recusar };
}

async function pedirPausa() {
  fireEvent.click(botao('Pausar'));
  const dialogo = await screen.findByRole('dialog', { name: 'Pausar na Loja Integrada?' });
  return { dialogo, confirmar: within(dialogo).getByRole('button', { name: 'Pausar' }) };
}

/** One more good read, asked for by hand, from its start to its end. */
async function atualizar(lida = cartao()) {
  const leitura = adiada<RespostaAnuncioLi>();
  anuncio.mockReturnValueOnce(leitura.promessa);
  fireEvent.click(botao('Atualizar'));
  await waitFor(() => expect(desligado('Atualizar')).toBe(true));
  leitura.resolver(lida);
  await waitFor(() => expect(desligado('Atualizar')).toBe(false));
}

/** From here on every read of the card fails. */
const cairLeitura = () => anuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
const VELHOS = 'Não foi possível atualizar. Os dados abaixo podem estar velhos.';

describe('before there is a card', () => {
  it('a loader, then the card of exactly this product in this store', async () => {
    const lida = adiada<RespostaAnuncioLi>();
    anuncio.mockReturnValue(lida.promessa);
    montar();
    expect(screen.getByRole('status', { name: 'Carregando o anúncio' })).toBeDefined();
    lida.resolver(cartao());
    expect(await screen.findByText('Vinculado')).toBeDefined();
    expect(anuncio.mock.calls).toEqual([['conta-1', PAI_LI]]);
  });

  it.each([
    [
      'a coded 5xx: its own sentence',
      new LojaIntegradaClientHttpError('Frase do backend.', 503, CODIGO_ERRO_LI.anuncioNaoIniciado),
      'Frase do backend.',
      true,
    ],
    [
      'a refusal: its own sentence',
      new LojaIntegradaClientHttpError('Conta não encontrada.', 404, 'LI_CONTA_NAO_ENCONTRADA'),
      'Conta não encontrada.',
      true,
    ],
    [
      'a backend without the route: asking again cannot help',
      new LojaIntegradaClientHttpError('Não encontrado.', 404, null),
      'Este backend da Loja Integrada ainda não oferece os anúncios.',
      false,
    ],
    ['no answer', new LojaIntegradaClientNetworkError(), 'Não foi possível ler o anúncio.', true],
    [
      'a bug of ours: the product page stays',
      new RangeError('outra coisa'),
      'Não foi possível ler o anúncio.',
      true,
    ],
  ])('%s', async (_caso, falha, texto, repete) => {
    anuncio.mockRejectedValue(falha);
    montar();
    expect(await screen.findByText(texto)).toBeDefined();
    expect(temBotao('Tentar novamente')).toBe(repete);
    if (!repete) return;
    anuncio.mockResolvedValue(cartao());
    fireEvent.click(botao('Tentar novamente'));
    expect(await screen.findByText('Vinculado')).toBeDefined();
  });
});

describe('what the card says', () => {
  it('the situation in one region, the time and the count of a running Enviar outside it', async () => {
    await abrir({
      ...rodando(enviar),
      progresso: { feitos: 1, total: 3 },
      // 2024-03-14T13:42Z: 10:42 in São Paulo.
      atualizadoEm: Date.UTC(2024, 2, 14, 13, 42),
    });
    expect(situacao().textContent).toBe('EnviandoPode sair desta página: o envio continua.');
    expect(situacao().tabIndex).toBe(-1);
    expect(screen.getByText('Última atualização: 14/03 10:42')).toBeDefined();
    expect(screen.getByText('1 de 3 itens prontos (produto principal e variações).')).toBeDefined();
  });

  it.each<[string, RespostaAnuncioLi['progresso'], string]>([
    ['nothing listed yet', null, 'Conferindo o cadastro…'],
    ['an empty list', { feitos: 0, total: 0 }, 'Conferindo o cadastro…'],
    [
      'none ready',
      { feitos: 0, total: 2 },
      '0 de 2 itens prontos (produto principal e variações).',
    ],
    [
      'all ready, the photos still going',
      { feitos: 2, total: 2 },
      'Itens prontos. Terminando as fotos e a exibição…',
    ],
  ])('the count, %s', async (_caso, progresso, texto) => {
    await abrir({ ...rodando(enviar), progresso });
    expect(screen.getByText(texto)).toBeDefined();
  });

  it.each([
    ['a Pausar runs', rodando(pausar)],
    ['an Enviar ended', { estado: concluido, acao: enviar, progresso: { feitos: 2, total: 2 } }],
  ])('no count: %s', async (_caso, over) => {
    await abrir(over);
    expect(screen.queryByText(/Conferindo|itens prontos|Itens prontos/)).toBeNull();
    expect(screen.queryByText(/Última atualização/)).toBeNull();
  });

  it('nothing wrong: no box, and no title over notes that are not there', async () => {
    await abrir();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Avisos')).toBeNull();
  });

  const COM_PROBLEMAS = {
    estado: erro,
    acao: enviar,
    codigo: CODIGO_ANUNCIO_LI.comProblemas,
    codigoDe: enviar,
    mensagem: 'Frase do fim.',
    problemas: [
      { produtoId: FILHO_LI, codigo: 'c', mensagem: 'Problema da variação.' },
      { produtoId: null, codigo: 'c', mensagem: 'Frase do fim.' },
    ],
    avisos: [
      { codigo: 'n', mensagem: 'Nota igual.' },
      { codigo: 'n', mensagem: 'Nota igual.' },
    ],
  };
  const TITULO = 'O último envio ainda tem um problema';

  it('the end’s sentence once, then the problems, then the notes, as the backend wrote them', async () => {
    await abrir(COM_PROBLEMAS);
    const quadro = quadroDe('Frase do fim.');
    expect(quadro?.textContent).toBe('Frase do fim.Problema da variação.');
    expect(quadro?.getAttribute('style')).toContain('orange');
    expect(screen.getByText('Avisos')).toBeDefined();
    expect(screen.getAllByText('Nota igual.')).toHaveLength(2);
    expect(screen.queryByText(TITULO)).toBeNull();
  });

  it('a problem with no sentence for the end is still listed, in red', async () => {
    await abrir({ ...COM_PROBLEMAS, codigo: null, codigoDe: null, mensagem: null });
    const quadro = quadroDe('Problema da variação.');
    expect(quadro?.textContent).toBe('Problema da variação.Frase do fim.');
    expect(quadro?.getAttribute('style')).toContain('red');
  });

  it('an older Enviar’s problem under a later action says whose it is', async () => {
    await abrir({ ...COM_PROBLEMAS, acao: pausar, estado: concluido });
    expect(quadroDe('Frase do fim.')?.textContent).toContain(TITULO);
  });

  it.each([
    ['the product was unlinked since', { vinculos: [semVinculoLi(PAI_LI)] }, 'Sem vínculo'],
    ['nothing stored reads', { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI }, 'Registro ilegível'],
  ])('neither problems nor notes: %s', async (_caso, over, selo) => {
    await abrir({ ...COM_PROBLEMAS, ...over });
    expect(situacao().textContent).toContain(selo);
    expect(screen.queryByText('Problema da variação.')).toBeNull();
    expect(screen.queryByText('Avisos')).toBeNull();
    // Only the unreadable document's own sentence, once, as the situation.
    expect(screen.queryAllByText('Frase do fim.')).toHaveLength(selo === 'Sem vínculo' ? 0 : 1);
  });

  const INCERTA = mensagemAnuncioLi(CODIGO_ANUNCIO_LI.criacaoIncerta, { sku: 'SKU-A' });
  it.each([
    ['beside another end', { estado: erro, acao: enviar, codigo: 'c', mensagem: 'Outra.' }],
    [
      'when the end already is that sentence',
      { estado: erro, acao: enviar, codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, mensagem: INCERTA },
    ],
    [
      'when that end came with no sentence',
      { estado: erro, acao: enviar, codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, mensagem: null },
    ],
    [
      'when that end is not printed: the product was unlinked since',
      {
        estado: erro,
        acao: pausar,
        codigo: CODIGO_ANUNCIO_LI.criacaoIncerta,
        mensagem: INCERTA,
        vinculos: [semVinculoLi(PAI_LI)],
      },
    ],
  ])('a create nobody could confirm is told exactly once, %s', async (_caso, over) => {
    await abrir({ ...over, skuIncerto: 'SKU-A' });
    expect(screen.getAllByText(INCERTA)).toHaveLength(1);
  });
});

describe('the valve', () => {
  const TESTE =
    'Modo de teste: os botões funcionam, mas nada é gravado na loja. Desvincular vale de verdade, ' +
    'também em modo de teste.';
  const DESLIGADO =
    'O envio de anúncios da Loja Integrada está desligado. Aqui aparecem os vínculos e o que está ' +
    'guardado.';

  it('open: no banner, the three buttons on', async () => {
    await abrir();
    expect(screen.queryByText(TESTE)).toBeNull();
    expect(screen.queryByText(DESLIGADO)).toBeNull();
    expect(TRES.map(desligado)).toEqual([false, false, false]);
  });

  it.each([null, 'chave-exemplo'])('in test: said so, with the entry %s', async (chaveCanario) => {
    await abrir({ modo: MODO_LI.dryRun, chaveCanario });
    expect(quadroDe(TESTE)?.textContent).toBe(
      chaveCanario === null
        ? TESTE
        : `${TESTE}Chave deste produto para a lista de liberação: ${chaveCanario}`,
    );
    expect(TRES.map(desligado)).toEqual([false, false, false]);
  });

  it('in test: the pause dialog promises no change in the store', async () => {
    await abrir({ modo: MODO_LI.dryRun });
    const { dialogo } = await pedirPausa();
    expect(dialogo.textContent).toBe(
      'Pausar na Loja Integrada?Modo de teste: nada muda na loja.CancelarPausar',
    );
  });

  it.each([MODO_LI.off, 'palavra-nova'])(
    '%s: closed, and the banner is the reason of the three buttons',
    async (modo) => {
      await abrir({ modo });
      const faixa = quadroDe(DESLIGADO);
      expect(faixa?.id).toBeTruthy();
      for (const nome of TRES) {
        expect(desligado(nome)).toBe(true);
        expect(botao(nome).getAttribute('aria-describedby')).toBe(faixa?.id);
      }
      expect(screen.queryByText(/^Enviar, Pausar, Reativar:/)).toBeNull();
    },
  );
});

describe('the links', () => {
  const linhas = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((tr) => within(tr).getAllByRole('cell'))
      .map((tds) => tds.map((td) => td.textContent));

  it('one line, and the list behind a button, each item by the ERP’s name and SKU', async () => {
    await abrir({
      vinculos: [vinculadoLi(PAI_LI, 500), vinculadoLi(FILHO_LI, 501, true), semVinculoLi(FILHO_2)],
    });
    expect(screen.getByText('Produto na loja: 500')).toBeDefined();
    expect(screen.getByText('2 de 3 itens vinculados')).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();

    const ver = botao('Ver itens');
    expect(ver.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(ver);
    expect(linhas()).toEqual([
      ['Camisa Exemplo', 'SKU-A', 'Produto 500'],
      ['Camisa Exemplo M', 'SKU-A-M', 'Produto 501Na lixeira da loja'],
      [`Variação ${FILHO_2}`, '—', 'Sem vínculo: o próximo Enviar tenta criar'],
    ]);
    const esconder = botao('Esconder itens');
    expect(esconder.getAttribute('aria-expanded')).toBe('true');
    expect(
      document
        .getElementById(esconder.getAttribute('aria-controls') ?? '')
        ?.contains(screen.getByRole('table')),
    ).toBe(true);
  });

  it.each([
    [{ nome: '  ', sku: 'SKU-A' }, ['SKU-A', 'SKU-A']],
    [{ nome: '  ', sku: ' ' }, ['Produto principal', '—']],
  ])('an item with no name: %j', async (produto, [nome, sku]) => {
    anuncio.mockResolvedValue(cartao());
    montar({ produto });
    fireEvent.click(await screen.findByRole('button', { name: 'Ver itens' }));
    expect(linhas()[0]).toEqual([nome, sku, 'Produto 500']);
  });

  it('a link with a problem opens the list by itself, and the person can close it', async () => {
    await abrir({ vinculos: [vinculadoLi(PAI_LI, 500), vinculoComProblemaLi(FILHO_LI)] });
    expect(situacao().textContent).toContain('O vínculo de Camisa Exemplo M tem um problema.');
    expect(screen.getByText('1 de 2 itens vinculados')).toBeDefined();
    expect(linhas()[1]).toEqual(['Camisa Exemplo M', 'SKU-A-M', 'Vínculo com problema']);
    fireEvent.click(botao('Esconder itens'));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a problem that a later read brings opens the list too', async () => {
    await abrir();
    expect(screen.queryByRole('table')).toBeNull();
    await atualizar(
      cartao({ vinculos: [vinculadoLi(PAI_LI, 500), vinculoComProblemaLi(FILHO_LI)] }),
    );
    expect(linhas()).toHaveLength(2);
  });

  it('that problem opens a list the person had closed; closed again, it stays closed', async () => {
    const comProblema = cartao({
      vinculos: [vinculadoLi(PAI_LI, 500), vinculoComProblemaLi(FILHO_LI)],
    });
    await abrir();
    fireEvent.click(botao('Ver itens'));
    fireEvent.click(botao('Esconder itens'));
    expect(screen.queryByRole('table')).toBeNull();
    await atualizar(comProblema);
    expect(linhas()).toHaveLength(2);
    fireEvent.click(botao('Esconder itens'));
    await atualizar({ ...comProblema, atualizadoEm: 9 });
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('the main product’s link has a problem: no store id, no address, and never "no link"', async () => {
    await abrir({ vinculos: [vinculoComProblemaLi(PAI_LI), vinculadoLi(FILHO_LI, 501)] });
    expect(screen.getByText('1 de 2 itens vinculados')).toBeDefined();
    expect(screen.queryByText(/Produto na loja/)).toBeNull();
    expect(screen.queryByText(/Nenhum produto da loja vinculado/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('a card with no item has no list to open', async () => {
    await abrir({ vinculos: [] });
    expect(temBotao('Ver itens')).toBe(false);
  });

  it.each([
    ['an address a browser may open', 'https://loja.invalid/camisa', true],
    ['a script', 'javascript:alert(1)', false],
    ['none', null, false],
  ])('the public page, %s', async (_caso, url, mostra) => {
    await abrir({ url });
    expect(screen.queryByRole('link', { name: 'Abrir na loja' })?.getAttribute('href')).toBe(
      mostra ? url : undefined,
    );
    const painel = screen.getByRole('link', { name: 'Abrir no painel' });
    expect(painel.getAttribute('href')).toBe(
      'https://app.lojaintegrada.com.br/catalogo/produto/500/editar',
    );
    expect([painel.getAttribute('target'), painel.getAttribute('rel')]).toEqual([
      '_blank',
      'noopener noreferrer',
    ]);
  });

  it.each([
    ['none left', [semVinculoLi(FILHO_LI)], 'Nenhum produto da loja vinculado.'],
    [
      'one variation left',
      [vinculadoLi(FILHO_LI, 501)],
      'Nenhum produto da loja vinculado. 1 variação ainda tem vínculo.',
    ],
    [
      'two left, one with a problem',
      [vinculadoLi(FILHO_LI, 501), vinculoComProblemaLi(FILHO_2)],
      'Nenhum produto da loja vinculado. 2 variações ainda têm vínculo.',
    ],
  ])('the main product with no link, %s', async (_caso, resto, texto) => {
    await abrir({ vinculos: [semVinculoLi(PAI_LI), ...resto] });
    expect(screen.getByText(texto)).toBeDefined();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('the buttons', () => {
  const SEM_PERMISSAO =
    'Enviar, Pausar e Reativar precisam da permissão de escrita de Integrações.';

  it('one reason is printed once, headed by its buttons, and each of them names it', async () => {
    await abrir({ vinculos: [vinculoComProblemaLi(PAI_LI), vinculadoLi(FILHO_LI, 501)] });
    const motivo = screen.getByText('Pausar, Reativar: Desvincule o produto inteiro antes.');
    for (const nome of ['Pausar', 'Reativar']) {
      expect(desligado(nome)).toBe(true);
      expect(botao(nome).getAttribute('aria-describedby')).toBe(motivo.id);
    }
  });

  it('two reasons at once: each button names its own', async () => {
    await abrir(rodando(pausar));
    expect(TRES.map(razaoDe)).toEqual([
      'Enviar, Reativar: Espere a ação em andamento terminar.',
      'Pausar: A pausa já está em andamento.',
      'Enviar, Reativar: Espere a ação em andamento terminar.',
    ]);
  });

  it('while an Enviar runs a Pausar takes it over, and the others say why they wait', async () => {
    await abrir({ ...rodando(enviar), vinculos: [vinculadoLi(PAI_LI, 500)] });
    expect(TRES.map(desligado)).toEqual([true, false, true]);
    expect(TRES.map(razaoDe)).toEqual([
      'Enviar, Reativar: Espere a ação em andamento terminar.',
      undefined,
      'Enviar, Reativar: Espere a ação em andamento terminar.',
    ]);
  });

  it('without the write permission: no button, no reason, and what is missing', async () => {
    h.bits = new Set([PERM.produto.delete]);
    await abrir({ vinculos: [vinculoComProblemaLi(PAI_LI)] });
    expect(TRES.map(temBotao)).toEqual([false, false, false]);
    expect(screen.queryByText(/Desvincule o produto inteiro antes/)).toBeNull();
    expect(screen.getByText(SEM_PERMISSAO)).toBeDefined();
  });

  it('while the permissions are read, nothing is said to be missing', async () => {
    h.bits = new Set();
    h.lendoBits = true;
    await abrir();
    expect(TRES.map(temBotao)).toEqual([false, false, false]);
    expect(screen.queryByText(SEM_PERMISSAO)).toBeNull();
  });

  it('nothing in the store yet: only the Enviar, and its permission is asked for', async () => {
    await abrir({ vinculos: [semVinculoLi(PAI_LI)] });
    expect(TRES.map(temBotao)).toEqual([true, false, false]);
    expect(screen.queryByText(SEM_PERMISSAO)).toBeNull();
  });

  it('nothing in the store yet, and no write permission: what is missing', async () => {
    h.bits = new Set();
    await abrir({ vinculos: [semVinculoLi(PAI_LI)] });
    expect(TRES.map(temBotao)).toEqual([false, false, false]);
    expect(screen.getByText(SEM_PERMISSAO)).toBeDefined();
  });
});

describe('Pausar', () => {
  it('asks first, sends this one product, reads once, and the situation tells the rest', async () => {
    await abrir();
    const { dialogo, confirmar } = await pedirPausa();
    expect(dialogo.textContent).toContain(
      'O produto deixa de vender nesta loja. Leva alguns minutos.',
    );
    expect(dialogo.textContent).not.toContain('O envio em andamento');
    expect(mudarStatusAnuncio).not.toHaveBeenCalled();

    const resposta = adiada<RespostaAnuncioStatusLi>();
    mudarStatusAnuncio.mockReturnValue(resposta.promessa);
    fireEvent.click(confirmar);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Its button is off now, so the focus is on what will tell the end.
    expect(document.activeElement).toBe(situacao());
    expect(['Pausar', 'Reativar', 'Atualizar'].map(desligado)).toEqual([true, true, true]);
    expect(anuncio).toHaveBeenCalledTimes(1);

    anuncio.mockResolvedValue(cartao(rodando(pausar)));
    resposta.resolver(linha());
    expect(await screen.findByText('Pausando')).toBeDefined();
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(anuncio).toHaveBeenCalledTimes(2);
    expect(mudarStatusAnuncio.mock.calls).toEqual([
      [{ contaId: 'conta-1', acao: pausar, produtoIds: [PAI_LI] }],
    ]);
    expect(resultado().textContent).toBe('');
  });

  it('Cancelar sends nothing and gives the focus back to the button', async () => {
    await abrir();
    botao('Pausar').focus();
    const { dialogo } = await pedirPausa();
    const naSituacao = vi.spyOn(situacao(), 'focus');
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(botao('Pausar')));
    // Not even on the way: with a closing animation that would be the last one.
    expect(naSituacao).not.toHaveBeenCalled();
    expect(mudarStatusAnuncio).not.toHaveBeenCalled();
  });

  it('Escape closes the dialog and sends nothing', async () => {
    await abrir();
    const { dialogo } = await pedirPausa();
    fireEvent.keyDown(dialogo, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mudarStatusAnuncio).not.toHaveBeenCalled();
  });

  it('the dialog opens on Cancelar: an Enter pauses nothing', async () => {
    await abrir();
    const { dialogo } = await pedirPausa();
    const cancelar = within(dialogo).getByRole('button', { name: 'Cancelar' });
    await waitFor(() => expect(document.activeElement).toBe(cancelar));
  });

  it.each([
    [rodando(enviar), true],
    [rodando(reativar), false],
  ])('%j: the dialog says that the send stops: %s', async (over, diz) => {
    await abrir(over);
    const { dialogo } = await pedirPausa();
    expect(dialogo.textContent?.includes('O envio em andamento para onde está.')).toBe(diz);
  });

  it('two clicks in one frame send ONE request', async () => {
    await abrir();
    const { confirmar } = await pedirPausa();
    const resposta = adiada<RespostaAnuncioStatusLi>();
    mudarStatusAnuncio.mockReturnValue(resposta.promessa);
    // No paint between them, so only the lock can stop the second.
    act(() => {
      confirmar.click();
      confirmar.click();
    });
    expect(mudarStatusAnuncio).toHaveBeenCalledTimes(1);

    // The lock opens with the answer: the next click goes.
    await act(async () => resposta.resolver(linha({ resultado: RESULTADO_ENVIO_PRECO_LI.falha })));
    await waitFor(() => expect(desligado('Pausar')).toBe(false));
    fireEvent.click((await pedirPausa()).confirmar);
    await waitFor(() => expect(mudarStatusAnuncio).toHaveBeenCalledTimes(2));
  });

  it('a poll leaves the buttons alone, and the focus on them', async () => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    anuncio.mockResolvedValue(cartao(rodando(pausar)));
    montar();
    await passar(5);
    cairLeitura();
    await passar(INTERVALO_CARTAO_LI_MS);
    await passar(5);
    expect(screen.getByText(VELHOS)).toBeDefined();
    botao('Atualizar').focus();

    // The next poll, in flight.
    const poll = adiada<RespostaAnuncioLi>();
    anuncio.mockReturnValueOnce(poll.promessa);
    await passar(INTERVALO_CARTAO_LI_MS);
    expect(anuncio).toHaveBeenCalledTimes(3);
    expect(['Atualizar', 'Tentar novamente'].map(desligado)).toEqual([false, false]);
    expect(document.activeElement).toBe(botao('Atualizar'));

    // A click on it reads again, and that one shows.
    anuncio.mockReturnValueOnce(adiada<RespostaAnuncioLi>().promessa);
    fireEvent.click(botao('Atualizar'));
    expect(anuncio).toHaveBeenCalledTimes(4);
    expect(['Atualizar', 'Tentar novamente'].map(desligado)).toEqual([true, true]);
  });

  it('a queued pause whose read fails still shows "Pausando", and is read again', async () => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    anuncio.mockResolvedValue(cartao());
    montar();
    await passar(0);
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(anuncio).toHaveBeenCalledTimes(1);

    cairLeitura();
    mudarStatusAnuncio.mockResolvedValue(linha());
    fireEvent.click(botao('Pausar'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pausar' }));
    await passar(0);
    expect(situacao().textContent).toBe('PausandoLeva alguns minutos.');
    expect(screen.getByText(VELHOS)).toBeDefined();
    expect(anuncio).toHaveBeenCalledTimes(2);

    anuncio.mockResolvedValue(cartao({ estado: concluido, acao: pausar, pausado: true }));
    // The poll, then the time React takes to paint its answer.
    await passar(INTERVALO_CARTAO_LI_MS);
    await passar(5);
    expect(situacao().textContent).toContain('Pausado');
    expect(screen.queryByText(VELHOS)).toBeNull();
    await passar(10 * INTERVALO_CARTAO_LI_MS);
    expect(anuncio).toHaveBeenCalledTimes(3);
  });
});

describe('Reativar', () => {
  it('a queued one whose read fails still says that the product is coming back', async () => {
    await abrir({ pausado: true });
    cairLeitura();
    mudarStatusAnuncio.mockResolvedValue(linha());
    fireEvent.click(botao('Reativar'));
    expect(await screen.findByText(VELHOS)).toBeDefined();
    expect(situacao().textContent).toBe('Voltando à lojaLeva alguns minutos.');
  });

  it('while it goes, its own button shows it, and the other one only waits', async () => {
    await abrir({ pausado: true });
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    fireEvent.click(botao('Reativar'));
    const gira = (nome: string) => botao(nome).hasAttribute('data-loading');
    expect(['Pausar', 'Reativar'].map(gira)).toEqual([false, true]);
  });

  it('goes at once, with no dialog', async () => {
    await abrir({ pausado: true });
    anuncio.mockResolvedValue(cartao(rodando(reativar)));
    mudarStatusAnuncio.mockResolvedValue(linha());
    botao('Reativar').focus();
    fireEvent.click(botao('Reativar'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Its button is off now, so the focus is on what will tell the end.
    expect(document.activeElement).toBe(situacao());
    expect(await screen.findByText('Voltando à loja')).toBeDefined();
    expect(mudarStatusAnuncio.mock.calls).toEqual([
      [{ contaId: 'conta-1', acao: reativar, produtoIds: [PAI_LI] }],
    ]);
  });

  it('two clicks in one frame send ONE request', async () => {
    await abrir({ pausado: true });
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    act(() => {
      botao('Reativar').click();
      botao('Reativar').click();
    });
    expect(mudarStatusAnuncio).toHaveBeenCalledTimes(1);
  });
});

describe('the end of a click', () => {
  const { pulado, falha } = RESULTADO_ENVIO_PRECO_LI;
  const DUVIDA = MENSAGEM_INICIO_ANUNCIO_LI.semConfirmacao;
  type Resposta = RespostaAnuncioStatusLi | Error;
  /** A Reativar: the short way to the same answers. */
  async function clicar(resposta: Resposta) {
    if (resposta instanceof Error) mudarStatusAnuncio.mockRejectedValueOnce(resposta);
    else mudarStatusAnuncio.mockResolvedValueOnce(resposta);
    fireEvent.click(botao('Reativar'));
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
  }

  it.each<[string, Resposta, 'orange' | 'red', string]>([
    ['a 200 whose row failed', linha({ resultado: falha }), 'red', 'Frase da linha.'],
    ['a 200 whose row was skipped', linha({ resultado: pulado }), 'orange', 'Frase da linha.'],
    [
      'a refusal',
      new LojaIntegradaClientHttpError('Conta inativa.', 409, CODIGO_ERRO_LI.contaInativa),
      'red',
      'Conta inativa.',
    ],
    [
      'a 5xx that says the whole truth',
      new LojaIntegradaClientHttpError('Desligado.', 503, CODIGO_ERRO_LI.anuncioDesligado),
      'red',
      'Desligado.',
    ],
    [
      'a backend without the route',
      new LojaIntegradaClientHttpError('Não encontrado.', 404, null),
      'red',
      'Este backend da Loja Integrada ainda não oferece os anúncios.',
    ],
    [
      'no session',
      new FirebaseError('auth/network-request-failed', 'x'),
      'red',
      'Não foi possível confirmar sua sessão para falar com o backend da Loja Integrada. ' +
        'Recarregue a página e entre de novo.',
    ],
  ])('%s: its sentence, until the next click', async (_caso, resposta, cor, texto) => {
    await abrir();
    await clicar(resposta);
    expect(resultado().textContent).toBe(texto);
    expect(within(resultado()).getByRole('alert').getAttribute('style')).toContain(cor);
    expect(situacao().textContent).toContain('Vinculado');
    expect(anuncio).toHaveBeenCalledTimes(2);

    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    fireEvent.click(botao('Reativar'));
    expect(resultado().textContent).toBe('');
  });

  it.each<[string, Resposta]>([
    ['no answer', new LojaIntegradaClientNetworkError()],
    ['a 5xx nobody owns', new LojaIntegradaClientHttpError('Erro interno.', 500, null)],
    [
      'a 5xx whose code this build does not know',
      new LojaIntegradaClientHttpError('Frase.', 503, 'LI_CODIGO_NOVO'),
    ],
    ['a row that says so itself', linha({ resultado: falha, motivo: 'sem-confirmacao' })],
    ['a 200 with no row', { ...linha(), listings: [] }],
  ])('%s: a doubt, until a good read the person asks for', async (_caso, resposta) => {
    await abrir({ atualizadoEm: 5 });
    await clicar(resposta);
    expect(resultado().textContent).toBe(DUVIDA);
    expect(within(resultado()).getByRole('alert').getAttribute('style')).toContain('orange');

    // A read that fails takes nothing away.
    cairLeitura();
    fireEvent.click(botao('Atualizar'));
    expect(await screen.findByText(VELHOS)).toBeDefined();
    expect(resultado().textContent).toBe(DUVIDA);

    anuncio.mockResolvedValue(cartao({ atualizadoEm: 5 }));
    fireEvent.click(botao('Tentar novamente'));
    await waitFor(() => expect(resultado().textContent).toBe(''));
    expect(screen.queryByText(VELHOS)).toBeNull();
  });

  it('a refusal too is gone with a good Atualizar: it was of the card before it', async () => {
    await abrir();
    await clicar(linha({ resultado: falha }));
    await atualizar();
    expect(resultado().textContent).toBe('');
  });

  it.each<[string, Resposta, string]>([
    ['a refusal', linha({ resultado: falha }), 'Frase da linha.'],
    ['a doubt', new LojaIntegradaClientNetworkError(), DUVIDA],
  ])('a poll nobody asked for leaves %s on screen', async (_caso, resposta, texto) => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const enviando = cartao({ ...rodando(enviar), atualizadoEm: 5 });
    anuncio.mockResolvedValue(enviando);
    montar();
    await passar(5);
    if (resposta instanceof Error) mudarStatusAnuncio.mockRejectedValue(resposta);
    else mudarStatusAnuncio.mockResolvedValue(resposta);
    fireEvent.click(botao('Pausar'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pausar' }));
    await passar(5);
    expect(anuncio).toHaveBeenCalledTimes(2);

    // Another count, the same job.
    anuncio.mockResolvedValue({ ...enviando, progresso: { feitos: 1, total: 2 }, atualizadoEm: 6 });
    await passar(INTERVALO_CARTAO_LI_MS);
    await passar(5);
    expect(screen.getByText(/^1 de 2 itens prontos/)).toBeDefined();
    expect(resultado().textContent).toBe(texto);
  });

  it('a doubt is gone once a poll shows the job, and a later action does not bring it back', async () => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const pollCom = async (over: Partial<RespostaAnuncioLi>) => {
      anuncio.mockResolvedValue(cartao(over));
      await passar(INTERVALO_CARTAO_LI_MS);
      await passar(5);
    };
    anuncio.mockResolvedValue(cartao({ ...rodando(enviar), atualizadoEm: 5 }));
    montar();
    await passar(5);
    mudarStatusAnuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
    fireEvent.click(botao('Pausar'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Pausar' }));
    await passar(5);
    expect(resultado().textContent).toBe(DUVIDA);
    await pollCom({ ...rodando(pausar), atualizadoEm: 6 });
    expect(situacao().textContent).toContain('Pausando');
    expect(resultado().textContent).toBe('');
    await pollCom({ ...rodando(enviar), atualizadoEm: 7 });
    expect(situacao().textContent).toContain('Enviando');
    expect(resultado().textContent).toBe('');
  });

  it.each([
    ['it runs', rodando(reativar)],
    ['it already ended', { estado: concluido, acao: reativar, atualizadoEm: 9 }],
  ])('a lost answer when the card shows the job, %s: no doubt left', async (_caso, depois) => {
    await abrir({ atualizadoEm: 5 });
    anuncio.mockResolvedValue(cartao({ atualizadoEm: 5, ...depois }));
    await clicar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toBe('');
    expect(situacao().textContent).not.toContain('Vinculado');
  });

  it('a refusal whose read fails leaves the situation as it was', async () => {
    await abrir();
    cairLeitura();
    await clicar(linha({ resultado: falha }));
    expect(resultado().textContent).toBe('Frase da linha.');
    expect(situacao().textContent).toContain('Vinculado');
    expect(screen.getByText(VELHOS)).toBeDefined();
  });

  it('a bug of ours is no doubt about the store: it escapes, and the buttons come back', async () => {
    const escapou = vi.fn();
    process.on('unhandledRejection', escapou);
    try {
      await abrir();
      await clicar(new RangeError('bug'));
      await waitFor(() =>
        expect(escapou).toHaveBeenCalledWith(expect.any(RangeError), expect.anything()),
      );
      expect(resultado().textContent).toBe('');
    } finally {
      process.off('unhandledRejection', escapou);
    }
  });

  it('a lost answer whose read fails too is a doubt: the card on screen is no proof', async () => {
    // The very job the click asked for, from before it.
    await abrir({ estado: concluido, acao: reativar, atualizadoEm: 5 });
    cairLeitura();
    await clicar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toBe(DUVIDA);
    expect(screen.getByText(VELHOS)).toBeDefined();
  });

  it('offline: the answer is a doubt and the buttons come back', async () => {
    await abrir();
    cairLeitura();
    act(() => onlineManager.setOnline(false));
    await clicar(new LojaIntegradaClientNetworkError(new TypeError('sem rede')));
    expect([desligado('Pausar'), desligado('Reativar')]).toEqual([false, false]);
    expect(resultado().textContent).toBe(DUVIDA);
  });

  it('an Atualizar still going when a click is refused does not take its line away', async () => {
    await abrir();
    const leitura = adiada<RespostaAnuncioLi>();
    anuncio.mockReturnValueOnce(leitura.promessa);
    fireEvent.click(botao('Atualizar'));
    await waitFor(() => expect(desligado('Atualizar')).toBe(true));
    await clicar(linha({ resultado: falha }));
    await act(async () => {
      leitura.resolver(cartao());
      await new Promise((pronto) => setTimeout(pronto, 0));
    });
    expect(desligado('Atualizar')).toBe(false);
    expect(resultado().textContent).toBe('Frase da linha.');
  });

  it('an Atualizar in the same frame as a click asks for nothing', async () => {
    await abrir();
    const resposta = adiada<RespostaAnuncioStatusLi>();
    mudarStatusAnuncio.mockReturnValue(resposta.promessa);
    act(() => {
      botao('Reativar').click();
      botao('Atualizar').click();
    });
    expect(anuncio).toHaveBeenCalledTimes(1);
  });
});

describe('Desvincular', () => {
  const DOIS = [vinculadoLi(PAI_LI, 500), vinculadoLi(FILHO_LI, 501)];
  const DA_VARIACAO = 'Desvincular Camisa Exemplo M';
  beforeEach(() => {
    h.bits = new Set([PERM.integracao.write, PERM.produto.delete]);
  });

  /** Open the dialog of the whole product, or of the one variation. */
  async function pedir(quem: 'produto' | 'variacao' = 'produto') {
    const titulo = quem === 'produto' ? 'Desvincular da Loja Integrada?' : `${DA_VARIACAO}?`;
    if (quem === 'variacao') fireEvent.click(botao('Ver itens'));
    fireEvent.click(botao(quem === 'produto' ? 'Desvincular produto' : DA_VARIACAO));
    const dialogo = await screen.findByRole('dialog', { name: titulo });
    const confirmar = within(dialogo).getByRole('button', {
      name: quem === 'produto' ? 'Desvincular produto' : 'Desvincular variação',
    });
    return { dialogo, confirmar };
  }
  /** Every read from now on shows a product with no link left. */
  const semLinks = () =>
    anuncio.mockResolvedValue(cartao({ vinculos: [semVinculoLi(PAI_LI), semVinculoLi(FILHO_LI)] }));

  it('without the delete permission there is none, on the card nor in the list', async () => {
    h.bits = new Set([PERM.integracao.write]);
    await abrir();
    fireEvent.click(botao('Ver itens'));
    expect(screen.queryByRole('button', { name: /^Desvincular/ })).toBeNull();
    expect(screen.getAllByRole('columnheader')).toHaveLength(3);
  });

  it('in the list, only a variation that has a link: never the main product alone', async () => {
    await abrir({
      vinculos: [...DOIS, vinculoComProblemaLi(FILHO_2), semVinculoLi('prod-filho-3')],
    });
    // The problem opened the list.
    const nomes = screen
      .getAllByRole('button', { name: /^Desvincular/ })
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(nomes).toEqual([DA_VARIACAO, `Desvincular Variação ${FILHO_2}`, 'Desvincular produto']);
  });

  it('with the valve closed and no write permission it still works', async () => {
    h.bits = new Set([PERM.produto.delete]);
    await abrir({ modo: MODO_LI.off });
    desvincularAnuncio.mockResolvedValue({ apagados: 2 });
    semLinks();
    fireEvent.click((await pedir()).confirmar);
    expect(await screen.findByText(/^Produto desvinculado\./)).toBeDefined();
  });

  it('while a job runs both say why they wait', async () => {
    await abrir(rodando(enviar));
    fireEvent.click(botao('Ver itens'));
    const motivo = screen.getByText(
      'Enviar, Reativar, Desvincular produto: Espere a ação em andamento terminar.',
    );
    for (const nome of ['Desvincular produto', DA_VARIACAO]) {
      expect(desligado(nome)).toBe(true);
      expect(botao(nome).getAttribute('aria-describedby')).toBe(motivo.id);
    }
  });

  it('while another click is in flight both wait too', async () => {
    await abrir();
    fireEvent.click(botao('Ver itens'));
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    expect(['Desvincular produto', DA_VARIACAO].map(desligado)).toEqual([false, false]);
    fireEvent.click(botao('Reativar'));
    expect(['Desvincular produto', DA_VARIACAO].map(desligado)).toEqual([true, true]);
  });

  it('nothing linked: no button', async () => {
    await abrir({ vinculos: [semVinculoLi(PAI_LI)] });
    expect(screen.queryByRole('button', { name: /^Desvincular/ })).toBeNull();
  });

  const A_VENDA =
    'Desvincular não muda nada na loja: se o produto está à venda, continua à venda, com o último ' +
    'preço e o último estoque. O ERP para de enviar os dois.';
  const PAUSE = 'Se quiser parar as vendas, pause antes.';
  const NO_PAINEL = 'Para parar as vendas, oculte o produto no painel da loja.';
  const OCULTO =
    'O ERP deixou este produto oculto na loja. Se ninguém o mostrou pelo painel, ele continua ' +
    'oculto; enquanto estiver desvinculado, só o painel da loja pode mostrá-lo.';
  const SEMPRE =
    'Se o produto ainda existe na loja, importe com «Só vincular» antes de qualquer Enviar para ' +
    'ligar de novo, com o mesmo SKU que está na loja. Um Enviar com o SKU do produto principal ' +
    'alterado publica um segundo produto.' +
    'Até lá, um pedido deste produto é reconhecido só pelo SKU.';
  const SO_EXCLUI = [PERM.produto.delete];
  it.each<[string, Partial<RespostaAnuncioLi>, string, bigint[]?]>([
    ['a Pausar can be clicked', {}, A_VENDA + PAUSE],
    ['the valve is closed', { modo: MODO_LI.off }, A_VENDA + NO_PAINEL],
    ['the person may not pause', {}, A_VENDA + NO_PAINEL, SO_EXCLUI],
    ['the ERP paused it', { pausado: true }, OCULTO],
    ['its first send did not show it', { primeiraTerminada: false }, OCULTO],
    [
      'it was paused, but its link no longer says which product that was',
      { pausado: true, vinculos: [vinculoComProblemaLi(PAI_LI)] },
      A_VENDA + NO_PAINEL,
    ],
    [
      'only a variation is linked, and the pause is of a product unlinked before',
      { pausado: true, vinculos: [semVinculoLi(PAI_LI), vinculadoLi(FILHO_LI, 501)] },
      A_VENDA + NO_PAINEL,
    ],
  ])(
    'the whole product, %s: what stays on sale is said first',
    async (_caso, over, inicio, bits) => {
      if (bits !== undefined) h.bits = new Set(bits);
      await abrir(over);
      const { dialogo } = await pedir();
      expect(dialogo.textContent).toBe(
        `Desvincular da Loja Integrada?${inicio}${SEMPRE}CancelarDesvincular produto`,
      );
    },
  );

  it('the whole product: sends the family, reads once, says it, and the situation has the focus', async () => {
    await abrir();
    const { dialogo, confirmar } = await pedir();
    const resposta = adiada<RespostaDesvincularLi>();
    desvincularAnuncio.mockReturnValue(resposta.promessa);
    fireEvent.click(confirmar);

    // Open until its answer: neither Cancelar nor Escape closes it.
    const cancelar = within(dialogo).getByRole('button', { name: 'Cancelar' });
    expect([cancelar, confirmar].map((b) => b.hasAttribute('disabled'))).toEqual([true, true]);
    fireEvent.keyDown(dialogo, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBe(dialogo);
    expect(['Pausar', 'Reativar', 'Atualizar'].map(desligado)).toEqual([true, true, true]);

    semLinks();
    resposta.resolver({ apagados: 2 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(situacao());
    expect(situacao().textContent).toContain('Sem vínculo');
    expect(resultado().textContent).toBe(
      'Produto desvinculado. O ERP não envia mais preço nem estoque.',
    );
    expect(within(resultado()).getByRole('alert').getAttribute('style')).toContain('green');
    expect(desvincularAnuncio.mock.calls).toEqual([
      [{ contaId: 'conta-1', produtoId: PAI_LI, alvo: 'familia' }],
    ]);
    expect(anuncio).toHaveBeenCalledTimes(2);

    // Linked again elsewhere: a card that says so may not keep the line that denies it.
    await atualizar(cartao());
    expect(situacao().textContent).toContain('Vinculado');
    expect(resultado().textContent).toBe('');
  });

  it('a click that lands while the dialog fades out sends nothing more', async () => {
    await abrir();
    desvincularAnuncio.mockResolvedValue({ apagados: 2 });
    fireEvent.click((await pedir()).confirmar);
    await waitFor(() => expect(resultado().textContent).toContain('Produto desvinculado.'));
    // Nothing fades here, so the button is reached by what it was last given.
    await act(async () => h.confirmarDesvinculo());
    expect(desvincularAnuncio).toHaveBeenCalledTimes(1);
    expect(resultado().textContent).toContain('Produto desvinculado.');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('one variation: sends that one alone', async () => {
    await abrir();
    const { dialogo, confirmar } = await pedir('variacao');
    expect(dialogo.textContent).toBe(
      `${DA_VARIACAO}?Se esta variação está à venda, continua à venda com o último preço e o último ` +
        'estoque; o ERP para de enviar os dois. As outras variações continuam vinculadas.' +
        'O próximo Enviar tenta criar esta variação de novo. Se ela ainda existe na loja, importe ' +
        'com «Só vincular» antes.CancelarDesvincular variação',
    );
    desvincularAnuncio.mockResolvedValue({ apagados: 1 });
    anuncio.mockResolvedValue(
      cartao({ vinculos: [vinculadoLi(PAI_LI, 500), semVinculoLi(FILHO_LI)] }),
    );
    fireEvent.click(confirmar);
    await waitFor(() =>
      expect(resultado().textContent).toBe(
        'Variação desvinculada. O ERP não envia mais preço nem estoque dela.',
      ),
    );
    expect(desvincularAnuncio.mock.calls).toEqual([
      [{ contaId: 'conta-1', produtoId: PAI_LI, alvo: [FILHO_LI] }],
    ]);
    expect(temBotao(DA_VARIACAO)).toBe(false);
  });

  it('Cancelar sends nothing and gives the focus back to the button', async () => {
    await abrir();
    botao('Desvincular produto').focus();
    const { dialogo } = await pedir();
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(botao('Desvincular produto')));
    expect(desvincularAnuncio).not.toHaveBeenCalled();
    expect(resultado().textContent).toBe('');
  });

  it('two clicks in one frame send ONE request', async () => {
    await abrir();
    const { confirmar } = await pedir();
    desvincularAnuncio.mockReturnValue(adiada<RespostaDesvincularLi>().promessa);
    act(() => {
      confirmar.click();
      confirmar.click();
    });
    expect(desvincularAnuncio).toHaveBeenCalledTimes(1);
  });

  it('a refusal stays in the dialog, after the read, until the next try', async () => {
    await abrir();
    const { dialogo, confirmar } = await pedir();
    confirmar.focus();
    desvincularAnuncio.mockRejectedValueOnce(
      new LojaIntegradaClientHttpError(
        MENSAGEM_INICIO_ANUNCIO_LI.desvinculoParcial,
        503,
        CODIGO_ERRO_LI.anuncioEmConflito,
      ),
    );
    fireEvent.click(confirmar);
    const recusa = await within(dialogo).findByRole('alert');
    expect(recusa.textContent).toBe(MENSAGEM_INICIO_ANUNCIO_LI.desvinculoParcial);
    // The button that had the focus was off meanwhile: without this it is on the page behind.
    expect(document.activeElement).toBe(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    expect(anuncio).toHaveBeenCalledTimes(2);
    expect(resultado().textContent).toBe('');

    const resposta = adiada<RespostaDesvincularLi>();
    desvincularAnuncio.mockReturnValue(resposta.promessa);
    fireEvent.click(confirmar);
    expect(within(dialogo).queryByRole('alert')).toBeNull();
    resposta.resolver({ apagados: 1 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(resultado().textContent).toContain('Produto desvinculado.');

    // Nor does a refusal of one dialog reach the next.
    desvincularAnuncio.mockRejectedValue(
      new LojaIntegradaClientHttpError('Em andamento.', 409, CODIGO_ERRO_LI.anuncioEmAndamento),
    );
    await waitFor(() => expect(desligado('Desvincular produto')).toBe(false));
    const outro = await pedir();
    fireEvent.click(outro.confirmar);
    expect(await within(outro.dialogo).findByText('Em andamento.')).toBeDefined();
    // With nothing in flight Escape does close it.
    fireEvent.keyDown(outro.dialogo, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    const { dialogo: daVariacao } = await pedir('variacao');
    expect(within(daVariacao).queryByRole('alert')).toBeNull();
  });

  it('a lost answer closes the dialog and is a doubt until a good Atualizar', async () => {
    await abrir();
    botao('Desvincular produto').focus();
    desvincularAnuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
    fireEvent.click((await pedir()).confirmar);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The button is still there and on, yet nothing brings the focus back to it, not even later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(desligado('Desvincular produto')).toBe(false);
    expect(document.activeElement).toBe(situacao());
    expect(resultado().textContent).toBe(
      'Não foi possível confirmar: parte dos vínculos pode ter sido removida. Veja os itens; ' +
        'repetir é seguro.',
    );
    expect(within(resultado()).getByRole('alert').getAttribute('style')).toContain('orange');
    expect(anuncio).toHaveBeenCalledTimes(2);
    await atualizar();
    expect(resultado().textContent).toBe('');
  });

  it('the dialog opens on Cancelar: an Enter unlinks nothing', async () => {
    await abrir();
    const { dialogo } = await pedir();
    const cancelar = within(dialogo).getByRole('button', { name: 'Cancelar' });
    await waitFor(() => expect(document.activeElement).toBe(cancelar));
  });

  it('a bug of ours says nothing about the links: it escapes, and the dialog can be closed', async () => {
    const escapou = vi.fn();
    process.on('unhandledRejection', escapou);
    try {
      await abrir();
      desvincularAnuncio.mockRejectedValue(new RangeError('bug'));
      const { dialogo, confirmar } = await pedir();
      fireEvent.click(confirmar);
      await waitFor(() =>
        expect(escapou).toHaveBeenCalledWith(expect.any(RangeError), expect.anything()),
      );
      expect(resultado().textContent).toBe('');
      fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      process.off('unhandledRejection', escapou);
    }
  });

  const FAMILIA_SAIU = 'Produto desvinculado. O ERP não envia mais preço nem estoque.';
  const VARIACAO_SAIU = 'Variação desvinculada. O ERP não envia mais preço nem estoque dela.';
  const INCERTO = /^Não foi possível confirmar: parte dos vínculos/;
  const SO_O_PAI = [vinculadoLi(PAI_LI, 500), semVinculoLi(FILHO_LI)];
  const SO_O_FILHO = [semVinculoLi(PAI_LI), vinculadoLi(FILHO_LI, 501)];
  it.each<
    [string, 'produto' | 'variacao', RespostaAnuncioLi['vinculos'] | null, string | RegExp, string]
  >([
    [
      'the whole product, and nothing is linked any more',
      'produto',
      [semVinculoLi(PAI_LI), semVinculoLi(FILHO_LI)],
      FAMILIA_SAIU,
      'green',
    ],
    ['the whole product, and one variation is left', 'produto', SO_O_FILHO, INCERTO, 'orange'],
    ['the whole product, and the card cannot be read', 'produto', null, INCERTO, 'orange'],
    ['one variation, and it is gone', 'variacao', SO_O_PAI, VARIACAO_SAIU, 'green'],
    ['one variation, and it is still there', 'variacao', DOIS, INCERTO, 'orange'],
  ])('a lost answer over %s', async (_caso, quem, vinculos, texto, cor) => {
    await abrir();
    const { confirmar } = await pedir(quem);
    desvincularAnuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
    if (vinculos === null) cairLeitura();
    else anuncio.mockResolvedValue(cartao({ vinculos }));
    fireEvent.click(confirmar);
    const linhaDoClique = await within(resultado()).findByRole('alert');
    expect(linhaDoClique.textContent).toMatch(texto);
    expect(linhaDoClique.getAttribute('style')).toContain(cor);
  });

  it('nothing was left to unlink', async () => {
    await abrir();
    desvincularAnuncio.mockResolvedValue({ apagados: 0 });
    fireEvent.click((await pedir()).confirmar);
    await waitFor(() => expect(resultado().textContent).toBe('Não havia vínculo para remover.'));
    expect(within(resultado()).getByRole('alert').getAttribute('style')).toContain('gray');
  });
});

/** A stored card that was sent: one stamp for the card and its job. */
const FICHA: FichaAnuncioLi = {
  categorias: [1, 2],
  marca: 5,
  destaque: false,
  usado: false,
  descricao: 'Texto guardado.',
};
/** An Enviar took this card. */
const SALVA = { ficha: FICHA, fichaEm: 1_000, fichaEnviadaEm: 1_000, atualizadoEm: 1_000 };
/** A product the store does not have yet. */
const NOVO: Partial<RespostaAnuncioLi> = {
  vinculos: [semVinculoLi(PAI_LI), semVinculoLi(FILHO_LI)],
  primeiraTerminada: false,
};
const DESTAQUE = 'Produto em destaque';
const USADO = 'Produto usado';
const MOSTRAR = 'Mostrar na loja quando terminar';
const BAIXAR = 'Permitir baixar preços';
const PROCUREI = 'Já procurei no painel e o SKU SKU-A não existe na loja.';
const DESFAZER = 'Desfazer alterações';
const NAO_ENVIADAS = 'Alterações ainda não enviadas.';

const ficha = () => screen.getByRole('group', { name: 'Ficha nesta loja' });
const descricao = () =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Descrição só para esta loja' });
const caixa = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const temCaixa = (name: string) => screen.queryByRole('checkbox', { name }) !== null;
const digitar = (texto: string) => fireEvent.change(descricao(), { target: { value: texto } });

const iniciado = (fichaEm = 2_000): RespostaPublicarLi => ({
  execucao: 'execucao-1',
  modo: MODO_LI.on,
  fichaEm,
});
const recusa = (
  detalhes: ConstructorParameters<typeof LojaIntegradaClientHttpError>[3] = {},
  code: string = CODIGO_ERRO_LI.anuncioRecusado,
  status = 422,
) => new LojaIntegradaClientHttpError('Frase da recusa.', status, code, detalhes);
const recusas = (...mensagens: string[]) =>
  mensagens.map((mensagem) => ({ codigo: 'c', produtoId: null, mensagem }));
const fichaVelha = (fichaEm: number | null = 1_500) =>
  new LojaIntegradaClientHttpError(
    'O cadastro deste cartão mudou. Recarregue a página.',
    409,
    CODIGO_ERRO_LI.fichaDesatualizada,
    { fichaEm },
  );

/** What the client throws for a body the shared contract does not take, before any request. */
const corpoRuim = corpoPublicarLiSchema.safeParse({}).error!;

/** One Enviar, from the click to the read after its answer. */
async function clicarEnviar(resposta: RespostaPublicarLi | Error) {
  if (resposta instanceof Error) publicarAnuncio.mockRejectedValueOnce(resposta);
  else publicarAnuncio.mockResolvedValueOnce(resposta);
  fireEvent.click(botao('Enviar'));
  await waitFor(() => expect(desligado('Atualizar')).toBe(false));
}
const corpoEnviado = () => publicarAnuncio.mock.lastCall?.[0];
const corDoResultado = () =>
  within(resultado()).getByRole('alert').getAttribute('style') ?? 'sem cor';

describe('the ficha', () => {
  it('shows the stored values, and nothing to say of them once they were sent', async () => {
    await abrir(SALVA);
    expect(within(ficha()).getByText('Categoria guardada: 1 > 2')).toBeDefined();
    expect(within(ficha()).getByText('Marca guardada: 5')).toBeDefined();
    for (const nome of [DESTAQUE, USADO]) {
      expect([caixa(nome).checked, caixa(nome).indeterminate]).toEqual([false, false]);
    }
    expect(descricao().value).toBe('Texto guardado.');
    expect(within(ficha()).queryByText(/Vazio: fica|Sem resposta|O produto é usado/)).toBeNull();
    expect(within(ficha()).queryByText(/enviada|cadastro do ERP/)).toBeNull();
    expect(temBotao(DESFAZER)).toBe(false);
  });

  it('nothing stored, linked: every field says that the store keeps its own', async () => {
    await abrir();
    expect(within(ficha()).getByText('Categoria: nenhuma')).toBeDefined();
    expect(within(ficha()).getByText('Marca: nenhuma')).toBeDefined();
    expect(within(ficha()).getAllByText('Vazio: fica como está na loja.')).toHaveLength(2);
    expect(within(ficha()).getAllByText('Sem resposta: fica como está na loja.')).toHaveLength(2);
    expect([DESTAQUE, USADO].map((nome) => caixa(nome).indeterminate)).toEqual([true, true]);
    expect(within(ficha()).queryByText('O produto é usado?')).toBeNull();
    expect(descricao().value).toBe('');
  });

  it('nothing stored, new: what the store asks for, and the question about its use', async () => {
    await abrir(NOVO);
    expect(within(ficha()).getAllByText('A loja exige uma no primeiro envio.')).toHaveLength(2);
    expect(within(ficha()).getByText('Sem resposta: vai sem destaque.')).toBeDefined();
    expect(within(ficha()).getByText('O produto é usado?')).toBeDefined();
    expect(within(ficha()).queryByText(/fica como está na loja/)).toBeNull();
  });

  it('a link with a problem: a product is there, so no field speaks of a new one', async () => {
    await abrir({ vinculos: [vinculoComProblemaLi(PAI_LI)], primeiraTerminada: false });
    expect(within(ficha()).getAllByText('Vazio: fica como está na loja.')).toHaveLength(2);
    expect(within(ficha()).getAllByText('Sem resposta: fica como está na loja.')).toHaveLength(2);
    expect(within(ficha()).queryByText('O produto é usado?')).toBeNull();
  });

  it('a new product, «Produto em destaque» with no answer: the first click marks it', async () => {
    await abrir(NOVO);
    fireEvent.click(caixa(DESTAQUE));
    expect([caixa(DESTAQUE).checked, caixa(DESTAQUE).indeterminate]).toEqual([true, false]);
  });

  it('no longer text than the contract takes can be typed', async () => {
    await abrir(SALVA);
    expect(descricao().maxLength).toBe(MAX_DESCRICAO_FICHA_LI);
  });

  it.each([DESTAQUE, USADO])('«%s» with no answer: the first click marks it', async (nome) => {
    await abrir();
    fireEvent.click(caixa(nome));
    expect([caixa(nome).checked, caixa(nome).indeterminate]).toEqual([true, false]);
    fireEvent.click(caixa(nome));
    expect([caixa(nome).checked, caixa(nome).indeterminate]).toEqual([false, false]);
    expect(within(ficha()).getAllByText('Sem resposta: fica como está na loja.')).toHaveLength(1);
  });

  it.each([
    ['Não, é novo', false],
    ['Sim, é usado', true],
  ])('a new product, «%s»: answered, and the focus is on the answer', async (nome, usado) => {
    await abrir(NOVO);
    expect(razaoDe('Enviar')).toBe('Enviar: Responda se o produto é usado.');
    fireEvent.click(botao(nome));
    expect([caixa(USADO).checked, caixa(USADO).indeterminate]).toEqual([usado, false]);
    expect(screen.queryByText('O produto é usado?')).toBeNull();
    expect(document.activeElement).toBe(caixa(USADO));
    expect(desligado('Enviar')).toBe(false);
    await clicarEnviar(iniciado());
    expect(corpoEnviado()?.ficha.usado).toBe(usado);
  });

  it.each<[string, Partial<RespostaAnuncioLi>, string]>([
    [
      'saved by a refused send',
      { ...SALVA, fichaEm: 1_001 },
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    ],
    [
      'the same, when a Pausar has just started',
      { ...SALVA, ...rodando(pausar), fichaEm: 1_001 },
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    ],
    [
      '⚠️ the same, long after a Pausar ended: a Pausar sends none of it',
      { ...SALVA, estado: concluido, acao: pausar, fichaEm: 1_001, atualizadoEm: 2_000 },
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    ],
    [
      'saved by the first send ever, a refused one',
      { ficha: FICHA, fichaEm: 1_000 },
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    ],
    [
      'never saved here, with values',
      { ficha: { ...FICHA, categorias: null }, fichaEm: null },
      'Ficha nesta lojaEstes valores vieram da loja ou do cadastro do ERP.',
    ],
    [
      'never saved here, and its one value is a "no"',
      {
        ficha: { categorias: null, marca: null, destaque: null, usado: false, descricao: null },
        fichaEm: null,
      },
      'Ficha nesta lojaEstes valores vieram da loja ou do cadastro do ERP.',
    ],
    ['never saved, and empty', {}, 'Ficha nesta loja'],
    ['sent', SALVA, 'Ficha nesta loja'],
    [
      'sent, and a Pausar ended since',
      { ...SALVA, estado: concluido, acao: pausar, atualizadoEm: 2_000 },
      'Ficha nesta loja',
    ],
  ])('how far its values are from the store, %s', async (_caso, over, titulo) => {
    await abrir(over);
    expect(ficha().firstElementChild?.textContent).toBe(titulo);
  });

  it('typed text says so, whatever the stored card is, and «Desfazer» gives it back', async () => {
    await abrir({ ...SALVA, fichaEm: 1_001 });
    digitar('Outro texto.');
    expect(ficha().firstElementChild?.textContent).toBe(
      `Ficha nesta loja${NAO_ENVIADAS}${DESFAZER}`,
    );
    fireEvent.click(botao(DESFAZER));
    expect(descricao().value).toBe('Texto guardado.');
    expect(document.activeElement).toBe(descricao());
    expect(screen.queryByText(NAO_ENVIADAS)).toBeNull();
    expect(temBotao(DESFAZER)).toBe(false);
  });

  it('typed back to what is stored, there is nothing to undo', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    digitar('Texto guardado.');
    expect(screen.queryByText(NAO_ENVIADAS)).toBeNull();
    expect(temBotao(DESFAZER)).toBe(false);
  });

  it('one change after another keeps them all', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    fireEvent.click(caixa(DESTAQUE));
    fireEvent.click(caixa(USADO));
    await clicarEnviar(iniciado());
    expect(corpoEnviado()?.ficha).toEqual({
      ...FICHA,
      descricao: 'Outro texto.',
      destaque: true,
      usado: true,
    });
  });

  it('two changes in one frame are both kept', async () => {
    await abrir({ ...NOVO, ficha: { ...FICHA, usado: null } });
    // React paints after a change of a box, not after a click on a button: with the button first,
    // the second change must start from the first.
    act(() => {
      botao('Sim, é usado').click();
      caixa(DESTAQUE).click();
    });
    expect([DESTAQUE, USADO].map((nome) => caixa(nome).checked)).toEqual([true, true]);
  });

  it('typing and «Desfazer» leave the choices, and one choice leaves the other', async () => {
    await abrir({ ...NOVO, ...SALVA, skuIncerto: 'SKU-A' });
    const escolhas = () => [PROCUREI, MOSTRAR].map((nome) => caixa(nome).checked);
    fireEvent.click(caixa(PROCUREI));
    fireEvent.click(caixa(MOSTRAR));
    expect(escolhas()).toEqual([true, false]);
    digitar('Outro texto.');
    expect(escolhas()).toEqual([true, false]);
    fireEvent.click(botao(DESFAZER));
    expect(escolhas()).toEqual([true, false]);
  });

  it('new, with an answer nobody typed here: it is not asked again', async () => {
    await abrir({ ...NOVO, ficha: FICHA, fichaEm: null });
    expect(within(ficha()).queryByText('O produto é usado?')).toBeNull();
    expect(desligado('Enviar')).toBe(false);
  });

  it('a pause that started leaves the typed text and the choice for the next Enviar', async () => {
    await abrir({ ...SALVA, primeiraTerminada: false });
    digitar('Outro texto.');
    fireEvent.click(caixa(MOSTRAR));
    mudarStatusAnuncio.mockResolvedValue(linha());
    fireEvent.click((await pedirPausa()).confirmar);
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(mudarStatusAnuncio).toHaveBeenCalledTimes(1);
    expect(descricao().value).toBe('Outro texto.');
    expect(temBotao(DESFAZER)).toBe(true);
    expect(caixa(MOSTRAR).checked).toBe(false);
  });

  it('an unlink that worked leaves the typed text', async () => {
    h.bits = new Set([PERM.integracao.write, PERM.produto.delete]);
    await abrir(SALVA);
    digitar('Outro texto.');
    fireEvent.click(botao('Desvincular produto'));
    const dialogo = await screen.findByRole('dialog', { name: 'Desvincular da Loja Integrada?' });
    anuncio.mockResolvedValue(cartao({ ...SALVA, ...NOVO }));
    desvincularAnuncio.mockResolvedValue({ apagados: 2 });
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Desvincular produto' }));
    await waitFor(() => expect(resultado().textContent).toContain('Produto desvinculado.'));
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(descricao().value).toBe('Outro texto.');
    expect(temBotao(DESFAZER)).toBe(true);
  });

  it('which description goes follows what is typed', async () => {
    await abrir({ descricaoErp: 'Do ERP' });
    expect(within(ficha()).getByText('Vai a descrição do ERP.')).toBeDefined();
    digitar('Só desta loja.');
    expect(within(ficha()).getByText('Vai o texto desta ficha.')).toBeDefined();
  });

  it('a click under way does not take the typed text, and it says when it will go', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await atualizar(cartao({ ...SALVA, ...rodando(pausar) }));
    expect(descricao().value).toBe('Outro texto.');
    expect(ficha().textContent).toContain(
      'A ação em andamento não leva o que você digitou. Quando ela terminar, clique em Enviar.',
    );
    expect(screen.queryByText(NAO_ENVIADAS)).toBeNull();
    // Its own, not the job's: it can still be taken back.
    fireEvent.click(botao(DESFAZER));
    expect(descricao().value).toBe('Texto guardado.');
  });

  it.each<[string, Partial<RespostaAnuncioLi>, bigint[]]>([
    ['a job runs', rodando(pausar), [PERM.integracao.write]],
    ['the valve is closed', { modo: MODO_LI.off }, [PERM.integracao.write]],
    [
      'the document cannot be read',
      { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI },
      [PERM.integracao.write],
    ],
    ['no write permission', {}, []],
  ])('locked, %s: the description can still be read and copied', async (_caso, over, bits) => {
    h.bits = new Set(bits);
    await abrir({ ...SALVA, ...over });
    expect([descricao().readOnly, descricao().disabled]).toEqual([true, false]);
    expect([DESTAQUE, USADO].map((nome) => caixa(nome).disabled)).toEqual([true, true]);
  });

  it('a new product whose fields are locked: the two answers are too', async () => {
    await abrir({ ...NOVO, ...rodando(enviar) });
    expect(['Não, é novo', 'Sim, é usado'].map(desligado)).toEqual([true, true]);
  });

  it('nothing runs and the person may write: every field is open', async () => {
    await abrir(SALVA);
    expect([descricao().readOnly, descricao().disabled]).toEqual([false, false]);
    expect([DESTAQUE, USADO].map((nome) => caixa(nome).disabled)).toEqual([false, false]);
  });

  it('an Enter on a box never saves the produto; a Space is still the box’s', async () => {
    await abrir({ skuIncerto: 'SKU-A', primeiraTerminada: false });
    // `fireEvent` answers whether the browser may go on with what the key does by itself.
    const segue = (key: string) =>
      [DESTAQUE, USADO, MOSTRAR, BAIXAR, PROCUREI].map((nome) =>
        fireEvent.keyDown(caixa(nome), { key }),
      );
    expect(segue('Enter')).toEqual([false, false, false, false, false]);
    expect(segue(' ')).toEqual([true, true, true, true, true]);
  });
});

describe('beside the Enviar', () => {
  const LINHA_TESTE = 'Modo de teste: nada disto é gravado na loja.';
  const IGUAL =
    'O Enviar deixa o produto da loja igual ao ERP e a esta ficha: nome, descrição, peso, medidas, ' +
    'categoria, marca, fotos, preço e estoque. O que foi mudado só no painel da loja é ' +
    'substituído. Campo vazio mantém o da loja.';
  const CRIA = 'O Enviar cria o produto na loja com o que está salvo no ERP e nesta ficha.';
  /** What is said there, line by line. */
  const dito = () => {
    const primeira = screen.queryByText(/^O Enviar /);
    return [...(primeira?.parentElement?.children ?? [])].map((linhaDela) => linhaDela.textContent);
  };

  it.each<[string, Partial<RespostaAnuncioLi>, string[]]>([
    ['linked', {}, [IGUAL, 'Sem fotos no ERP: as da loja ficam.']],
    [
      'linked, in test',
      { modo: MODO_LI.dryRun },
      [LINHA_TESTE, IGUAL, 'Sem fotos no ERP: as da loja ficam.'],
    ],
    ['new', { ...NOVO, fotosErp: 1 }, [CRIA, 'Vai 1 foto do ERP.']],
    [
      'linked, one variation is new',
      { vinculos: [vinculadoLi(PAI_LI, 500), semVinculoLi(FILHO_LI)] },
      [
        IGUAL,
        'Sem fotos no ERP: as da loja ficam.',
        '1 variação sem vínculo vai ser criada na loja. Se ela já está na loja, importe com ' +
          '«Só vincular» antes.',
      ],
    ],
    [
      'linked, two variations are new',
      { vinculos: [vinculadoLi(PAI_LI, 500), semVinculoLi(FILHO_LI), semVinculoLi(FILHO_2)] },
      [
        IGUAL,
        'Sem fotos no ERP: as da loja ficam.',
        '2 variações sem vínculo vão ser criadas na loja. Se alguma já está na loja, importe com ' +
          '«Só vincular» antes.',
      ],
    ],
  ])('what it does, %s', async (_caso, over, linhas) => {
    await abrir(over);
    expect(dito()).toEqual(linhas);
  });

  it.each<[string, Partial<RespostaAnuncioLi>]>([
    [
      'a variation’s link has a problem',
      { vinculos: [vinculadoLi(PAI_LI, 500), vinculoComProblemaLi(FILHO_LI)] },
    ],
    [
      'a variation is linked and the main product is not',
      { vinculos: [semVinculoLi(PAI_LI), vinculadoLi(FILHO_LI, 501)] },
    ],
    ['the valve is closed', { modo: MODO_LI.off }],
    ['a job runs', rodando(pausar)],
  ])('nothing is promised of a send that cannot go: %s', async (_caso, over) => {
    await abrir(over);
    expect(dito()).toEqual([]);
  });

  it('the photos are in bold only when the store’s own go away', async () => {
    await abrir({ fotosErp: 2 });
    const troca = screen.getByText(/substituem TODAS as fotos da loja/);
    expect(troca.getAttribute('style')).toContain('700');
  });

  it('NEAR-MISS: not in bold while the first send has not shown the product', async () => {
    await abrir({ fotosErp: 2, primeiraTerminada: false });
    expect(screen.getByText('Vão 2 fotos do ERP.').getAttribute('style') ?? '').not.toContain(
      '700',
    );
  });

  /** The options there are, and which start marked. */
  const opcoes = () =>
    Object.fromEntries(
      [MOSTRAR, BAIXAR, PROCUREI].filter(temCaixa).map((nome) => [nome, caixa(nome).checked]),
    );

  it.each<[string, Partial<RespostaAnuncioLi>, Record<string, boolean>]>([
    ['linked', {}, { [BAIXAR]: false }],
    ['new', NOVO, { [MOSTRAR]: true }],
    [
      'the first send did not show it',
      { primeiraTerminada: false },
      { [MOSTRAR]: true, [BAIXAR]: false },
    ],
    [
      'the same, on a product the ERP paused',
      { primeiraTerminada: false, pausado: true },
      { [MOSTRAR]: false, [BAIXAR]: false },
    ],
    [
      'a create nobody could confirm',
      { ...NOVO, skuIncerto: 'SKU-A' },
      { [MOSTRAR]: true, [PROCUREI]: false },
    ],
    [
      'only a variation is linked: every send is refused, so nothing about prices',
      { vinculos: [semVinculoLi(PAI_LI), vinculadoLi(FILHO_LI, 501)] },
      {},
    ],
    ['paused, and the first send showed it once', { pausado: true }, { [BAIXAR]: false }],
    [
      'the one link has a problem: no price of ours is known to be there',
      { vinculos: [vinculoComProblemaLi(PAI_LI)], primeiraTerminada: false },
      { [MOSTRAR]: true },
    ],
    // What that job was asked for is not known here: a box would invent it.
    ['a job runs', { ...rodando(enviar), primeiraTerminada: false }, {}],
    ['the valve is closed', { modo: MODO_LI.off, primeiraTerminada: false }, {}],
  ])('the options, %s', async (_caso, over, esperadas) => {
    await abrir(over);
    expect(opcoes()).toEqual(esperadas);
  });

  it('without the write permission there is no option and nothing is said of the send', async () => {
    h.bits = new Set();
    await abrir({ primeiraTerminada: false, skuIncerto: 'SKU-A' });
    expect(opcoes()).toEqual({});
    expect(dito()).toEqual([]);
  });

  it('what each option means is told beside it', async () => {
    await abrir({ skuIncerto: 'SKU-A' });
    expect(
      screen.getByText(
        'Sem marcar, o envio não baixa nenhum preço na loja. Marcado, ele pode baixar, mas uma ' +
          'queda muito grande não é enviada: confira o preço na loja depois. Vale só para um clique.',
      ),
    ).toBeDefined();
    expect(screen.getByText('Só vale se o envio anterior foi há mais de 5 minutos.')).toBeDefined();
  });
});

describe('Enviar', () => {
  it('sends what is on screen, reads once, and the situation tells the rest', async () => {
    await abrir({ ...SALVA, primeiraTerminada: false });
    digitar('Outro texto.');
    fireEvent.click(caixa(MOSTRAR));
    fireEvent.click(caixa(BAIXAR));
    const naSituacao = vi.spyOn(situacao(), 'focus');
    const resposta = adiada<RespostaPublicarLi>();
    publicarAnuncio.mockReturnValue(resposta.promessa);
    fireEvent.click(botao('Enviar'));

    // Its button is off now, so the focus is on what will tell the end; the page stays where it is.
    expect(document.activeElement).toBe(situacao());
    expect(naSituacao.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect([...TRES, 'Atualizar', DESFAZER].map(desligado)).toEqual([true, true, true, true, true]);
    expect(botao('Enviar').hasAttribute('data-loading')).toBe(true);
    expect([descricao().readOnly, descricao().value]).toEqual([true, 'Outro texto.']);
    expect([DESTAQUE, USADO, MOSTRAR, BAIXAR].map((nome) => caixa(nome).disabled)).toEqual([
      true,
      true,
      true,
      true,
    ]);

    const enviada = { ...FICHA, descricao: 'Outro texto.' };
    anuncio.mockResolvedValue(
      cartao({
        ...rodando(enviar),
        ficha: enviada,
        fichaEm: 2_000,
        fichaEnviadaEm: 2_000,
        atualizadoEm: 2_000,
      }),
    );
    resposta.resolver(iniciado());
    expect(await screen.findByText('Enviando')).toBeDefined();
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(anuncio).toHaveBeenCalledTimes(2);
    expect(publicarAnuncio.mock.calls).toEqual([
      [
        {
          contaId: 'conta-1',
          produtoId: PAI_LI,
          ficha: enviada,
          fichaVistaEm: 1_000,
          opcoes: { mostrar: false, baixarPreco: true },
          confirmouAusencia: null,
        },
      ],
    ]);
    expect(resultado().textContent).toBe('');
    expect(descricao().value).toBe('Outro texto.');
    expect(ficha().firstElementChild?.textContent).toBe('Ficha nesta loja');
  });

  it.each<[string, RespostaPublicarLi | Error]>([
    ['it started', iniciado()],
    ['refused and saved', recusa({ fichaEm: 2_000 })],
  ])('what was typed never gives way to the old text, not for one paint: %s', async (_c, r) => {
    await abrir(SALVA);
    digitar('Outro texto.');
    h.desenhos = [];
    anuncio.mockResolvedValue(
      cartao({ ...SALVA, ficha: { ...FICHA, descricao: 'Outro texto.' }, fichaEm: 2_000 }),
    );
    await clicarEnviar(r);
    expect(temBotao(DESFAZER)).toBe(false);
    expect([...new Set(h.desenhos.map((d) => d.descricao))]).toEqual(['Outro texto.']);
  });

  it('saved the same by somebody else, it is not drawn as typed again, not for one paint', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    h.desenhos = [];
    await atualizar(
      cartao({ ...SALVA, ficha: { ...FICHA, descricao: 'Outro texto.' }, fichaEm: 2_000 }),
    );
    const doNovo = h.desenhos.filter((d) => d.fichaEm === 2_000);
    expect([...new Set(doNovo.map((d) => d.digitada))]).toEqual([false]);
  });

  it('what the card outran is dropped from what is typed THEN, never put back over it', async () => {
    const base = { ficha: { ...FICHA, descricao: 'Antes.' }, fichaEm: 500 };
    const digitado = (descricao: string | null): RascunhoCartaoLi => ({
      ...SEM_RASCUNHO_LI,
      edicao: { valores: { ...FICHA, descricao }, base },
    });
    const morto = digitado(FICHA.descricao);
    const vivo = digitado('Escrito depois.');
    const onRascunho = vi.fn<ComponentProps<typeof CartaoAnuncioLi>['onRascunho']>();
    anuncio.mockResolvedValue(cartao(SALVA));
    desenhar(<CartaoAnuncioLi {...PROPS} rascunho={morto} onRascunho={onRascunho} />);
    await waitFor(() => expect(onRascunho).toHaveBeenCalled());
    const soltar = onRascunho.mock.calls[0]![0];
    expect(soltar(morto)).toEqual(SEM_RASCUNHO_LI);
    expect(soltar(vivo)).toBe(vivo);
  });

  it('two clicks in one frame send ONE request', async () => {
    await abrir();
    const resposta = adiada<RespostaPublicarLi>();
    publicarAnuncio.mockReturnValue(resposta.promessa);
    // No paint between them, so only the lock can stop the second.
    act(() => {
      botao('Enviar').click();
      botao('Enviar').click();
    });
    expect(publicarAnuncio).toHaveBeenCalledTimes(1);
    await act(async () => resposta.recusar(recusa()));
    await waitFor(() => expect(desligado('Enviar')).toBe(false));
    await clicarEnviar(iniciado());
    expect(publicarAnuncio).toHaveBeenCalledTimes(2);
  });

  it('a started send whose read fails still shows "Enviando", and is read again', async () => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    anuncio.mockResolvedValue(cartao(SALVA));
    montar();
    await passar(5);
    digitar('Outro texto.');
    cairLeitura();
    publicarAnuncio.mockResolvedValue(iniciado());
    fireEvent.click(botao('Enviar'));
    await passar(5);
    expect(situacao().textContent).toBe('EnviandoPode sair desta página: o envio continua.');
    expect(screen.getByText(VELHOS)).toBeDefined();
    expect(descricao().value).toBe('Outro texto.');
    expect(temBotao(DESFAZER)).toBe(false);
    expect(anuncio).toHaveBeenCalledTimes(2);

    anuncio.mockResolvedValue(cartao({ estado: concluido, acao: enviar }));
    // The poll, then the time React takes to paint its answer.
    await passar(INTERVALO_CARTAO_LI_MS);
    await passar(5);
    expect(situacao().textContent).toContain('Enviado');
  });

  it('started: the word about the SKU goes with that send, a product somebody hid stays hidden', async () => {
    const incerto = { ...SALVA, primeiraTerminada: false, skuIncerto: 'SKU-A' };
    await abrir(incerto);
    fireEvent.click(caixa(MOSTRAR));
    fireEvent.click(caixa(PROCUREI));
    // It stopped halfway, in the same doubt as before: the card asks for one more Enviar.
    anuncio.mockResolvedValue(
      cartao({
        ...incerto,
        estado: erro,
        acao: enviar,
        fichaEm: 2_000,
        fichaEnviadaEm: 2_000,
        atualizadoEm: 2_100,
      }),
    );
    await clicarEnviar(iniciado());
    expect(corpoEnviado()?.opcoes.mostrar).toBe(false);
    expect(corpoEnviado()?.confirmouAusencia).toBe('SKU-A');
    expect([MOSTRAR, PROCUREI].map((nome) => caixa(nome).checked)).toEqual([false, false]);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes.mostrar).toBe(false);
    expect(corpoEnviado()?.confirmouAusencia).toBeNull();
  });

  it('the word about a SKU goes when the card asks for another one', async () => {
    await abrir({ ...NOVO, ...SALVA, skuIncerto: 'SKU-A' });
    fireEvent.click(caixa(PROCUREI));
    await atualizar(cartao({ ...NOVO, ...SALVA, skuIncerto: 'SKU-B' }));
    await atualizar(cartao({ ...NOVO, ...SALVA, skuIncerto: 'SKU-A' }));
    expect(caixa(PROCUREI).checked).toBe(false);
    fireEvent.click(caixa(PROCUREI));
    fireEvent.click(caixa(PROCUREI));
    expect(caixa(PROCUREI).checked).toBe(false);
  });

  it('a product the ERP paused is not asked to be shown, with the box and without it', async () => {
    await abrir({ ...SALVA, pausado: true });
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes).toEqual({ mostrar: false, baixarPreco: false });
    await atualizar(cartao({ ...SALVA, pausado: true, primeiraTerminada: false }));
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes).toEqual({ mostrar: false, baixarPreco: false });
  });

  it('«Mostrar» as a person left it stays, whether or not the ERP paused the product', async () => {
    const naoMostrado = { ...SALVA, primeiraTerminada: false };
    await abrir({ ...naoMostrado, pausado: true });
    fireEvent.click(caixa(MOSTRAR));
    expect(caixa(MOSTRAR).checked).toBe(true);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes.mostrar).toBe(true);

    await atualizar(cartao(naoMostrado));
    fireEvent.click(caixa(MOSTRAR));
    fireEvent.click(caixa(MOSTRAR));
    await atualizar(cartao({ ...naoMostrado, pausado: true }));
    expect(caixa(MOSTRAR).checked).toBe(true);
  });

  it('«Permitir baixar preços» stays through a read, and goes with its box', async () => {
    await abrir(SALVA);
    fireEvent.click(caixa(BAIXAR));
    await atualizar(cartao(SALVA));
    expect(caixa(BAIXAR).checked).toBe(true);
    await atualizar(cartao({ ...SALVA, ...NOVO }));
    expect(temCaixa(BAIXAR)).toBe(false);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes.baixarPreco).toBe(false);
  });

  it('«Mostrar» goes with its box: a choice made before the product was shown is not sent', async () => {
    await abrir({ ...SALVA, primeiraTerminada: false });
    fireEvent.click(caixa(MOSTRAR));
    await atualizar(cartao(SALVA));
    expect(temCaixa(MOSTRAR)).toBe(false);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes.mostrar).toBe(true);
  });

  it('until its answer, the boxes show what was asked for', async () => {
    await abrir({ ...SALVA, primeiraTerminada: false });
    fireEvent.click(caixa(MOSTRAR));
    fireEvent.click(caixa(BAIXAR));
    publicarAnuncio.mockReturnValue(adiada<RespostaPublicarLi>().promessa);
    fireEvent.click(botao('Enviar'));
    expect(desligado('Enviar')).toBe(true);
    expect([MOSTRAR, BAIXAR].map((nome) => caixa(nome).checked)).toEqual([false, true]);
  });

  it('while a Reativar goes, the Enviar only waits', async () => {
    await abrir({ pausado: true });
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    fireEvent.click(botao('Reativar'));
    expect(desligado('Enviar')).toBe(true);
    expect(botao('Enviar').hasAttribute('data-loading')).toBe(false);
  });

  it('a started send whose read fails says when it started', async () => {
    await abrir(SALVA);
    cairLeitura();
    // 2024-03-14T13:42Z: 10:42 in São Paulo.
    await clicarEnviar(iniciado(Date.UTC(2024, 2, 14, 13, 42)));
    expect(screen.getByText('Última atualização: 14/03 10:42')).toBeDefined();
  });

  it('waits for the produto’s own form, and only for it: the pause does not', async () => {
    await abrir();
    const nome = screen.getByRole('textbox', { name: 'Nome do produto' });
    fireEvent.change(nome, { target: { value: 'Camisa Nova' } });
    await waitFor(() => expect(TRES.map(desligado)).toEqual([true, false, false]));
    expect(razaoDe('Enviar')).toBe('Enviar: Salve o produto antes: o envio usa o que está salvo.');
    fireEvent.change(nome, { target: { value: 'Camisa Exemplo' } });
    await waitFor(() => expect(desligado('Enviar')).toBe(false));
  });

  it('waits for the changes the form does not know of too', async () => {
    anuncio.mockResolvedValue(cartao());
    montar({ produtoSujoForaDoFormulario: true });
    await screen.findByText('Vinculado');
    expect(TRES.map(desligado)).toEqual([true, false, false]);
    expect(razaoDe('Enviar')).toBe('Enviar: Salve o produto antes: o envio usa o que está salvo.');
  });

  describe('the product is saved with its card on screen', () => {
    const mexerNoProduto = async () => {
      const nome = screen.getByRole('textbox', { name: 'Nome do produto' });
      fireEvent.change(nome, { target: { value: 'Camisa Nova' } });
      await waitFor(() => expect(razaoDe('Enviar')).toContain('Salve o produto antes'));
    };
    const gravar = () => fireEvent.click(botao('Produto gravado'));

    it('the card is read again, and only the Enviar waits: it tells which photos go', async () => {
      await abrir({ fotosErp: 0 });
      await mexerNoProduto();
      expect(anuncio).toHaveBeenCalledTimes(1);
      const leitura = adiada<RespostaAnuncioLi>();
      anuncio.mockReturnValueOnce(leitura.promessa);
      gravar();
      await waitFor(() => expect(anuncio).toHaveBeenCalledTimes(2));
      expect(TRES.map(desligado)).toEqual([true, false, false]);
      expect(razaoDe('Enviar')).toBeUndefined();
      leitura.resolver(cartao({ fotosErp: 5 }));
      await waitFor(() => expect(desligado('Enviar')).toBe(false));
      expect(screen.getByText(/^As fotos do ERP \(5\) substituem TODAS/)).toBeDefined();
      expect(anuncio).toHaveBeenCalledTimes(2);
    });

    it('that read leaves the line of the last click: there may be more to fix in it', async () => {
      await abrir(SALVA);
      await clicarEnviar(recusa({ recusas: recusas('Falta o peso.', 'Falta a marca.') }));
      await mexerNoProduto();
      gravar();
      await waitFor(() => expect(anuncio).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(desligado('Enviar')).toBe(false));
      expect(resultado().textContent).toBe('Frase da recusa.Falta o peso.Falta a marca.');
      // Asked for by hand it goes.
      await atualizar(cartao(SALVA));
      expect(resultado().textContent).toBe('');
    });

    it('during a click of the card: read after that click’s own read', async () => {
      await abrir();
      await mexerNoProduto();
      const resposta = adiada<RespostaAnuncioStatusLi>();
      mudarStatusAnuncio.mockReturnValue(resposta.promessa);
      fireEvent.click(botao('Reativar'));
      gravar();
      await waitFor(() => expect(razaoDe('Enviar')).toBeUndefined());
      expect(anuncio).toHaveBeenCalledTimes(1);
      resposta.resolver(linha({ resultado: RESULTADO_ENVIO_PRECO_LI.falha }));
      await waitFor(() => expect(anuncio).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(desligado('Enviar')).toBe(false));
      expect(anuncio).toHaveBeenCalledTimes(3);
    });
  });

  it('what is typed here never makes the produto’s form wait', async () => {
    await abrir();
    digitar('Outro texto.');
    expect(desligado('Enviar')).toBe(false);
  });
});

describe('the end of an Enviar', () => {
  const DUVIDA = `${MENSAGEM_INICIO_ANUNCIO_LI.semConfirmacao} Clique em Atualizar para ver a situação.`;

  it('refused and saved: one reason once, and the typed text is a stored one', async () => {
    await abrir({ ...SALVA, primeiraTerminada: false });
    digitar('Outro texto.');
    fireEvent.click(caixa(MOSTRAR));
    // The read after it fails: the click itself knows what it saved.
    cairLeitura();
    await clicarEnviar(recusa({ fichaEm: 1_500, recusas: recusas('Frase da recusa.') }));
    expect(resultado().textContent).toBe('Frase da recusa.');
    expect(corDoResultado()).toContain('red');
    expect(descricao().value).toBe('Outro texto.');
    expect(ficha().firstElementChild?.textContent).toBe(
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    );
    // Somebody who hides the product must not have it shown behind them.
    expect(caixa(MOSTRAR).checked).toBe(false);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.fichaVistaEm).toBe(1_500);
    expect(corpoEnviado()?.opcoes.mostrar).toBe(false);
  });

  it('nothing typed, refused and saved over a card that was sent: only the start is missing', async () => {
    const enviado = { ...SALVA, estado: concluido, acao: enviar };
    await abrir(enviado);
    anuncio.mockResolvedValue(cartao({ ...enviado, fichaEm: 2_000 }));
    await clicarEnviar(recusa({ fichaEm: 2_000 }));
    expect(situacao().textContent).toBe('Enviado');
    expect(ficha().firstElementChild?.textContent).toBe(
      'Ficha nesta lojaGuardada, mas o último Enviar não começou.',
    );
  });

  it('the card’s only sentence is the one of the click: no empty box over it', async () => {
    await abrir(SALVA);
    const fim = { codigo: 'c', codigoDe: enviar, mensagem: 'Frase da recusa.' };
    anuncio.mockResolvedValue(
      cartao({
        ...SALVA,
        ...fim,
        estado: erro,
        acao: enviar,
        problemas: [{ produtoId: null, codigo: 'c', mensagem: 'Frase da recusa.' }],
      }),
    );
    await clicarEnviar(recusa({ fichaEm: 1_000 }, CODIGO_ERRO_LI.anuncioNaoIniciado, 503));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual(['Frase da recusa.']);
  });

  it.each<[string, Error]>([
    ['refused and saved', recusa({ fichaEm: 1_500 })],
    ['refused before the save', recusa()],
    ['the stored card had changed', fichaVelha()],
  ])('nothing was created, so the word about a SKU still holds: %s', async (_caso, falha) => {
    await abrir({ ...NOVO, ...SALVA, skuIncerto: 'SKU-A' });
    fireEvent.click(caixa(PROCUREI));
    await clicarEnviar(falha);
    expect(caixa(PROCUREI).checked).toBe(true);
  });

  it('refused for two reasons: both are listed', async () => {
    await abrir(SALVA);
    await clicarEnviar(
      recusa({ fichaEm: 1_500, recusas: recusas('Falta o peso.', 'Falta a marca.') }),
    );
    expect(resultado().textContent).toBe('Frase da recusa.Falta o peso.Falta a marca.');
  });

  it('a description of only spaces is saved as none: what is left is no conflict', async () => {
    await abrir(SALVA);
    digitar('   ');
    const semTexto = { ...FICHA, descricao: null };
    anuncio.mockResolvedValue(cartao({ ...SALVA, ficha: semTexto, fichaEm: 1_500 }));
    await clicarEnviar(recusa({ fichaEm: 1_500 }));
    expect(descricao().value).toBe('');
    expect(screen.queryByText('A ficha guardada mudou')).toBeNull();
  });

  it.each<[string, RespostaPublicarLi | Error]>([
    ['it started', iniciado()],
    ['refused and saved', recusa({ fichaEm: 1_500 })],
  ])(
    'the read fails: the stored card is the one that WENT, not the typed one: %s',
    async (_c, r) => {
      await abrir(SALVA);
      digitar('   ');
      cairLeitura();
      await clicarEnviar(r);
      expect(corpoEnviado()?.ficha.descricao).toBeNull();
      expect(descricao().value).toBe('');
    },
  );

  it.each<[string, Error]>([
    ['refused before the save', recusa()],
    ['the stored card had changed', fichaVelha()],
    ['not a body the contract takes', corpoRuim],
  ])(
    'somebody who hides the product does not have it shown by the next try: %s',
    async (_c, falha) => {
      await abrir({ ...SALVA, primeiraTerminada: false });
      fireEvent.click(caixa(MOSTRAR));
      await clicarEnviar(falha);
      expect(caixa(MOSTRAR).checked).toBe(false);
    },
  );

  it.each<[string, Error, string]>([
    ['refused before the save', recusa(), 'Frase da recusa.'],
    ['another job runs', recusa({}, CODIGO_ERRO_LI.anuncioEmAndamento, 409), 'Frase da recusa.'],
    [
      'no session',
      new FirebaseError('auth/network-request-failed', 'x'),
      'Não foi possível confirmar sua sessão para falar com o backend da Loja Integrada. ' +
        'Recarregue a página e entre de novo.',
    ],
    [
      'a value the shared contract refuses',
      corpoRuim,
      'Um dos campos não é aceito. Nada foi enviado.',
    ],
  ])('%s: its sentence, and the typed text stays typed', async (_caso, falha, texto) => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await clicarEnviar(falha);
    expect(resultado().textContent).toBe(texto);
    expect(corDoResultado()).toContain('red');
    expect(descricao().value).toBe('Outro texto.');
    expect(screen.getByText(NAO_ENVIADAS)).toBeDefined();
    expect(anuncio).toHaveBeenCalledTimes(2);
  });

  it('saved and not started: the card’s own end is that sentence, and it is told once', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    anuncio.mockResolvedValue(
      cartao({
        ...SALVA,
        ficha: { ...FICHA, descricao: 'Outro texto.' },
        fichaEm: 1_500,
        fichaEnviadaEm: 1_500,
        estado: erro,
        acao: enviar,
        codigo: 'c',
        codigoDe: enviar,
        mensagem: 'Frase da recusa.',
        problemas: [
          { produtoId: null, codigo: 'c', mensagem: 'Frase da recusa.' },
          { produtoId: null, codigo: 'c', mensagem: 'Outro problema.' },
        ],
      }),
    );
    await clicarEnviar(recusa({ fichaEm: 1_500 }, CODIGO_ERRO_LI.anuncioNaoIniciado, 503));
    expect(screen.getAllByText('Frase da recusa.')).toHaveLength(1);
    expect(resultado().textContent).toBe('Frase da recusa.');
    expect(quadroDe('Outro problema.')?.textContent).toBe('Outro problema.');
    expect(temBotao(DESFAZER)).toBe(false);
    // Without the line of the click the card says it again.
    await atualizar(
      cartao({
        ...SALVA,
        estado: erro,
        acao: enviar,
        codigoDe: enviar,
        mensagem: 'Frase da recusa.',
      }),
    );
    expect(resultado().textContent).toBe('');
    expect(screen.getAllByText('Frase da recusa.')).toHaveLength(1);
  });

  it.each<[string, RespostaPublicarLi | Error]>([
    ['it started', iniciado()],
    ['refused and saved', recusa({ fichaEm: 1_500 })],
    ['refused before the save', recusa()],
    ['the stored card had changed', fichaVelha()],
    ['no answer', new LojaIntegradaClientNetworkError()],
    ['not a body the contract takes', corpoRuim],
  ])('«Permitir baixar preços» was said for one click, %s', async (_caso, resposta) => {
    await abrir(SALVA);
    fireEvent.click(caixa(BAIXAR));
    await clicarEnviar(resposta);
    expect(corpoEnviado()?.opcoes.baixarPreco).toBe(true);
    expect(caixa(BAIXAR).checked).toBe(false);
    await clicarEnviar(recusa());
    expect(corpoEnviado()?.opcoes.baixarPreco).toBe(false);
  });

  it('a refused Pausar takes it away too', async () => {
    await abrir(SALVA);
    fireEvent.click(caixa(BAIXAR));
    mudarStatusAnuncio.mockResolvedValue(linha({ resultado: RESULTADO_ENVIO_PRECO_LI.falha }));
    fireEvent.click((await pedirPausa()).confirmar);
    await waitFor(() => expect(resultado().textContent).toBe('Frase da linha.'));
    await waitFor(() => expect(caixa(BAIXAR).checked).toBe(false));
  });

  it('no answer: a doubt, the typed text stays, and the word about a SKU does not', async () => {
    const incerto = { ...NOVO, ...SALVA, skuIncerto: 'SKU-A' };
    await abrir(incerto);
    digitar('Outro texto.');
    fireEvent.click(caixa(PROCUREI));
    fireEvent.click(caixa(MOSTRAR));
    await clicarEnviar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toBe(DUVIDA);
    expect(corDoResultado()).toContain('orange');
    expect(anuncio).toHaveBeenCalledTimes(2);
    expect(descricao().value).toBe('Outro texto.');
    // It may have created the product: that word was about the send before it.
    expect([MOSTRAR, PROCUREI].map((nome) => caixa(nome).checked)).toEqual([false, false]);
    await atualizar(cartao(incerto));
    expect(resultado().textContent).toBe('');
  });

  it('no answer, and the read shows the job: no doubt, and nothing left to send', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    anuncio.mockResolvedValue(
      cartao({
        ...rodando(enviar),
        ficha: { ...FICHA, descricao: 'Outro texto.' },
        fichaEm: 2_000,
        fichaEnviadaEm: 2_000,
        atualizadoEm: 2_000,
      }),
    );
    await clicarEnviar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toBe('');
    expect(situacao().textContent).toContain('Enviando');
    expect(ficha().firstElementChild?.textContent).toBe('Ficha nesta loja');
  });

  it('no answer, and the read shows a save with no job: that is what is said', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    const salva = { ...FICHA, descricao: 'Outro texto.' };
    anuncio.mockResolvedValue(cartao({ ...SALVA, ficha: salva, fichaEm: 1_500 }));
    await clicarEnviar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toBe(
      'A resposta se perdeu. A ficha foi guardada, mas o envio não começou: clique em Enviar de ' +
        'novo para ver o motivo.',
    );
  });

  it('no answer, and the read shows a save of what WENT: the same, whatever was typed', async () => {
    await abrir(SALVA);
    digitar('   ');
    const salva = { ...FICHA, descricao: null };
    anuncio.mockResolvedValue(cartao({ ...SALVA, ficha: salva, fichaEm: 1_500 }));
    await clicarEnviar(new LojaIntegradaClientNetworkError());
    expect(resultado().textContent).toContain('A ficha foi guardada, mas o envio não começou');
  });

  it('a doubt is gone once a poll shows the send', async () => {
    vi.useFakeTimers();
    const passar = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    anuncio.mockResolvedValue(cartao({ ...SALVA }));
    montar();
    await passar(5);
    publicarAnuncio.mockRejectedValue(new LojaIntegradaClientNetworkError());
    // Somebody's Pausar runs by then: it says nothing of the send, and it keeps the card polled.
    anuncio.mockResolvedValue(cartao({ ...SALVA, ...rodando(pausar), atualizadoEm: 1_500 }));
    fireEvent.click(botao('Enviar'));
    await passar(5);
    expect(situacao().textContent).toContain('Pausando');
    expect(resultado().textContent).toBe(DUVIDA);
    anuncio.mockResolvedValue(cartao({ ...SALVA, ...rodando(enviar), atualizadoEm: 2_000 }));
    await passar(INTERVALO_CARTAO_LI_MS);
    await passar(5);
    expect(situacao().textContent).toContain('Enviando');
    expect(resultado().textContent).toBe('');
  });

  it('a bug of ours is no doubt about the store: it escapes, and the buttons come back', async () => {
    const escapou = vi.fn();
    process.on('unhandledRejection', escapou);
    try {
      await abrir(SALVA);
      digitar('Outro texto.');
      fireEvent.click(caixa(BAIXAR));
      await clicarEnviar(new RangeError('bug'));
      await waitFor(() =>
        expect(escapou).toHaveBeenCalledWith(expect.any(RangeError), expect.anything()),
      );
      expect(resultado().textContent).toBe('');
      expect(descricao().value).toBe('Outro texto.');
      expect(caixa(BAIXAR).checked).toBe(false);
    } finally {
      process.off('unhandledRejection', escapou);
    }
  });
});

describe('the stored card changed under what was typed', () => {
  const CONFLITO = 'A ficha guardada mudou';
  const FICAR = 'Ficar com o que eu digitei';
  const USAR = 'Usar a ficha guardada';
  /** Another person's save: the brand, the description and the highlight. */
  const DELES: FichaAnuncioLi = {
    ...FICHA,
    marca: 7,
    destaque: true,
    descricao: 'Texto de outra pessoa.',
  };
  const MUDOU = { ...SALVA, ficha: DELES, fichaEm: 1_500 };
  const quadro = () => screen.queryByText(CONFLITO)?.closest('[role="alert"]') ?? null;
  const VELHA = /Recarregue a página/;

  it('an Enviar over it: nothing goes, nothing is lost, and the box names what changed', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    anuncio.mockResolvedValue(cartao(MUDOU));
    await clicarEnviar(fichaVelha());
    expect(resultado().textContent).toBe('Nada foi enviado: escolha acima qual ficha vale.');
    expect(corDoResultado()).toContain('orange');
    expect(screen.queryByText(VELHA)).toBeNull();
    expect(descricao().value).toBe('Outro texto.');
    expect(quadro()?.textContent).toBe(
      `${CONFLITO}Mudou na ficha guardada: Marca, Destaque, Descrição. O que você digitou continua ` +
        `abaixo.${FICAR}${USAR}«Ficar com o que eu digitei» mantém os campos que você mudou e ` +
        'pega os outros da ficha guardada.',
    );
    expect(razaoDe('Enviar')).toBe('Enviar: Escolha acima qual ficha vale.');
    expect(TRES.map(desligado)).toEqual([true, false, false]);
  });

  it('«Ficar com o que eu digitei»: my field, their other ones, over their stamp', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    anuncio.mockResolvedValue(cartao(MUDOU));
    await clicarEnviar(fichaVelha());
    fireEvent.click(botao(FICAR));
    expect(quadro()).toBeNull();
    expect(document.activeElement).toBe(descricao());
    expect(descricao().value).toBe('Outro texto.');
    expect(caixa(DESTAQUE).checked).toBe(true);
    // The line follows: there is nothing above to choose any more.
    expect(resultado().textContent).toBe(
      'Nada foi enviado: a ficha guardada tinha mudado. Confira e clique em Enviar de novo.',
    );
    await clicarEnviar(iniciado());
    expect(corpoEnviado()?.ficha).toEqual({ ...DELES, descricao: 'Outro texto.' });
    expect(corpoEnviado()?.fichaVistaEm).toBe(1_500);
  });

  it('«Usar a ficha guardada»: theirs, and nothing typed is left', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    // No click is needed: a read brings it.
    await atualizar(cartao(MUDOU));
    fireEvent.click(botao(USAR));
    expect(quadro()).toBeNull();
    expect(document.activeElement).toBe(descricao());
    expect(descricao().value).toBe('Texto de outra pessoa.');
    expect(temBotao(DESFAZER)).toBe(false);
    expect(desligado('Enviar')).toBe(false);
  });

  it('the two values nobody types here are the stored ones, also under a conflict', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await atualizar(cartao({ ...MUDOU, ficha: { ...DELES, categorias: [3, 4] } }));
    expect(quadro()).not.toBeNull();
    expect(within(ficha()).getByText('Categoria guardada: 3 > 4')).toBeDefined();
    expect(within(ficha()).getByText('Marca guardada: 7')).toBeDefined();
  });

  it.each([FICAR, USAR])('while a job runs the choice can be made: %s', async (nome) => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await atualizar(cartao({ ...MUDOU, ...rodando(pausar) }));
    expect(quadro()).not.toBeNull();
    expect(desligado(nome)).toBe(false);
    fireEvent.click(botao(nome));
    expect(quadro()).toBeNull();
  });

  it('nothing typed: the card on screen is theirs, and the person looks at it first', async () => {
    await abrir(SALVA);
    anuncio.mockResolvedValue(cartao(MUDOU));
    await clicarEnviar(fichaVelha());
    expect(quadro()).toBeNull();
    expect(resultado().textContent).toBe(
      'Nada foi enviado: a ficha guardada tinha mudado. Confira e clique em Enviar de novo.',
    );
    expect(descricao().value).toBe('Texto de outra pessoa.');
  });

  it('the read after it fails: said, the text stays, and a good read brings the choice', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    cairLeitura();
    await clicarEnviar(fichaVelha(null));
    expect(resultado().textContent).toBe(
      'Nada foi enviado: a ficha guardada mudou, e não foi possível ler a nova. Clique em ' +
        'Atualizar: nada do que você digitou se perde.',
    );
    expect(screen.queryByText(VELHA)).toBeNull();
    expect(descricao().value).toBe('Outro texto.');
    expect(ficha().firstElementChild?.textContent).toContain(NAO_ENVIADAS);
    await atualizar(cartao(MUDOU));
    expect(resultado().textContent).toBe('');
    expect(quadro()).not.toBeNull();
  });

  it('the choice is on screen: an Atualizar that fails after it does not deny it was read', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    anuncio.mockResolvedValue(cartao(MUDOU));
    await clicarEnviar(fichaVelha());
    cairLeitura();
    fireEvent.click(botao('Atualizar'));
    expect(await screen.findByText(VELHOS)).toBeDefined();
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(quadro()).not.toBeNull();
    expect(resultado().textContent).toBe('Nada foi enviado: escolha acima qual ficha vale.');
  });

  it('NEAR-MISS: only the stamp moved: no choice to make, and the send goes with the new one', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await atualizar(cartao({ ...SALVA, fichaEm: 1_500 }));
    expect(quadro()).toBeNull();
    await clicarEnviar(iniciado());
    expect(corpoEnviado()?.fichaVistaEm).toBe(1_500);
  });

  it('while another click of this card is under way, the choice waits for it', async () => {
    await abrir(SALVA);
    digitar('Outro texto.');
    await atualizar(cartao(MUDOU));
    expect([FICAR, USAR, DESFAZER].map(desligado)).toEqual([false, false, false]);
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    fireEvent.click(botao('Reativar'));
    expect([FICAR, USAR, DESFAZER].map(desligado)).toEqual([true, true, true]);
  });
});
