'use client';

import type { QueryClient } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  MODALIDADE_FRETE,
  type ModalidadeFrete,
  estimarDimensoes,
  type AvisoDimensoes,
} from '@delfrance/schemas';
import type { VolumeFormState } from '../../types';
import { fretePath, type PedidoFormHandle } from './fields';
import {
  pesoPedido,
  rotuloDaLinha,
  shouldSeedVolume,
  volumePadrao,
  type PesoPedidoItem,
} from './pesoPedido';
import { loadMedidasDoPedido, type MedidasDoPedido } from './produtoPeso';
import type { LinhaRecusada } from './notificarAviso';

/** A `FlatItem` subset — the fields the seed reads. */
export interface SeedVolumeItem extends PesoPedidoItem {
  _delete?: boolean;
  /** Only to NAME a kit line in a warning ({@link rotuloDaLinha}). */
  nomeDeVenda?: string | null;
  sku?: string | null;
}

/**
 * What {@link seedVolumePadrao} did.
 *
 * - `naoSemeado` — declined (marketplace-owned, or volumes already exist).
 * - `semeado` — one Volume written; `aviso` is the estimator's, and
 *   `kitsSemCaixa` labels the kit lines whose box could not be computed from
 *   their components (they contributed no box — #2358 owner decision 1).
 * - `recusado` — NOTHING written: a kit line's weight could not be computed
 *   (cycle, nesting too deep, …), and a Volume over it would carry a
 *   fabricated number.
 */
export type ResultadoSeedVolume =
  | { tipo: 'naoSemeado' }
  | { tipo: 'semeado'; aviso: AvisoDimensoes | null; kitsSemCaixa: string[] }
  | { tipo: 'recusado'; linhas: LinhaRecusada[] };

/**
 * The refused lines of a {@link MedidasDoPedido}, labelled for the operator —
 * shared with `VolumesEditor`'s "+ Novo volume".
 */
export function linhasRecusadas(
  itens: readonly SeedVolumeItem[],
  medidas: MedidasDoPedido,
): LinhaRecusada[] {
  return Object.entries(medidas.recusas).map(([id, r]) => ({
    rotulo: rotuloDaLinha(itens, id),
    motivo: r.motivo,
  }));
}

/** The kit lines without a computable box, labelled — see {@link linhasRecusadas}. */
export function rotulosKitsSemCaixa(
  itens: readonly SeedVolumeItem[],
  medidas: MedidasDoPedido,
): string[] {
  return medidas.kitsSemCaixa.map((id) => rotuloDaLinha(itens, id));
}

export interface SeedVolumePadraoArgs {
  form: PedidoFormHandle;
  db: Firestore;
  queryClient: QueryClient;
  /** `_itensFlat`; staged-for-deletion rows are filtered out here. */
  itens: readonly SeedVolumeItem[];
  marketplaceOwned: boolean;
}

/**
 * Seed the pedido's single default Volume, weighed from its items — the port
 * of the legacy `adicionarVolumePedido` (issue #371), which the Melhor Envio
 * widget ran when frete was first activated with no volumes
 * (`.old/lib/integracoes_frete/melhor_envios/widgets.dart:87,112-134`).
 *
 * Called from `onModalidadeChange`, i.e. from the **user gesture that
 * activates frete**, never from a mount effect. That is the whole design: the
 * form is owned by `PedidoForm`, so it outlives the Frete tab (whose Tabs use
 * `keepMounted={false}`) and this still completes if the operator switches
 * tabs mid-fetch — while a passive remount can never re-trigger it.
 *
 * Without a Volume, `buildCalculatePayload` quotes a fabricated
 * 20×20×20cm / **1kg** package, so seeding is what makes a quote use the
 * pedido's real weight.
 *
 * A kit line weighs and boxes as its components do — computed on demand from
 * the components, never the kit's stored copy (#2358) — and stays ONE line, so
 * the 0.7 packing allowance is applied once, at pedido level, exactly as the
 * stored rollup's quote did.
 *
 * Returns a {@link ResultadoSeedVolume}. A produto read failure REJECTS
 * (`FirebaseError`) rather than seeding a wrong weight, and a kit whose weight
 * cannot be computed declines with `recusado` — the caller decides how to
 * surface each.
 */
export async function seedVolumePadrao(args: SeedVolumePadraoArgs): Promise<ResultadoSeedVolume> {
  const readVolumes = () =>
    (args.form.getValues(fretePath('volumes')) as VolumeFormState[] | null) ?? null;

  if (!shouldSeedVolume({ marketplaceOwned: args.marketplaceOwned, volumes: readVolumes() })) {
    return { tipo: 'naoSemeado' };
  }

  const itens = args.itens.filter((i) => !i._delete);
  const doPedido = await loadMedidasDoPedido(
    args.queryClient,
    args.db,
    itens.map((i) => i.produtoUid),
  );

  // Re-read AFTER the await, and re-decide from that value: the operator can
  // add a volume by hand while the batch is in flight, and a seed that
  // clobbered it would silently discard their entry (root CLAUDE.md rule 7 —
  // decide what happens when your write is the loser).
  if (!shouldSeedVolume({ marketplaceOwned: args.marketplaceOwned, volumes: readVolumes() })) {
    return { tipo: 'naoSemeado' };
  }

  // A refused kit would read as all-null → `pesoPedido`'s 1 kg-per-unit guess.
  // Write nothing rather than persist that in the Volume and the NF-e.
  const linhas = linhasRecusadas(itens, doPedido);
  if (linhas.length > 0) return { tipo: 'recusado', linhas };

  // One batched map feeds both estimators — the weight and the box come from
  // the same produto reads (#371).
  const pesoById = doPedido.medidas;
  const estimativa = estimarDimensoes(itens, pesoById);
  args.form.setValue(
    fretePath('volumes'),
    [volumePadrao(pesoPedido(itens, pesoById), estimativa)] as unknown as VolumeFormState[],
    { shouldDirty: true, shouldValidate: true },
  );
  return {
    tipo: 'semeado',
    aviso: estimativa.aviso,
    kitsSemCaixa: rotulosKitsSemCaixa(itens, doPedido),
  };
}

/**
 * Whether a modalidade change turns frete ON — the only moment a default
 * Volume is seeded.
 *
 * `wasAtivo` must be read from the form BEFORE the change is written
 * (`temFrete` is derived from watched state and only catches up next render).
 * Switching between two real modalidades on an already-active pedido is NOT an
 * activation, so it neither re-seeds nor spends a produto read.
 */
export function isAtivacaoDeFrete(wasAtivo: boolean, proxima: ModalidadeFrete): boolean {
  return !wasAtivo && proxima !== MODALIDADE_FRETE.semTransporte;
}
