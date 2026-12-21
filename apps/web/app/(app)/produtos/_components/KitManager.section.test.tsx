import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, type RefObject } from 'react';
import { FormProvider, useForm, useWatch, type UseFormReturn } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import type { ComponentesKit } from '@delfrance/schemas';
import { SectionTabs } from '@delfrance/ui';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { ProductAssistantKitStage, StageAssistantKit } from './productAssistantFormBridge';

/**
 * The Kit section is persistent (`KitVariacoesManager` owns a flush the edit
 * page calls in `onAfterSave`), so `KitManager` mounts at page load rather than
 * when the tab is opened. Its eager work must NOT follow it there — these pin
 * the latch that keeps it behind "the tab has been opened at least once".
 *
 * ⚠️ `env="test"` skips the `<Activity>` wrapper but still provides
 * `SectionActiveContext` in both branches (`SectionTabs.tsx:141`), which is what
 * the latch reads — so `MantineTestProvider` is fine here and the test is not
 * vacuous. The known-bad control is the inactive case: without the latch the
 * reads fire on mount.
 */
const h = vi.hoisted(() => ({
  reads: [] as string[],
  setValues: [] as Array<{ field: string; dirty: boolean }>,
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    getDocFromServer: async (ref: { id: string }) => {
      h.reads.push(ref.id);
      return { data: () => ({ custo: 10, pesoBrutoKg: 1, pesoLiquidoKg: 1 }) };
    },
  };
});

vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: () => ({ data: undefined, loading: false, error: undefined }),
}));

vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    ref: () => ({ __ref: 'produtos' }),
    docRef: (_db: unknown, _ctx: unknown, id: string) => ({ id }),
  },
}));

vi.mock('@/components/collection-select/CollectionSelect', () => ({
  CollectionSelect: () => null,
}));

vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

vi.mock('react-hook-form', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-hook-form')>();
  return {
    ...actual,
    useFormContext: () =>
      actual.useFormContext() ?? {
        watch: () => true,
        getValues: () => null,
        setValue: (field: string, _v: unknown, opts?: { shouldDirty?: boolean }) => {
          h.setValues.push({ field, dirty: opts?.shouldDirty === true });
        },
      },
  };
});

const { KitManager } = await import('./KitManager');

const db = {} as unknown as Firestore;

function renderInTabs() {
  return render(
    <MantineTestProvider>
      <SectionTabs
        sections={['Outra', 'Kit']}
        contents={{
          Outra: <div>outra</div>,
          Kit: (
            <KitManager
              produtoId="p1"
              db={db}
              value={{ 'comp-1': { quantidade: 1, limitarEstoque: true, timestamp: null } }}
              onChange={() => undefined}
              ehKit
            />
          ),
        }}
      />
    </MantineTestProvider>,
  );
}

interface KitForm {
  ehKit: boolean;
  componentesKit: ComponentesKit | null;
  custo: number;
  pesoBrutoKg: number;
  pesoLiquidoKg: number;
}

function KitAssistantHarness({
  formRef,
  stageRef,
}: {
  formRef: RefObject<UseFormReturn<KitForm> | null>;
  stageRef: RefObject<StageAssistantKit | null>;
}) {
  const form = useForm<KitForm>({
    defaultValues: {
      ehKit: false,
      componentesKit: null,
      custo: 6,
      pesoBrutoKg: 0.4,
      pesoLiquidoKg: 0.3,
    },
  });
  const components = useWatch({ control: form.control, name: 'componentesKit' });
  useEffect(() => {
    formRef.current = form;
  }, [form, formRef]);

  return (
    <MantineTestProvider>
      <FormProvider {...form}>
        <KitManager
          produtoId="p1"
          db={db}
          value={components}
          onChange={(next) => form.setValue('componentesKit', next, { shouldDirty: true })}
          assistantStageRef={stageRef}
          assistantCanPromote
        />
      </FormProvider>
    </MantineTestProvider>
  );
}

beforeEach(() => {
  h.reads.length = 0;
  h.setValues.length = 0;
});

afterEach(() => {
  cleanup();
});

