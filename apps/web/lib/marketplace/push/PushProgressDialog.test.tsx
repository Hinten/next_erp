import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { INTEGRACAO_TIPO, type Integracao } from '@delfrance/schemas';
import { createMercadoLivreClient } from '@/lib/mercado-livre/client';

import { enviarEstoqueParaMarketplaces } from '../estoque/enviarEstoqueRun';
import { PushProgressDialog, linhaDeResumoDoEnvio } from './PushProgressDialog';
import type { PushRowBase } from './types';

/**
 * The dialog is shared by "Enviar estoque" and "Enviar preços", so its failure
 * behaviour is the one both operators see. What is pinned here is the run-level
 * break: a listing that fails is DATA and arrives as a row, but a run that
 * throws used to leave the dialog reporting "Enviados 0 · Pulados 0 · Falhas 0"
 * and no rows — telling the operator nothing happened when the truth is that
 * nobody knows what happened.
 */

const linha = (over: Partial<PushRowBase> = {}): PushRowBase => ({
  key: 'p1:c1:-',
  produtoId: 'p1',
  produtoNome: 'Camiseta',
  integracaoId: 'c1',
  integracaoNome: 'Loja ML',
  anuncioId: null,
  linkDocId: null,
  outcome: 'enviado',
  motivo: null,
  mensagem: 'Enviado.',
  ...over,
});

function renderDialog(
  executar: (
    opcao: boolean,
    signal: AbortSignal,
    onProgress: (rows: PushRowBase[]) => void,
  ) => Promise<{ rows: PushRowBase[]; cancelado: boolean }>,
  rotuloSucesso?: { singular: string; plural: string },
  integracoesPorId: ReadonlyMap<string, Pick<Integracao, 'cor' | 'tipo'>> = new Map(),
) {
  render(
    <MantineTestProvider>
      <PushProgressDialog<PushRowBase, boolean>
        opened
        onClose={vi.fn()}
        titulo="Enviando preços para os marketplaces"
        rotuloAcao="Enviar preços"
        testIdPrefix="envio-preco-row-"
        descricao="descrição"
        totalAlvos={1}
        opcaoInicial
        renderOpcao={() => null}
        integracoesPorId={integracoesPorId}
        executar={executar}
        {...(rotuloSucesso === undefined ? {} : { rotuloSucesso })}
      />
    </MantineTestProvider>,
  );
}

