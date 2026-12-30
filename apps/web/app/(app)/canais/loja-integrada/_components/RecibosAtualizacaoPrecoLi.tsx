'use client';

/**
 * The "Atualizar preços na loja" cards in `/canais/loja-integrada`'s action rail, under the button
 * that asks for them: one per conta asked in this tab, the newest first, then one per conta ticked
 * in the table — which is how an operator finds a run asked for elsewhere. Each card reads its own
 * progress (`CartaoAtualizacaoPrecoLi.tsx`), because hooks cannot be looped over a dynamic list.
 *
 * The requests of this tab survive a reload (`useAtualizarPrecosLiAction`). Collapsed, the rail is an
 * icon strip with no room for a card.
 */
import { Stack } from '@mantine/core';

import type { ContaRef } from '@/lib/marketplace/contaJobs/types';
import { CartaoAtualizacaoPrecoLi } from './CartaoAtualizacaoPrecoLi';
import type { AtualizarPrecosLiActionState } from './useAtualizarPrecosLiAction';

export function RecibosAtualizacaoPrecoLi({
  collapsed,
  recibos,
  selecionadas,
  dispensados,
  onDispensar,
}: {
  collapsed: boolean;
  recibos: AtualizarPrecosLiActionState['recibos'];
  /** The rows ticked in the table: each shows its newest request. */
  selecionadas: readonly ContaRef[];
  dispensados: AtualizarPrecosLiActionState['dispensados'];
  onDispensar: AtualizarPrecosLiActionState['dispensar'];
}) {
  const pedidas = new Set(recibos.map((r) => r.conta.id));
  const outras = selecionadas.filter((c) => !pedidas.has(c.id));
  if (collapsed || (recibos.length === 0 && outras.length === 0)) return null;
  return (
    <Stack gap="xs" role="region" aria-label="Atualizações de preços pedidas">
      {recibos.map((recibo) => (
        <CartaoAtualizacaoPrecoLi
          // The run is in the key: a new request of the conta is a new card with a fresh query.
          key={recibo.resposta.execucaoId}
          conta={recibo.conta}
          recibo={recibo}
          dispensados={dispensados}
          onDispensar={(execucaoId) => onDispensar(recibo.conta.id, execucaoId)}
        />
      ))}
      {outras.map((conta) => (
        <CartaoAtualizacaoPrecoLi
          key={conta.id}
          conta={conta}
          recibo={null}
          dispensados={dispensados}
          onDispensar={(execucaoId) => onDispensar(conta.id, execucaoId)}
        />
      ))}
    </Stack>
  );
}
