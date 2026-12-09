/**
 * `VincularItemAmazon` — "Vincular anúncio Amazon" on an order line: its gate,
 * the suggestion query, the one POST and every outcome, a modal closed (or a
 * screen left) while the request is in flight, and the barrier between the
 * modal and the pedido's form. The shared piece
 * (`components/amazon/VinculoProdutoAmazon.tsx`) and the ProdutoPicker are the
 * REAL ones.
 *
 * Only the I/O edges are replaced: the claims, the Amazon client, Firestore's
 * reads (over an offline db, so the queries are real) and the notification
 * entry. The ids are obviously fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FirebaseError, initializeApp } from 'firebase/app';
import { getFirestore, queryEqual, type DocumentReference, type Query } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { buildQuery, limit, whereOp } from '@delfrance/data';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  REIMPORTACAO_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  type RespostaVinculoAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import {
  AmazonBackendError,
  AmazonTempoEsgotadoError,
  MENSAGEM_VINCULO_AMAZON_INCERTO,
  MENSAGEM_VINCULO_AMAZON_SESSAO,
  MENSAGENS_CODIGO_ERRO_VINCULO_AMAZON,
  MENSAGENS_MOTIVO_RECUSA_VINCULO_AMAZON,
} from '@/lib/amazon/erros';
import {
  MENSAGEM_NAO_SALVE_PEDIDO_AMAZON,
  mensagemVinculoItemPedidoAmazon,
} from '@/lib/amazon/vinculo';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

import { VincularItemAmazon, type VincularItemAmazonProps } from './VincularItemAmazon';

const h = vi.hoisted(() => ({
  permissoes: 0n,
  client: null as AmazonClient | null,
  /** The suggestion query: a SERVER read. */
  doServidor: vi.fn(),
  /** The ProdutoPicker's search. */
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  avisar: vi.fn(),
  submit: vi.fn(),
  tecla: vi.fn(),
  clique: vi.fn(),
}));

// The claims, not `usePermission`: the real hook is what must require BOTH bits.
vi.mock('@/lib/auth/useTenant', () => ({
  useTenant: () => ({ claims: { permissions: String(h.permissoes) }, loading: false }),
}));
vi.mock('@/lib/amazon/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => h.client,
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocsFromServer: (q: unknown) => h.doServidor(q) as unknown,
  getDocs: (q: unknown) => h.getDocs(q) as unknown,
  getDoc: (ref: unknown) => h.getDoc(ref) as unknown,
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showCopyableNotification: (n: unknown) => {
    h.avisar(n);
  },
}));

const db = getFirestore(
  initializeApp({ projectId: 'demo-vincular-item' }, 'vincular-item'),
  'default',
);

const ROTULO = 'Vincular anúncio Amazon';
const SEM_CLIENTE =
  'O backend da Amazon não está disponível nesta sessão (faça login de novo ou avise o suporte).';
const AMBAS = PERM.produto.write | PERM.pedido.write;
const PEDIDO_ID = 'a'.repeat(64);
// Edge spaces on purpose: a stored line keeps them, and the query must too.
const SKU = ' Sku-1 ';

const LINHA: VincularItemAmazonProps = {
  pedidoId: PEDIDO_ID,
  orderItemId: 'item-falso-1',
  sku: SKU,
  db,
};

/* ----------------------------------- fixtures ---------------------------------- */

interface ProdutoFalso {
  readonly id: string;
  readonly nome: string;
  readonly sku?: string | null;
  readonly paiId?: string | null;
  readonly filhoUnicoId?: string | null;
}

/** A query answer, with only what the readers use. */
function docs(...produtos: readonly ProdutoFalso[]) {
  const lista = produtos.map(({ id, ...dados }) => ({
    id,
    ref: { id },
    data: () => ({ sku: SKU, paiId: null, filhoUnicoId: null, ...dados }),
  }));
  return { empty: lista.length === 0, docs: lista };
}

const A = { id: 'prod-a', nome: 'Produto A' };
const B = { id: 'prod-b', nome: 'Produto B' };

/** The one query a modal open may run. */
const CONSULTA = buildQuery(produtoCollection.ref(db, {}), [whereOp('sku', '==', SKU), limit(10)]);
const consultasDeSugestao = () =>
  h.doServidor.mock.calls.filter(([q]) => queryEqual(q as Query, CONSULTA)).length;

