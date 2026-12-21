'use client';

/**
 * The conta price-run cards in the `/canais/amazon` TableView's action rail,
 * right under the "Atualizar preços" button that starts them — the place
 * Shopee's `ShopeeJobsPanel` and Mercado Livre's `MercadoLivreJobsPanel` give
 * their jobs (#816): a run takes minutes, and its card has to stay on screen
 * while the operator keeps working the table.
 *
 * One card (`AtualizacaoPrecosAmazon`) per conta that is SELECTED in the table
 * or REMEMBERED (a start or a cancel was sent for it: the action hook's latch,
 * which survives a reload) — the selected ones first, in selection order. No job
 * id is involved: each card reads its conta's LAST run by conta id.
 *
 * Only a remembered conta that is not selected can be closed; a selected one
 * goes with its row's checkbox.
 *
 * ⚠️ The cards are NOT mounted inside the rail. `ActionSidePanel`
 * (`@delfrance/ui`) places its `extra` at a different spot of its tree when
 * collapsed than when expanded, so whatever it holds REMOUNTS on every toggle —
 * and the card's operational state is its own: a start or a cancel in flight
 * (which also disables the rail's button), the notice of its outcome, an open
 * dialog, and `retomadaAteMs`, without which the card stops polling a restarted
 * run the backend still reports as stalled. So the page mounts the cards
 * (`AmazonJobsCards`) OUTSIDE the TableView, through a portal into ONE element
 * created once per page (`useContentorDoTrilho`); the expanded rail
 * (`AmazonJobsPanel`) attaches that element and collapsing detaches it. The DOM
 * moves; the React tree does not.
 */
import { useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Stack } from '@mantine/core';

import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import { AtualizacaoPrecosAmazon } from './AtualizacaoPrecosAmazon';
import type { AtualizarPrecosAmazonActionState } from './useAtualizarPrecosAmazonAction';

interface ContaDoPainel {
  readonly conta: ContaRef;
  readonly selecionada: boolean;
}

interface TrilhoProps {
  /** The rows checked in the table. */
  readonly selecionadas: readonly ContaRef[];
  readonly precos: AtualizarPrecosAmazonActionState;
  /** From `useContentorDoTrilho`, the same element for both components. */
  readonly contentor: HTMLDivElement | null;
}

/**
 * The element the cards are portalled into: created once per page, so it is
 * the same across every render and every collapse. `null` only without a DOM —
 * never in practice, since the (app) layout renders no page before auth.
 */
export function useContentorDoTrilho(): HTMLDivElement | null {
  const [contentor] = useState(() =>
    typeof document === 'undefined' ? null : document.createElement('div'),
  );
  return contentor;
}

/**
 * The rail's part: the count on the collapsed rail; on the expanded one, the
 * spot the cards' element is attached to.
 */
export function AmazonJobsPanel({
  collapsed,
  selecionadas,
  precos,
  contentor,
}: TrilhoProps & {
  readonly collapsed: boolean;
}) {
  const { lembradas } = precos;
  const contagem = useMemo(
    () => contasDoPainel(selecionadas, lembradas).length,
    [selecionadas, lembradas],
  );

  // The collapsed rail is an icon strip: only the count fits, and only when
  // there is something to count.
  if (collapsed) {
    if (contagem === 0) return null;
    return (
      <Badge size="sm" circle variant="filled" aria-label={`${contagem} job(s) em andamento`}>
        {contagem}
      </Badge>
    );
  }

  return <EncaixeDosCartoes contentor={contentor} />;
}

/**
 * The page's part, rendered OUTSIDE the TableView: the cards themselves. They
 * stay mounted while the rail is collapsed, out of the document, and their
 * status reads keep following a run in progress.
 */
export function AmazonJobsCards({ selecionadas, precos, contentor }: TrilhoProps) {
  const { lembradas } = precos;
  const contas = useMemo(() => contasDoPainel(selecionadas, lembradas), [selecionadas, lembradas]);

  if (contentor === null || contas.length === 0) return null;

  return createPortal(
    <Stack gap="xs" role="region" aria-label="Jobs em andamento">
      {contas.map(({ conta, selecionada }) => (
        <AtualizacaoPrecosAmazon
          // Per conta: its status query and its dialogs belong to it alone.
          key={conta.id}
          conta={conta}
          pedidoInicio={precos.pedidoInicio}
          onBloqueio={precos.informarBloqueio}
          onAcompanhar={precos.acompanhar}
          onDispensar={selecionada ? undefined : () => precos.dispensar(conta.id)}
        />
      ))}
    </Stack>,
    contentor,
  );
}

/** Attaches the cards' element while mounted; detaches it when the rail collapses. */
function EncaixeDosCartoes({ contentor }: { readonly contentor: HTMLDivElement | null }) {
  const encaixar = useCallback(
    (encaixe: HTMLDivElement | null) => {
      if (encaixe === null || contentor === null) return undefined;
      encaixe.appendChild(contentor);
      return () => {
        contentor.remove();
      };
    },
    [contentor],
  );
  return <div ref={encaixar} />;
}

/** The selected contas in selection order, then the remembered ones not selected. */
function contasDoPainel(
  selecionadas: readonly ContaRef[],
  lembradas: readonly ContaRef[],
): ContaDoPainel[] {
  const porId = new Map<string, ContaDoPainel>();
  for (const conta of selecionadas) {
    if (!porId.has(conta.id)) porId.set(conta.id, { conta, selecionada: true });
  }
  for (const conta of lembradas) {
    if (!porId.has(conta.id)) porId.set(conta.id, { conta, selecionada: false });
  }
  return [...porId.values()];
}
