import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { WhatsappVinculoResumo } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import Page from './page';
import { nomeVinculo } from './motivoVinculo';

const { rows } = vi.hoisted(() => ({ rows: { items: [] as unknown[] } }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true, loading: false }) }));
vi.mock('@/components/collection-select/CollectionSelect', () => ({
  CollectionSelect: () => null,
}));
vi.mock('../_hooks/useWhatsappVinculos', () => ({
  useWhatsappVinculos: () => ({
    data: { pages: [{ items: rows.items, nextCursor: null }] },
    error: null,
    isLoading: false,
    hasNextPage: false,
  }),
}));

const row = (id: string, nome: string | null, telefone: string | null): WhatsappVinculoResumo => ({
  id,
  revision: 0,
  integracaoId: 'i1',
  integracaoNome: 'Loja',
  nome,
  telefone,
  bsuid: null,
  motivo: 'sem_cliente',
  ultimaMensagemEm: 10,
  quantidadeMensagens: 1,
  estado: 'aguardando',
  clienteId: null,
  conversaId: null,
});

afterEach(cleanup);

describe('contacts awaiting a cliente — list', () => {
  // Lucas, 2026-12-15: a contact whose profile name arrived empty rendered an
  // EMPTY link — the row's only way in — so it could not be opened at all.
  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['one character', '.'],
  ])('a %s name shows the phone and still opens the contact', (_, nome) => {
    rows.items = [row('p1', nome, '5511999998888')];
    render(
      <MantineTestProvider>
        <Page />
      </MantineTestProvider>,
    );
    const title = screen.getByRole('link', { name: '+55 (11) 99999-8888' });
    expect(title.getAttribute('href')).toBe('/chat/vinculos-whatsapp/p1');
    const vincular = screen.getByRole('link', { name: 'Vincular +55 (11) 99999-8888' });
    expect(vincular.getAttribute('href')).toBe('/chat/vinculos-whatsapp/p1');
  });

  it('every row has a Vincular button, real names included', () => {
    rows.items = [row('p1', 'Maria', '5511999998888'), row('p2', null, null)];
    render(
      <MantineTestProvider>
        <Page />
      </MantineTestProvider>,
    );
    expect(screen.getByRole('link', { name: 'Maria' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Contato sem nome' })).toBeTruthy();
    expect(screen.getAllByText('Vincular')).toHaveLength(2);
  });
});

describe('nomeVinculo', () => {
  it('keeps a real name and replaces placeholders, never returning an empty title', () => {
    expect(nomeVinculo({ nome: 'Jo', telefone: '5511999998888' })).toBe('Jo');
    expect(nomeVinculo({ nome: '👍🏽', telefone: '5511999998888' })).toBe('+55 (11) 99999-8888');
    expect(nomeVinculo({ nome: '.', telefone: null })).toBe('.');
    expect(nomeVinculo({ nome: '', telefone: null })).toBe('Contato sem nome');
  });
});
