import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import {
  DIMENSOES_PADRAO,
  dimensoesDoKit,
  estimarDimensoes,
  MODALIDADE_FRETE,
  type ComponentesKit,
  type ProdutoParaDimensoes,
} from '@delfrance/schemas';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import type { VolumeFormState } from '../../types';
import type { PedidoFormHandle } from './fields';
import { volumePadrao } from './pesoPedido';
import { isAtivacaoDeFrete, seedVolumePadrao } from './seedVolumePadrao';
import { loadMedidasParaDimensoes } from '@/lib/produtos/medidas';

// The READS are mocked one level down (the shared browser loader), so the real
// pedido view (`loadMedidasDoPedido` → `medidasEfetivasParaMapa`) runs — that is
// what computes a kit line from its components (#2358).
vi.mock('@/lib/produtos/medidas', () => ({
  loadMedidasParaDimensoes: vi.fn(),
  fetchMedidasParaDimensoes: vi.fn(),
}));
const loadMock = vi.mocked(loadMedidasParaDimensoes);

/** Minimal form double — the seeder only reads/writes `freteInicial.volumes`. */
function fakeForm(initial: VolumeFormState[] | null) {
  let volumes = initial;
  const setValue = vi.fn((_path: string, value: unknown) => {
    volumes = value as VolumeFormState[];
  });
  return {
    handle: {
      getValues: (path: string) => {
        expect(path).toBe('freteInicial.volumes');
        return volumes;
      },
      setValue,
    } as unknown as PedidoFormHandle,
    setValue,
    current: () => volumes,
  };
}

const db = {} as Firestore;
const queryClient = {} as QueryClient;
const peso = (over: Partial<ProdutoParaDimensoes> = {}): ProdutoParaDimensoes => ({
  pesoBrutoKg: null,
  pesoLiquidoKg: null,
  alturaCm: null,
  larguraCm: null,
  profundidadeCm: null,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...over,
});

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

/** A kit's STORED values, deliberately wrong — the seed must never read them. */
const ERRADO = {
  pesoBrutoKg: 99,
  pesoLiquidoKg: 98,
  alturaCm: 1,
  larguraCm: 1,
  profundidadeCm: 1,
};

beforeEach(() => {
  loadMock.mockReset();
  loadMock.mockResolvedValue({});
});

describe('seedVolumePadrao', () => {
  it('seeds one Volume weighed from the pedido items', async () => {
    loadMock.mockResolvedValue({ p1: peso({ pesoBrutoKg: 2.5 }) });
    const form = fakeForm(null);

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'p1', quantidade: 3 }],
      marketplaceOwned: false,
    });

    // The fixture produto has no dimensions, so the estimator falls back to the
    // default box and says so — the Volume is still seeded.
    expect(seeded).toEqual({ tipo: 'semeado', aviso: 'semDimensoes', kitsSemCaixa: [] });
    expect(form.current()).toEqual([volumePadrao(7.5)]);
    expect(form.setValue).toHaveBeenCalledWith('freteInicial.volumes', [volumePadrao(7.5)], {
      shouldDirty: true,
      shouldValidate: true,
    });
  });

  it('excludes staged-for-deletion rows from the weight', async () => {
    loadMock.mockResolvedValue({ p1: peso({ pesoBrutoKg: 2 }) });
    const form = fakeForm(null);

    await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [
        { produtoUid: 'p1', quantidade: 1 },
        { produtoUid: 'p1', quantidade: 5, _delete: true },
      ],
      marketplaceOwned: false,
    });

    expect(form.current()).toEqual([volumePadrao(2)]);
  });

  it('does not seed into a marketplace-owned freteInicial, and reads nothing', async () => {
    const form = fakeForm(null);

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'p1', quantidade: 1 }],
      marketplaceOwned: true,
    });

    expect(seeded).toEqual({ tipo: 'naoSemeado' });
    expect(form.setValue).not.toHaveBeenCalled();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it('leaves an existing volume alone, and reads nothing', async () => {
    const form = fakeForm([volumePadrao(4)]);

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'p1', quantidade: 1 }],
      marketplaceOwned: false,
    });

    expect(seeded).toEqual({ tipo: 'naoSemeado' });
    expect(form.setValue).not.toHaveBeenCalled();
    expect(loadMock).not.toHaveBeenCalled();
  });

  it('never clobbers a volume the operator added WHILE the weight batch ran', async () => {
    const form = fakeForm(null);
    const manual = volumePadrao(9);
    // The operator clicks "+ Novo volume" mid-flight: the list is empty when
    // the seed decides to run, and non-empty by the time it would write.
    loadMock.mockImplementation(async () => {
      form.handle.setValue('freteInicial.volumes' as never, [manual] as never);
      return {};
    });

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'p1', quantidade: 1 }],
      marketplaceOwned: false,
    });

    expect(seeded).toEqual({ tipo: 'naoSemeado' });
    expect(form.current()).toEqual([manual]);
  });

  it('propagates a produto read failure instead of seeding a wrong weight', async () => {
    const form = fakeForm(null);
    loadMock.mockRejectedValue(new FirebaseError('unavailable', 'backend unavailable'));

    await expect(
      seedVolumePadrao({
        form: form.handle,
        db,
        queryClient,
        itens: [{ produtoUid: 'p1', quantidade: 1 }],
        marketplaceOwned: false,
      }),
    ).rejects.toBeInstanceOf(FirebaseError);
    expect(form.setValue).not.toHaveBeenCalled();
  });
});

