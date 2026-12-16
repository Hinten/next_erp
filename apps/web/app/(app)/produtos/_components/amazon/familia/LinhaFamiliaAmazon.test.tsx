import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import {
  AMAZON_SUBMIT_STATUS,
  FONTE_VALOR_FICHA_AMAZON,
  MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON,
  PAPEL_FICHA_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_AMAZON,
  VIA_ENVIO_ESTOQUE_AMAZON,
} from '@delfrance/schemas';

import { linhasDaFamiliaAmazon, type ProdutoLidoFamiliaAmazon } from '@/lib/amazon/familia';
import type { DocVinculoAmazon } from '@/lib/amazon/vinculo';
import { formatarInstanteJob } from '@/lib/marketplace/contaJobs/cadencia';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { LinhaFamiliaAmazon } from './LinhaFamiliaAmazon';

/**
 * One row of the family page (PR 11-c2): what it prints of the rows `linhasDaFamiliaAmazon`
 * builds. The rules themselves are pinned in `lib/amazon/familia.test.ts`. Every fixture is
 * invented.
 */

const EM_MS = 1_800_000_000_000;
const RAIZ: ProdutoLidoFamiliaAmazon = { id: 'raiz', raw: { nome: 'Raiz', sku: 'ERP-1' } };

const link = (linkId: string, campos: Record<string, unknown> = {}): DocVinculoAmazon => ({
  produtoId: 'raiz',
  linkId,
  dados: { contaAmazonOuterRef: 'documents/integracao/conta-1', sku: 'SKU-1', ...campos },
});
const problemas = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    code: `TESTE-${String(i + 1)}`,
    message: `Mensagem de teste ${String(i + 1)}`,
    severity: 'ERROR',
  }));
const estoque = (campos: Record<string, unknown> = {}) => ({
  via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
  emMs: EM_MS,
  quantidade: 3,
  resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.aceito,
  submissionId: 'sub-1',
  problemas: [],
  ...campos,
});
const recusado = (n: number, campos: Record<string, unknown> = {}) =>
  estoque({
    resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado,
    problemas: problemas(n),
    ...campos,
  });

function mostrar(docs: DocVinculoAmazon[], raiz = RAIZ, membros: ProdutoLidoFamiliaAmazon[] = []) {
  const { linhas } = linhasDaFamiliaAmazon({ raiz, membros, docs, contaId: 'conta-1' });
  render(
    <MantineTestProvider>
      {linhas.map((linha) => (
        <LinhaFamiliaAmazon key={linha.produtoIds.join('+')} linha={linha} />
      ))}
    </MantineTestProvider>,
  );
  return linhas;
}

const total = () => screen.getByTestId('problemas-da-linha').textContent;
const fonte = (rotulo: 'Estoque' | 'Preço') =>
  screen.getByText((_, el) => el?.tagName === 'P' && el.textContent?.startsWith(rotulo) === true)
    .textContent;

afterEach(cleanup);