describe('PushProgressDialog — a QUEUED row is never shown as sent (step 12)', () => {
  it('⭐ the summary of a run with no queued row keeps its exact text (the e2e pin)', async () => {
    renderDialog(() => Promise.resolve({ rows: [linha()], cancelado: false }));

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    // `e2e/produtos-shopee-acoes.vendas.e2e.spec.ts` matches this byte for byte.
    expect(await screen.findByText('Enviados 1 · Pulados 0 · Falhas 0')).toBeTruthy();
    expect(screen.queryByText(/Enfileirados/)).toBeNull();
  });

  it('⭐ queued rows get their OWN badge and count — never "Enviado"', async () => {
    renderDialog(() =>
      Promise.resolve({
        rows: [
          linha({ key: 'f1:c1:1', produtoId: 'f1', outcome: 'enfileirado', mensagem: 'Na fila.' }),
          linha({ key: 'f2:c1:2', produtoId: 'f2', outcome: 'enfileirado', mensagem: 'Na fila.' }),
        ],
        cancelado: false,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    expect(
      await screen.findByText('Enviados 0 · Enfileirados 2 · Pulados 0 · Falhas 0'),
    ).toBeTruthy();
    const linhaDaFila = screen.getByTestId('envio-preco-row-f1:c1:1');
    expect(linhaDaFila.textContent).toContain('Enfileirado');
    expect(linhaDaFila.textContent).not.toContain('Enviado');
  });

  it('⭐ the queued badge has its OWN colour (blue) — NEAR MISS: never the sent badge’s green', async () => {
    renderDialog(() =>
      Promise.resolve({
        rows: [
          linha(),
          linha({ key: 'f1:c1:1', produtoId: 'f1', outcome: 'enfileirado', mensagem: 'Na fila.' }),
        ],
        cancelado: false,
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));
    await screen.findByText('Enviados 1 · Enfileirados 1 · Pulados 0 · Falhas 0');

    // Mantine writes the colour into the badge's own CSS variables.
    const corDoBadge = (testId: string) =>
      screen.getByTestId(testId).querySelector('.mantine-Badge-root')?.getAttribute('style') ?? '';
    const enfileirado = corDoBadge('envio-preco-row-f1:c1:1');
    const enviado = corDoBadge('envio-preco-row-p1:c1:-');
    expect(enfileirado).toContain('--mantine-color-blue');
    expect(enfileirado).not.toContain('--mantine-color-green');
    expect(enviado).toContain('--mantine-color-green');
  });

  it('NEAR MISS — rotuloSucesso renames `enviado` alone; a queued row keeps "Enfileirado"', async () => {
    renderDialog(
      () =>
        Promise.resolve({
          rows: [
            linha(),
            linha({
              key: 'f1:c1:1',
              produtoId: 'f1',
              outcome: 'enfileirado',
              mensagem: 'Na fila.',
            }),
          ],
          cancelado: false,
        }),
      { singular: 'Pausado', plural: 'Pausados' },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    expect(
      await screen.findByText('Pausados 1 · Enfileirados 1 · Pulados 0 · Falhas 0'),
    ).toBeTruthy();
    expect(screen.getByTestId('envio-preco-row-p1:c1:-').textContent).toContain('Pausado');
    expect(screen.getByTestId('envio-preco-row-f1:c1:1').textContent).toContain('Enfileirado');
  });

  it('linhaDeResumoDoEnvio: the queued count appears only above zero', () => {
    const base = { enviados: 3, enfileirados: 0, pulados: 1, falhas: 2 };
    expect(linhaDeResumoDoEnvio(base, 'Enviados')).toBe('Enviados 3 · Pulados 1 · Falhas 2');
    expect(linhaDeResumoDoEnvio({ ...base, enfileirados: 1 }, 'Enviados')).toBe(
      'Enviados 3 · Enfileirados 1 · Pulados 1 · Falhas 2',
    );
  });
});

describe('PushProgressDialog — a run that BREAKS', () => {
  it('reports a FirebaseError instead of an all-zeros summary', async () => {
    // The integração read is a live Firestore query and can reject before a
    // single row exists — offline, or a permission the claims have not resolved.
    renderDialog(() => Promise.reject(new FirebaseError('unavailable', 'client is offline')));

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    expect(await screen.findByText('O envio foi interrompido')).toBeTruthy();
    expect(screen.getByText(/client is offline/)).toBeTruthy();
    // And the run is terminal, so the operator can read it and close.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeTruthy();
    });
  });

  it('still SURFACES a coding bug (repo rule 6) while telling the operator', async () => {
    // A provider rethrows anything that is not a known channel error, and this
    // dialog re-throws it in turn — same as `useActionRunner`, which shows the
    // FirebaseError and rethrows the rest. The rejection is therefore MEANT to
    // escape; the point of this spec is that the operator is no longer told
    // "Enviados 0 · Pulados 0 · Falhas 0" while it does.
    //
    // Acknowledged here so the intentional escape does not fail the run — the
    // listener is what asserts it actually happened.
    const escapou = vi.fn();
    process.on('unhandledRejection', escapou);
    try {
      renderDialog(() => Promise.reject(new TypeError('coding bug')));

      fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

      expect(await screen.findByText('O envio foi interrompido')).toBeTruthy();
      expect(screen.getByText(/coding bug/)).toBeTruthy();
      await waitFor(() => {
        expect(escapou).toHaveBeenCalledWith(expect.any(TypeError), expect.anything());
      });
    } finally {
      process.off('unhandledRejection', escapou);
    }
  });

  it('keeps the rows that DID land before the break', async () => {
    renderDialog((_opcao, _signal, onProgress) => {
      onProgress([linha()]);
      return Promise.reject(new FirebaseError('unavailable', 'caiu no meio'));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    expect(await screen.findByText('O envio foi interrompido')).toBeTruthy();
    expect(screen.getByTestId('envio-preco-row-p1:c1:-')).toBeTruthy();
    expect(screen.getByText(/já haviam sido processados/)).toBeTruthy();
  });

  it('says nothing about a break on a clean run', async () => {
    renderDialog(() => Promise.resolve({ rows: [linha()], cancelado: false }));

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeTruthy();
    });
    expect(screen.queryByText('O envio foi interrompido')).toBeNull();
  });
});

describe('PushProgressDialog — cancellation', () => {
  it('keeps cancellation visible when the final account fetch is aborted', async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    const fetchImpl = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('The operation was aborted.', 'AbortError')),
            { once: true },
          );
          requestStarted();
        }),
    );
    const mercadoLivre = createMercadoLivreClient({
      baseUrl: 'http://localhost:3006',
      getAuthToken: async () => 'token',
      fetch: fetchImpl,
    });
    renderDialog((reenviarComErro, signal, onProgress) =>
      enviarEstoqueParaMarketplaces(
        [{ produtoId: 'p1', produtoNome: 'Camiseta', integracoesComProduto: ['c1'] }],
        reenviarComErro,
        {
          db: {} as Firestore,
          deps: { mercadoLivre, shopee: null, lojaIntegrada: null, amazon: null },
          lerIntegracoes: async () =>
            new Map([['c1', { nome: 'Loja ML', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true }]]),
          signal,
        },
        onProgress,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));
    // Abort only once fetch has started, before there are response headers.
    // This exercises the client's wrapped fetch error and the real runner's
    // terminal cancellation flag, rather than returning a canned run result.
    await started;
    expect(fetchImpl).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(await screen.findByRole('button', { name: 'Fechar' })).toBeTruthy();
    expect(
      screen.getByText('Execução cancelada — os itens já processados foram concluídos.'),
    ).toBeTruthy();
    expect(screen.queryAllByTestId(/^envio-preco-row-/)).toHaveLength(0);
    expect(screen.queryByText('Não foi possível contatar o serviço do Mercado Livre.')).toBeNull();
    expect(screen.queryByText('O envio foi interrompido')).toBeNull();
  });
});