describe('seedVolumePadrao — kit lines (#2358)', () => {
  const c1 = peso({
    pesoBrutoKg: 2,
    pesoLiquidoKg: 1.5,
    alturaCm: 20,
    larguraCm: 15,
    profundidadeCm: 10,
  });

  it('⭐ seeds from the kit COMPUTED from its components — not its stored values, not 1 kg', async () => {
    const componentesKit = kit({ c1: 2 });
    loadMock.mockResolvedValue({
      k: peso({ ...ERRADO, ehKit: true, componentesKit }),
      c1,
    });
    const form = fakeForm(null);
    const itens = [{ produtoUid: 'produtos/k', quantidade: 3, nomeDeVenda: 'Kit presente' }];

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens,
      marketplaceOwned: false,
    });

    // The kit stays ONE line carrying its computed box, so the pedido estimate
    // applies the 0.7 allowance once — the stored-rollup quote, exactly.
    const calculado = { ...dimensoesDoKit(componentesKit, { c1 }), paiId: null };
    const estimativa = estimarDimensoes(itens, { k: calculado });
    expect(seeded).toEqual({ tipo: 'semeado', aviso: estimativa.aviso, kitsSemCaixa: [] });
    expect(form.current()).toEqual([volumePadrao(12, estimativa)]); // 4 kg × 3
    const [vol] = form.current()!;
    expect(vol!.pesoBruto).not.toBe(99 * 3);
    expect(vol!.pesoBruto).not.toBe(3);
    expect(vol!.dimensoes).not.toEqual(DIMENSOES_PADRAO);
    expect(loadMock).toHaveBeenCalledWith(queryClient, db, ['k']);
  });

  it('a kit whose box cannot be computed seeds the standard package and NAMES the kit', async () => {
    loadMock.mockResolvedValue({
      k: peso({ ...ERRADO, ehKit: true, componentesKit: kit({ c: 1 }) }),
      c: peso({ pesoBrutoKg: 1 }),
    });
    const form = fakeForm(null);

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'k', quantidade: 1, nomeDeVenda: 'Kit presente' }],
      marketplaceOwned: false,
    });

    expect(seeded).toEqual({
      tipo: 'semeado',
      aviso: 'semDimensoes',
      kitsSemCaixa: ['Kit presente'],
    });
    // Never the kit's stored 1×1×1 box.
    expect(form.current()![0]!.dimensoes).toEqual(DIMENSOES_PADRAO);
    expect(form.current()![0]!.pesoBruto).toBe(1);
  });

  it('a refused kit (cycle) seeds NOTHING and names it — never a fabricated number', async () => {
    loadMock.mockResolvedValue({
      A: peso({ ...ERRADO, ehKit: true, componentesKit: kit({ B: 1 }) }),
      B: peso({ ...ERRADO, ehKit: true, componentesKit: kit({ A: 1 }) }),
    });
    const form = fakeForm(null);

    const seeded = await seedVolumePadrao({
      form: form.handle,
      db,
      queryClient,
      itens: [{ produtoUid: 'A', quantidade: 1, sku: 'KIT-A' }],
      marketplaceOwned: false,
    });

    expect(seeded).toEqual({ tipo: 'recusado', linhas: [{ rotulo: 'KIT-A', motivo: 'ciclo' }] });
    expect(form.setValue).not.toHaveBeenCalled();
  });
});

describe('isAtivacaoDeFrete', () => {
  it('a pedido without frete picking a real modalidade IS an activation', () => {
    expect(isAtivacaoDeFrete(false, MODALIDADE_FRETE.fob)).toBe(true);
    expect(isAtivacaoDeFrete(false, MODALIDADE_FRETE.cif)).toBe(true);
  });

  it('picking sem transporte is never an activation', () => {
    expect(isAtivacaoDeFrete(false, MODALIDADE_FRETE.semTransporte)).toBe(false);
    expect(isAtivacaoDeFrete(true, MODALIDADE_FRETE.semTransporte)).toBe(false);
  });

  it('swapping modalidade on an already-active pedido is not an activation', () => {
    // The guard that keeps a modalidade change from re-seeding a Volume — and
    // from spending a produto read — on a pedido that already has frete.
    expect(isAtivacaoDeFrete(true, MODALIDADE_FRETE.cif)).toBe(false);
  });
});
