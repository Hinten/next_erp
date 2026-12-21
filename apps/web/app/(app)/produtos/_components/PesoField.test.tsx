import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import { SectionTabs, type FieldRenderProps } from '@delfrance/ui';
import { dimensoesDoKit } from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { QUERY_DEFAULT_OPTIONS } from '@/lib/query/QueryProvider';
import { AVISO_KIT_SEM_DIMENSOES, dimensaoRenderInput, pesoRenderInput } from './PesoField';

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: vi.fn() }));
const batchMock = vi.mocked(getDocsByIds);

beforeEach(() => {
  batchMock.mockReset();
});

/** Minimal `FieldRenderProps` — PesoField only reads a subset (no descriptor). */
const makeProps = (over: Partial<FieldRenderProps> = {}): FieldRenderProps =>
  ({
    name: 'pesoBrutoKg',
    label: 'Peso bruto (kg)',
    hint: 'manual hint',
    value: 1,
    onChange: () => {},
    onBlur: () => {},
    ...over,
  }) as unknown as FieldRenderProps;

/** Render the field inside a form whose `ehKit` drives the read-only behavior. */
function Harness({ ehKit }: { ehKit: boolean }) {
  const form = useForm({ defaultValues: { ehKit } });
  return (
    <MantineTestProvider>
      <FormProvider {...form}>{pesoRenderInput?.(makeProps())}</FormProvider>
    </MantineTestProvider>
  );
}

describe('PesoField', () => {
  it('is editable and shows the manual hint when the produto is not a kit', () => {
    render(<Harness ehKit={false} />);
    const input = screen.getByLabelText('Peso bruto (kg)') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(screen.getByText('manual hint')).toBeTruthy();
  });

  it('stays an editable input on a kit WITHOUT components (owner decision 4)', () => {
    render(<Harness ehKit />);
    const input = screen.getByLabelText('Peso bruto (kg)') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(screen.getByText('manual hint')).toBeTruthy();
    expect(batchMock).not.toHaveBeenCalled();
  });
});

const MEDIDAS = {
  pesoBrutoKg: 0.5,
  pesoLiquidoKg: 0.4,
  alturaCm: 4,
  larguraCm: 10,
  profundidadeCm: 15,
};

const MEDIDAS_CAIXA = { alturaCm: 10, larguraCm: 10, profundidadeCm: 10 };

/** A component produto doc as `getDocsByIds` returns it. */
const componente = (over: Record<string, unknown> = {}) => ({
  nome: 'Parte',
  ...MEDIDAS,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...over,
});

/** Serve every wave from one catalogue, echoing only the ids asked for. */
function catalogo(docs: Record<string, Record<string, unknown>>) {
  batchMock.mockImplementation(async (_db, _handle, ids) => {
    const out = new Map<string, Record<string, unknown>>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out as never;
  });
}

/**
 * The five fields of the "Dimensões e peso" tab plus a plain sibling standing in
 * for `crossdocking`, inside a form seeded like the edit page's — the kit's
 * STORED values deliberately wrong.
 */
function KitHarness({ valores }: { valores: Record<string, unknown> }) {
  const form = useForm({
    defaultValues: {
      pesoBrutoKg: 99,
      pesoLiquidoKg: 98,
      alturaCm: 97,
      larguraCm: 96,
      profundidadeCm: 95,
      ...valores,
    },
  });
  const [client] = useState(() => new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS }));
  const campos = [
    ['pesoLiquidoKg', 'Peso líquido (kg)', pesoRenderInput],
    ['pesoBrutoKg', 'Peso bruto (kg)', pesoRenderInput],
    ['alturaCm', 'Altura (cm)', dimensaoRenderInput],
    ['larguraCm', 'Largura (cm)', dimensaoRenderInput],
    ['profundidadeCm', 'Profundidade (cm)', dimensaoRenderInput],
  ] as const;
  return (
    <QueryClientProvider client={client}>
      <MantineTestProvider>
        <FormProvider {...form}>
          {campos.map(([name, label, renderInput]) => (
            <div key={name}>
              {renderInput?.(makeProps({ name, label, value: form.getValues(name) as number }))}
            </div>
          ))}
          <label>
            Crossdocking
            <input aria-label="Crossdocking" defaultValue="0" />
          </label>
        </FormProvider>
      </MantineTestProvider>
    </QueryClientProvider>
  );
}

const ROTULOS = [
  'Peso líquido (kg)',
  'Peso bruto (kg)',
  'Altura (cm)',
  'Largura (cm)',
  'Profundidade (cm)',
];

