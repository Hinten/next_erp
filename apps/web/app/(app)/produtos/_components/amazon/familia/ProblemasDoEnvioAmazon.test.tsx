import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_AMAZON,
  VIA_ENVIO_ESTOQUE_AMAZON,
} from '@delfrance/schemas';

import { linhasDaFamiliaAmazon, type FonteEnvioAmazon } from '@/lib/amazon/familia';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { ProblemasDoEnvioAmazon } from './ProblemasDoEnvioAmazon';

/**
 * One send's stored problem list on the family page (PR 11-c3). Each list is built by
 * `linhasDaFamiliaAmazon` from a stored doc, so the cap and the outcome are the real rules.
 * Every fixture is invented.
 */

const EM_MS = 1_800_000_000_000;

const problema = (n: number, campos: Record<string, unknown> = {}) => ({
  code: `TESTE-${String(n)}`,
  message: `Mensagem de teste ${String(n)}`,
  severity: 'ERROR',
  ...campos,
});
const problemas = (n: number) => Array.from({ length: n }, (_, i) => problema(i + 1));

const envioEstoque = (campos: Record<string, unknown> = {}) => ({
  via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
  emMs: EM_MS,
  quantidade: 3,
  resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado,
  submissionId: 'sub-1',
  problemas: [],
  ...campos,
});

/** The stock (or price) source of the one SKU of a doc holding `campos`. */
function fonte(campos: Record<string, unknown>, qual: 'estoque' | 'preco' = 'estoque') {
  const { linhas } = linhasDaFamiliaAmazon({
    raiz: { id: 'raiz', raw: { nome: 'Raiz' } },
    membros: [],
    docs: [
      {
        produtoId: 'raiz',
        linkId: 'l1',
        dados: { contaAmazonOuterRef: 'documents/integracao/conta-1', sku: 'SKU-1', ...campos },
      },
    ],
    contaId: 'conta-1',
  });
  return linhas[0]!.skus[0]![qual];
}

function mostrar(f: FonteEnvioAmazon, rotulo: 'estoque' | 'preço' = 'estoque', sku = 'SKU-1') {
  return render(
    <MantineTestProvider>
      <ProblemasDoEnvioAmazon fonte={f} rotulo={rotulo} sku={sku} />
    </MantineTestProvider>,
  );
}

const alternar = () => screen.getByRole('button', { name: /problemas do/ });
const entradas = () => screen.queryAllByTestId('problema-amazon').map((e) => e.textContent);

afterEach(cleanup);