const RESPOSTA: RespostaVinculoAmazon = {
  vinculo: RESULTADO_VINCULO_AMAZON.criado,
  produtoId: 'prod-a',
  asin: null,
  estoque: ESTOQUE_VINCULO_AMAZON.enfileirado,
  reimportacao: REIMPORTACAO_VINCULO_AMAZON.enfileirada,
};

const PACOTE = () =>
  new AmazonBackendError('pacote', 409, CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE);
const JA_VINCULADO = (donoId = 'prod-dono') =>
  new AmazonBackendError(
    'já vinculado',
    409,
    CODIGO_ERRO_VINCULO_AMAZON.RECUSADO,
    [],
    MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado,
    null,
    donoId,
  );

type Vincular = AmazonClient['vincularItemPedido'];

function comCliente(vincular: Vincular = async () => RESPOSTA) {
  const espia = vi.fn(vincular);
  h.client = amazonClientFalso({ vincularItemPedido: espia });
  return espia;
}

/** A POST the test settles by hand. */
function adiado() {
  let resolver: (r: RespostaVinculoAmazon) => void = () => {};
  let rejeitar: (e: unknown) => void = () => {};
  const promessa = new Promise<RespostaVinculoAmazon>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

/** The pedido form the button really sits in: a React `onSubmit`, plus row handlers. */
function FormDoPedido({ children }: { children: ReactNode }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        h.submit();
      }}
      onKeyDown={(e) => {
        h.tecla(e.key);
      }}
      onClick={() => {
        h.clique();
      }}
    >
      <input aria-label="Campo do pedido" />
      {children}
    </form>
  );
}

/** The app's own query defaults, so a retry nobody turned off would show; it only comes at once. */
const novoClient = () =>
  new QueryClient({
    defaultOptions: { queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 } },
  });

