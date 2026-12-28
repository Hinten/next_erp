'use client';

/**
 * "Atualizar preços" in the action rail of `/canais/amazon` — the conta's price
 * RUN (master plan step 13), one conta at a time, in the shape of Shopee's
 * `useAtualizarPrecosShopeeAction` and Mercado Livre's `usePriceSyncAction`.
 *
 * Unlike those two, the start dialog is NOT page-level: it belongs to the
 * conta's card (`AtualizacaoPrecosAmazon`), because the start's outcome — the
 * attach and replaced-run notices, the re-kick window, the re-read — is read
 * against the run that card shows. So `run` only issues a request
 * (`pedidoInicio`) that the selected conta's card answers by opening its
 * dialog, re-armed. The card reports back why the button must be refused
 * (`informarBloqueio`), and `rowIneligibleReason` turns that into the disabled
 * button and its tooltip.
 *
 * It also owns the contas the panel keeps on screen without a selection: a conta
 * joins once a start or a cancel was SENT for it (`acompanhar`) and leaves only
 * through its card's close button (`dispensar`) — Mercado Livre's "latch, never
 * un-render". They are remembered in `sessionStorage`, so a reload brings the
 * card back with no click. Nothing else is: the status route answers a conta's
 * LAST run by conta id, so there is no job id to keep.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import type { Integracao } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { type ContaRef, contaRefFromRow } from '@/lib/marketplace/contaJobs/types';
import type { PedidoInicioPrecoAmazon } from './AtualizacaoPrecosAmazon';

/** Survives a reload; scoped to the tab, like the runs the operator is watching. */
export const CHAVE_CONTAS_PRECOS_AMAZON = 'delfrance:amazon:precos:contas';

export interface AtualizarPrecosAmazonActionState {
  /** The latest click, for whichever conta; `null` before any. */
  readonly pedidoInicio: PedidoInicioPrecoAmazon | null;
  /** The contas kept on screen without a selection, oldest first. */
  readonly lembradas: readonly ContaRef[];
  readonly informarBloqueio: (contaId: string, motivo: string | null) => void;
  readonly acompanhar: (conta: ContaRef) => void;
  readonly dispensar: (contaId: string) => void;
}

export function useAtualizarPrecosAmazonAction(): {
  readonly action: ActionConfig<Integracao>;
  readonly state: AtualizarPrecosAmazonActionState;
} {
  const [pedidoInicio, setPedidoInicio] = useState<PedidoInicioPrecoAmazon | null>(null);
  const [bloqueios, setBloqueios] = useState<ReadonlyMap<string, string>>(new Map());
  // Read once, at mount. Hydration-safe because the only thing it feeds is the
  // panel, which the page mounts for `canWrite` alone — false on the server and
  // on the hydration pass (the claims resolve in an effect).
  const [lembradas, setLembradas] = useState<readonly ContaRef[]>(lerContasLembradas);

  // Keyed on the SERIALISED list, so a render that changed nothing writes nothing.
  const serializadas = JSON.stringify(lembradas);
  useEffect(() => {
    gravarContasLembradas(serializadas);
  }, [serializadas]);

  const action = useMemo<ActionConfig<Integracao>>(
    () => ({
      id: 'amazon-atualizar-precos',
      label: 'Atualizar preços',
      requiresSelection: true,
      // One conta at a time — a run walks every linked listing of the conta.
      maxSelection: 1,
      // The reason reads no field of the row, only what its card reported; the
      // empty list says so, which keeps the table's `select()` projection.
      rowEligibilityFields: [],
      rowIneligibleReason: ({ id }) => bloqueios.get(id) ?? null,
      run: (rows) => {
        const [row] = rows;
        if (rows.length !== 1 || row === undefined) return;
        const contaId = contaRefFromRow(row).id;
        // A NEW object per click: the card compares identities.
        setPedidoInicio((atual) => ({ contaId, seq: (atual?.seq ?? 0) + 1 }));
      },
    }),
    [bloqueios],
  );

  const informarBloqueio = useCallback((contaId: string, motivo: string | null) => {
    setBloqueios((atual) => {
      if ((atual.get(contaId) ?? null) === motivo) return atual;
      const proximo = new Map(atual);
      if (motivo === null) proximo.delete(contaId);
      else proximo.set(contaId, motivo);
      return proximo;
    });
  }, []);

  const acompanhar = useCallback((conta: ContaRef) => {
    setLembradas((atual) => lembrar(atual, conta));
  }, []);

  const dispensar = useCallback((contaId: string) => {
    setLembradas((atual) =>
      atual.some((c) => c.id === contaId) ? atual.filter((c) => c.id !== contaId) : atual,
    );
  }, []);

  return {
    action,
    state: { pedidoInicio, lembradas, informarBloqueio, acompanhar, dispensar },
  };
}

/**
 * The list with `conta` in it: appended when new, its label refreshed in place
 * when known. Returns `atual` itself when nothing changes.
 */
function lembrar(atual: readonly ContaRef[], conta: ContaRef): readonly ContaRef[] {
  const i = atual.findIndex((c) => c.id === conta.id);
  if (i === -1) return [...atual, conta];
  if (atual[i]?.nome === conta.nome) return atual;
  return atual.map((c, j) => (j === i ? conta : c));
}

/** One stored entry, read tolerantly: a malformed one is dropped on its own. */
const contaLembradaSchema = z.object({ id: z.string().min(1), nome: z.string() });

/**
 * Tolerant read of the remembered contas — a corrupt value, or a storage the
 * browser refuses (`SecurityError` in a locked-down profile), is just no list.
 * A blank `nome` falls back to the id (it is a label). Duplicates keep the first.
 */
export function lerContasLembradas(): ContaRef[] {
  // Runs during the initial render, which also happens on the server.
  if (typeof window === 'undefined') return [];
  let bruto: string | null;
  try {
    bruto = window.sessionStorage.getItem(CHAVE_CONTAS_PRECOS_AMAZON);
  } catch (err) {
    if (err instanceof DOMException) return [];
    throw err;
  }
  if (!bruto) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(bruto);
  } catch (err) {
    if (err instanceof SyntaxError) return [];
    throw err;
  }
  if (!Array.isArray(parsed)) return [];
  const vistas = new Set<string>();
  return parsed.flatMap((item: unknown) => {
    const lido = contaLembradaSchema.safeParse(item);
    if (!lido.success || vistas.has(lido.data.id)) return [];
    vistas.add(lido.data.id);
    const { id, nome } = lido.data;
    return [{ id, nome: nome || id }];
  });
}

/** Write (or clear) the remembered contas. A full or refused storage only loses the reload path. */
function gravarContasLembradas(serializadas: string): void {
  try {
    if (serializadas === '[]') {
      window.sessionStorage.removeItem(CHAVE_CONTAS_PRECOS_AMAZON);
    } else {
      window.sessionStorage.setItem(CHAVE_CONTAS_PRECOS_AMAZON, serializadas);
    }
  } catch (err) {
    if (err instanceof DOMException) return;
    throw err;
  }
}