describe('KitManager inside a persistent section (#1374)', () => {
  it('reads nothing and dirties nothing while its tab has never been opened', () => {
    renderInTabs();

    // Known-bad control: without the latch, mounting is enough to fire the
    // per-component `getDocFromServer` fan-out and the `shouldDirty` form sync,
    // which arms the unsaved-changes guard before the operator touches anything.
    expect(h.reads).toEqual([]);
    expect(h.setValues.filter((s) => s.dirty)).toEqual([]);
  });

  it('does its reads once the tab is opened', async () => {
    renderInTabs();
    fireEvent.click(screen.getByRole('tab', { name: 'Kit' }));

    await vi.waitFor(() => {
      expect(h.reads).toContain('comp-1');
    });
  });
});

describe('KitManager assistant undo', () => {
  it('undoes successive kit edits and restores the cost rollup while preserving an operator edit', async () => {
    const stageRef: RefObject<StageAssistantKit | null> = { current: null };
    const formRef: RefObject<UseFormReturn<KitForm> | null> = { current: null };
    render(<KitAssistantHarness formRef={formRef} stageRef={stageRef} />);
    let promoted: ProductAssistantKitStage | null = null;
    let updated: ProductAssistantKitStage | null = null;

    await act(async () => {
      promoted = (await stageRef.current?.([{ produtoId: 'comp-1', quantidade: 2 }])) ?? null;
    });

    await waitFor(() => {
      expect(formRef.current?.getValues()).toMatchObject({ ehKit: true, custo: 20 });
    });

    await act(async () => {
      updated = (await stageRef.current?.([{ produtoId: 'comp-1', quantidade: 3 }])) ?? null;
    });
    await waitFor(() => expect(formRef.current?.getValues('custo')).toBe(30));

    act(() => {
      expect(updated?.undo()).toBe(true);
    });
    await waitFor(() => expect(formRef.current?.getValues('custo')).toBe(20));

    // The operator overwrote the value the rollup wrote: undo must leave it.
    act(() => {
      formRef.current?.setValue('custo', 25);
      expect(promoted?.undo()).toBe(true);
    });
    expect(formRef.current?.getValues()).toMatchObject({
      ehKit: false,
      componentesKit: null,
      custo: 25,
    });
  });

  it('restores the cost the promotion replaced when nothing else touched it', async () => {
    const stageRef: RefObject<StageAssistantKit | null> = { current: null };
    const formRef: RefObject<UseFormReturn<KitForm> | null> = { current: null };
    render(<KitAssistantHarness formRef={formRef} stageRef={stageRef} />);
    let promoted: ProductAssistantKitStage | null = null;

    await act(async () => {
      promoted = (await stageRef.current?.([{ produtoId: 'comp-1', quantidade: 2 }])) ?? null;
    });
    await waitFor(() => expect(formRef.current?.getValues('custo')).toBe(20));

    act(() => {
      expect(promoted?.undo()).toBe(true);
    });
    expect(formRef.current?.getValues()).toMatchObject({
      ehKit: false,
      componentesKit: null,
      custo: 6,
    });
  });
});

/**
 * ⛔ #2358: a kit's weight and box are computed at the moment they are used
 * (every send, the freight quote), never stored. Editing the recipe must not
 * write them into the form — the save would put them back on the kit, and the
 * dirty flag would arm the unsaved-changes guard for a value nobody reads.
 *
 * The near-miss is the cost: the SAME edit, the SAME component read, still
 * writes `custo`, so this cannot pass because the effects simply never ran.
 */
describe('KitManager never writes the kit weight or box into the form', () => {
  it('writes the computed custo and leaves the five dimension fields alone', async () => {
    const stageRef: RefObject<StageAssistantKit | null> = { current: null };
    const formRef: RefObject<UseFormReturn<KitForm> | null> = { current: null };
    render(<KitAssistantHarness formRef={formRef} stageRef={stageRef} />);

    await act(async () => {
      await stageRef.current?.([{ produtoId: 'comp-1', quantidade: 2 }]);
    });

    await waitFor(() => expect(formRef.current?.getValues('custo')).toBe(20));
    // The header still DISPLAYS the computed weight (2 × 1 kg)…
    await screen.findByText(/Peso: 2,00 kg bruto/);
    // …and the form keeps exactly what it was loaded with.
    expect(formRef.current?.getValues()).toMatchObject({
      pesoBrutoKg: 0.4,
      pesoLiquidoKg: 0.3,
    });
    expect(formRef.current?.getFieldState('pesoBrutoKg').isDirty).toBe(false);
    expect(formRef.current?.getFieldState('pesoLiquidoKg').isDirty).toBe(false);
  });
});