function montar(props: Partial<VincularItemAmazonProps> = {}) {
  return render(
    <MantineTestProvider>
      <QueryClientProvider client={novoClient()}>
        <FormDoPedido>
          <VincularItemAmazon {...LINHA} {...props} />
        </FormDoPedido>
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

const botao = (nome: string) => screen.getByRole<HTMLButtonElement>('button', { name: nome });
const modal = () => screen.getByRole('dialog', { name: ROTULO });
const radio = (nome: string) => screen.getByRole<HTMLInputElement>('radio', { name: nome });

/** Opens the modal and waits for the suggestions. */
async function abrir(): Promise<void> {
  fireEvent.click(botao(ROTULO));
  await waitFor(() => expect(screen.queryByText('Buscando produtos com este SKU…')).toBeNull());
}

async function assentar(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

async function clicar(nome: string): Promise<void> {
  fireEvent.click(botao(nome));
  await assentar();
}

beforeEach(() => {
  vi.restoreAllMocks();
  for (const f of [h.doServidor, h.getDocs, h.getDoc, h.avisar, h.submit, h.tecla, h.clique]) {
    f.mockReset();
  }
  h.permissoes = AMBAS;
  h.client = null;
  h.doServidor.mockResolvedValue(docs(A, B));
});

describe('where it renders', () => {
  it.each([
    ['only produtos write', PERM.produto.write],
    ['only pedidos write', PERM.pedido.write],
    ['neither', 0n],
  ])('⭐ nothing with %s', (_nome, permissoes) => {
    h.permissoes = permissoes;
    comCliente();
    montar();
    expect(screen.queryByRole('button')).toBeNull();
    expect(h.doServidor).not.toHaveBeenCalled();
  });

  it('near miss: with both bits, the button, and no read until it is opened', async () => {
    comCliente();
    montar();
    await assentar();
    expect(botao(ROTULO).disabled).toBe(false);
    expect(botao(ROTULO).type).toBe('button');
    expect(h.doServidor).not.toHaveBeenCalled();
  });

  it('nothing on a pedido whose id the route refuses (a duplicated Amazon pedido)', () => {
    comCliente();
    montar({ pedidoId: 'kZ3fAutoIdDoFirestore' });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('no client holds the button with the shared sentence', () => {
    montar();
    expect(botao(ROTULO).disabled).toBe(true);
    const span = botao(ROTULO).parentElement;
    act(() => {
      fireEvent.mouseEnter(span!);
    });
    expect(screen.getByText(SEM_CLIENTE)).toBeTruthy();
  });
});

describe('the suggestions', () => {
  it("⭐ each open runs ONE query, on the line's exact SKU", async () => {
    comCliente();
    montar();
    await abrir();
    expect(h.doServidor).toHaveBeenCalledTimes(1);
    expect(consultasDeSugestao()).toBe(1);
    expect(h.getDocs).not.toHaveBeenCalled();
    expect(screen.getAllByRole('radio')).toHaveLength(2);

    await clicar('Fechar');
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    await abrir();
    expect(consultasDeSugestao()).toBe(2);
  });

  it('none found says so, quoting the SKU', async () => {
    h.doServidor.mockResolvedValue(docs());
    comCliente();
    montar();
    await abrir();
    expect(modal().textContent).toContain(
      `Nenhum produto do ERP tem exatamente o SKU "${SKU}". Escolha o produto na busca abaixo.`,
    );
    expect(screen.queryByRole('radio')).toBeNull();
    expect(botao('Vincular').disabled).toBe(true);
  });

  it('⭐ a failed query shows an error, never "none found", and its button repeats it', async () => {
    h.doServidor.mockRejectedValueOnce(new FirebaseError('unavailable', 'offline'));
    comCliente();
    montar();
    await abrir();
    expect(modal().textContent).toContain('Não foi possível buscar os produtos com este SKU.');
    expect(modal().textContent).not.toContain('Nenhum produto do ERP');
    // Never repeated on its own: the app's default would retry once.
    expect(consultasDeSugestao()).toBe(1);

    fireEvent.click(botao('Tentar novamente'));
    expect(await screen.findAllByRole('radio')).toHaveLength(2);
    expect(consultasDeSugestao()).toBe(2);
    expect(modal().textContent).not.toContain('Não foi possível buscar');
  });

  it('⭐ after a failed query, the picker still links', async () => {
    h.doServidor.mockRejectedValueOnce(new FirebaseError('unavailable', 'offline'));
    const post = comCliente();
    montar();
    await abrir();

    h.getDocs.mockResolvedValue(docs({ id: 'prod-c', nome: 'Produto C', sku: 'OUTRO' }));
    fireEvent.focus(screen.getByLabelText('Outro produto'));
    fireEvent.click(await screen.findByRole('option', { name: /Produto C/, hidden: true }));
    expect(modal().textContent).toContain('Produto escolhido: Produto C (SKU: OUTRO)');
    await clicar('Vincular');
    expect(post.mock.calls[0]?.[0].produtoId).toBe('prod-c');
  });
});

describe('the link', () => {
  it('says what will happen before the confirm', async () => {
    comCliente();
    montar();
    await abrir();
    const texto = modal().textContent;
    expect(texto).toContain(`O SKU "${SKU}" desta conta da Amazon será vinculado ao produto`);
    expect(texto).toContain(
      'Se este pedido ainda não foi editado no ERP, ele será reimportado da Amazon, e o item só ' +
        'recebe o produto se o pedido ainda aceitar a mudança.',
    );
    // ⭐ Saving first is what would leave the line without its produto.
    expect(texto).toContain(MENSAGEM_NAO_SALVE_PEDIDO_AMAZON);
  });

  it('⭐ nothing is picked for the operator; two clicks in one frame are ONE POST', async () => {
    const espera = adiado();
    const post = comCliente(() => espera.promessa);
    montar();
    await abrir();
    expect(botao('Vincular').disabled).toBe(true);

    fireEvent.click(radio('Produto B'));
    act(() => {
      botao('Vincular').click();
      botao('Vincular').click();
    });
    await assentar();
    expect(post.mock.calls).toEqual([
      [
        {
          pedidoId: PEDIDO_ID,
          orderItemId: 'item-falso-1',
          produtoId: 'prod-b',
          confirmarPacote: false,
        },
      ],
    ]);
  });

  it('⭐ the choice is held while its request is in flight: a package question is about IT', async () => {
    const espera = adiado();
    comCliente(() => espera.promessa);
    montar();
    await abrir();
    const campos = () => [
      radio('Produto A'),
      radio('Produto B'),
      screen.getByLabelText<HTMLInputElement>('Outro produto'),
    ];
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(campos().map((c) => c.disabled)).toEqual([true, true, true]);

    // Near miss: the answer gives them back.
    espera.rejeitar(PACOTE());
    await assentar();
    expect(campos().map((c) => c.disabled)).toEqual([false, false, false]);
  });

  it('⭐ success closes the modal and says what to do in a notification', async () => {
    comCliente();
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(h.avisar).toHaveBeenCalledTimes(1);
    const aviso = h.avisar.mock.calls[0]?.[0] as { title: string; message: string };
    expect(aviso.title).toBe(`Vínculo na Amazon: SKU ${SKU}`);
    expect(aviso.message).toBe(mensagemVinculoItemPedidoAmazon(RESPOSTA));
    expect(aviso.message).toContain('recarregue-o em instantes');

    // The next open starts clean.
    await abrir();
    expect(radio('Produto A').checked).toBe(false);
  });

  it('a refusal on screen stays in the modal, with no notification, and keeps the choice', async () => {
    comCliente(async () => {
      throw new AmazonBackendError('x', 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    });
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(modal().textContent).toContain('Nada foi vinculado: faça o vínculo quando a integração');
    expect(radio('Produto A').checked).toBe(true);
    expect(h.avisar).not.toHaveBeenCalled();
  });

  it('a token failure says nothing was linked; an unknown failure is logged and uncertain', async () => {
    const post = comCliente(async () => {
      throw new FirebaseError('auth/network-request-failed', 'x');
    });
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(modal().textContent).toContain(MENSAGEM_VINCULO_AMAZON_SESSAO);

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bug = new TypeError('bug');
    post.mockRejectedValueOnce(bug);
    await clicar('Vincular');
    expect(modal().textContent).toContain(MENSAGEM_VINCULO_AMAZON_INCERTO);
    expect(log).toHaveBeenCalledWith('[amazon] vínculo do anúncio falhou', bug);
  });
});

describe('the package confirmation', () => {
  it('⭐ explains it, and a second explicit confirm posts the same choice: exactly two POSTs', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(PACOTE());
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');

    const texto = modal().textContent;
    expect(texto).toContain(
      MENSAGENS_CODIGO_ERRO_VINCULO_AMAZON[CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE],
    );
    expect(texto).toContain('o estoque unitário do produto passa a ser enviado a este anúncio');
    // The plain button cannot answer the question.
    expect(botao('Vincular').disabled).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);

    await clicar('Vincular mesmo sendo um pacote');
    expect(post.mock.calls.map(([p]) => [p.produtoId, p.confirmarPacote])).toEqual([
      ['prod-a', false],
      ['prod-a', true],
    ]);
    expect(h.avisar).toHaveBeenCalledTimes(1);
  });

  it('near miss: another choice drops the question, and goes out unconfirmed', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(PACOTE());
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    fireEvent.click(radio('Produto B'));
    expect(screen.queryByRole('button', { name: 'Vincular mesmo sendo um pacote' })).toBeNull();
    await clicar('Vincular');
    expect(post.mock.calls[1]?.[0]).toMatchObject({ produtoId: 'prod-b', confirmarPacote: false });
  });

  it('⭐ near miss: a package accepted for one produto is not accepted for another', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(PACOTE()).mockRejectedValueOnce(new AmazonTempoEsgotadoError('x'));
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    await clicar('Vincular mesmo sendo um pacote');
    fireEvent.click(radio('Produto B'));
    await clicar('Vincular');
    expect(post.mock.calls.map(([p]) => [p.produtoId, p.confirmarPacote])).toEqual([
      ['prod-a', false],
      ['prod-a', true],
      ['prod-b', false],
    ]);
  });

  it('the answered question leaves the screen while its request is in flight', async () => {
    const post = comCliente(() => new Promise(() => {}));
    post.mockRejectedValueOnce(PACOTE());
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    await clicar('Vincular mesmo sendo um pacote');
    expect(post).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Vincular mesmo sendo um pacote' })).toBeNull();
    // Nothing but the request holds this one now.
    expect(botao('Vincular').disabled).toBe(true);
  });
});

describe('a SKU another produto already holds', () => {
  it('⭐ names that produto, links to it, and "Usar o produto vinculado" re-posts its id', async () => {
    h.getDoc.mockResolvedValue({ data: () => ({ nome: 'Produto Dono', sku: 'DONO' }) });
    const post = comCliente();
    post.mockRejectedValueOnce(JA_VINCULADO());
    montar();
    await abrir();
    expect(h.getDoc).not.toHaveBeenCalled();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');

    expect(modal().textContent).toContain(
      MENSAGENS_MOTIVO_RECUSA_VINCULO_AMAZON[MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado],
    );
    const link = await screen.findByRole('link', { name: 'Produto Dono' });
    expect(link.getAttribute('href')).toBe('/produtos/prod-dono/editar');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(modal().textContent).toContain(
      'Se esse vínculo estiver certo, use o produto vinculado para pedir a reimportação do pedido.',
    );
    expect(h.getDoc).toHaveBeenCalledTimes(1);
    expect((h.getDoc.mock.calls[0]?.[0] as DocumentReference).path).toBe('produtos/prod-dono');

    // An uncertain repeat leaves the produto that was POSTED as the choice.
    post.mockRejectedValueOnce(new AmazonTempoEsgotadoError('x'));
    expect(botao('Usar o produto vinculado').type).toBe('button');
    await clicar('Usar o produto vinculado');
    expect(post.mock.calls[1]?.[0]).toMatchObject({
      produtoId: 'prod-dono',
      confirmarPacote: false,
    });
    expect(modal().textContent).toContain('Produto escolhido: Produto Dono (SKU: DONO)');
    await clicar('Vincular');
    expect(post.mock.calls[2]?.[0].produtoId).toBe('prod-dono');
  });

  it.each([
    ['a missing produto', async () => ({ data: () => undefined })],
    ['a failed read', () => Promise.reject(new FirebaseError('unavailable', 'x'))],
  ])('falls back to the id on %s', async (_nome, ler) => {
    h.getDoc.mockImplementation(ler);
    comCliente(async () => {
      throw JA_VINCULADO();
    });
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    // Long enough for a retry to run.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByRole('link', { name: 'prod-dono' })).toBeTruthy();
    expect(h.getDoc).toHaveBeenCalledTimes(1);
  });
});

describe('an uncertain outcome', () => {
  it('⭐ keeps the choice, so repeating is ONE click, an accepted package included', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(PACOTE()).mockRejectedValueOnce(new AmazonTempoEsgotadoError('x'));
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    await clicar('Vincular mesmo sendo um pacote');
    expect(modal().textContent).toContain(MENSAGEM_VINCULO_AMAZON_INCERTO);
    expect(radio('Produto A').checked).toBe(true);

    await clicar('Vincular');
    expect(post.mock.calls.map(([p]) => [p.produtoId, p.confirmarPacote])).toEqual([
      ['prod-a', false],
      ['prod-a', true],
      ['prod-a', true],
    ]);
  });
});

describe('leaving while the request is in flight', () => {
  it('⭐ a closed modal neither aborts nor repeats it; the outcome is notified and kept', async () => {
    const espera = adiado();
    const post = comCliente(() => espera.promessa);
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    fireEvent.click(botao('Fechar'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(post.mock.calls[0]?.[0].signal).toBeUndefined();
    // Not reopened, so not posted again, until it settles.
    expect(botao(ROTULO).disabled).toBe(true);

    espera.rejeitar(PACOTE());
    await assentar();
    expect(h.avisar).toHaveBeenCalledTimes(1);
    expect(h.avisar.mock.calls[0]?.[0]).toMatchObject({ color: 'yellow' });

    await abrir();
    expect(radio('Produto A').checked).toBe(true);
    await clicar('Vincular mesmo sendo um pacote');
    expect(post).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a timeout', new AmazonTempoEsgotadoError('x')],
    ['an unclassified failure', new TypeError('bug')],
  ])('⭐ an unmount does not lose the outcome: %s stays until it is read', async (_nome, falha) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const espera = adiado();
    comCliente(() => espera.promessa);
    const { unmount } = montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    unmount();
    expect(h.avisar).not.toHaveBeenCalled();

    espera.rejeitar(falha);
    await assentar();
    expect(h.avisar).toHaveBeenCalledTimes(1);
    const aviso = h.avisar.mock.calls[0]?.[0] as { message: string; autoClose: unknown };
    expect(aviso.message).toContain(MENSAGEM_VINCULO_AMAZON_INCERTO);
    expect(aviso.autoClose).toBe(false);
  });

  it.each([
    [
      'a refusal, in red',
      new AmazonBackendError('x', 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS),
      { color: 'red', link: null },
    ],
    [
      'a token failure, in red',
      new FirebaseError('auth/network-request-failed', 'x'),
      { color: 'red', link: null },
    ],
    [
      'a SKU another produto holds, with the way to it',
      JA_VINCULADO('dono#1'),
      {
        color: 'yellow',
        link: { href: '/produtos/dono%231/editar', label: 'Abrir o produto vinculado' },
      },
    ],
  ])('near miss: %s, closes by itself', async (_nome, falha, aviso) => {
    const espera = adiado();
    comCliente(() => espera.promessa);
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    fireEvent.click(botao('Fechar'));
    espera.rejeitar(falha);
    await assentar();
    expect(h.avisar.mock.calls).toEqual([
      [expect.objectContaining({ ...aviso, autoClose: 30_000 })],
    ]);
  });

  it('near miss: closed with nothing in flight, the choice and the refusal are dropped', async () => {
    comCliente(async () => {
      throw PACOTE();
    });
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    fireEvent.click(botao('Fechar'));
    await abrir();
    expect(radio('Produto A').checked).toBe(false);
    expect(screen.queryByRole('button', { name: 'Vincular mesmo sendo um pacote' })).toBeNull();
  });
});

/**
 * A browser's Enter in a field: the keydown, then, unless it was prevented, the
 * implicit submit of the form that owns the field. (`env="test"` renders the
 * modal INSIDE the form's DOM, the harsher of the two cases.)
 */
function enter(campo: HTMLInputElement): void {
  const seguiu = fireEvent.keyDown(campo, { key: 'Enter', code: 'Enter' });
  if (seguiu) act(() => campo.form?.requestSubmit());
}

describe("the barrier between the modal and the pedido's form", () => {
  it('near miss: Enter in a field of the pedido itself does submit it', () => {
    comCliente();
    montar();
    enter(screen.getByLabelText<HTMLInputElement>('Campo do pedido'));
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.tecla).toHaveBeenCalledWith('Enter');
  });

  it('⭐ Enter in any field of the modal never submits it, the picker search included', async () => {
    comCliente();
    montar();
    await abrir();
    const campos = Array.from(modal().querySelectorAll('input'));
    expect(campos).toContain(screen.getByLabelText('Outro produto'));
    expect(campos.some((c) => c.type === 'radio')).toBe(true);
    for (const campo of campos) {
      expect(campo.form).not.toBeNull();
      enter(campo);
    }
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.tecla).not.toHaveBeenCalled();
  });

  it('⭐ no button of the modal submits, and a submit event from inside it goes nowhere', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(PACOTE());
    montar();
    await abrir();
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    const botoes = within(modal()).getAllByRole<HTMLButtonElement>('button');
    expect(botoes.length).toBeGreaterThanOrEqual(4);
    expect(botoes.map((b) => b.type)).toEqual(botoes.map(() => 'button'));

    expect(fireEvent.submit(botao('Fechar'))).toBe(false);
    expect(h.submit).not.toHaveBeenCalled();
  });

  it('⭐ clicks and key presses in the modal do not reach the row; Tab does, for the focus trap', async () => {
    comCliente();
    montar();
    await abrir();
    h.clique.mockClear();

    fireEvent.click(radio('Produto A'));
    fireEvent.click(modal());
    for (const key of ['Delete', 'a', 'ArrowDown']) fireEvent.keyDown(radio('Produto A'), { key });
    await clicar('Fechar');
    expect(h.clique).not.toHaveBeenCalled();
    expect(h.tecla).not.toHaveBeenCalled();

    await abrir();
    fireEvent.keyDown(radio('Produto A'), { key: 'Tab' });
    expect(h.tecla.mock.calls).toEqual([['Tab']]);
  });

  it("a button's Enter is left alone: it is the button's click", async () => {
    comCliente();
    montar();
    await abrir();
    expect(fireEvent.keyDown(botao('Fechar'), { key: 'Enter' })).toBe(true);
  });
});
