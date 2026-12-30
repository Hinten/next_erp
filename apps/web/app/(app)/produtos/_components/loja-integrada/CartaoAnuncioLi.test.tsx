import type { ComponentProps } from 'react';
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
  ESTADO_ANUNCIO_LI,
  type LinhaAnuncioStatusLi,
  mensagemAnuncioLi,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MODO_LI,
  type RespostaAnuncioLi,
  type RespostaAnuncioStatusLi,
  type RespostaDesvincularLi,
  RESULTADO_ENVIO_PRECO_LI,
} from '@delfrance/schemas';

import { INTERVALO_CARTAO_LI_MS } from '@/lib/loja-integrada/anuncio';
import {
  type LojaIntegradaClient,
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
} from '@/lib/loja-integrada/client';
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
}
const h = vi.hoisted(
  (): Dubles => ({
    client: null,
    bits: new Set(),
    lendoBits: false,
    confirmarDesvinculo: () => undefined,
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

const { enviar, pausar, reativar } = ACAO_ANUNCIO_LI;
const { executando, erro, concluido } = ESTADO_ANUNCIO_LI;
const FILHO_2 = 'prod-filho-2';
const rodando = (acao: string) => ({ emAndamento: true, estado: executando, acao });

const anuncio = vi.fn<LojaIntegradaClient['anuncio']>();
const mudarStatusAnuncio = vi.fn<LojaIntegradaClient['mudarStatusAnuncio']>();
const desvincularAnuncio = vi.fn<LojaIntegradaClient['desvincularAnuncio']>();
const salvarProduto = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
let qc: QueryClient;

beforeEach(() => {
  h.client = lojaIntegradaClientFalso({ anuncio, mudarStatusAnuncio, desvincularAnuncio });
  h.bits = new Set([PERM.integracao.write]);
  h.lendoBits = false;
  anuncio.mockReset();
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

function montar(produto = { nome: 'Camisa Exemplo', sku: 'SKU-A' }) {
  render(
    <MantineTestProvider>
      <QueryClientProvider client={qc}>
        <form onSubmit={salvarProduto}>
          <CartaoAnuncioLi
            contaId="conta-1"
            produtoId={PAI_LI}
            produto={produto}
            filhos={[{ id: FILHO_LI, nome: 'Camisa Exemplo M', sku: 'SKU-A-M' }]}
          />
        </form>
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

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
    'O envio de anúncios da Loja Integrada está desligado. Aqui aparecem só os vínculos e a situação.';

  it('open: no banner, both buttons on', async () => {
    await abrir();
    expect(screen.queryByText(TESTE)).toBeNull();
    expect(screen.queryByText(DESLIGADO)).toBeNull();
    expect([desligado('Pausar'), desligado('Reativar')]).toEqual([false, false]);
  });

  it.each([null, 'chave-exemplo'])('in test: said so, with the entry %s', async (chaveCanario) => {
    await abrir({ modo: MODO_LI.dryRun, chaveCanario });
    expect(quadroDe(TESTE)?.textContent).toBe(
      chaveCanario === null
        ? TESTE
        : `${TESTE}Chave deste produto para a lista de liberação: ${chaveCanario}`,
    );
    expect([desligado('Pausar'), desligado('Reativar')]).toEqual([false, false]);
  });

  it('in test: the pause dialog promises no change in the store', async () => {
    await abrir({ modo: MODO_LI.dryRun });
    const { dialogo } = await pedirPausa();
    expect(dialogo.textContent).toBe(
      'Pausar na Loja Integrada?Modo de teste: nada muda na loja.CancelarPausar',
    );
  });

  it.each([MODO_LI.off, 'palavra-nova'])(
    '%s: closed, and the banner is the reason of both buttons',
    async (modo) => {
      await abrir({ modo });
      const faixa = quadroDe(DESLIGADO);
      expect(faixa?.id).toBeTruthy();
      for (const nome of ['Pausar', 'Reativar']) {
        expect(desligado(nome)).toBe(true);
        expect(botao(nome).getAttribute('aria-describedby')).toBe(faixa?.id);
      }
      expect(screen.queryByText(/^Pausar, Reativar:/)).toBeNull();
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
    montar(produto);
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
    const razaoDe = (nome: string) =>
      document.getElementById(botao(nome).getAttribute('aria-describedby') ?? '')?.textContent;
    expect(['Pausar', 'Reativar'].map(razaoDe)).toEqual([
      'Pausar: A pausa já está em andamento.',
      'Reativar: Espere a ação em andamento terminar.',
    ]);
  });

  it('while an Enviar runs a Pausar takes it over, and a Reativar says why it waits', async () => {
    await abrir({ ...rodando(enviar), vinculos: [vinculadoLi(PAI_LI, 500)] });
    expect([desligado('Pausar'), desligado('Reativar')]).toEqual([false, true]);
    expect(botao('Pausar').hasAttribute('aria-describedby')).toBe(false);
    expect(botao('Reativar').getAttribute('aria-describedby')).toBe(
      screen.getByText('Reativar: Espere a ação em andamento terminar.').id,
    );
  });

  it('without the write permission: no button, no reason, and what is missing', async () => {
    h.bits = new Set([PERM.produto.delete]);
    await abrir({ vinculos: [vinculoComProblemaLi(PAI_LI)] });
    expect([temBotao('Pausar'), temBotao('Reativar')]).toEqual([false, false]);
    expect(screen.queryByText(/Desvincule o produto inteiro antes/)).toBeNull();
    expect(
      screen.getByText('Pausar e Reativar precisam da permissão de escrita de Integrações.'),
    ).toBeDefined();
  });

  it('while the permissions are read, nothing is said to be missing', async () => {
    h.bits = new Set();
    h.lendoBits = true;
    await abrir();
    expect([temBotao('Pausar'), temBotao('Reativar')]).toEqual([false, false]);
    expect(screen.queryByText(/precisam da permissão/)).toBeNull();
  });

  it('nothing to pause nor to bring back: no button, and no permission is asked for', async () => {
    h.bits = new Set();
    await abrir({ vinculos: [semVinculoLi(PAI_LI)] });
    expect([temBotao('Pausar'), temBotao('Reativar')]).toEqual([false, false]);
    expect(screen.queryByText(/precisam da permissão/)).toBeNull();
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
      'a 5xx whose code leaves room for a job',
      new LojaIntegradaClientHttpError('Frase.', 503, CODIGO_ERRO_LI.anuncioNaoIniciado),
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
      'Reativar, Desvincular produto: Espere a ação em andamento terminar.',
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
