import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AMAZON_SUBMIT_STATUS } from '@delfrance/schemas';

import {
  linhasDaFamiliaAmazon,
  type LinhaFamiliaAmazon,
  type ProdutoLidoFamiliaAmazon,
} from '@/lib/amazon/familia';
import type { DocVinculoAmazon } from '@/lib/amazon/vinculo';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { ImportadosDoVinculoAmazon } from './ImportadosDoVinculoAmazon';

/**
 * The imported-fields block of a family-page row (PR 11-c3). Each row is built by
 * `linhasDaFamiliaAmazon` from stored docs, so the counter and the list come from the one reader
 * in `familia.ts`. Every fixture is invented.
 */

const RAIZ: ProdutoLidoFamiliaAmazon = { id: 'raiz', raw: { nome: 'Raiz' } };

const link = (
  linkId: string,
  campos: Record<string, unknown> = {},
  produtoId = 'raiz',
): DocVinculoAmazon => ({
  produtoId,
  linkId,
  dados: { contaAmazonOuterRef: 'documents/integracao/conta-1', sku: 'SKU-1', ...campos },
});
const problema = (n: number, campos: Record<string, unknown> = {}) => ({
  code: `TESTE-${String(n)}`,
  message: `Mensagem de teste ${String(n)}`,
  severity: 'ERROR',
  ...campos,
});

function linhaDe(
  docs: DocVinculoAmazon[],
  raiz = RAIZ,
  membros: ProdutoLidoFamiliaAmazon[] = [],
): LinhaFamiliaAmazon {
  return linhasDaFamiliaAmazon({ raiz, membros, docs, contaId: 'conta-1' }).linhas[0]!;
}

function mostrar(linha: LinhaFamiliaAmazon) {
  return render(
    <MantineTestProvider>
      <ImportadosDoVinculoAmazon linha={linha} />
    </MantineTestProvider>,
  );
}

const alternar = () => screen.getByRole('button', { name: /dados importados/ });
const contador = () => screen.queryByTestId('importados-da-linha')?.textContent ?? null;
/** Each listed doc, as its lines of text. */
const docs = () =>
  screen
    .queryAllByTestId('importado-doc')
    .map((doc) => [...doc.children].map((filho) => filho.textContent));
const entradas = () => screen.queryAllByTestId('importado-entrada').map((e) => e.textContent);

afterEach(cleanup);

