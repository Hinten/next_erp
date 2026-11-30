/**
 * The listings flows' shared figures: their values, the submission grammar's
 * edges, and every flow's own name BOUND to the one figure (read as text, so
 * this suite loads nothing of `estoque/` or `preco/`).
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  JANELA_VISIBILIDADE_LISTING_AMAZON_MS,
  MAX_REFS_GETALL_LISTING_AMAZON,
  MAX_UNIDADES_SKU_TAREFA_LISTING_AMAZON,
  REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX,
} from './constantesListing';

const fonte = (relativo: string) => readFileSync(new URL(relativo, import.meta.url), 'utf8');

describe('the listings flows’ shared figures', () => {
  it('the values: 15 minutes, 80 code units, 300 refs, and the grammar with NO flag (one shared object, a stateless `test`)', () => {
    expect(JANELA_VISIBILIDADE_LISTING_AMAZON_MS).toBe(15 * 60_000);
    expect(MAX_UNIDADES_SKU_TAREFA_LISTING_AMAZON).toBe(80);
    expect(MAX_REFS_GETALL_LISTING_AMAZON).toBe(300);
    expect(REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX.source).toBe(
      '^[\\x21-\\x39\\x3B-\\x7E]{1,128}$',
    );
    expect(REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX.flags).toBe('');
  });

  it('★ the submission grammar’s edges: visible ASCII but `:`, 1 to 128 (NEAR-MISSES: `:` between `9` and `;`, the space, DEL, empty, 129)', () => {
    const re = REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX;
    for (const aceito of ['!', '9', ';', '~', 's'.repeat(128)]) {
      expect(re.test(aceito), aceito).toBe(true);
    }
    for (const recusado of [':', ' ', '\x7F', '', 's'.repeat(129), 'a:b']) {
      expect(re.test(recusado), JSON.stringify(recusado)).toBe(false);
    }
    // Stateless: the same input answers the same twice in a row.
    expect([re.test('abc'), re.test('abc')]).toEqual([true, true]);
  });

  it('the module loads nothing: a pure module of any flow may bind it', () => {
    expect(fonte('./constantesListing.ts')).not.toMatch(/\bimport\b|\brequire\(/);
  });
});

describe('★ every flow’s own name is a BINDING of the one figure, never a second literal', () => {
  const LIGACOES = [
    [
      '../estoque/planoEstoque.ts',
      'JANELA_VISIBILIDADE_MS',
      'JANELA_VISIBILIDADE_LISTING_AMAZON_MS',
    ],
    [
      '../preco/planoPreco.ts',
      'JANELA_VISIBILIDADE_PRECO_AMAZON_MS',
      'JANELA_VISIBILIDADE_LISTING_AMAZON_MS',
    ],
    [
      '../estoque/tarefaEstoque.ts',
      'MAX_UNIDADES_SKU_TAREFA_ESTOQUE',
      'MAX_UNIDADES_SKU_TAREFA_LISTING_AMAZON',
    ],
    [
      '../estoque/tarefaEstoque.ts',
      'REFERENCIA_SUBMISSAO_REGEX',
      'REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX',
    ],
    [
      '../preco/tarefaPreco.ts',
      'MAX_UNIDADES_SKU_TAREFA_PRECO',
      'MAX_UNIDADES_SKU_TAREFA_LISTING_AMAZON',
    ],
    [
      '../preco/tarefaPreco.ts',
      'REFERENCIA_SUBMISSAO_PRECO_REGEX',
      'REFERENCIA_SUBMISSAO_LISTING_AMAZON_REGEX',
    ],
    [
      '../estoque/familiaEstoqueFirestore.ts',
      'MAX_REFS_GETALL_ESTOQUE_AMAZON',
      'MAX_REFS_GETALL_LISTING_AMAZON',
    ],
    [
      './avaliacaoLoteVinculos.ts',
      'MAX_REFS_GETALL_VINCULOS_AMAZON',
      'MAX_REFS_GETALL_LISTING_AMAZON',
    ],
  ] as const;

  /** The identifier `nome` is exported as, or `null` when it is not a plain binding. */
  const ligadoA = (texto: string, nome: string): string | null =>
    new RegExp(`^export const ${nome} = ([A-Za-z_$][\\w$]*);$`, 'm').exec(texto)?.[1] ?? null;

  it.each(LIGACOES)('%s: %s = %s', (arquivo, nome, compartilhado) => {
    expect(ligadoA(fonte(arquivo), nome)).toBe(compartilhado);
  });

  it('NEAR-MISS: a literal copy is not a binding, nor is a binding to another name', () => {
    expect(
      ligadoA('export const JANELA_VISIBILIDADE_MS = 900_000;\n', 'JANELA_VISIBILIDADE_MS'),
    ).toBe(null);
    expect(
      ligadoA(
        'export const JANELA_VISIBILIDADE_MS = JANELA_CONSENTIMENTO_PRECO_AMAZON_MS;\n',
        'JANELA_VISIBILIDADE_MS',
      ),
    ).not.toBe('JANELA_VISIBILIDADE_LISTING_AMAZON_MS');
  });
});