describe('PushProgressDialog — each row wears its integração’s colour', () => {
  const CONTAS: ReadonlyMap<string, Pick<Integracao, 'cor' | 'tipo'>> = new Map([
    ['c1', { cor: 0xffe600, tipo: INTEGRACAO_TIPO.mercadoLivre }],
    // Legacy ARGB, the other stored encoding.
    ['c2', { cor: 0xffee4d2d, tipo: INTEGRACAO_TIPO.shopee }],
    ['c3', { cor: null, tipo: INTEGRACAO_TIPO.amazon }],
  ]);

  async function renderLinhas(rows: PushRowBase[]) {
    renderDialog(() => Promise.resolve({ rows, cancelado: false }), undefined, CONTAS);
    fireEvent.click(screen.getByRole('button', { name: 'Enviar preços' }));
    await screen.findByRole('button', { name: 'Fechar' });
  }

  const partes = (key: string) => {
    const item = screen.getByTestId(`envio-preco-row-${key}`);
    const caixa = item.querySelector<HTMLElement>('[style*="border-inline-start"]');
    const [status, conta] = [...item.querySelectorAll<HTMLElement>('.mantine-Badge-root')];
    if (!caixa || !status || !conta) throw new Error(`incomplete row ${key}`);
    return { item, caixa, status, conta };
  };

  it('paints edge, background and name badge — a different colour per conta', async () => {
    await renderLinhas([
      linha({ key: 'ml' }),
      linha({ key: 'sh', integracaoId: 'c2', integracaoNome: 'Shopee Oficial' }),
    ]);

    const ml = partes('ml');
    expect(ml.caixa.style.borderInlineStartColor).toBe('rgb(255, 230, 0)');
    expect(ml.caixa.style.backgroundColor).toBe('rgba(255, 230, 0, 0.1)');
    expect(ml.conta.style.backgroundColor).toBe('rgb(255, 230, 0)');
    expect(ml.conta.textContent).toBe('Loja ML');

    const sh = partes('sh');
    expect(sh.caixa.style.borderInlineStartColor).toBe('rgb(238, 77, 45)');
    expect(sh.caixa.style.backgroundColor).toBe('rgba(238, 77, 45, 0.1)');
    expect(sh.conta.style.backgroundColor).toBe('rgb(238, 77, 45)');
    expect(sh.conta.textContent).toBe('Shopee Oficial');
  });

  it('NEAR MISS — the outcome badge keeps its own colour, whatever the conta’s is', async () => {
    await renderLinhas([linha({ key: 'x', outcome: 'falha', mensagem: 'Recusado.' })]);

    const { status } = partes('x');
    expect(status.textContent).toBe('Erro');
    expect(status.getAttribute('style')).toContain('--mantine-color-red');
    expect(status.style.backgroundColor).toBe('');
  });

  it.each([
    ['a conta with no registered colour', { integracaoId: 'c3' }, 'Loja ML'],
    ['an id the lookup does not hold', { integracaoId: 'sumiu' }, 'Loja ML'],
    [
      'a row with no integração',
      { integracaoId: null, integracaoNome: null },
      'Integração desconhecida',
    ],
  ])('%s renders neutral and still says its name', async (_caso, over, nome) => {
    await renderLinhas([linha({ key: 'n', ...over })]);

    const { item, caixa, conta } = partes('n');
    expect(caixa.style.borderInlineStartColor).toBe('var(--mantine-color-default-border)');
    expect(caixa.style.backgroundColor).toBe('');
    expect(conta.style.backgroundColor).toBe('');
    expect(conta.textContent).toBe(nome);
    expect(item.textContent).toContain('Camiseta');
  });
});
