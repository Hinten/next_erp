import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { consoleApi, formatTime, type Proposal } from '@/lib/erp-mcp/console';
import ReviewsPage from './page';

vi.mock('@/lib/erp-mcp/enabled', () => ({ ERP_MCP_ENABLED: true }));
vi.mock('@/lib/erp-mcp/useErpMcp', () => ({
  useErpMcp: () => ({ allowed: true, loading: false }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u' } }),
  usePermission: () => ({ allowed: false }),
}));
// The list is under test; these two pull in the product editor and Firebase.
vi.mock('./Review', () => ({ Review: () => null }));
vi.mock('./Photos', () => ({ Upload: () => null }));

const STORAGE_KEY = 'delfrance:revisoes:ordem';
const day = (n: number) => Date.UTC(2026, 11, n, 15);

function proposal(id: string, created: number, updated: number, more: Partial<Proposal> = {}) {
  return {
    id,
    revision: 1,
    tool: 'propor_produto',
    status: 'review',
    createdAt: day(created),
    updatedAt: day(updated),
    input: {},
    preview: { nome: id },
    warnings: [],
    confirmations: [],
    blocked: [],
    links: [],
    ...more,
  } satisfies Proposal;
}

// "Camisa antiga" is the oldest proposal and the one changed last.
const antiga = proposal('Camisa antiga', 1, 20);
const meio = proposal('Calça do meio', 5, 6, { status: 'applied' });
const nova = proposal('Camisa nova', 10, 11);

function mount(items: Proposal[]) {
  vi.spyOn(consoleApi, 'list').mockResolvedValue({ items });
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MantineTestProvider>
        <ReviewsPage />
      </MantineTestProvider>
    </QueryClientProvider>,
  );
  return { client, ...view };
}
const cards = () => screen.queryAllByRole('link');
const names = (items: Proposal[]) => items.map((p) => p.id);
async function expectOrder(items: Proposal[]) {
  await waitFor(() => {
    expect(
      cards().map((card) => new URL(card.getAttribute('href')!, 'http://x').searchParams.get('id')),
    ).toEqual(names(items));
  });
}
function choose(select: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: select }));
  fireEvent.click(screen.getByRole('option', { name: option }));
}
const orderSelect = () =>
  screen.getByRole<HTMLInputElement>('combobox', { name: 'Ordenar propostas' });

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('proposal list order', () => {
  it('defaults to last modification, whatever order the server sent', async () => {
    mount([nova, antiga, meio]);
    await expectOrder([antiga, nova, meio]);
    expect(orderSelect().value).toBe('Última modificação');
    expect(
      within(cards()[0]!).getByText('Modificada em ' + formatTime(antiga.updatedAt)),
    ).toBeTruthy();
    expect(screen.queryByText(/^Criada em/)).toBeNull();
  });

  it('sorts by creation, sending an old proposal changed recently to the end', async () => {
    const items = [antiga, nova, meio];
    const { client } = mount(items);
    await expectOrder([antiga, nova, meio]);
    choose('Ordenar propostas', 'Data de criação');
    await expectOrder([nova, meio, antiga]);
    expect(within(cards()[2]!).getByText('Criada em ' + formatTime(antiga.createdAt))).toBeTruthy();
    expect(screen.queryByText(/^Modificada em/)).toBeNull();
    // The cached response keeps the server's order.
    expect(client.getQueryData(['erpMcp', 'u', 'list'])).toEqual({ items: [antiga, nova, meio] });
  });

  it('keeps the chosen order with the status filter and the search', async () => {
    mount([antiga, nova, meio]);
    await expectOrder([antiga, nova, meio]);
    choose('Ordenar propostas', 'Data de criação');
    choose('Estado da proposta', 'Em revisão');
    await expectOrder([nova, antiga]);
    choose('Estado da proposta', 'Todos os estados');
    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar proposta' }), {
      target: { value: 'camisa' },
    });
    await expectOrder([nova, antiga]);
    choose('Ordenar propostas', 'Última modificação');
    await expectOrder([antiga, nova]);
  });

  it('breaks ties by the other date and then by the id', async () => {
    const b = proposal('b', 3, 4);
    const a = proposal('a', 3, 4);
    const c = proposal('c', 3, 9);
    mount([b, a, c]);
    await expectOrder([c, a, b]);
    choose('Ordenar propostas', 'Data de criação');
    await expectOrder([c, a, b]);
  });

  it('remembers the choice in this browser', async () => {
    const first = mount([antiga, nova, meio]);
    await expectOrder([antiga, nova, meio]);
    choose('Ordenar propostas', 'Data de criação');
    await expectOrder([nova, meio, antiga]);
    first.unmount();
    mount([antiga, nova, meio]);
    await expectOrder([nova, meio, antiga]);
    expect(orderSelect().value).toBe('Data de criação');
  });

  it('ignores an unknown stored order', async () => {
    window.localStorage.setItem(STORAGE_KEY, 'price');
    mount([nova, antiga, meio]);
    await expectOrder([antiga, nova, meio]);
    expect(orderSelect().value).toBe('Última modificação');
  });

  it('still sorts when the browser blocks storage', async () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    mount([antiga, nova, meio]);
    await expectOrder([antiga, nova, meio]);
    choose('Ordenar propostas', 'Data de criação');
    await expectOrder([nova, meio, antiga]);
  });
});

describe('proposal list limit', () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => proposal('p' + String(i).padStart(2, '0'), 1, 2));

  it('says the list is partial only when it is full', async () => {
    const full = mount(many(50));
    expect(
      await screen.findByText(/^A lista contém as 50 propostas modificadas por último/),
    ).toBeTruthy();
    full.unmount();
    mount(many(49));
    expect(await screen.findByText('49 de 49 propostas')).toBeTruthy();
    expect(screen.queryByText(/^A lista contém as/)).toBeNull();
  });
});
