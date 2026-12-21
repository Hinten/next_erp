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
 */
import { useMemo } from 'react';
import { Badge, Stack } from '@mantine/core';

import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import { AtualizacaoPrecosAmazon } from './AtualizacaoPrecosAmazon';
import type { AtualizarPrecosAmazonActionState } from './useAtualizarPrecosAmazonAction';

interface ContaDoPainel {
  readonly conta: ContaRef;
  readonly selecionada: boolean;
}

export function AmazonJobsPanel({
  collapsed,
  selecionadas,
  precos,
}: {
  collapsed: boolean;
  /** The rows checked in the table. */
  selecionadas: readonly ContaRef[];
  precos: AtualizarPrecosAmazonActionState;
}) {
  const { lembradas } = precos;
  const contas = useMemo(() => contasDoPainel(selecionadas, lembradas), [selecionadas, lembradas]);

  // The collapsed rail is an icon strip: only the count fits, and only when
  // there is something to count.
  if (collapsed) {
    if (contas.length === 0) return null;
    return (
      <Badge size="sm" circle variant="filled" aria-label={`${contas.length} job(s) em andamento`}>
        {contas.length}
      </Badge>
    );
  }

  if (contas.length === 0) return null;

  return (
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
    </Stack>
  );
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