describe('LinhaFamiliaAmazon', () => {
  it('a count of 0 prints "0", never "sem problemas"', () => {
    mostrar([link('l1', { envioEstoqueAmazon: estoque() })]);
    expect(total()).toBe('Problemas: 0');
    expect(screen.queryByText(/sem problemas/i)).toBeNull();
  });

  it('NEAR-MISS: a refused send with 2 problems prints "2"', () => {
    mostrar([link('l1', { envioEstoqueAmazon: recusado(2) })]);
    expect(total()).toBe('Problemas: 2');
  });

  it('a read outcome shows its state, its send date and its count', () => {
    mostrar([link('l1', { envioEstoqueAmazon: recusado(2) })]);
    expect(fonte('Estoque')).toBe(
      `Estoque: Recusado · Envio de ${formatarInstanteJob(EM_MS, { comAno: true })} · problemas: 2`,
    );
    expect(fonte('Preço')).toBe('Preço: nenhum envio guardado · problemas: 0');
  });

  it('NEAR-MISS: an instant no date can hold ⇒ "data ilegível", and the row still renders', () => {
    mostrar([link('l1', { envioEstoqueAmazon: estoque({ emMs: 8.64e15 + 1 }) })]);
    expect(fonte('Estoque')).toBe('Estoque: Aceito · Envio com data ilegível · problemas: 0');
  });

  it('an uncertain send counts 0 and says so; a refusal with no detail counts 1', () => {
    mostrar([
      link('l1', {
        envioEstoqueAmazon: estoque({
          resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.incerto,
          submissionId: null,
        }),
      }),
      link('l2', { sku: 'SKU-2', envioEstoqueAmazon: recusado(0) }),
    ]);
    const [sku1, sku2] = screen.getAllByTestId('sku-amazon');
    expect(within(sku1!).getByText(/^Estoque:/).textContent).toMatch(
      /^Estoque: Sem resposta confirmada · .* · problemas: 0$/,
    );
    expect(within(sku2!).getByText(/^Estoque:/).textContent).toMatch(
      /^Estoque: Recusado sem detalhe · .* · problemas: 1$/,
    );
    expect(total()).toBe('Problemas: 1');
  });

  it('an unreadable outcome beside a readable one is a marker on the line, outside the count', () => {
    mostrar([
      link('l1', { envioEstoqueAmazon: recusado(2) }),
      link('l2', { envioEstoqueAmazon: { emMs: 'ontem' } }),
    ]);
    expect(fonte('Estoque')).toMatch(
      /· problemas: 2 · 1 resultado\(s\) ilegível\(is\) em outros documentos$/,
    );
    expect(total()).toBe('Problemas: 2');
  });

  it('an unreadable outcome counts 1, with its text', () => {
    mostrar([link('l1', { envioPrecoAmazon: { emMs: 'ontem' } })]);
    expect(fonte('Preço')).toBe('Preço: O resultado guardado não pôde ser lido · problemas: 1');
    expect(total()).toBe('Problemas: 1');
  });

  it(`a list at its cap (${String(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON)}) prints "10+"`, () => {
    mostrar([link('l1', { envioEstoqueAmazon: recusado(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON) })]);
    expect(fonte('Estoque')).toMatch(/problemas: 10\+$/);
    expect(total()).toBe('Problemas: 10+');
  });

  it(`a price list at its cap (${String(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON)}) marks the row count too`, () => {
    const preco = {
      via: VIA_ENVIO_ESTOQUE_AMAZON.patch,
      emMs: EM_MS,
      oferta: { base: 10, minimo: 9, maximo: 11 },
      resultado: RESULTADO_ENVIO_ESTOQUE_AMAZON.recusado,
      submissionId: 'sub-2',
      problemas: problemas(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON),
    };
    mostrar([link('l1', { envioPrecoAmazon: preco })]);
    expect(fonte('Preço')).toMatch(/problemas: 10\+$/);
    expect(total()).toBe('Problemas: 10+');
  });

  it('NEAR-MISS: one below the cap prints the plain count', () => {
    mostrar([link('l1', { envioEstoqueAmazon: recusado(MAX_PROBLEMAS_ENVIO_ESTOQUE_AMAZON - 1) })]);
    expect(total()).toBe('Problemas: 9');
  });

  it('one entry per exact SKU, with its document count; a space at an end is shown, never hidden', () => {
    mostrar([link('l1'), link('l2'), link('l3', { sku: 'SKU-1 ' })]);
    expect(screen.getAllByTestId('sku-amazon').map((s) => s.firstChild?.textContent)).toEqual([
      'SKU SKU-1 · 2 documentos',
      'SKU “SKU-1 ” (com espaço nas pontas)',
    ]);
  });

  it('NEAR-MISS: a row with no SKU of this conta says "sem anúncio"', () => {
    mostrar([link('l1', { contaAmazonOuterRef: 'documents/integracao/conta-2' })]);
    expect(screen.getByText('sem anúncio')).toBeTruthy();
    expect(total()).toBe('Problemas: 0');
  });

  it('imported issues get their own counter, outside the issue count', () => {
    mostrar([link('l1', { issues: [{ code: 'TESTE-1', severity: 'ERROR' }] })]);
    expect(screen.getByTestId('importados-da-linha').textContent).toBe('Importados (sem data): 1');
    expect(total()).toBe('Problemas: 0');
  });

  it('an imported INVALID status shows the counter even with no imported issue', () => {
    mostrar([link('l1', { submitStatus: AMAZON_SUBMIT_STATUS.invalid })]);
    expect(screen.getByTestId('importados-da-linha').textContent).toBe(
      'Importados (sem data): 0 · status importado: inválido',
    );
  });

  it('NEAR-MISS: no imported field ⇒ no counter', () => {
    mostrar([link('l1', { submitStatus: 'ACCEPTED', issues: [] })]);
    expect(screen.queryByTestId('importados-da-linha')).toBeNull();
  });

  it('docs with no SKU show their kind, and an unreadable one its reason in words', () => {
    const valores = { item_name: { valor: '"Azul"', fonte: FONTE_VALOR_FICHA_AMAZON.editado } };
    const ficha = { papel: PAPEL_FICHA_AMAZON.sku, versao: 1, productType: 'TIPO_TESTE', valores };
    mostrar([
      link('familia-conta-1', { sku: null }),
      link('rascunho-conta-1', { sku: null, ficha }),
      link('familia-conta-2', { sku: null }),
    ]);
    expect(screen.getByText('Ilegível (sem ficha) · documento familia-conta-1')).toBeTruthy();
    expect(screen.getByText('Rascunho · documento rascunho-conta-1')).toBeTruthy();
    expect(screen.queryByText(/familia-conta-2/)).toBeNull();
  });

  it('conta-less and unrecognised docs are noted on the row, outside the count', () => {
    mostrar([
      link('l1', { contaAmazonOuterRef: 123 }),
      { produtoId: 'raiz', linkId: 'abc', dados: {} },
    ]);
    expect(screen.getByText('1 documento(s) sem conta legível')).toBeTruthy();
    expect(screen.getByText('1 documento(s) sem formato reconhecido')).toBeTruthy();
    expect(total()).toBe('Problemas: 0');
  });

  it('NEAR-MISS: no such doc ⇒ no note', () => {
    mostrar([link('l1')]);
    expect(screen.queryByText(/sem conta legível|sem formato reconhecido/)).toBeNull();
  });

  it('a merged family of one is one row, "Pai e membro único"; a kit says so', () => {
    const raiz = {
      id: 'raiz',
      raw: { nome: 'Raiz', paiId: null, filhoUnicoId: 'f1', ehKit: true },
    };
    const linhas = mostrar([], raiz, [{ id: 'f1', raw: { nome: 'Raiz', paiId: 'raiz' } }]);
    expect(linhas).toHaveLength(1);
    expect(screen.getByText('Pai e membro único')).toBeTruthy();
    expect(screen.getByText('Kit')).toBeTruthy();
  });

  it('NEAR-MISS: a kit flag that is not exactly true is no kit', () => {
    mostrar([], { id: 'raiz', raw: { nome: 'Raiz', ehKit: 'true' } });
    expect(screen.queryByText('Kit')).toBeNull();
  });
});
