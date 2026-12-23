import { describe, expect, it } from 'vitest';
import type { Proposal } from '@/lib/erp-mcp/console';
import { openLinks, productHref } from './presentation';

const base: Proposal = {
  id: 'c8802d3f-0a92-4a2f-9430-73e1284efdb1',
  revision: 1,
  tool: 'propor_alteracao_produto',
  status: 'review',
  createdAt: 1,
  updatedAt: 2,
  input: {},
  preview: {},
  warnings: [],
  confirmations: [],
  blocked: [],
  links: [],
};

describe('productHref', () => {
  it.each<[string, Partial<Proposal>, string | null]>([
    ['the server link', { links: ['/produtos/p1/editar'] }, '/produtos/p1/editar'],
    ['a server link without the suffix', { links: ['/produtos/p1'] }, '/produtos/p1/editar'],
    ['the preview', { preview: { produtoId: 'p2' } }, '/produtos/p2/editar'],
    ['the input', { input: { produtoId: 'p3' } }, '/produtos/p3/editar'],
    [
      'the owner of the photos',
      { tool: 'organizar_fotos', preview: { owner: 'product', id: 'p4' } },
      '/produtos/p4/editar',
    ],
    [
      'photos of a size chart',
      { tool: 'organizar_fotos', preview: { owner: 'chart', id: 't1' } },
      null,
    ],
    ['an id that is not a produto', { preview: { id: 'x' } }, null],
    ['an unsafe link', { links: ['//evil.test/produtos/p1', '/produtos/..%2fx'] }, null],
    ['an unsafe id', { input: { produtoId: '../login' } }, null],
  ])('reads %s', (_, patch, expected) => {
    expect(productHref({ ...base, ...patch })).toBe(expected);
  });

  it('has no page for a new produto until it is applied', () => {
    const created = { ...base, tool: 'propor_produto', links: ['/produtos/n1/editar'] };
    for (const status of [
      'draft',
      'review',
      'changes',
      'rejected',
      'conflict',
      'withdrawn',
    ] as const)
      expect(productHref({ ...created, status })).toBeNull();
    expect(productHref({ ...created, status: 'applied' })).toBe('/produtos/n1/editar');
  });
});

describe('openLinks', () => {
  it('names each page and lists the produto once', () => {
    expect(
      openLinks({
        ...base,
        input: { produtoId: 'p1' },
        links: ['/produtos/p1', '/medidas/t1', '/canais/mercado-livre/c1', 'javascript:void(0)'],
      }),
    ).toEqual([
      { href: '/produtos/p1/editar', label: 'Abrir produto' },
      { href: '/medidas/t1', label: 'Abrir tabela de medidas' },
      { href: '/canais/mercado-livre/c1', label: 'Abrir conta do Mercado Livre' },
    ]);
  });
});
