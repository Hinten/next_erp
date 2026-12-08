/**
 * `VinculoSkuAmazon` — "Vincular anúncio a um produto" on `/canais/amazon/[id]`:
 * its gate, the typed SKU (exact, never trimmed), the one query per search, the
 * one POST with the SEARCHED SKU, and what an edit of the field throws away. The
 * outcomes both link screens share are pinned in `VincularItemAmazon.test.tsx`;
 * here, only what differs.
 *
 * Only the I/O edges are replaced: the claims, the Amazon client, Firestore's
 * reads (over an offline db) and the notification entry.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { initializeApp } from 'firebase/app';
import { getFirestore, queryEqual, type Query } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { buildQuery, limit, whereOp } from '@delfrance/data';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  type RespostaVinculoAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import { AmazonBackendError } from '@/lib/amazon/erros';
import { mensagemVinculoSkuAmazon } from '@/lib/amazon/vinculo';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

import { VinculoSkuAmazon } from './VinculoSkuAmazon';

const h = vi.hoisted(() => ({
  permissoes: 0n,
  client: null as AmazonClient | null,
  doServidor: vi.fn(),
  getDoc: vi.fn(),
  avisar: vi.fn(),
}));

// The claims, not `usePermission`: the real hook is what must require BOTH bits.
vi.mock('@/lib/auth/useTenant', () => ({
  useTenant: () => ({ claims: { permissions: String(h.permissoes) }, loading: false }),
}));
vi.mock('@/lib/amazon/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/amazon/client')>()),
  useAmazonClient: () => h.client,
}));
vi.mock('@/lib/firebase/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/firebase/client')>()),
  getFirebaseFirestore: () => db,
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocsFromServer: (q: unknown) => h.doServidor(q) as unknown,
  getDoc: (ref: unknown) => h.getDoc(ref) as unknown,
}));
vi.mock('@/lib/notifications/showErrorNotification', () => ({
  showCopyableNotification: (n: unknown) => {
    h.avisar(n);
  },
}));

const db = getFirestore(initializeApp({ projectId: 'demo-vinculo-sku' }, 'vinculo-sku'), 'default');

const SECAO = 'Vincular anúncio a um produto';
const CONTA = 'conta-falsa-1';
const AMBAS = PERM.produto.write | PERM.integracao.write;
const SEM_CLIENTE =
  'O backend da Amazon não está disponível nesta sessão (faça login de novo ou avise o suporte).';
const ESPACO = 'O SKU não pode começar nem terminar com espaço.';

interface ProdutoFalso {
  readonly id: string;
  readonly nome: string;
  readonly sku?: string | null;
  readonly paiId?: string | null;
  readonly filhoUnicoId?: string | null;
}

function docs(...produtos: readonly ProdutoFalso[]) {
  const lista = produtos.map(({ id, ...dados }) => ({
    id,
    ref: { id },
    data: () => ({ sku: 'SKU-1', paiId: null, filhoUnicoId: null, ...dados }),
  }));
  return { empty: lista.length === 0, docs: lista };
}

const A = { id: 'prod-a', nome: 'Produto A' };

const RESPOSTA: RespostaVinculoAmazon = {
  vinculo: RESULTADO_VINCULO_AMAZON.criado,
  produtoId: 'prod-a',
  asin: null,
  estoque: ESTOQUE_VINCULO_AMAZON.enfileirado,
  reimportacao: null,
};

function comCliente(vincular: AmazonClient['vincularSku'] = async () => RESPOSTA) {
  const espia = vi.fn(vincular);
  h.client = amazonClientFalso({ vincularSku: espia });
  return espia;
}

/** The queries run so far, each checked against the ONE allowed shape. */
function skusConsultados(...esperados: readonly string[]): void {
  const consultas = h.doServidor.mock.calls.map(([q]) => q as Query);
  expect(consultas).toHaveLength(esperados.length);
  esperados.forEach((sku, i) => {
    const esperada = buildQuery(produtoCollection.ref(db, {}), [
      whereOp('sku', '==', sku),
      limit(10),
    ]);
    expect(queryEqual(consultas[i]!, esperada)).toBe(true);
  });
}

function montar() {
  return render(
    <MantineTestProvider>
      <QueryClientProvider client={new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS })}>
        <VinculoSkuAmazon integracaoId={CONTA} />
      </QueryClientProvider>
    </MantineTestProvider>,
  );
}

const secao = () => screen.getByRole('region', { name: SECAO });
const campo = () => screen.getByLabelText<HTMLInputElement>('SKU do anúncio');
const botao = (nome: string) => screen.getByRole<HTMLButtonElement>('button', { name: nome });
const radio = (nome: string) => screen.getByRole<HTMLInputElement>('radio', { name: nome });

const digitar = (valor: string) => fireEvent.change(campo(), { target: { value: valor } });

