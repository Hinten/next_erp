import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { clienteSchema } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { ClientePicker } from './ClientePicker';
import { clientePhoneSearchShapes, describeClienteOption } from './clientePhoneSearch';

const mocks = vi.hoisted(() => ({
  pipelineSupported: true,
  primaryRows: [] as Array<{ id: string; data: unknown }>,
  phoneRows: [] as Array<{ id: string; data: unknown }>,
  lookup: vi.fn(),
  pipeline: vi.fn(),
  clientePermissions: 0n,
}));
const db = getFirestore(
  initializeApp({ projectId: 'demo-cliente-picker' }, 'cliente-picker'),
  'default',
);
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => db }));
vi.mock('@/lib/auth', () => ({
  usePermission: (bit: bigint) => ({ allowed: (mocks.clientePermissions & bit) === bit }),
}));
vi.mock('./ClienteQuickCreateModal', () => ({ ClienteQuickCreateModal: () => null }));
vi.mock('@/lib/data/clienteCollection', () => ({
  clienteCollection: { ref: () => ({ collection: 'clientes' }), resolvePath: () => 'clientes' },
}));
// The phone matches: the history lookup answers with `phoneRows`, the
// principal-phone lookup with nothing — the case the search exists for.
vi.mock('@/lib/data/lookupByValue', () => ({
  lookupByValue: (
    _db: unknown,
    spec: { source: { collection: { resolvePath: () => string } }; where: { field: string } },
  ) => {
    // Recorded with the collection's PATH, so the assertion reads as the query.
    mocks.lookup({ ...spec, source: spec.source.collection.resolvePath() });
    return Promise.resolve(spec.where.field === 'telefonesAdicionais' ? mocks.phoneRows : []);
  },
}));
vi.mock('@delfrance/data', async (load) => ({
  ...(await load<typeof import('@delfrance/data')>()),
  isPipelineSupported: () => mocks.pipelineSupported,
  buildPipeline: (_db: unknown, spec: unknown) => {
    mocks.pipeline(spec);
    return spec;
  },
  buildQuery: () => ({ kind: 'fallback' }),
  orderByField: () => ({}),
  whereOp: () => ({}),
  limit: () => ({}),
}));
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: () => ({ data: undefined }),
  usePipelineSnapshot: () => ({ data: mocks.primaryRows }),
  useSnapshot: () => ({ data: mocks.primaryRows, loading: false }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pipelineSupported = true;
  mocks.primaryRows = [];
  mocks.phoneRows = [];
  mocks.clientePermissions = 0n;
  localStorage.clear();
});
afterEach(cleanup);

describe('customer record link', () => {
  const linkName = 'Abrir cadastro do cliente em nova aba';

  it.each([
    { disabled: false, value: 'documents/clientes/cliente-123' },
    { disabled: true, value: 'clientes/cliente-123' },
  ])('opens the selected customer in a new tab (disabled=$disabled)', ({ disabled, value }) => {
    mocks.clientePermissions = PERM.cliente.read;
    render(
      <MantineTestProvider>
        <ClientePicker
          fieldName="clientePedidoOuterRef"
          value={value}
          onChange={vi.fn()}
          disabled={disabled}
          showCustomerLink
        />
      </MantineTestProvider>,
    );

    const link = screen.getByRole('link', { name: linkName });
    expect(link.getAttribute('href')).toBe('/clientes/cliente-123');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByLabelText('Limpar') !== null).toBe(!disabled);
  });

  it.each([
    { name: 'no selection', value: null, canRead: true, enabled: true },
    { name: 'a malformed reference', value: 'documents/clientes', canRead: true, enabled: true },
    {
      name: 'a foreign reference',
      value: 'documents/produtos/cliente-123',
      canRead: true,
      enabled: true,
    },
    {
      name: 'no read permission',
      value: 'documents/clientes/cliente-123',
      canRead: false,
      enabled: true,
    },
    {
      name: 'a picker without the opt-in',
      value: 'documents/clientes/cliente-123',
      canRead: true,
      enabled: false,
    },
  ])('hides the link with $name', ({ value, canRead, enabled }) => {
    mocks.clientePermissions = canRead ? PERM.cliente.read : 0n;
    render(
      <MantineTestProvider>
        <ClientePicker
          fieldName="clientePedidoOuterRef"
          value={value}
          onChange={vi.fn()}
          showCustomerLink={enabled}
        />
      </MantineTestProvider>,
    );

    expect(screen.queryByRole('link', { name: linkName })).toBeNull();
  });
});

