import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  ESTADO_TURNO_IA,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  integracaoSchema,
  MOTIVO_TRANSFERENCIA_IA,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  type AnaliseDeChats,
  type ItemRevisaoIa,
  type TestarIaResposta,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { WhatsappClientHttpError } from '@/lib/whatsapp/client';

const h = vi.hoisted(() => ({
  config: undefined as Record<string, unknown> | undefined,
  versoes: [] as Record<string, unknown>[],
  conta: {} as Record<string, unknown>,
  fretes: [] as { id: string; data: Record<string, unknown> }[],
  podeEditar: true,
  salvar: vi.fn(),
  publicar: vi.fn(),
  testar: vi.fn(),
  revisao: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('firebase/firestore', async (importActual) => ({
  ...(await importActual<typeof import('firebase/firestore')>()),
  getDoc: async () => ({ data: () => h.config }),
  getDocs: async () => ({ docs: h.versoes.map((v) => ({ data: () => v })) }),
}));
vi.mock('@delfrance/data', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data')>()),
  buildQuery: () => ({}),
}));
vi.mock('@/lib/data/configAtendimentoIaCollection', () => ({
  configAtendimentoIaCollection: { docRef: () => ({}) },
  versaoPromptIaCollection: { ref: () => ({}) },
}));
vi.mock('@/lib/data/useIntegracoes', () => ({
  useIntegracoes: () => ({ status: 'success', rows: [{ id: 'c1', data: h.conta }], query: {} }),
}));
vi.mock('@/lib/data/useIntFreteAtivos', () => ({
  useIntFreteAtivos: () => ({ isSuccess: true, isError: false, data: h.fretes }),
}));
vi.mock('@/components/UsuarioNome', () => ({
  useUsuarioNomes: () => ({}),
  UsuarioNome: ({ outerRef }: { outerRef: string }) => outerRef,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: h.podeEditar }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notify } }));
vi.mock('@/lib/whatsapp/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/whatsapp/client')>()),
  useWhatsappClient: () => client,
}));
const client = {
  iaModelos: async () => ({
    modelos: [{ id: 'gemini-3.6-flash', label: 'Flash' }],
    fonte: 'live',
    efetivo: { modelo: 'm', substituido: false, origem: 'padrao', padrao: 'm' },
  }),
  iaSalvar: h.salvar,
  iaPublicar: h.publicar,
  iaTestar: h.testar,
  iaRevisao: h.revisao,
};

const { AtendenteIa } = await import('./AtendenteIa');

async function abrir(aba?: string) {
  render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient()}>
        <AtendenteIa />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
  await screen.findByRole('tab', { name: 'Geral' });
  if (aba) fireEvent.click(screen.getByRole('tab', { name: new RegExp(aba) }));
}
const botao = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const versao = (numero: number, atendimento: string) => ({
  numero,
  prompt: { ...PROMPT_PADRAO_ATENDIMENTO_IA, atendimento },
  publicadoEm: 1_800_000_000_000,
  publicadoPor: 'u1',
  nota: null,
  restauradaDe: null,
});

beforeEach(() => {
  h.config = undefined;
  h.versoes = [];
  h.conta = integracaoSchema.parse({ nome: 'Loja', tipo: INTEGRACAO_TIPO.whatsapp });
  h.podeEditar = true;
  h.fretes = [];
  h.salvar.mockReset().mockResolvedValue({});
  h.publicar.mockReset().mockResolvedValue({ numero: 1 });
  h.notify.mockReset();
  h.testar.mockReset();
  h.revisao.mockReset();
});

it('starts off, and saves over the revision the edit began with', async () => {
  h.config = { revisao: 3 };
  await abrir();
  const chave = screen.getByRole<HTMLInputElement>('switch', { name: /Atendente ligado/ });
  expect(chave.checked).toBe(false);
  expect(botao('Salvar').disabled).toBe(true);
  // Someone else saves while this person edits: the old revision must go, to be refused.
  fireEvent.click(chave);
  h.config = { revisao: 4 };
  fireEvent.click(botao('Salvar'));
  await waitFor(() =>
    expect(h.salvar).toHaveBeenCalledWith({
      revisao: 3,
      config: expect.objectContaining({ ativo: true, rascunho: null }) as unknown,
    }),
  );
});

