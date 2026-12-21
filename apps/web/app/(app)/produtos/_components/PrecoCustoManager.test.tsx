import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { FormProvider, useForm } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import { listaDePrecosSchema, type PrecosMap } from '@delfrance/schemas';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { PrecoCustoManager, type ListaComId } from './PrecoCustoManager';

vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: vi.fn() }));
const batchMock = vi.mocked(getDocsByIds);

const db = {} as Firestore;

/** A lista whose price depends on the weight band: ≤0,5 kg → +3, above → +6. */
const LISTA: ListaComId = {
  id: 'varejo',
  data: listaDePrecosSchema.parse({
    nome: 'Varejo',
    ativo: true,
    formulasCalculoPreco: [
      {
        formula: 'C*2+T',
        limiar: 1000,
        faixasTaxaFixaPeso: [
          { pesoMinKg: 0, pesoMaxKg: 0.5, taxaFixa: 3 },
          { pesoMinKg: 0.51, pesoMaxKg: 200, taxaFixa: 6 },
        ],
      },
    ],
  }),
};

function catalogo(docs: Record<string, Record<string, unknown>>) {
  batchMock.mockImplementation(async (_db, _handle, ids) => {
    const out = new Map<string, Record<string, unknown>>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out as never;
  });
}

/** The manager inside a form seeded like the produto page; the held prices are echoed out. */
function Harness({ valores }: { valores: Record<string, unknown> }) {
  const form = useForm({ defaultValues: valores });
  const [precos, setPrecos] = useState<PrecosMap>({});
  return (
    <MantineTestProvider>
      <FormProvider {...form}>
        <PrecoCustoManager
          produtoId={null}
          db={db}
          listas={[LISTA]}
          value={precos}
          onChange={(next) => setPrecos((next ?? {}) as PrecosMap)}
        />
      </FormProvider>
      <output data-testid="preco">{String(precos?.varejo?.valor ?? '')}</output>
    </MantineTestProvider>
  );
}

beforeEach(() => {
  batchMock.mockReset();
});

describe('PrecoCustoManager — kit weight (#2358)', () => {
  it('prices a kit with the líquido weight COMPUTED from its components, not the stored copy', async () => {
    catalogo({
      parte: {
        nome: 'Parte',
        custo: 5,
        pesoBrutoKg: 0.3,
        pesoLiquidoKg: 0.2,
        alturaCm: 1,
        larguraCm: 1,
        profundidadeCm: 1,
        paiId: null,
      },
    });
    render(
      <Harness
        valores={{
          ehKit: true,
          // A stale stored copy in the heavy band — must not be read.
          pesoLiquidoKg: 99,
          custo: 1,
          componentesKit: { parte: { quantidade: 2, limitarEstoque: true, timestamp: null } },
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Recalcular Varejo' }));

    // custo 2×5 = 10; weight 2×0,2 = 0,4 kg → band +3 → 23 (99 kg would give 26).
    await vi.waitFor(() => expect(screen.getByTestId('preco').textContent).toBe('23'));
    // Cost and weight share ONE server read of the component.
    expect(batchMock.mock.calls.map((c) => c[2])).toEqual([['parte']]);
    expect(batchMock.mock.calls[0]![4]).toEqual({ source: 'server' });
  });

  it('near-miss: a non-kit keeps its own form weight and reads nothing', async () => {
    render(<Harness valores={{ ehKit: false, pesoLiquidoKg: 0.9, custo: 10 }} />);

    fireEvent.click(screen.getByRole('button', { name: 'Recalcular Varejo' }));

    await vi.waitFor(() => expect(screen.getByTestId('preco').textContent).toBe('26'));
    expect(batchMock).not.toHaveBeenCalled();
  });
});