describe('PesoField — a kit with components (#2358)', () => {
  it('renders no weight/box input, shows the COMPUTED values once, and leaves crossdocking editable', async () => {
    catalogo({ a: componente(), b: componente({ pesoBrutoKg: 1, pesoLiquidoKg: 0.8 }) });
    render(
      <KitHarness
        valores={{
          id: 'kit1',
          ehKit: true,
          componentesKit: {
            a: { quantidade: 2, limitarEstoque: true, timestamp: null },
            b: { quantidade: 1, limitarEstoque: true, timestamp: null },
            removido: { quantidade: 5, limitarEstoque: true, timestamp: null, _delete: true },
          },
        }}
      />,
    );

    for (const rotulo of ROTULOS) expect(screen.queryByLabelText(rotulo)).toBeNull();
    expect(screen.getAllByTestId('kit-dimensoes-calculadas')).toHaveLength(1);
    // 2×0,5 + 1 = 2 kg bruto; 2×0,4 + 0,8 = 1,6 kg líq.; the box is the
    // estimator's, exactly what `dimensoesDoKit` gives for the same components.
    const esperado = dimensoesDoKit(
      {
        a: { quantidade: 2, limitarEstoque: true, timestamp: null },
        b: { quantidade: 1, limitarEstoque: true, timestamp: null },
      },
      {
        a: { ...MEDIDAS, paiId: null },
        b: { ...MEDIDAS, pesoBrutoKg: 1, pesoLiquidoKg: 0.8, paiId: null },
      },
    );
    expect([esperado.alturaCm, esperado.larguraCm, esperado.profundidadeCm]).toEqual([4, 19, 25]);
    expect(
      await screen.findByText(
        'Calculado pelos componentes: 2,00 kg bruto · 1,60 kg líq. · 4 × 19 × 25 cm',
      ),
    ).toBeTruthy();
    // Never the stored 99/98/97 copy.
    expect(screen.queryByText(/99|98|97/)).toBeNull();
    // The staged removal is not read, the components are — once, from the server.
    expect(batchMock.mock.calls.map((c) => c[2])).toEqual([['a', 'b']]);
    expect(batchMock.mock.calls[0]![4]).toEqual({ source: 'server' });

    const crossdocking = screen.getByLabelText('Crossdocking') as HTMLInputElement;
    expect(crossdocking.disabled).toBe(false);
  });

  it('treats a kit-variation child (paiId + its own recipe, ehKit false) as a kit', async () => {
    catalogo({ a: componente() });
    render(
      <KitHarness
        valores={{
          ehKit: false,
          paiId: 'pai',
          componentesKit: { a: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );
    for (const rotulo of ROTULOS) expect(screen.queryByLabelText(rotulo)).toBeNull();
    expect(
      await screen.findByText(
        'Calculado pelos componentes: 0,50 kg bruto · 0,40 kg líq. · 4 × 12 × 18 cm',
      ),
    ).toBeTruthy();
  });

  it('⚠️ a component with a parent, a gross weight, NO net weight and a full box: its parent IS read — never `naoCarregado`', async () => {
    // The pedido rule (a non-kit ROOT's parent) would not ask for P here: bruto
    // > 0 and the box is complete. The reader's kit-component rule does (EITHER
    // weight null), so the draft must be the loader's root.
    catalogo({
      c: componente({ paiId: 'p', pesoBrutoKg: 0.5, pesoLiquidoKg: null, ...MEDIDAS_CAIXA }),
      p: componente({ pesoBrutoKg: 0.6, pesoLiquidoKg: 0.45, alturaCm: null }),
    });
    render(
      <KitHarness
        valores={{
          id: 'k',
          ehKit: true,
          componentesKit: { c: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );
    expect(
      await screen.findByText(/^Calculado pelos componentes: 0,50 kg bruto · 0,45 kg líq\. · /),
    ).toBeTruthy();
    expect(screen.queryByText(/não foi possível ler/)).toBeNull();
    expect(batchMock.mock.calls.map((c) => c[2])).toEqual([['c'], ['p']]);
  });

  it('near-miss: a non-kit with a stale recipe and no paiId keeps its five editable inputs', () => {
    render(
      <KitHarness
        valores={{
          ehKit: false,
          paiId: null,
          componentesKit: { a: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );
    for (const rotulo of ROTULOS) {
      expect((screen.getByLabelText(rotulo) as HTMLInputElement).disabled).toBe(false);
    }
    expect(screen.queryByTestId('kit-dimensoes-calculadas')).toBeNull();
    expect(batchMock).not.toHaveBeenCalled();
  });

  it('warns — never fabricates a box — when no component has the three measurements', async () => {
    catalogo({ a: componente({ alturaCm: null }) });
    render(
      <KitHarness
        valores={{
          ehKit: true,
          componentesKit: { a: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );
    expect(
      await screen.findByText(
        'Calculado pelos componentes: 0,50 kg bruto · 0,40 kg líq. · sem dimensões',
      ),
    ).toBeTruthy();
    expect(screen.getByText(AVISO_KIT_SEM_DIMENSOES)).toBeTruthy();
  });

  it('reads nothing until the "Dimensões e peso" tab is opened', async () => {
    catalogo({ a: componente() });
    function EmAbas() {
      const form = useForm({
        defaultValues: {
          ehKit: true,
          componentesKit: { a: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        },
      });
      const [client] = useState(() => new QueryClient({ defaultOptions: QUERY_DEFAULT_OPTIONS }));
      return (
        <QueryClientProvider client={client}>
          <MantineTestProvider>
            <FormProvider {...form}>
              <SectionTabs
                sections={['Outra', 'Dimensões e peso']}
                contents={{
                  Outra: <div>outra</div>,
                  'Dimensões e peso': pesoRenderInput?.(
                    makeProps({ name: 'pesoLiquidoKg', label: 'Peso líquido (kg)' }),
                  ),
                }}
              />
            </FormProvider>
          </MantineTestProvider>
        </QueryClientProvider>
      );
    }
    render(<EmAbas />);
    // Known-bad control: without the latch the component read fires on mount.
    expect(batchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Dimensões e peso' }));
    await vi.waitFor(() => expect(batchMock).toHaveBeenCalledTimes(1));
  });

  it('refuses a kit that contains itself', async () => {
    catalogo({
      kit1: componente({ ehKit: true, componentesKit: { a: { quantidade: 1 } } }),
      a: componente(),
    });
    render(
      <KitHarness
        valores={{
          id: 'kit1',
          ehKit: true,
          componentesKit: { kit1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );
    expect(
      await screen.findByText(
        'Não foi possível calcular o peso e as dimensões do kit: o kit contém a si mesmo (kit1 → kit1).',
      ),
    ).toBeTruthy();
  });
});

/**
 * A CONTROLLED harness — it stores what `onChange` emits and feeds it straight
 * back as `value`, exactly as `ObjectView`'s RHF `Controller` does.
 *
 * ⚠️ The plain `Harness` above cannot see the bug this guards: its `onChange` is
 * a no-op, so the field never re-renders with the parent's answer and the wipe
 * never happens.
 */
function TypingHarness({
  renderInput,
  label,
}: {
  renderInput: typeof pesoRenderInput;
  label: string;
}) {
  const form = useForm({ defaultValues: { ehKit: false } });
  const [value, setValue] = useState<number | null>(null);
  return (
    <MantineTestProvider>
      <FormProvider {...form}>
        {renderInput?.(makeProps({ label, value, onChange: (v) => setValue(v as number | null) }))}
      </FormProvider>
      <output data-testid="held">{value === null ? 'null' : String(value)}</output>
    </MantineTestProvider>
  );
}

/**
 * The reported defect: on the "Dimensões e peso" tab the form kept clearing
 * itself the moment a decimal separator was pressed.
 */
describe('PesoField — typing a decimal', () => {
  it('keeps the value when the decimal separator is pressed (peso, kg)', () => {
    render(<TypingHarness renderInput={pesoRenderInput} label="Peso bruto (kg)" />);
    const input = screen.getByLabelText('Peso bruto (kg)') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '1' } });
    expect(screen.getByTestId('held').textContent).toBe('1');

    // ⭐ The keystroke that used to wipe the field. Asserting only the final
    // "1,25" below would pass against the broken code.
    fireEvent.change(input, { target: { value: '1,' } });
    expect(input.value).toBe('1,');
    expect(screen.getByTestId('held').textContent).toBe('1');

    fireEvent.change(input, { target: { value: '1,25' } });
    expect(input.value).toBe('1,25');
    expect(screen.getByTestId('held').textContent).toBe('1.25');
  });

  it('keeps the value when the decimal separator is pressed (dimensão, cm)', () => {
    render(<TypingHarness renderInput={dimensaoRenderInput} label="Altura (cm)" />);
    const input = screen.getByLabelText('Altura (cm)') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.change(input, { target: { value: '5,' } });
    expect(input.value).toBe('5,');
    expect(screen.getByTestId('held').textContent).toBe('5');

    fireEvent.change(input, { target: { value: '5,5' } });
    expect(screen.getByTestId('held').textContent).toBe('5.5');
  });

  it('clears to null rather than to 0', () => {
    render(<TypingHarness renderInput={dimensaoRenderInput} label="Altura (cm)" />);
    const input = screen.getByLabelText('Altura (cm)') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByTestId('held').textContent).toBe('null');
  });
});