it('keeps the edit when it lost to another person', async () => {
  h.salvar.mockRejectedValue(new WhatsappClientHttpError('x', 409, 'IA_CONFIG_CONFLITO'));
  await abrir();
  fireEvent.click(screen.getByRole('switch', { name: /Atendente ligado/ }));
  fireEvent.click(botao('Salvar'));
  await waitFor(() =>
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Configuração alterada' }),
    ),
  );
  expect(screen.getByRole<HTMLInputElement>('switch', { name: /Atendente/ }).checked).toBe(true);
  fireEvent.click(botao('Descartar alterações'));
  expect(screen.getByRole<HTMLInputElement>('switch', { name: /Atendente/ }).checked).toBe(false);
});

it('lets the team choose the freight the AI may quote', async () => {
  const frete = (id: string, tipo: string, extra = {}) => ({
    id,
    data: { nome: `Frete ${id}`, tipo, ativo: true, faixaCep: null, ...extra },
  });
  h.fretes = [
    frete('me', INTEGRACAO_FRETE.melhorEnvios),
    frete('loja', INTEGRACAO_FRETE.retiradaNaLoja),
    frete('fob', INTEGRACAO_FRETE.fob),
  ];
  h.config = { integracoesFrete: ['sumiu'] };
  await abrir();
  // The chosen one, and its option in the list.
  expect(screen.getAllByText('Integração inativa ou removida')).toHaveLength(2);
  fireEvent.click(screen.getByRole('combobox', { name: 'Fretes que a IA pode informar' }));
  const semOrigem = await screen.findByRole('option', {
    name: 'Frete me (sem endereço de origem)',
    hidden: true,
  });
  expect(semOrigem.getAttribute('data-combobox-disabled')).toBe('true');
  expect(screen.queryByRole('option', { name: /Frete fob/, hidden: true })).toBeNull();
  fireEvent.click(screen.getByRole('option', { name: /Frete loja/, hidden: true }));
  fireEvent.click(botao('Salvar'));
  await waitFor(() =>
    expect(h.salvar).toHaveBeenCalledWith({
      revisao: 0,
      config: expect.objectContaining({ integracoesFrete: ['sumiu', 'loja'] }) as unknown,
    }),
  );
});

it('says where to register a freight when there is none', async () => {
  await abrir();
  // Pages that exist: "/logistica" alone does not.
  for (const [nome, href] of [
    ['Melhor Envio', '/logistica/melhor-envios'],
    ['Motoboy', '/logistica/motoboy'],
    ['Retirada', '/logistica/retirada'],
  ])
    expect(screen.getByRole('link', { name: nome }).getAttribute('href')).toBe(href);
});

it('says what an account still needs, and offers only the modes that work', async () => {
  await abrir();
  expect(screen.getByText('sem lista de preços')).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'Modo' }));
  const automatica = await screen.findByRole('option', { name: /Automática/, hidden: true });
  expect(automatica.textContent).toContain('(em breve)');
  expect(automatica.getAttribute('data-combobox-disabled')).toBe('true');
  expect(screen.getByRole('option', { name: 'Sugestão', hidden: true })).toBeTruthy();
});

it('turns an edit into a draft, and publishes only what was saved', async () => {
  await abrir('Instruções');
  const caixa = await screen.findByLabelText<HTMLTextAreaElement>('Como atender');
  expect(caixa.value).toBe(PROMPT_PADRAO_ATENDIMENTO_IA.atendimento);
  fireEvent.change(caixa, { target: { value: 'novo' } });
  expect(botao('Publicar').disabled).toBe(true);
  h.config = { revisao: 1, rascunho: { ...PROMPT_PADRAO_ATENDIMENTO_IA, atendimento: 'novo' } };
  fireEvent.click(botao('Salvar'));
  await waitFor(() => expect(botao('Publicar').disabled).toBe(false));

  fireEvent.click(botao('Publicar'));
  const janela = await screen.findByRole('dialog');
  fireEvent.change(within(janela).getByLabelText('O que mudou?'), { target: { value: 'tom' } });
  fireEvent.click(within(janela).getByRole('button', { name: 'Publicar' }));
  await waitFor(() => expect(h.publicar).toHaveBeenCalledWith({ revisao: 1, nota: 'tom' }));
});