describe('ProblemasDoEnvioAmazon', () => {
  it('starts closed: the toggle says how many, and no entry is on screen', () => {
    mostrar(fonte({ envioEstoqueAmazon: envioEstoque({ problemas: problemas(2) }) }));
    expect(alternar().textContent).toBe('Ver problemas do estoque (2)');
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    expect(alternar().getAttribute('aria-controls')).toBeNull();
    expect(entradas()).toEqual([]);
    expect(screen.queryByText(/TESTE-1/)).toBeNull();
  });

  it('opened, each entry shows its code, severity, message and attribute names', () => {
    const lista = [
      problema(1, { attributeNames: ['item_name', 'brand'] }),
      problema(2, { severity: 'WARNING' }),
    ];
    mostrar(fonte({ envioEstoqueAmazon: envioEstoque({ problemas: lista }) }));
    fireEvent.click(alternar());
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
    const lista1 = document.getElementById(alternar().getAttribute('aria-controls') ?? '');
    expect(lista1?.tagName).toBe('UL');
    expect(entradas()).toEqual([
      'Código: TESTE-1 · Gravidade: ERRORMensagem de teste 1Atributos: item_name, brand',
      'Código: TESTE-2 · Gravidade: WARNINGMensagem de teste 2',
    ]);
    expect(alternar().textContent).toBe('Ocultar problemas do estoque (2)');
  });

  it('NEAR-MISS: a second click closes it again', () => {
    mostrar(fonte({ envioEstoqueAmazon: envioEstoque({ problemas: problemas(1) }) }));
    fireEvent.click(alternar());
    fireEvent.click(alternar());
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    expect(entradas()).toEqual([]);
  });

  it('a message holding markup shows as text, never as HTML', () => {
    const { container } = mostrar(
      fonte({
        envioEstoqueAmazon: envioEstoque({
          problemas: [problema(1, { message: '<b>x</b>', code: '<i>TESTE-1</i>' })],
        }),
      }),
    );
    fireEvent.click(alternar());
    expect(screen.getByText('<b>x</b>')).toBeTruthy();
    expect(screen.getByText(/<i>TESTE-1<\/i>/)).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
  });

  it('NEAR-MISS: an entry with no code, severity, message or attributes says so, and lists no attribute', () => {
    mostrar(fonte({ envioEstoqueAmazon: envioEstoque({ problemas: [{}] }) }));
    fireEvent.click(alternar());
    expect(entradas()).toEqual(['Código: não informado · Gravidade: não informadaSem mensagem.']);
    expect(screen.queryByText(/Atributos/)).toBeNull();
  });

  it('the severity is Amazon’s own text, untranslated, a known one or not', () => {
    const lista = ['ERROR', 'WARNING', 'Erro?'].map((severity, i) => problema(i + 1, { severity }));
    mostrar(fonte({ envioEstoqueAmazon: envioEstoque({ problemas: lista }) }));
    fireEvent.click(alternar());
    expect(
      entradas().map((e) => /Gravidade: (ERROR|WARNING|Erro\?)Mensagem/.exec(e ?? '')?.[1]),
    ).toEqual(['ERROR', 'WARNING', 'Erro?']);
  });

  it("the toggle's accessible name adds the SKU to its text, since a page holds one per SKU", () => {
    mostrar(
      fonte({ envioEstoqueAmazon: envioEstoque({ problemas: problemas(2) }) }),
      'estoque',
      'SKU-7',
    );
    expect(alternar().getAttribute('aria-label')).toBe('Ver problemas do estoque (2) · SKU SKU-7');
    fireEvent.click(alternar());
    expect(alternar().getAttribute('aria-label')).toBe(
      'Ocultar problemas do estoque (2) · SKU SKU-7',
    );
  });

  it('NEAR-MISS: the same list under another SKU gets another name', () => {
    mostrar(
      fonte({ envioEstoqueAmazon: envioEstoque({ problemas: problemas(2) }) }),
      'estoque',
      'SKU-8',
    );
    expect(alternar().getAttribute('aria-label')).toBe('Ver problemas do estoque (2) · SKU SKU-8');
  });

  it('an entry wraps anywhere, so a long code never overflows the row', () => {
    const longo = 'X'.repeat(300);
    mostrar(
      fonte({ envioEstoqueAmazon: envioEstoque({ problemas: [problema(1, { code: longo })] }) }),
    );
    fireEvent.click(alternar());
    let atual: HTMLElement | null = screen.getByText(`Código: ${longo} · Gravidade: ERROR`);
    while (atual !== null && atual.style.overflowWrap !== 'anywhere') atual = atual.parentElement;
    expect(atual).not.toBeNull();
  });

  it(`a list at its cap (${String(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON)}) shows "10+" and lists every stored entry`, () => {
    mostrar(
      fonte({
        envioEstoqueAmazon: envioEstoque({
          problemas: problemas(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON),
        }),
      }),
    );
    expect(alternar().textContent).toBe('Ver problemas do estoque (10+)');
    fireEvent.click(alternar());
    expect(entradas()).toHaveLength(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON);
  });

  it('NEAR-MISS: a list of 9 shows "9"', () => {
    mostrar(
      fonte({
        envioEstoqueAmazon: envioEstoque({
          problemas: problemas(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON - 1),
        }),
      }),
    );
    expect(alternar().textContent).toBe('Ver problemas do estoque (9)');
  });

  it('a price list is named as the price send', () => {
    const envioPrecoAmazon = {
      via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
      emMs: EM_MS,
      oferta: { base: 10, minimo: 9, maximo: 11 },
      resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceitoComAvisos,
      submissionId: 'sub-2',
      problemas: [problema(1, { severity: 'WARNING' })],
    };
    mostrar(fonte({ envioPrecoAmazon }, 'preco'), 'preço');
    expect(alternar().textContent).toBe('Ver problemas do preço (1)');
  });

  it('NEAR-MISS: an empty list, a refusal with no detail, no outcome or an unreadable one ⇒ no toggle', () => {
    const semLista: FonteEnvioAmazon[] = [
      fonte({
        envioEstoqueAmazon: envioEstoque({ resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito }),
      }),
      fonte({ envioEstoqueAmazon: envioEstoque() }),
      fonte({}),
      fonte({ envioEstoqueAmazon: { emMs: 'ontem' } }),
    ];
    expect(semLista.map((f) => f.estado)).toEqual(['lida', 'lida', 'ausente', 'ilegivel']);
    for (const f of semLista) {
      const { container } = mostrar(f);
      expect(screen.queryByRole('button')).toBeNull();
      expect(container.querySelector('ul')).toBeNull();
      expect(screen.queryByText(/problemas/i)).toBeNull();
      cleanup();
    }
  });
});