describe('ImportadosDoVinculoAmazon', () => {
  it('one imported issue ⇒ open by default: the counter, the doc, its statuses as stored and the entry', () => {
    mostrar(
      linhaDe([
        link('l1', {
          issues: [problema(1, { attributeNames: ['item_name'] })],
          submitStatus: AMAZON_SUBMIT_STATUS.accepted,
          listingStatus: ['BUYABLE', 'DISCOVERABLE'],
        }),
      ]),
    );
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
    expect(alternar().textContent).toBe('Ocultar dados importados');
    expect(contador()).toBe('Importados (sem data): 1');
    expect(docs()).toEqual([
      [
        'SKU SKU-1 · documento l1',
        'Status de envio: ACCEPTED',
        'Status do anúncio: ["BUYABLE", "DISCOVERABLE"]',
        'Problemas importados: 1',
        'Código: TESTE-1 · Gravidade: ERRORMensagem de teste 1Atributos: item_name',
      ],
    ]);
  });

  it('INVALID with no imported issue ⇒ open by default, the counter says 0 and names the status', () => {
    mostrar(linhaDe([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.invalid, issues: [] })]));
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
    expect(contador()).toBe('Importados (sem data): 0 · status importado: inválido');
    expect(docs()).toEqual([
      [
        'SKU SKU-1 · documento l1',
        'Status de envio: INVALID',
        'Status do anúncio: não informado',
        'Problemas importados: 0',
      ],
    ]);
  });

  it('NEAR-MISS: issues [] and ACCEPTED ⇒ closed and no counter, but the toggle still opens the doc', () => {
    mostrar(linhaDe([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.accepted, issues: [] })]));
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    expect(alternar().getAttribute('aria-controls')).toBeNull();
    expect(alternar().textContent).toBe('Ver dados importados');
    expect(contador()).toBeNull();
    expect(docs()).toEqual([]);

    fireEvent.click(alternar());
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
    const bloco = document.getElementById(alternar().getAttribute('aria-controls') ?? '');
    expect(bloco?.textContent).toContain('Status de envio: ACCEPTED');
    expect(docs()[0]).toContain('Problemas importados: 0');
  });

  it('NEAR-MISS: a status that only looks like INVALID (other case, a space) ⇒ closed, shown as stored', () => {
    mostrar(
      linhaDe([
        link('l1', { submitStatus: 'invalid', issues: [] }),
        link('l2', { submitStatus: ' INVALID', issues: [] }),
        link('l3', { submitStatus: 'INVALID ', issues: [] }),
      ]),
    );
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    expect(contador()).toBeNull();
    fireEvent.click(alternar());
    // A browser hides a space at either end: the quotes and the note keep it on screen.
    expect(docs().map((linhas) => linhas[1])).toEqual([
      'Status de envio: invalid',
      'Status de envio: “ INVALID” (com espaço nas pontas)',
      'Status de envio: “INVALID ” (com espaço nas pontas)',
    ]);
  });

  it('a SKU with a space at either end is quoted and named in the doc header, as in the SKU list', () => {
    mostrar(
      linhaDe([
        link('l1', { issues: [problema(1)] }),
        link('l2', { sku: 'SKU-1 ', issues: [problema(2)] }),
      ]),
    );
    expect(docs().map((linhas) => linhas[0])).toEqual([
      'SKU SKU-1 · documento l1',
      'SKU “SKU-1 ” (com espaço nas pontas) · documento l2',
    ]);
  });

  it('an entry the issue schema cannot read is listed as unreadable, never hidden, and counts', () => {
    mostrar(linhaDe([link('l1', { issues: ['texto', { code: 123 }, null, problema(1)] })]));
    expect(contador()).toBe('Importados (sem data): 4');
    expect(entradas()).toEqual([
      'Entrada ilegível: "texto"',
      'Entrada ilegível: {"code": 123}',
      'Entrada ilegível: null',
      'Código: TESTE-1 · Gravidade: ERRORMensagem de teste 1',
    ]);
  });

  it('an object with no issue field shows what it stores, never a blank issue', () => {
    mostrar(linhaDe([link('l1', { issues: [{ codigo: 'TESTE-1', mensagem: 'texto' }, {}] })]));
    expect(contador()).toBe('Importados (sem data): 2');
    expect(entradas()).toEqual([
      'Entrada ilegível: {"codigo": "TESTE-1", "mensagem": "texto"}',
      'Entrada ilegível: {}',
    ]);
    expect(screen.queryByText(/Sem mensagem/)).toBeNull();
  });

  it('NEAR-MISS: stored values that differ only in their quotes never print the same', () => {
    mostrar(
      linhaDe([
        link('l1', { issues: ['null', null, 'a, b', ['a', 'b'], [''], []] }),
        link('l2', { listingStatus: [''] }),
        link('l3', { listingStatus: [] }),
      ]),
    );
    expect(entradas()).toEqual([
      'Entrada ilegível: "null"',
      'Entrada ilegível: null',
      'Entrada ilegível: "a, b"',
      'Entrada ilegível: ["a", "b"]',
      'Entrada ilegível: [""]',
      'Entrada ilegível: []',
    ]);
    expect(docs().map((linhas) => linhas[2])).toEqual([
      'Status do anúncio: não informado',
      'Status do anúncio: [""]',
      'Status do anúncio: []',
    ]);
  });

  it('the counter is the number of entries the block lists, over every doc of the row', () => {
    mostrar(
      linhaDe([
        link('l1', { issues: [problema(1)] }),
        link('l2', { sku: 'SKU-2', issues: [problema(2), 'texto'] }),
        link('l3', { issues: [problema(3)], contaAmazonOuterRef: 'documents/integracao/conta-2' }),
      ]),
    );
    expect(contador()).toBe('Importados (sem data): 3');
    expect(entradas()).toHaveLength(3);
    expect(docs().map((linhas) => linhas[0])).toEqual([
      'SKU SKU-1 · documento l1',
      'SKU SKU-2 · documento l2',
    ]);
  });

  it('older stored shapes never throw: one object or one string as issues, [] or a string as listingStatus, objects and class values', () => {
    const profundo = { a: { b: { c: { d: 1 } } } };
    const longa = Array.from({ length: 25 }, () => 'X');
    mostrar(
      linhaDe([
        link('l1', { issues: null, listingStatus: [] }),
        link('l2', { issues: 'texto solto', submitStatus: 7 }),
        link('l3', { issues: { code: 'TESTE-2' }, listingStatus: 'BUYABLE' }),
        link('l4', { submitStatus: profundo, listingStatus: new Date(0) }),
        link('l5', { submitStatus: '', listingStatus: longa }),
      ]),
    );
    expect(contador()).toBe('Importados (sem data): 2');
    expect(docs().map((linhas) => linhas.slice(1, 4))).toEqual([
      ['Status de envio: não informado', 'Status do anúncio: []', 'Problemas importados: 0'],
      ['Status de envio: 7', 'Status do anúncio: não informado', 'Problemas importados: 1'],
      ['Status de envio: não informado', 'Status do anúncio: BUYABLE', 'Problemas importados: 1'],
      [
        'Status de envio: {"a": {"b": {"c": …}}}',
        'Status do anúncio: (valor não textual)',
        'Problemas importados: 0',
      ],
      [
        'Status de envio: “”',
        `Status do anúncio: [${Array.from({ length: 20 }, () => '"X"').join(', ')}, …]`,
        'Problemas importados: 0',
      ],
    ]);
    expect(entradas()).toEqual([
      'Entrada ilegível: "texto solto"',
      'Código: TESTE-2 · Gravidade: não informadaSem mensagem.',
    ]);
  });

  it('stored markup shows as text, never as HTML', () => {
    const { container } = mostrar(
      linhaDe([link('l1', { issues: [problema(1, { message: '<b>x</b>' }), '<i>y</i>'] })]),
    );
    expect(screen.getByText('<b>x</b>')).toBeTruthy();
    expect(screen.getByText('Entrada ilegível: "<i>y</i>"')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();
    expect(container.querySelector('i')).toBeNull();
  });

  it('a merged row names the produto of each doc, since a doc id can repeat', () => {
    const raiz = { id: 'raiz', raw: { nome: 'Raiz', paiId: null, filhoUnicoId: 'f1' } };
    const linha = linhaDe(
      [link('l1', { issues: [problema(1)] }), link('l1', { issues: [problema(2)] }, 'f1')],
      raiz,
      [{ id: 'f1', raw: { nome: 'Raiz', paiId: 'raiz' } }],
    );
    expect(linha.papel).toBe('raiz-e-membro');
    mostrar(linha);
    expect(docs().map((linhas) => linhas[0])).toEqual([
      'SKU SKU-1 · produto raiz · documento l1',
      'SKU SKU-1 · produto f1 · documento l1',
    ]);
  });

  it('NEAR-MISS: a row with no imported field shows nothing at all', () => {
    const { container } = mostrar(linhaDe([link('l1')]));
    expect(screen.queryByRole('button')).toBeNull();
    expect(contador()).toBeNull();
    expect(container.querySelector('[data-testid="importado-doc"]')).toBeNull();
  });

  it('read again with an INVALID doc, a block the operator never touched opens, and closes once it is gone', () => {
    const aceito = linhaDe([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.accepted })]);
    const invalido = linhaDe([
      link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.accepted }),
      link('l2', { sku: 'SKU-2', submitStatus: AMAZON_SUBMIT_STATUS.invalid }),
    ]);
    const { rerender } = mostrar(aceito);
    const trocar = (linha: LinhaFamiliaAmazon) =>
      rerender(
        <MantineTestProvider>
          <ImportadosDoVinculoAmazon linha={linha} />
        </MantineTestProvider>,
      );
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    trocar(invalido);
    expect(contador()).toBe('Importados (sem data): 0 · status importado: inválido');
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
    trocar(aceito);
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
  });

  it('NEAR-MISS: once the operator opens or closes the block, a new reading keeps that choice', () => {
    const aceito = linhaDe([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.accepted })]);
    const invalido = linhaDe([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.invalid })]);
    const { rerender } = mostrar(invalido);
    fireEvent.click(alternar());
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    rerender(
      <MantineTestProvider>
        <ImportadosDoVinculoAmazon
          linha={linhaDe([
            link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.invalid, issues: [problema(1)] }),
          ])}
        />
      </MantineTestProvider>,
    );
    expect(alternar().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(alternar());
    rerender(
      <MantineTestProvider>
        <ImportadosDoVinculoAmazon linha={aceito} />
      </MantineTestProvider>,
    );
    expect(alternar().getAttribute('aria-expanded')).toBe('true');
  });

  it("the toggle's accessible name names the row, since a page holds one per row", () => {
    mostrar(linhaDe([link('l1', { issues: [problema(1)] })]));
    expect(alternar().getAttribute('aria-label')).toBe('Ocultar dados importados · Raiz');
    expect(alternar().textContent).toBe('Ocultar dados importados');
  });

  it('NEAR-MISS: a row stored with no nome is named by its produtos', () => {
    mostrar(linhaDe([link('l1', { issues: [problema(1)] })], { id: 'raiz', raw: {} }));
    expect(alternar().getAttribute('aria-label')).toBe('Ocultar dados importados · raiz');
  });

  it('stored text wraps anywhere, so a long code never overflows the row', () => {
    const longo = 'X'.repeat(300);
    mostrar(linhaDe([link('l1', { issues: [problema(1, { code: longo }), longo] })]));
    for (const texto of [`Código: ${longo} · Gravidade: ERROR`, `Entrada ilegível: "${longo}"`]) {
      expect(quebraTudo(screen.getByText(texto))).toBe(true);
    }
  });

  it('NEAR-MISS: the counter, which holds no stored text, is not in a wrapping box', () => {
    mostrar(linhaDe([link('l1', { issues: [problema(1)] })]));
    expect(quebraTudo(screen.getByTestId('importados-da-linha'))).toBe(false);
  });
});

/** The element or an ancestor of it wraps its text anywhere. */
function quebraTudo(el: HTMLElement): boolean {
  for (let atual: HTMLElement | null = el; atual !== null; atual = atual.parentElement) {
    if (atual.style.overflowWrap === 'anywhere') return true;
  }
  return false;
}