it('compares an older version with the one in use before restoring it', async () => {
  h.config = { revisao: 6, versaoPublicada: 2 };
  h.versoes = [versao(2, 'texto novo'), versao(1, 'texto antigo')];
  await abrir('Instruções');
  const [primeira] = await screen.findAllByRole('button', { name: 'Comparar' });
  fireEvent.click(primeira!);
  const janela = await screen.findByRole('dialog');
  expect(within(janela).getByText('texto antigo')).toBeTruthy();
  expect(within(janela).getByText('texto novo')).toBeTruthy();
  // Only what differs is shown.
  expect(within(janela).queryByText('Identidade e tom')).toBeNull();
  fireEvent.click(within(janela).getByRole('button', { name: 'Restaurar Versão 1' }));
  await waitFor(() =>
    expect(h.publicar).toHaveBeenCalledWith({ revisao: 6, nota: '', restaurar: 1 }),
  );
});

it('does not save a policy without a subject', async () => {
  await abrir('Políticas');
  fireEvent.click(botao('Outro assunto'));
  expect(botao('Salvar').disabled).toBe(true);
  // Said on every tab, because Salvar is on every tab.
  fireEvent.click(screen.getByRole('tab', { name: 'Geral' }));
  expect(screen.getByText(/Há uma política sem assunto/)).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Políticas' }));
  fireEvent.change(screen.getByLabelText('Assunto'), { target: { value: 'Brindes' } });
  expect(botao('Salvar').disabled).toBe(false);
});

it.each([
  ['Respostas por hora', '20'],
  ['Gasto por dia (US$)', '5'],
])('never leaves "%s" blank over a number', async (rotulo, valor) => {
  await abrir('Limites');
  const campo = screen.getByLabelText<HTMLInputElement>(rotulo);
  fireEvent.focus(campo);
  fireEvent.change(campo, { target: { value: '' } });
  expect(campo.value).toBe('');
  fireEvent.blur(campo);
  await waitFor(() => expect(campo.value).toBe(valor));
  expect(botao('Salvar').disabled).toBe(true);
});

it('is read-only without the permission', async () => {
  h.podeEditar = false;
  await abrir('Limites');
  expect(screen.getByText('Somente leitura')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Respostas por hora').disabled).toBe(true);
});

it('warns that a broken document keeps the AI off', async () => {
  h.config = { ativo: true, temperatura: 'quente' };
  await abrir();
  expect(screen.getByText('Há um erro nas configurações salvas')).toBeTruthy();
  // Agreeing with the values shown is enough to repair it.
  fireEvent.click(botao('Salvar'));
  await waitFor(() =>
    expect(h.salvar).toHaveBeenCalledWith({
      revisao: 0,
      config: expect.objectContaining({ ativo: true, temperatura: 0.3 }) as unknown,
    }),
  );
});

const saida = (extra: Partial<TestarIaResposta> = {}): TestarIaResposta => ({
  resposta: 'Temos sim!',
  imagemUrl: null,
  transferencia: null,
  recusadas: [],
  ferramentas: [],
  modelo: 'm',
  uso: { chamadas: 1, tokensEntrada: 100, tokensCache: 0, tokensSaida: 10 },
  custoUsd: 0.0012,
  duracaoMs: 1500,
  cliente: { confirmado: false, falhas: 0 },
  ...extra,
});
async function perguntar(texto: string) {
  const caixa = screen.getByLabelText<HTMLTextAreaElement>('Mensagem do cliente');
  fireEvent.change(caixa, { target: { value: texto } });
  await waitFor(() => expect(botao('Enviar').disabled).toBe(false));
  fireEvent.click(botao('Enviar'));
}

it('tests what is on the page, saved or not, and carries the chat along', async () => {
  h.config = {
    politicas: [{ id: 'p', titulo: 'Troca', texto: 'Em 7 dias.', ativa: true }],
    limites: { palavrasParaHumano: ['atacado'] },
    modelo: 'gemini-3.6-flash',
  };
  h.testar.mockResolvedValue(saida({ cliente: { confirmado: false, falhas: 1 } }));
  await abrir('Instruções');
  fireEvent.change(await screen.findByLabelText('Como atender'), { target: { value: 'novo' } });
  fireEvent.click(screen.getByRole('tab', { name: 'Testar' }));
  await perguntar(' tem camiseta? ');
  await screen.findByText('Temos sim!');
  expect(h.testar).toHaveBeenLastCalledWith(
    expect.objectContaining({
      contaId: 'c1',
      config: expect.objectContaining({
        politicas: [expect.objectContaining({ titulo: 'Troca' })],
        limites: expect.objectContaining({ palavrasParaHumano: ['atacado'] }) as unknown,
        modelo: 'gemini-3.6-flash',
      }) as unknown,
      prompt: expect.objectContaining({ atendimento: 'novo' }) as unknown,
      mensagens: [{ de: 'cliente', texto: 'tem camiseta?' }],
      cliente: undefined,
    }),
  );
  // Another tab and back: the chat is still there.
  fireEvent.click(screen.getByRole('tab', { name: 'Limites' }));
  fireEvent.click(screen.getByRole('tab', { name: 'Testar' }));
  await perguntar('e azul?');
  await waitFor(() => expect(h.testar).toHaveBeenCalledTimes(2));
  expect(h.testar).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mensagens: [
        { de: 'cliente', texto: 'tem camiseta?' },
        { de: 'loja', texto: 'Temos sim!' },
        { de: 'cliente', texto: 'e azul?' },
      ],
      cliente: { confirmado: false, falhas: 1 },
    }),
  );
  expect(h.salvar).not.toHaveBeenCalled();
});

