import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  conversaSchema,
  ESTADO_CONVERSA,
  MODO_ATENDIMENTO_IA,
  MOTIVO_TRANSFERENCIA_IA,
  ORIGEM_CONVERSA,
  STATUS_SESSAO_IA,
  turnoIaSchema,
  type Conversa,
  type TurnoIa,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  linhas: [] as { id: string; path: string; data: unknown }[],
  sugestao: vi.fn(),
  entrar: vi.fn(),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'op1', displayName: 'Operador' } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/data/conversaCollection', () => ({ turnoIaCollection: { ref: () => ({}) } }));
vi.mock('@delfrance/data', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data')>()),
  buildQuery: () => ({}),
}));
vi.mock('@delfrance/data/hooks', () => ({
  useSnapshot: () => ({ data: h.linhas, loading: false, error: undefined }),
}));
vi.mock('@/lib/chat/entrarNaConversa', () => ({ entrarNaConversa: h.entrar }));
vi.mock('../_hooks/useArquivo', () => ({
  useArquivo: () => ({ arquivo: undefined, loading: false }),
}));
vi.mock('@/lib/whatsapp/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/whatsapp/client')>()),
  useWhatsappClient: () => ({ iaSugestao: h.sugestao }),
}));

import { WhatsappClientHttpError } from '@/lib/whatsapp/client';
import { SugestaoIa } from './SugestaoIa';

const AGORA = 1_800_000_000_000;
const sessao = {
  sessaoId: 's1',
  status: STATUS_SESSAO_IA.ativa,
  modo: MODO_ATENDIMENTO_IA.sugestao,
  motivo: null,
  resumo: null,
  iniciadoEm: AGORA,
  aguardandoPessoaDesde: AGORA,
} satisfies NonNullable<Conversa['atendimentoIa']>;

const conversa = (
  extra: Partial<Conversa> = {},
  daSessao: Partial<NonNullable<Conversa['atendimentoIa']>> = {},
): Conversa => ({
  ...conversaSchema.parse({
    nome: 'Maria',
    origem: ORIGEM_CONVERSA.whatsapp,
    estadoConversa: ESTADO_CONVERSA.emResposta,
    usuarios: ['op1'],
    integracaoOuterRef: 'documents/integracao/i1',
    data_cadastro: AGORA,
    ultima_modificacao: AGORA,
  }),
  atendimentoIa: { ...sessao, ...daSessao },
  ...extra,
});

