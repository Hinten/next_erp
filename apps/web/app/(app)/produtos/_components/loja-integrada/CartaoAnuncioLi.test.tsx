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

const h = vi.hoisted((): { client: LojaIntegradaClient | null; bits: Set<bigint> } => ({
  client: null,
  bits: new Set(),
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  useLojaIntegradaClient: () => h.client,
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: h.bits.has(bit), loading: false }),
}));

const { enviar, pausar, reativar } = ACAO_ANUNCIO_LI;
const { executando, erro, concluido } = ESTADO_ANUNCIO_LI;
const FILHO_2 = 'prod-filho-2';
const rodando = (acao: string) => ({ emAndamento: true, estado: executando, acao });

const anuncio = vi.fn<LojaIntegradaClient['anuncio']>();
const mudarStatusAnuncio = vi.fn<LojaIntegradaClient['mudarStatusAnuncio']>();
const salvarProduto = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
let qc: QueryClient;

beforeEach(() => {
  h.client = lojaIntegradaClientFalso({ anuncio, mudarStatusAnuncio });
  h.bits = new Set([PERM.integracao.write]);
  anuncio.mockReset();
  mudarStatusAnuncio.mockReset();
  salvarProduto.mockClear();
  qc = new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS });
});
afterEach(() => {
  onlineManager.setOnline(true);
  qc.clear();
  vi.useRealTimers();
  expect(salvarProduto).not.toHaveBeenCalled();
});

function montar() {
  render(
    <MantineTestProvider>
      <QueryClientProvider client={qc}>
        <form onSubmit={salvarProduto}>
          <CartaoAnuncioLi
            contaId="conta-1"
            produtoId={PAI_LI}
            produto={{ nome: 'Camisa Exemplo', sku: 'SKU-A' }}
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
  const TESTE = 'Modo de teste: os botões funcionam, mas nada é gravado na loja.';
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

  it('a link with a problem opens the list by itself, and the person can close it', async () => {
    await abrir({ vinculos: [vinculadoLi(PAI_LI, 500), vinculoComProblemaLi(FILHO_LI)] });
    expect(situacao().textContent).toContain('O vínculo de Camisa Exemplo M tem um problema.');
    expect(linhas()[1]).toEqual(['Camisa Exemplo M', 'SKU-A-M', 'Vínculo com problema']);
    fireEvent.click(botao('Esconder itens'));
    expect(screen.queryByRole('table')).toBeNull();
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
    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(botao('Pausar')));
    expect(mudarStatusAnuncio).not.toHaveBeenCalled();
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
  it('goes at once, with no dialog', async () => {
    await abrir({ pausado: true });
    anuncio.mockResolvedValue(cartao(rodando(reativar)));
    mudarStatusAnuncio.mockResolvedValue(linha());
    fireEvent.click(botao('Reativar'));
    expect(screen.queryByRole('dialog')).toBeNull();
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

    // A good read does not take a refusal away; the next click does.
    fireEvent.click(botao('Atualizar'));
    await waitFor(() => expect(anuncio).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(desligado('Atualizar')).toBe(false));
    expect(resultado().textContent).toBe(texto);
    mudarStatusAnuncio.mockReturnValue(adiada<RespostaAnuncioStatusLi>().promessa);
    fireEvent.click(botao('Reativar'));
    expect(resultado().textContent).toBe('');
  });

  it.each<[string, Resposta]>([
    ['no answer', new LojaIntegradaClientNetworkError()],
    ['a 5xx nobody owns', new LojaIntegradaClientHttpError('Erro interno.', 500, null)],
    ['a row that says so itself', linha({ resultado: falha, motivo: 'sem-confirmacao' })],
    ['a 200 with no row', { ...linha(), listings: [] }],
  ])('%s: a doubt, until the next good read', async (_caso, resposta) => {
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