async function assentar(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

async function clicar(nome: string): Promise<void> {
  fireEvent.click(botao(nome));
  await assentar();
}

/** The suggestions are in (TanStack notifies on a timer, so microtasks are not enough). */
async function sugestoesNaTela(): Promise<void> {
  await waitFor(() => expect(screen.queryByText('Buscando produtos com este SKU…')).toBeNull());
}

async function buscar(sku: string): Promise<void> {
  digitar(sku);
  fireEvent.click(botao('Buscar produtos'));
  await sugestoesNaTela();
}

beforeEach(() => {
  for (const f of [h.doServidor, h.getDoc, h.avisar]) f.mockReset();
  h.permissoes = AMBAS;
  h.client = null;
  h.doServidor.mockResolvedValue(docs(A));
});

describe('where it renders', () => {
  it.each([
    ['only produtos write', PERM.produto.write],
    ['only integrações write', PERM.integracao.write],
    ['neither', 0n],
  ])('⭐ nothing, and no read, with %s', async (_nome, permissoes) => {
    h.permissoes = permissoes;
    comCliente();
    montar();
    await assentar();
    expect(screen.queryByRole('region', { name: SECAO })).toBeNull();
    expect(h.doServidor).not.toHaveBeenCalled();
  });

  it('near miss: with both bits it renders, and still reads nothing on mount', async () => {
    comCliente();
    montar();
    await assentar();
    expect(botao('Buscar produtos').disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Vincular' })).toBeNull();
    expect(h.doServidor).not.toHaveBeenCalled();
  });

  it('no client disables the search, with the shared sentence', async () => {
    montar();
    expect(secao().textContent).toContain(SEM_CLIENTE);
    expect(botao('Buscar produtos').disabled).toBe(true);
    digitar('SKU-1');
    fireEvent.submit(campo().form!);
    await assentar();
    expect(h.doServidor).not.toHaveBeenCalled();
  });

  it('a client lost after the search disables the link, with the sentence shown once', async () => {
    comCliente();
    const { rerender } = montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    expect(botao('Vincular').disabled).toBe(false);
    h.client = null;
    rerender(
      <MantineTestProvider>
        <QueryClientProvider client={new QueryClient()}>
          <VinculoSkuAmazon integracaoId={CONTA} />
        </QueryClientProvider>
      </MantineTestProvider>,
    );
    expect(botao('Vincular').disabled).toBe(true);
    expect(screen.getAllByText(SEM_CLIENTE)).toHaveLength(1);
  });
});

describe('the search', () => {
  it.each([
    [' X', ESPACO],
    ['X ', ESPACO],
    [' ', ESPACO],
    ['', 'Digite o SKU do anúncio.'],
    ['x'.repeat(81), 'O SKU tem no máximo 80 caracteres.'],
  ])('⭐ %j is a field error: never queried, never trimmed', async (sku, erro) => {
    comCliente();
    montar();
    digitar(sku);
    await clicar('Buscar produtos');
    expect(secao().textContent).toContain(erro);
    expect(campo().value).toBe(sku);
    expect(h.doServidor).not.toHaveBeenCalled();
    // The edit that fixes it clears the error.
    digitar('X');
    expect(secao().textContent).not.toContain(erro);
  });

  it.each(['x Y', 'sku-1', 'x'.repeat(80)])(
    'near miss: %j is queried as typed, once',
    async (sku) => {
      comCliente();
      montar();
      await buscar(sku);
      skusConsultados(sku);
    },
  );

  it('Enter searches too, and the same SKU can be searched again', async () => {
    comCliente();
    montar();
    digitar('SKU-1');
    // `false`: prevented, so the browser does not navigate.
    expect(fireEvent.submit(campo().form!)).toBe(false);
    await sugestoesNaTela();
    skusConsultados('SKU-1');
    expect(screen.getAllByRole('radio')).toHaveLength(1);
    // The produto may have been created meanwhile.
    h.doServidor.mockResolvedValue(docs(A, { id: 'prod-b', nome: 'Produto B' }));
    fireEvent.click(botao('Buscar produtos'));
    await sugestoesNaTela();
    skusConsultados('SKU-1', 'SKU-1');
    expect(screen.getAllByRole('radio')).toHaveLength(2);
  });

  it('a second Enter while the query runs adds none', async () => {
    h.doServidor.mockReturnValue(new Promise(() => {}));
    comCliente();
    montar();
    digitar('SKU-1');
    fireEvent.submit(campo().form!);
    fireEvent.submit(campo().form!);
    await assentar();
    skusConsultados('SKU-1');
  });

  it('⭐ a family of one shows once, as its root; two variations of one parent both show', async () => {
    h.doServidor.mockResolvedValue(
      docs(
        { id: 'membro', nome: 'Membro único', paiId: 'raiz' },
        { id: 'raiz', nome: 'Raiz', filhoUnicoId: 'membro' },
        { id: 'v1', nome: 'Variação 1', paiId: 'pai' },
        { id: 'v2', nome: 'Variação 2', paiId: 'pai' },
      ),
    );
    comCliente();
    montar();
    await buscar('SKU-1');
    const nomes = screen.getAllByRole<HTMLInputElement>('radio').map((r) => r.value);
    expect(nomes).toEqual(['raiz', 'v1', 'v2']);
    expect(secao().textContent).toContain('SKU: SKU-1');
  });
});

describe('the link', () => {
  it('⭐ ONE POST with the searched SKU; the success stays in the section', async () => {
    const post = comCliente();
    montar();
    await buscar('x Y');
    expect(botao('Vincular').disabled).toBe(true);
    fireEvent.click(radio('Produto A'));
    act(() => {
      botao('Vincular').click();
      botao('Vincular').click();
    });
    await assentar();
    expect(post.mock.calls).toEqual([
      [{ integracaoId: CONTA, sku: 'x Y', produtoId: 'prod-a', confirmarPacote: false }],
    ]);
    expect(secao().textContent).toContain(mensagemVinculoSkuAmazon(RESPOSTA));
    expect(screen.queryByRole('button', { name: 'Vincular' })).toBeNull();
    expect(h.avisar).not.toHaveBeenCalled();

    // The next SKU starts clean.
    digitar('x Z');
    expect(secao().textContent).not.toContain(mensagemVinculoSkuAmazon(RESPOSTA));
  });

  it('⭐ editing the SKU throws away the results, the choice and the last outcome', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(
      new AmazonBackendError('pacote', 409, CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE),
    );
    montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(botao('Vincular mesmo sendo um pacote')).toBeTruthy();

    digitar('SKU-2');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Vincular/ })).toBeNull();

    // The same produto comes back for the new SKU, not picked and not confirmed.
    await buscar('SKU-2');
    expect(radio('Produto A').checked).toBe(false);
    expect(botao('Vincular').disabled).toBe(true);
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(post.mock.calls.map(([p]) => [p.sku, p.confirmarPacote])).toEqual([
      ['SKU-1', false],
      ['SKU-2', false],
    ]);
  });

  it('⭐ searching the same SKU again drops the choice, and the last success', async () => {
    comCliente();
    montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Buscar produtos');
    await sugestoesNaTela();
    expect(radio('Produto A').checked).toBe(false);

    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(secao().textContent).toContain(mensagemVinculoSkuAmazon(RESPOSTA));
    await clicar('Buscar produtos');
    await sugestoesNaTela();
    expect(secao().textContent).not.toContain(mensagemVinculoSkuAmazon(RESPOSTA));
    expect(radio('Produto A').checked).toBe(false);
  });

  it('⭐ a package: confirm, then exactly two POSTs, the second confirmed', async () => {
    const post = comCliente();
    post.mockRejectedValueOnce(
      new AmazonBackendError('pacote', 409, CODIGO_ERRO_VINCULO_AMAZON.CONFIRMAR_PACOTE),
    );
    montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(post).toHaveBeenCalledTimes(1);
    await clicar('Vincular mesmo sendo um pacote');
    expect(post.mock.calls.map(([p]) => [p.sku, p.produtoId, p.confirmarPacote])).toEqual([
      ['SKU-1', 'prod-a', false],
      ['SKU-1', 'prod-a', true],
    ]);
  });

  it('a SKU another produto holds: named and linked, with no shortcut to re-post it', async () => {
    h.getDoc.mockResolvedValue({ data: () => ({ nome: 'Produto Dono', sku: null }) });
    comCliente(async () => {
      throw new AmazonBackendError(
        'x',
        409,
        CODIGO_ERRO_VINCULO_AMAZON.RECUSADO,
        [],
        MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado,
        null,
        'prod-dono',
      );
    });
    montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    const link = await screen.findByRole('link', { name: 'Produto Dono' });
    expect(link.getAttribute('href')).toBe('/produtos/prod-dono/editar');
    expect(screen.queryByRole('button', { name: 'Usar o produto vinculado' })).toBeNull();
    // ⭐ …nor a sentence that sends the operator looking for one.
    expect(secao().textContent).toContain('Se esse vínculo estiver certo, mantenha-o;');
    expect(secao().textContent).not.toMatch(/use o produto|reimporta/);
  });

  it('the switched-off backend says so, and the choice stays', async () => {
    comCliente(async () => {
      throw new AmazonBackendError('x', 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    });
    montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(secao().textContent).toContain('Nada foi vinculado: faça o vínculo quando a integração');
    expect(radio('Produto A').checked).toBe(true);
  });

  it('⭐ the SKU is held while the request is in flight, and leaving the page keeps the outcome', async () => {
    let responder: (r: RespostaVinculoAmazon) => void = () => {};
    comCliente(
      () =>
        new Promise((r) => {
          responder = r;
        }),
    );
    const { unmount } = montar();
    await buscar('SKU-1');
    fireEvent.click(radio('Produto A'));
    await clicar('Vincular');
    expect(campo().disabled).toBe(true);
    expect(botao('Buscar produtos').disabled).toBe(true);
    fireEvent.submit(campo().form!);
    await assentar();
    skusConsultados('SKU-1');

    unmount();
    responder(RESPOSTA);
    await assentar();
    expect(h.avisar.mock.calls).toEqual([
      [
        expect.objectContaining({
          title: 'Vínculo na Amazon: SKU SKU-1',
          message: mensagemVinculoSkuAmazon(RESPOSTA),
        }),
      ],
    ]);
  });
});