const linhaDoTurno = (id: string, turno: Partial<TurnoIa> = {}) => ({
  id,
  path: `chat/c1/turnosIa/${id}`,
  data: {
    ...turnoIaSchema.parse({
      sessaoId: 's1',
      seq: 1,
      estado: 'sugerido',
      modo: MODO_ATENDIMENTO_IA.sugestao,
      modelo: 'm',
      versaoPrompt: 0,
      criadoEm: AGORA,
      resposta: 'Temos sim!',
    }),
    ...turno,
  },
});
/** The result shows what the listeners bring next. */
function abrir(c = conversa(), turno: Partial<TurnoIa> = {}) {
  h.linhas = [linhaDoTurno('t1', turno)];
  const client = new QueryClient();
  const no = (daVez: Conversa) => (
    <QueryClientProvider client={client}>
      <MantineTestProvider>
        <SugestaoIa conversaId="c1" conversa={daVez} />
      </MantineTestProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(no(c));
  return (daVez: Conversa, linhas: typeof h.linhas) => {
    h.linhas = linhas;
    rerender(no(daVez));
  };
}
const cartao = () => screen.queryByRole('region', { name: 'Sugestão da IA' });
const clicar = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const clicarQuandoDer = (name: string) => {
  const botao = screen.getByRole<HTMLButtonElement>('button', { name });
  expect(botao.disabled).toBe(false);
  fireEvent.click(botao);
};

beforeEach(() => {
  vi.clearAllMocks();
  h.sugestao.mockResolvedValue({ ok: true });
  h.entrar.mockResolvedValue(undefined);
});

it('sends the text as the person left it', async () => {
  abrir();
  clicar('Editar');
  fireEvent.change(screen.getByLabelText('Texto da sugestão'), {
    target: { value: 'Temos sim, Maria!' },
  });
  clicar('Enviar');
  await waitFor(() =>
    expect(h.sugestao).toHaveBeenCalledExactlyOnceWith({
      acao: 'enviar',
      conversaId: 'c1',
      turnoId: 't1',
      texto: 'Temos sim, Maria!',
      comImagem: false,
      mesmoAssim: false,
    }),
  );
  expect(h.entrar).not.toHaveBeenCalled();
});

it('enters first when the person is not attending, and does not send when that fails', async () => {
  const { FirebaseError } = await import('firebase/app');
  h.entrar.mockRejectedValueOnce(new FirebaseError('unavailable', 'offline'));
  abrir(conversa({ usuarios: [], estadoConversa: ESTADO_CONVERSA.naoRespondido }));
  clicar('Entrar e enviar');
  expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível entrar');
  expect(h.sugestao).not.toHaveBeenCalled();
  clicar('Entrar e enviar');
  await waitFor(() => expect(h.sugestao).toHaveBeenCalledOnce());
});

it('asks again when the customer wrote after it, and only then sends anyway', async () => {
  h.sugestao.mockRejectedValueOnce(
    new WhatsappClientHttpError('O cliente escreveu depois.', 409, 'IA_SUGESTAO_MENSAGEM_NOVA'),
  );
  abrir();
  clicar('Enviar');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Enviar mesmo assim' })));
  expect(h.sugestao).toHaveBeenLastCalledWith(expect.objectContaining({ mesmoAssim: false }));
  clicar('Enviar mesmo assim');
  await waitFor(() =>
    expect(h.sugestao).toHaveBeenLastCalledWith(expect.objectContaining({ mesmoAssim: true })),
  );
});

it('knows it by the conversa too, before any click', () => {
  const whatsappDestino = (ultimaMensagemEm: number) =>
    ({ ultimaMensagemEm }) as Conversa['whatsappDestino'];
  abrir(conversa({ whatsappDestino: whatsappDestino(AGORA + 1_000) }));
  expect(screen.getByRole('button', { name: 'Enviar mesmo assim' })).toBeTruthy();
});

it('a picture shortens the text, and may be left out', async () => {
  abrir(conversa(), { imagemArquivoId: 'a1', resposta: 'a'.repeat(1_025) });
  const enviar = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Enviar' });
  expect(enviar().disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Enviar a foto junto'));
  expect(enviar().disabled).toBe(false);
  clicar('Enviar');
  await waitFor(() =>
    expect(h.sugestao).toHaveBeenCalledWith(expect.objectContaining({ comImagem: false })),
  );
});

it('discards', async () => {
  abrir(conversa({ usuarios: [] }));
  clicar('Descartar');
  await waitFor(() =>
    expect(h.sugestao).toHaveBeenCalledWith({
      acao: 'descartar',
      conversaId: 'c1',
      turnoId: 't1',
    }),
  );
  expect(h.entrar).not.toHaveBeenCalled();
});

it.each<[string, Conversa, Partial<TurnoIa>]>([
  ['in shadow mode', conversa({}, { modo: MODO_ATENDIMENTO_IA.sombra }), {}],
  ['without a session', conversa({ atendimentoIa: null }), {}],
  ['for the suggestion of an older session', conversa(), { sessaoId: 's0' }],
  [
    'once the conversa is finished',
    conversa({ estadoConversa: ESTADO_CONVERSA.atendimentoFinalizado }),
    {},
  ],
])('shows nothing %s', (_, c, turno) => {
  abrir(c, turno);
  expect(cartao()).toBeNull();
});

const caixa = () => screen.getByLabelText<HTMLTextAreaElement>('Texto da sugestão');
const escrever = (value: string) => fireEvent.change(caixa(), { target: { value } });

it('a new suggestion never takes the text away from who is writing', async () => {
  const chega = abrir(conversa(), { imagemArquivoId: 'a1' });
  clicar('Editar');
  escrever('Temos, Maria');
  const antes = caixa();
  const t2 = linhaDoTurno('t2', { seq: 2, resposta: 'Também temos calça.', imagemArquivoId: 'a2' });
  chega(conversa(), [t2]);
  // The very same box, or the cursor would jump out of it.
  expect(caixa()).toBe(antes);
  expect(caixa().value).toBe('Temos, Maria');
  expect(caixa().disabled).toBe(false);
  escrever('Temos, Maria! E calça.');
  await waitFor(() => clicarQuandoDer('Enviar'), { timeout: 3_000 });
  await waitFor(() =>
    expect(h.sugestao).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        turnoId: 't2',
        texto: 'Temos, Maria! E calça.',
        comImagem: false,
      }),
    ),
  );
  // It left. The next one starts clean.
  chega(conversa(), [linhaDoTurno('t3', { resposta: 'De nada!' })]);
  expect(screen.queryByLabelText('Texto da sugestão')).toBeNull();
  expect(screen.getByText('De nada!')).toBeTruthy();
});

