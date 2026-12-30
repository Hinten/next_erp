import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  INTEGRACAO_TIPO,
  integracaoSchema,
  PROMPT_PADRAO_ATENDIMENTO_IA,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { WhatsappClientHttpError } from '@/lib/whatsapp/client';

const h = vi.hoisted(() => ({
  config: undefined as Record<string, unknown> | undefined,
  versoes: [] as Record<string, unknown>[],
  conta: {} as Record<string, unknown>,
  podeEditar: true,
  salvar: vi.fn(),
  publicar: vi.fn(),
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
  h.salvar.mockReset().mockResolvedValue({});
  h.publicar.mockReset().mockResolvedValue({ numero: 1 });
  h.notify.mockReset();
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

it('says what an account still needs, and offers only the modes that work', async () => {
  await abrir();
  expect(screen.getByText('sem lista de preços')).toBeTruthy();
  fireEvent.click(screen.getByRole('combobox', { name: 'Modo' }));
  const sombra = await screen.findByRole('option', { name: 'Sombra (em breve)', hidden: true });
  expect(sombra.getAttribute('data-combobox-disabled')).toBe('true');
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