it('ends the test when a person would take over, and keeps the text of a failed one', async () => {
  h.testar.mockRejectedValueOnce(new WhatsappClientHttpError('O Google não respondeu', 503, null));
  await abrir('Testar');
  await perguntar('quero falar com alguém');
  await waitFor(() =>
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'O Google não respondeu' }),
    ),
  );
  const caixa = screen.getByLabelText<HTMLTextAreaElement>('Mensagem do cliente');
  expect(caixa.value).toBe('quero falar com alguém');
  h.testar.mockResolvedValue(
    saida({
      resposta: null,
      transferencia: { motivo: 'pediuPessoa', resumo: null, detalhe: null },
    }),
  );
  fireEvent.click(botao('Enviar'));
  await screen.findByText('Motivo: Pediu para falar com uma pessoa');
  expect(caixa.disabled).toBe(true);
  fireEvent.click(botao('Nova conversa'));
  expect(caixa.disabled).toBe(false);
});

const secao = (...grupos: { nome: string; descricao: string }[]) => ({
  grupos: grupos.map((g) => ({ ...g, pessoas: 9, pessoasRecentes: 3 })),
  frases: 1,
  total: 1,
  falhou: false,
});
const ANALISE: AnaliseDeChats = {
  versao: 1,
  geradoEm: '2027-01-10T12:00:00Z',
  modelo: 'm',
  sessoes: 1200,
  falhas: 0,
  intencoes: [],
  playbooks: [
    {
      intencao: 'frete',
      gatilho: 'Pergunta do frete',
      coletar: [],
      passos: ['Diga que chega em [PRAZO]'],
      nunca: [],
      transferir: [],
      exemplos: [],
    },
  ],
  playbooksQueFalharam: [],
  perguntas: secao({ nome: 'Tem loja física?', descricao: '' }),
  objecoes: secao(),
  politicas: secao({ nome: 'Trocas', descricao: 'Troca em [PRAZO].' }),
  motivosDevolucao: secao(),
  motivosTransferencia: secao(),
};
function escolherArquivo(conteudo: string) {
  const entrada = document.querySelector('input[type=file]')!;
  const arquivo = new File([conteudo], 'analise.json', { type: 'application/json' });
  // jsdom has no `File.text`.
  Object.defineProperty(arquivo, 'text', { value: async () => conteudo });
  fireEvent.change(entrada, { target: { files: [arquivo] } });
}