it('shows the new one when asked', async () => {
  const chega = abrir();
  clicar('Editar');
  escrever('Temos, Maria');
  chega(conversa(), [linhaDoTurno('t2', { resposta: 'Também temos calça.' })]);
  await waitFor(() => clicarQuandoDer('Ver a nova'), { timeout: 3_000 });
  expect(await screen.findByText('Também temos calça.')).toBeTruthy();
  expect(screen.queryByLabelText('Texto da sugestão')).toBeNull();
});

it('a click meant for the last suggestion does not send the one that replaced it', async () => {
  const chega = abrir();
  chega(conversa(), [linhaDoTurno('t2', { resposta: 'Também temos calça.' })]);
  clicar('Enviar');
  clicar('Descartar');
  expect(h.sugestao).not.toHaveBeenCalled();
  await waitFor(() => clicarQuandoDer('Enviar'), { timeout: 3_000 });
  await waitFor(() => expect(h.sugestao).toHaveBeenCalledOnce());
});

it('a hand-over leaves the unsent text on the screen, and only that', () => {
  const chega = abrir();
  clicar('Editar');
  escrever('Temos, Maria');
  const passada = conversa(
    {},
    {
      status: STATUS_SESSAO_IA.aguardandoHumano,
      motivo: MOTIVO_TRANSFERENCIA_IA.pediuPessoa,
    },
  );
  chega(passada, []);
  expect(screen.getByText(/não foi enviado: Temos, Maria/)).toBeTruthy();
  chega({ ...passada, atendimentoIa: { ...passada.atendimentoIa!, sessaoId: 's2' } }, []);
  expect(screen.queryByText(/não foi enviado/)).toBeNull();
});

it('"Editar" puts the cursor in the text', () => {
  abrir();
  clicar('Editar');
  expect(document.activeElement).toBe(caixa());
});

it('says why the AI stopped, until a person answers', () => {
  const parada = {
    status: STATUS_SESSAO_IA.aguardandoHumano,
    motivo: MOTIVO_TRANSFERENCIA_IA.pediuPessoa,
    resumo: { intencao: 'Trocar o tamanho', produtos: ['Camiseta'], pendencia: 'número do pedido' },
  };
  abrir(conversa({}, parada));
  expect(cartao()).toBeNull();
  expect(screen.getByText(/A IA passou esta conversa/)).toBeTruthy();
  expect(screen.getByText('Falta: número do pedido')).toBeTruthy();
});

it('and nothing more after that', () => {
  abrir(
    conversa(
      {},
      {
        status: STATUS_SESSAO_IA.aguardandoHumano,
        motivo: MOTIVO_TRANSFERENCIA_IA.pediuPessoa,
        aguardandoPessoaDesde: null,
      },
    ),
  );
  expect(screen.queryByText(/A IA passou/)).toBeNull();
});