describe('manual cliente phone search', () => {
  it('matches full national/formatted numbers while keeping ninth-digit and international identities distinct', () => {
    expect(clientePhoneSearchShapes('(11) 99999-8888')).toContain('5511999998888');
    expect(clientePhoneSearchShapes('+55 11 99999-8888')).toContain('5511999998888');
    expect(clientePhoneSearchShapes('(11) 9999-8888')).not.toContain('5511999998888');
    expect(clientePhoneSearchShapes('+1 415 555 2671')).toEqual(['14155552671']);
    expect(clientePhoneSearchShapes('14155552671')).toContain('5514155552671');
    expect(clientePhoneSearchShapes('99999')).toEqual([]);
    expect(clientePhoneSearchShapes('Maria 11999998888')).toEqual([]);
  });

  it('labels matching history without presenting it as the principal', () => {
    const data = clienteSchema.parse({
      nome: 'Maria',
      cpf_cnpj: '52998224725',
      telefone: '5511888887777',
      telefonesAdicionais: ['5511999998888'],
    });
    expect(describeClienteOption(data, '(11) 99999-8888')).toContain('Histórico inativo');
    expect(describeClienteOption(data, '(11) 99999-8888')).toContain(
      'Principal: +55 (11) 88888-7777',
    );
    expect(describeClienteOption(data, '(11) 9999-8888')).not.toContain('Histórico inativo');
    expect(describeClienteOption(data, 'Maria')).not.toContain('Histórico inativo');
  });

  it.each([
    { name: 'absent', history: {} },
    { name: 'null', history: { telefonesAdicionais: null } },
  ])('selects a raw legacy cliente with $name phone history', ({ history }) => {
    // Pipeline snapshots return raw Firestore rows, without schema defaults.
    mocks.primaryRows = [
      {
        id: 'legacy-cliente',
        data: {
          nome: 'Cliente legado',
          cpf_cnpj: '52998224725',
          telefone: null,
          ...history,
        },
      },
    ];
    const change = vi.fn();
    render(
      <MantineTestProvider>
        <ClientePicker
          fieldName="legacy-cliente-test"
          value={null}
          onChange={change}
          allowCreate={false}
        />
      </MantineTestProvider>,
    );
    fireEvent.click(screen.getByRole('combobox', { name: 'Cliente' }));
    const option = screen.getByRole('option', { name: /Cliente legado/ });
    expect(option.textContent).toContain('52998224725');
    expect(option.textContent).toContain('Sem telefone principal');
    expect(option.textContent).not.toContain('Histórico inativo');
    fireEvent.click(option);
    expect(change).toHaveBeenCalledWith(
      'documents/clientes/legacy-cliente',
      expect.objectContaining({ label: 'Cliente legado' }),
    );
  });

  it.each([true, false])(
    'finds an inactive phone beyond the initial list, deduplicates and requires selection (pipelines=%s)',
    async (pipelines) => {
      mocks.pipelineSupported = pipelines;
      const row = {
        id: 'old-contact',
        data: clienteSchema.parse({
          nome: 'Maria da Silva',
          cpf_cnpj: '52998224725',
          telefone: '5511888887777',
          telefonesAdicionais: ['5511999998888'],
        }),
      };
      const change = vi.fn();
      const view = render(
        <MantineTestProvider>
          <ClientePicker
            fieldName="phone-search-test"
            value={null}
            onChange={change}
            allowCreate={false}
          />
        </MantineTestProvider>,
      );
      const input = screen.getByRole('combobox', { name: 'Cliente' });
      fireEvent.click(input);
      expect(screen.queryByRole('option', { name: /Maria da Silva/ })).toBeNull();
      mocks.phoneRows = [row];
      // Mantine treats changes to an unfocused Select as autofill.
      act(() => input.focus());
      fireEvent.change(input, { target: { value: '(11) 99999-8888' } });
      // Two one-shot lookups, one per field: an OR across the two fields
      // full-scans `clientes` on Firestore Enterprise, even as a pipeline.
      await waitFor(() => expect(mocks.lookup).toHaveBeenCalledTimes(2));
      expect(mocks.lookup.mock.calls.map(([spec]) => spec as unknown)).toEqual([
        {
          source: 'clientes',
          where: { field: 'telefone', op: 'in', value: ['11999998888', '5511999998888'] },
          limit: 15,
        },
        {
          source: 'clientes',
          where: {
            field: 'telefonesAdicionais',
            op: 'array-contains-any',
            value: ['11999998888', '5511999998888'],
          },
          limit: 15,
        },
      ]);
      await waitFor(() =>
        expect(screen.getAllByRole('option', { name: /Maria da Silva/ })).toHaveLength(1),
      );
      mocks.primaryRows = [row];
      view.rerender(
        <MantineTestProvider>
          <ClientePicker
            fieldName="phone-search-test"
            value={null}
            onChange={change}
            allowCreate={false}
          />
        </MantineTestProvider>,
      );
      expect(screen.getAllByRole('option', { name: /Maria da Silva/ })).toHaveLength(1);
      expect(screen.getByText(/Histórico inativo/)).toBeTruthy();
      expect(screen.getByText(/52998224725/)).toBeTruthy();
      expect(change).not.toHaveBeenCalled();
      if (pipelines) {
        expect(mocks.pipeline).toHaveBeenLastCalledWith(
          expect.objectContaining({
            search: {
              fields: ['nome', 'cpf_cnpj', 'idEstrangeiro', 'email', 'telefone'],
              term: '(11) 99999-8888',
            },
          }),
        );
      }
      fireEvent.click(screen.getByRole('option', { name: /Maria da Silva/ }));
      expect(change).toHaveBeenCalledWith(
        'documents/clientes/old-contact',
        expect.objectContaining({ label: 'Maria da Silva' }),
      );
      view.unmount();
    },
  );

  it('does not query historical numbers for a name or partial phone', async () => {
    render(
      <MantineTestProvider>
        <ClientePicker
          fieldName="name-search-test"
          value={null}
          onChange={() => {}}
          allowCreate={false}
        />
      </MantineTestProvider>,
    );
    const input = screen.getByRole('combobox', { name: 'Cliente' });
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'Maria' } });
    await waitFor(() =>
      expect(mocks.pipeline).toHaveBeenLastCalledWith(
        expect.objectContaining({
          search: expect.objectContaining({ term: 'Maria' }),
        }),
      ),
    );
    expect(mocks.lookup).not.toHaveBeenCalled();
  });
});