it('imports an analysis as a draft nobody can publish while it has blanks', async () => {
  await abrir('Instruções');
  await screen.findByLabelText('Como atender');
  escolherArquivo(JSON.stringify(ANALISE));
  await screen.findByText(/Tem loja física\?/);
  fireEvent.click(botao('Criar rascunho'));
  const caixa = screen.getByLabelText<HTMLTextAreaElement>('Como atender');
  expect(caixa.value).toContain('Assunto: Frete e entrega');
  expect(screen.getByText('Há trechos para preencher')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: 'Políticas' }));
  const ativa = await screen.findByRole<HTMLInputElement>('switch', { name: /Ativa/ });
  expect([ativa.checked, ativa.disabled]).toEqual([false, true]);
  fireEvent.change(screen.getByLabelText('Texto'), { target: { value: 'Troca em 7 dias.' } });
  expect(ativa.disabled).toBe(false);
});

it('does not publish a saved draft with blanks', async () => {
  h.config = { rascunho: { ...PROMPT_PADRAO_ATENDIMENTO_IA, exemplos: 'Em [PRAZO].' } };
  await abrir('Instruções');
  await screen.findByText('Há trechos para preencher');
  expect(botao('Publicar').disabled).toBe(true);
});

it('keeps what is typed while the answer is on its way', async () => {
  let responder: (r: TestarIaResposta) => void = () => {};
  h.testar.mockReturnValue(new Promise<TestarIaResposta>((ok) => (responder = ok)));
  await abrir('Testar');
  await perguntar('oi');
  await waitFor(() => expect(h.testar).toHaveBeenCalled());
  const caixa = screen.getByLabelText<HTMLTextAreaElement>('Mensagem do cliente');
  fireEvent.change(caixa, { target: { value: 'tem na cor azul?' } });
  responder(saida());
  await screen.findByText('Temos sim!');
  expect(caixa.value).toBe('tem na cor azul?');
});

it.each(['{', '{"versao":2}'])('refuses the file %j', async (conteudo) => {
  await abrir('Instruções');
  await screen.findByLabelText('Como atender');
  escolherArquivo(conteudo);
  await waitFor(() =>
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Este arquivo não é uma análise' }),
    ),
  );
});

const item = (turnoId: string, patch: Partial<ItemRevisaoIa>): ItemRevisaoIa => ({
  turnoId,
  conversaId: 'conversa-1',
  nome: 'Maria',
  estado: ESTADO_TURNO_IA.sombra,
  criadoEm: 1_800_000_000_000,
  entrada: 'tem camiseta?',
  resposta: 'Temos a Camiseta Preta.',
  motivo: null,
  ferramentas: [],
  versaoPrompt: 3,
  modelo: 'gemini-3.5-flash-lite',
  custoUsd: 0.0011,
  respostaDaPessoa: [],
  ...patch,
});

it('shows what the AI wrote beside what a person said, page by page', async () => {
  h.revisao
    .mockResolvedValueOnce({
      itens: [item('t1', { respostaDaPessoa: ['temos sim', 'qual tamanho?'] })],
      proximo: '1800000000000',
    })
    .mockResolvedValueOnce({
      itens: [
        item('t2', {
          resposta: null,
          motivo: MOTIVO_TRANSFERENCIA_IA.pediuPessoa,
          estado: ESTADO_TURNO_IA.transferido,
        }),
      ],
      proximo: null,
    });
  await abrir('Conferir');
  expect(await screen.findByText('Temos a Camiseta Preta.')).toBeTruthy();
  expect(screen.getByText('qual tamanho?')).toBeTruthy();
  expect(screen.getByText(/versão 3 das instruções/).textContent).toContain('0,0011');
  expect(screen.getByRole('link', { name: 'Conversa com Maria' }).getAttribute('href')).toBe(
    '/chat/conversa-1',
  );

  fireEvent.click(botao('Carregar mais'));
  expect(await screen.findByText(/Passaria para uma pessoa/)).toBeTruthy();
  expect(screen.getByText('Ninguém respondeu ainda.')).toBeTruthy();
  expect(h.revisao.mock.calls).toEqual([[null], ['1800000000000']]);
  expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
});

it('says why the answers could not be read', async () => {
  h.revisao.mockRejectedValue(new WhatsappClientHttpError('Sem permissão', 403, null));
  await abrir('Conferir');
  expect(await screen.findByText('Sem permissão')).toBeTruthy();
});
